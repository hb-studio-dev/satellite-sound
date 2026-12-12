/* The only local catalog propagator. No SGP4 runs on the render or audio
   threads. Server and locally generated blocks have identical sampling and
   interpolation, and are shared with both consumers. */
importScripts('./vendor/satellite.min.js','./background-orbits.js?v=worker-2');
const {STEP,CHUNK,span,key,coverageEnd,Cache}=SatelliteOrbits;
const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0));
const LOCAL_HORIZON=60*60*1000,LOCAL_SPAN=5*STEP;
let generation=0,workerState=null;
function publish(s){
  if(workerState!==s)return;
  const now=Date.now(),remote=s.cache.blocks;
  // Drop local chunks wholly superseded by server coverage; retain the last
  // block for interpolation at boundaries. Keep a bounded rolling horizon.
  s.local=s.local.filter(b=>b.start+span(b)>=now-STEP&&
    (coverageEnd(remote,b.start,s.records.length)??-Infinity)<b.start+span(b));
  const blocks=[...remote,...s.local].sort((a,b)=>
    Number(Boolean(a.key))-Number(Boolean(b.key))||a.start-b.start);
  const keys=blocks.map(key),fresh=blocks.filter(b=>!s.sent.has(key(b))).map(b=>({...b,key:key(b),data:b.data.slice()}));
  s.sent=new Set(keys);
  postMessage({type:'orbit-blocks',generation:s.generation,keys,blocks:fresh,
    stats:{workerPropagations:s.propagations,coverageEnd:coverageEnd(blocks,now,s.records.length),
      serverBlocks:remote.length,localBlocks:s.local.length}},fresh.map(b=>b.data.buffer));
}
async function makeBlock(s,start,length,urgent){
  const count=s.records.length,stride=count*3,frames=length/STEP+3,data=new Float32Array(frames*stride);
  for(let j=0;j<frames;j++){
    const ms=start+(j-1)*STEP;
    let frame=s.frames.get(ms);
    if(!frame){
      frame=new Float32Array(stride);frame.fill(NaN);
      const date=new Date(ms),gmst=satellite.gstime(date);
      // Yield periodically so a catalog replacement or arriving server
      // prediction can cancel obsolete work, never blocking the UI.
      for(let i=0;i<count;i++){
        if(workerState!==s)return null;
        if(i&&i%(urgent?2048:512)===0){
          if(urgent)await yieldTask();else await new Promise(resolve=>setTimeout(resolve,16));
          if(workerState!==s)return null;
        }
        try{
          const q=satellite.propagate(s.records[i].satrec,date);s.propagations++;
          if(!q?.position||typeof q.position!=='object')continue;
          const {x,y,z}=satellite.eciToEcf(q.position,gmst);
          if(Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(z)){frame[i*3]=x;frame[i*3+1]=y;frame[i*3+2]=z;}
        }catch{}
      }
      s.frames.set(ms,frame);
    }
    data.set(frame,j*stride);
    await yieldTask();if(workerState!==s)return null;
  }
  // At most the overlapping edge samples are reused by the next chunk.
  for(const ms of s.frames.keys())if(ms<start+length-STEP)s.frames.delete(ms);
  return {start,span:length,key:'local:'+start+':'+length,data};
}
async function fillLocal(s){
  if(s.filling)return;
  s.filling=true;
  try{
    while(workerState===s){
      const now=Date.now(),blocks=[...s.cache.blocks,...s.local],end=coverageEnd(blocks,now,s.records.length);
      if(end!==null&&end>=now+LOCAL_HORIZON)break;
      // Do not burn CPU precomputing a long horizon while the server fetch
      // is still in flight. A current chunk is enough to bridge that wait.
      if(end!==null&&end>=now+STEP&&s.cache.pending)break;
      // First publish a single-minute block quickly, then build rolling
      // five-minute blocks. If only future server data exists, bridge the gap.
      const start=end??Math.floor(now/STEP)*STEP;
      const length=end===null?STEP:LOCAL_SPAN;
      const b=await makeBlock(s,start,length,end===null||end-now<2*STEP);
      if(!b||workerState!==s)break;
      if((coverageEnd(s.cache.blocks,start,s.records.length)??-Infinity)<start+length)s.local.push(b);
      publish(s);
      // Give the renderer and audio scheduler air between fallback chunks.
      await new Promise(resolve=>setTimeout(resolve,25));
    }
  }finally{s.filling=false;}
}
function refresh(s){
  if(workerState!==s)return;
  s.cache.refresh().then(()=>{publish(s);fillLocal(s).catch(()=>{});});
  // Give shared data a brief head start, but never wait for a failed network
  // request before producing the first local block.
  clearTimeout(s.localTimer);s.localTimer=setTimeout(()=>fillLocal(s).catch(()=>{}),300);
}
onmessage=({data:m})=>{
  if(m.type==='catalog'){
    if(workerState){clearInterval(workerState.timer);clearTimeout(workerState.localTimer);}
    generation=m.generation;
    const s={generation,records:m.records,local:[],frames:new Map(),sent:new Set(),propagations:0,filling:false};
    workerState=s;
    s.cache=new Cache({base:m.base,prefetch:4,onUpdate:()=>publish(s)});
    s.cache.setCatalog(m.csv,m.records).then(()=>publish(s));
    s.timer=setInterval(()=>refresh(s),30000);
    refresh(s);
  }else if(m.type==='refresh'&&m.generation===generation&&workerState)refresh(workerState);
};
