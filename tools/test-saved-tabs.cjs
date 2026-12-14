'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const {SavedTabs,parseText,exportText}=require('../saved-tabs');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'calcium-archive-')),file=path.join(dir,'tabs.json');
try{
 const store=new SavedTabs(file),id=store.store([{url:'https://example.com',title:'Example'},{url:'javascript:alert(1)'}],'Research');
 assert.equal(store.data.groups[0].tabs.length,1);assert.equal(new SavedTabs(file).data.groups[0].name,'Research');
 store.edit(id,'trash');store.edit(id,'recover');assert(!store.data.groups[0].deleted);
 const before=JSON.stringify(store.data);assert.throws(()=>store.import({groups:[{tabs:[{url:'file:///secret'}]}]}));assert.equal(JSON.stringify(store.data),before);
 const write=fs.writeFileSync;fs.writeFileSync=()=>{throw Error('disk full');};try{assert.throws(()=>store.store([{url:'https://example.org'}]));assert.equal(JSON.stringify(store.data),before);}finally{fs.writeFileSync=write;}
 store.import(store.data);assert.equal(store.data.groups.length,2);assert.notEqual(store.data.groups[0].id,id);
 store.consume(id,store.data.groups.find(g=>g.id===id).tabs.map(t=>t.id));assert(!store.data.groups.some(g=>g.id===id));const trash=store.data.groups.find(g=>g.deleted);assert(trash&&trash.tabs.length===1,'opened tabs retained in trash');assert(new SavedTabs(file).data.groups.some(g=>g.deleted),'trash persisted');store.edit(trash.id,'recover');assert(!store.data.groups.find(g=>g.id===trash.id).deleted,'opened tab can be recovered');
 const parsed=parseText('https://example.com | Title | with pipes\n\n# Named\nhttps://example.org | Türkçe');assert.equal(parsed.groups.length,2);assert.equal(parsed.groups[0].tabs[0].title,'Title | with pipes');assert.equal(parseText(exportText(parsed)).groups[1].name,'Named');assert.throws(()=>parseText('javascript:alert(1)'));
 const batchStore=new SavedTabs(path.join(dir,'batch.json')),one=batchStore.store([{url:'https://a.example'}]),two=batchStore.store([{url:'https://b.example'}]);for(const group of [...batchStore.data.groups])batchStore.consume(group.id,group.tabs.map(t=>t.id),'visit');assert.equal(batchStore.data.groups.length,1);assert.equal(batchStore.data.groups[0].tabs.length,2);const group=batchStore.data.groups[0];batchStore.recoverTab(group.id,group.tabs[0].id);assert.equal(batchStore.data.groups.find(g=>g.deleted).tabs.length,1);assert.equal(batchStore.data.groups.find(g=>!g.deleted).tabs.length,1);
 const moving=new SavedTabs(path.join(dir,'move.json')),ga=moving.store([{url:'https://a.example'},{url:'https://b.example'}],'A'),gb=moving.store([{url:'https://c.example'}],'B');moving.moveGroup(ga,gb);assert.deepEqual(moving.data.groups.map(g=>g.id),[ga,gb]);const ids=moving.data.groups[0].tabs.map(t=>t.id);moving.moveTab(ga,ids[1],ga,ids[0]);assert.equal(moving.data.groups[0].tabs[0].id,ids[1]);moving.moveTab(ga,ids[1],gb,null);assert.equal(moving.data.groups[1].tabs.length,2);const snapshot=JSON.stringify(moving.data);assert.throws(()=>moving.moveTab(ga,ids[0],'missing',null));assert.equal(JSON.stringify(moving.data),snapshot);moving.edit(gb,'trash');moving.emptyTrash();assert.deepEqual(moving.data.groups.map(g=>g.id),[ga]);assert.equal(new SavedTabs(moving.file).data.groups[0].id,ga);
 const mergeId=moving.store([{url:'https://merge.example'}],'Merge');const originalCount=moving.data.groups.find(g=>g.id===ga).tabs.length;moving.mergeGroups(mergeId,ga);assert(!moving.data.groups.some(g=>g.id===mergeId));assert.equal(moving.data.groups.find(g=>g.id===ga).tabs.length,originalCount+1);assert.equal(new SavedTabs(moving.file).data.groups.find(g=>g.id===ga).tabs.length,originalCount+1);
 const extra=moving.store([{url:'https://extra.example'}],'Extra');
 const extraTab=moving.data.groups.find(g=>g.id===extra).tabs[0].id;
 const multi=[{id:ga,tabId:ids[0]},{id:extra,tabId:extraTab}];
 const batchSnapshot=JSON.stringify(moving.data);
 assert.throws(()=>moving.moveTabs([...multi,{id:extra,tabId:'missing'}],null));
 assert.equal(JSON.stringify(moving.data),batchSnapshot);
 const grouped=moving.moveTabs(multi,null);
 assert.deepEqual(moving.data.groups.find(g=>g.id===grouped).tabs.map(t=>t.id),[ids[0],extraTab]);
 assert(!moving.data.groups.some(g=>g.id===extra));
 {
 const history=new SavedTabs(path.join(dir,'undo.json'));
 const steps=[];
 function step(fn){steps.push(structuredClone(history.data));return fn();}
 const a=step(()=>history.store([{url:'https://a.test/'},{url:'https://b.test/'}],'A'));
 const b=step(()=>history.store([{url:'https://c.test/'}],'B'));
 const [one,two]=history.data.groups[1].tabs.map(t=>t.id);
 step(()=>history.moveGroup(a,b));
 step(()=>history.edit(a,'rename','A2'));
 step(()=>history.moveTab(a,two,a,one));
 step(()=>history.moveTab(a,one,b,null));
 const split=step(()=>history.splitTab(b,one));
 step(()=>history.mergeGroups(split,a));
 step(()=>history.consumeGroups([{id:a,tabIds:[one,two]},{id:b,tabIds:history.data.groups.find(g=>g.id===b).tabs.map(t=>t.id)}],'batch'));
 const trash=history.data.groups.find(g=>g.deleted).id;
 step(()=>history.recoverTab(trash,one));
 step(()=>history.edit(trash,'recover'));
 step(()=>history.edit(trash,'trash'));
 step(()=>history.edit(trash,'remove'));
 step(()=>history.import({groups:[{name:'Import',tabs:[{url:'https://d.test'}]}]}));
 step(()=>history.edit(history.data.groups[0].id,'trash'));
 step(()=>history.emptyTrash());
 const rev=history.revision;
 history.emptyTrash();
 assert.equal(history.revision,rev,'no-op does not consume history');
 assert.throws(()=>history.undo(rev-1));
 const oldPath=history.file;
 history.file=path.join(dir,'missing','undo.json');
 assert.throws(()=>history.undo());
 assert.equal(history.revision,rev);
 history.file=oldPath;
 while(steps.length){
  const expected=steps.pop();
  history.undo();
  assert.deepStrictEqual(history.data,expected);
  assert.deepStrictEqual(new SavedTabs(history.file).data,expected);
 }
 assert.equal(history.undo(),null);
 assert.equal(history.historyBytes,0);
 const dest=history.store([{url:'https://keep.test'}]);
 history.store([{url:'https://private.test'}],'',dest,true);
 const restored=history.undo();
 assert(restored.incognito);
 assert.deepEqual(restored.reopen.map(t=>t.url),['https://private.test']);
 assert.equal(history.data.groups[0].tabs.length,1);
 for(let i=0;i<60;i++)history.edit(dest,'rename',String(i));
 assert.equal(history.history.length,50);
 console.log('PASS: stepwise undo, durable writes, stale window and failed write protection, private saves and history cap');
 }
 console.log('PASS: archive persistence, text round trip, trash recovery, durable reordering and cross-group moves, invalid move rollback and empty trash.');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
