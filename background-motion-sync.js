/* Match the visual state to PCM at the output clock, not the producer clock.
   A bounded queue holds only states actually consumed by the playback node. */
(function(g){
  'use strict';
  class MotionTimeline{
    constructor(){this.states=[];this.last=null;this.token=null;this.shown=0;this.maxLateMs=0;}
    reset(token){this.states.length=0;this.last=null;this.token=token;this.shown=0;this.maxLateMs=0;}
    push(state){
      if(this.token!==null&&state.token!==this.token)return;
      if(!Number.isFinite(state.contextTime)||!Number.isFinite(state.orbitTime))return;
      if(this.states.length&&state.contextTime<this.states.at(-1).contextTime)return;
      this.states.push(state);if(this.states.length>256)this.states.shift();
    }
    diagnostics(){return {shown:this.shown,queued:this.states.length,maxStateStalenessMs:this.maxLateMs,contextTime:this.last?.contextTime};}
    at(time){
      if(!Number.isFinite(time))return null;
      while(this.states.length&&this.states[0].contextTime<=time){this.last=this.states.shift();this.shown++;}
      if(this.last)this.maxLateMs=Math.max(this.maxLateMs,Math.max(0,(time-this.last.contextTime-(this.last.duration||.032))*1000));
      if(!this.last)return null;
      // Advance the orbit clock within this chunk only. During underruns
      // freeze rather than display a future orientation that has not played.
      const s=this.last,dt=Math.max(0,Math.min(s.duration||.032,time-s.contextTime));
      const next=this.states[0],span=next?next.contextTime-s.contextTime:0;
      if(span>0&&span<=2.2*(s.duration||.032)){
        const t=Math.min(1,dt/span),heading=s.heading+(((next.heading-s.heading+540)%360)-180)*t;
        // Interpolate only already queued presentation states. Meter values
        // remain from the PCM packet currently heard, never the future one.
        return {...s,heading,pose:blendPose(s.pose,next.pose,t),orbitTime:s.orbitTime+dt*1000};
      }
      return {...s,orbitTime:s.orbitTime+dt*1000};
    }
  }
  function blendPose(a,b,t){
    if(!a||!b)return a;
    const norm=v=>{const len=Math.hypot(...v);return len>1e-6?v.map(x=>x/len):null;};
    const mix=(u,v)=>u.map((x,i)=>x+(v[i]-x)*t);
    const forward=norm(mix(a.forward,b.forward)),right0=norm(mix(a.right,b.right));
    if(!forward||!right0)return a;
    const dot=forward.reduce((sum,x,i)=>sum+x*right0[i],0);
    const right=norm(right0.map((x,i)=>x-dot*forward[i]));if(!right)return a;
    // Match the handedness of the device basis (right x forward = up).
    const up=[right[1]*forward[2]-right[2]*forward[1],right[2]*forward[0]-right[0]*forward[2],right[0]*forward[1]-right[1]*forward[0]];
    return {forward,right,up};
  }
  function outputTime(ctx){
    try{
      const stamp=ctx.getOutputTimestamp?.();
      if(Number.isFinite(stamp?.contextTime)&&stamp.contextTime>0)return stamp.contextTime;
    }catch{}
    return Math.max(0,ctx.currentTime-(ctx.baseLatency||0)-(ctx.outputLatency||0));
  }
  g.SatelliteMotionSync={MotionTimeline,outputTime};
})(globalThis);
