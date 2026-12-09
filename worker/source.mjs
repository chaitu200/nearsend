const MS=5*60*1000, MAX_SDP=48000;
const rxCode=/^[0-9]{8}$/, rxToken=/^[0-9a-f]{48}$/;
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
const digest=async s=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))));
const token=()=>hex(crypto.getRandomValues(new Uint8Array(24)));
function number(){
 const r=new Uint32Array(1);
 do{crypto.getRandomValues(r);}while(r[0]>=4200000000);
 return String(r[0]%100000000).padStart(8,"0");
}
function result(status,data,extra={}){
 return Response.json(data,{status,headers:{...extra,"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}});
}
const ok=x=>result(200,x);
const fail=(status,error)=>result(status,{error});
function cooldown(now){
 const retryAfter=Math.ceil((60000-now%60000)/1000);
 return result(429,{error:"Too many pairing attempts.",retryAfter},{"Retry-After":String(retryAfter)});
}
function state(row,host){
 return {
  phase:row.phase,expires:row.expires,
  signal:host?(row.phase==="paired"?row.answer:null):(["approved","offered","paired"].includes(row.phase)?row.offer:null)
 };
}
async function checkedBody(req){
 const limit=52000, raw=req.headers.get("content-length");
 if(raw && Number(raw)>limit)throw Error("Request is too large.");
 if(!req.body)throw Error("Missing request.");
 const reader=req.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
 let n=0,s="";
 while(true){const r=await reader.read();if(r.done)break;n+=r.value.length;
  if(n>limit){await reader.cancel();throw Error("Request is too large.");}
  s+=decoder.decode(r.value,{stream:true});
 }
 const object=JSON.parse(s+decoder.decode());
 if(!object||typeof object!=="object"||Array.isArray(object))throw Error("Invalid request.");
 return object;
}
async function bucketRate(db,who,what,now,limit){
 const bucket=Math.floor(now/60000);
 const key=await digest(what+":"+bucket+":"+who);
 const row=await db.prepare("INSERT INTO rate_v1(key,expires,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count<=? RETURNING count").bind(key,(bucket+2)*60000,limit).first();
 return !!row&&row.count<=limit;
}
async function rate(db,req,what,now,limit,code=null){
 const ip=req.headers.get("CF-Connecting-IP")?.trim().slice(0,64);
 if(ip)return bucketRate(db,ip,what,now,limit);
 // If the hosting proxy omits a client address, isolate each code while
 // still bounding all anonymous attempts across requests and rooms.
 if(code&&!await bucketRate(db,code,what+":code",now,6))return false;
 return bucketRate(db,"unclassified",what,now,code?48:limit);
}
function relayCredential(env){
 if(env.NEARSEND_TURN_QUOTA_CONFIRMED!=="yes")return null;
 const username=env.NEARSEND_TURN_USERNAME,credential=env.NEARSEND_TURN_PASSWORD;
 if(typeof username!=="string"||!username.length||username.length>512||
    typeof credential!=="string"||!credential.length||credential.length>1024)return null;
 const defaults="turn:global.relay.metered.ca:443?transport=udp,turns:global.relay.metered.ca:443?transport=tcp,turn:global.relay.metered.ca:443?transport=tcp";
 const urls=String(env.NEARSEND_TURN_URLS||defaults).split(",").map(s=>s.trim());
 if(!urls.length||urls.length>8||urls.some(s=>!/^turns?:[a-z0-9.-]+:\d{1,5}(?:\?transport=(?:udp|tcp))?$/i.test(s)||s.length>160))return null;
 return {urls:[...new Set(urls)],username,credential};
}
async function relayReply(env,scope,who,now){
 const config=relayCredential(env);
 if(!config)return ok({iceServers:[]});
 if(!await bucketRate(env.NEARSEND_DB,who,"turn:"+scope,now,8))return cooldown(now);
 return ok({iceServers:[config]});
}
export async function api(req,env){
 const path=new URL(req.url).pathname;
 if(req.method!=="POST"||req.headers.get("X-NearSend")!=="4"||
    !["same-origin","none",null].includes(req.headers.get("Sec-Fetch-Site"))||
    !(req.headers.get("Content-Type")||"").startsWith("application/json"))
  return fail(403,"Open the official NearSend page.");
 const action=path.replace("/api/","");
 if(!["create","join","state","approve","reject","offer","answer","cancel","ice","connected","turn"].includes(action))return fail(404,"Not found.");
 let body;
 try{body=await checkedBody(req);}catch{return fail(400,"Invalid request.");}
 const db=env.NEARSEND_DB, now=Date.now();
 if(!db)return fail(503,"Pairing service is unavailable.");
 if(action==="create"){
  if(!await rate(db,req,"create",now,8))return cooldown(now);
  await db.batch([
   db.prepare("DELETE FROM rooms_v1 WHERE expires<=?").bind(now),
   db.prepare("DELETE FROM rate_v1 WHERE expires<=?").bind(now)
  ]);
  const count=await db.prepare("SELECT count(*) AS n FROM rooms_v1").first("n");
  if(count>=2000)return fail(503,"Pairing is busy. Try again shortly.");
  const secret=token(), host=await digest(secret);
  for(let i=0;i<5;i++){
   const code=number(), fresh=await db.prepare("INSERT INTO rooms_v1(code,created,expires,phase,host,host_trickle) VALUES(?,?,?,'waiting',?,?) ON CONFLICT(code) DO NOTHING RETURNING code").bind(code,now,now+MS,host,body.trickle===true?1:0).first();
   if(fresh)return ok({code,token:secret,expires:now+MS,serverNow:now});
  }
  return fail(503,"Could not make a code. Try again.");
 }
 const code=String(body.code||"");
 if(!rxCode.test(code))return fail(400,"Enter the 8-digit pairing code.");
 if(action==="join"){
  if(!await rate(db,req,"join",now,12,code))return cooldown(now);
  const newToken=token();
  const joined=await db.prepare("UPDATE rooms_v1 SET guest=?,guest_trickle=?,phase='requested' WHERE code=? AND expires>? AND phase='waiting' RETURNING expires").bind(await digest(newToken),body.trickle===true?1:0,code,now).first();
  if(!joined){
   const groupRoom=await db.prepare("SELECT expires FROM broadcast_rooms WHERE code=? AND expires>?").bind(code,now).first();
   if(groupRoom)return result(409,{error:"This is a group code. Open Group sharing to join.",mode:"group"});
   const oldRoom=await db.prepare("SELECT phase,expires FROM rooms_v1 WHERE code=?").bind(code).first();
   if(oldRoom?.expires<=now)return fail(410,"This one-to-one code expired. Ask for a new code.");
   if(oldRoom)return fail(409,"This code was already used. Ask for a new one-to-one code.");
   return fail(404,"One-to-one code not found. Check the digits or open Group sharing if the sender chose Create group.");
  }
  return ok({code,token:newToken,expires:joined.expires,serverNow:now});
 }
 const secret=String(body.token||"");
 if(!rxToken.test(secret))return fail(403,"Invalid pairing session.");
 const key=await digest(secret);
 const row=await db.prepare("SELECT * FROM rooms_v1 WHERE code=? AND expires>? AND (host=? OR guest=?)").bind(code,now,key,key).first();
 if(!row)return fail(404,"Pairing ended. Create a new code.");
 const host=row.host===key;
 if(action==="turn"){
  if(!["approved","offered","paired"].includes(row.phase))return fail(409,"Approve the device before requesting a backup route.");
  return relayReply(env,"direct",key,now);
 }
 const trickle=!!(row.host_trickle&&row.guest_trickle);
 if(action==="state"){
  const ice=trickle&&["offered","paired"].includes(row.phase)?(await db.prepare("SELECT n,c FROM direct_ice WHERE code=? AND side=? ORDER BY n").bind(code,host?"guest":"host").all()).results:[];
  return ok({...state(row,host),trickle,ice});
 }
 if(action==="ice"){
  if(!trickle||!(host?["offered","paired"].includes(row.phase):row.phase==="paired"))return fail(409,"This session is not exchanging routes.");
  if(!Array.isArray(body.candidates)||!body.candidates.length||body.candidates.length>12)return fail(400,"Invalid route list.");
  const candidates=body.candidates.map(iceCandidate);
  if(candidates.some(c=>c===null))return fail(400,"Invalid route candidate.");
  const side=host?"host":"guest";
  await db.batch(candidates.map(c=>db.prepare("INSERT OR IGNORE INTO direct_ice(code,side,n,c) SELECT ?,?,COALESCE(MAX(n),0)+1,? FROM direct_ice WHERE code=? AND side=? HAVING COALESCE(MAX(n),0)<32").bind(code,side,c,code,side)));
  return ok({accepted:true});
 }
 if(action==="connected"){
  if(row.phase!=="paired")return fail(409,"The other device has not answered yet.");
  const update=await db.prepare(host?"UPDATE rooms_v1 SET host_open=1 WHERE code=? AND host=? RETURNING host_open,guest_open":"UPDATE rooms_v1 SET guest_open=1 WHERE code=? AND guest=? RETURNING host_open,guest_open").bind(code,key).first();
  if(update?.host_open&&update?.guest_open)await db.prepare("DELETE FROM rooms_v1 WHERE code=? AND host_open=1 AND guest_open=1").bind(code).run();
  return ok({confirmed:!!update});
 }
 if(action==="cancel"||action==="reject"){
  if(action==="reject"&&!host)return fail(403,"Only the sender can decline this request.");
  await db.prepare("DELETE FROM rooms_v1 WHERE code=? AND (host=? OR guest=?)").bind(code,key,key).run();
  return ok({ended:true});
 }
 const sdp=body.sdp;
 if(action==="approve"&&host&&row.phase==="requested"){
  const up=await db.prepare("UPDATE rooms_v1 SET phase='approved' WHERE code=? AND host=? AND expires>? AND phase='requested' RETURNING code").bind(code,key,now).first();
  if(up)return ok({approved:true,trickle});
 }
 if(action==="offer"&&host&&row.phase==="approved"&&typeof sdp==="string"&&sdp.length<=MAX_SDP&&sdp.startsWith("v=0")){
  const up=await db.prepare("UPDATE rooms_v1 SET offer=?,phase='offered' WHERE code=? AND host=? AND expires>? AND phase='approved' RETURNING code").bind(sdp,code,key,now).first();
  if(up)return ok({stored:true});
 }
 if(action==="answer"&&!host&&row.phase==="offered"&&typeof sdp==="string"&&sdp.length<=MAX_SDP&&sdp.startsWith("v=0")){
  const up=await db.prepare("UPDATE rooms_v1 SET answer=?,phase='paired' WHERE code=? AND guest=? AND expires>? AND phase='offered' RETURNING code").bind(sdp,code,key,now).first();
  if(up)return ok({stored:true});
 }
 return fail(409,"This step is not available for your device.");
}
export default {
 async fetch(req,env){
  const url=new URL(req.url);
  if(url.pathname.startsWith("/group-api/")){
   try{return await group(req,env);}catch(e){console.error("NearSend group internal error",e?.name);return fail(503,"Group pairing temporarily unavailable.");}
  }
  if(url.pathname.startsWith("/api/")){
   try{return await api(req,env);}catch(e){console.error("NearSend pairing internal error",e?.name);return fail(503,"Pairing service temporarily unavailable.");}
  }
  const a=assets[url.pathname];
  if(!a||!(req.method==="GET"||req.method==="HEAD"))return fail(404,"Not found.");
  return new Response(req.method==="HEAD"?null:a[1],{headers:{"Content-Type":a[0],"Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Cache-Control":"no-cache","X-Frame-Options":"DENY"}});
 },
 async scheduled(_event,env){
  const db=env.NEARSEND_DB;const now=Date.now();
  await db.batch([db.prepare("DELETE FROM rooms_v1 WHERE expires<=?").bind(now),db.prepare("DELETE FROM rate_v1 WHERE expires<=?").bind(now)]);
 }
};


const GROUP_CAP=5, rxPeer=/^[a-f0-9-]{36}$/;
function iceCandidate(input){
 if(!input||typeof input.candidate!=="string"||!/^candidate:\S/.test(input.candidate)||input.candidate.length>1200||/[\r\n\x00]/.test(input.candidate))return null;
 const mid=input.sdpMid,index=input.sdpMLineIndex,frag=input.usernameFragment;
 if(mid!=null&&(typeof mid!=="string"||mid.length>32))return null;
 if(index!=null&&(!Number.isInteger(index)||index<0||index>16))return null;
 if(mid==null&&index==null)return null;
 if(frag!=null&&(typeof frag!=="string"||frag.length>256))return null;
 return JSON.stringify({candidate:input.candidate,sdpMid:mid??null,sdpMLineIndex:index??null,usernameFragment:frag??null});
}
export async function group(req,env){
 const action=new URL(req.url).pathname.slice("/group-api/".length);
 if(req.method!=="POST"||req.headers.get("X-NearSend")!=="5"||
    !["same-origin","none",null].includes(req.headers.get("Sec-Fetch-Site"))||
    !(req.headers.get("Content-Type")||"").startsWith("application/json"))return fail(403,"Open the official NearSend page.");
 let b;try{b=await checkedBody(req);}catch{return fail(400,"Invalid request.");}
 const db=env.NEARSEND_DB,now=Date.now();
 if(!db)return fail(503,"Pairing service is unavailable.");
 if(action==="create"){
  if(!await rate(db,req,"group-create",now,8))return cooldown(now);
  await db.batch([
   db.prepare("DELETE FROM broadcast_rooms WHERE expires<=?").bind(now),
   db.prepare("DELETE FROM rate_v1 WHERE expires<=?").bind(now),
  ]);
  if(await db.prepare("SELECT count(*) AS n FROM broadcast_rooms").first("n")>=2000)return fail(503,"Pairing is busy.");
  const s=token(),h=await digest(s);
  for(let i=0;i<5;i++){
   const c=number();
   const row=await db.prepare("INSERT INTO broadcast_rooms(code,expires,host) VALUES(?,?,?) ON CONFLICT(code) DO NOTHING RETURNING code").bind(c,now+MS,h).first();
   if(row)return ok({code:c,token:s,expires:now+MS,serverNow:now,cap:GROUP_CAP});
  }
  return fail(503,"Could not create a group. Try again.");
 }
 const code=String(b.code||"");
 if(!rxCode.test(code))return fail(400,"Enter the 8-digit group code.");
 if(action==="join"){
  if(!await rate(db,req,"group-join",now,12,code))return cooldown(now);
  const s=token(),h=await digest(s),id=crypto.randomUUID();
  const label=String(b.label||"").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,"").trim().slice(0,30)||"Unnamed device";
  const row=await db.prepare("INSERT INTO broadcast_peers(id,code,guest,label,phase) SELECT ?,code,?,?,'requested' FROM broadcast_rooms AS r WHERE code=? AND expires>? AND (SELECT COUNT(*) FROM broadcast_peers WHERE code=r.code)<? RETURNING id").bind(id,h,label,code,now,GROUP_CAP).first();
  if(!row){
   const own=await db.prepare("SELECT expires FROM broadcast_rooms WHERE code=?").bind(code).first();
   if(own?.expires<=now)return fail(410,"This group code expired. Ask the sender for a new invite link.");
   if(own)return fail(409,"The group already has five receiver slots taken. Ask the sender to remove a device or create a new group.");
   const direct=await db.prepare("SELECT code FROM rooms_v1 WHERE code=? AND expires>?").bind(code,now).first();
   if(direct)return result(409,{error:"This is a one-to-one code. Open One-to-one sharing to join.",mode:"direct"});
   return fail(404,"Group code not found. Check the digits or open the sender’s group invite link.");
  }
  const info=await db.prepare("SELECT expires FROM broadcast_rooms WHERE code=?").bind(code).first();
  if(!info)return fail(404,"Group ended.");
  return ok({code,token:s,id,expires:info.expires,serverNow:now});
 }
 const s=String(b.token||"");
 if(!rxToken.test(s))return fail(403,"Invalid group session.");
 const key=await digest(s);
 const room=await db.prepare("SELECT host,expires FROM broadcast_rooms WHERE code=? AND expires>?").bind(code,now).first();
 if(!room)return fail(404,"Group pairing ended.");
 const host=key===room.host,id=String(b.id||"");
 if(host&&action==="state"){
  const rows=await db.prepare("SELECT id,label,phase,answer FROM broadcast_peers WHERE code=? ORDER BY rowid").bind(code).all();
  const routes=await db.prepare("SELECT ice.peer,ice.n,ice.c FROM broadcast_ice AS ice JOIN broadcast_peers AS p ON p.id=ice.peer WHERE p.code=? AND ice.side='guest' AND p.phase='answered' ORDER BY ice.n").bind(code).all();
  const grouped=new Map();
  for(const {peer,n,c} of routes.results){
   const list=grouped.get(peer)||[];list.push({n,c});grouped.set(peer,list);
  }
  return ok({expires:room.expires,peers:rows.results.map(p=>({...p,ice:grouped.get(p.id)||[]}))});
 }
 if(host&&action==="end"){
  await db.prepare("DELETE FROM broadcast_rooms WHERE code=? AND host=?").bind(code,key).run();
  return ok({ended:true});
 }
 if(!rxPeer.test(id))return fail(403,"Invalid device.");
 const p=await db.prepare("SELECT guest,phase,offer FROM broadcast_peers WHERE code=? AND id=?").bind(code,id).first();
 if(!p||(!host&&p.guest!==key))return fail(404,"The sender ended or declined this device’s request.");
 if(action==="turn"){
  if(!["approved","offered","answered"].includes(p.phase))return fail(409,"Approve the device before requesting a backup route.");
  return relayReply(env,"group",key,now);
 }
 if(!host&&action==="state"){
  const rows=["offered","answered"].includes(p.phase)?(await db.prepare("SELECT n,c FROM broadcast_ice WHERE peer=? AND side='host' ORDER BY n").bind(id).all()).results:[];
  return ok({expires:room.expires,phase:p.phase,signal:p.phase==="offered"?p.offer:null,ice:rows});
 }
 if(action==="ice"){
  if(!(host?["offered","answered"].includes(p.phase):p.phase==="answered"))return fail(409,"Device is not exchanging routes.");
  if(!Array.isArray(b.candidates)||!b.candidates.length||b.candidates.length>12)return fail(400,"Invalid route list.");
  const candidates=b.candidates.map(iceCandidate);
  if(candidates.some(c=>c===null))return fail(400,"Invalid route candidate.");
  const side=host?"host":"guest";
  await db.batch(candidates.map(c=>db.prepare("INSERT OR IGNORE INTO broadcast_ice(peer,side,n,c) SELECT ?,?,COALESCE(MAX(n),0)+1,? FROM broadcast_ice WHERE peer=? AND side=? HAVING COALESCE(MAX(n),0)<32").bind(id,side,c,id,side)));
  return ok({accepted:true});
 }
 if(action==="fail"){
  if(!["approved","offered","answered"].includes(p.phase))return fail(409,"Device is not connecting.");
  const row=await db.prepare("UPDATE broadcast_peers SET phase='failed',offer=NULL,answer=NULL WHERE id=? AND code=? AND phase IN ('approved','offered','answered') RETURNING id").bind(id,code).first();
  if(row)await db.prepare("DELETE FROM broadcast_ice WHERE peer=?").bind(id).run();
  return ok({updated:!!row});
 }
 if(action==="remove"){
  await db.prepare("DELETE FROM broadcast_peers WHERE code=? AND id=?").bind(code,id).run();
  return ok({ended:true});
 }
 let next=null,old=null,field=null;
 const signal=b.sdp;
 if(host&&action==="approve"){next="approved";old="requested";}
 if(host&&action==="offer"){next="offered";old="approved";field="offer";}
 if(!host&&action==="answer"){next="answered";old="offered";field="answer";}
 if(host&&action==="connected"){next="connected";old="answered";}
 if(!next||old!==p.phase)return fail(409,"This step is unavailable for this device.");
 if(field&&(typeof signal!=="string"||signal.length>MAX_SDP||!signal.startsWith("v=0")))return fail(400,"Invalid route.");
 const q=field
  ?db.prepare("UPDATE broadcast_peers SET phase=?,"+field+"=? WHERE id=? AND code=? AND phase=? RETURNING id").bind(next,signal,id,code,old)
  :db.prepare("UPDATE broadcast_peers SET phase=?"+(action==="connected"?",offer=NULL,answer=NULL":"")+" WHERE id=? AND code=? AND phase=? RETURNING id").bind(next,id,code,old);
 const row=await q.first();
 if(row&&action==="connected")await db.prepare("DELETE FROM broadcast_ice WHERE peer=?").bind(id).run();
 return row?ok({updated:true}):fail(409,"This device has already changed state.");
}
