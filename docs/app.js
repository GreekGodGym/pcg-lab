import {clone,merge,createPreset,getPath,setPath,parseAnnotations,decodeWav,encodeWav,toCSV,parameterFile,readParameterFile,download} from './data.js';
import {plot,peak,COLORS,spectrumOptions,overviewOptions,detailOptions,exportFigure} from './charts.js';

const $=id=>document.getElementById(id);
const config=await fetch('./config.json').then(r=>{if(!r.ok)throw new Error('Не удалось загрузить параметры');return r.json();});
let params=createPreset(config,'normal'),presetId='normal',activeMurmur=0,result=null,resultParams=null,cycleIndex=0,ready=false,valid=false;
let worker,requestId=0,pending=new Map(),epoch=0,generationBusy=false,generationWanted=false,debounce;
let realRecord=null,annotations=[],realResult=null,compareEpoch=0;
let audioContext=null,audioSource=null,audioGain=null,playOffset=0,playStarted=0,audioActive=false,animation;
const vis=()=>({tones:$('show-tones').checked,murmur:$('show-murmur').checked,noise:$('show-noise').checked});
const fmt=(n,d=2)=>Number(n).toLocaleString('ru-RU',{minimumFractionDigits:0,maximumFractionDigits:d});
const time=n=>`${String(Math.floor(n/60)).padStart(2,'0')}:${String(Math.floor(n%60)).padStart(2,'0')}`;

function toast(text){$('toast').textContent=text;$('toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').hidden=true,4500);}
function setStatus(text,busy=false,error=false){$('status-text').textContent=text;$('statusbar').classList.toggle('error',error);$('statusbar').querySelector('.loading-ring').hidden=!busy;}
function setAvailable(value){for(const id of ['play','export-wav','export-csv','export-png','seek'])$(id).disabled=!value;}
function boot(){
  ready=false;$('retry').hidden=true;$('new-realization').disabled=true;setAvailable(false);
  worker?.terminate();for(const p of pending.values())p.reject(new Error('Расчётная среда перезапущена.'));pending.clear();
  worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
  worker.onmessage=({data})=>{
    if(data.type==='progress')setStatus(data.message,true);
    else if(data.type==='ready'){ready=true;$('new-realization').disabled=false;setStatus('Модель готова');queueGeneration(0);if(realRecord)analyzeReal();}
    else if(data.type==='bootError'){setStatus('Не удалось загрузить модель. Проверьте интернет и нажмите «Повторить».',false,true);$('retry').hidden=false;$('plot-loading').querySelector('span:last-child').textContent='Расчётная среда не загрузилась';$('plot-loading').querySelector('.loading-ring').hidden=true;}
    else {const p=pending.get(data.id);if(p){pending.delete(data.id);data.error?p.reject(new Error(data.error)):p.resolve(data);}}
  };
  worker.onerror=()=>{setStatus('Ошибка расчётной среды. Повторите загрузку.',false,true);$('retry').hidden=false;for(const p of pending.values())p.reject(new Error('Расчётная среда остановлена.'));pending.clear();};
}
function rpc(kind,payload){return new Promise((resolve,reject)=>{const id=++requestId;pending.set(id,{resolve,reject});worker.postMessage({id,kind,payload},kind==='compare'?[payload.samples.buffer]:[]);});}
function queueGeneration(delay=170){epoch++;generationWanted=true;valid=false;setAvailable(false);stopAudio();clearTimeout(debounce);debounce=setTimeout(runGeneration,delay);}
async function runGeneration(){
  if(!ready||generationBusy||!generationWanted)return;
  generationWanted=false;generationBusy=true;const e=epoch,snapshot=clone(params);
  setStatus('Пересчитываем сигнал…',true);
  try{
    const data=await rpc('generate',snapshot);
    if(e!==epoch)return;
    result=data.result;resultParams=snapshot;valid=true;
    $('parameter-error').hidden=true;$('plot-loading').hidden=true;
    cycleIndex=Math.min(cycleIndex,result.marks.length-1);
    $('cycle-index').replaceChildren(...result.marks.map((_,i)=>new Option(`Цикл ${i+1}`,i)));
    $('cycle-index').value=cycleIndex;
    $('play-time').textContent=`00:00 / ${time(result.metrics.duration)}`;
    $('seed-label').textContent=`Реализация № ${snapshot.seed}`;
    $('actual-hr').textContent=`Средняя ЧСС: ${fmt(result.metrics.actualHr,1)} уд/мин`;
    $('result-meta').textContent=`${result.signal.length.toLocaleString('ru-RU')} отсчётов · ${Math.round(data.elapsed)} мс`;
    setStatus('Сигнал рассчитан');setAvailable(true);draw();
    if(realResult)drawComparison();
  }catch(error){if(e===epoch){valid=false;$('parameter-error').textContent=`${error.message}${result?' Показан последний корректный сигнал.':''}`;$('parameter-error').hidden=false;setStatus('Проверьте сочетание параметров',false,true);}}
  finally{generationBusy=false;if(generationWanted)runGeneration();}
}
function control(label,path,min,max,step,unit='',range=true){
  return `<div class="control-row"><label class="field-label" for="p-${path.replaceAll('.','-')}">${label}<small>${fmt(min)}–${fmt(max)}${unit?' '+unit:''}</small></label>${range?`<input type="range" data-path="${path}" min="${min}" max="${max}" step="${step}" aria-label="${label}">`:''}<input id="p-${path.replaceAll('.','-')}" type="number" data-path="${path}" min="${min}" max="${max}" step="${step}" aria-label="${label}, точное значение"><span class="unit">${unit}</span></div>`;
}
function numberField(label,path,min,max,step){return `<label>${label}<input type="number" data-path="${path}" min="${min}" max="${max}" step="${step}" aria-label="${label}"></label>`;}
function renderControls(){
  activeMurmur=Math.min(activeMurmur,params.murmurs.length-1);const m=`murmurs.${activeMurmur}`;
  $('controls').innerHTML=`
  <section class="control-group"><h2 class="group-title">Ритм</h2>${control('ЧСС','hr',40,180,.1,'уд/мин')}${control('Неравномерность','cv',0,20,.5,'%')}${control('Поправка интервала ks','ks',.6,1.2,.001)}</section>
  <section class="control-group"><h2 class="group-title">Тоны сердца</h2><div class="numeric-grid">${['M1','T1','A2','P2'].map(k=>numberField(k,`amps.${k}`,0,2,.05)).join('')}</div><p class="grid-note">Амплитуды составляющих: 0–2</p></section>
  <section class="control-group"><h2 class="group-title">Дыхание</h2>${control('Частота','respHz',.1,.5,.01,'Гц',false)}<div class="two-fields"><label>Расщепление на выдохе<span class="input-unit"><input type="number" data-path="splitExhale" min="0" max="80" step="1" aria-label="Расщепление на выдохе">мс</span></label><label>На вдохе<span class="input-unit"><input type="number" data-path="splitInhale" min="0" max="80" step="1" aria-label="Расщепление на вдохе">мс</span></label></div><p class="grid-note">Допустимо: 0–80 мс</p></section>
  <section class="control-group"><h2 class="group-title"><label for="murmur-toggle">Сердечный шум</label><input id="murmur-toggle" class="switch" type="checkbox" data-path="murmurEnabled" aria-label="Сердечный шум"></h2>
    <div class="murmur-segments"><select id="murmur-index" aria-label="Участок сердечного шума">${params.murmurs.map((_,i)=>`<option value="${i}">Участок ${i+1}${params.murmurs.length>1?' из '+params.murmurs.length:''}</option>`).join('')}</select><button id="add-murmur" class="icon-button" title="Добавить участок шума" aria-label="Добавить участок шума" ${params.murmurs.length>=4?'disabled':''}>+</button><button id="remove-murmur" class="icon-button" title="Удалить участок шума" aria-label="Удалить участок шума" ${params.murmurs.length<=1?'disabled':''}>−</button></div>
    <div id="murmur-fields"><div class="control-row"><label class="field-label" for="phase">Фаза</label><select id="phase" data-path="${m}.phase"><option value="sys">Систола</option><option value="dia">Диастола</option><option value="cycle">Весь цикл</option></select></div>
    <div class="control-row"><label class="field-label" for="grade">Степень Ливайна</label><select id="grade" data-path="${m}.grade" data-number="true">${['I','II','III','IV','V','VI'].map((v,i)=>`<option value="${i+1}">${v}</option>`).join('')}</select><span class="unit">I–VI</span></div>
    <div class="numeric-grid">${numberField('Начало',`${m}.on`,0,1,.01)}${numberField('Конец',`${m}.off`,0,1,.01)}</div><p class="grid-note">Доли выбранной фазы: 0–1</p>
    <div class="control-row"><label class="field-label" for="shape">Форма</label><select id="shape" data-path="${m}.shape">${Object.entries(config.shapes).map(([k,v])=>`<option value="${k}">${v.label}</option>`).join('')}<option value="custom">Произвольная</option></select></div>
    <div class="numeric-grid">${['a','b','u1','u2'].map(k=>numberField(k,`${m}.${k}`,0,1,.01)).join('')}</div><p class="grid-note">Точки огибающей: 0–1; u1 ≤ u2</p>
    <label class="check-label" id="peak-s2-row"><input type="checkbox" data-path="${m}.peakAtS2" id="peak-s2">Максимум у II тона</label>
    <div class="control-row"><label class="field-label" for="carrier">Несущая</label><select id="carrier" data-path="${m}.carrier"><option value="noise">Полосовой шум</option><option value="saw">Пила</option></select></div>
    <div class="control-row"><span class="field-label">Полоса частот<small>20–800 Гц</small></span><input type="number" data-path="${m}.low" min="20" max="800" step="5" aria-label="Нижняя частота шума"><span>–</span><input type="number" data-path="${m}.high" min="20" max="800" step="5" aria-label="Верхняя частота шума"><span class="unit">Гц</span></div>
    ${control('Частота пилы',`${m}.sawHz`,50,200,1,'Гц',false)}</div></section>
  <section class="control-group"><h2 class="group-title">Помеха</h2>${control('Сигнал/шум','snr',0,60,1,'дБ')}</section>
  <details class="advanced"><summary>Дополнительные тоны и параметры</summary>${control('Разброс S1–S2','tsSd',0,.03,.001,'с',false)}${control('Модуляция шума дыханием','respDepth',-50,50,5,'%',false)}<p class="grid-note">Плюс — усиление на вдохе; минус — ослабление.</p>${['S3','S4','ejection','midsystolic','opening'].map((k,i)=>control(['III тон','IV тон','Щелчок изгнания','Среднесистолический щелчок','Щелчок открытия'][i],`extras.${k}`,0,1,.05,'',false)).join('')}<div class="control-row"><label class="field-label" for="seed-input">Номер реализации</label><input type="number" id="seed-input" data-path="seed" min="0" max="4294967295" step="1" style="width:130px"></div></details>`;
  $('murmur-index').value=activeMurmur;
  syncControls();
  $('murmur-index').onchange=e=>{activeMurmur=Number(e.target.value);renderControls();};
  $('add-murmur').onclick=()=>{params.murmurs.push(clone(config.defaults.murmurs[0]));params.murmurEnabled=true;activeMurmur=params.murmurs.length-1;customize();renderControls();queueGeneration();};
  $('remove-murmur').onclick=()=>{params.murmurs.splice(activeMurmur,1);activeMurmur=Math.max(0,activeMurmur-1);customize();renderControls();queueGeneration();};
}
function syncControls(skip=null){
  document.querySelectorAll('[data-path]').forEach(el=>{if(el===skip)return;const value=getPath(params,el.dataset.path);if(el.type==='checkbox')el.checked=!!value;else el.value=value;});
  $('n-beats').value=params.nBeats;
  const m=params.murmurs[activeMurmur];
  $('peak-s2-row').hidden=m.phase!=='cycle';
  $('murmur-fields').querySelectorAll('input,select').forEach(el=>{
    let disabled=!params.murmurEnabled;
    if(el.dataset.path?.endsWith('.sawHz'))disabled ||= m.carrier!=='saw';
    if(el.dataset.path?.endsWith('.low')||el.dataset.path?.endsWith('.high'))disabled ||= m.carrier!=='noise';
    if(el.dataset.path?.endsWith('.u1')||el.dataset.path?.endsWith('.u2'))disabled ||= m.peakAtS2;
    el.disabled=disabled;
  });
}
function customize(){presetId='custom';$('preset').value='custom';$('preset-description').textContent='Пользовательский набор. Изменяйте параметры при одном номере реализации для сопоставления результатов.';}
$('controls').addEventListener('input',event=>{
  const el=event.target,path=el.dataset.path;if(!path)return;
  const isNumber=el.type==='number'||el.type==='range'||el.dataset.number;
  const value=el.type==='checkbox'?el.checked:isNumber?el.valueAsNumber??Number(el.value):el.value;
  const actual=isNumber&&el.tagName==='SELECT'?Number(el.value):value;
  if(isNumber&&(!Number.isFinite(actual)||el.value==='')){epoch++;generationWanted=false;clearTimeout(debounce);valid=false;setAvailable(false);el.setAttribute('aria-invalid','true');setStatus('Введите допустимое число',false,true);stopAudio();return;}
  el.removeAttribute('aria-invalid');setPath(params,path,actual);
  const m=params.murmurs[activeMurmur];
  if(path.endsWith('.shape')&&config.shapes[actual]){const {label,...shape}=config.shapes[actual];Object.assign(m,shape);m.peakAtS2=false;}
  if(/\.(a|b|u1|u2)$/.test(path))m.shape='custom';
  if(path.endsWith('.phase')&&actual!=='cycle')m.peakAtS2=false;
  customize();syncControls(el);queueGeneration();
});
function draw(){if(!result)return;plot($('overview'),overviewOptions(result,cycleIndex,vis()));plot($('detail'),detailOptions(result,cycleIndex,vis()));plot($('spectrum'),spectrumOptions(result));}
function selectCycle(index){if(!result)return;cycleIndex=Math.max(0,Math.min(result.marks.length-1,index));$('cycle-index').value=cycleIndex;draw();}
$('cycle-index').onchange=e=>selectCycle(Number(e.target.value));
$('overview').onclick=event=>{if(!result)return;const rect=event.currentTarget.getBoundingClientRect(),left=rect.width<400?48:57;const t=(event.clientX-rect.left-left)/(rect.width-left-12)*result.metrics.duration;let best=0;result.marks.forEach((m,i)=>{if(t>=m.s1)best=i;});selectCycle(best);};
for(const id of ['show-tones','show-murmur','show-noise'])$(id).onchange=draw;
new ResizeObserver(()=>{draw();if(realResult)drawComparison();}).observe($('generator'));
window.addEventListener('resize',()=>{draw();if(realResult)drawComparison();});
function changeTab(tab){if(!['generator','comparison','about'].includes(tab))tab='generator';document.querySelectorAll('.pane').forEach(p=>p.hidden=p.id!==tab);document.querySelectorAll('[data-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.tab===tab);if(b.dataset.tab===tab)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});location.hash=tab;requestAnimationFrame(()=>{draw();if(realResult)drawComparison();});}
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>changeTab(b.dataset.tab));window.addEventListener('hashchange',()=>changeTab(location.hash.slice(1)));
$('preset').append(...config.presets.map(p=>new Option(p.name,p.id)),new Option('Пользовательский','custom'));
$('preset').onchange=event=>{if(event.target.value==='custom'){customize();return;}presetId=event.target.value;params=createPreset(config,presetId);activeMurmur=0;$('preset-description').textContent=config.presets.find(p=>p.id===presetId).description;renderControls();queueGeneration();};
$('reset').onclick=()=>{presetId='normal';params=createPreset(config,'normal');activeMurmur=0;$('preset').value='normal';$('preset-description').textContent=config.presets[0].description;renderControls();queueGeneration();toast('Восстановлены параметры нормы.');};
$('new-realization').onclick=()=>{params.seed=crypto.getRandomValues(new Uint32Array(1))[0];syncControls();queueGeneration(0);};
$('n-beats').onchange=e=>{params.nBeats=Number(e.target.value);queueGeneration();};
$('retry').onclick=()=>{generationBusy=false;generationWanted=true;$('plot-loading').querySelector('.loading-ring').hidden=false;boot();};

async function ensureAudio(){if(!audioContext)audioContext=new AudioContext();if(audioContext.state==='suspended')await audioContext.resume();}
function currentPosition(){return audioActive?Math.min(result.metrics.duration,playOffset+audioContext.currentTime-playStarted):playOffset;}
function updatePlayButton(){const icon=$('play').querySelector('span:first-child');icon.className=audioActive?'pause-icon':'play-icon';$('play-label').textContent=audioActive?'Пауза':'Прослушать';}
function stopAudio(reset=true){if(audioSource){audioSource.onended=null;try{audioSource.stop();}catch{}audioSource.disconnect();audioSource=null;}if(audioGain){audioGain.disconnect();audioGain=null;}audioActive=false;cancelAnimationFrame(animation);if(reset){playOffset=0;$('seek').value=0;}updatePlayButton();if(result)$('play-time').textContent=`${time(playOffset)} / ${time(result.metrics.duration)}`;}
async function playFrom(offset){
  if(!result||!valid)return;const snapshot=result;await ensureAudio();if(!valid||result!==snapshot)return;stopAudio(false);
  const fs=8000,count=result.signal.length*2,buffer=audioContext.createBuffer(1,count,fs),out=buffer.getChannelData(0);
  const gain=.9/Math.max(1,peak(result.signal));
  // Windowed-sinc interpolation preserves low-frequency PCG content and duration.
  const half=12,weights=[];
  for(let k=-half+1;k<=half;k++){const x=.5-k;weights.push(Math.sin(Math.PI*x)/(Math.PI*x)*.5*(1+Math.cos(Math.PI*x/half)));}
  for(let i=0;i<result.signal.length;i++){out[2*i]=result.signal[i]*gain;let total=0,weight=0;for(let k=-half+1;k<=half;k++){const j=i+k;if(j<0||j>=result.signal.length)continue;const w=weights[k+half-1];total+=result.signal[j]*w;weight+=w;}out[2*i+1]=(weight?total/weight:0)*gain;}
  audioGain=audioContext.createGain();audioGain.gain.value=Number($('volume').value)/100;audioGain.connect(audioContext.destination);
  audioSource=audioContext.createBufferSource();audioSource.buffer=buffer;audioSource.connect(audioGain);
  playOffset=offset>=result.metrics.duration?0:offset;playStarted=audioContext.currentTime;audioActive=true;updatePlayButton();
  audioSource.onended=()=>{stopAudio();};audioSource.start(0,playOffset);animateAudio();
}
function animateAudio(){if(!audioActive)return;const pos=currentPosition();$('seek').value=pos/result.metrics.duration*1000;$('play-time').textContent=`${time(pos)} / ${time(result.metrics.duration)}`;animation=requestAnimationFrame(animateAudio);}
$('play').onclick=async()=>{try{if(audioActive){playOffset=currentPosition();stopAudio(false);}else await playFrom(playOffset);}catch(error){toast('Не удалось включить звук. Разрешите воспроизведение в браузере.');console.error(error);}};
$('volume').oninput=e=>{if(audioGain)audioGain.gain.setTargetAtTime(Number(e.target.value)/100,audioContext.currentTime,.01);};
$('seek').onchange=async e=>{if(!result)return;const wasPlaying=audioActive,offset=Number(e.target.value)/1000*result.metrics.duration;stopAudio(false);playOffset=offset;if(wasPlaying)await playFrom(offset);else $('play-time').textContent=`${time(offset)} / ${time(result.metrics.duration)}`;};
const fileName=ext=>`pcg-${resultParams.hr}bpm-seed${resultParams.seed}.${ext}`;
$('export-wav').onclick=()=>{if(!valid)return;const {buffer,gain}=encodeWav(result.signal,result.fs);download(new Blob([buffer],{type:'audio/wav'}),fileName('wav'));toast(`WAV: 4000 Гц, PCM 16 бит. Коэффициент нормировки ${fmt(gain,3)}.`);};
$('export-csv').onclick=()=>{const open=$('csv-menu').hidden;$('csv-menu').hidden=!open;$('export-csv').setAttribute('aria-expanded',String(open));if(open)$('csv-samples').focus();};
function closeMenu(){$('csv-menu').hidden=true;$('export-csv').setAttribute('aria-expanded','false');}
document.addEventListener('click',e=>{if(!e.target.closest('.menu-anchor'))closeMenu();});document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeMenu();$('export-csv').focus();}if(e.key==='ArrowDown'&&!$('csv-menu').hidden){const b=[...$('csv-menu').querySelectorAll('button')],i=b.indexOf(document.activeElement);b[(i+1)%b.length].focus();e.preventDefault();}if(e.key==='ArrowUp'&&!$('csv-menu').hidden){const b=[...$('csv-menu').querySelectorAll('button')],i=b.indexOf(document.activeElement);b[(i-1+b.length)%b.length].focus();e.preventDefault();}});
$('csv-samples').onclick=()=>{closeMenu();if(valid)download(new Blob([toCSV(result,resultParams)],{type:'text/csv;charset=utf-8'}),fileName('csv'));};
$('json-parameters').onclick=()=>{closeMenu();if(valid)download(new Blob([JSON.stringify(parameterFile(resultParams,presetId),null,2)],{type:'application/json'}),fileName('json'));};
$('import-parameters').onclick=()=>{closeMenu();$('json-file').click();};
$('json-file').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;if(file.size>100000)throw new Error('Файл настроек слишком большой.');const candidate=readParameterFile(await file.text(),config);await rpc('generate',candidate);params=candidate;activeMurmur=0;customize();renderControls();queueGeneration(0);toast('Настройки проверены и загружены.');}catch(error){toast(error.message);}finally{e.target.value='';}};
$('export-png').onclick=async()=>{if(!valid)return;const name=presetId==='custom'?'Пользовательский набор':config.presets.find(p=>p.id===presetId)?.name||'ФКГ';const p=clone(resultParams),filename=`pcg-${p.hr}bpm-seed${p.seed}.png`;const blob=await exportFigure(result,p,name,vis(),cycleIndex);if(blob)download(blob,filename);};

function comparisonError(text){$('comparison-error').textContent=text;$('comparison-error').hidden=!text;}
async function loadWav(file,annotationText=null){
  if(file.size>50*1024*1024)throw new Error('Выберите WAV размером до 50 МБ.');
  const decoded=decodeWav(await file.arrayBuffer());
  realRecord={...decoded,name:file.name};annotations=annotationText?parseAnnotations(annotationText,decoded.duration):[];
  $('record-name').textContent=file.name;$('record-info').textContent=`${fmt(decoded.duration,2)} с · ${decoded.fs.toLocaleString('ru-RU')} Гц · ${decoded.channels} кан.`;
  const first=annotations.find(r=>r[2]===1);$('segment-start').value=first?first[0]:0;
  $('segment-duration').value=Math.min(4,decoded.duration-Number($('segment-start').value)).toFixed(2);
  $('comparison-empty').hidden=true;$('comparison-content').hidden=false;await analyzeReal();
}
async function analyzeReal(){
  if(!realRecord)return;if(!ready){comparisonError('Дождитесь загрузки расчётной модели.');return;}
  const e=++compareEpoch;comparisonError('');
  try{
    const start=Number($('segment-start').value),duration=Number($('segment-duration').value);
    if(!Number.isFinite(start)||!Number.isFinite(duration)||duration<.25||duration>30||start<0||start+duration>realRecord.duration+.001)throw new Error('Укажите участок внутри записи длительностью от 0,25 до 30 с.');
    // Send only the selected source segment: keep large user WAVs out of RPC JSON.
    const begin=Math.round(start*realRecord.fs),end=Math.round((start+duration)*realRecord.fs);
    const segment=realRecord.samples.slice(begin,end);
    const rows=annotations.filter(r=>r[0]>=start&&r[1]<=start+duration).map(([a,b,c])=>[a-start,b-start,c]);
    const data=await rpc('compare',{samples:segment,fs:realRecord.fs,start:0,duration,annotations:rows});
    if(e!==compareEpoch)return;realResult=data.result;realResult.segmentStart=start;
    $('fit-timing').disabled=!realResult.metrics.cycles;drawComparison();
  }catch(error){if(e===compareEpoch)comparisonError(error.message);}
}
function modelSegment(){if(!result)return null;const start=Math.round(result.marks[0].s1*result.fs),n=realResult?.signal.length||result.signal.length;return {signal:result.signal.slice(start,Math.min(start+n,result.signal.length)),envelope:result.envelope.slice(start,Math.min(start+n,result.envelope.length)),fs:result.fs};}
function drawComparison(){
  if(!realResult||$('comparison').hidden)return;
  const normalized=$('normalize-comparison').checked,m=modelSegment(),duration=realResult.metrics.duration;
  const realGain=normalized?1/Math.max(peak(realResult.signal),1e-20):1,modelGain=normalized&&m?1/Math.max(peak(m.signal),1e-20):1;
  const limit=normalized?1.12:Math.max(1,peak(realResult.signal),m?peak(m.signal):0)*1.1;
  plot($('comparison-wave'),{series:[{values:realResult.signal,color:COLORS.real,gain:realGain,alpha:.8},...(m?[{values:m.signal,color:COLORS.tones,gain:modelGain,alpha:.85}]:[])],xMin:0,xMax:duration,yMin:-limit,yMax:limit});
  const eg=normalized?1/Math.max(peak(realResult.envelope),1e-20):1,mg=normalized&&m?1/Math.max(peak(m.envelope),1e-20):1;
  plot($('comparison-envelope'),{series:[{values:realResult.envelope,color:COLORS.real,gain:eg,width:1.6},...(m?[{values:m.envelope,color:COLORS.tones,gain:mg,width:1.6}]:[])],xMin:0,xMax:duration,yMin:0,yMax:normalized?1.12:Math.max(peak(realResult.envelope),m?peak(m.envelope):0)*1.1||1,yLabel:normalized?'Огибающая, отн. ед.':'Огибающая, усл. ед.'});
  const opts=spectrumOptions(realResult,COLORS.real);if(result)opts.series.push(spectrumOptions(result,COLORS.tones).series[0]);plot($('comparison-spectrum'),opts);
  renderMetrics();
}
function renderMetrics(){
  const r=realResult.metrics,m=result?.metrics;
  const rows=[['Средняя ЧСС, уд/мин','actualHr',1,1],['Сердечный цикл, с','meanPeriod',1,3],['Интервал S1–S2, с','meanTs',1,3],['I тон, с','meanS1',1,3],['Систола между тонами, с','meanSystoleGap',1,3],['II тон, с','meanS2',1,3],['Диастола, с','meanDiastole',1,3],['Доля мощности 150–800 Гц, %','highFrequencyFraction',100,1]];
  $('comparison-metrics').replaceChildren(...rows.map(([name,key,scale,digits])=>{const tr=document.createElement('tr');const rv=r[key],mv=m?.[key];const delta=rv!=null&&mv!=null&&rv!==0?`${fmt(Math.abs(mv-rv)*scale,digits)} (${fmt(Math.abs(mv-rv)/Math.abs(rv)*100,1)} %)`:'—';for(const val of [name,rv!=null?fmt(rv*scale,digits):'Нет разметки',mv!=null?fmt(mv*scale,digits):'—',delta]){const td=document.createElement('td');td.textContent=val;tr.append(td);}return tr;}));
  $('annotation-note').textContent=r.cycles?`По TSV в выбранном участке: ${r.cycles} полных циклов. Значения модели усреднены по её циклам. Амплитудная нормировка влияет только на графики.`:'Для измерения длительностей добавьте TSV-разметку. Без неё доступны временная форма, огибающая и спектр.';
}
$('wav-file').onchange=async e=>{try{if(e.target.files[0]){document.querySelectorAll('[data-sample]').forEach(b=>b.classList.remove('active'));await loadWav(e.target.files[0]);}}catch(error){comparisonError(error.message);}finally{e.target.value='';}};
$('tsv-file').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;if(!realRecord)throw new Error('Сначала откройте WAV, затем разметку к нему.');if(file.size>2e6)throw new Error('Файл TSV слишком большой.');annotations=parseAnnotations(await file.text(),realRecord.duration);const first=annotations.find(r=>r[2]===1);if(first)$('segment-start').value=first[0];$('segment-duration').value=Math.min(4,realRecord.duration-Number($('segment-start').value)).toFixed(2);await analyzeReal();}catch(error){comparisonError(error.message);}finally{e.target.value='';}};
$('apply-segment').onclick=analyzeReal;$('normalize-comparison').onchange=drawComparison;
$('fit-timing').onclick=()=>{
  if(!realResult?.metrics.cycles)return;const m=realResult.metrics,ks=m.meanTs/(.456-.0017*m.actualHr);
  if(m.actualHr<40||m.actualHr>180||ks<.6||ks>1.2){comparisonError(`Параметры записи выходят за диапазоны модели: ЧСС ${fmt(m.actualHr,1)}, ks ${fmt(ks,2)}. Задайте подходящий участок или настройте модель вручную.`);return;}
  params.hr=Number(m.actualHr.toFixed(2));params.ks=Number(ks.toFixed(3));params.tsSd=0;customize();syncControls();queueGeneration(0);toast('ЧСС и ks взяты из разметки. Остальные параметры сохранены.');
};
document.querySelectorAll('[data-sample]').forEach(button=>button.onclick=async()=>{
  if(button.disabled)return;button.disabled=true;comparisonError('');
  try{const id=button.dataset.sample;const [wav,tsv]=await Promise.all([fetch(`./samples/${id}.wav`),fetch(`./samples/${id}.tsv`)]);if(!wav.ok||!tsv.ok)throw new Error('Не удалось открыть пример. Загрузите WAV и TSV вручную.');await loadWav(new File([await wav.blob()],`${id}.wav`),await tsv.text());document.querySelectorAll('[data-sample]').forEach(b=>b.classList.toggle('active',b===button));}
  catch(error){comparisonError(error.message);}finally{button.disabled=false;}
});

window.addEventListener('beforeunload',()=>{stopAudio();worker?.terminate();});
$('preset-description').textContent=config.presets[0].description;renderControls();changeTab(location.hash.slice(1)||'generator');boot();
