export const CHUNK=64*1024, WINDOW=32*1024*1024;
const BUF=2*1024*1024, WRITE_BATCH=512*1024, STALL=120_000;

export function safeName(s) {
  const n=String(s).replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'_').trim().replace(/[. ]+$/,'').slice(0,200).replace(/[. ]+$/,'');
  return !n||/^(aux|nul|prn|con|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n)?'NearSend-'+(n||'file'):n;
}

export function bridge(ch, {offer=()=>{}, progress=()=>{}, state=()=>{}, chunkSize=()=>CHUNK, onControl=()=>{}}={}) {
  ch.binaryType='arraybuffer';
  ch.bufferedAmountLowThreshold=BUF/2;
  let op=null, chain=Promise.resolve(), dead=false, timer=null;
  const signal=(t,v={})=>{if(ch.readyState!=='open')throw Error('Not connected.');ch.send(JSON.stringify({t,...v}));};
  function arm(){
    clearTimeout(timer);
    if(op) timer=setTimeout(()=>cancel('Timed out waiting for the other device.'),STALL);
  }
  function clear(note, abort=true){
    const old=op;op=null;clearTimeout(timer);
    if(abort && old?.writer)void Promise.resolve().then(()=>old.writer.abort()).catch(()=>{});
    old?.wake?.();
    state(note,old?.type);
  }
  function cancel(note='Transfer canceled.'){
    if(!op)return;
    try{signal('cancel',{id:op.id});}catch{}
    clear(note);
  }
  async function waitForRoom(s){
    while (op===s && (ch.bufferedAmount>BUF || s.sent-s.acked>=WINDOW)){
      await new Promise(resolve=>{
        const done=()=>{clearTimeout(t);ch.removeEventListener('bufferedamountlow',done);if(s.wake===done)s.wake=null;resolve();};
        const t=setTimeout(done,150);
        s.wake=done;ch.addEventListener('bufferedamountlow',done,{once:true});
      });
    }
  }
  async function sendChunks(s){
    try{
      while(op===s && s.sent<s.size){
        await waitForRoom(s);if(op!==s)return;
        const max=Math.max(1024,Math.min(CHUNK,chunkSize()||CHUNK));
        const chunk=await s.file.slice(s.sent, Math.min(s.size,s.sent+max)).arrayBuffer();
        if(op!==s)return;
        ch.send(chunk);s.sent+=chunk.byteLength;
      }
      if(op===s)signal('end',{id:s.id});
    }catch(e){if(op===s)cancel(e.message);}
  }
  async function receive(data){
    if(data instanceof ArrayBuffer){
      const r=op;
      if(r?.type!=='receiving'||data.byteLength<1||data.byteLength>CHUNK||r.received+data.byteLength>r.size){
        // Ignore data already in flight after a local cancel.
        if(r?.type==='receiving')cancel('Invalid incoming file data.');
        return;
      }
      r.received+=data.byteLength;r.parts.push(data);arm();
      const pending=r.received-r.saved;
      if(pending<WRITE_BATCH&&r.received!==r.size&&performance.now()-r.lastTick<250)return;
      const bytes=r.parts.length===1?r.parts[0]:(()=>{
       const joined=new Uint8Array(pending);let at=0;
       for(const part of r.parts){joined.set(new Uint8Array(part),at);at+=part.byteLength;}
       return joined.buffer;
      })();
      r.parts=[];
      try{await r.writer.write(bytes);}catch(e){if(op===r)cancel('Cannot write file: '+e.message);return;}
      if(op!==r)return;
      r.saved+=pending;arm();
      if(r.saved-r.lastAck>=512*1024||r.saved===r.size||performance.now()-r.lastTick>=250){
        signal('ack',{id:r.id,n:r.saved});r.lastAck=r.saved;r.lastTick=performance.now();progress('Receiving',r.saved,r.size);
      }
      return;
    }
    if(typeof data!=='string'||data.length>18000)return;
    let m;try{m=JSON.parse(data);}catch{return;}
    if(!m||typeof m!=='object')return;
    if(m.t==='files'||m.t==='request'||m.t==='request-all'||m.t==='unavailable'){onControl(m);return;}
    if(!/^[-\w]{10,64}$/.test(String(m.id)))return;
    if(m.t==='offer'){
      if(op){signal('busy',{id:m.id});return;}
      if(!Number.isSafeInteger(m.size)||m.size<0||typeof m.name!=='string'||!m.name.length||m.name.length>300)return;
      const batch=Number.isInteger(m.batch)&&m.batch>=2&&m.batch<=24?m.batch:undefined;
      op={type:'offer',id:m.id,name:safeName(m.name),size:m.size,batch};arm();offer({name:op.name,size:op.size,batch});return;
    }
    const s=op;
    if(!s||m.id!==s.id)return;
    if(m.t==='cancel'||m.t==='busy'){clear(m.t==='busy'?'Other device is busy. Try again.':'Other device canceled.');return;}
    if(m.t==='accept'&&s.type==='waiting'){s.type='sending';arm();void sendChunks(s);return;}
    if(m.t==='ack'&&s.type==='sending'&&Number.isSafeInteger(m.n)&&m.n>s.acked&&m.n<=s.sent){
      s.acked=m.n;arm();s.wake?.();progress('Sending',s.acked,s.size);return;
    }
    if(m.t==='end'&&s.type==='receiving'){
      if(s.saved!==s.size){cancel('File ended early. Retry.');return;}
      try{await s.writer.close();}catch(e){if(op===s)cancel('Cannot finish file: '+e.message);return;}
      if(op!==s)return;
      signal('done',{id:s.id});clear('File received.',false);return;
    }
    if(m.t==='done'&&s.type==='sending'&&s.acked===s.size){clear('File delivered.',false);}
  }
  ch.addEventListener('message',e=>{
    chain=chain.then(()=>dead?undefined:receive(e.data)).catch(e=>cancel('Transfer failed: '+(e.message||'storage error')));
  });
  ch.addEventListener('close',()=>{dead=true;clear('Disconnected.');});
  return {
    get busy(){return !!op;},
    start(file,id){
      if(op||dead)throw Error('Finish the current transfer first.');
      if(!Number.isSafeInteger(file.size))throw Error('Invalid file size.');
      signal('offer',{id,name:safeName(file.name),size:file.size,batch:file.batch});
      op={id,type:'waiting',file,size:file.size,sent:0,acked:0};arm();state('Waiting for the receiver to accept.','waiting');
    },
    async accept(createWriter){
      const s=op;if(s?.type!=='offer')return;
      const writer=await createWriter(s);
      if(op!==s){await writer.abort();return;}
      s.writer=writer;s.type='receiving';s.saved=0;s.received=0;s.parts=[];s.lastAck=0;s.lastTick=performance.now();arm();
      state('Receiving…','receiving');
      try{signal('accept',{id:s.id});}catch(e){cancel(e.message);}
    },
    control:signal, cancel
  };
}
