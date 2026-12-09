const VALID=/^(stun|stuns|turn|turns):[a-z0-9.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
const isTurn=url=>/^turns?:/i.test(url);
function list(raw){
 const arr=Array.isArray(raw)?raw:[raw];
 if(!arr.length||arr.length>8||arr.some(x=>typeof x!=='string'||x.length>160||!VALID.test(x)))
  throw Error('Use valid STUN or TURN hostnames and ports.');
 return [...new Set(arr)];
}
export function relayConfig({fallbackStun=true,turnedOnly=false,url='',user='',password='',json=''}={}){
 const iceServers=[];
 if(fallbackStun&&!turnedOnly)iceServers.push({urls:'stun:stun.l.google.com:19302'});
 const add=e=>{
  if(!e||typeof e!=='object')throw Error('TURN credentials must be an ICE server object.');
  const urls=list(e.urls);
  if(urls.some(isTurn)){
   if(typeof e.username!=='string'||!e.username.length||e.username.length>512||typeof e.credential!=='string'||!e.credential.length||e.credential.length>1024)
    throw Error('TURN needs a username and password, not an account API key.');
   iceServers.push({urls,username:e.username,credential:e.credential});
  } else if(!turnedOnly){iceServers.push({urls});}
 };
 json=json.trim();url=url.trim();
 if(json){
  if(json.length>16000)throw Error('Too much configuration. Paste only the TURN credentials JSON.');
  let x;try{x=JSON.parse(json);}catch{throw Error('Paste the JSON containing iceServers, not the API key.');}
  const raw=x?.iceServers??x,rows=Array.isArray(raw)?raw:[raw];
  if(!rows.length||rows.length>4)throw Error('Expected up to four ICE server entries.');
  for(const row of rows)add(row);
 }else if(url){
  if(!isTurn(url))throw Error('The relay URL must begin with turn: or turns:.');
  add({urls:url,username:user,credential:password});
 }
 const hasRelay=iceServers.some(e=>(Array.isArray(e.urls)?e.urls:[e.urls]).some(isTurn));
 if((turnedOnly||json)&&!hasRelay)throw Error('Add TURN details to check a relay. STUN alone can’t relay files.');
 return {config:{iceServers,iceTransportPolicy:turnedOnly?'relay':'all'},hasRelay};
}
export async function probeRelay(config, make=(v)=>new RTCPeerConnection(v), timeout=12000){
 const p=make({...config,iceTransportPolicy:'relay'});
 let timer;
 try{
  return await new Promise((resolve,reject)=>{
   timer=setTimeout(()=>resolve(false),timeout);
   p.addEventListener('icecandidate',ev=>{
    if(ev.candidate?.type==='relay')resolve(true);
    else if(!ev.candidate)resolve(/ typ relay(?:\s|$)/m.test(p.localDescription?.sdp||''));
   });
   p.addEventListener('icegatheringstatechange',()=>{
    if(p.iceGatheringState==='complete')resolve(/ typ relay(?:\s|$)/m.test(p.localDescription?.sdp||''));
   });
   try{p.createDataChannel('relay-check');p.createOffer().then(desc=>p.setLocalDescription(desc)).catch(reject);}
   catch(e){reject(e);}
  });
 }finally{clearTimeout(timer);p.close();}
}


// A relay service response is optional; direct pairing must remain usable
// if the operator has not configured it or the settings request is slow.
export async function fetchRelay(path,auth,version,{timeout=2200,fetcher=fetch}={}){
 const c=new AbortController();
 const timer=setTimeout(()=>c.abort(),timeout);
 try{
  const r=await fetcher(path,{method:'POST',headers:{'Content-Type':'application/json','X-NearSend':version},
   body:JSON.stringify(auth),cache:'no-store',signal:c.signal});
  if(!r.ok)return [];
  const data=await r.json();
  return Array.isArray(data.iceServers)?data.iceServers:[];
 }catch{return [];}
 finally{clearTimeout(timer);}
}
