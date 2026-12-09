import {archive} from './batch.mjs';
import {bridge,CHUNK} from './transfer.mjs';
import {queue} from './queue.mjs';
import {trickle} from './ice.mjs';
import {fetchRelay} from './turn.mjs';
export function mountGroup(root, inviteHash=''){
const $=id=>root.querySelector('#'+id), show=(id,on=true)=>{$(id).hidden=!on;}, note=tx=>{$('status').textContent=tx;};
const fmt=n=>n>=1024**3?(n/1024**3).toFixed(2)+' GiB':n>=1024**2?(n/1024**2).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';
let room=null,timer=null,globalBusy=false,roster=new Map(),peer=null,downloads=new Map(),closedJoin=false,started=0;
async function api(action,payload={}){
 const r=await fetch('/group-api/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-NearSend':'5'},body:JSON.stringify(payload),cache:'no-store'});
 let data;try{data=await r.json();}catch{throw Error('Group pairing is unavailable.');}
 if(!r.ok){const e=Error(data.error||'Group pairing failed.');e.status=r.status;e.mode=data.mode;throw e;}
 return data;
}
function diagnostic(p){
 const {local,remote}=p.ice?.stats()||{local:0,remote:0};
 if(!local)return 'This browser found no network route.';
 if(!remote)return 'No route arrived from the other device.';
 return 'Both devices exchanged routes, but none connected.';
}
function showFailure(p,session,host){
 if(room!==session||p.online||p.failed)return;
 p.failed=true;
 const detail=diagnostic(p);
 p.ice?.stop();clearTimeout(p.timeout);p.pc?.close();
 if(host){p.local=detail;devices();}else{note(detail+' Ask the sender to remove this device, then reopen the group invite.');}
 void api('fail',{...session.auth,...(host?{id:p.id}:{})}).catch(()=>{});
}
function watch(p,session,host){
 p.timeout=setTimeout(()=>showFailure(p,session,host),35000);
 p.pc.addEventListener('connectionstatechange',()=>{if(p.pc.connectionState==='failed')showFailure(p,session,host);});
 p.pc.addEventListener('iceconnectionstatechange',()=>{if(p.pc.iceConnectionState==='failed')showFailure(p,session,host);});
}
async function makePC(session,id){
 const iceServers=[];
 if($('stun').checked)iceServers.push({urls:'stun:stun.l.google.com:19302'});
 const turn=$('turn').value.trim();
 if(turn){
  if(!/^turns?:[^\s]+$/i.test(turn))throw Error('Enter a valid TURN URL.');
  iceServers.push({urls:turn,username:$('user').value,credential:$('pw').value});
 }else{
  if(!session.automatic)session.automatic=fetchRelay('/group-api/turn',{...session.auth,...(id?{id}:{})},'5');
  iceServers.push(...await session.automatic);
 }
 if(room!==session)return null;
 return new RTCPeerConnection({iceServers,iceTransportPolicy:'all'});
}
function leave(reason='Group ended.'){
 const old=room;room=null;closedJoin=false;clearTimeout(timer);
 if(old)void api(old.host?'end':'remove',old.auth).catch(()=>{});
 for(const p of roster.values()){p.ice?.stop();clearTimeout(p.timeout);p.pc?.close();}roster.clear();
 peer?.ice?.stop();clearTimeout(peer?.timeout);peer?.pc.close();peer=null;
 show('roles');show('host-panel',false);show('guest-panel',false);show('send-panel',false);show('end',false);
 show('offer',false);show('prog',false);show('receive-panel',downloads.size>0);
 $('file').value='';$('selection').textContent='No files selected.';
 $('meter').textContent='';
 note(reason);
}
function until(d){return performance.now()+Math.max(0,d.expires-(d.serverNow??Date.now()));}
function expiry(){
 closedJoin=true;$('code-note').textContent='Code expired. Connected devices can still receive files.';
 $('pin').value='';$('copy').disabled=true;$('copy-invite').disabled=true;
}
function devices(){
 $('devices').replaceChildren();
 const peers=[...roster.values()];
 const ready=peers.filter(p=>p.online&&p.q);
 $('send').disabled=!ready.length || ready.some(p=>p.q.busy) || !$('file').files.length;
 $('send').textContent=ready.length?'Send to all ('+ready.length+')':'Send to all';
 if(!peers.length){const li=document.createElement('li');li.textContent='Waiting for devices to join.';$('devices').append(li);return;}
 for(const p of peers){
  const li=document.createElement('li'),label=document.createElement('span'),actions=document.createElement('span');
  const stat=p.batch;
  const outcome=stat?.count?' · '+stat.finished+'/'+stat.count+' delivered'+(stat.skipped?' · '+stat.skipped+' declined/canceled':'')+(stat.failed?' · '+stat.failed+' failed':''):'';
  label.textContent=p.label+' · '+(p.online?'Connected':p.local||({requested:'Waiting for approval',approved:'Approved',offered:'Finding route',answered:'Connecting',connected:'Previously connected',failed:'Could not connect'})[p.phase])+outcome+(p.meter?' · '+p.meter:'');
  if(p.phase==='requested'&&!p.local&&!closedJoin){
   const a=document.createElement('button'),d=document.createElement('button');a.textContent='Approve';d.textContent='Decline';d.className='alt';
   a.onclick=()=>void approve(p);
   d.onclick=async()=>{if(!room?.host)return;try{await api('remove',{...room.auth,id:p.id});roster.delete(p.id);devices();}catch(e){note(e.message);}};
   actions.append(a,d);
  }else{
   const remove=document.createElement('button');remove.textContent='Remove';remove.className='alt';remove.setAttribute('aria-label','Remove '+p.label);
   remove.onclick=async()=>{
    if(!room?.host)return;
    if(p.q?.busy&&!confirm('Stop this device’s transfer?'))return;
    try{await api('remove',{...room.auth,id:p.id});}catch(e){if(e.status!==404){note(e.message);return;}}
    p.ice?.stop();clearTimeout(p.timeout);p.pc?.close();roster.delete(p.id);devices();
   };
   actions.append(remove);
  }
  li.append(label,actions);$('devices').append(li);
 }
}
function attachHost(ch,p,session){
 const x=bridge(ch,{chunkSize:()=>p.pc.sctp?.maxMessageSize||CHUNK,
  progress(_,n,total){p.meter=fmt(n)+' / '+fmt(total);devices();},
  state(t){if(t==='Disconnected.'){p.online=false;p.local='Disconnected';}p.q?.state(t);if(!p.q?.busy)p.meter='';devices();}
 });
 p.q=queue(x,()=>crypto.randomUUID(),s=>{p.batch=s;devices();});
 function ready(){
  if(room!==session)return;p.online=true;clearTimeout(p.timeout);p.ice?.stop();p.local='Connected';devices();
  void api('connected',{...session.auth,id:p.id}).catch(()=>{});
 }
 ch.addEventListener('open',ready,{once:true});if(ch.readyState==='open')ready();
}
async function approve(p){
 const session=room;if(!session?.host||p.local)return;p.local='Approving';devices();
 try{
  await api('approve',{...session.auth,id:p.id});
  if(room!==session)return;
  const pc=await makePC(session,p.id);if(!pc||!roster.has(p.id)){pc?.close();return;}p.pc=pc;p.local='Finding route';
  p.ice=trickle(pc,candidates=>api('ice',{...session.auth,id:p.id,candidates}));
  const ch=pc.createDataChannel('nearsend-group',{ordered:true});attachHost(ch,p,session);
  await pc.setLocalDescription(await pc.createOffer());
  if(room!==session)return;
  await api('offer',{...session.auth,id:p.id,sdp:pc.localDescription.sdp});
  p.ice.start();watch(p,session,true);
  p.local='Connecting';devices();
 }catch(e){
  p.local=e.message;p.failed=true;p.ice?.stop();clearTimeout(p.timeout);p.pc?.close();devices();
  void api('fail',{...session.auth,id:p.id}).catch(()=>{});
 }
}
function renderDownloads(){
 $('downloads').replaceChildren();show('export',downloads.size>0);
 for(const [key,d] of downloads){
  const li=document.createElement('li'),a=document.createElement('a'),clear=document.createElement('button');
  a.href=d.url;a.download=d.name;a.textContent='Save '+d.name;a.className='button';
  clear.textContent='Clear local copy';clear.className='alt';
  clear.onclick=async()=>{downloads.delete(key);URL.revokeObjectURL(d.url);await d.root.removeEntry(key).catch(()=>{});renderDownloads();if(!room&&!downloads.size)show('receive-panel',false);};
  li.append(a,clear);$('downloads').append(li);
 }
}
async function storage({name,size}){
 if(typeof window.showSaveFilePicker==='function'){
  const file=await window.showSaveFilePicker({suggestedName:name});
  return await file.createWritable();
 }
 if(!navigator.storage?.getDirectory)throw Error('This browser cannot stream to disk. Try Edge or Chrome on Windows as receiver.');
 const root=await navigator.storage.getDirectory();
 const estimate=await navigator.storage.estimate?.();
 if(estimate?.quota!=null&&estimate?.usage!=null&&estimate.quota-estimate.usage<size)throw Error('Not enough local browser storage.');
 const key='nearsend-'+Date.now()+'-'+crypto.randomUUID();
 const w=new Worker('/disk-worker.mjs',{type:'module'});
 let pos=0,closed=false,fail=null;
 const call=(t,o={},x=[])=>new Promise((resolve,reject)=>{
  fail=reject;w.onmessage=({data:m})=>{fail=null;m.ok?resolve():reject(Error(m.error));};
  w.onerror=()=>{fail=null;reject(Error('Browser disk streaming is unavailable.'));};
  w.postMessage({t,...o},x);
 });
 try{await call('open',{name:key});}
 catch(e){w.terminate();await root.removeEntry(key).catch(()=>{});throw e;}
 return {
  async write(bytes){const n=bytes.byteLength;await call('write',{at:pos,bytes},[bytes]);pos+=n;},
  async close(){
   await call('close');closed=true;w.terminate();
   const f=await (await root.getFileHandle(key)).getFile();downloads.set(key,{name,url:URL.createObjectURL(f),root});renderDownloads();
  },
  async abort(){if(!closed){w.terminate();fail?.(Error('Canceled.'));fail=null;}await root.removeEntry(key).catch(()=>{});}
 };
}
function attachGuest(ch,session){
 peer.bridge=bridge(ch,{
  offer(f){$('incoming').textContent=(f.batch?f.batch+' files in one ZIP':f.name)+' · '+fmt(f.size);$('accept').textContent=f.batch?'Accept & save all':'Accept & save';show('offer');show('prog',false);note('Incoming file. Accept to save it.');},
  progress(_,n,total){$('prog').value=total?n/total:1;$('meter').textContent=fmt(n)+' / '+fmt(total)+' · '+fmt(n/Math.max(.2,(performance.now()-started)/1000))+'/s';},
  state(t){if(room!==session)return;
   if(t==='Receiving…'){started=performance.now();$('prog').value=0;show('prog');show('offer',false);}
   else{show('prog',false);show('offer',false);$('meter').textContent='';}
   note(t);
  }
 });
 function ready(){if(room!==session)return;session.online=true;peer.online=true;clearTimeout(peer.timeout);peer.ice?.stop();clearTimeout(timer);show('receive-panel');note('Connected. Waiting for the sender to share files.');}
 ch.addEventListener('open',ready,{once:true});if(ch.readyState==='open')ready();
}
async function tick(session){
 if(room!==session)return;
 if(performance.now()>session.until){
  if(session.host)expiry();
  else if(!session.online)leave('Group code expired before connecting.');
  return;
 }
 try{
  const r=await api('state',session.auth);
  if(room!==session)return;
  if(session.host){
   const seen=new Set(r.peers.map(s=>s.id));
   for(const [id,p] of roster){if(!seen.has(id)&&!p.online){p.ice?.stop();clearTimeout(p.timeout);p.pc?.close();roster.delete(id);}}
   for(const s of r.peers){
    let p=roster.get(s.id);
    if(!p){p={id:s.id};roster.set(s.id,p);}
    p.label=s.label;p.phase=s.phase;
    if(s.phase==='failed'&&!p.online&&!p.failed){
     p.failed=true;p.local='Receiver could not connect';p.ice?.stop();clearTimeout(p.timeout);p.pc?.close();
    }
    if(s.phase==='answered'&&s.answer&&p.pc&&!p.answer&&!p.failed){
     p.answer=true;
     void p.pc.setRemoteDescription({type:'answer',sdp:s.answer}).then(()=>p.ice.ready()).catch(()=>showFailure(p,session,true));
    }
    if(s.ice?.length&&!p.failed)void p.ice?.read(s.ice);
   }
   devices();
  }else{
   if(r.phase==='failed'){
    if(peer&&!peer.failed){peer.failed=true;peer.ice?.stop();clearTimeout(peer.timeout);peer.pc.close();}
    note('The group could not find a connection. Ask the sender to remove this device, then reopen the invite.');return;
   }
   if(r.phase==='approved')note('Approved. Waiting for the sender’s network route…');
   if(r.phase==='offered'&&r.signal&&!peer){
    const pc=await makePC(session);if(!pc)return;peer={pc,bridge:null,online:false};
    peer.ice=trickle(pc,candidates=>api('ice',{...session.auth,candidates}));
    pc.addEventListener('datachannel',e=>{if(room===session&&e.channel.label==='nearsend-group')attachGuest(e.channel,session);else e.channel.close();});
    await pc.setRemoteDescription({type:'offer',sdp:r.signal});
    void peer.ice.read(r.ice);void peer.ice.ready();
    await pc.setLocalDescription(await pc.createAnswer());
    if(room!==session)return;
    await api('answer',{...session.auth,sdp:pc.localDescription.sdp});
    peer.ice.start();
    if(!session.online){note('Connecting devices…');watch(peer,session,false);}
   }else if(peer&&!peer.failed&&r.ice?.length){void peer.ice.read(r.ice);}
  }
 }catch(e){
  if(room!==session)return;
  if(e.status===404||(!session.host&&peer)){leave(e.message);return;}
  note(e.message);
 }
 if(room===session&&!session.online&&!closedJoin&&!(!session.host&&peer?.failed))timer=setTimeout(()=>void tick(session),(session.host?[...roster.values()].some(p=>p.pc&&!p.online&&!p.failed):!!peer)?700:1500);
}
$('create').onclick=async()=>{
 if(room||globalBusy)return;globalBusy=true;
 try{
  const d=await api('create');room={auth:{code:d.code,token:d.token},until:until(d),host:true};
  $('pin').value=d.code;$('copy').disabled=false;$('copy-invite').disabled=false;$('code-note').textContent='Use the same code on up to five receivers. Joining ends after five minutes.';
  show('roles',false);show('guest-panel',false);show('host-panel');show('end');show('send-panel');devices();note('Share the group code with your receivers.');void tick(room);
 }catch(e){note(e.message);}finally{globalBusy=false;}
};
$('join-mode').onclick=()=>{if(!room&&!globalBusy){show('guest-panel');$('join-pin').focus();}};
$('guest-panel').onsubmit=async e=>{
 e.preventDefault();if(room||globalBusy)return;globalBusy=true;
 try{
  show('switch-mode',false);const d=await api('join',{code:$('join-pin').value.trim(),label:$('label').value});
  room={auth:{code:d.code,token:d.token,id:d.id},until:until(d),host:false};
  show('roles',false);show('guest-panel',false);show('end');note('Request sent. Wait for the sender to approve.');void tick(room);
 }catch(e){
  if(e.mode==='direct'){const a=$('switch-mode');a.href='/direct#join='+encodeURIComponent($('join-pin').value.trim());show('switch-mode');}
  note(e.message);
 }finally{globalBusy=false;}
};
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('pin').value);note('Code copied. Share it privately.');}catch{$('pin').select();note('Code selected. Use Copy.');}};
$('copy-invite').onclick=async()=>{
 const code=$('pin').value;if(!/^\d{8}$/.test(code))return;
 const link=location.origin+'/#join='+code;
 try{await navigator.clipboard.writeText(link);note('Group invite copied. Receiver can open it and tap Request connection.');}
 catch{note('Could not copy the link. Use Copy code and send the group page separately.');}
};
const groupInvite=/^#join=([0-9]{8})$/.exec(inviteHash);
if(groupInvite&&globalThis.isSecureContext){
 show('guest-panel');$('join-pin').value=groupInvite[1];
 note('Group code filled in. Tap Request connection.');
}
$('end').onclick=()=>{if(room?.host&&[...roster.values()].some(x=>x.q?.busy)&&!confirm('Stop all active transfers?'))return;leave();};
$('file').onchange=()=>{const n=Math.min($('file').files.length,24);$('selection').textContent=n?n+' selected'+($('file').files.length>24?' (first 24 will be sent)':''):'No files selected.';devices();};
$('send').onclick=()=>{
 const batch=[...$('file').files].slice(0,24), targets=[...roster.values()].filter(p=>p.online&&p.q);
 if(!batch.length||!targets.length||targets.some(p=>p.q.busy))return;
 for(const p of targets)p.q.start(batch.length>1?[archive(batch)]:batch);
 note('Sending to '+targets.length+' '+(targets.length===1?'device':'devices')+'. Each receiver must accept the files.');
};
$('accept').onclick=async()=>{$('accept').disabled=true;try{await peer?.bridge?.accept(storage);}catch(e){note(e.name==='AbortError'?'Save canceled. You can try again.':e.message);}finally{$('accept').disabled=false;}};
$('decline').onclick=()=>peer?.bridge?.cancel('File declined.');
if(!globalThis.isSecureContext){$('create').disabled=true;$('join-mode').disabled=true;note('Open this page over HTTPS.');}
if(navigator.storage?.getDirectory) navigator.storage.getDirectory().then(async root=>{
 for await(const key of root.keys()){const m=/^nearsend-(\d+)-[0-9a-f-]+$/.exec(key);if(m && Date.now()-Number(m[1])>86400000)await root.removeEntry(key).catch(()=>{});}
}).catch(()=>{});
return {switchBlock(){
 if(globalBusy||room)return 'End your group session before switching modes.';
 if(downloads.size)return 'Save your received files and clear the temporary copies before switching modes.';
 return '';},unmount(){clearTimeout(timer);for(const p of roster.values())p.pc?.close();peer?.pc.close();}};
}
