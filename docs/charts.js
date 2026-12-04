export const COLORS={sum:'#294f5b',tones:'#087f8c',murmur:'#eb942e',noise:'#7297d1',real:'#8b69b4'};
const ru=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const format=n=>ru.format(Math.abs(n)<1e-10?0:n);
export function peak(values){let x=0;for(const v of values)x=Math.max(x,Math.abs(v));return x;}
function prepare(canvas){
  const rect=canvas.getBoundingClientRect(), dpr=Math.min(window.devicePixelRatio||1,2);
  const width=Math.max(150,rect.width),height=Math.max(100,rect.height);
  canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);
  return {ctx,width,height};
}
function niceStep(span,target=6){const raw=span/target,p=Math.pow(10,Math.floor(Math.log10(raw))),n=raw/p;return(n<=1?1:n<=2?2:n<=2.5?2.5:n<=5?5:10)*p;}
export function plot(canvas, options={}){
  const {ctx,width,height}=prepare(canvas);return drawPlot(ctx,width,height,options);
}
export function drawPlot(ctx,width,height,{series=[],xMin=0,xMax=1,yMin=-1,yMax=1,xLabel='Время, с',yLabel='Амплитуда, усл. ед.',shades=[],markers=[],selected=null,positive=false,fontScale=1}={}){
  ctx.clearRect(0,0,width,height);ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
  const left=(width<400?48:57)*fontScale,right=12*fontScale,top=18*fontScale,bottom=43*fontScale,w=Math.max(10,width-left-right),h=Math.max(10,height-top-bottom);
  const xp=x=>left+(x-xMin)/(xMax-xMin)*w,yp=y=>top+(yMax-y)/(yMax-yMin)*h;
  ctx.save();ctx.beginPath();ctx.rect(left,top,w,h);ctx.clip();
  for(const s of shades){ctx.fillStyle=s.color||'#087f8c09';ctx.fillRect(xp(s.start),top,xp(s.end)-xp(s.start),h);}
  if(selected){ctx.fillStyle='#087f8c07';ctx.fillRect(xp(selected[0]),top,xp(selected[1])-xp(selected[0]),h);}
  ctx.restore();ctx.font=`${11*fontScale}px "Segoe UI", Arial, sans-serif`;ctx.fillStyle='#4b6273';ctx.strokeStyle='#e3ebf0';ctx.lineWidth=Math.min(fontScale,1.5);
  const step=niceStep(xMax-xMin);const xt=[];
  for(let x=Math.ceil((xMin-1e-8)/step)*step;x<=xMax+1e-8;x+=step)xt.push(x);
  ctx.textAlign='center';ctx.textBaseline='top';
  for(const x of xt){const px=xp(x);ctx.beginPath();ctx.moveTo(px,top);ctx.lineTo(px,top+h);ctx.stroke();ctx.fillText(format(x),px,top+h+7*fontScale);}
  ctx.textAlign='right';ctx.textBaseline='middle';
  const yStep=niceStep(yMax-yMin,5);
  for(let y=Math.ceil((yMin-1e-8)/yStep)*yStep;y<=yMax+1e-8;y+=yStep){const py=yp(y);ctx.beginPath();ctx.moveTo(left,py);ctx.lineTo(left+w,py);ctx.stroke();ctx.fillText(format(y),left-7*fontScale,py);}
  ctx.strokeStyle='#bacbd6';ctx.strokeRect(left,top,w,h);
  ctx.save();ctx.beginPath();ctx.rect(left,top,w,h);ctx.clip();
  for(const s of series){
    if(!s.values?.length)continue;
    const n=s.values.length,fs=s.fs||4000,origin=s.origin||0,gain=s.gain??1;
    ctx.strokeStyle=s.color||COLORS.sum;ctx.lineWidth=(s.width||1.1)*Math.min(fontScale,2);ctx.globalAlpha=s.alpha??1;
    ctx.beginPath();
    if(s.x){let moved=false;for(let i=0;i<n;i++){const x=s.x[i];if(x<xMin||x>xMax)continue;const px=xp(x),py=yp(s.values[i]*gain);if(!moved){ctx.moveTo(px,py);moved=true;}else ctx.lineTo(px,py);}}
    else {
      const start=Math.max(0,Math.floor((xMin-origin)*fs)),end=Math.min(n,Math.ceil((xMax-origin)*fs)+1);
      const stride=Math.max(1,Math.floor((end-start)/w));let moved=false;
      for(let i=start;i<end;i+=stride){
        if(stride===1){const px=xp(origin+i/fs),py=yp(s.values[i]*gain);if(!moved){ctx.moveTo(px,py);moved=true;}else ctx.lineTo(px,py);}
        else {let low=Infinity,high=-Infinity,li=i,hi=i;for(let j=i;j<Math.min(i+stride,end);j++){const v=s.values[j]*gain;if(v<low){low=v;li=j;}if(v>high){high=v;hi=j;}}
          for(const j of li<hi?[li,hi]:[hi,li]){const px=xp(origin+j/fs),py=yp(s.values[j]*gain);if(!moved){ctx.moveTo(px,py);moved=true;}else ctx.lineTo(px,py);}}
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha=1;
  for(const m of markers){if(m.x<xMin||m.x>xMax)continue;ctx.fillStyle='#2d4757';ctx.font=`600 ${11*fontScale}px "Segoe UI",Arial`;ctx.textAlign='center';ctx.textBaseline='top';ctx.fillText(m.label,xp(m.x),top+4*fontScale);}
  ctx.restore();ctx.font=`${12*fontScale}px "Segoe UI",Arial`;ctx.fillStyle='#365165';ctx.textAlign='center';ctx.textBaseline='bottom';ctx.fillText(xLabel,left+w/2,height-1);
  ctx.save();ctx.translate(11*fontScale,top+h/2);ctx.rotate(-Math.PI/2);ctx.textBaseline='top';ctx.fillText(yLabel,0,0);ctx.restore();
  return {left,right,top,bottom,width:w,height:h,xMin,xMax};
}
export function spectrumOptions(result,color=COLORS.tones){
  const max=Math.max(...result.power,1e-30);
  return {series:[{values:result.power,x:result.frequency,gain:1/max,color,width:1.6}],xMin:0,xMax:800,yMin:0,yMax:1.08,xLabel:'Частота, Гц',yLabel:'СПМ, отн. ед.'};
}
export function signalSeries(result, visibility, origin=0){
  const s=[{values:result.signal,color:COLORS.sum,origin,width:1.1}];
  if(visibility.tones)s.push({values:result.tones,color:COLORS.tones,origin,width:1,alpha:.85});
  if(visibility.murmur)s.push({values:result.murmur,color:COLORS.murmur,origin,width:1,alpha:.95});
  if(visibility.noise)s.push({values:result.noise,color:COLORS.noise,origin,width:.7,alpha:.6});
  return s;
}
export function rangeFor(result){return Math.max(1,Math.ceil(peak(result.signal)*1.12*2)/2);}
export function detailOptions(result,index,visibility){
  const m=result.marks[index]||result.marks[0],range=rangeFor(result);
  return {series:signalSeries(result,visibility,-m.s1),xMin:-.035,xMax:m.period+.015,yMin:-range,yMax:range,
    shades:[{start:0,end:.1,color:'#087f8c0c'},{start:.1,end:m.s2-m.s1,color:'#ec962b08'},{start:m.s2-m.s1,end:m.s2End-m.s1,color:'#087f8c0c'}],
    markers:[{x:.05,label:'S1'},{x:m.s2-m.s1+(m.s2End-m.s2)/2,label:'S2'}],xLabel:'Время от S1, с'};
}
export function overviewOptions(result,index,visibility){
  const range=rangeFor(result),m=result.marks[index]||result.marks[0];
  return {series:signalSeries(result,visibility),xMin:0,xMax:result.metrics.duration,yMin:-range,yMax:range,
    markers:result.marks.flatMap(m=>[{x:m.s1+.035,label:'S1'},{x:m.s2+.025,label:'S2'}]),
    selected:[m.s1,m.nextS1]};
}
export async function exportFigure(result,params,presetName,visibility,index){
  const canvas=document.createElement('canvas');canvas.width=1800;canvas.height=1250;
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1800,1250);
  ctx.fillStyle='#192f40';ctx.font='600 32px "Segoe UI",Arial';ctx.fillText('Моделирование ФКГ',55,55);
  ctx.font='20px "Segoe UI",Arial';ctx.fillStyle='#486172';ctx.fillText(`${presetName} · ЧСС ${params.hr} уд/мин · ks ${params.ks} · Fs 4000 Гц · Реализация ${params.seed}`,55,94);
  ctx.fillStyle='#192f40';ctx.font='600 23px "Segoe UI",Arial';ctx.fillText('Фонокардиограмма',55,144);
  let legendX=1090;ctx.font='17px "Segoe UI",Arial';
  for(const [label,color] of [['ФКГ',COLORS.sum],['Тоны',COLORS.tones],['Шум',COLORS.murmur],['Помеха',COLORS.noise]]){ctx.strokeStyle=color;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(legendX,138);ctx.lineTo(legendX+24,138);ctx.stroke();ctx.fillStyle='#40586a';ctx.fillText(label,legendX+32,144);legendX+=145;}
  const off=document.createElement('canvas');off.width=1690;off.height=435;
  drawPlot(off.getContext('2d'),1690,435,{...overviewOptions(result,index,visibility),fontScale:2.4});ctx.drawImage(off,55,165);
  ctx.fillStyle='#192f40';ctx.font='600 23px "Segoe UI",Arial';ctx.fillText(`Один сердечный цикл · ${index+1}`,55,655);ctx.fillText('Спектр',930,655);
  off.width=815;off.height=420;drawPlot(off.getContext('2d'),815,420,{...detailOptions(result,index,visibility),fontScale:2.4});ctx.drawImage(off,55,677);
  drawPlot(off.getContext('2d'),815,420,{...spectrumOptions(result),fontScale:2.4});ctx.drawImage(off,930,677);
  ctx.font='18px "Segoe UI",Arial';ctx.fillStyle='#486172';
  const m=params.murmurs[0];ctx.fillText(`ОСШ ${params.snr} дБ · Неравномерность ${params.cv}% · Дыхание ${params.respHz} Гц · Расщепление ${params.splitExhale}/${params.splitInhale} мс`,55,1146);
  ctx.fillText(params.murmurEnabled?`Шум: ${m.phase==='sys'?'систола':m.phase==='dia'?'диастола':'весь цикл'} · Степень ${m.grade}/VI · ${m.carrier==='saw'?`Пила ${m.sawHz} Гц`:`Полоса ${m.low}–${m.high} Гц`} · Участков: ${params.murmurs.length}`:'Сердечный шум выключен',55,1182);
  ctx.font='16px "Segoe UI",Arial';ctx.fillText('СПМ нормирована на собственный максимум. Исходные отсчёты и полный набор параметров доступны в CSV/JSON.',55,1222);
  return new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
}
