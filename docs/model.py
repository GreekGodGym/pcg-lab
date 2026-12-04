"""PCG Lab: numerical model based on the author's pcgmodel.py.

Pure NumPy/SciPy module, runnable in CPython and Pyodide. Browser I/O lives
outside this module. Parameter units and reproducibility are explicit.
"""
from __future__ import annotations

import copy
import json
import math
from pathlib import Path
import numpy as np
from scipy.signal import butter, sosfiltfilt, welch, hilbert, resample_poly
from scipy.ndimage import gaussian_filter1d

FS = 4000
SIG_K = 4.29
CONFIG = json.loads(Path(__file__).with_name("config.json").read_text(encoding="utf-8"))


class ParameterError(ValueError):
    """An actionable, user-facing parameter error."""


def merge(base, changes):
    result = copy.deepcopy(base)
    for key, value in changes.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge(result[key], value)
        else:
            result[key] = copy.deepcopy(value)
    return result


def parameters(changes=None):
    p = merge(CONFIG["defaults"], changes or {})
    template = CONFIG["defaults"]["murmurs"][0]
    p["murmurs"] = [merge(template, m) for m in p["murmurs"]]
    return p


def preset(preset_id):
    entry = next(x for x in CONFIG["presets"] if x["id"] == preset_id)
    p = parameters(entry["changes"])
    for m in p["murmurs"]:
        m.update({k: v for k, v in CONFIG["shapes"][m["shape"]].items() if k != "label"})
    return p


def bounded(value, lo, hi, label, integer=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ParameterError(f"{label}: введите конечное число.")
    if not lo <= value <= hi or (integer and int(value) != value):
        raise ParameterError(f"{label}: допустимый диапазон {lo:g}–{hi:g}" + (", целое число." if integer else "."))


def validate(p):
    ranges = {
        "hr": (40, 180, "ЧСС"), "cv": (0, 20, "Неравномерность ритма"),
        "ks": (0.6, 1.2, "Поправка интервала ks"), "tsSd": (0, 0.03, "Разброс интервала S1–S2"),
        "respHz": (0.1, 0.5, "Частота дыхания"), "splitExhale": (0, 80, "Расщепление на выдохе"),
        "splitInhale": (0, 80, "Расщепление на вдохе"), "snr": (0, 60, "Сигнал/шум"),
        "respDepth": (-50, 50, "Дыхательная модуляция шума"),
    }
    for key, args in ranges.items():
        bounded(p[key], *args)
    bounded(p["nBeats"], 3, 20, "Число циклов", integer=True)
    bounded(p["seed"], 0, 4294967295, "Номер реализации", integer=True)
    if not isinstance(p["murmurEnabled"], bool):
        raise ParameterError("Состояние сердечного шума должно быть включено или выключено.")
    for name in ("M1", "T1", "A2", "P2"):
        bounded(p["amps"][name], 0, 2, f"Амплитуда {name}")
    for name in ("S3", "S4", "ejection", "midsystolic", "opening"):
        bounded(p["extras"][name], 0, 1, "Дополнительный тон или щелчок")
    if not isinstance(p["murmurs"], list) or not 1 <= len(p["murmurs"]) <= 4:
        raise ParameterError("Допускается от одного до четырёх участков сердечного шума.")
    for i, m in enumerate(p["murmurs"], 1):
        label = f"Шум {i}"
        if m["phase"] not in ("sys", "dia", "cycle"):
            raise ParameterError(f"{label}: выберите систолу, диастолу или весь цикл.")
        if m["carrier"] not in ("noise", "saw"):
            raise ParameterError(f"{label}: неизвестная несущая.")
        for key in ("on", "off", "a", "b", "u1", "u2"):
            bounded(m[key], 0, 1, f"{label}, {key}")
        if m["on"] >= m["off"]:
            raise ParameterError(f"{label}: начало должно быть меньше конца.")
        if m["u1"] > m["u2"]:
            raise ParameterError(f"{label}: u1 не должно превышать u2.")
        bounded(m["grade"], 1, 6, f"{label}, степень Ливайна", integer=True)
        bounded(m["low"], 20, 800, f"{label}, нижняя частота")
        bounded(m["high"], 20, 800, f"{label}, верхняя частота")
        if m["low"] >= m["high"]:
            raise ParameterError(f"{label}: нижняя частота должна быть меньше верхней.")
        bounded(m["sawHz"], 50, 200, f"{label}, частота пилы")
        if not isinstance(m["peakAtS2"], bool):
            raise ParameterError(f"{label}: некорректная привязка максимума.")
        if m["peakAtS2"] and m["phase"] != "cycle":
            raise ParameterError(f"{label}: максимум у S2 доступен для фазы «Весь цикл».")


def atom(t, amplitude, start, duration, f0, f1, phi=0):
    sigma = duration / SIG_K
    tau = t - (start + duration / 2)
    beta = (f1 - f0) / duration
    phase = 2 * np.pi * ((f0 + f1) * tau / 2 + beta * tau**2 / 2) + phi
    return amplitude * np.exp(-tau**2 / (2 * sigma**2)) * np.sin(phase)


def respiration(t, frequency):
    return 0.5 * (1 - np.cos(2 * np.pi * frequency * t))


def envelope(u, a, b, u1, u2):
    # Repeated knots are intentional: triangle, pure crescendo/decrescendo.
    out = np.interp(u, [0, u1, u2, 1], [a, 1, 1, b])
    return np.where((u >= 0) & (u <= 1), out, 0)


def carrier_noise(n, low, high, rng):
    white = rng.standard_normal(n + 2000)
    sos = butter(4, [low, high], btype="bandpass", fs=FS, output="sos")
    signal = sosfiltfilt(sos, white)[1000:-1000]
    rms = np.sqrt(np.mean(signal**2))
    return signal / rms if rms > 0 else np.zeros(n)


def carrier_saw(t, frequency):
    signal = sum(np.sin(2 * np.pi * h * frequency * t) / h for h in range(1, 7))
    rms = np.sqrt(np.mean(signal**2))
    return signal / rms if rms > 0 else np.zeros_like(t)


def analysis(x, fs=FS):
    nperseg = min(2048, len(x))
    f, psd = welch(x, fs=fs, window="hann", nperseg=nperseg,
                   noverlap=nperseg // 2, detrend="constant", scaling="density")
    keep = f <= 800
    env = gaussian_filter1d(np.abs(hilbert(x)), sigma=max(1, fs * 0.01))
    return f[keep], psd[keep], env


def generate(changes):
    p = parameters(changes)
    validate(p)
    rng = np.random.default_rng(np.random.SeedSequence([p["seed"], 0]))
    n = int(p["nBeats"])
    periods = 60 / p["hr"] * (1 + p["cv"] / 100 * rng.standard_normal(n))
    starts = np.concatenate(([0.15], 0.15 + np.cumsum(periods)[:-1]))
    intervals = p["ks"] * (0.456 - 0.0017 * p["hr"]) + p["tsSd"] * rng.standard_normal(n)
    if np.any(periods <= 0) or np.any(intervals <= 0.11):
        raise ParameterError("Тоны не помещаются в цикл. Уменьшите неравномерность ритма или увеличьте интервал ks.")
    marks = []
    for k in range(n):
        a = float(starts[k]); a2 = a + float(intervals[k]); nxt = a + float(periods[k])
        split = (p["splitExhale"] + (p["splitInhale"] - p["splitExhale"]) * respiration(a2, p["respHz"])) / 1000
        end2 = a2 + split + 0.05
        if end2 + 0.01 >= nxt:
            raise ParameterError(f"В цикле {k + 1} II тон накладывается на следующий I тон. Уменьшите ЧСС, ks, расщепление или неравномерность ритма.")
        if p["extras"]["S3"] and a2 + split + 0.21 >= nxt:
            raise ParameterError("III тон не помещается в диастолу. Уменьшите ЧСС или отключите III тон.")
        if p["extras"]["midsystolic"] and a + 0.22 > a2:
            raise ParameterError("Среднесистолический щелчок выходит за систолу. Уменьшите ЧСС или отключите щелчок.")
        if p["extras"]["opening"] and a2 + split + 0.09 >= nxt:
            raise ParameterError("Щелчок открытия не помещается в диастолу. Уменьшите ЧСС или отключите щелчок.")
        marks.append({"s1": a, "s1End": a + 0.1, "s2": a2,
                      "s2End": end2, "nextS1": nxt, "split": float(split), "period": float(periods[k])})
    t = np.arange(int((starts[-1] + periods[-1] + 0.15) * FS)) / FS
    tones = np.zeros_like(t); murmur = np.zeros_like(t)
    for m in marks:
        a=m["s1"]; a2=m["s2"]; sp=m["split"]; amps=p["amps"]
        tones += atom(t, amps["M1"], a, .070, 50, 40)
        tones += atom(t, amps["T1"], a + .030, .065, 40, 32, .8)
        tones += atom(t, amps["A2"], a2, .050, 75, 50)
        tones += atom(t, amps["P2"], a2 + sp, .045, 65, 45, .5)
        ex=p["extras"]
        if ex["S3"]: tones += atom(t, ex["S3"], a2+sp+.15, .06, 25, 22)
        if ex["S4"]: tones += atom(t, ex["S4"], a-.09, .05, 22, 20)
        if ex["ejection"]: tones += atom(t, ex["ejection"], a+.085, .02, 140, 110)
        if ex["midsystolic"]: tones += atom(t, ex["midsystolic"], a+.20, .02, 120, 90)
        if ex["opening"]: tones += atom(t, ex["opening"], a2+sp+.07, .02, 100, 80)
    if p["murmurEnabled"]:
        for index, m in enumerate(p["murmurs"]):
            rng_car = np.random.default_rng(np.random.SeedSequence([p["seed"], 1, index]))
            car = carrier_saw(t, m["sawHz"]) if m["carrier"] == "saw" else carrier_noise(len(t), m["low"], m["high"], rng_car)
            env = np.zeros_like(t)
            for mk in marks:
                ta, tb = {"sys": (mk["s1End"], mk["s2"]), "dia": (mk["s2End"], mk["nextS1"]),
                          "cycle": (mk["s1End"], mk["nextS1"])}[m["phase"]]
                on = ta + m["on"] * (tb-ta); off = ta + m["off"] * (tb-ta)
                u1=m["u1"]; u2=m["u2"]
                if m["peakAtS2"]:
                    peak = (mk["s2"]-on)/(off-on)
                    if not 0 <= peak <= 1:
                        raise ParameterError("Максимум у II тона находится вне участка шума. Измените начало/конец участка.")
                    u1=u2=peak
                env += envelope((t-on)/(off-on), m["a"], m["b"], u1, u2)
            modulation = 1 + p["respDepth"] / 100 * (2 * respiration(t, p["respHz"]) - 1)
            # Grade is a provisional amplitude ratio to the M1 component.
            gain = .1 * 10**((m["grade"]-1)*4/20) * p["amps"]["M1"]
            murmur += gain * env * car * modulation
    clean = tones + murmur
    noise = np.random.default_rng(np.random.SeedSequence([p["seed"], 2])).standard_normal(len(t))
    clean_power = float(np.mean(clean**2))
    noise *= math.sqrt(clean_power / 10**(p["snr"]/10) / np.mean(noise**2)) if clean_power else 0
    x = clean + noise
    freq, psd, env = analysis(x)
    measured_snr = 10*math.log10(clean_power/float(np.mean(noise**2))) if clean_power else None
    return {
        "fs": FS, "signal": x.astype("float32"), "tones": tones.astype("float32"),
        "murmur": murmur.astype("float32"), "noise": noise.astype("float32"),
        "envelope": env.astype("float32"), "frequency": freq.astype("float32"),
        "power": psd.astype("float32"), "marks": marks,
        "metrics": {"duration": len(t)/FS, "actualHr": 60/float(np.mean(periods)),
                    "meanPeriod": float(np.mean(periods)), "meanTs": float(np.mean(intervals)),
                    "meanS1": .1, "meanS2": float(np.mean([m["s2End"]-m["s2"] for m in marks])),
                    "meanSystoleGap": float(np.mean(intervals))-.1,
                    "meanDiastole": float(np.mean([m["nextS1"]-m["s2End"] for m in marks])),
                    "snr": measured_snr, "peak": float(np.max(np.abs(x))), "seed": p["seed"],
                    "highFrequencyFraction": float(np.sum(psd[freq>150])/np.sum(psd)) if np.sum(psd) else 0},
    }


def compare(samples, fs, start, duration, annotations=None):
    fs = int(fs)
    if not 1000 <= fs <= 192000:
        raise ParameterError("Частота WAV должна быть от 1000 до 192000 Гц.")
    values = np.asarray(samples, dtype="float64")
    if values.ndim != 1 or len(values) < 100 or not np.isfinite(values).all():
        raise ParameterError("WAV не содержит пригодного одномерного сигнала.")
    bounded(start, 0, len(values)/fs, "Начало участка")
    bounded(duration, .25, 30, "Длительность участка")
    begin=int(round(start*fs)); end=min(len(values), int(round((start+duration)*fs)))
    segment=values[begin:end]
    if len(segment)<fs*.25:
        raise ParameterError("Выбранный участок короче 0,25 с.")
    if fs != FS:
        divisor=math.gcd(FS, fs)
        segment=resample_poly(segment, FS//divisor, fs//divisor)
    freq, psd, env=analysis(segment)
    annotations=annotations or []
    rows=[r for r in annotations if r[0]>=start and r[1]<=start+len(segment)/FS]
    periods=[]; intervals=[]; s1dur=[]; s2dur=[]
    for index in range(len(rows)-4):
        cycle=rows[index:index+5]
        if [r[2] for r in cycle] != [1,2,3,4,1]:
            continue
        if any(abs(a[1]-b[0])>.002 for a,b in zip(cycle,cycle[1:])):
            continue
        a,_,second,_,b=cycle
        periods.append(b[0]-a[0]); intervals.append(second[0]-a[0])
        s1dur.append(a[1]-a[0]); s2dur.append(second[1]-second[0])
    metrics={"cycles":len(periods), "duration":len(segment)/FS}
    if periods:
        metrics.update({"actualHr":60/float(np.mean(periods)),"meanPeriod":float(np.mean(periods)),
                        "meanTs":float(np.mean(intervals)),"meanS1":float(np.mean(s1dur)),
                        "meanS2":float(np.mean(s2dur)),
                        "meanSystoleGap":float(np.mean(intervals))-float(np.mean(s1dur)),
                        "meanDiastole":float(np.mean(periods))-float(np.mean(intervals))-float(np.mean(s2dur))})
    metrics["highFrequencyFraction"]=float(np.sum(psd[freq>150])/np.sum(psd)) if np.sum(psd) else 0
    return {"fs":FS,"signal":segment.astype("float32"),"envelope":env.astype("float32"),
            "frequency":freq.astype("float32"),"power":psd.astype("float32"),"metrics":metrics,
            "annotations":[[float(a-start),float(b-start),int(c)] for a,b,c in rows]}


def generate_json(text):
    try:
        data=json.loads(text)
        if not isinstance(data,dict): raise ParameterError("Некорректный набор параметров.")
        return generate(data)
    except (KeyError,TypeError,StopIteration) as error:
        raise ParameterError("Набор параметров неполон или имеет неверный формат.") from error


def compare_json(text):
    data=json.loads(text)
    return compare(data["samples"],data["fs"],data["start"],data["duration"],data.get("annotations"))


def compare_binary(text):
    data=json.loads(text)
    values=np.fromfile('/tmp/pcg-segment.f32',dtype='<f4')
    return compare(values,data["fs"],data["start"],data["duration"],data.get("annotations"))
