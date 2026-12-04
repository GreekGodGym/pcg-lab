export const FS = 4000;
export const clone = value => structuredClone(value);
export function merge(base, changes) {
  const out = clone(base);
  for (const [k,v] of Object.entries(changes)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? merge(out[k],v) : clone(v);
  }
  return out;
}
export function createPreset(config, id) {
  const item = config.presets.find(p => p.id === id);
  if (!item) throw new Error('Неизвестное состояние');
  const p = merge(config.defaults, item.changes);
  p.murmurs = p.murmurs.map(m => {
    const out = merge(config.defaults.murmurs[0],m);
    const {label,...shape} = config.shapes[out.shape];
    return {...out,...shape};
  });
  return p;
}
export function getPath(object, path) { return path.split('.').reduce((o,k) => o?.[k],object); }
export function setPath(object, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o,k) => o[k],object);
  target[last] = value;
}
export function parseAnnotations(text, duration=Infinity) {
  const rows=[];
  for (const [index,line] of text.replace(/^\uFEFF/,'').split(/\r?\n/).entries()) {
    const trimmed=line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const fields=trimmed.split(/[\t ;]+/);
    if (fields.length !== 3) throw new Error(`TSV: в строке ${index+1} нужны три столбца: начало, конец, состояние.`);
    const [a,b,state]=fields.map(Number);
    if (![a,b,state].every(Number.isFinite) || a<0 || b<=a || b>duration+.1 || !Number.isInteger(state) || state<0 || state>4) throw new Error(`TSV: некорректная строка ${index+1}. Время — в секундах, состояние — от 0 до 4.`);
    if (rows.length && a<rows.at(-1)[1]-.000001) throw new Error(`TSV: интервалы пересекаются в строке ${index+1}.`);
    rows.push([a,b,state]);
  }
  if (!rows.length) throw new Error('В TSV не найдена разметка.');
  return rows;
}
export function decodeWav(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 44) throw new Error('Файл WAV слишком короткий.');
  const v=new DataView(buffer);
  const tag=(i,n=4)=>String.fromCharCode(...new Uint8Array(buffer,i,n));
  if(tag(0)!=='RIFF'||tag(8)!=='WAVE') throw new Error('Выберите WAV в формате RIFF/WAVE.');
  let format, data;
  for(let pos=12;pos+8<=v.byteLength;) {
    const name=tag(pos), length=v.getUint32(pos+4,true), start=pos+8;
    if(start+length>v.byteLength) throw new Error('WAV повреждён: размер блока превышает длину файла.');
    if(name==='fmt ') {
      if(length<16) throw new Error('WAV содержит неполное описание формата.');
      let code=v.getUint16(start,true);
      if(code===65534 && length>=40) code=v.getUint16(start+24,true);
      format={code,channels:v.getUint16(start+2,true),fs:v.getUint32(start+4,true),align:v.getUint16(start+12,true),bits:v.getUint16(start+14,true)};
    }
    if(name==='data'&&!data) data={start,length};
    pos=start+length+(length%2);
  }
  if(!format||!data) throw new Error('В WAV отсутствует описание формата или звуковые данные.');
  const {code,channels,fs,align,bits}=format;
  if(![1,3].includes(code)||!(code===1?[8,16,24,32]:[32,64]).includes(bits)) throw new Error('Поддерживаются несжатые WAV PCM 8/16/24/32 бит и Float 32/64 бит.');
  if(channels<1||channels>8||fs<1000||fs>192000||align!==channels*bits/8) throw new Error('Неподдерживаемые параметры WAV.');
  if(data.length%align!==0) throw new Error('WAV повреждён: последний отсчёт неполон.');
  const count=Math.floor(data.length/align);
  if(count/fs>300) throw new Error('Для сравнения выберите запись не длиннее пяти минут.');
  if(count<fs*.25) throw new Error('Запись должна быть не короче 0,25 с.');
  const out=new Float32Array(count), bytes=bits/8;
  for(let i=0;i<count;i++) {
    let total=0;
    for(let ch=0;ch<channels;ch++) {
      const pos=data.start+i*align+ch*bytes;
      let x;
      if(code===3) x=bits===32?v.getFloat32(pos,true):v.getFloat64(pos,true);
      else if(bits===8) x=(v.getUint8(pos)-128)/128;
      else if(bits===16) x=v.getInt16(pos,true)/32768;
      else if(bits===24) { let a=v.getUint8(pos)|(v.getUint8(pos+1)<<8)|(v.getUint8(pos+2)<<16); if(a&0x800000) a-=0x1000000; x=a/8388608; }
      else x=v.getInt32(pos,true)/2147483648;
      if(!Number.isFinite(x)) throw new Error('WAV содержит некорректные отсчёты.');
      total+=x;
    }
    out[i]=total/channels;
  }
  return {samples:out,fs,channels,bits,duration:count/fs};
}
export function encodeWav(samples,fs=FS) {
  let peak=0; for(const x of samples) peak=Math.max(peak,Math.abs(x));
  const gain=.95/Math.max(1,peak);
  const buffer=new ArrayBuffer(44+samples.length*2),v=new DataView(buffer);
  const write=(p,s)=>[...s].forEach((c,i)=>v.setUint8(p+i,c.charCodeAt(0)));
  write(0,'RIFF');v.setUint32(4,36+samples.length*2,true);write(8,'WAVE');write(12,'fmt ');v.setUint32(16,16,true);
  v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,fs,true);v.setUint32(28,fs*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);write(36,'data');v.setUint32(40,samples.length*2,true);
  for(let i=0;i<samples.length;i++) v.setInt16(44+2*i,Math.round(Math.max(-1,Math.min(1,samples[i]*gain))*32767),true);
  return {buffer,gain};
}
export function toCSV(result,params) {
  const head=['# PCG Lab; schema=1; fs=4000 Hz',`# parameters=${JSON.stringify(params)}`,'time_s,signal,tones,murmur,interference'];
  for(let i=0;i<result.signal.length;i++) head.push(`${(i/result.fs).toFixed(6)},${result.signal[i]},${result.tones[i]},${result.murmur[i]},${result.noise[i]}`);
  return '\uFEFF'+head.join('\r\n');
}
export function parameterFile(params,preset) { return {format:'pcg-lab-parameters',schemaVersion:1,sampleRate:FS,preset,parameters:clone(params)}; }
export function readParameterFile(text,config) {
  const obj=JSON.parse(text);
  if(obj?.format!=='pcg-lab-parameters'||obj.schemaVersion!==1||obj.sampleRate!==FS||!obj.parameters||typeof obj.parameters!=='object'||Array.isArray(obj.parameters)) throw new Error('Это не файл настроек PCG Lab версии 1.');
  const p=merge(config.defaults,obj.parameters);
  if(!Array.isArray(p.murmurs)||!p.murmurs.length||p.murmurs.length>4) throw new Error('В настройках должно быть от одного до четырёх участков шума.');
  p.murmurs=p.murmurs.map(m=>merge(config.defaults.murmurs[0],m));
  return p;
}
export function download(blob,name) {
  const a=document.createElement('a'), url=URL.createObjectURL(blob);
  a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
