'use strict';
// Compare the upstream and patched allocation strategies with identical data.
const assert=require('assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const patches=require('./ublock-buffer-patch.cjs');
function source(file,patched){
 const {before,after}=patches.find(p=>p.file===file);
 const js=fs.readFileSync(path.resolve(__dirname,'../vendor/ublock/js',file),'utf8').replaceAll('\r\n','\n');
 assert(js.includes(after),'Check the uBlock patch for '+file);
 return patched?js:js.replace(after,before);
}
function run(patched){
 const js=source('static-net-filtering.js',patched);
 const body=js.slice(js.indexOf('const FILTER_DATA_PAGE_SIZE'),js.indexOf('const filterDataFromSelfie'));
 const table=vm.runInNewContext(body+`
 let copied=0,changes=0;
 for(let i=0;i<1000000;i++){
  const old=filterData;
  filterDataAlloc(i,~i,i+1,i*2);
  if(old!==filterData){changes++;copied+=old.byteLength;}
 }
 filterDataShrink();
 ({changes,copied,bytes:filterDataToSelfie()});
 `);
 const {Trie,TRIE1_SLOT,CHAR0_SLOT,MIN_FREE_CELL_BYTE_LENGTH}=vm.runInNewContext(source('biditrie.js',patched).replace('export default BidiTrieContainer;','({Trie:BidiTrieContainer,TRIE1_SLOT,CHAR0_SLOT,MIN_FREE_CELL_BYTE_LENGTH});'),{TextDecoder});
 const trie=new Trie(),root=trie.createTrie();
 let copies=0;
 const samples=[];
 for(let i=0;i<100000;i++){
  const word='media.example/'+String(i).padStart(7,'0')+'/segment';
  const old=trie.buf8,offset=trie.storeString(word);
  trie.add(root,offset,word.length);
  if(old!==trie.buf8)copies++;
  if(i%997===0)samples.push([offset,word]);
 }
 trie.optimize();
 const snapshot=trie.toSelfie(),restored=new Trie();
 assert(restored.fromSelfie(snapshot));
 for(const [offset,word] of samples)assert.equal(restored.extractString(offset,word.length),word);
 // shrinkBuf leaves eight unallocated cells between the trie and text.
 // Compare all live bytes after validating each original snapshot above.
 const end=snapshot.buf32[TRIE1_SLOT],start=snapshot.buf32[CHAR0_SLOT];
 assert.equal(start-end,MIN_FREE_CELL_BYTE_LENGTH);
 const live=Buffer.from(new Uint8Array(snapshot.buf32.buffer,0,snapshot.buf32.byteLength));
 live.fill(0,end,start);
 console.log(patched?'Calcium':'Upstream',{growths:table.changes,copiedBytes:table.copied,trieGrowths:copies});
 return {table:Buffer.from(table.bytes.buffer,0,table.bytes.byteLength),trie:live,copies,copied:table.copied};
}
const old=run(false),current=run(true);
assert(old.table.equals(current.table),'filter data changed');
assert(old.trie.equals(current.trie),'compacted trie changed');
assert(current.copied<old.copied && current.copies<old.copies);
console.log('PASS: identical active filter and trie data, fewer allocations and copies.');
