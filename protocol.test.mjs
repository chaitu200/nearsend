import test from 'node:test';
import {archive} from './browser/batch.mjs';
import {spawnSync} from 'node:child_process';
import {queue} from './browser/queue.mjs';
import assert from 'node:assert/strict';
import {File} from 'node:buffer';
import {createHash} from 'node:crypto';
import {bridge,CHUNK} from './browser/transfer.mjs';

class Mock extends EventTarget {
 readyState='open';bufferedAmount=0;bufferedAmountLowThreshold=0;max=0;maxWire=0;wireChunks=0;
 send(x){
  const data=typeof x==='string'?x:x.slice(0);
  const n=typeof x==='string'?x.length:x.byteLength;
  if(typeof x!=='string'){this.maxWire=Math.max(this.maxWire,n);this.wireChunks++;}
  this.bufferedAmount+=n;this.max=Math.max(this.max,this.bufferedAmount);
  setImmediate(()=>{
   this.bufferedAmount-=n;
   this.peer.dispatchEvent(new MessageEvent('message',{data}));
   if(this.bufferedAmount<=this.bufferedAmountLowThreshold)this.dispatchEvent(new Event('bufferedamountlow'));
  });
 }
 close(){this.readyState='closed';this.dispatchEvent(new Event('close'));}
}
const channels=()=>{const a=new Mock(),b=new Mock();a.peer=b;b.peer=a;return [a,b];};
function waitFor(set){return new Promise(resolve=>set(resolve));}
test('streams both directions, preserves bytes and bounds sender queue', {timeout:15000},async()=>{
 for(const size of [0,48*1024*1024+17]){
  const [first,second]=channels();const hash=createHash('sha256');let done;
  const saved=waitFor(v=>done=v);
  const sender=bridge(size?first:second,{state:s=>{if(s==='File delivered.')done();}});
  let maxWrite=0,writes=0;
  const receiver=bridge(size?second:first,{offer(){
   void receiver.accept(async ()=>({write(buf){
     writes++;maxWrite=Math.max(maxWrite,buf.byteLength);hash.update(new Uint8Array(buf));
     structuredClone(buf,{transfer:[buf]}); // browser worker detaches sender's view
   },close(){},abort(){}}));
  }});
  const expected=Buffer.alloc(size,122);if(size)expected[size-1]=44;
  sender.start(new File([expected],'a.zip'),'TestId0123456789');await saved;
  assert.equal(hash.digest('hex'),createHash('sha256').update(expected).digest('hex'));
  assert.ok(maxWrite<=512*1024+CHUNK);
  assert.ok(Math.max(first.maxWire,second.maxWire)<=CHUNK);
  if(size)assert.ok(writes*4<first.wireChunks,`Expected fewer device writes: ${writes} for ${first.wireChunks} wire chunks`);assert.ok(Math.max(first.max,second.max)<3*1024*1024);
 }
});
test('decline sends no binary and clears waiting sender',{timeout:3000},async()=>{
 const [a,b]=channels();let canceled;
 const result=waitFor(v=>canceled=v);
 const sender=bridge(a,{state:m=>{if(m==='Other device canceled.')canceled();}});
 const receiver=bridge(b,{offer:()=>receiver.cancel('Declined.')});
 sender.start(new File([Buffer.alloc(32)],'a.txt'),'TestId0123456789');await result;
 assert.equal(sender.busy,false);assert.equal(receiver.busy,false);assert.ok(a.max<1024);
});
test('storage failure cancels rather than falsely reporting delivery',{timeout:3000},async()=>{
 const [a,b]=channels();let canceled;
 const result=waitFor(v=>canceled=v);
 const sender=bridge(a,{state:m=>{if(m==='Other device canceled.')canceled();}});
 const receiver=bridge(b,{offer:()=>receiver.accept(async()=>({write(){throw Error('disk full');},close(){},abort(){}}))});
 sender.start(new File([Buffer.alloc(32)],'a.txt'),'TestId0123456789');await result;
 assert.equal(sender.busy,false);
});
test('three recipients get identical independent batches; decline on one stays isolated',{timeout:15000},async()=>{
 const files=[new File([Buffer.alloc(6*1024*1024,43)],'one.mp4'),new File([Buffer.alloc(768,59)],'two.txt')];
 const all=[];
 for(let n=0;n<3;n++){
  const [a,b]=channels();
  let q,resolve;
  const done=waitFor(v=>resolve=v);
  const sender=bridge(a,{state:status=>q.state(status)});
  const received=[];
  const receiver=bridge(b,{offer(f){
    if(n===1&&f.name==='one.mp4'){receiver.cancel('File declined.');return;}
    const hash=createHash('sha256');
    void receiver.accept(async()=>({write(data){hash.update(new Uint8Array(data));},close(){received.push([f.name,hash.digest('hex')]);},abort(){}}));
  }});
  q=queue(sender,()=>crypto.randomUUID(),s=>{if(!s.active&&!s.remaining&&s.count)resolve({n,s,received});});
  assert.ok(q.start(files));all.push(done);
 }
 const result=await Promise.all(all);
 const checks=await Promise.all(files.map(async f=>[f.name,createHash('sha256').update(new Uint8Array(await f.arrayBuffer())).digest('hex')]));
 assert.deepEqual(result[0].received,checks);
 assert.deepEqual(result[1].received,checks.slice(1));
 assert.deepEqual(result[2].received,checks);
 assert.deepEqual(result.map(x=>[x.s.finished,x.s.skipped,x.s.failed]),[[2,0,0],[1,1,0],[2,0,0]]);
});
test('one approval saves a batch with identical original bytes and unique names', {timeout:15000},async()=>{
 const files=[new File([Buffer.alloc(1024*1024+31,89)],'video.mov'),new File(['hello!'],'video.mov'),new File([],'notes.txt')];
 const rounds=await Promise.all([false,true,false].map(async decline=>{
  const [a,b]=channels(), received=[];
  let done,offers=0;
  const saved=waitFor(v=>done=v);
  const sender=bridge(a,{state:s=>{if(s==='File delivered.'||s==='Other device canceled.')done(s);}});
  const receiver=bridge(b,{offer(f){
   offers++;assert.equal(f.batch,3);
   if(decline){receiver.cancel('Declined.');return;}
   void receiver.accept(async()=>({write(data){received.push(Buffer.from(data));},close(){},abort(){}}));
  }});
  sender.start(archive(files),'BatchId0123456789');
  const state=await saved;
  assert.equal(offers,1);
  return {state,bytes:Buffer.concat(received)};
 }));
 assert.equal(rounds[1].state,'Other device canceled.');
 assert.equal(rounds[1].bytes.length,0);
 assert.equal(rounds[0].state,'File delivered.');
 assert.deepEqual(rounds[0].bytes,rounds[2].bytes);
 const r=spawnSync('python3',['-c',`
import io,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
 assert z.testzip() is None
 assert z.namelist()==['video.mov','video (2).mov','notes.txt']
 assert z.read('video.mov')==b'Y'*(1024*1024+31)
 assert z.read('video (2).mov')==b'hello!'
 assert z.read('notes.txt')==b''
`],{input:rounds[0].bytes});
 assert.equal(r.status,0,String(r.stderr));
});
