'use strict';
const {app}=require('electron');
const fs=require('fs'),path=require('path'),os=require('os'),http=require('http'),Module=require('module'),assert=require('assert/strict');
const {monitorEventLoopDelay}=require('perf_hooks');
const profile=process.env.CALCIUM_PROFILE;
if(!profile||path.dirname(profile)!==os.tmpdir()||!path.basename(profile).startsWith('calcium-startup-test-')){console.error('Use run-electron-tests');process.exit(1);}
process.env.CALCIUM_TEST_MODE='1';
process.env.CALCIUM_TEST_DISPLAY='0';
app.setPath('downloads',profile);
app.disableHardwareAcceleration();
fs.writeFileSync(path.join(profile,'ayarlar.json'),JSON.stringify({firstRunDone:true,askDownloadLocation:false,restoreSession:false}));
const entry=path.resolve(__dirname,'../main.js'),m=new Module(entry,module);
m.filename=entry;m.paths=Module._nodeModulePaths(path.dirname(entry));
// Simulate the old progress dispatch without changing the installed application.
const source=fs.readFileSync(entry,'utf8').replace('scheduleDownloadProgress();',
 "if(global.legacyProgress){forEachWin(()=>schedulePush());notifyPages('downloads');}else scheduleDownloadProgress();")
 .replace("function send(ch, data) {","function send(ch, data) { if(ch==='state'&&global.stats){global.stats[data.tabs?'full':'partial']++;global.stats.bytes+=Buffer.byteLength(JSON.stringify(data));}")
 .replace('async function downloadsList(details = true) {','async function downloadsList(details = true) {if(global.stats)global.stats.lists++;');
m._compile(source+'\nmodule.exports={ready:mainBlockReady,windows,uboBackground,newTab,downloads,showDownloadsPanel,settings};',entry);
const api=m.exports,sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await sleep(40);}throw Error('Timeout: '+fn);};
const block=Buffer.alloc(256*1024,65);
const server=http.createServer((req,res)=>{
 if(req.url.startsWith('/file')){
  res.writeHead(200,{'Content-Disposition':'attachment; filename="sample.bin"','Content-Type':'application/octet-stream','Content-Length':128*block.length});
  let remaining=128;
  const timer=setInterval(()=>{
   const burst=req.url.includes('fast')?16:1;
   for(let n=0;n<burst&&!res.writableNeedDrain;n++){
    res.write(block);
    if(!--remaining){clearInterval(timer);res.end();return;}
   }
  },req.url.includes('fast')?1:25);
  res.on('close',()=>clearInterval(timer));return;
 }
 if(req.url==='/slow')return;
 res.setHeader('Content-Type','text/html');res.end('<title>probe</title><main>ok</main>');
});
const timer=setTimeout(()=>{console.error('test timeout');app.exit(1);},90000);
(async()=>{
 await app.whenReady();await api.ready;await until(()=>api.windows[0]?.tabs.length);
 const w=api.windows[0],bg=api.uboBackground();assert(bg);assert.equal(api.settings.askDownloadLocation,false);
 assert.equal(app.getPath('downloads'),profile);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 await bg.executeJavaScript("µBlock.appendUserFilters('||127.0.0.1^*/blocked-probe$xhr')");
 w.ses.webRequest.onErrorOccurred({urls:[origin+'/*']},d=>console.log('request failed',d.error,d.url,api.uboBackground()?.id));
 bg.on('render-process-gone',(_e,d)=>console.log('filter exited',d.reason));
 const profileFilter=process.env.CALCIUM_FILTER_PROFILE==='1';
 if(profileFilter){
  bg.debugger.attach('1.3');
  await bg.debugger.sendCommand('Profiler.enable');
  await bg.debugger.sendCommand('Profiler.setSamplingInterval',{interval:3000});
 }
 const original=bg.executeJavaScript.bind(bg);
 bg.executeJavaScript=async code=>{
  const t=performance.now();
  try {
   const probe=code.startsWith('self.calciumPrivateFilter(')&&code.includes('/ping?');
   const result=await original(probe?'(()=>{const start=performance.now(),result='+code+';return {result,ms:performance.now()-start}})()':code);
   if(probe){
    if(global.stats){
     global.stats.maxRuleMs=Math.max(global.stats.maxRuleMs,result.ms);
     global.stats.maxRoundTripMs=Math.max(global.stats.maxRoundTripMs,Math.round(performance.now()-t));
    }
    return result.result;
   }
   if(performance.now()-t>100)console.log('slow background',Math.round(performance.now()-t),code.slice(0,25));
   if(code.startsWith('self.calciumPrivateFilter(')&&result?.includes(true))console.log('blocked by rules',result.length);
   return result;
  }catch(e){console.log('bg evaluation rejected',e.message,code.slice(0,35));throw e;}
 };
 bg.on('console-message',e=>{if(e.level==='error')console.log('bg error',e.message.slice(0,150));});
 const slow =api.newTab(origin+'/slow');
 const page=api.newTab(origin+'/ok'),wc=page.view.webContents;
 await until(()=>wc.getURL()===origin+'/ok'&&!wc.isLoading());
 assert(slow.view.webContents.isLoading());slow.view.webContents.stop();
 console.log('PASS: an unanswered document does not block another tab');
 const checkBlocked=()=>wc.executeJavaScript("fetch('/blocked-probe').then(()=>false,()=>true)");
 assert(await checkBlocked(),'test filter is active');
 for(let i=0;i<90;i++)api.downloads.push({id:'old'+i,t:Date.now(),file:entry,name:'old'+i+'.txt',state:'completed',url:origin+'/old',total:1000,received:1000});
 const panel=api.showDownloadsPanel(),pw=panel.webContents;
 await until(()=>!pw.isLoading()&&pw.executeJavaScript('document.querySelectorAll(".dl").length===90').catch(()=>false));
 await pw.executeJavaScript("window.rebuilds=0;new MutationObserver(()=>window.rebuilds++).observe(document.getElementById('list'),{childList:true});void 0");
 pw.debugger.attach('1.3');
 await pw.debugger.sendCommand('Performance.enable');
 async function panelTime(){
  const {metrics}=await pw.debugger.sendCommand('Performance.getMetrics');
  return metrics.find(m=>m.name==='TaskDuration').value*1000;
 }
 async function measure(legacy,open=true,mode='paced'){
  const baseline=mode==='idle';
  const before=open?await panelTime():0;
  global.legacyProgress=legacy;
  const loop=monitorEventLoopDelay({resolution:10});loop.enable();
  if(profileFilter)await bg.debugger.sendCommand('Profiler.start');
  const start=performance.now(),latency=[];
  let events=0,done=false;
  if(!baseline)w.ses.once('will-download',(_e,item)=>{item.on('updated',()=>events++);item.once('done',(_e,state)=>{done=state;});});
  if(open)await pw.executeJavaScript('window.rebuilds=0;window.longTasks=[];window.monitor=new PerformanceObserver(l=>longTasks.push(...l.getEntries().map(e=>e.duration)));monitor.observe({entryTypes:["longtask"]});void 0');
  global.stats={full:0,partial:0,bytes:0,lists:0,maxRuleMs:0,maxRoundTripMs:0};
  console.log('filter state',await original('[typeof self.calciumPrivateFilter,µBlock.readyToFilter]'));
  if(!baseline){
   wc.downloadURL(origin+'/file?'+mode+legacy);
   await until(()=>done||api.downloads[0].item);
  }
  while(!done&&performance.now()-start<(baseline?3300:16000)){
   const t=performance.now();
   const status=await wc.executeJavaScript("fetch('/ping?q='+Math.random()).then(r=>r.status).catch(()=>0)");
   if(!status)throw Error('Ping failed during download');
   assert.equal(status,200);latency.push(Math.round(performance.now()-t));await sleep(100);
  }
  if(!baseline){assert.equal(done,'completed');assert.equal(fs.statSync(api.downloads[0].file).size,block.length*128);}
  await sleep(650);loop.disable();
  latency.sort((a,b)=>a-b);
  const result={mode,panelTaskMs:open?Math.round(await panelTime()-before):0,elapsedMs:Math.round(performance.now()-start),...global.stats,events,rebuilds:open?await pw.executeJavaScript('window.rebuilds'):0,longTasks:open?await pw.executeJavaScript('monitor.disconnect();longTasks'):[],p95ms:latency[Math.floor(latency.length*.95)],maxLoopMs:Math.round(loop.max/1e6)};
  if(profileFilter){
   const {profile}=await bg.debugger.sendCommand('Profiler.stop');
   const counts=new Map();
   for(const node of profile.nodes){
    const f=node.callFrame,key=f.functionName+'@'+f.url.split('/').pop()+':'+(f.lineNumber+1);
    counts.set(key,(counts.get(key)||0)+(node.hitCount||0));
   }
   result.filterCPU=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,8);
  }
  global.stats=null;console.log(legacy?'legacy':'current',JSON.stringify(result));return result;
 }
 await measure(false,true,'idle');
 const current=await measure(false),old=await measure(true);
 assert(current.partial>0);assert(current.lists<old.lists);assert(current.full<old.full);
 pw.debugger.detach();panel.close();await sleep(400);
 console.log('Panel closed');
 const closed=await measure(false,false);
 assert.equal(closed.lists,0);
 await measure(false,false,'fast');
 await measure(false,false,'idle');
 if(profileFilter)bg.debugger.detach();
 // One delayed filter response, without a download or a renderer crash.
 const evaluate=bg.executeJavaScript;
 let delayed=false;
 bg.executeJavaScript=async code=>{
  if(!delayed&&code.startsWith('self.calciumPrivateFilter(')&&code.includes('delayed-probe')){
   delayed=true;await sleep(2500);
  }
  return evaluate(code);
 };
 assert.equal(await wc.executeJavaScript("fetch('/delayed-probe').then(r=>r.status)"),200);
 assert(delayed);bg.executeJavaScript=evaluate;
 // A renderer loss is different from a thrown filter call or a normal tab crash.
 console.log('filter before loss',bg.id,bg.getOSProcessId());
 const crashTime=performance.now();bg.forcefullyCrashRenderer();await sleep(200);
 for(let i=0;i<3;i++){
  const url=origin+'/after'+i,tab=api.newTab(url),view=tab.view.webContents;
  let failure;view.on('did-fail-load',(_,code,msg,u,main)=>{if(main)failure={code,msg};});
  await until(()=>failure||view.getURL()===url&&!view.isLoading(),18000);
  assert(!failure,JSON.stringify(failure));
  assert.equal(await view.executeJavaScript('document.querySelector("main")?.textContent'),'ok');
  const filter=api.uboBackground();
  console.log('after loss',i,JSON.stringify({elapsed:Math.round(performance.now()-crashTime),failure,url:view.getURL(),loading:view.isLoading(),filter:filter?.id,crashed:filter?.isCrashed()}));await sleep(500);
 }
 assert(await checkBlocked(),'filter survives renderer loss');
 console.log('PASS: three new documents and a blocked request after renderer recovery');
 clearTimeout(timer);app.exit(0);
})().catch(e=>{console.error(e);app.exit(1);});
