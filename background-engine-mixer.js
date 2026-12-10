/* Two prepared stereo pipelines. The audio thread, not a hidden-page timer,
   owns the buffered-readiness gate and finishes the handoff. */
class SatelliteEngineMixer extends AudioWorkletProcessor{
  constructor(){
    super();this.ports=[[],[]];this.readyToken=null;this.target=null;this.request=null;
    this.gains=[0,0];this.from=[0,0];this.remaining=0;this.duration=Math.max(1,Math.round(sampleRate*.35));
    this.port.onmessage=({data:m})=>{
      if(m.type==='attach'){
        this.ports[m.index].push(m.channel);
        if(m.index===1)m.channel.onmessage=({data:x})=>{
          if(x.type==='buffer-ready'){this.readyToken=x.token;this.maybeSwitch();}
        };
      }else if(m.type==='select'){
        this.request={index:m.index,token:m.token};
        if(m.initial){this.target=m.index;this.gains=[m.index===0?1:0,m.index===1?1:0];this.remaining=0;this.request=null;}
        else this.maybeSwitch();
      }else if(m.type==='cancel'){
        this.request=null;this.remaining=0;this.target=m.index;
        this.gains=[m.index===0?1:0,m.index===1?1:0];
      }
    };
  }
  maybeSwitch(){
    const r=this.request;if(!r)return;
    if(r.index===1&&this.readyToken!==r.token)return;
    this.request=null;this.target=r.index;this.from=this.gains.slice();this.remaining=this.duration;this.token=r.token;
    this.port.postMessage({type:'switched',index:r.index,token:r.token,wall:Date.now()});
  }
  process(inputs,outputs){
    const out=outputs[0];if(!out?.[0])return true;
    for(let i=0;i<out[0].length;i++){
      if(this.remaining){
        const x=1-this.remaining/this.duration;
        for(let k=0;k<2;k++)this.gains[k]=this.from[k]*(1-x)+(this.target===k?x:0);
        if(--this.remaining===0){
          for(let k=0;k<2;k++)this.gains[k]=this.target===k?1:0;
          const old=1-this.target;
          for(const port of this.ports[old])port.postMessage({type:'retire-engine',token:this.token});
          this.port.postMessage({type:'retired',index:old,token:this.token});
        }
      }
      for(let ch=0;ch<out.length;ch++)out[ch][i]=(inputs[0]?.[ch]?.[i]||0)*this.gains[0]+(inputs[1]?.[ch]?.[i]||0)*this.gains[1];
    }
    return true;
  }
}
registerProcessor('satellite-engine-mixer',SatelliteEngineMixer);
