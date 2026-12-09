import {archive} from './batch.mjs';
import {bridge,safeName,CHUNK} from './transfer.mjs';
import {relayConfig,probeRelay,fetchRelay} from './turn.mjs';
import {trickle} from './ice.mjs';
export function mountDirect(root, inviteHash=''){
const $=id=>root.querySelector('#'+id), note=v=>{$('status').textContent=v;}, hide=(id,value=true)=>{$(id).hidden=value;};
const fmt=n=>n>=1024**3?(n/1024**3).toFixed(2)+' GiB':n>=1024**2?(n/1024**2).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';
let joinBlockUntil=0,joinTimer=null;
let pc=null,channel=null,transfer=null,room=null,polling=null,busy=false,shared=new Map(),remote=[],remoteBatch=false,requesting=null,temp=null,download=null,t0=0,lastTick=0;
async function api(action,payload={}){
 const r=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-NearSend':'4'},body:JSON.stringify(payload),cache:'no-store'});
 let data;try{data=await r.json();}catch{throw Error('Pairing service is unavailable.');}
 if(!r.ok){const e=Error(data.error||'Pairing failed.');e.status=r.status;e.mode=data.mode;e.retryAfter=Number(r.headers.get('Retry-After')||data.retryAfter||60);throw e;}
 return data;
}
function blockJoin(seconds){
 const length=Math.max(1,Math.min(60,Number.isFinite(seconds)?seconds:60));
 joinBlockUntil=Date.now()+length*1000;clearInterval(joinTimer);
 function update(){
  const left=Math.max(0,Math.ceil((joinBlockUntil-Date.now())/1000));
  $('join').disabled=!!left;
  $('join').textContent=left?'Try again in '+left+'s':'Request connection';
  if(!left){clearInterval(joinTimer);if(!room)note('Ready to retry. Use a fresh sender code if this one expired.');}
 }
 update();joinTimer=setInterval(update,250);
}
function reset(noteText='Disconnected.'){
 const old=room;room=null;clearTimeout(polling);clearTimeout(old?.timeout);old?.ice?.stop();
 if(old&&!old.connected)void api('cancel',old.auth).catch(()=>{});
 const oldTransfer=transfer,oldPc=pc;pc=null;channel=null;transfer=null;oldTransfer?.cancel();oldPc?.close();
 requesting=null;shared=new Map();remote=[];remoteBatch=false;
 $('file').value='';$('local').textContent='No files shared yet.';render();
 hide('pair',false);hide('xfer');hide('roles',false);
 hide('host-panel');hide('guest-panel');hide('approval');hide('reset');
 note(noteText);
}
function deadline(d){return performance.now()+Math.max(0,d.expires-(d.serverNow??Date.now()));}
function anSdp(p,increments){
 const sdp=p.localDescription?.sdp||'';
 if(!increments&&!/^a=candidate:/m.test(sdp))throw Error('No direct network route found on this device.');
 return sdp;
}
function failConnection(session){
 if(room!==session||session.connected)return;
 const reason=session.ice?.stats();
 if(reason&&!reason.local)reset('This device found no direct network route.');
 else if(reason&&!reason.remote)reset('No network route arrived from the other device.');
 else reset(session.hasRelay?'Neither a direct nor a relay route could connect on this network.':'Both devices found routes, but could not connect directly. Automatic backup is not active.');
}
function startPolling(session){void tick(session);}
async function tick(session){
 if(room!==session||session.connected)return;
 try{
  if(performance.now()>session.until)throw Object.assign(Error('Pairing expired. Create a new code.'),{status:404});
  const s=await api('state',session.auth);
  if(room!==session||session.connected)return;
  if(session.host&&s.phase==='requested'){
   hide('approval',false);note('Approve the receiver if you’re expecting them.');
  }
  if(!session.host&&s.phase==='approved')note('Approved. Waiting for the sender to start connecting…');
  if(!session.host&&s.phase==='offered'&&s.signal&&!session.answerStarted){
   session.answerStarted=true;session.trickle=!!s.trickle;
   const p=await connectPeer(session);if(!p)return;await p.setRemoteDescription({type:'offer',sdp:s.signal});
   void session.ice?.read(s.ice);void session.ice?.ready();
   await p.setLocalDescription(await p.createAnswer());
   if(!session.trickle)await withIce(p);
   if(room!==session)return;
   await api('answer',{...session.auth,sdp:anSdp(p,session.trickle)});
   if(room!==session)return;
   session.ice?.start();expectPeer(session);
   if(!session.trickle)return;
  }
  if(session.host&&s.phase==='paired'&&s.signal&&pc&&!session.answerStarted){
   session.answerStarted=true;
   await pc.setRemoteDescription({type:'answer',sdp:s.signal});
   void session.ice?.ready();expectPeer(session);
   if(!session.trickle)return;
  }
  if(room===session&&s.ice?.length)void session.ice?.read(s.ice);
 }catch(e){
  if(room!==session||session.connected)return;
  if(e.status===404||!e.status){reset(e.message);return;}
  note(e.message);
 }
 if(room===session&&!session.connected)polling=setTimeout(()=>void tick(session),session.trickle?800:1400);
}
function expectPeer(session){
 if(room!==session||session.connected)return;
 note('Connecting devices…');clearTimeout(session.timeout);
 session.timeout=setTimeout(()=>failConnection(session),session.trickle?35000:18000);
}
const isId=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
function requestFile(id,label){
 if(requesting||transfer?.busy)return;
 requesting=id;render();note('Requesting '+label+'…');
 try{transfer.control(id==='all'?'request-all':'request',{id});}
 catch(e){requesting=null;render();note(e.message);return;}
 setTimeout(()=>{if(requesting===id){requesting=null;render();note('No response. Try requesting again.');}},10000);
}
function render(){
 $('remote').replaceChildren();hide('no-files',remote.length>0);
 const all=$('get-all');
 all.hidden=!remoteBatch||remote.length<2;all.disabled=!!requesting||!!transfer?.busy;
 all.textContent='Save all '+remote.length+' files (ZIP)';
 for(const f of remote){
  const li=document.createElement('li'),name=document.createElement('span'),b=document.createElement('button');
  name.textContent=f.name+' · '+fmt(f.size);b.textContent='Get file';
  b.disabled=all.disabled;
  b.onclick=()=>requestFile(f.id,f.name);
  li.append(name,b);$('remote').append(li);
 }
}
$('get-all').onclick=()=>requestFile('all','all selected files');
function catalog(){
 transfer?.control('files',{batch:shared.size>1,items:[...shared].map(([id,f])=>({id,name:safeName(f.name),size:f.size}))});
}
function withIce(p){
 return new Promise(resolve=>{
  if(p.iceGatheringState==='complete'){resolve();return;}
  function check(){if(p.iceGatheringState==='complete')finish();}
  function finish(){clearTimeout(timer);p.removeEventListener('icegatheringstatechange',check);resolve();}
  const timer=setTimeout(finish,7500);p.addEventListener('icegatheringstatechange',check);
 });
}
function network(relayOnly=$('force-turn').checked, automatic=[]){
 const manual=$('relay-json').value.trim();
 return relayConfig({fallbackStun:$('stun').checked,turnedOnly:relayOnly,url:$('turn').value,user:$('user').value,password:$('pw').value,json:manual||(!$('turn').value.trim()&&automatic.length?JSON.stringify(automatic):'')});
}
$('test-turn').onclick=async()=>{
 $('test-turn').disabled=true;
 try{
  const {config}=network(true);
  $('relay-result').textContent='Checking whether this device can reach the relay…';
  $('relay-result').textContent=await probeRelay(config)
   ?'Relay reachable on this device. Test on the other device too, then create a fresh code.'
   :'No relay route found. Check the credentials or try the provider’s TLS/TCP port 443 URL.';
 }catch(e){$('relay-result').textContent=e.message;}
 finally{$('test-turn').disabled=false;}
};
async function connectPeer(session){
 const manual=!!($('turn').value.trim()||$('relay-json').value.trim());
 const automatic=manual?[]:await fetchRelay('/api/turn',session.auth,'4');
 if(room!==session)return null;
 pc?.close();
 const {config,hasRelay}=network($('force-turn').checked,automatic);
 session.hasRelay=hasRelay;
 const p=new RTCPeerConnection(config);pc=p;hide('xfer');
 if(session.trickle)session.ice=trickle(p,candidates=>api('ice',{...session.auth,candidates}));
 p.addEventListener('datachannel',e=>{if(pc===p && e.channel.label==='nearsend')attach(e.channel,p);else e.channel.close();});
 p.addEventListener('connectionstatechange',()=>{
  if(pc!==p)return;
  if(p.connectionState==='failed'&&!session.connected)failConnection(session);
  if(p.connectionState==='disconnected')note('Connection interrupted. Keeping the tab open may let it reconnect.');
 });
 return p;
}
function attach(ch,p){
 channel=ch;
 transfer=bridge(ch,{
  chunkSize:()=>p.sctp?.maxMessageSize||CHUNK,
  onControl(m){
   if(m.t==='files'&&Array.isArray(m.items)) {remoteBatch=m.batch===true;remote=m.items.slice(0,24).filter(f=>f&&isId(f.id)&&typeof f.name==='string'&&Number.isSafeInteger(f.size)&&f.size>=0).map(f=>({...f,name:safeName(f.name)}));render();}
   if(m.t==='request'&&isId(m.id)){const file=shared.get(m.id);if(file&&!transfer.busy)transfer.start(file,crypto.randomUUID());else transfer.control('unavailable',{id:m.id});}
   if(m.t==='request-all'&&m.id==='all'){if(shared.size>1&&!transfer.busy)transfer.start(archive([...shared.values()]),crypto.randomUUID());else transfer.control('unavailable',{id:'all'});}
   if(m.t==='unavailable'&&requesting===m.id){requesting=null;render();note('The file is unavailable or the other device is busy.');}
  },
  offer(f){
   requesting=null;render();
   $('incoming').textContent=(f.batch?f.batch+' files in one ZIP':f.name)+' · '+fmt(f.size);
   $('accept').textContent=f.batch?'Accept & save all':'Accept & save';
   hide('offer',false);hide('cancel');hide('progress');$('meter').textContent='';
   note('Incoming file. Accept only if you were expecting it.');
  },
  progress(stage,n,size){
   const now=performance.now();
   if(n!==size && now-lastTick<150)return;lastTick=now;
   $('progress').value=size?n/size:1;
   const speed=n/Math.max(.2,(now-t0)/1000);
   $('meter').textContent=stage+' · '+fmt(n)+' of '+fmt(size)+' · '+fmt(speed)+'/s';
  },
  state(text,which){
   if(channel!==ch)return;
   const active=/^Waiting|^Receiving/.test(text);
   if(active){t0=performance.now();lastTick=0;$('progress').value=0;$('meter').textContent='';}
   render();hide('offer');hide('cancel',!active);hide('progress',!active);
   if(!active)$('meter').textContent='';
   if(text==='Disconnected.'){reset(text);return;}
   note(text);
  }
 });
 async function open(){
  if(channel!==ch)return;
  const s=room;if(s){s.connected=true;clearTimeout(polling);clearTimeout(s.timeout);s.ice?.stop();void api('connected',s.auth).catch(()=>{});}
  hide('pair');hide('xfer',false);hide('offer');catalog();
  note('Connected. Either device can send a file.');
  try{
   const stats=await p.getStats();
   const transport=[...stats.values()].find(s=>s.selectedCandidatePairId);
   const pair=transport&&stats.get(transport.selectedCandidatePairId);
   if(channel!==ch)return;
   const a=pair&&stats.get(pair.localCandidateId), b=pair&&stats.get(pair.remoteCandidateId);
   $('route').textContent=a&&b?(a.candidateType==='relay'||b.candidateType==='relay'?'Encrypted TURN relay · no file storage by NearSend':'Direct connection · encrypted'): 'Encrypted connection · route not reported';
  }catch{$('route').textContent='Encrypted connection';}
 }
 ch.addEventListener('open',open,{once:true});
 if(ch.readyState==='open')void open();
}
$('host').onclick=async()=>{
 if(busy||room)return;busy=true;
 try{
  const data=await api('create',{trickle:true});
  room={auth:{code:data.code,token:data.token},until:deadline(data),host:true};
  $('pin').value=data.code;hide('roles');hide('guest-panel');hide('host-panel',false);hide('reset',false);
  note('Share the code with the other device.');startPolling(room);
 }catch(e){note(e.message);}finally{busy=false;}
};
$('guest').onclick=()=>{if(!room&&!busy){hide('guest-panel',false);$('join-pin').focus();}};
$('guest-panel').onsubmit=async e=>{
 e.preventDefault();if(busy||room||Date.now()<joinBlockUntil)return;busy=true;
 $('join').disabled=true;
 try{
  hide('switch-mode');
  const data=await api('join',{code:$('join-pin').value.trim(),trickle:true});
  room={auth:{code:data.code,token:data.token},until:deadline(data),host:false};
  hide('roles');hide('guest-panel');hide('reset',false);
  note('Request sent. Wait for the sender to approve.');startPolling(room);
 }catch(e){if(e.mode==='group'){const a=$('switch-mode');a.href='/#join='+encodeURIComponent($('join-pin').value.trim());hide('switch-mode',false);}
  if(e.status===429){note('Pairing is temporarily limited. Wait for the countdown, then try once.');blockJoin(e.retryAfter);}else{note(e.message);}}
 finally{busy=false;if(Date.now()>=joinBlockUntil)$('join').disabled=false;}
};
$('approve').onclick=async()=>{
 if(!room?.host||busy)return;busy=true;
 const session=room;hide('approval');
 try{
  const approved=await api('approve',session.auth);
  if(room!==session)return;
  session.trickle=!!approved.trickle;
  const p=await connectPeer(session);if(!p)return;attach(p.createDataChannel('nearsend',{ordered:true}),p);
  note('Approved. Finding a route between devices…');
  await p.setLocalDescription(await p.createOffer());
  if(!session.trickle)await withIce(p);
  if(room!==session)return;
  await api('offer',{...session.auth,sdp:anSdp(p,session.trickle)});
  if(room===session&&!session.connected){session.ice?.start();expectPeer(session);}
 }catch(e){if(room===session)reset(e.message);}
 finally{busy=false;}
};
$('reject').onclick=()=>reset('Request declined. Create a new code to try again.');
$('reset').onclick=()=>reset('Pairing ended. Create or enter a new code.');
$('copy').onclick=async()=>{
 $('pin').select();
 try{await navigator.clipboard.writeText($('pin').value);note('Code copied. Share it privately.');}catch{note('Code selected. Use your browser’s Copy command.');}
};
$('file').onchange=()=>{
 const files=[...$('file').files].slice(0,24);
 shared=new Map(files.map(f=>[crypto.randomUUID(),f]));
 $('local').textContent=files.length?files.length+' '+(files.length===1?'file':'files')+' available. Only these files are shared.':'No files shared yet.';
 catalog();
};
$('cancel').onclick=()=>transfer?.cancel();
$('decline').onclick=()=>transfer?.cancel('File declined.');
async function erase(){
 if(download){URL.revokeObjectURL(download);download=null;}
 if(temp){const {root,key}=temp;temp=null;await root.removeEntry(key).catch(()=>{});}
 $('save').removeAttribute('href');hide('export');
}
async function storage({name,size}){
 if(typeof window.showSaveFilePicker==='function'){
  const file=await window.showSaveFilePicker({suggestedName:name});
  return await file.createWritable();
 }
 if(!navigator.storage?.getDirectory)throw Error('This browser cannot stream to disk. Try Edge or Chrome on Windows as the receiver.');
 const root=await navigator.storage.getDirectory();
 const estimate=await navigator.storage.estimate?.();
 if(estimate?.quota!=null && estimate?.usage!=null && estimate.quota-estimate.usage<size)
  throw Error('Not enough local browser storage. Free space or receive on Windows.');
 const key='nearsend-'+Date.now()+'-'+crypto.randomUUID();
 const w=new Worker('./disk-worker.mjs',{type:'module'});
 let pos=0,closed=false,rejectPending=null;
 const call=(t,o={},x=[])=>new Promise((resolve,reject)=>{
  rejectPending=reject;
  w.onmessage=({data:m})=>{rejectPending=null;m.ok?resolve():reject(Error(m.error));};
  w.onerror=()=>{rejectPending=null;reject(Error('Browser disk streaming is unavailable.'));};
  w.postMessage({t,...o},x);
 });
 try{await call('open',{name:key});}
 catch(e){w.terminate();await root.removeEntry(key).catch(()=>{});throw e;}
 return {
  async write(bytes){const n=bytes.byteLength;await call('write',{at:pos,bytes},[bytes]);pos+=n;},
  async close(){
   await call('close');closed=true;w.terminate();
   const f=await (await root.getFileHandle(key)).getFile();
   await erase();temp={root,key};download=URL.createObjectURL(f);
   $('save').href=download;$('save').download=name;hide('export',false);
  },
  async abort(){if(!closed){w.terminate();rejectPending?.(Error('Canceled.'));rejectPending=null;}await root.removeEntry(key).catch(()=>{});}
 };
}
$('accept').onclick=async()=>{
 $('accept').disabled=true;
 try{await transfer.accept(storage);}catch(e){note(e.name==='AbortError'?'Save canceled. You can try again.':e.message);}
 finally{$('accept').disabled=false;}
};
$('erase').onclick=()=>void erase();
$('disconnect').onclick=()=>{
 reset();
};
if(!globalThis.isSecureContext){
 $('host').disabled=true;$('guest').disabled=true;
 note('Open this page over HTTPS, or use localhost for testing.');
}
if(navigator.storage?.getDirectory){
 navigator.storage.getDirectory().then(async root=>{
  for await(const key of root.keys()){
   const m=/^nearsend-(\d+)-[0-9a-f-]+$/.exec(key);
   if(m && Date.now()-Number(m[1])>24*60*60*1000)await root.removeEntry(key).catch(()=>{});
  }
 }).catch(()=>{});
}

const directInvite=/^#join=([0-9]{8})$/.exec(inviteHash);
if(directInvite&&globalThis.isSecureContext){
 $('guest-panel').hidden=false;
 $('join-pin').value=directInvite[1];
 note('One-to-one code filled in. Tap Request connection.');
}
return {switchBlock(){
 if(busy||room)return 'End your one-to-one session before switching modes.';
 if(temp)return 'Save the received file and clear its temporary copy before switching modes.';
 return '';},unmount(){clearTimeout(polling);clearInterval(joinTimer);pc?.close();}};
}
