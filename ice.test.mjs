import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {trickle} from './browser/ice.mjs';
class Peer extends EventTarget{
 applied=[];local(x){const e=new Event('icecandidate');e.candidate=x;this.dispatchEvent(e);}
 async addIceCandidate(c){if(c.candidate==='bad')throw Error('bad candidate');this.applied.push(c);}
}
test('buffers early local and remote ICE candidates, publishes batches and deduplicates polls',async()=>{
 const pc=new Peer(),sent=[];
 const ice=trickle(pc,async rows=>{sent.push(...rows);},{delay:1});
 pc.local({candidate:'local',sdpMid:'0'});
 assert.equal(sent.length,0);
 const rows=[{n:1,c:JSON.stringify({candidate:'bad'})},{n:2,c:JSON.stringify({candidate:'ok'})}];
 await ice.read(rows);assert.deepEqual(pc.applied,[]);
 ice.start();await ice.ready();await ice.read(rows);
 for(let i=0;i<50&&!sent.length;i++)await wait(4);
 assert.equal(sent.length,1);assert.deepEqual(pc.applied,[{candidate:'ok'}]);
 assert.deepEqual(ice.stats(),{local:1,remote:2,applied:1,rejected:1});
 ice.stop();pc.local({candidate:'ignored'});assert.equal(ice.stats().local,1);
});
