import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {api,group} from './worker/source.mjs';
function fixture(vars={}){
 const db=new DatabaseSync(':memory:');
 db.exec(readFileSync('drizzle/0000_nearsend_pairing.sql','utf8'));
 db.exec(readFileSync('drizzle/0001_broadcast.sql','utf8'));
 db.exec(readFileSync('drizzle/0002_broadcast_ice.sql','utf8'));
 db.exec(readFileSync('drizzle/0003_direct_ice.sql','utf8'));
 const NEARSEND_DB={prepare(sql){const s=db.prepare(sql);const q=(args=[])=>({
  bind(...vals){return q(vals);},
  first(k){const row=s.get(...args)||null;return Promise.resolve(k?row?.[k]:row);},
  all(){return Promise.resolve({results:s.all(...args)});},
  run(){return Promise.resolve(s.run(...args));}
 });return q();},batch(a){return Promise.all(a.map(q=>q.run()));}};
 const request=async(action,data={},ip='192.0.2.2',multi=false)=>{
   const r=await (multi?group:api)(new Request('https://unit.test/'+(multi?'group-api':'api')+'/'+action,{method:'POST',headers:{'X-NearSend':multi?'5':'4','Content-Type':'application/json','CF-Connecting-IP':ip},body:JSON.stringify(data)}),{NEARSEND_DB,...vars});
   return {status:r.status,retry:r.headers.get('Retry-After'),...await r.json()};
 };
 return {db,request,multiple:(action,data,ip)=>request(action,data,ip,true)};
}
test('one-time code, host approval, authorized ICE, then delete',async()=>{
 const {request}=fixture();
 const host=await request('create');
 assert.match(host.code,/^\d{8}$/);
 const guest=await request('join',{code:host.code});
 assert.equal(guest.status,200);
 assert.equal((await request('join',{code:host.code})).status,409);
 assert.equal((await request('state',guest)).signal,null);
 assert.equal((await request('approve',guest)).status,409);
 assert.equal((await request('offer',{...host,sdp:'v=0 host'})).status,409);
 assert.equal((await request('approve',host)).status,200);
 assert.equal((await request('offer',{...host,sdp:'v=0 host'})).status,200);
 assert.equal((await request('state',guest)).signal,'v=0 host');
 assert.equal((await request('state',{...host,token:'e'.repeat(48)})).status,404);
 assert.equal((await request('answer',{...guest,sdp:'v=0 guest'})).status,200);
 assert.equal((await request('state',host)).signal,'v=0 guest');
 await request('cancel',host);
 assert.equal((await request('state',guest)).status,404);
});
test('expired and declined code cannot pair',async()=>{
 const {db,request}=fixture();
 const host=await request('create');
 db.prepare('UPDATE rooms_v1 SET expires=0 WHERE code=?').run(host.code);
 assert.equal((await request('join',host)).status,410);
 assert.equal((await request('state',host)).status,404);
 const h2=await request('create');
 const g2=await request('join',h2);
 assert.equal((await request('reject',g2)).status,403);
 assert.equal((await request('reject',h2)).status,200);
 assert.equal((await request('state',g2)).status,404);
});
test('throttles repeated guesses',async()=>{
 const {request}=fixture();
 for(let i=0;i<12;i++)assert.equal((await request('join',{code:'00000000'})).status,404);
 const limited=await request('join',{code:'00000000'});
 assert.equal(limited.status,429);
 assert.equal(Number(limited.retry),limited.retryAfter);
 assert.ok(limited.retryAfter>=1&&limited.retryAfter<=60);
});
test('five devices use one group code; host approves each independently',async()=>{
 const {multiple}=fixture();
 const host=await multiple('create');
 assert.match(host.code,/^\d{8}$/);
 const peers=await Promise.all(Array.from({length:5},(_,n)=>multiple('join',{code:host.code,label:'Device '+n})));
 assert.equal(new Set(peers.map(p=>p.id)).size,5);
 assert.ok(peers.every(p=>p.status===200));
 assert.equal((await multiple('join',{code:host.code})).status,409);
 assert.equal((await multiple('state',host)).peers.length,5);
 const [a,b]=peers;
 assert.equal((await multiple('state',{...a,id:b.id})).status,404);
 assert.equal((await multiple('approve',{...a,id:a.id})).status,409);
 assert.equal((await multiple('approve',{...host,id:a.id})).status,200);
 assert.equal((await multiple('offer',{...host,id:a.id,sdp:'v=0 a'})).status,200);
 assert.equal((await multiple('state',a)).signal,'v=0 a');
 assert.equal((await multiple('state',b)).signal,null);
 assert.equal((await multiple('answer',{...a,sdp:'v=0 response a'})).status,200);
 assert.equal((await multiple('state',host)).peers.find(p=>p.id===a.id).answer,'v=0 response a');
 assert.equal((await multiple('connected',{...host,id:a.id})).status,200);
 assert.equal((await multiple('state',host)).peers.find(p=>p.id===a.id).answer,null);
 assert.equal((await multiple('remove',{...host,id:b.id})).status,200);
 assert.equal((await multiple('state',b)).status,404);
 assert.equal((await multiple('state',a)).status,200);
 assert.equal((await multiple('join',{code:host.code})).status,200);
 assert.equal((await multiple('end',host)).status,200);
 assert.equal((await multiple('state',a)).status,404);
});

test('when the proxy omits an IP, exhausted attempts for one code do not block unrelated rooms',async()=>{
 const {request}=fixture();
 const host=await request('create');
 for(let i=0;i<6;i++)assert.equal((await request('join',{code:'11112222'},'')).status,404);
 assert.equal((await request('join',{code:'11112222'},'')).status,429);
 assert.equal((await request('join',host,'')).status,200);
});

test('group and one-to-one codes suggest the correct mode instead of falsely expiring',async()=>{
 const {multiple,request}=fixture();
 const group=await multiple('create'), direct=await request('create');
 assert.equal((await request('join',group)).mode,'group');
 assert.equal((await multiple('join',direct)).mode,'direct');
 assert.equal(group.expires-group.serverNow,300000);
 assert.equal((await multiple('join',group)).status,200);
});
test('group routes arrive incrementally, are isolated to approved peers, and expire on failure',async()=>{
 const {multiple,db}=fixture();
 const host=await multiple('create');
 const ios=await multiple('join',{code:host.code,label:'Safari'});
 const other=await multiple('join',{code:host.code,label:'Other'});
 const h={...host,id:ios.id};
 const c=(id)=>({candidate:'candidate:'+id+' 1 udp 2122260223 192.0.2.10 47777 typ host',sdpMid:'0',sdpMLineIndex:0,usernameFragment:'test'});
 assert.equal((await multiple('ice',{...h,candidates:[c(1)]})).status,409);
 assert.equal((await multiple('approve',h)).status,200);
 assert.equal((await multiple('offer',{...h,sdp:'v=0 no initial route'})).status,200);
 assert.deepEqual((await multiple('state',ios)).ice,[]);
 assert.equal((await multiple('ice',{...h,candidates:[c(1),c(1)]})).status,200);
 const first=(await multiple('state',ios)).ice;
 assert.deepEqual(first,[{n:1,c:JSON.stringify(c(1))}]);
 assert.deepEqual((await multiple('state',other)).ice,[]);
 assert.equal((await multiple('ice',{...other,id:ios.id,candidates:[c(2)]})).status,404);
 assert.equal((await multiple('answer',{...ios,sdp:'v=0 answer without initial route'})).status,200);
 assert.equal((await multiple('ice',{...ios,candidates:[c(2)]})).status,200);
 assert.equal((await multiple('state',host)).peers.find(p=>p.id===ios.id).ice[0].c,JSON.stringify(c(2)));
 assert.equal((await multiple('ice',{...h,candidates:[c(3)]})).status,200);
 assert.equal((await multiple('state',ios)).ice.length,2);
 assert.equal((await multiple('fail',ios)).status,200);
 assert.equal((await multiple('state',ios)).phase,'failed');
 assert.equal(db.prepare('SELECT count(*) AS n FROM broadcast_ice').get().n,0);
 assert.equal((await multiple('state',other)).phase,'requested');
});
test('direct route negotiation supports delayed candidates and retains the room until both browsers open',async()=>{
 const {request,db}=fixture();
 const host=await request('create',{trickle:true});
 const guest=await request('join',{code:host.code,trickle:true});
 const candidate=(n)=>({candidate:'candidate:'+n+' 1 udp 2122260223 192.0.2.1 47777 typ host',sdpMid:'0',sdpMLineIndex:0,usernameFragment:null});
 assert.equal((await request('ice',{...host,candidates:[candidate(1)]})).status,409);
 assert.equal((await request('approve',host)).trickle,true);
 assert.equal((await request('offer',{...host,sdp:'v=0 no candidate yet'})).status,200);
 assert.equal((await request('ice',{...host,candidates:[candidate(1)]})).status,200);
 assert.equal((await request('state',guest)).ice[0].c,JSON.stringify(candidate(1)));
 assert.equal((await request('state',{...guest,token:'0'.repeat(48)})).status,404);
 assert.equal((await request('answer',{...guest,sdp:'v=0 delayed answer'})).status,200);
 assert.equal((await request('ice',{...guest,candidates:[candidate(2)]})).status,200);
 assert.equal((await request('state',host)).ice[0].c,JSON.stringify(candidate(2)));
 assert.equal((await request('connected',host)).status,200);
 assert.equal((await request('state',guest)).status,200);
 assert.equal((await request('ice',{...guest,candidates:[candidate(3)]})).status,200);
 assert.equal((await request('connected',guest)).status,200);
 assert.equal((await request('state',host)).status,404);
 assert.equal(db.prepare('SELECT count(*) AS n FROM direct_ice').get().n,0);
});
test('mixed old and new browsers retain the existing direct negotiation',async()=>{
 const {request}=fixture();
 const host=await request('create',{trickle:true});
 const guest=await request('join',{code:host.code});
 assert.equal((await request('approve',host)).trickle,false);
 assert.equal((await request('offer',{...host,sdp:'v=0 legacy snapshot'})).status,200);
 const phase=await request('state',guest);
 assert.equal(phase.signal,'v=0 legacy snapshot');
 assert.equal(phase.trickle,false);
});
test('automatic relay stays off unless configured and is scoped to approved devices',async()=>{
 const credentials={NEARSEND_TURN_USERNAME:'fake-relay-user',NEARSEND_TURN_PASSWORD:'fake-relay-password'};
 const disabled=fixture(credentials).request;
 const legacy=await disabled('create');
 await disabled('join',{code:legacy.code});
 await disabled('approve',legacy);
 assert.deepEqual((await disabled('turn',legacy)).iceServers,[]);
 const {request,multiple}=fixture({...credentials,NEARSEND_TURN_QUOTA_CONFIRMED:'yes'});
 const host=await request('create',{trickle:true});
 const guest=await request('join',{code:host.code,trickle:true});
 assert.equal((await request('turn',host)).status,409);
 assert.equal((await request('turn',guest)).status,409);
 await request('approve',host);
 const allowed=await request('turn',guest);
 assert.equal(allowed.status,200);
 assert.equal(allowed.iceServers[0].username,credentials.NEARSEND_TURN_USERNAME);
 assert.match(allowed.iceServers[0].urls[1],/^turns:.*:443/);
 assert.equal((await request('turn',{code:host.code,token:'f'.repeat(48)})).status,404);
 assert.equal((await request('state',guest)).iceServers,undefined);
 const g=await multiple('create'),a=await multiple('join',{code:g.code}),b=await multiple('join',{code:g.code});
 assert.equal((await multiple('turn',a)).status,409);
 await multiple('approve',{...g,id:a.id});
 assert.equal((await multiple('turn',a)).status,200);
 assert.equal((await multiple('turn',b)).status,409);
});
