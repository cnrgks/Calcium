'use strict';
// Live smoke test. Use an isolated, disposable Calcium profile. Never submit a form.
const {app}=require('electron'),fs=require('fs'),path=require('path'),Module=require('module');
const profile=process.env.CALCIUM_PROFILE;if(!profile)throw Error('Use run-electron-tests');

process.env.CALCIUM_TEST_MODE='1';
fs.writeFileSync(path.join(profile,'ayarlar.json'),JSON.stringify({firstRunDone:true,language:'tr'}));
const entry=path.resolve(__dirname,'..','main.js'),m=new Module(entry,module);
m.filename=entry;m.paths=Module._nodeModulePaths(path.dirname(entry));
m._compile(fs.readFileSync(entry,'utf8')+'\nmodule.exports.test={ready:mainBlockReady,windows:()=>windows,newTab};',entry);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const measure=async()=>{
 const s=window[Symbol.for('calcium.volume')],el=document.querySelector('video,audio');
 const source=s?.linked.get(el);
 if(!source)return {connected:false,context:s?.ctx?.state};
 const meters=[source,s.limit].map(node=>{const meter=s.ctx.createAnalyser();node.connect(meter);return meter;});
 const power=[0,0],samples=new Float32Array(2048);
 for(let i=0;i<35;i++){
  await new Promise(r=>setTimeout(r,45));
  meters.forEach((meter,j)=>{meter.getFloatTimeDomainData(samples);for(const x of samples)power[j]+=x*x;});
 }
 return {gain:s.gain.gain.value,input:power[0],output:power[1],ratio:Math.sqrt(power[1]/power[0])};
};
(async()=>{
 await app.whenReady();const api=m.exports.test;await api.ready;
 while(!api.windows()[0]?.tabs.length)await wait(100);
 let failures=0;
 for(const url of ['https://demo.turnstile.workers.dev/','https://videojs.com/','https://www.w3schools.com/html/html5_audio.asp','https://www.w3schools.com/html/html5_video.asp','https://www.youtube.com/watch?v=M7lc1UVf-VE']){
  console.log('SITE',url);
  const tab=api.newTab(url),wc=tab.view.webContents;
  wc.setAudioMuted(true);
  wc.on('did-fail-load',(_event,code,message,_url,main)=>{if(main)console.log('LOAD',code,message);});
  wc.on('console-message',e=>{if(/Calcium volume|Turnstile|CORS.*audio|TypeError/i.test(e.message))console.log('notice',e.message.slice(0,115),e.sourceId?.split('?')[0]?.slice(0,60),e.lineNumber);});
  await wait(url.includes('turnstile')?12000:6500);
  try{
   console.log(await wc.executeJavaScript('[document.title,document.readyState]'));
   if(url.includes('turnstile')){
    const widget=await wc.executeJavaScript(`({frames:document.querySelectorAll('iframe').length,completed:!!document.querySelector('[name="cf-turnstile-response"]')?.value})`);
    console.log('widget',widget);if(!widget.completed)failures++;
    continue;
   }
   console.log(await wc.executeJavaScript(`(async()=>{const el=document.querySelector('video,audio');if(!el)return 'no player';el.volume=.1;el.loop=true;el.play().catch(()=>{});return [el.currentSrc.split('/').slice(0,3).join('/'),el.crossOrigin,el.readyState,el.error?.code]})()`,true));
   await tab.w.ui.webContents.executeJavaScript(`(()=>{
    const slider=volumePanel({volume:100,volumeMax:600}).querySelector('input');
    slider.value='200';slider.dispatchEvent(new Event('change'));
   })()`);await wait(1800);
   if(tab.volume!==200)throw Error('Volume slider IPC failed');
   const result=await wc.executeJavaScriptInIsolatedWorld(1013,[{code:'('+measure+')()'}]);
   console.log('measurement',result);
   if(!(result.input>0&&Math.abs(result.ratio-2)<.08))failures++;
  }catch(e){failures++;console.log('ERROR',e.message);}
 }
 app.exit(failures?1:0);
})().catch(e=>{console.error(e);app.exit(1);});
setTimeout(()=>app.exit(2),180000);
