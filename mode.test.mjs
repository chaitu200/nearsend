import test from 'node:test';
import assert from 'node:assert/strict';
import { modeFrom,modePath } from './browser/mode.mjs';
import worker from './dist/server/index.js';
test('both modes use one public page and existing direct invites still open direct',async()=>{
 assert.equal(modeFrom('https://near.test/#join=12345678'),'group');
 assert.equal(modeFrom('https://near.test/direct#join=12345678'),'direct');
 assert.equal(modeFrom('https://near.test/direct/#join=12345678'),'direct');
 assert.equal(modeFrom('https://near.test/?mode=direct'),'direct');
 assert.equal(modePath('direct'),'/?mode=direct');
 assert.equal(modePath('group'),'/');
 const [home,legacy]=await Promise.all(['','/direct'].map(path=>worker.fetch(new Request('https://near.test'+path),{})));
 assert.equal(home.status,200);assert.equal(legacy.status,200);
 const html=await home.text();assert.equal(html,await legacy.text());
 for(const device of ['Windows','Android','iPhone / iPad','Mac'])assert.ok(html.includes(device));
 assert.ok(html.indexOf('id="mode-direct"')<html.indexOf('id="active-panel"'));
 assert.ok(html.indexOf('id="mode-group"')<html.indexOf('id="active-panel"'));
 assert.match(html,/<template id="direct-template">/);
 assert.match(html,/<template id="group-template">/);
 assert.doesNotMatch(html,/<footer>[^<]*<a /);
});
test('all mode bootstrap assets are reachable from the worker',async()=>{
 for(const p of ['/home.mjs','/app.mjs','/group.mjs','/mode.mjs','/style.css']){
  const response=await worker.fetch(new Request('https://near.test'+p),{});
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/javascript|css/);
 }
});
test('embedded previews offer a full tab and do not start pairing', async()=>{
 const href='https://near.test/?mode=direct#join=12345678';
 const nodes=new Map();
 const find=id=>{
  if(!nodes.has(id))nodes.set(id,{hidden:true,content:{cloneNode(){throw Error('Preview must not mount transfers');}}});
  return nodes.get(id);
 };
 const originals=['window','document','location'].map(key=>[key,globalThis[key]]);
 try{
  globalThis.window={self:{},top:{}};
  globalThis.document={getElementById:find};
  globalThis.location={href};
  await import('./browser/home.mjs?preview-test');
  assert.equal(find('preview-notice').hidden,false);
  assert.equal(find('open-full-page').href,href);
  assert.equal(find('sharing-controls').hidden,true);
  assert.equal(find('mode-direct').onclick,undefined);
  const html=await (await worker.fetch(new Request(href),{})).text();
  assert.match(html,/id="open-full-page" target="_blank" rel="noopener noreferrer"/);
 } finally {
  for(const [key,value] of originals){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}
 }
});
