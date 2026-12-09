import {safeName} from './transfer.mjs';
const U32=0xffffffff, enc=new TextEncoder(), table=new Uint32Array(256);
for(let i=0;i<256;i++){let x=i;for(let j=0;j<8;j++)x=(x>>>1)^((x&1)?0xedb88320:0);table[i]=x;}
function record(size,fields,tail){
 const b=new Uint8Array(size+(tail?.length||0)), v=new DataView(b.buffer);
 for(const [pos,width,val] of fields){
  if(width===2)v.setUint16(pos,val,true);
  else if(width===4)v.setUint32(pos,val,true);
  else v.setBigUint64(pos,BigInt(val),true);
 }
 if(tail)b.set(tail,size);
 return b;
}
const zipName='NearSend files.zip';
export function archive(files){
 let offset=0,centralSize=0;
 const seen=new Set(),pieces=[],entries=[];
 for(const f of files){
  const original=safeName(f.name), dot=original.lastIndexOf('.');
  const ext=dot>0?original.slice(dot):'', base=dot>0?original.slice(0,dot):original;
  let name=original;
  for(let i=2;seen.has(name.toLowerCase());i++)name=base+' ('+i+')'+ext;
  seen.add(name.toLowerCase());
  const n=enc.encode(name), large=f.size>=U32, off64=offset>=U32, ver=large||off64?45:20;
  const localExtra=large?20:0, cExtra=large||off64?4+(large?16:0)+(off64?8:0):0;
  const localOffset=offset;
  const header=record(30,[[0,4,0x04034b50],[4,2,ver],[6,2,0x808],[12,2,33],[18,4,large?U32:0],[22,4,large?U32:0],[26,2,n.length],[28,2,localExtra]],n);
  pieces.push(header);offset+=header.length;
  if(large){pieces.push(record(20,[[0,2,1],[2,2,16],[4,8,f.size],[12,8,f.size]]));offset+=20;}
  let crc=U32;
  pieces.push({size:f.size,async read(start,end){const b=new Uint8Array(await f.slice(start,end).arrayBuffer());for(const x of b)crc=table[(crc^x)&255]^(crc>>>8);return b;}});
  const descriptorSize=large?24:16;
  pieces.push({size:descriptorSize,read(start,end){
   return record(descriptorSize,[[0,4,0x08074b50],[4,4,crc^U32],[8,large?8:4,f.size],[large?16:12,large?8:4,f.size]]).subarray(start,end);
  }});
  offset+=f.size+descriptorSize;
  const centralLength=46+n.length+cExtra;
  centralSize+=centralLength;
  entries.push({size:centralLength,read(start,end){
   const c=record(centralLength,[[0,4,0x02014b50],[4,2,ver],[6,2,ver],[8,2,0x808],[14,2,33],[16,4,crc^U32],[20,4,large?U32:f.size],[24,4,large?U32:f.size],[28,2,n.length],[30,2,cExtra],[42,4,off64?U32:localOffset]]);
   c.set(n,46);
   if(cExtra){
    const fields=[[0,2,1],[2,2,cExtra-4]];
    if(large)fields.push([4,8,f.size],[12,8,f.size]);
    if(off64)fields.push([large?20:4,8,localOffset]);
    c.set(record(cExtra,fields),46+n.length);
   }
   return c.subarray(start,end);
  }});
 }
 pieces.push(...entries);
 const count=entries.length, wide=offset>=U32||centralSize>=U32||count>=65535;
 if(wide){
  pieces.push(record(56,[[0,4,0x06064b50],[4,8,44],[12,2,45],[14,2,45],[24,8,count],[32,8,count],[40,8,centralSize],[48,8,offset]]));
  pieces.push(record(20,[[0,4,0x07064b50],[8,8,offset+centralSize],[16,4,1]]));
 }
 pieces.push(record(22,[[0,4,0x06054b50],[8,2,wide?65535:count],[10,2,wide?65535:count],[12,4,wide?U32:centralSize],[16,4,wide?U32:offset]]));
 const size=offset+centralSize+(wide?98:22);
 let index=0,rel=0,position=0;
 return {name:zipName,size,batch:count,slice(start,end){return {async arrayBuffer(){
  if(start!==position||end<start||end>size)throw Error('Batch must be sent in order.');
  const out=new Uint8Array(end-start);let written=0;
  while(written<out.length){
   const part=pieces[index], length=part.size??part.length;
   if(rel===length){index++;rel=0;continue;}
   const take=Math.min(length-rel,out.length-written);
   const b=part.read?await part.read(rel,rel+take):part.subarray(rel,rel+take);
   out.set(b,written);written+=take;rel+=take;
  }
  position=end;return out.buffer;
 }};}};
}
