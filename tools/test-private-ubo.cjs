'use strict';
const assert=require('assert');const {attachPrivateUBlock}=require('../private-ubo');
(async()=>{
 let listener;const lookups=[],batches=[];
 const background={executeJavaScript:async code=>{if(!code.startsWith('self.calciumPrivateFilter('))return;const batch=JSON.parse(code.slice('self.calciumPrivateFilter('.length,-1));batches.push(...batch);return batch.map(d=>d.url.includes('blocked') );}};
 const contents={fromId:id=>{assert(Number.isInteger(id)&&id>0,'Never pass missing/invalid IDs into Electron');lookups.push(id);if(id===7)return {isDestroyed:()=>false,getURL:()=> 'https://www.youtube.com/'};if(id===8)return {isDestroyed:()=>true,getURL:()=>{throw Error('Destroyed contents accessed');}};return null;}};
 await attachPrivateUBlock({webRequest:{onBeforeRequest:(_filter,fn)=>listener=fn}},()=>background,contents);
 const ids=[undefined,null,0,-1,NaN,1.5,'7',999,8,7];let completed=0;
 const answers=await Promise.all(ids.map((webContentsId,i)=>new Promise(resolve=>listener({webContentsId,url:'https://cdn.example/'+(i%2?'blocked':'allowed')+'.js',resourceType:'script',referrer:'https://www.youtube.com/'},decision=>{completed++;resolve(decision.cancel);}))));
 assert.equal(completed,ids.length);assert.deepEqual(lookups,[999,8,7]);assert.equal(batches.length,ids.length);assert(batches.every(d=>d.top==='https://www.youtube.com/'&&d.document==='https://www.youtube.com/'));assert.deepEqual(answers,ids.map((_,i)=>!!(i%2)));
 const evaluate=background.executeJavaScript;
 let installed=false;
 background.executeJavaScript=async code=>{
  if(!code.startsWith('self.calciumPrivateFilter(')){installed=true;return;}
  if(!installed)throw Error('filter lost after reload');
  return evaluate(code);
 };
 const check=url=>new Promise(resolve=>listener({url,resourceType:'mainFrame'},r=>resolve(r.cancel)));
 assert.deepEqual(await Promise.all([check('https://allowed.example'),check('https://blocked.example')]),[false,true]);
 assert(installed);
 // Both sessions share a single background. No request may leak past the
 // filter while the renderer restarts, including batches over the IPC limit.
 const bg=new (require('events').EventEmitter)();
 let crashed=true,ready=false,reloads=0,restored=0;
 Object.assign(bg,{
  isDestroyed:()=>false,isLoadingMainFrame:()=>false,isCrashed:()=>crashed,
  reload(){reloads++;crashed=false;},
  executeJavaScript:async code=>code.includes('!!self.µBlock')?ready:evaluate(code)
 });
 async function session(prepare){
  let request;
  await attachPrivateUBlock({webRequest:{onBeforeRequest:(_,fn)=>request=fn}},()=>bg,contents,prepare,prepare?null:()=>restored++);
  return url=>new Promise(resolve=>request({resourceType:'mainFrame',url},reply=>resolve(reply.cancel)));
 }
 const normal=await session(),privateRequest=await session(async()=>{});
 bg.emit('render-process-gone',{}, {reason:'crashed'});
 const probes=Array.from({length:150},(_,i)=>(i%2?normal:privateRequest)('https://'+(i%3?'allowed':'blocked')+'.example'));
 await new Promise(resolve=>setTimeout(resolve,30));
 assert.equal(restored,0);ready=true;
 assert.deepEqual(await Promise.all(probes),probes.map((_,i)=>i%3===0));
 assert.equal(reloads,1);assert.equal(restored,1);
 bg.executeJavaScript=async()=>{throw Error('unavailable');};
 assert.equal(await normal('https://allowed.example'),true,'unavailable filter fails closed');
 console.log('PASS: ownerless/invalid/destroyed webContents requests complete once, retain request context and remain filtered.');
})().catch(e=>{console.error(e);process.exitCode=1});
