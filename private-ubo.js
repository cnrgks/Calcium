'use strict';
// Electron cannot load extensions into an in-memory session. Private requests
// use the already loaded uBO engines, without registering private tabs, loggers,
// cookies or page stores in the persistent extension session. No second engine.
const install = `(async()=>{
 const [{default:engine},{FilteringContext},rules]=await Promise.all([
  import('./js/static-net-filtering.js'),import('./js/filtering-context.js'),import('./js/filtering-engines.js')]);
 self.calciumPrivateFilter=batch=>batch.map(d=>{
  if(!µBlock.readyToFilter)throw Error('uBO not ready');
  if(µBlock.getNetFilteringSwitch(d.document)===false)return false;
  const c=new FilteringContext().setType(d.type).setURL(d.url).setDocOriginFromURL(d.document).setTabOriginFromURL(d.top);
  let result=rules.sessionURLFiltering.evaluateZ(c.getTabHostname(),d.url,d.type);
  if(result===0&&µBlock.userSettings.advancedUserEnabled)result=rules.sessionFirewall.evaluateCellZY(c.getTabHostname(),c.getHostname(),d.type);
  if(result===0||result===3)result=engine.matchRequest(c);
  return result===1;
 });
})()`;
// Normal and private sessions use the same extension renderer. Keep one
// recovery job per renderer and keep requests behind the filter until ready.
const recovering = new WeakMap();
const recoveryHooks = new WeakMap();
const recoveredAt = new WeakMap();
const RECOVERY_MS = 15000, FILTER_MS = 8000;
function recover(bg) {
 if(recovering.has(bg))return recovering.get(bg);
 const job=(async()=>{
  if(bg.isCrashed())bg.reload();
  const deadline=Date.now()+RECOVERY_MS;
  while(Date.now()<deadline&&!bg.isDestroyed()){
   await new Promise(resolve=>setTimeout(resolve,100));
   if(bg.isDestroyed()||bg.isCrashed()||bg.isLoadingMainFrame())continue;
   try{
    if(!await bg.executeJavaScript('!!self.µBlock?.readyToFilter'))continue;
    await bg.executeJavaScript(install);
    recoveredAt.set(bg,performance.now());
    recoveryHooks.get(bg)?.();
    return true;
   } catch {}
  }
  return false;
 })().catch(()=>false);
 let timer;
 const bounded=Promise.race([job,new Promise(resolve=>{
  timer=setTimeout(()=>resolve(false),RECOVERY_MS);
 })]).finally(()=>{clearTimeout(timer);recovering.delete(bg);});
 recovering.set(bg,bounded);
 return bounded;
}
async function attachPrivateUBlock(ses, getBackground, webContents, prepareDocument, afterRecovery) {
 const bg=getBackground();if(!bg)throw Error('uBO background is unavailable');
 await bg.executeJavaScript(install);
 if(afterRecovery)recoveryHooks.set(bg,afterRecovery);
 if(!prepareDocument)bg.on?.('render-process-gone',(_event,details)=>{
  if(!bg.isDestroyed()&&details.reason!=='clean-exit')recover(bg);
 });
 const types={mainFrame:'main_frame',subFrame:'sub_frame',xhr:'xmlhttprequest',webSocket:'websocket',cspReport:'csp_report'};
 let queue=[],scheduled=false,reinstallAfter=0;
 // A reloaded extension loses the injected filter. Retry the same batch
 // once after installing it again, never allowing an unchecked request.
 async function evaluate(background, code){
  if(recovering.has(background)||background.isCrashed?.()){
   if(!await recover(background))throw Error('Filter recovery failed');
  }
  try { return await background.executeJavaScript(code); }
  catch(error){
   if(recovering.has(background)||background.isCrashed?.()){
    if(!await recover(background))throw error;
    return background.executeJavaScript(code);
   }
   if(Date.now()<reinstallAfter)throw error;
   reinstallAfter=Date.now()+2000;
   await background.executeJavaScript(install);
   return background.executeJavaScript(code);
  }
 }
 function flush(){
  const batch=queue.splice(0,64);if(!batch.length){scheduled=false;return;}
  let background;
  try { background=getBackground(); } catch {}
  const done=results=>{
   batch.forEach((r,i)=>{
    const cancel=results?.[i]!==false;
    const reply=()=>{try{r.callback({cancel})}catch{}};
    if(!cancel&&prepareDocument&&r.details.resourceType==='mainFrame')Promise.resolve().then(()=>prepareDocument(r.details)).then(reply,reply);
    else reply();
   });
   if(queue.length)setImmediate(flush);else scheduled=false;
  };
  if(!background){done();}else{
   // Batch IPC to avoid one renderer evaluation per resource. The transient
   // request objects are not stored by uBO and never enter its request logger.
   // A list refresh can temporarily occupy the extension's JS thread.
   // Bound waiting across the entire queue, not once per stalled batch.
   const since=Math.max(batch[0].queuedAt,recoveredAt.get(background)||0);
   const remaining=FILTER_MS-(performance.now()-since);
   if(remaining<=0&&!recovering.has(background)){done();return;}
   let finished=false,timer;
   const finish=results=>{
    if(finished)return;
    finished=true;
    clearTimeout(timer);
    done(results);
   };
   timer=setTimeout(()=>{
    // Renderer loss can occur while the batch is in flight.
    if(recovering.has(background))timer=setTimeout(finish,RECOVERY_MS+1000);
    else finish();
   },Math.max(0,remaining));
   evaluate(background,`self.calciumPrivateFilter(${JSON.stringify(batch.map(r=>r.data))})`).then(finish,()=>finish());
  }
 }
 ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>{
  if(queue.length>=2048){callback({cancel:true});return;}
  // Service-worker and session-owned requests can have no WebContents ID.
  // Electron's native fromId binding rejects undefined before returning null.
  const id=details.webContentsId;
  let pageUrl='',frameUrl='';
  try {
   const wc=Number.isInteger(id)&&id>0?webContents.fromId(id):null;
   if(wc&&!wc.isDestroyed())pageUrl=wc.getURL();
   frameUrl=details.frame?.url;
  }
  catch { callback({cancel:true});return; }
  const top=details.resourceType==='mainFrame'?details.url:pageUrl||details.referrer||details.url;
  const document=frameUrl||details.referrer||top;
  queue.push({queuedAt:performance.now(),callback,details,data:{url:details.url,type:types[details.resourceType]||details.resourceType||'other',document:details.resourceType==='mainFrame'?details.url:document,top}});
  if(!scheduled){scheduled=true;setImmediate(flush);}
 });
}
module.exports={attachPrivateUBlock};
