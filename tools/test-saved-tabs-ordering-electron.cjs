'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('fs'),path=require('path'),Module=require('module'),assert=require('assert');
const profile=process.env.CALCIUM_PROFILE;if(!profile)throw Error('Use run-electron-tests');
process.on('uncaughtException',error=>{console.error(error);app.exit(1);});
process.env.CALCIUM_TEST_MODE='1';process.env.CALCIUM_TEST_DISPLAY=process.env.CALCIUM_CAPTURE?'1':'0';app.disableHardwareAcceleration();
fs.writeFileSync(path.join(profile,'ayarlar.json'),JSON.stringify({firstRunDone:true,language:'tr',savedTabsEnabled:true,uiFont:'arial'}));
const entry=path.resolve(__dirname,'..','main.js'),m=new Module(entry,module);m.filename=entry;m.paths=Module._nodeModulePaths(path.dirname(entry));
m._compile(fs.readFileSync(entry,'utf8')+'\nmodule.exports.test={ready:mainBlockReady,windows:()=>windows,newTab,showSavedTabsPopup,tabArchive,sendTabToVault,showContextMenu,popups:()=>[...savedTabPopups.keys()]};',entry);
const pause=ms=>new Promise(r=>setTimeout(r,ms)),until=async fn=>{for(let i=0;i<180;i++){if(await fn())return;await pause(40);}throw Error('Timed out');};
(async()=>{
 await app.whenReady();const api=m.exports.test;await api.ready;await until(()=>api.windows()[0]?.tabs.length);const w=api.windows()[0];w.win.setSize(960,640);w.win.show();
 api.tabArchive().import({groups:['A','B','C'].map(name=>({name,tabs:[1,2,3].map(n=>({url:'https://example.com/'+name+n,title:name+n}))}))});
 const page=api.newTab(require('url').pathToFileURL(path.resolve('saved-tabs.html')).href);await until(()=>page.view&&!page.view.webContents.isLoading());const wc=page.view.webContents;const execute=wc.executeJavaScript.bind(wc);wc.executeJavaScript=async(source,...args)=>{try{return await execute(source,...args);}catch(error){console.error('Failed renderer script:',source);throw error;}};wc.on('console-message',event=>{if(event.level==='error'||event.level===3)console.error('Renderer:',event.message);});await until(()=>wc.executeJavaScript('document.querySelectorAll("#groups .card").length===3'));
 const groups=()=>api.tabArchive().data.groups.filter(g=>!g.deleted),id=name=>groups().find(g=>g.name===name).id;
 const pointer=async(type,point,source,shift=false)=>{if(!process.env.CI){wc.sendInputEvent({type,button:'left',clickCount:1,modifiers:shift?['shift']:[],...point});return;}const name={mouseDown:'pointerdown',mouseMove:'pointermove',mouseUp:'pointerup'}[type];await wc.executeJavaScript('('+JSON.stringify(source)+'?document.querySelector('+JSON.stringify(source)+'):document).dispatchEvent(new PointerEvent('+JSON.stringify(name)+',{bubbles:true,button:0,buttons:'+(type==='mouseUp'?0:1)+',pointerId:1,shiftKey:'+shift+',clientX:'+point.x+',clientY:'+point.y+'}))');};
 const drag=async(source,target,after=false,selectedCount=0)=>{console.log('Drag:',source,'to',target);await until(()=>wc.executeJavaScript('!busy&&!updateQueued')); await wc.executeJavaScript('document.querySelector('+JSON.stringify(source)+').scrollIntoView({block:"center"})');await pause(80);const src=await wc.executeJavaScript('(()=>{const r=document.querySelector('+JSON.stringify(source)+').getBoundingClientRect();return {x:Math.round(r.x+Math.min(r.width/2,60)),y:Math.round(r.y+r.height/2)};})()');await pointer('mouseDown',src,source);await pointer('mouseMove',{x:src.x+8,y:src.y+8});await until(()=>wc.executeJavaScript('!!archiveDrag?.started'));if(selectedCount){assert.equal(await wc.executeJavaScript('document.querySelectorAll(".archive-drag-ghost>div").length'),selectedCount);assert.equal(await wc.executeJavaScript('document.querySelectorAll(".row.drag-source").length'),selectedCount);}await pause(30);if(target==='#newGroupDrop'){assert.equal(await wc.executeJavaScript('!!document.querySelector("#newGroupDrop")'),false,'new group target hidden until top area');await pointer('mouseMove',{x:400,y:250});await wc.executeJavaScript('window.scrollTo(0,0)');await pause(60);const point=await wc.executeJavaScript('(()=>{const r=document.querySelector("#archive .tools").getBoundingClientRect();return {x:Math.round(r.left+50),y:Math.round(r.top+10)};})()');console.log('New-group target point:',JSON.stringify(point));await pointer('mouseMove',point);await until(()=>wc.executeJavaScript('!!document.querySelector("#newGroupDrop")'));const expandingHeight=await wc.executeJavaScript('(()=>{const drop=document.querySelector("#newGroupDrop"),animation=drop.getAnimations()[0];if(!animation)throw Error("Expansion animation missing");animation.pause();animation.currentTime=80;const h=drop.getBoundingClientRect().height;animation.play();return h;})()');assert(expandingHeight>0&&expandingHeight<90,'card expands through intermediate heights');await pause(240);}await wc.executeJavaScript('document.querySelector('+JSON.stringify(target)+').scrollIntoView({block:"center"})');await pause(60);const dst=await wc.executeJavaScript('(()=>{const r=document.querySelector('+JSON.stringify(target)+').getBoundingClientRect();return {x:Math.round(r.x+Math.min(r.width/2,60)),y:Math.round(r.y+'+(['middle','center'].includes(after)?'r.height/2':after?'r.height-4':'4')+')};})()');await pointer('mouseMove',dst,null,false);await pause(40);await pointer('mouseUp',dst,null,false);await until(()=>wc.executeJavaScript('!busy&&!archiveDrag&&!updateQueued'));await pause(140);};
 const undo=async(button=false)=>{
  await until(()=>wc.executeJavaScript('!busy&&!updateQueued&&!document.querySelector("#undo").disabled'));
  const revision=api.tabArchive().revision;
  if(button)await wc.executeJavaScript('document.querySelector("#undo").click()');
  else{
   wc.focus();
   wc.sendInputEvent({type:'keyDown',keyCode:'Z',modifiers:['control']});
   wc.sendInputEvent({type:'keyUp',keyCode:'Z',modifiers:['control']});
  }
  await until(()=>api.tabArchive().revision===revision+1);
  await until(()=>wc.executeJavaScript('!busy&&!updateQueued'));
 };
 const side=name=>'nav [data-group-id="'+id(name)+'"]';
 await wc.executeJavaScript(`window.groupMotion=0;const animateElement=Element.prototype.animate;
 Element.prototype.animate=function(frames,options){
  if(this.matches('nav [data-group-id],#groups .card')&&frames[0].transform&&options.duration>0)window.groupMotion++;
  return animateElement.call(this,frames,options);
 };void 0`);
 await drag(side('A'),side('C'),true);
 assert(await wc.executeJavaScript('window.groupMotion>0'),'neighbouring groups slide during drag');
 const beforeEdit=api.tabArchive().revision;
 assert(await wc.executeJavaScript(`document.querySelector('#search').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'z',ctrlKey:true}))`),'text fields retain native undo');
 assert.equal(api.tabArchive().revision,beforeEdit);
 assert.deepEqual(groups().map(g=>g.name),['B','C','A'],'edge drop reorders without merging');
 await undo();
 assert.deepEqual(groups().map(g=>g.name),['A','B','C']);
 await drag(side('A'),side('B'),'center');
 assert.deepEqual(groups().map(g=>g.name),['B','C']);
 await undo(true);
 assert.deepEqual(groups().map(g=>g.name),['A','B','C']);
 await drag('nav [data-group-id="'+id('C')+'"]','nav [data-group-id="'+id('A')+'"]',false);assert.deepEqual(groups().map(g=>g.name),['C','A','B']);
 await drag('#groups [data-group-id="'+id('C')+'"] h2','#groups .card[data-group-id="'+id('A')+'"] .row:last-child',true);assert.deepEqual(groups().map(g=>g.name),['A','C','B']);
 const first=groups().find(g=>g.name==='A').tabs[0].id,second=groups().find(g=>g.name==='A').tabs[1].id;
 await drag('[data-tab-id="'+second+'"]','[data-tab-id="'+first+'"]');assert.equal(groups().find(g=>g.name==='A').tabs[0].id,second);
 await drag('[data-tab-id="'+second+'"]','#groups .card[data-group-id="'+id('B')+'"] h2');assert(groups().find(g=>g.name==='B').tabs.some(t=>t.id===second));
 const groupB=groups().find(group=>group.name==='B');
 const [movingFirst,movingSecond]=groupB.tabs.map(tab=>tab.id);
 const lastB=groupB.tabs.at(-1).id;
 for(const tabId of [movingFirst,movingSecond])await wc.executeJavaScript('document.querySelector('+JSON.stringify('[data-tab-id="'+tabId+'"] a')+').dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true}))');
 await drag('[data-tab-id="'+movingFirst+'"]','[data-tab-id="'+lastB+'"]',true,2);
 assert.deepEqual(groups().find(group=>group.id===groupB.id).tabs.slice(-2).map(tab=>tab.id),[movingFirst,movingSecond]);
 await wc.executeJavaScript('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
 const splitSource=groups().find(g=>g.name==='A').tabs[0].id,oldCount=groups().length;await drag('[data-tab-id="'+splitSource+'"]','#newGroupDrop');assert.equal(groups().length,oldCount+1);assert.equal(groups()[0].tabs[0].id,splitSource);
 await wc.executeJavaScript('document.querySelector("#import").click()');await until(()=>wc.executeJavaScript('!!document.querySelector("dialog[open] textarea")'));
 await wc.executeJavaScript('document.querySelector("dialog textarea").value="https://example.net | Pasted";document.querySelector("dialog .dialog-actions button:last-child").click()');await until(()=>groups().some(g=>g.tabs.some(t=>t.title==='Pasted')));await until(()=>wc.executeJavaScript('!document.querySelector("dialog")'));
 await wc.executeJavaScript('document.querySelector("#export").click()');await until(()=>wc.executeJavaScript('!!document.querySelector("dialog textarea")'));assert(await wc.executeJavaScript('document.querySelector("dialog textarea").value.includes("https://example.net | Pasted")'));await wc.executeJavaScript('document.querySelector("dialog .dialog-actions button").click()');
 await wc.executeJavaScript('document.querySelector('+JSON.stringify('nav [data-group-id="'+id('C')+'"]')+').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:100,clientY:180}));document.querySelector(".archive-context button").click()');await until(()=>api.tabArchive().data.groups.some(g=>g.deleted));
 await wc.executeJavaScript('document.querySelectorAll("#nav button")[1].dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:100,clientY:140}));document.querySelector(".archive-context button").click()');await until(()=>wc.executeJavaScript('!!document.querySelector("dialog[open]")'));assert(await wc.executeJavaScript('document.querySelector("dialog").textContent.includes("kalıcı")'));if(process.env.CALCIUM_CAPTURE){await pause(100);fs.mkdirSync(path.resolve('dist/ui-review'),{recursive:true});fs.writeFileSync(path.resolve('dist/ui-review/archive-confirm.png'),(await wc.capturePage()).toPNG());}await wc.executeJavaScript('document.querySelector("dialog .dialog-actions button:first-child").click()');assert(api.tabArchive().data.groups.some(g=>g.deleted));
 await wc.executeJavaScript('document.querySelectorAll("#nav button")[1].dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:100,clientY:140}));document.querySelector(".archive-context button").click();document.querySelector("dialog .dialog-actions button:last-child").click()');await until(()=>api.tabArchive().data.groups.every(g=>!g.deleted));
 // Archive Ctrl/Shift selection only opens selected tabs; single-tab trash never opens it.
 const selectionId=api.tabArchive().store([1,2,3].map(n=>({url:'https://example.org/selection'+n,title:'Selection '+n})),'Selection');await until(()=>wc.executeJavaScript('!!document.querySelector('+JSON.stringify('#groups .card[data-group-id="'+selectionId+'"]')+')'));
 const cardSelector='#groups .card[data-group-id="'+selectionId+'"]';
 await wc.executeJavaScript('var card=document.querySelector('+JSON.stringify(cardSelector)+');card.querySelectorAll(".row a")[0].dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true}));card.querySelectorAll(".row a")[2].dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}));');
 assert.equal(await wc.executeJavaScript('document.querySelectorAll('+JSON.stringify(cardSelector+' .archive-select:checked')+').length'),3);
 await wc.executeJavaScript('document.querySelectorAll('+JSON.stringify(cardSelector+' .row a')+')[1].dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true}))');assert.equal(await wc.executeJavaScript('document.querySelectorAll('+JSON.stringify(cardSelector+' .archive-select:checked')+').length'),2);
 assert.equal(await wc.executeJavaScript('document.querySelector('+JSON.stringify(cardSelector+' .group-open')+').textContent'),'Seçilenleri aç');
 const beforeOpen=w.tabs.length;await wc.executeJavaScript('document.querySelector('+JSON.stringify(cardSelector+' .group-open')+').click()');await until(()=>groups().find(g=>g.id===selectionId)?.tabs.length===1);assert.equal(w.tabs.length,beforeOpen+2);await until(()=>wc.executeJavaScript('!busy'));
 const {clipboard}=require('electron'),write=clipboard.writeText;
 let copied;
 try{
  clipboard.writeText=value=>{copied=value;};
  const expected=groups().find(g=>g.id===selectionId).tabs[0].url;
  await wc.executeJavaScript('document.querySelector('+JSON.stringify(cardSelector+' .row a')+').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:400,clientY:200}));document.querySelector(".archive-context button").click()');
  await until(()=>copied===expected);
  assert.equal(groups().find(g=>g.id===selectionId).tabs.length,1);
  assert.equal(w.tabs.length,beforeOpen+2);
 }finally{clipboard.writeText=write;}
 await wc.executeJavaScript('document.querySelector('+JSON.stringify(cardSelector+' .row')+').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:400,clientY:200}));document.querySelector(".archive-context button:last-child").click()');await until(()=>!groups().some(g=>g.id===selectionId));assert.equal(w.tabs.length,beforeOpen+2,'trashing single tab does not open it');
 // Dropping a group into another group merges its links, including across panes.
 const mergeA=api.tabArchive().store([{url:'https://example.com/mergeA',title:'Merge A'}],'Merge A'),mergeB=api.tabArchive().store([{url:'https://example.com/mergeB',title:'Merge B'}],'Merge B');await until(()=>wc.executeJavaScript('!!document.querySelector('+JSON.stringify('nav [data-group-id="'+mergeB+'"]')+')'));
 await drag('nav [data-group-id="'+mergeB+'"]','#groups .card[data-group-id="'+mergeA+'"]','center');assert(!groups().some(g=>g.id===mergeB));assert.equal(groups().find(g=>g.id===mergeA).tabs.length,2);
 await undo();assert(groups().some(g=>g.id===mergeB));assert.equal(groups().find(g=>g.id===mergeA).tabs.length,1);
 await drag('nav [data-group-id="'+mergeB+'"]','#groups .card[data-group-id="'+mergeA+'"]','center');
 const mergeC=api.tabArchive().store([{url:'https://example.com/mergeC',title:'Merge C'}],'Merge C');await until(()=>wc.executeJavaScript('!!document.querySelector('+JSON.stringify('#groups .card[data-group-id="'+mergeC+'"]')+')'));await drag('#groups .card[data-group-id="'+mergeC+'"] h2','#groups .card[data-group-id="'+mergeA+'"]','center');assert(!groups().some(g=>g.id===mergeC));assert.equal(groups().find(g=>g.id===mergeA).tabs.length,3);
 // Sending tabs in an idle-expiring burst persists before closing source tabs.
 const sendAt=now=>{const t=api.newTab('https://example.com/burst'+now,true);api.sendTabToVault(t.id,now);assert(!w.tabs.includes(t));};
 const baseline=groups().length;sendAt(1000);sendAt(60000);sendAt(119000);assert.equal(groups().length,baseline+1);assert.equal(groups()[0].tabs.length,3);sendAt(179001);assert.equal(groups().length,baseline+2);assert.equal(groups()[0].tabs.length,1);
 await until(()=>wc.executeJavaScript('document.querySelectorAll("#groups .card").length==='+groups().length));
 await undo();
 assert.equal(groups().length,baseline+1);
 assert(w.tabs.some(t=>t.url==='https://example.com/burst179001'),'undo save reopens closed links');
 // Changes from a popup are visible on the archive while the popup stays open.
 await w.ui.webContents.executeJavaScript('document.querySelector("#savedTabs").click()');await until(()=>api.popups().length&&api.popups()[0].getVisible());const pop=api.popups()[0];const extra=api.newTab('https://example.com/live-update',true);
 await pop.webContents.executeJavaScript('savedApi.call("store",'+JSON.stringify({ids:[extra.id],showList:false})+')');await until(()=>wc.executeJavaScript('document.querySelectorAll("#groups .card").length==='+groups().length));assert(pop.getVisible(),'popup remains open during live archive updates');
 await pop.webContents.executeJavaScript('savedApi.call("close")');await until(()=>!api.popups().length);
 const contextTab=api.newTab('https://example.com/context-save');api.showContextMenu(contextTab.view.webContents,{x:20,y:20,mediaType:'none',isEditable:false,selectionText:''});
 await until(()=>w.ui.webContents.executeJavaScript('[...document.querySelectorAll("#pop .mi")].some(n=>n.textContent.includes("Sekmeyi kasaya gönder"))'));
 await w.ui.webContents.executeJavaScript('[...document.querySelectorAll("#pop .mi")].find(n=>n.textContent.includes("Sekmeyi kasaya gönder")).click()');await until(()=>!w.tabs.includes(contextTab));assert(groups().some(g=>g.tabs.some(t=>t.url==='https://example.com/context-save')),'page context menu saves and closes current tab');
 console.log('PASS: real pointer group ordering in sidebar and cards, tab ordering and cross-group moves, paste/export dialogs, context menus and in-page deletion confirmation/cancel.');app.exit(0);
})().catch(e=>{console.error(e);app.exit(1);});
