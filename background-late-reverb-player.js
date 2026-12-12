// Captures only the wet send; direct audio and the early convolver stay native.
// Each returned block has an absolute block index relative to session start.
// Late/missing blocks are never played at the wrong time.
class SatelliteLateReverbPlayer extends AudioWorkletProcessor {
  constructor({processorOptions:{chunk,delayBlocks,capacity}}){
    super();this.chunk=chunk;this.delayBlocks=delayBlocks;this.capacity=capacity;
    this.pool=Array.from({length:capacity},()=>new Float32Array(2*chunk));
    this.ready=new Array(capacity).fill(null);this.generation=0;
    this.active=false;this.index=0;this.offset=0;this.input=null;this.output=null;
    this.misses=0;this.dropped=0;this.stale=0;this.maxWorkerMs=0;
    this.fadeFrames=Math.min(128,Math.max(1,chunk>>2));this.fadeIn=this.fadeOut=this.previousSilence=false;
    this.port.onmessage=({data:m})=>{
      if(m.type==='attach'){
        this.channel=m.channel;this.channel.onmessage=({data:packet})=>this.receive(packet);
      }else if(m.type==='engine-channel'){
        m.channel.onmessage=({data:x})=>{if(x.type==='retire-engine'&&x.token>=(this.engineToken??0)){this.active=false;this.clear();}};
      }else if(m.type==='start'){
        this.clear();this.engineToken=m.token??0;this.generation++;this.index=this.offset=0;this.misses=this.dropped=this.stale=0;
        this.maxWorkerMs=0;this.fadeIn=this.fadeOut=this.previousSilence=false;
        this.active=true;this.channel?.postMessage({type:'reset',generation:this.generation});
      }else if(m.type==='stop'){this.active=false;this.clear();}
      else if(m.type==='snapshot')this.status();
    };
  }
  recycle(data){if(data&&this.pool.length<this.capacity)this.pool.push(data);}
  clear(){
    this.recycle(this.input);this.recycle(this.output);this.input=this.output=null;
    for(let i=0;i<this.capacity;i++){this.recycle(this.ready[i]?.data);this.ready[i]=null;}
  }
  receive(m){
    if(m.type!=='tail')return;
    const data=new Float32Array(m.buffer),target=m.index+this.delayBlocks;
    if(data.length!==2*this.chunk)return;
    // Once a block has begun it is too late to replace its missing prefix.
    if(!this.active||m.generation!==this.generation||target<this.index||
       (target===this.index&&this.offset!==0)||target>=this.index+this.capacity){
      this.recycle(data);if(this.active&&m.generation===this.generation)this.stale++;return;
    }
    this.maxWorkerMs=Math.max(this.maxWorkerMs,m.ms||0);
    const slot=target%this.capacity;this.recycle(this.ready[slot]?.data);
    this.ready[slot]={target,data};
  }
  status(){this.port.postMessage({type:'late-status',delayFrames:this.chunk*this.delayBlocks,
    blocks:this.index,misses:this.misses,dropped:this.dropped,stale:this.stale,maxWorkerMs:this.maxWorkerMs,freeBuffers:this.pool.length});}
  process(inputs,outputs){
    const input=inputs[0],output=outputs[0],left=output?.[0],right=output?.[1];
    if(!left||!right)return true;
    left.fill(0);right.fill(0);
    if(!this.active||!this.channel)return true;
    const B=this.chunk;
    for(let at=0;at<left.length;){
      if(this.offset===0){
        this.fadeIn=this.previousSilence&&this.index>this.delayBlocks;this.fadeOut=false;
        this.input=this.pool.pop()||null;
        if(!this.input)this.dropped++;
        const slot=this.index%this.capacity,packet=this.ready[slot];
        if(packet?.target===this.index){this.output=packet.data;this.ready[slot]=null;}
        else{this.output=null;if(this.index>=this.delayBlocks)this.misses++;}
      }
      const count=Math.min(B-this.offset,left.length-at),off=this.offset;
      for(let i=0;i<count;i++){
        if(this.input){this.input[off+i]=input?.[0]?.[at+i]||0;this.input[B+off+i]=input?.[1]?.[at+i]||0;}
        if(this.output){
          const pos=off+i,F=this.fadeFrames;
          // If the next block is still absent close to the boundary, taper
          // this tail only. No fade is applied to on-time adjacent blocks.
          if(pos===B-F){
            const next=this.ready[(this.index+1)%this.capacity];
            this.fadeOut=next?.target!==this.index+1;
          }
          const gain=(this.fadeIn&&pos<F?pos/F:1)*(this.fadeOut&&pos>=B-F?(B-1-pos)/F:1);
          left[at+i]=this.output[pos]*gain;right[at+i]=this.output[B+pos]*gain;
        }
      }
      this.offset+=count;at+=count;
      if(this.offset===B){
        if(this.input){
          const buffer=this.input.buffer;
          this.channel.postMessage({type:'wet',generation:this.generation,index:this.index,buffer},[buffer]);
          this.input=null;
        }
        this.previousSilence=!this.output||this.fadeOut;
        this.recycle(this.output);this.output=null;this.offset=0;this.index++;
        if(this.index%16===0)this.status();
      }
    }
    return true;
  }
}
registerProcessor('satellite-late-reverb',SatelliteLateReverbPlayer);
