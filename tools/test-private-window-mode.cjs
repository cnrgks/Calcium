'use strict';
const {app,screen}=require('electron'),fs=require('fs'),path=require('path'),Module=require('module'),assert=require('assert');
const profile=process.env.CALCIUM_PROFILE;if(!profile)throw Error('Use run-electron-tests');process.env.CALCIUM_TEST_MODE='1';process.env.CALCIUM_TEST_DISPLAY='0';app.disableHardwareAcceleration();fs.writeFileSync(path.join(profile,'ayarlar.json'),JSON.stringify({firstRunDone:true,language:'en'}));
const entry=path.resolve(__dirname,'..','main.js'),m=new Module(entry,module);m.filename=entry;m.paths=Module._nodeModulePaths(path.dirname(entry));m._compile(fs.readFileSync(entry,'utf8')+'\nmodule.exports.test={ready:mainBlockReady,windows:()=>windows,createWindow,inWin,handleShortcut,newTab,activateTab,placement:()=>settings.windowPlacement};',entry);
const pause=()=>new Promise(r=>setTimeout(r,50)),until=async fn=>{for(let i=0;i<120;i++){if(await fn())return;await pause();}throw Error('Private window mode timeout');};
(async()=>{
 await app.whenReady();const api=m.exports.test;await api.ready;await until(()=>api.windows()[0]?.tabs.length);const normal=api.windows()[0];normal.win.showInactive();
 for(const mode of ['maximized','fullscreen','normal']){
  normal.win.setFullScreen(false);await until(()=>!normal.win.isFullScreen());normal.win.unmaximize();await until(()=>!normal.win.isMaximized());
  if(mode==='maximized'){normal.win.maximize();await until(()=>normal.win.isMaximized());}
  if(mode==='fullscreen'){normal.win.setFullScreen(true);await until(()=>normal.win.isFullScreen());}
  await pause();const saved=JSON.stringify(api.placement()),display=screen.getDisplayMatching(normal.win.getBounds()).id;
  const privateWindow=api.createWindow({incognito:true});await until(()=>privateWindow.win.isFullScreen()===(mode==='fullscreen')&&(mode==='fullscreen'||privateWindow.win.isMaximized()===(mode==='maximized')));
  assert.equal(screen.getDisplayMatching(privateWindow.win.getBounds()).id,display,'same display');assert.equal(JSON.stringify(api.placement()),saved,'private window does not change saved normal placement');
  privateWindow.win.close();await until(()=>!api.windows().includes(privateWindow));
 }
 normal.win.setFullScreen(true);await until(()=>normal.win.isFullScreen());
 api.inWin(normal,()=>api.handleShortcut({type:'keyDown',key:'n',control:true,shift:true}));
 const privateWindow=api.windows().find(w=>w.incognito);
 privateWindow.win.show();privateWindow.win.focus();
 await until(()=>!normal.win.isFullScreen()&&!privateWindow.win.isFullScreen());
 const chrome=privateWindow.ui.webContents;
 await until(()=>chrome.executeJavaScript('document.activeElement===document.querySelector("#url")&&document.querySelector("#newtabPrompt").hidden'));
 await chrome.insertText('deneme');
 await until(()=>chrome.executeJavaScript('!document.querySelector("#newtabPrompt").hidden&&document.querySelector("#newtabQuery").value==="deneme"'));
 const server=require('node:http').createServer((_request,response)=>response.end('History test'));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const url=step=>`http://127.0.0.1:${server.address().port}/${step}`;
  const source=api.inWin(privateWindow,()=>api.newTab(url(1)));
  const contents=source.view.webContents;
  await until(()=>contents.getURL()===url(1)&&!contents.isLoading());
  await contents.loadURL(url(2));
  await contents.loadURL(url(3));
  await until(()=>chrome.executeJavaScript('!document.querySelector("#back").disabled'));
  await chrome.executeJavaScript('document.querySelector("#back").dispatchEvent(new MouseEvent("auxclick",{button:1,bubbles:true}))');
  await until(()=>privateWindow.tabs.some(tab=>tab!==source&&tab.url===url(2)));
  const copy=privateWindow.tabs.find(tab=>tab!==source&&tab.url===url(2));
  api.inWin(privateWindow,()=>api.activateTab(copy.id));
  const restored=copy.view.webContents;
  await until(()=>restored.getURL()===url(2)&&!restored.isLoading());
  assert.deepEqual(restored.navigationHistory.getAllEntries().map(entry=>entry.url),[url(1),url(2)]);
  restored.navigationHistory.goBack();
  await until(()=>restored.getURL()===url(1));
  assert.equal(contents.getURL(),url(3),'the original tab stays on its current page');
 } finally {
  server.close();
 }
 privateWindow.win.close();
 console.log('PASS: private window placement, explicit shortcut exits fullscreen, and first typing opens the search prompt.');app.exit(0);
})().catch(error=>{console.error(error);app.exit(1)});
