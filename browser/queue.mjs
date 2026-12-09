export function queue(transport,id=()=>crypto.randomUUID(),onUpdate=()=>{}) {
 let list=[],count=0,finished=0,skipped=0,failed=0,active=false,closed=false;
 const snapshot=()=>({count,finished,skipped,failed,active,remaining:list.length});
 function next(){
  if(closed)return;
  const file=list.shift();
  active=!!file;onUpdate(snapshot());
  if(file){
   try{transport.start(file,id());}
   catch{failed+=list.length+1;list=[];active=false;onUpdate(snapshot());}
  }
 }
 return {
  get busy(){return active||!!list.length;},
  start(files){if(closed||active||list.length||!files.length)return false;list=[...files];count=list.length;finished=0;skipped=0;failed=0;next();return true;},
  state(text){
   if(text==='Disconnected.'){closed=true;failed+=list.length+(active?1:0);active=false;list=[];onUpdate(snapshot());return;}
   if(!active)return;
   if(text==='File delivered.')finished++;
   else if(text==='Other device canceled.')skipped++;
   else if(!/^(Waiting|Receiving)/.test(text)){failed++; failed+=list.length;list=[];}
   else return;
   next();
  }
 };
}
