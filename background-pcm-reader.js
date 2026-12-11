/* Direct MessagePort from the worklet; no page timers or UI thread on the
   read path. Keep at most four reads in flight and discard superseded plans. */
import './background-pcm-store.js?v=1';
let db=null,port=null,plan=new Map(),inFlight=new Set(),delivered=new Set();
const key=(id,index)=>id+'\n'+index;
function pump(){
  if(!db||!port)return;
  for(const [k,job] of plan){
    if(inFlight.size>=4)break;
    if(inFlight.has(k)||delivered.has(k))continue;
    inFlight.add(k);
    SatellitePCMStore.read(db,job.id,job.index).then(pcm=>{
      if(!plan.has(k))return;
      if(!(pcm instanceof Float32Array)||!pcm.length)throw Error('Missing PCM chunk');
      delivered.add(k);port.postMessage({type:'chunk',id:job.id,index:job.index,pcm},[pcm.buffer]);
    }).catch(e=>{
      // Do not spin on a missing or evicted cache entry. Worklet reports it;
      // a later plan can explicitly retry after a cooldown.
      if(plan.has(k)){delivered.add(k);port.postMessage({type:'read-error',id:job.id,index:job.index,message:String(e)});}
    }).finally(()=>{inFlight.delete(k);pump();});
  }
}
onmessage=async({data:m})=>{
  if(m.type!=='init')return;
  try{
    db=await SatellitePCMStore.open();port=m.port;
    port.onmessage=({data:x})=>{
      if(x.type!=='plan')return;
      const next=new Map(x.jobs.map(j=>[key(j.id,j.index),j]));
      // Worklet requests only missing chunks. A retry contains an explicit
      // flag so normal refreshes cannot trigger duplicate disk reads.
      for(const k of delivered)if(!next.has(k)||next.get(k).retry)delivered.delete(k);
      plan=next;port.postMessage({type:'plan-ack'});pump();
    };
    postMessage({type:'ready'});
  }catch(e){postMessage({type:'error',message:String(e)});}
};
