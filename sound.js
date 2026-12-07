/* Satellite audio engine. All scheduling uses AudioContext time, independent of drawing. */
(() => {
  'use strict';
  const CFG = Object.freeze({
    audioFov: 65, levelAtDisplayEdge: .25,
    updateMs: 50, lookahead: .25, smoothing: .035,
    filterInterval: .10, filterWarmup: .035, filterFade: .12, filterUpdatesPerTick: 2,
    sourceFade: .025, retireFade: .20, masterGain: .10, masterFadeIn: 3,
    meterAttack: .025, meterRelease: 4.0, meterWindow: 2048,
    meterDbMin: -60, meterDbMax: 0, markerExpansion: 13,
    bloomBase: 8, bloomExpansion: 24,
    shortLevelCenter: 1.0, shortLevelAtDisplayEdge: .70,
    longRepeatMin: .85, longRepeatMax: .95,
    shortGapMin: 5, shortGapMax: 10,
    shortWetMin: .30, shortWetMax: .50, shortDistanceMin: 2000, shortDistanceMax: 30000,
    longWetDeadZone: .10, longWetAtDisplayEdge: .50
  });
  const clamp = (x, a=0, b=1) => Math.min(b, Math.max(a,x));
  const random = (a,b) => a+(b-a)*Math.random();
  const cosine = t => (1-Math.cos(Math.PI*clamp(t)))/2;
  const smoothstep = t => t*t*(3-2*t);
  const wrap = a => ((a+180)%360+360)%360-180;
  // The 25% knee follows the current radar FOV; the outer audio boundary stays at 65°.
  const level = (a,displayFov) => {
    const edge=clamp(displayFov,.001,CFG.audioFov-.001);
    return a<=edge
      ? 1-(1-CFG.levelAtDisplayEdge)*cosine(a/edge)
      : CFG.levelAtDisplayEdge*(1-cosine((a-edge)/(CFG.audioFov-edge)));
  };
  const shortLevel = (a,displayFov) => {
    const edge=clamp(displayFov,.001,CFG.audioFov);
    return CFG.shortLevelCenter+(CFG.shortLevelAtDisplayEdge-CFG.shortLevelCenter)*cosine(a/edge);
  };
  // Long: dry in the central 10% of the displayed radius, then two
  // cosine transitions meeting at the current display FOV (50% wet).
  const wet = (kind,a,altitude,displayFov) => {
    if(kind!=='long')return CFG.shortWetMin+(CFG.shortWetMax-CFG.shortWetMin)*
      clamp((altitude-CFG.shortDistanceMin)/(CFG.shortDistanceMax-CFG.shortDistanceMin));
    const edge=clamp(displayFov,.001,CFG.audioFov-.001);
    const deadZone=edge*CFG.longWetDeadZone;
    if(a<=deadZone)return 0;
    return a<=edge
      ? CFG.longWetAtDisplayEdge*cosine((a-deadZone)/(edge-deadZone))
      : CFG.longWetAtDisplayEdge+(1-CFG.longWetAtDisplayEdge)*cosine((a-edge)/(CFG.audioFov-edge));
  };
  const radii=[0,.25,.5,.75,1], knots=radii.map(smoothstep), factors=[0,.5,1,1.25,1.5];
  function strength(r) {
    const u=smoothstep(clamp(r)); let i=0;
    while(i<knots.length-2&&u>knots[i+1])i++;
    const slope=k=>(factors[k+1]-factors[k])/(knots[k+1]-knots[k]);
    const tangent=k=>k===0?slope(0):k===knots.length-1?slope(k-1):2*slope(k-1)*slope(k)/(slope(k-1)+slope(k));
    const span=knots[i+1]-knots[i], t=(u-knots[i])/span, v=1-t;
    return v*v*(1+2*t)*factors[i]+t*t*(3-2*t)*factors[i+1]+span*(t*v*v*tangent(i)-t*t*v*tangent(i+1));
  }
  const N=512,TAPS=256;
  function fft(re,im,inverse=false) {
    for(let i=1,j=0;i<N;i++){let b=N>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){[re[i],re[j]]=[re[j],re[i]];[im[i],im[j]]=[im[j],im[i]];}}
    for(let len=2;len<=N;len*=2){const a=(inverse?2:-2)*Math.PI/len;for(let j=0;j<len/2;j++){const c=Math.cos(a*j),s=Math.sin(a*j);for(let i=j;i<N;i+=len){const l=i+len/2,rr=re[l]*c-im[l]*s,ii=re[l]*s+im[l]*c;re[l]=re[i]-rr;im[l]=im[i]-ii;re[i]+=rr;im[i]+=ii;}}}
    if(inverse)for(let i=0;i<N;i++){re[i]/=N;im[i]/=N;}
  }
  // Measured KU100 horizontal minimum-phase cepstra, same strength curve as the prototype.
  // FIR and fractional ITD are combined in a stereo impulse, using native convolution
  // instead of running a 256-tap sample-by-sample JavaScript FIR for every satellite.
  function makeHrtf(ctx,data,az,r) {
    const s=strength(r), out=ctx.createBuffer(2,384,48000);
    if(s<.00001){for(let ch=0;ch<2;ch++)out.getChannelData(ch)[0]=1;return out;}
    az=(360-az%360+360)%360; // SOFA positive azimuth is left.
    const angles=data.angles;let lo=angles.length-1,hi=0;
    for(let i=0;i<angles.length-1;i++)if(az>=angles[i]&&az<angles[i+1]){lo=i;hi=i+1;break;}
    const a=angles[lo],b=hi===0?360:angles[hi],t=(az-a)/(b-a), taps=[];
    let power=0,weightSum=0;
    for(let ch=0;ch<2;ch++){
      const re=new Float64Array(N),im=new Float64Array(N);
      for(let i=0;i<=N/2;i++)re[i]=s*((1-t)*data.cep[lo][ch][i]+t*data.cep[hi][ch][i]);
      fft(re,im);
      for(let i=0;i<N;i++){const amp=Math.exp(re[i]),p=im[i];re[i]=amp*Math.cos(p);im[i]=amp*Math.sin(p);}
      fft(re,im,true);
      const h=Float64Array.from(re.slice(0,TAPS),(v,i)=>v*(i<224?1:.5+.5*Math.cos(Math.PI*(i-224)/31)));
      taps.push(h);re.fill(0);im.fill(0);re.set(h);fft(re,im);
      for(let k=0;k<=N/2;k++){const w=1/Math.max(1,k);power+=w*(re[k]**2+im[k]**2);weightSum+=w;}
    }
    const norm=Math.sqrt(weightSum/Math.max(power,1e-20));
    const itd=Math.min(s,smoothstep(r))*((1-t)*data.itd[lo]+t*data.itd[hi]);
    for(let ch=0;ch<2;ch++){
      const d=Math.max(0,ch===0?-itd:itd), whole=Math.floor(d), frac=d-whole, buf=out.getChannelData(ch);
      for(let i=0;i<TAPS;i++){buf[i+whole]+=taps[ch][i]*norm*(1-frac);buf[i+whole+1]+=taps[ch][i]*norm*frac;}
    }
    return out;
  }
  // Exponential envelopes are independent of animation frame rate.
  function meterEnvelope(previous,target,seconds) {
    const tau=target>previous?CFG.meterAttack:CFG.meterRelease;
    return target+(previous-target)*Math.exp(-Math.max(0,seconds)/tau);
  }
  function meterDbLevel(samples) {
    if(!samples.length)return 0;
    let power=0,peak=0;
    for(const x of samples){power+=x*x;peak=Math.max(peak,Math.abs(x));}
    // Preserve the RMS/peak measurement, but map logarithmic dBFS instead
    // of linear amplitude to the visual envelope. Silence stays exactly zero.
    const amplitude=Math.max(Math.sqrt(power/samples.length),peak*.35);
    if(!(amplitude>0))return 0;
    const db=20*Math.log10(amplitude);
    return clamp((db-CFG.meterDbMin)/(CFG.meterDbMax-CFG.meterDbMin));
  }
  function markerAppearance(moving,selected,meter) {
    meter=clamp(meter);
    const activity=moving?1:clamp(meter*8);
    const radius=(selected?5:2.4+.8*activity)+CFG.markerExpansion*meter;
    return {
      radius,
      extent:radius+(selected?4.5:0),
      bloomRadius:radius+CFG.bloomBase+CFG.bloomExpansion*meter,
      bloomAlpha:(.35+.65*meter)*activity,
      coreAlpha:.25+.75*activity
    };
  }
  function smooth(param,value,now) {param.setTargetAtTime(value,now,CFG.smoothing);}
  function ramp(param,value,now,end) {
    if(param.cancelAndHoldAtTime)param.cancelAndHoldAtTime(now);
    else {const old=param.value;param.cancelScheduledValues(now);param.setValueAtTime(old,now);}
    param.linearRampToValueAtTime(value,end);
  }
  async function fetchFile(url) {
    const response=await fetch(url);
    if(!response.ok)throw Error(url+' HTTP '+response.status);
    return response;
  }
  class SatelliteSound {
    constructor({positions,orbit,heading,displayFov,button,loading,status,progress}) {
      Object.assign(this,{positions,orbit,heading,displayFov,button,loading,status,progress});
      this.active=false;this.ready=false;this.busy=false;this.voices=new Map();this.blocked=new Map();this.retiring=new Set();
      this.buffers={long:[],short:[]};
      this.meters=new Map();this.meterSamples=new Float32Array(CFG.meterWindow);this.meterTime=null;
      this.muteUntil=0;this.startRequest=0;this.fadeInPending=false;
      this.volumeLevel=1;
      button.addEventListener('click',()=>this.toggle());
      this.preloadPromise=this.preload();
    }
    report(message){this.status.textContent=message;this.status.hidden=!message;}
    async preload(){
      this.button.disabled=true;this.loading.hidden=false;
      try {
        const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
        if(!Offline)throw Error('Web Audio is unavailable');
        const decoder=new Offline(2,1,48000);
        const [manifest,hrtf]=await Promise.all([
          fetchFile('./audio/manifest.json').then(r=>r.json()),
          fetchFile('./audio/ku100.json').then(r=>r.json())
        ]);
        this.hrtf=hrtf;
        const jobs=['long','short'].flatMap(kind=>manifest[kind].map(url=>({kind,url})));
        jobs.push({kind:'ir',url:'./audio/st-marys-phase2.flac'});
        let cursor=0,done=0;
        this.progress.max=jobs.length;this.progress.value=0;
        // Limit concurrent decodes/fetches to avoid a transient memory spike on mobile.
        await Promise.all(Array.from({length:4},async()=>{
          while(cursor<jobs.length){
            const {kind,url}=jobs[cursor++];
            const buffer=await decoder.decodeAudioData(await (await fetchFile(url)).arrayBuffer());
            if(kind==='ir')this.ir=buffer;
            else {
              if(buffer.numberOfChannels!==1)throw Error('Expected mono: '+url);
              this.buffers[kind].push({url,buffer});
            }
            this.progress.value=++done;
            this.loading.querySelector('span').textContent='Loading audio… '+done+' / '+jobs.length;
          }
        }));
        this.ready=true;this.button.disabled=this.busy;this.loading.hidden=true;
      }catch(e){console.error(e);this.loading.hidden=true;this.report('Audio loading failed. Reload to retry.');}
    }
    // Listen can be clicked while decoding. Create/resume the context in the
    // original click handler, before awaiting loading or changing documents.
    async toggle({waitForPreload=false}={}){
      if(this.busy||(!this.ready&&!waitForPreload))return;
      if(this.active){this.stop();return;}
      const request=++this.startRequest;
      const current=()=>request===this.startRequest;
      this.busy=true;this.button.disabled=true;
      try {
        if(!this.ctx){
          const Audio=window.AudioContext||window.webkitAudioContext;
          this.ctx=new Audio({sampleRate:48000});
          if(this.ctx.sampleRate!==48000){
            const bad=this.ctx;this.ctx=null;await bad.close();
            throw Error('48 kHz AudioContext required');
          }
        }
        // Invoke resume synchronously inside the trusted user gesture.
        await this.ctx.resume();
        if(!current())return;
        if(this.ctx.state!=='running')throw Error('Audio playback not permitted');
        if(!this.ready)await this.preloadPromise;
        if(!current())return;
        if(!this.ready)throw Error('Audio loading failed');
        if(this.ctx.state!=='running')throw Error('Audio playback suspended');
        if(!this.output)this.setupGraph();
        // Discard the previous session's residual reverb before unmuting.
        if(this.hasPlayed){
          while(current()&&this.ctx.currentTime<this.muteUntil&&this.ctx.state==='running')
            await new Promise(resolve=>setTimeout(resolve,20));
          if(!current())return;
          if(this.ctx.state!=='running')throw Error('Audio playback suspended');
          this.resetReverb();
        }
        this.hasPlayed=true;
        this.active=true;this.button.setAttribute('aria-pressed','true');
        this.report('');
        // Keep the master muted until the first source actually starts.
        this.fadeInPending=true;
        this.tick();this.timer=setInterval(()=>{try{this.tick();}catch(e){console.error(e);this.stop();this.report('Sound processing failed. Try again.');}},CFG.updateMs);
      }catch(e){if(current()){console.error(e);this.stop();this.report('Sound Mode could not start. Try again.');}}
      finally{if(current()){this.busy=false;this.button.disabled=!this.ready;}}
    }
    cancelStart(){
      // A history navigation is not a fresh Listen gesture.
      ++this.startRequest;this.busy=false;this.stop();this.button.disabled=!this.ready;
    }
    setVolumeDb(db){
      if(!Number.isFinite(db)&&db!==-Infinity)return;
      const level=db===-Infinity?0:10**(Math.min(db,0)/20);
      if(level===this.volumeLevel)return;
      this.volumeLevel=level;
      if(this.volumeGain){
        const now=this.ctx.currentTime;
        ramp(this.volumeGain.gain,this.volumeLevel,now,now+.025);
      }
    }
    async remap(){
      if(!this.active||this.ctx?.state!=='running')return;
      const now=this.ctx.currentTime,end=now+CFG.retireFade;
      const assignments=window.SatelliteDSP.remapAssignments(Array.from(this.voices.values()),this.buffers);
      for(const v of this.voices.values()){
        const asset=assignments.get(v.id);
        if(!asset||asset.url===v.asset.url)continue;
        for(const {src,edge} of v.sources){
          ramp(edge.gain,0,now,end);
          try{src.stop(end);}catch{}
        }
        v.asset=asset;v.next=end;
      }
      await new Promise(resolve=>setTimeout(resolve,Math.ceil(CFG.retireFade*1000)+100));
    }
    setupGraph(){
      const c=this.ctx;
      this.mix=c.createGain();this.send=c.createGain();
      this.resetReverb();
      const trim=c.createGain();trim.gain.value=CFG.masterGain;
      const compressor=c.createDynamicsCompressor();compressor.threshold.value=-12;compressor.knee.value=6;compressor.ratio.value=20;compressor.attack.value=.003;compressor.release.value=.18;
      // Last-resort peak ceiling (-1 dBFS), after conservative mix gain and compressor.
      const ceiling=c.createWaveShaper(), curve=new Float32Array(4097),limit=10**(-1/20);
      for(let i=0;i<curve.length;i++)curve[i]=clamp(2*i/(curve.length-1)-1,-limit,limit);
      ceiling.curve=curve;
      this.output=c.createGain();this.output.gain.value=0;
      // The user fader and the session fade have independent gain automation.
      this.volumeGain=c.createGain();this.volumeGain.gain.value=this.volumeLevel;
      this.mix.connect(trim).connect(compressor).connect(ceiling).connect(this.output)
        .connect(this.volumeGain).connect(c.destination);
    }
    resetReverb(){
      if(this.reverb){this.send.disconnect(this.reverb);this.reverb.disconnect();}
      this.reverb=this.ctx.createConvolver();this.reverb.buffer=this.ir;this.send.connect(this.reverb).connect(this.mix);
    }
    stop(){
      this.active=false;this.fadeInPending=false;clearInterval(this.timer);this.button.setAttribute('aria-pressed','false');
      if(!this.ctx||!this.output)return;
      const now=this.ctx.currentTime;
      this.muteUntil=now+.10;
      ramp(this.output.gain,0,now,this.muteUntil);
      for(const v of this.voices.values())this.retire(v,now);
      this.voices.clear();this.blocked.clear();
    }
    // Build a new FIR off the live path. Do not assign .buffer on a running
    // ConvolverNode (some engines reset its render history when this occurs).
    createFilter(v,az,r,initialGain){
      const c=this.ctx,filter=c.createConvolver(),fade=c.createGain();
      filter.normalize=false;
      filter.buffer=makeHrtf(c,this.hrtf,az,r);
      fade.gain.value=initialGain;
      v.input.connect(filter).connect(fade).connect(v.spatial);
      return {filter,fade};
    }
    disposeFilter(v,branch){
      if(!branch)return;
      try{v.input.disconnect(branch.filter);}catch{}
      branch.filter.disconnect();branch.fade.disconnect();
    }
    newVoice(s,kind,asset,now){
      const c=this.ctx,input=c.createGain(),gain=c.createGain(),dry=c.createGain(),send=c.createGain(),spatial=c.createGain();
      const analyser=c.createAnalyser();analyser.fftSize=CFG.meterWindow;
      input.channelCount=1;input.channelCountMode='explicit';
      gain.gain.value=0;dry.gain.value=0;send.gain.value=0;
      spatial.connect(gain).connect(analyser);
      analyser.connect(dry).connect(this.mix);analyser.connect(send).connect(this.send);
      const a=2*(90-s.el),az=s.az-this.heading(),r=clamp(a/CFG.audioFov);
      const v={id:s.id,kind,asset,input,gain,dry,send,spatial,analyser,filter:null,transition:null,
        lastAz:az,lastR:r,lastFilter:now,next:now+.025,sources:new Set(),retired:false};
      v.filter=this.createFilter(v,az,r,1);
      this.updateVoice(v,s,now);return v;
    }
    updateVoice(v,s,now){
      const a=clamp(2*(90-s.el),0,CFG.audioFov),r=a/CFG.audioFov,az=s.az-this.heading();
      const displayFov=this.displayFov(),w=wet(v.kind,a,s.altitude,displayFov);
      smooth(v.gain.gain,v.kind==='short'?shortLevel(a,displayFov):level(a,displayFov),now);smooth(v.dry.gain,1-w,now);smooth(v.send.gain,w,now);
      if(v.transition&&now>=v.transition.end){
        this.disposeFilter(v,v.filter);
        v.filter=v.transition.next;v.transition=null;
      }
      return !v.transition&&now-v.lastFilter>=CFG.filterInterval&&
        (Math.abs(wrap(az-v.lastAz))>=1.5||Math.abs(r-v.lastR)>=.012) ? {v,az,r} : null;
    }
    changeFilter({v,az,r},now){
      const next=this.createFilter(v,az,r,0);
      // Give the muted convolution time to collect input history before fading.
      const begin=Math.max(now,this.ctx.currentTime)+CFG.filterWarmup,end=begin+CFG.filterFade;
      v.filter.fade.gain.setValueAtTime(1,begin);
      v.filter.fade.gain.linearRampToValueAtTime(0,end);
      next.fade.gain.setValueAtTime(0,begin);
      next.fade.gain.linearRampToValueAtTime(1,end);
      v.transition={next,end};v.lastAz=az;v.lastR=r;v.lastFilter=now;
    }
    updateMeters(timeMs){
      const dt=this.meterTime==null?1/60:Math.min(30,Math.max(0,(timeMs-this.meterTime)/1000));
      this.meterTime=timeMs;
      for(const [id,v] of this.voices){
        let target=0;
        if(this.active&&this.ctx?.state==='running'){
          v.analyser.getFloatTimeDomainData(this.meterSamples);
          target=meterDbLevel(this.meterSamples);
        }
        const value=meterEnvelope(this.meters.get(id)||0,target,dt);
        this.meters.set(id,value);
      }
      for(const [id,value] of this.meters){
        if(this.voices.has(id))continue;
        const next=meterEnvelope(value,0,dt);
        if(next<.001)this.meters.delete(id);else this.meters.set(id,next);
      }
    }
    markerLevel(id){return this.meters.get(id)||0;}
    schedule(v,now){
      const c=this.ctx,buffer=v.asset.buffer,d=buffer.duration;
      if(v.next<now-.10)v.next=now+.015; // never replay a backlog after a suspended/background tab
      // Bounded look-ahead; long sources overlap naturally without cutting the previous tail.
      for(let i=0;v.next<=now+CFG.lookahead&&i<8;i++){
        const src=c.createBufferSource(),edge=c.createGain();
        const at=Math.max(c.currentTime+.025,v.next);
        src.buffer=buffer;src.connect(edge).connect(v.input);
        const f=Math.min(CFG.sourceFade,d/4);
        edge.gain.setValueAtTime(0,at);edge.gain.linearRampToValueAtTime(1,at+f);
        edge.gain.setValueAtTime(1,at+d-f);edge.gain.linearRampToValueAtTime(0,at+d);
        const item={src,edge};v.sources.add(item);
        src.onended=()=>{v.sources.delete(item);src.disconnect();edge.disconnect();};
        v.next=at+(v.kind==='long'?d*random(CFG.longRepeatMin,CFG.longRepeatMax):d+random(CFG.shortGapMin,CFG.shortGapMax));
        src.start(at);
        if(this.fadeInPending){
          this.fadeInPending=false;
          // Anchor the fade to playback, even if location/data loading delayed it.
          this.output.gain.setValueAtTime(0,at);
          this.output.gain.linearRampToValueAtTime(1,at+CFG.masterFadeIn);
        }
      }
    }
    retire(v,now){
      if(v.retired)return;v.retired=true;this.retiring.add(v);
      const end=Math.max(now,this.ctx.currentTime)+CFG.retireFade;
      ramp(v.gain.gain,0,now,end);
      for(const {src} of v.sources){try{src.stop(end);}catch{}}
      // Disconnect only after AudioContext time has crossed the fade. Wall time
      // alone is unsafe when audio is suspended or the render thread stalls.
      const cleanup=()=>{
        if(this.ctx.state==='running'&&this.ctx.currentTime<end){
          setTimeout(cleanup,100);return;
        }
        for(const {src,edge} of v.sources){try{src.disconnect();edge.disconnect();}catch{}}
        this.disposeFilter(v,v.filter);this.disposeFilter(v,v.transition?.next);
        for(const node of [v.input,v.gain,v.dry,v.send,v.spatial,v.analyser])node.disconnect();
        this.retiring.delete(v);
      };
      setTimeout(cleanup,Math.ceil(CFG.retireFade*1000)+50);
    }
    tick(){
      if(!this.active||this.ctx.state!=='running')return;
      const now=this.ctx.currentTime,displayFov=clamp(this.displayFov(),.001,CFG.audioFov);
      // Stationary-looking satellites use short, regardless of orbital class.
      // Keep the same absolute-angle HRTF for both groups.
      const visible=[];
      for(const s of this.positions()){
        if(!Number.isFinite(s.el)||!Number.isFinite(s.az)||!Number.isFinite(s.altitude))continue;
        const a=2*(90-s.el);
        if(a>CFG.audioFov)continue;
        const kind=s.moving===false||this.orbit(s)!=='leo'?'short':'long';
        if(kind==='short'&&a>displayFov)continue;
        visible.push({s,kind});
      }
      const kinds=new Map(visible.map(({s,kind})=>[s.id,kind]));
      for(const [id,v] of this.voices){
        if(kinds.get(id)!==v.kind){this.retire(v,now);this.voices.delete(id);}
      }
      for(const [id,kind] of this.blocked){
        if(kinds.get(id)!==kind)this.blocked.delete(id);
      }
      const used=new Set([...this.voices.values()].map(v=>v.asset.url));
      const filterChanges=[];
      for(const {s,kind} of visible){
        let v=this.voices.get(s.id);
        if(!v&&!this.blocked.has(s.id)){
          const available=this.buffers[kind].filter(a=>!used.has(a.url));
          if(!available.length){this.blocked.set(s.id,kind);continue;}
          const asset=available[Math.floor(Math.random()*available.length)];
          v=this.newVoice(s,kind,asset,now);this.voices.set(s.id,v);used.add(asset.url);
        }
        if(v){const change=this.updateVoice(v,s,now);if(change)filterChanges.push(change);this.schedule(v,now);}
      }
      // Prevent many moving satellites from rebuilding convolvers in the same
      // render interval. Oldest updates get priority; all voices retain audio.
      filterChanges.sort((a,b)=>a.v.lastFilter-b.v.lastFilter);
      for(const change of filterChanges.slice(0,CFG.filterUpdatesPerTick))this.changeFilter(change,now);
    }
  }
  window.SatelliteSound=SatelliteSound;
  window.SatelliteSoundConfig=CFG;
  // Pure functions are also used by the automated tests.
  window.SatelliteSoundMath={level,wet,strength,makeHrtf,wrap,meterDbLevel,meterEnvelope,shortLevel,markerAppearance};
})();
