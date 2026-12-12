/* Three prepared stereo pipelines. The audio thread, not a hidden-page timer,
   owns the buffered-readiness gate and finishes the handoff. */
class SatelliteEngineMixer extends AudioWorkletProcessor{
  constructor(){
    super();this.ports=[[],[],[]];this.readyTokens=[null,null,null];this.target=null;this.request=null;this.hidden=false;this.fallback=null;this.waitFrames=0;
    this.gains=[0,0,0];this.from=[0,0,0];this.remaining=0;this.duration=Math.max(1,Math.round(sampleRate*.35));
    this.port.onmessage=({data:m})=>{
      if(m.type==='attach'){
        this.ports[m.index].push(m.channel);
        if(m.index!==0)m.channel.onmessage=({data:x})=>{
          if(x.type==='buffer-ready'){this.readyTokens[m.index]=x.token;this.maybeSwitch();}
          else if(x.type==='buffer-low'&&x.token===this.token&&m.index===this.target)this.startFallback('buffer-low');
        };
        else if(m.role!=='late'){
          this.realRenderer=m.channel;
          m.channel.onmessage=({data:x})=>{if(x.type==='fallback-ready'&&x.token===this.fallback?.token)this.finishFallback();};
        }
      }else if(m.type==='visibility'){this.hidden=m.hidden;this.waitFrames=0;}
      else if(m.type==='select'){
        if(this.fallback&&m.index!==0)this.realRenderer.postMessage({type:'retire-engine',token:this.fallback.token});
        this.fallback=null;this.waitFrames=0;
        this.request={index:m.index,token:m.token};
        if(this.hidden&&this.target===2&&m.index===1)this.startFallback('motion-hidden-handoff');
        if(m.initial){this.token=m.token;this.target=m.index;this.gains=[0,1,2].map(i=>m.index===i?1:0);this.remaining=0;this.request=null;}
        else this.maybeSwitch();
      }else if(m.type==='cancel'){
        if(this.fallback&&m.index!==0)this.realRenderer.postMessage({type:'retire-engine',token:this.fallback.token});
        this.fallback=null;this.request=null;this.remaining=0;this.target=m.index;
        this.gains=[0,1,2].map(i=>m.index===i?1:0);
      }
    };
  }
  startFallback(reason){
    if(!this.hidden||this.target===0||this.target===null||this.fallback||!this.realRenderer)return;
    if(this.request&&!(this.target===2&&this.request.index===1))return;
    this.fallback={token:this.token,frames:0,reason};
    this.realRenderer.postMessage({type:'fallback-start',token:this.token});
  }
  finishFallback(){
    const f=this.fallback;if(!f)return;
    this.fallback=null;this.target=0;this.from=this.gains.slice();this.remaining=this.duration;
    this.port.postMessage({type:'fallback',index:0,token:f.token,reason:f.reason,wall:Date.now(),contextTime:typeof currentTime==='number'?currentTime:0});
  }
  maybeSwitch(){
    const r=this.request;if(!r)return;
    if(r.index!==0&&this.readyTokens[r.index]!==r.token)return;
    if(this.fallback){this.realRenderer.postMessage({type:'retire-engine',token:this.fallback.token});this.fallback=null;}
    this.request=null;this.target=r.index;this.from=this.gains.slice();this.remaining=this.duration;this.token=r.token;
    this.port.postMessage({type:'switched',index:r.index,token:r.token,wall:Date.now(),contextTime:typeof currentTime==='number'?currentTime:0});
  }
  process(inputs,outputs){
    const out=outputs[0];if(!out?.[0])return true;
    if(this.hidden&&this.target!==null&&this.target!==0&&this.readyTokens[this.target]!==this.token){
      this.waitFrames+=out[0].length;
      if(this.waitFrames>=sampleRate*5)this.startFallback('buffer-start-timeout');
    }
    if(this.fallback){this.fallback.frames+=out[0].length;if(this.fallback.frames>=sampleRate*1.25)this.finishFallback();}

    for(let i=0;i<out[0].length;i++){
      if(this.remaining){
        const x=1-this.remaining/this.duration;
        for(let k=0;k<3;k++)this.gains[k]=this.from[k]*(1-x)+(this.target===k?x:0);
        if(--this.remaining===0){
          for(let k=0;k<3;k++)this.gains[k]=this.target===k?1:0;
          for(let old=0;old<3;old++)if(old!==this.target&&this.from[old]>0){
            for(const port of this.ports[old])port.postMessage({type:'retire-engine',token:this.token});
            this.port.postMessage({type:'retired',index:old,token:this.token});
          }
        }
      }
      for(let ch=0;ch<out.length;ch++)out[ch][i]=(inputs[0]?.[ch]?.[i]||0)*this.gains[0]+(inputs[1]?.[ch]?.[i]||0)*this.gains[1]+(inputs[2]?.[ch]?.[i]||0)*this.gains[2];
    }
    return true;
  }
}
registerProcessor('satellite-engine-mixer',SatelliteEngineMixer);
