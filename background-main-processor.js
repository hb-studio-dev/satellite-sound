import './vendor/satellite.min.js';
import './background-main-dsp.js?v=remap-2';
import './background-main-wasm-bytes.js?v=2';
import './background-main-wasm-fft.js?v=2';
import './sound-config.js?v=config-4';
import './background-telescope-math.js?v=3';
import './background-main-orbits.js?v=2';
import './background-pcm-stream.js?v=2';
import './background-pcm-resident.js?v=1';
const sat=globalThis.satellite;
const {FFT,BLOCK:B,AZ_STEP,R_STEPS,fftSize,remapAssignments}=globalThis.SatelliteDSP;
const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const cos=t=>(1-Math.cos(Math.PI*clamp(t)))/2;
const RAD=Math.PI/180,DEG=1/RAD;
const UPDATE=.05,SMOOTH=.035,RETIRE=.2,FADE=.025;
const random=(a,b)=>a+(b-a)*Math.random();
const wrap=a=>((a+180)%360+360)%360-180;
class Voice{
  constructor(s,kind,asset,now,n,delay=.025,storage=null){
    this.sources=[];this.history=new Float32Array(n);
    this.filter=storage?.filter||new Float32Array(n*4);this.target=storage?.target||new Float32Array(n*4);
    if(s)this.reset(s,kind,asset,now,delay);
  }
  reset(s,kind,asset,now,delay){
    this.id=s.id;this.kind=kind;this.asset=asset;this.next=now+Math.round(delay*sampleRate);
    this.sources.length=0;this.streamGain=1;this.streamLast=0;this.streamStalled=false;this.firstPending=true;this.g=0;this.w=0;this.goal=0;this.wet=0;
    this.history.fill(0);this.filter.fill(0);this.target.fill(0);
    this.filterMoving=true;this.lastAz=NaN;this.lastR=NaN;this.lastFilter=-Infinity;this.meter=0;this.tailBlocks=0;this.retired=false;this.retireAt=Infinity;
    return this;
  }
}
const oldestFilter=(a,b)=>a.lastFilter-b.lastFilter;
const sampleStorage=()=>({ms:0,x:0,y:0,z:0,e:0,n:0,u:0,alt:0});
const projectedStorage=()=>({id:null,az:0,a:0,alt:0,moving:false,orbit:null,kind:null});
class SatelliteBackgroundProcessor extends AudioWorkletProcessor{
  constructor(options){
    super();this.cfg=options.processorOptions.config;
    this.curves=globalThis.SatelliteConfig.curves(this.cfg);
    this.pose=null;this.virtualFrame=null;this.minDot=Math.cos(this.cfg.audioFov/2*RAD);
    this.minUp=Math.sin(Math.max(-90,90-this.cfg.audioFov/2-7.5)*RAD);
    this.n=fftSize(sampleRate);this.fft=new FFT(this.n);this.assets={long:[],short:[]};this.bank=null;this.records=[];this.observer=null;this.heading=0;this.headingTarget=0;this.fov=this.cfg.displayFov;this.voices=new Map();this.retiring=[];this.blocked=new Map();this.candidates=new Set();
    this.voicePool=[];this.voiceCapacity=0;this.voiceAllocations=0;this.visiblePositions=new Map();this.usedAssets=new Set();this.availableAssets=[];this.filterChanges=[];this.ecfScratch={x:0,y:0,z:0};
    // The scratch is reused sequentially for every voice. Initialize the small
    // WASM module before rendering starts; JavaScript is a functional fallback.
    this.wasm=null;
    if(options.processorOptions.dsp!=='js'){
      try{this.wasm=new globalThis.SatelliteWasmFFT(this.n,this.fft,Math.max(0,2*(options.processorOptions.assetCount||0)));}catch{}
    }
    this.scratch=this.wasm||{re:new Float32Array(this.n),im:new Float32Array(this.n),outR:new Float32Array(this.n),outI:new Float32Array(this.n)};
    this.filterAlpha=1-Math.exp(-B/(sampleRate*.12));
    this.meterAttack=Math.exp(-B/(sampleRate*.025));this.meterRelease=Math.exp(-B/(sampleRate*4));
    this.orbitBlocks=[];this.predictions=0;this.index=0;this.pass=null;this.nextPass=0;this.running=false;this.frames=0;this.positionUpdates=0;this.propagations=0;this.events=0;this.maxGap=0;this.gaps=0;this.lastWall=0;this.lastReport=0;this.lastMeter=0;this.nextControl=0;this.firstSound=null;this.visible=true;this.blockAt=0;this.dryL=new Float32Array(B);this.dryR=new Float32Array(B);this.wetL=new Float32Array(B);this.wetR=new Float32Array(B);this.gain=new Float32Array(B);this.wets=new Float32Array(B);this.alpha=1-Math.exp(-1/(sampleRate*SMOOTH));this.epoch=0;this.remap=null;
    if(this.wasm)for(const key of ['dryL','dryR','wetL','wetR','gain','wets'])this[key]=this.wasm[key];
    this.port.onmessage=({data:m})=>{try{
      if(m.type==='assets-begin'){this.assets={long:[],short:[]};this.bank=m.bank;
        if(m.residentPort)this.residentPCM=new SatelliteResidentPCM.ResidentPCM(m.residentPort,sampleRate);if(m.streamPort)this.stream=new SatellitePCMStream.PCMStream(m.streamPort,sampleRate);
      }
      else if(m.type==='asset'){if(this.stream)this.stream.add(m.asset);this.residentPCM?.add(m.asset);this.assets[m.kind].push(m.asset);}
      else if(m.type==='assets-end'){this.prepareVoicePool();this.port.postMessage({type:'ready'});}
      else if(m.type==='records-begin'){this.incoming=[];}
      else if(m.type==='records-chunk'){for(const rec of m.records)this.incoming.push({rec,prev:null,next:null,pointA:sampleStorage(),pointB:sampleStorage(),projected:projectedStorage()});}
      else if(m.type==='records-end'){this.records=this.incoming;this.incoming=null;this.orbitBlocks=[];this.candidates.clear();this.index=0;this.pass=null;this.nextPass=0;}
      else if(m.type==='orbit-data'){
        this.orbitBlocks=[...this.orbitBlocks.filter(b=>m.starts.includes(b.start)),...m.blocks];
      }
      else if(m.type==='observer'){
        this.observer=m.observer;if(!this.pass)this.nextPass=0;
        // Retain old positions until the new per-satellite predictions arrive.
      }
      else if(m.type==='control'){
        this.headingTarget=m.heading;this.pose=m.pose??null;this.fov=clamp(m.fov,.001,this.cfg.audioFov-.001);
      }
      else if(m.type==='remap'){this.beginRemap();}
      else if(m.type==='start'){this.remap=null;this.running=true;this.clearVoices();this.blocked.clear();this.firstSound=null;this.nextControl=this.frames;this.lastWall=0;this.epoch=Date.now()-this.frames/sampleRate*1000;}
      else if(m.type==='stop'){this.remap=null;this.running=false;this.clearVoices();this.blocked.clear();this.dryL.fill(0);this.dryR.fill(0);this.wetL.fill(0);this.wetR.fill(0);}
      else if(m.type==='visibility'){this.visible=m.visible;if(this.visible)this.report();}
      else if(m.type==='snapshot')this.report(m.id);
    }catch(e){this.port.postMessage({type:'error',message:String(e)});}};
  }
  prepareVoicePool(){
    // Reserve enough for the usual active/retiring overlap before playback.
    // A larger burst may grow the pool; it never limits audible voices.
    this.voiceCapacity=Math.max(this.voiceCapacity,2*(this.assets.short.length+this.assets.long.length));
    while(this.voicePool.length+this.voices.size+this.retiring.length<this.voiceCapacity)this.voicePool.push(new Voice(null,null,null,0,this.n,.025,this.wasm?.voiceStorage()));
  }
  acquireVoice(p,kind,asset,delay){
    let v=this.voicePool.pop();
    if(!v){v=new Voice(null,null,null,0,this.n,.025,this.wasm?.voiceStorage());this.voiceAllocations++;}
    v.reset(p,kind,asset,this.frames,delay);this.residentPCM?.retain(asset,v.next);return v;
  }
  releaseVoice(v){
    this.residentPCM?.release(v.asset);v.sources.length=0;v.asset=null;v.id=null;
    // Keep the normal reserve, not an unbounded high-water mark after bursts.
    if(this.voicePool.length<this.voiceCapacity)this.voicePool.push(v);
  }
  clearVoices(){
    for(const v of this.voices.values())this.releaseVoice(v);
    for(const v of this.retiring)this.releaseVoice(v);
    this.voices.clear();this.retiring.length=0;this.stream?.clear(this.frames);
  }
  beginRemap(){
    if(!this.running){this.port.postMessage({type:'remap-done'});return;}
    if(this.remap)return;
    const start=this.frames+(B-this.blockAt)%B;
    const change=start+Math.ceil(.2*sampleRate/B)*B;
    this.remap={start,change,end:change+Math.ceil(.35*sampleRate/B)*B,applied:false};
  }
  applyRemap(base){
    const voices=Array.from(this.voices.values()),assignments=remapAssignments(voices,this.assets);
    if(this.residentPCM)for(const v of voices){const asset=assignments.get(v.id);if(asset&&asset.url!==v.asset.url)this.residentPCM.retain(asset,base);}
    for(const v of voices){
      const asset=assignments.get(v.id);
      if(!asset||asset.url===v.asset.url)continue;
      this.residentPCM?.release(v.asset);v.asset=asset;v.streamGain=1;v.streamLast=0;v.streamStalled=false;v.sources.length=0;v.history.fill(0);v.tailBlocks=0;
      v.next=v.firstPending?Math.max(v.next,base):base; // Reuse the positioned voice and its HRTF, not the previous sources.
    }
    for(const v of this.retiring)this.releaseVoice(v);
    this.retiring.length=0;this.blocked.clear();
  }
  report(id){
    this.port.postMessage({type:'telemetry',id,wall:Date.now(),seconds:this.frames/sampleRate,events:this.events,positionUpdates:this.positionUpdates,propagations:this.propagations,predictions:this.predictions,dsp:this.wasm?'wasm':'js',voiceAllocations:this.voiceAllocations,voicePool:this.voicePool.length,maxGap:this.maxGap,gaps:this.gaps,voices:this.voices.size,meters:Array.from(this.voices,([id,v])=>[id,v.meter]),catalog:this.records.length,passMs:this.lastPassMs||0,pcm:this.residentPCM?.stats()??this.stream?.stats()??{mode:'memory',pcmBytes:this.assets.long.reduce((n,a)=>n+a.pcm.byteLength,0)+this.assets.short.reduce((n,a)=>n+a.pcm.byteLength,0)}});
  }
  // Predict positions in small batches, one next sample per satellite per sweep.
  advanceOrbit(now){
    if(!this.observer||!this.records.length)return;
    if(!this.pass){
      if(now<this.nextPass)return;
      const ms=now+1000, date=new Date(ms);
      this.pass={ms,date,gmst:sat.gstime(date),start:now,observer:this.observer,predicted:globalThis.SatelliteOrbits.sampler(this.orbitBlocks,ms,this.records.length)};this.index=0;
    }
    const p=this.pass,begin=Date.now();
    // At 48 kHz, ~375 quanta/s. Bound each job and split expensive SGP4 work.
    for(let i=0;i<64&&this.index<this.records.length;i++){
      const index=this.index++,s=this.records[index];
      try{
        let ecf=p.predicted?.(index,this.ecfScratch);
        if(ecf){this.predictions++;}
        else{
          const q=sat.propagate(s.rec.satrec,p.date);
          if(!q?.position||typeof q.position!=='object')throw Error('orbit');
          ecf=sat.eciToEcf(q.position,p.gmst);this.propagations++;
        }
        const look=sat.ecfToLookAngles(p.observer,ecf);
        if(!Number.isFinite(look.elevation)||!Number.isFinite(look.azimuth))throw Error('position');
        const h=Math.cos(look.elevation);
        // Alternate two reusable position objects; the first sample still
        // has prev===next, preserving the original motion classification.
        const v=s.next===s.pointA?s.pointB:s.pointA;
        v.ms=p.ms;v.x=ecf.x;v.y=ecf.y;v.z=ecf.z;v.e=h*Math.sin(look.azimuth);v.n=h*Math.cos(look.azimuth);v.u=Math.sin(look.elevation);v.alt=Math.hypot(ecf.x,ecf.y,ecf.z)-6378.137;
        s.prev=s.next||v;s.next=v;
        if(Math.max(s.prev.u,v.u)>=this.minUp)this.candidates.add(s);else this.candidates.delete(s);
      }catch{this.candidates.delete(s);s.prev=s.next=null;}
      if(i>=7&&Date.now()-begin>=1)break;
    }
    if(this.index===this.records.length){this.lastPassMs=Date.now()-p.start;this.nextPass=p.start+1000;this.pass=null;}
  }
  position(s,now){
    const a=s.prev,b=s.next;if(!a||!b)return null;
    const t=a===b?1:clamp((now-a.ms)/(b.ms-a.ms));
    const e=a.e+(b.e-a.e)*t,n=a.n+(b.n-a.n)*t,u=a.u+(b.u-a.u)*t;
    const frame=this.virtualFrame,out=s.projected||(s.projected={});
    if(frame){
      const [ox,oy,oz]=frame.origin;
      const x=a.x+(b.x-a.x)*t-ox,y=a.y+(b.y-a.y)*t-oy,z=a.z+(b.z-a.z)*t-oz;
      const math=globalThis.SatelliteTelescope;
      if(!math.inside(x,y,z,frame,this.minDot))return null;
      const projected=math.project(x,y,z,frame);
      const moving=math.movingAt(a,b,frame)||a===b&&s.rec.orbit==='leo';
      out.id=s.rec.id;out.az=projected.az;out.a=projected.a;out.alt=a.alt+(b.alt-a.alt)*t;out.moving=moving;out.orbit=s.rec.orbit;return out;
    }
    const moving=(b.e-a.e)**2+(b.n-a.n)**2+(b.u-a.u)**2>1e-8||a===b&&s.rec.orbit==='leo';
    out.id=s.rec.id;out.az=(Math.atan2(e,n)*DEG+360)%360;out.a=2*(90-Math.atan2(u,Math.hypot(e,n))*DEG);out.alt=a.alt+(b.alt-a.alt)*t;out.moving=moving;out.orbit=s.rec.orbit;return out;
  }
  setFilter(v,az,r,initial=false){
    const n=this.n,cols=360/AZ_STEP,rr=clamp(r)*R_STEPS,ri=Math.min(R_STEPS-1,Math.floor(rr)),rt=rr-ri;
    const a=(az%360+360)%360/AZ_STEP,ai=Math.floor(a),at=a-ai,aj=(ai+1)%cols,span=n*4;
    const k00=(ri*cols+ai)*span,k01=(ri*cols+aj)*span,k10=((ri+1)*cols+ai)*span,k11=((ri+1)*cols+aj)*span;
    const b=this.bank,t=v.target;
    for(let j=0;j<span;j++)t[j]=(b[k00+j]*(1-at)+b[k01+j]*at)*(1-rt)+(b[k10+j]*(1-at)+b[k11+j]*at)*rt;
    if(initial){v.filter.set(t);v.filterMoving=true;}else v.filterMoving=true;v.lastAz=az;v.lastR=r;v.lastFilter=this.frames;
  }
  retire(v){
    v.retired=true;v.goal=0;v.retireAt=this.frames+Math.round(sampleRate*RETIRE);this.retiring.push(v);
  }
  control(now){
    this.positionUpdates++;
    this.heading+=wrap(this.headingTarget-this.heading)*(1-Math.exp(-UPDATE/.10));
    const visible=this.visiblePositions;visible.clear();
    // In Telescope Mode the entire catalog can enter the viewing cone,
    // including below-horizon satellites. The dot-product test is cheap and
    // predictions remain on the existing bounded SGP4 sweep.
    this.virtualFrame=globalThis.SatelliteTelescope.virtualFrame(this.pose,this.observer);
    const heading=this.virtualFrame?0:this.heading;
    for(const s of this.virtualFrame?this.records:this.candidates){const p=this.position(s,now);if(!p||p.a>this.cfg.audioFov)continue;const kind=!p.moving||p.orbit!=='leo'?'short':'long';if(kind==='short'&&p.a>this.fov)continue;p.kind=kind;visible.set(p.id,p);}
    for(const [id,v] of this.voices)if(visible.get(id)?.kind!==v.kind){this.retire(v);this.voices.delete(id);}
    for(const [id,kind] of this.blocked)if(visible.get(id)?.kind!==kind)this.blocked.delete(id);
    const used=this.usedAssets;used.clear();for(const v of this.voices.values())used.add(v.asset.url);
    for(const [id,p] of visible){
      const kind=p.kind;
      let v=this.voices.get(id);
      if(!v&&!this.blocked.has(id)){
        const pool=this.availableAssets;pool.length=0;for(const a of this.assets[kind])if(!used.has(a.url))pool.push(a);
        if(!pool.length){this.blocked.set(id,kind);continue;}
        const asset=pool[Math.floor(Math.random()*pool.length)];v=this.acquireVoice(p,kind,asset,Math.max(.025,random(this.cfg.entryDelayMin,this.cfg.entryDelayMax)));this.voices.set(id,v);used.add(asset.url);
        this.setFilter(v,p.az-heading,p.a/this.cfg.audioFov,true);
      }
      if(v){v.goal=kind==='long'?this.curves.level(p.a,this.fov):this.curves.shortLevel(p.a,this.fov);v.wet=this.curves.wet(kind,p.a,p.alt,this.fov);v.az=p.az-heading;v.r=clamp(p.a/this.cfg.audioFov);}
    }
    // Same bounded filter update priority as the original engine.
    const changes=this.filterChanges;changes.length=0;
    for(const v of this.voices.values())if(this.frames-v.lastFilter>=sampleRate*.1&&(Math.abs(wrap(v.az-v.lastAz))>=1.5||Math.abs(v.r-v.lastR)>=.012))changes.push(v);
    changes.sort(oldestFilter);
    for(let i=0;i<Math.min(2,changes.length);i++){const v=changes[i];this.setFilter(v,v.az,v.r);}
  }
  renderVoice(v,base){
    const n=this.n,h=v.history,asset=v.asset.pcm,streamed=Boolean(this.stream),len=streamed||this.residentPCM?v.asset.length:asset.length,step=v.asset.rate/sampleRate;
    h.copyWithin(0,B);let power=0,nonzero=false;
    const waiting=this.residentPCM&&!asset;if(waiting&&!v.retired&&v.next<base+B)this.residentPCM.delayedStarts++;
    const fadeFrames=Math.min(FADE*sampleRate,len/step/4);
    for(let i=0;i<B;i++){
      const f=base+i;
      if(!v.retired&&f>=v.next&&!waiting){
        v.sources.push(f);v.firstPending=false;this.events++;
        if(this.firstSound===null||f<this.firstSound)this.firstSound=f;
        const d=len/step;v.next=f+Math.max(1,Math.round(v.kind==='long'?d*random(this.cfg.longRepeatMin,this.cfg.longRepeatMax):d+random(this.cfg.shortGapMin,this.cfg.shortGapMax)*sampleRate));
      }
      let x=0,missing=false;
      for(let j=v.sources.length-1;j>=0;j--){
        const age=f-v.sources[j],pos=age*step;if(pos>=len){
          // Preserve accumulation order, without splice's result array.
          for(let k=j+1;k<v.sources.length;k++)v.sources[k-1]=v.sources[k];
          v.sources.length--;continue;
        }
        if(age<0)continue;const k=Math.floor(pos),t=pos-k;
        const env=clamp(Math.min(age,(len-pos)/step)/Math.max(1,fadeFrames));
        if(streamed){
          const a=SatellitePCMStream.sample(v.asset,k),b=t===0?0:SatellitePCMStream.sample(v.asset,k+1);
          if(Number.isNaN(a)||Number.isNaN(b)){missing=true;continue;}
          x+=(a*(1-t)+b*t)*env;
        }else x+=(asset[k]*(1-t)+(asset[k+1]||0)*t)*env;
      }
      if(streamed){
        // A storage interruption must not generate an abrupt step. Ramp
        // the last actual sample to silence, then back in on recovery.
        if(missing){
          this.stream.missingFrames++;
          if(!v.streamStalled){v.streamStalled=true;v.streamGain=1;}
          x=v.streamLast*v.streamGain;v.streamGain=Math.max(0,v.streamGain-1/128);
        }else{
          if(v.streamStalled){v.streamStalled=false;v.streamGain=0;}
          if(v.streamGain<1){x*=v.streamGain;v.streamGain=Math.min(1,v.streamGain+1/128);}
          v.streamLast=x;
        }
      }
      h[n-B+i]=x;if(x!==0)nonzero=true;
      if(this.wasm)this.wasm.mono[i]=x;
      else{
        v.g+=(v.goal-v.g)*this.alpha;v.w+=(v.wet-v.w)*this.alpha;
        this.gain[i]=v.g;this.wets[i]=v.w;power+=x*x*v.g*v.g;
      }
    }
    if(this.wasm)power=this.wasm.envelope(v,this.alpha);
    const rms=Math.sqrt(power/B),target=rms>0?clamp((20*Math.log10(rms)+60)/60):0;
    v.meter=target+(v.meter-target)*(target>v.meter?this.meterAttack:this.meterRelease);
    // No FFT while a short sound is between events and its FIR history is silent.
    if(nonzero)v.tailBlocks=Math.ceil(n/B);
    else if(v.tailBlocks>0)v.tailBlocks--;
    else return;
    const {re,im,outR:rr,outI:ii}=this.scratch;
    if(this.wasm){this.wasm.forward(h);this.wasm.loadFilter(v.filter);}
    else{re.set(h);im.fill(0);this.fft.run(re,im);}
    // Keep the exact original f32-rounded smoothing, but stop repeating it
    // once every coefficient is unchanged by another step. A fresh target
    // re-enables smoothing, including when a short source was silent.
    if(v.filterMoving&&this.wasm)v.filterMoving=this.wasm.smooth(v.filter,v.target,this.filterAlpha);
    else if(v.filterMoving){
      const k=this.filterAlpha;let changed=false;
      for(let i=0;i<v.filter.length;i++){
        const old=v.filter[i];v.filter[i]=old+(v.target[i]-old)*k;
        if(v.filter[i]!==old||(old===0&&1/v.filter[i]!==1/old))changed=true;
      }
      v.filterMoving=changed;
    }
    for(let ch=0;ch<2;ch++){
      const off=ch*n*2,fr=v.filter;
      const dry=ch?this.dryR:this.dryL,wet=ch?this.wetR:this.wetL;
      if(this.wasm){
        this.wasm.multiply(ch);this.wasm.inverse();this.wasm.mix(dry,wet);
      }else{
        for(let i=0;i<n;i++){const r=re[i],m=im[i],a=fr[off+i],b=fr[off+n+i];rr[i]=r*a-m*b;ii[i]=m*a+r*b;}
        this.fft.run(rr,ii,true);
        for(let i=0;i<B;i++){const y=rr[n-B+i]*this.gain[i];dry[i]+=y*(1-this.wets[i]);wet[i]+=y*this.wets[i];}
      }
    }
  }
  renderBlock(base,now){
    this.dryL.fill(0);this.dryR.fill(0);this.wetL.fill(0);this.wetR.fill(0);
    if(!this.running||!this.bank)return;
    this.advanceOrbit(now);
    if(this.frames>=this.nextControl){this.control(now);this.stream?.update(this.voices.values(),this.retiring,this.frames);this.residentPCM?.update(this.frames);this.nextControl+=Math.round(sampleRate*UPDATE);}
    const remap=this.remap;
    if(remap&&base>=remap.change&&!remap.applied){this.applyRemap(base);this.stream?.refresh(this.voices.values(),this.retiring,this.frames);remap.applied=true;}
    if(remap&&base>=remap.end){this.remap=null;this.port.postMessage({type:'remap-done'});}
    for(const v of this.voices.values())this.renderVoice(v,base);
    for(let j=this.retiring.length-1;j>=0;j--){const v=this.retiring[j];if(base>=v.retireAt){this.releaseVoice(v);for(let k=j+1;k<this.retiring.length;k++)this.retiring[k-1]=this.retiring[k];this.retiring.length--;continue;}this.renderVoice(v,base);}
    for(let i=0;i<B;i++){
      let f=this.firstSound===null?0:this.cfg.masterFadeIn===0?1:clamp((base+i-this.firstSound)/(this.cfg.masterFadeIn*sampleRate));
      if(remap){
        const frame=base+i;
        f*=frame<remap.change?1-cos((frame-remap.start)/(remap.change-remap.start)):cos((frame-remap.change)/(remap.end-remap.change));
      }
      this.dryL[i]*=f;this.dryR[i]*=f;this.wetL[i]*=f;this.wetR[i]*=f;
    }
  }
  process(inputs,outputs){
    const a=outputs[0],b=outputs[1];if(!a?.[0])return true;
    const now=Date.now();if(this.running&&this.lastWall){const gap=now-this.lastWall;this.maxGap=Math.max(gap,this.maxGap);if(gap>500)this.gaps++;}this.lastWall=this.running?now:0;
    // Render in fixed 128-sample internal blocks, independent of platform quantum length.
    for(let i=0;i<a[0].length;i++){
      if(this.blockAt===0)this.renderBlock(this.frames,now);
      const k=this.blockAt;a[0][i]=this.dryL[k];if(a[1])a[1][i]=this.dryR[k];
      if(b?.[0])b[0][i]=this.wetL[k];if(b?.[1])b[1][i]=this.wetR[k];
      this.blockAt=(k+1)%B;this.frames++;
    }
    if(this.running&&this.visible&&this.frames-this.lastReport>=sampleRate){this.lastReport=this.frames;this.report();}
    if(this.running&&this.visible&&this.frames-this.lastMeter>=sampleRate*.1){this.lastMeter=this.frames;this.port.postMessage({type:'meters',meters:Array.from(this.voices,([id,v])=>[id,v.meter])});}
    return true;
  }
}
registerProcessor('satellite-main-background',SatelliteBackgroundProcessor);
