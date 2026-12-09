import assert from 'node:assert/strict';
import test from 'node:test';
import {relayConfig,probeRelay,fetchRelay} from './browser/turn.mjs';
test('normal direct pairing keeps existing STUN setup',()=>{
 const {config,hasRelay}=relayConfig({});
 assert.equal(config.iceTransportPolicy,'all');
 assert.equal(hasRelay,false);
 assert.equal(config.iceServers[0].urls,'stun:stun.l.google.com:19302');
});
test('accepts provider ICE array and forces relay by request',()=>{
 const creds={urls:['turn:example.com:3478?transport=udp','turns:example.com:443?transport=tcp'],username:'temporary',credential:'example'};
 const {config,hasRelay}=relayConfig({turnedOnly:true,json:JSON.stringify({iceServers:[{urls:'stun:example.com:3478'},creds]})});
 assert.equal(hasRelay,true);
 assert.equal(config.iceTransportPolicy,'relay');
 assert.deepEqual(config.iceServers,[creds]);
});
test('rejects API keys, unrelated URLs and empty credentials',()=>{
 assert.throws(()=>relayConfig({turnedOnly:true}),/Add TURN/);
 assert.throws(()=>relayConfig({json:'api_test_fake'}),/not the API key/);
 assert.throws(()=>relayConfig({url:'https://example.com',user:'temp',password:'pwd'}),/must begin/);
 assert.throws(()=>relayConfig({url:'turn:example.com:443',user:'temp'}),/username and password/);
});
test('probe reports relay candidates only and closes the test peer',async()=>{
 const guest=type=>class extends EventTarget {
  closed=false;createDataChannel(){}
  createOffer(){return Promise.resolve({});}
  setLocalDescription(){
   const a=new Event('icecandidate');a.candidate=type?{type}:null;this.dispatchEvent(a);
   if(type==='host'){const fin=new Event('icecandidate');fin.candidate=null;this.dispatchEvent(fin);}
   return Promise.resolve();
  }
  close(){this.closed=true;}
 };
 for(const type of ['relay','host',null]){
  const P=guest(type),p=new P();
  assert.equal(await probeRelay({},cfg=>{assert.equal(cfg.iceTransportPolicy,'relay');return p;},50),type==='relay');
  assert.equal(p.closed,true);
 }
});
test('automatic relay lookup authenticates the session and fails open to direct negotiation',async()=>{
 const auth={code:'12345678',token:'temporary-token'};
 const servers=[{urls:['turns:example.com:443?transport=tcp'],username:'fake',credential:'fake'}];
 const found=await fetchRelay('/api/turn',auth,'4',{fetcher:async(url,req)=>{
  assert.equal(url,'/api/turn');assert.equal(req.method,'POST');
  assert.equal(req.headers['X-NearSend'],'4');
  assert.deepEqual(JSON.parse(req.body),auth);
  return Response.json({iceServers:servers});
 }});
 const {config}=relayConfig({json:JSON.stringify(found)});
 assert.equal(config.iceTransportPolicy,'all');
 assert.equal(config.iceServers.at(-1).credential,'fake');
 assert.deepEqual(await fetchRelay('/api/turn',auth,'4',{fetcher:async()=>new Response('',{status:503})}),[]);
 assert.deepEqual(await fetchRelay('/api/turn',auth,'4',{fetcher:async()=>{throw Error('offline');}}),[]);
});
