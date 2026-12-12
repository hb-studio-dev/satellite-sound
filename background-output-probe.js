/* Debug-only pass-through at the actual audio output of the graph.
   Audio-clock continuity is not a measurement of device/OS underruns. */
class SatelliteOutputProbe extends AudioWorkletProcessor {
  constructor(){
    super();this.reset();
    this.port.onmessage=({data:m})=>{if(m.type==='reset')this.reset();else if(m.type==='snapshot')this.report();};
  }
  reset(){
    this.frames=0;this.callbacks=0;this.lastWall=null;this.lastEnd=null;
    this.firstWall=null;this.firstFrame=null;this.maxWallGapMs=0;this.gapsOver50Ms=0;this.gapsOver100Ms=0;
    this.frameDiscontinuities=0;this.peakStep=0;this.largeSteps=0;this.lastL=0;this.lastR=0;
    this.nonFinite=0;this.lastReport=0;
  }
  report(){
    this.port.postMessage({type:'output-probe',audioSeconds:this.frames/sampleRate,wallSeconds:this.firstWall===null?0:(Date.now()-this.firstWall)/1000,
      callbacks:this.callbacks,quantum:this.quantum,maxWallGapMs:this.maxWallGapMs,gapsOver50Ms:this.gapsOver50Ms,gapsOver100Ms:this.gapsOver100Ms,
      frameDiscontinuities:this.frameDiscontinuities,peakSampleStep:this.peakStep,largeSampleSteps:this.largeSteps,nonFiniteSamples:this.nonFinite});
  }
  process(inputs,outputs){
    const output=outputs[0],input=inputs[0],left=output?.[0],right=output?.[1];
    if(!left)return true;
    const now=Date.now();this.quantum=left.length;
    if(this.firstWall===null){this.firstWall=now;this.firstFrame=currentFrame;}
    if(this.lastWall!==null){const gap=now-this.lastWall;this.maxWallGapMs=Math.max(this.maxWallGapMs,gap);if(gap>50)this.gapsOver50Ms++;if(gap>100)this.gapsOver100Ms++;}
    if(this.lastEnd!==null&&currentFrame!==this.lastEnd)this.frameDiscontinuities++;
    this.lastWall=now;this.lastEnd=currentFrame+left.length;this.callbacks++;this.frames+=left.length;
    for(let i=0;i<left.length;i++){
      const l=input?.[0]?.[i]??0,r=input?.[1]?.[i]??l;
      if(!Number.isFinite(l)||!Number.isFinite(r))this.nonFinite++;
      const dl=Math.abs(l-this.lastL),dr=Math.abs(r-this.lastR);
      const step=Math.max(dl,dr);
      if(Number.isFinite(step)){this.peakStep=Math.max(this.peakStep,step);if(step>.25)this.largeSteps++;}
      this.lastL=l;this.lastR=r;left[i]=l;if(right)right[i]=r;
    }
    if(this.frames-this.lastReport>=sampleRate){this.lastReport=this.frames;this.report();}
    return true;
  }
}
registerProcessor('satellite-output-probe',SatelliteOutputProbe);

// Constant, low-level sine with no assets, orbit, HRTF or reverb.
class SatelliteDiagnosticTone extends AudioWorkletProcessor {
  constructor(){super();this.phase=0;}
  process(_inputs,outputs){
    const out=outputs[0];if(!out?.[0])return true;
    const step=2*Math.PI*220/sampleRate;
    for(let i=0;i<out[0].length;i++){
      const x=.08*Math.sin(this.phase);this.phase+=step;if(this.phase>=2*Math.PI)this.phase-=2*Math.PI;
      for(const ch of out)ch[i]=x;
    }
    return true;
  }
}
registerProcessor('satellite-diagnostic-tone',SatelliteDiagnosticTone);
