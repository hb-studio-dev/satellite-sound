/* Dedicated producer. Transfer a fixed pool directly to the playback
   worklet; the main thread is never in the PCM delivery path. */
let renderer=null,reverb=null,channel=null,chunk=8192,capacity=0,rate=48000;
let free=[],pending=[],scheduled=false,generation=0,running=false,ready=false;
let wet=null,latestMeters=null,remapDone=false,producedFrames=0,processingMs=0,maxChunkMs=0;
const send=(m)=>postMessage(m);
// Message tasks, rather than periodic timers, avoid background timer clamping.
// A fully suspended worker still cannot replenish the queue.
const wake=new MessageChannel();
wake.port1.onmessage=()=>{try{pump();}catch(e){running=false;send({type:'error',message:String(e)});}};
function onRenderMessage(m){
  if(m.type==='meters')latestMeters=m.meters;
  else if(m.type==='remap-done')remapDone=true;
  else send(m);
}
function schedule(){
  if(scheduled||!running||!free.length||!renderer?.bank||!renderer.observer||!renderer.records.length||!renderer.orbitBlocks.length)return;
  scheduled=true;wake.port2.postMessage(0);
}
function pump(){
  scheduled=false;
  if(!running||!free.length)return;
  const begin=performance.now(),buffer=free.pop(),data=new Float32Array(buffer);
  const dry=[data.subarray(0,chunk),data.subarray(chunk)];
  renderer.process([], [dry,wet]);
  if(reverb)reverb.process(wet,dry);
  else for(let ch=0;ch<2;ch++)for(let i=0;i<chunk;i++)dry[ch][i]+=wet[ch][i];
  const elapsed=performance.now()-begin;processingMs+=elapsed;maxChunkMs=Math.max(maxChunkMs,elapsed);producedFrames+=chunk;
  channel.postMessage({type:'pcm',generation,buffer,meters:latestMeters,remapDone},[buffer]);
  remapDone=false;
  if(producedFrames%(chunk*6)===0)send({type:'producer-status',producedSeconds:producedFrames/rate,processingMs,maxChunkMs});
  schedule();
}
function control(m){
  if(m.type==='start'){
    generation++;running=true;producedFrames=0;processingMs=0;maxChunkMs=0;latestMeters=null;remapDone=false;
    renderer.frames=0;renderer.blockAt=0;renderer.lastReport=0;renderer.lastMeter=0;renderer.pass=null;renderer.nextPass=0;renderer.candidates.clear();
    if(reverb)reverb.reset();
    renderer.port.onmessage({data:m});channel.postMessage({type:'begin',generation,token:m.token});schedule();return;
  }
  if(m.type==='stop'){
    running=false;renderer.port.onmessage({data:m});channel.postMessage({type:'stop',generation});return;
  }
  renderer.port.onmessage({data:m});schedule();
}
onmessage=async({data:m})=>{
  try{
    if(m.type==='init'){
      rate=m.rate;globalThis.sampleRate=rate;chunk=m.chunk;capacity=m.capacity;channel=m.channel;
      await import('./background-processor.js?v=stability-1');
      await import('./background-buffered-reverb.js?v=2');
      renderer=new globalThis.SatelliteBackgroundRenderer({port:{postMessage:onRenderMessage},processorOptions:{...m.processorOptions,buffered:true}});
      wet=[new Float32Array(chunk),new Float32Array(chunk)];
      if(m.ir?.length)reverb=new SatelliteBufferedReverb.BufferedReverb(m.ir,rate,chunk);
      for(let i=0;i<capacity;i++)free.push(new ArrayBuffer(chunk*2*4));
      channel.onmessage=({data:x})=>{
        if(x.type==='retire'&&x.generation===generation)control({type:'stop'});
        if(x.type==='recycle'&&x.buffer?.byteLength===chunk*2*4&&free.length<capacity){free.push(x.buffer);schedule();}
      };
      ready=true;for(const message of pending)control(message);pending=[];return;
    }
    if(!ready){pending.push(m);return;}control(m);
  }catch(e){running=false;send({type:'error',message:String(e)});}
};
