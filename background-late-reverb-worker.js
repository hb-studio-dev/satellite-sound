import './background-dsp.js?v=fast-1';
import './background-buffered-reverb.js?v=2';
let reverb,channel,chunk,generation=0,next=0,silence,output;
function wet({data:m}){
  if(m.type==='reset'){generation=m.generation;next=0;reverb.reset();return;}
  if(m.type!=='wet')return;
  const begin=performance.now(),data=new Float32Array(m.buffer);
  if(m.generation===generation&&m.index>=next){
    // A bounded pool can drop captures under load. Preserve the timeline
    // by advancing the convolution with zero input for the missing blocks.
    if(m.index-next>reverb.partitions+1){reverb.reset();next=m.index;}
    while(next<m.index){
      for(const c of output)c.fill(0);reverb.process(silence,output);next++;
    }
    for(const c of output)c.fill(0);
    reverb.process([data.subarray(0,chunk),data.subarray(chunk)],output);
    data.set(output[0],0);data.set(output[1],chunk);next=m.index+1;
  }
  channel.postMessage({type:'tail',generation:m.generation,index:m.index,buffer:m.buffer,ms:performance.now()-begin},[m.buffer]);
}
self.onmessage=({data:m})=>{
  if(m.type!=='init')return;
  try{
    ({chunk,channel}=m);
    // Tail has already received the normalization of the ORIGINAL full IR.
    reverb=new globalThis.SatelliteBufferedReverb.BufferedReverb(m.ir,m.rate,chunk,false);
    silence=[new Float32Array(chunk),new Float32Array(chunk)];
    output=[new Float32Array(chunk),new Float32Array(chunk)];
    channel.onmessage=wet;self.postMessage({type:'ready'});
  }catch(e){self.postMessage({type:'error',message:e.message});}
};
