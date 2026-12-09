let root,handle,filename;
self.onmessage=async ({data:m})=>{
 try {
  if(m.t==='open'){
   root=await navigator.storage.getDirectory();filename=m.name;
   const dirHandle=await root.getFileHandle(filename,{create:true});
   handle=await dirHandle.createSyncAccessHandle();
  }else if(m.t==='write'){
   const n=handle.write(new Uint8Array(m.bytes),{at:m.at});if(n!==m.bytes.byteLength)throw Error('Disk could not write the full chunk.');
  }else if(m.t==='close'){
   handle.flush();handle.close();handle=null;
  }else if(m.t==='abort'){
   if(handle){handle.close();handle=null;}
   if(root&&filename)await root.removeEntry(filename).catch(()=>{});
  }
  self.postMessage({ok:true});
 }catch(e){self.postMessage({error:e.message||'Device storage unavailable.'});}
};
