'use strict';
const assert=require('assert'),api=require('../custom-shortcuts');
const siteCommands=api.saveRule('site',[],{trigger:'!y',url:'https://www.youtube.com/',searchUrl:'https://www.youtube.com/results?search_query={query}'}),textReplacements=api.saveRule('text',[],{trigger:'#adres',value:'My address'}),options={siteCommands,textReplacements,searchUrl:'https://search.test/?q='};
assert.equal(api.resolveInput('!y',options).url,'https://www.youtube.com/');assert.equal(api.resolveInput('!Y doğa & video',options).url,'https://www.youtube.com/results?search_query='+encodeURIComponent('doğa & video'));assert.deepEqual(api.resolveInput('#adres',options),{kind:'text',value:'My address'});assert.equal(api.resolveInput('!unknown query',options).kind,'search');
assert.equal(api.resolveInput('!ai',options).url,options.searchUrl+encodeURIComponent('!ai'));
const aiRule=api.saveRule('site',siteCommands,{trigger:'!ai',url:'https://www.google.com/ai',searchUrl:'https://www.google.com/search?udm=50&q={query}'});
const ai=new URL(api.resolveInput('!AI doğa & video',{...options,siteCommands:aiRule}).url);
assert.equal(ai.searchParams.get('udm'),'50');
assert.equal(ai.searchParams.get('q'),'doğa & video');
assert.equal(api.resolveInput('!ai',{...options,siteCommands:[{trigger:'ai',url:'https://custom.test/'}]}).url,'https://custom.test/');
assert.throws(()=>api.saveRule('site',siteCommands,siteCommands[0]));assert.throws(()=>api.saveRule('site',[],{trigger:'bad space',url:'https://test.com'}));assert.throws(()=>api.saveRule('site',[],{trigger:'a',url:'javascript:alert(1)'}));assert.throws(()=>api.saveRule('site',[],{trigger:'a',url:'https://test.com',searchUrl:'https://test.com/{query}/{query}'}));assert.equal(api.normalizeRules('text',[...textReplacements,...textReplacements]).length,1);
assert.deepEqual(api.suggestions([{url:'https://visited.test',title:'Visited'},{query:'nature videos'}],'visited').items,[]);assert.equal(api.suggestions([{query:'nature videos'}],'nature').items[0].value,'nature videos');assert.equal(api.suggestions([{query:'nature videos'}],'nature').inline,'');
const visited=api.browsingSuggestions([{url:'https://www.youtube.com/',title:'YouTube'},{url:'https://www.youtube.com/',title:'YouTube'}],[{query:'youtube music'}],'you');
assert.equal(visited.items.filter(x=>x.url).length,1);assert.equal(visited.inline,'youtube.com/');assert(visited.items.some(x=>x.value==='youtube music'));assert.equal(api.browsingSuggestions([],[],'youtube').items.length,0);assert.equal(api.browsingSuggestions([{url:'javascript:alert(1)',title:'YouTube'}],[],'youtube').items.length,0);
const deep={url:'https://www.youtube.com/watch?v=123',title:'Clip',t:4};
const root=api.browsingSuggestions([deep],[],'youtube');
assert.equal(root.inline,'youtube.com/');
assert.deepEqual(root.items.map(item=>item.url),['https://www.youtube.com/',deep.url]);
assert.equal(api.browsingSuggestions([deep],[],'clip').items[0].url,deep.url);
assert.equal(api.browsingSuggestions([deep],[],'youtube.com/w').items[0].url,deep.url);
const modHistory=[{url:'https://modrinth.com/',title:'Modrinth how to'}];
const originIcon='https://cdn.test/site.png',specific='https://cdn.test/page.png';
const visits=[
 {url:'https://site.test/a',title:'Sample',t:10},
 {url:'https://site.test/b',title:'Sample',t:9},
 {url:'https://site.test/c',title:'Sample',t:8,favicon:specific},
 {url:'https://other.site.test/',title:'Sample',t:7},
 {url:'https://site.test:8080/',title:'Sample',t:6},
 {url:'https://site.test/',title:'Home',t:11,favicon:originIcon},
 {url:'https://site.test/b',title:'Old',t:4,favicon:specific}
];
const row=api.browsingSuggestions(visits,[],'sample','https://site.test/').items[0];
assert.equal(row.favicon,originIcon);
assert.deepEqual(row.variants.map(x=>x.favicon),[specific,specific,null,null]);
assert.equal(visits[0].favicon,undefined);
assert.equal(api.browsingSuggestions(visits.slice(0,2),[],'sample').items[0].favicon,null);
assert.equal(api.browsingSuggestions(modHistory,[],'mod').inline,'modrinth.com/');
for(const query of ['mod ','mod  ','mod how to',' mod','mod\t']){
 const result=api.browsingSuggestions(modHistory,[],query);
 assert.equal(result.inline,'','whitespace must not complete a URL: '+JSON.stringify(query));
 assert.equal(result.items.length,1,'matching history remains available');
}
const en=require('../i18n');for(const text of ['Sekmeyi uyut','Özel kısayollar','Bu siteyi çerez temizliğinden koru'])assert.notEqual(en.translate(text,'en'),text);
console.log('PASS: custom site/text rules, encoded searches and AI Mode, strict URL validation, duplicates and search-only suggestions.');
