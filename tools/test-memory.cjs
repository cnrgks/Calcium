'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),vm=require('vm');
const {memoryPressure,chooseSleepTabs}=require('../memory-policy'),{createWorkQueue}=require('../bounded-work-queue'),{readBoundedJson}=require('../bounded-json');
(async()=>{
 assert(memoryPressure({total:8*1024**3,free:512*1024**2}));assert(!memoryPressure({total:8*1024**3,free:4*1024**3}));assert(!memoryPressure({total:NaN,free:0}));
 const now=1e7,tabs=Array.from({length:10},(_,id)=>({id,live:true,lastActive:now-120000-id*1000}));tabs[0].active=true;tabs[1].audible=true;tabs[2].protected=true;tabs[3].loading=true;
 const pressure=chooseSleepTabs(tabs,{now,pressure:true});assert.deepEqual(pressure.map(t=>t.id),[9,8,7]);assert.equal(chooseSleepTabs(tabs,{now}).length,0);assert.deepEqual(chooseSleepTabs(tabs,{now,force:true}).map(t=>t.id),[9,8,7,6,5,4]);assert.equal(chooseSleepTabs(tabs.slice(0,3),{now,pressure:true}).length,0);
 const few=[{live:true,active:true,lastActive:0},{live:true,lastActive:now-600000},{live:true,lastActive:now-120000}];
 assert.deepEqual(chooseSleepTabs(few,{now,pressure:true}),[few[1]]);
 assert.equal(chooseSleepTabs(Array.from({length:6},()=>few[1]),{now,pressure:true}).length,6);
 // Exercise the actual main-process policy with real protection flags and mocked WebContents.
 const source=fs.readFileSync(path.join(__dirname,'..','main.js'),'utf8'),w={},list=Array.from({length:12},(_,id)=>({id,w,url:'https://site'+id+'.test/',lastActive:now-120000-id*1000,view:{webContents:{getURL:()=> 'https://site'+id+'.test/',isBeingCaptured:()=>id===4}}}));
 list[1].formDirty=true;list[2].mediaPermission=true;list[3].audible=true;list[5].loading=true;const downloads=[{tabId:6,state:'progressing'}],destroyed=[];
 const ctx={settings:{sleepTabs:true,memorySaver:true,sleepMinutes:10,sleepExcludedSites:['site7.test']},W:w,activeId:0,os:{totalmem:()=>8*1024**3,freemem:()=>512*1024**2},memoryPressure,chooseSleepTabs:(items,options)=>chooseSleepTabs(items,{...options,now}),allTabs:()=>list,calciumSite:url=>new URL(url).hostname,downloads,inWin:(_w,fn)=>fn(),captureNavigation:()=>null,destroyView:t=>{destroyed.push(t.id);t.view=null;},pushState(){},Set};vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('function tabSleepExcluded('),source.indexOf('// ---------------------------------------------------------------- Bookmarks')),ctx);ctx.sleepIdleTabs();assert.deepEqual(destroyed,[11,10,9]);assert(list.slice(0,8).every(t=>t.view));ctx.settings.sleepTabs=false;ctx.sleepIdleTabs();assert.equal(destroyed.length,3);
 // Tab-specific protection does not spread to other tabs on the same site.
 list[8].autoSleepExcluded=true;ctx.sleepIdleTabs(true);assert(list[8].view,'keep-awake protects the selected tab');
 list[8].autoSleepExcluded=false;ctx.sleepIdleTabs(true);assert(!list[8].view,'turning protection off makes the tab eligible again');
 assert(ctx.tabSleepExcluded(list[7]),'existing site policy is still inherited');list[7].autoSleepExcluded=false;assert(!ctx.tabSleepExcluded(list[7]),'explicit tab override applies only to that tab');
 list[5].view.webContents.isLoadingMainFrame=()=>false;
 ctx.sleepIdleTabs(true);assert(!list[5].view,'background frame loading does not pin the entire tab');
 assert(list[1].view&&list[2].view&&list[3].view&&list[4].view);
 // Capacity, concurrency and cancellation with an in-flight fetch-style task.
 const queue=createWorkQueue({concurrency:1,capacity:2});let release,started=0;const owner={};const first=queue.run(signal=>new Promise(resolve=>{started++;release=resolve;signal.addEventListener('abort',()=>resolve(null));}),{owner});const second=queue.run(()=>{started++;return 2;},{owner});const third=queue.run(()=>3);assert.equal(await queue.run(()=>4),null);await Promise.resolve();assert.equal(started,1);queue.cancel(owner);assert.equal(await first,null);assert.equal(await second,null);assert.equal(await third,3);assert.equal(started,1);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'calcium-json-test-'));try{const file=path.join(dir,'data.json');fs.writeFileSync(file,JSON.stringify([1,2,3]));assert.deepEqual(readBoundedJson(file,100,[]),[1,2,3]);assert.deepEqual(readBoundedJson(file,2,[]),[]);fs.writeFileSync(file,'{broken');assert.equal(readBoundedJson(file,100,null),null);}finally{fs.rmSync(dir,{recursive:true,force:true});}
 console.log('PASS: gradual pressure sleeping, active/form/media/capture/download/site exclusions, bounded cancellable jobs and bounded JSON.');
})().catch(e=>{console.error(e);process.exitCode=1});
