/* The real-time path has no orbit, HRTF or convolution calculation. */
class SatelliteBufferedPlayer extends AudioWorkletProcessor{
  constructor(options){
    super();
    const p=options.processorOptions;
    this.motion=Boolean(p.motion);this.chunk=p.chunk;this.capacity=p.capacity;this.prefill=p.prefill;
    this.queue=new Array(this.capacity);this.head=0;this.tail=0;this.count=0;this.queued=0;this.offset=0;
    this.active=false;this.playing=false;this.started=false;this.generation=0;
    this.underruns=0;this.underrunFrames=0;this.playedFrames=0;this.maxQueued=0;this.lowWater=Infinity;
    this.reportFrames=0;this.lastL=0;this.lastR=0;this.lastWetL=0;this.lastWetR=0;this.fade=0;this.fadeFrames=Math.max(1,Math.round(sampleRate*.01));
    this.port.onmessage=({data:m})=>{
      if(m.type==='attach'){this.channel=m.channel;this.channel.onmessage=({data:x})=>this.receive(x);}
      else if(m.type==='snapshot')this.report(m.id);
      else if(m.type==='engine-channel'){
        this.engineChannel=m.channel;this.engineChannel.onmessage=({data:x})=>{
          if(x.type==='retire-engine'&&x.token>=(this.token??0)){
            this.active=false;this.clear();this.channel.postMessage({type:'retire',generation:this.generation});
          }
        };
      }
    };
  }
  recycle(packet){this.channel.postMessage({type:'recycle',buffer:packet.data.buffer},[packet.data.buffer]);}
  clear(){
    while(this.count){const p=this.queue[this.head];this.queue[this.head]=undefined;this.head=(this.head+1)%this.capacity;this.count--;this.recycle(p);}
    this.lowFrames=0;this.lowReported=false;this.tail=this.head;this.queued=0;this.offset=0;this.playing=false;this.started=false;this.fade=0;this.lastL=0;this.lastR=0;this.lastWetL=0;this.lastWetR=0;
  }
  receive(m){
    if(m.type==='begin'){
      this.clear();this.active=true;this.generation=m.generation;this.token=m.token;this.underruns=0;this.underrunFrames=0;this.playedFrames=0;this.maxQueued=0;this.lowWater=Infinity;this.reportFrames=0;
    }else if(m.type==='stop'&&m.generation===this.generation){this.active=false;this.clear();}
    else if(m.type==='pcm'){
      const packet={data:new Float32Array(m.buffer),meters:m.meters,visual:m.visual,remapDone:m.remapDone};
      if(!this.active||m.generation!==this.generation||this.count>=this.capacity||packet.data.length!==this.chunk*(this.motion?4:2)){this.recycle(packet);return;}
      this.queue[this.tail]=packet;this.tail=(this.tail+1)%this.capacity;this.count++;this.queued+=this.chunk;this.maxQueued=Math.max(this.maxQueued,this.queued);
    }
  }
  report(id){
    this.port.postMessage({type:'buffer-status',id,wall:Date.now(),renderQuantumSize:this.quantumSize,bufferedSeconds:this.queued/sampleRate,peakBufferedSeconds:this.maxQueued/sampleRate,
      minimumBufferedSeconds:Number.isFinite(this.lowWater)?this.lowWater/sampleRate:null,playing:this.playing,started:this.started,
      underruns:this.underruns,underrunSeconds:this.underrunFrames/sampleRate,playedSeconds:this.playedFrames/sampleRate});
  }
  process(inputs,outputs){
    const out=outputs[0];if(!out?.[0])return true;
    const left=out[0],right=out[1],wet=outputs[1];this.quantumSize=left.length;
    if(this.active&&!this.playing&&this.queued>=this.prefill){this.playing=true;this.started=true;this.fade=this.fadeFrames;this.engineChannel?.postMessage({type:'buffer-ready',token:this.token});this.report();}
    for(let i=0;i<left.length;i++){
      if(this.active&&this.playing&&this.count){
        const packet=this.queue[this.head],k=this.offset;
        if(k===0){
          if(packet.meters)this.port.postMessage({type:'meters',meters:packet.meters});
          if(packet.visual)this.port.postMessage({type:'motion-state',token:this.token,contextTime:currentTime+i/sampleRate,...packet.visual});
          if(packet.remapDone)this.port.postMessage({type:'remap-done'});
        }
        let gain=1;if(this.fade>0){gain=1-this.fade/this.fadeFrames;this.fade--;}
        this.lastL=left[i]=packet.data[k]*gain;if(right)this.lastR=right[i]=packet.data[this.chunk+k]*gain;
        if(wet?.[0])this.lastWetL=wet[0][i]=packet.data[2*this.chunk+k]*gain;
        if(wet?.[1])this.lastWetR=wet[1][i]=packet.data[3*this.chunk+k]*gain;
        this.offset++;this.queued--;this.playedFrames++;
        if(this.offset===this.chunk){this.queue[this.head]=undefined;this.head=(this.head+1)%this.capacity;this.count--;this.offset=0;this.recycle(packet);}
      }else{
        if(this.active&&this.playing){this.playing=false;this.underruns++;this.fade=this.fadeFrames;this.report();}
        if(this.active&&this.started)this.underrunFrames++;
        if(this.fade>0){
          const gain=(this.fade-1)/this.fade;this.lastL*=gain;this.lastR*=gain;this.fade--;
          left[i]=this.lastL;if(right)right[i]=this.lastR;
          if(wet?.[0]){this.lastWetL*=gain;wet[0][i]=this.lastWetL;}if(wet?.[1]){this.lastWetR*=gain;wet[1][i]=this.lastWetR;}
        }else{left[i]=0;if(right)right[i]=0;if(wet?.[0])wet[0][i]=0;if(wet?.[1])wet[1][i]=0;}
      }
    }
    if(this.started){
      this.lowWater=Math.min(this.lowWater,this.queued);
      // Signal the mixer directly; the page and PCM producer may be suspended.
      if(this.queued<=Math.min(this.prefill*.65,sampleRate*2.5)){
        this.lowFrames+=left.length;
        if(this.lowFrames>=sampleRate*(this.motion ? .032 : (this.lowReported ? .5 : .25))){
          this.lowFrames=0;this.lowReported=true;this.engineChannel?.postMessage({type:'buffer-low',token:this.token,queuedFrames:this.queued});
        }
      }else{this.lowFrames=0;this.lowReported=false;}
    }
    this.reportFrames+=left.length;if(this.active&&this.reportFrames>=sampleRate){this.reportFrames%=sampleRate;this.report();}
    return true;
  }
}
registerProcessor('satellite-buffered-player',SatelliteBufferedPlayer);
