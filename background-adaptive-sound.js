/* Android: keep both renderers initialized in one AudioContext. Only the
   selected renderer runs, except during a short, graceful handoff. */
(()=>{
  'use strict';
  const Base=window.SatelliteBackgroundSound;
  const indexOf=kind=>kind==='motion'?2:kind==='buffered'?1:0,kindOf=index=>['realtime','buffered','motion'][index];
  class SatelliteAdaptiveSound extends Base{
    constructor(options){
      super(options);
      this.motionMode=options.motionMode??(()=>false);
      this.onBackground=options.onBackground??(()=>{});
      this.stages=new Map();this.currentStage=null;this.pendingStage=null;
      this.buffered=false;this.wantSplitReverb=false;
      this.engineSwitches=[];this.engineFailure=null;this.switchToken=0;this.debugOverride=null;this.backgroundFallback=false;
    }
    desiredEngine(){if(document.hidden)return this.backgroundFallback?'realtime':'buffered';const wanted=this.debugOverride||globalThis.SatelliteEnginePolicy.desired(document.hidden,this.motionMode());return this.stages.get(wanted)?.failed?'realtime':wanted;}
    setDebugEngine(kind){this.debugOverride=kind==='auto'?null:kind;this.modeChanged();this.renderDiagnostics();}
    diagnosticsExtra(){return {androidAuto:true,requestedEngine:this.desiredEngine(),activeEngine:this.currentStage?.kind,
      pendingEngine:this.pendingStage?.kind,motionSync:this.currentStage?.motionBuffer?this.currentStage.motionTimeline?.diagnostics():undefined,backgroundFallback:this.backgroundFallback,engineSwitches:this.engineSwitches,engineFailure:this.engineFailure,pcmStages:Object.fromEntries([...this.stages].map(([k,s])=>[k,{...s.pcmStatus,error:s.streamError}])),pcmResidentBytes:[...this.stages.values()].reduce((n,s)=>n+(s.pcmStatus?.pcmBytes??0),0)};}
    // There is no parent reverb: each stage has an independent wet branch.
    resetReverb(){}
    async prepareSplitReverb(){}
    async createStage(kind,assets,bank,copyAssets){
      const stage=Object.create(Base.prototype);
      Object.assign(stage,{
        kind,buffered:kind!=='realtime',motionBuffer:kind==='motion',bufferSeconds:this.bufferSeconds,
        motionTimeline:kind==='motion'?new SatelliteMotionSync.MotionTimeline():null,
        streamEnabled:this.streamEnabled,cacheStats:this.cacheStats,copyAssets,wantSplitReverb:kind!=='buffered'&&!this.bypassReverb&&new URLSearchParams(location.search).get('splitReverb')!=='0',
        bypassReverb:this.bypassReverb,ctx:this.ctx,ir:this.ir,hrtf:this.hrtf,assets,bank,bankBlock:this.bankBlock,
        renderSizeHint:this.renderSizeHint,loading:this.loading,progress:this.progress,
        button:{setAttribute(){}},mix:this.ctx.createGain(),send:this.ctx.createGain(),
        getRecords:this.getRecords,getObserver:this.getObserver,getOrbitData:this.getOrbitData,getOrbitStats:this.getOrbitStats,
        orbit:this.orbit,displayFov:this.displayFov,heading:()=>kind==='buffered'||document.hidden||!stage.active?0:this.heading(),
        pose:()=>kind==='buffered'||document.hidden||!stage.active?null:this.pose(),meters:new Map(),activeMeterIds:new Set(),
        intervals:[],sentHeading:NaN,active:false,debug:this.debug,
        report:message=>this.report(message),
        telemetry:t=>{stage.lastTelemetry=t;stage.pcmStatus=t.pcm;stage.activeMeterIds=new Set(t.meters.map(x=>x[0]));this.stageStatus(stage);},
        renderDiagnostics:()=>this.stageStatus(stage),onMeters:()=>this.stageStatus(stage),
        finishRemap:()=>{if(this.currentStage===stage)this.finishRemap();},
        onEngineFailure:message=>{stage.failed=true;this.engineFailed(stage,message);}
      });
      stage.mix.gain.value=1;stage.mix.connect(this.engineMixer,0,indexOf(kind));
      try{
        await stage.prepareSplitReverb();stage.resetReverb();
        await stage.setupBackground();
        this.attachMixer(stage.worklet,indexOf(kind));
        if(stage.lateNode)this.attachMixer(stage.lateNode,indexOf(kind),'late');
        return stage;
      }catch(e){stage.worklet?.disconnect();stage.producer?.terminate();stage.reader?.terminate();stage.worklet?.port.close();stage.lateWorker?.terminate();stage.lateNode?.disconnect();stage.mix.disconnect();throw e;}
    }
    attachMixer(node,index,role='renderer'){
      const channel=new MessageChannel();
      node.port.postMessage({type:'engine-channel',channel:channel.port1},[channel.port1]);
      this.engineMixer.port.postMessage({type:'attach',index,role,channel:channel.port2},[channel.port2]);
    }
    async setupMixer(){
      if(this.engineMixer)return;
      await this.ctx.audioWorklet.addModule('./background-engine-mixer.js?v=3');
      this.engineMixer=new AudioWorkletNode(this.ctx,'satellite-engine-mixer',{
        numberOfInputs:3,numberOfOutputs:1,outputChannelCount:[2],channelCount:2,channelCountMode:'explicit'});
      this.engineMixer.connect(this.mix);
      this.engineMixer.port.onmessage=({data:m})=>{
        if(m.type==='switched'&&m.token===this.switchToken){
          const stage=this.stages.get(kindOf(m.index));
          if(stage===this.pendingStage)this.commitSwitch(stage,m.wall,m.contextTime);
        }else if(m.type==='fallback'&&this.active&&m.token===this.currentStage?.startToken){
          const stage=this.stages.get('realtime');
          if(stage&&!stage.failed&&this.currentStage?.buffered){
            this.backgroundFallback=document.hidden;stage.active=true;stage.startToken=m.token;
            const pending=this.pendingStage;this.pendingStage=stage;
            this.commitSwitch(stage,m.wall,m.contextTime);
            // If the long buffer is still preparing, keep that handoff alive.
            if(pending?.kind==='buffered')this.pendingStage=pending;
            this.engineSwitches.at(-1).reason=m.reason;
            if(!document.hidden){stage.lateNode?.port.postMessage({type:'start',token:this.switchToken});this.sync(true);}
          }
        }else if(m.type==='retired'&&(m.token===this.switchToken||m.token===this.currentStage?.startToken)){
          const stage=this.stages.get(kindOf(m.index));
          if(stage&&stage!==this.currentStage&&stage!==this.pendingStage)stage.active=false;
        }
      };
    }
    ensureBackground(){
      if(this.setupPromise)return this.setupPromise;
      if(this.stages.size){
        this.selectInitialStage();return Promise.resolve();
      }
      this.setupPromise=(async()=>{
        // Stream stages share the disk cache, not whole-library PCM copies.
        // Explicit memory comparison retains the original transfer path.
        await this.setupMixer();
        const first=this.desiredEngine(),order=[first,...['buffered','motion','realtime'].filter(k=>k!==first)];
        const originals=this.assets;
        for(let i=0;i<order.length;i++){
          try{
            const copy=i<order.length-1,assets=copy?originals.map(a=>({...a})):originals;
            const bank=copy?this.bank?.slice():this.bank;
            this.stages.set(order[i],await this.createStage(order[i],assets,bank,copy));
          }catch(e){this.engineFailure=order[i]+': '+e.message;console.warn(this.engineFailure);}
        }
        if(!this.stages.size&&this.streamEnabled){
          this.streamError=this.engineFailure;this.streamEnabled=false;
          this.assets=originals.map(({kind,url})=>({kind,url}));
          const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
          await this.decodeAssets(new Offline(2,1,48000));
          this.stages.set('realtime',await this.createStage('realtime',this.assets,this.bank,false));
        }
        this.assets=[];this.bank=null;
        if(!this.stages.size)throw Error(this.engineFailure||'Audio initialization failed');
        this.selectInitialStage();
      })().finally(()=>{this.setupPromise=null;});
      return this.setupPromise;
    }
    selectInitialStage(){
      if(document.hidden)this.onBackground();
      this.backgroundFallback=false;this.engineMixer.port.postMessage({type:'visibility',hidden:document.hidden});
      for(const s of this.stages.values())this.stopStage(s);
      const wanted=this.stages.get(this.desiredEngine());
      const stage=(wanted&&!wanted.failed?wanted:[...this.stages.values()].find(x=>!x.failed));
      if(!stage)throw Error('No working audio engine. Reload to retry.');
      this.currentStage=stage;this.pendingStage=null;this.visualHandoff=null;
      this.worklet=stage.worklet;this.producer=stage.producer;this.buffered=stage.buffered;this.motionBuffer=stage.motionBuffer;
      this.engineMixer.port.postMessage({type:'select',index:indexOf(stage.kind),token:++this.switchToken,initial:true});
    }
    sendControl(message,transfers=[]){
      const s=this.currentStage;if(!s)return;
      if(message.type==='start'){
        this.startStage(s);return;
      }
      s.sendControl(message,transfers);
    }
    startStage(s){
      if(s.active)return;
      s.active=true;s.startToken=this.switchToken;s.motionTimeline?.reset(s.startToken);s.bufferStatus=null;s.producerStatus=null;s.lastTelemetry=null;
      s.resetReverb();s.sync(true);
      s.sendControl({type:'visibility',visible:!document.hidden});
      s.lateNode?.port.postMessage({type:'start',token:this.switchToken});
      s.sendControl({type:'start',token:this.switchToken});
    }
    stopStage(s){
      if(!s?.active)return;
      s.active=false;s.sendControl({type:'stop'});s.lateNode?.port.postMessage({type:'stop'});
    }
    stageStatus(s){
      if(!this.stages||!s.active)return;
      if(this.currentStage!==s)return;
      this.lastTelemetry=s.lastTelemetry;this.bufferStatus=s.bufferStatus;this.producerStatus=s.producerStatus;
      this.lateStatus=s.lateStatus;this.splitError=s.splitError;
      if(!s.motionBuffer){this.activeMeterIds=s.activeMeterIds;
      for(const [id,value] of s.meters)this.meters.set(id,value);}
      if(s.lastTelemetry&&!s.buffered&&!s.meters.size)for(const [id,value] of s.lastTelemetry.meters||[])this.meters.set(id,value);
      this.renderDiagnostics();
    }
    playbackVisualState(){
      if(!this.active||!this.currentStage)return null;
      const time=SatelliteMotionSync.outputTime(this.ctx);
      let s=this.currentStage;
      if(this.visualHandoff&&time<this.visualHandoff.contextTime)s=this.visualHandoff.from;
      else this.visualHandoff=null;
      if(!s.motionBuffer){
        if(s.kind==='buffered'&&this.currentStage.motionBuffer)return {pose:null,heading:0,orbitTime:Date.now()};
        return null;
      }
      const state=s.motionTimeline.at(time);
      if(state){this.activeMeterIds=new Set(state.meters.map(x=>x[0]));for(const [id,value] of state.meters)this.meters.set(id,value);}
      return state??{pose:null,heading:0,orbitTime:Date.now()};
    }
    commitSwitch(s,wall=Date.now(),contextTime=0){
      if(!this.active||this.pendingStage!==s||s.failed)return;
      const old=this.currentStage;this.pendingStage=null;this.visualHandoff={from:old,contextTime};
      this.currentStage=s;this.worklet=s.worklet;this.producer=s.producer;this.buffered=s.buffered;this.motionBuffer=s.motionBuffer;
      this.engineSwitches.push({wall,from:old.kind,to:s.kind});
      if(this.engineSwitches.length>30)this.engineSwitches.shift();
      this.finishRemap();this.stageStatus(s);
    }
    switchEngine(){
      if(!this.active||!this.currentStage)return;
      const wanted=this.stages.get(this.desiredEngine())??this.stages.get('realtime');
      if(!wanted||wanted.failed||wanted===this.pendingStage)return;
      if(wanted===this.currentStage){
        if(this.pendingStage){
          this.stopStage(this.pendingStage);this.pendingStage=null;
          this.engineMixer.port.postMessage({type:'cancel',index:indexOf(wanted.kind)});
          this.switchToken++;
        }
        return;
      }
      if(this.pendingStage)this.stopStage(this.pendingStage);
      // A generation from a previous handoff must not be reused.
      if(wanted.active)this.stopStage(wanted);
      this.pendingStage=wanted;
      this.engineMixer.port.postMessage({type:'select',index:indexOf(wanted.kind),token:++this.switchToken});
      this.startStage(wanted);this.renderDiagnostics();
    }
    engineFailed(s,message){
      this.engineFailure=s.kind+': '+message;
      if(this.pendingStage===s){this.pendingStage=null;this.engineMixer.port.postMessage({type:'cancel',index:indexOf(this.currentStage.kind)});this.switchToken++;}
      if(this.currentStage===s){
        const other=[...this.stages.values()].find(x=>x!==s&&!x.failed);
        if(other&&this.active){this.pendingStage=other;this.engineMixer.port.postMessage({type:'select',index:indexOf(other.kind),token:++this.switchToken});this.startStage(other);}
        else if(this.active)this.stop();
      }
      this.renderDiagnostics();
    }
    sync(force=false){
      if(!this.currentStage)return;
      // Keep the standby catalog/ephemeris/observer current, but only the
      // running renderer performs trajectory projection and audio generation.
      for(const s of this.stages.values())if(!s.failed&&(!s.motionBuffer||s.active)){
        s.sync(force);
      }
      this.switchEngine();
    }
    modeChanged(){if(this.active)this.sync(true);}
    visibility(){
      if(!this.active)return;
      this.engineMixer?.port.postMessage({type:'visibility',hidden:document.hidden});
      if(document.hidden){
        this.onBackground();
        this.hiddenStart={hide:Date.now(),contextBefore:this.ctx.state,audioTimeBefore:this.ctx.currentTime,before:this.lastTelemetry,beforeBuffer:this.bufferStatus};
        // Neutralize orientation now, even while buffering the next engine.
        this.sync(true);
      }else{
        if(this.backgroundFallback&&this.currentStage?.kind==='realtime')this.currentStage.lateNode?.port.postMessage({type:'start',token:this.switchToken});
        this.backgroundFallback=false;
        if(this.hiddenStart){this.intervals.push({...this.hiddenStart,show:Date.now(),context:this.ctx.state,audioTimeAfter:this.ctx.currentTime,
          audioTimeDelta:Number.isFinite(this.hiddenStart.audioTimeBefore)?this.ctx.currentTime-this.hiddenStart.audioTimeBefore:undefined,
          result:'Engine: '+this.currentStage?.kind+'; automatic background Sound Mode'});this.hiddenStart=null;}
        this.sync(true);
      }
      for(const s of this.stages.values())if(s.active&&!s.failed)s.sendControl({type:'visibility',visible:!document.hidden});
      this.renderDiagnostics();
    }
    stop(){
      clearInterval(this.syncTimer);this.syncTimer=null;super.stop();
      if(this.ctx&&this.output){
        clearTimeout(this.stopTimer);
        this.stopTimer=setTimeout(()=>{if(!this.active)for(const s of this.stages.values())this.stopStage(s);},150);
      }
      this.pendingStage=null;
      if(this.engineMixer&&this.currentStage)this.engineMixer.port.postMessage({type:'cancel',index:indexOf(this.currentStage.kind)});
    }
    renderDiagnostics(){
      super.renderDiagnostics();
      if(this.debugText&&this.stages)this.debugText.textContent+='\nAuto engine: '+(this.currentStage?.kind??'not started')+
        (this.pendingStage?' → '+this.pendingStage.kind+' (preparing)':'')+' | Requested: '+this.desiredEngine()+
        (this.engineFailure?'\nFallback: '+this.engineFailure:'');
    }
  }
  window.SatelliteAdaptiveSound=SatelliteAdaptiveSound;
})();
