export function trickle(pc,send,{delay=180}={}){
 let pending=[],seen=new Set(),remote=[],stopped=false,timer=null,started=false,sending=false,remoteReady=false,rel=Promise.resolve();
 let local=0,applied=0,rejected=0;
 function schedule(wait=delay){if(stopped||!started||timer||sending||!pending.length)return;timer=setTimeout(()=>{timer=null;void flush();},wait);}
 async function flush(){
  if(stopped||sending||!pending.length)return;
  sending=true;
  const batch=pending.slice(0,12);
  try{
   await send(batch.map(c=>c.value));pending.splice(0,batch.length);
  }catch(e){
   if([400,403,404,409,410].includes(e?.status)||batch[0].attempt>=3){pending.splice(0,batch.length);}else batch.forEach(b=>b.attempt++);
  }finally{sending=false;schedule(batch[0].attempt?500:delay);}
 }
 const capture=({candidate:c})=>{
  if(stopped||!c?.candidate||local>=32)return;
  const value=typeof c.toJSON==='function'?c.toJSON():{candidate:c.candidate,sdpMid:c.sdpMid,sdpMLineIndex:c.sdpMLineIndex,usernameFragment:c.usernameFragment};
  pending.push({value,attempt:0});local++;schedule();
 };
 pc.addEventListener('icecandidate',capture);
 function apply(){
  if(!remoteReady||!remote.length||stopped)return rel;
  const batch=remote.splice(0);
  rel=rel.then(async()=>{
   for(const row of batch){
    if(stopped)break;
    try{await pc.addIceCandidate(row.c);applied++;}catch{rejected++;}
   }
  });
  return rel;
 }
 return {
  start(){started=true;schedule(0);},
  read(rows=[]){
   if(stopped)return rel;
   for(const row of rows){
    if(Number.isInteger(row?.n)&&row.n>=1&&row.n<=32&&typeof row.c==='string'&&!seen.has(row.n)){
     seen.add(row.n);
     try{remote.push({c:JSON.parse(row.c)});}catch{rejected++;}
    }
   }
   return apply();
  },
  ready(){remoteReady=true;return apply();},
  stats(){return {local,remote:seen.size,applied,rejected};},
  stop(){
   stopped=true;pending=[];remote=[];clearTimeout(timer);pc.removeEventListener('icecandidate',capture);
  }
 };
}
