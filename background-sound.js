import './background-pcm-store.js?v=1';
/* Experimental background engine. The original sound.js remains intact as the
   reference implementation and provides the original decoding/graph/HRTF math. */
(() => {
  'use strict';
  const Base=window.SatelliteSound;
  const CFG=window.SatelliteSoundConfig;
  const {FFT,AZ_STEP,R_STEPS,fftSize,selectBlock,BLOCK_CHOICES}=window.SatelliteDSP;
  const {makeHrtf}=window.SatelliteSoundMath;
  const pause=()=>new Promise(r=>setTimeout(r,0));
  // Ambient playback favours stability. Debug URL overrides permit the
  // same device to be compared without changing the production defaults.
  function renderingOptions(){
    const q=new URLSearchParams(location.search),raw=q.get('latencyMs'),ms=raw===null?500:Number(raw),quantum=Number(q.get('quantum'));
    return {latencyHint:Number.isFinite(ms)&&ms>=20&&ms<=1500?ms/1000:.5,
      renderSizeHint:BLOCK_CHOICES.includes(quantum)?quantum:1664};
  }
  // Android defaults to the device-tested independent block. Debug overrides
  // still allow comparison with the native quantum or another block size.
  function realtimeDSPBlock(androidRealtime=false){
    const q=new URLSearchParams(location.search),b=Number(q.get('realtimeBlock'));
    return q.get('debug')==='1'&&[128,512,640,1536,1664].includes(b)?b:androidRealtime?1664:0;
  }
  function nativePlaybackStats(ctx){
    try{
      const stats=ctx?.playbackStats;
      if(!stats)return null;
      const result={};
      for(const key of ['underrunEvents','underrunDuration','totalDuration','averageLatency','minimumLatency','maximumLatency']){
        const value=stats[key];if(Number.isFinite(value))result[key]=value;
      }
      return Object.hasOwn(result,'underrunEvents')?result:null;
    }catch{return null;}
  }
  function playbackDelta(current,initial){
    if(!current||!initial)return null;
    const delta={};
    for(const key of ['underrunEvents','underrunDuration','totalDuration']){
      if(Number.isFinite(current[key])&&Number.isFinite(initial[key]))delta[key]=Math.max(0,current[key]-initial[key]);
    }
    return delta;
  }
  const file=async (url,options)=>{const r=await fetch(url,options);if(!r.ok)throw Error(url+' HTTP '+r.status);return r;};
  class SatelliteBackgroundSound extends Base {
    constructor(options){
      super(options);
      this.getOrbitData=options.getOrbitData;this.getOrbitStats=options.getOrbitStats;this.getRadarStats=options.getRadarStats;this.getRecords=options.getRecords;this.getObserver=options.getObserver;this.pose=options.pose??(()=>null);
      this.lastRecords=null;this.lastOrbitData=null;this.lastObserver=null;this.sentHeading=NaN;this.hiddenStart=null;
      this.intervals=[];this.syncTimer=null;this.lastTelemetry=null;this.snapshotId=0;
      this.pendingInterval=null;
      const query=new URLSearchParams(location.search);
      this.debug=query.get('debug')==='1';this.streamEnabled=!(this.debug&&query.get('pcm')==='memory');this.cacheStats=null;this.bypassReverb=this.debug&&query.get('reverb')==='off';
      this.motionBuffer=options.audioMode==='motion';this.buffered=this.motionBuffer||options.audioMode==='buffered'||query.get('buffered')==='1';this.wantSplitReverb=(this.motionBuffer||options.audioMode==='realtime'||query.get('splitReverb')==='1')&&(!this.buffered||this.motionBuffer)&&!this.bypassReverb;const seconds=Number(query.get('bufferSeconds'));
      this.residentMode=!this.buffered&&options.audioMode!=='adaptive'&&!(this.debug&&query.get('pcm')==='stream');
      this.bufferSeconds=Number.isFinite(seconds)&&seconds>=2&&seconds<=15?seconds:5;
      this.androidRealtime=options.audioMode==='realtime'&&Boolean(window.SatelliteEnginePolicy?.isAndroid(navigator));
      this.independentBlock=realtimeDSPBlock(this.androidRealtime);
      this.onRealtimeBackground=this.androidRealtime?options.onBackground:null;
      this.bufferStatus=null;this.producerStatus=null;
      if(this.motionBuffer)this.motionTimeline=new SatelliteMotionSync.MotionTimeline();
      this.playbackBaseline=null;
      this.setupDiagnostics();
      document.addEventListener('visibilitychange',()=>this.visibility());
    }
    setupDiagnostics(){
      if(!this.debug)return;
      const panel=document.createElement('details');this.debugPanel=panel;panel.open=true;
      panel.style.cssText='position:fixed;z-index:100;bottom:12px;left:12px;max-width:calc(100vw - 24px);padding:9px 12px;border:1px solid #69e1ce;border-radius:8px;background:#101a26;color:#e4eef7;font:12px/1.5 system-ui;max-height:42vh;overflow:auto;';
      const title=document.createElement('summary');title.textContent='AudioWorklet diagnostics';panel.append(title);
      this.debugText=document.createElement('pre');this.debugText.style.cssText='white-space:pre-wrap;margin:6px 0;';panel.append(this.debugText);
      const button=document.createElement('button');button.textContent='Copy report';
      button.onclick=async()=>{const playback=nativePlaybackStats(this.ctx);const data=JSON.stringify({userAgent:navigator.userAgent,sampleRate:this.ctx?.sampleRate,baseLatency:this.ctx?.baseLatency,outputLatency:this.ctx?.outputLatency,latencyHint:this.latencyHint,renderSizeHint:this.renderSizeHint,renderQuantumSize:this.ctx?.renderQuantumSize,session:navigator.audioSession?.type,reverb:{enabled:!this.bypassReverb,durationSeconds:this.ir?.duration,channels:this.ir?.numberOfChannels,processing:this.buffered&&!this.motionBuffer?'worker':(this.currentStage?.lateNode||this.lateNode)?'split':'native',late:this.lateStatus,splitError:this.splitError},engine:this.motionBuffer?'motion':this.buffered?'buffered':'realtime',motionSync:this.motionTimeline?.diagnostics(),buffer:this.bufferStatus,producer:this.producerStatus,playbackStats:playback,playbackSinceStart:playbackDelta(playback,this.playbackBaseline),radar:this.getRadarStats?.(),outputProbe:this.outputProbeStatus,pcmCache:this.cacheStats,pcmError:this.streamError,pcmMode:this.streamEnabled?(this.residentMode?'resident':'stream'):'memory',last:this.lastTelemetry,intervals:this.intervals,...this.diagnosticsExtra?.()},null,2);try{await navigator.clipboard.writeText(data);button.textContent='Copied';}catch{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'application/json'}));a.download='satellitone-background-test.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}};
      panel.append(button);document.body.append(panel);this.renderDiagnostics();
    }
    renderDiagnostics(){
      if(!this.debugText)return;
      const t=this.lastTelemetry,i=this.intervals.at(-1);
      const lines=['Context: '+(this.ctx?.state||'not started'),'AudioSession: '+(navigator.audioSession?.type||'unavailable'),'Reverb: '+(this.bypassReverb?'BYPASSED (test)':'enabled')];
      const playback=nativePlaybackStats(this.ctx),delta=playbackDelta(playback,this.playbackBaseline);
      if(playback)lines.push('Native underruns: '+(delta?.underrunEvents??playback.underrunEvents)+' | duration: '+((delta?.underrunDuration??playback.underrunDuration??0)*1000).toFixed(1)+' ms');
      else lines.push('Native playback statistics: unavailable');
      if(this.currentStage?.lateNode||this.lateNode)lines.push('Late reverb: worker | missed blocks: '+(this.lateStatus?.misses??0)+' | dropped captures: '+(this.lateStatus?.dropped??0));
      if(this.splitError)lines.push('Split reverb fallback: '+this.splitError);
      if(this.motionTimeline){const v=this.motionTimeline.diagnostics();lines.push('Motion visual states: '+v.shown+' | max staleness: '+v.maxStateStalenessMs.toFixed(1)+' ms');}
      if(this.buffered){
        const b=this.bufferStatus,p=this.producerStatus;
        lines.push('Engine: '+(this.motionBuffer?'motion PCM (256 ms target)':'buffered PCM ('+this.bufferSeconds+' s target)'),b?'Queue: '+b.bufferedSeconds.toFixed(2)+' s | underruns: '+b.underruns+' | played: '+b.playedSeconds.toFixed(1)+' s':'Prebuffering…');
        if(p)lines.push('Producer: '+p.producedSeconds.toFixed(1)+' s generated | peak chunk: '+p.maxChunkMs.toFixed(1)+' ms');
      }
      if(t)lines.push('Audio: '+t.seconds.toFixed(1)+' s | Sources: '+t.events,'50ms updates: '+t.positionUpdates,'SGP4: '+t.propagations+' | Precomputed: '+(t.predictions||0)+' | Catalog: '+t.catalog,'Voices: '+t.voices+' | Sweep: '+t.passMs+' ms','DSP: '+(t.dsp==='wasm'?'WASM DSP':'JavaScript DSP')+' | '+(t.dspAlgorithm??'reference'),'Voice pool: '+(t.voicePool??'-')+' | Extra voice allocations: '+(t.voiceAllocations??'-'),'Max process gap: '+t.maxGap+' ms | >500ms: '+t.gaps,
        'Render mean/max: '+(t.renderMeanMs??0).toFixed(2)+' / '+(t.renderMaxMs??0).toFixed(2)+' ms',
        'Deadline overruns: '+(t.overBudget??0)+' / '+(t.renderCount??0)+' | Delayed callbacks: '+(t.lateGaps??0)+' ('+(t.timingClock??'-')+')',
        'Peak DSP/control/orbit: '+(t.dspMaxMs??0)+' / '+(t.controlMaxMs??0)+' / '+(t.orbitMaxMs??0)+' ms | Orbit deferrals: '+(t.orbitDeferrals??0),
        'Worker SGP4: '+(t.workerPropagations??0)+' | Server/local blocks: '+(t.serverBlocks??0)+' / '+(t.localBlocks??0),
        'Orbit coverage: '+(t.coverageEnd?new Date(t.coverageEnd).toLocaleTimeString():'unavailable')+' | Age: '+(t.orbitAgeMs??'-')+' ms',
         'Latency hint: '+(this.latencyHint??'-')+' | base: '+((this.ctx?.baseLatency??0)*1000).toFixed(1)+' ms',
        'Render quantum: '+(this.buffered?(this.bufferStatus?.renderQuantumSize??this.ctx?.renderQuantumSize??'-'):(t.renderQuantumSize??'-'))+' | DSP block: '+(t.blockSize??'-')+' | FFT: '+(t.fftSize??'-'),
        'Staggered DSP: '+(t.staggeredDSP?'yes, '+t.internalLatencyMs.toFixed(1)+' ms internal latency | max voices/slice '+t.maxVoicesPerSlice:'off'));
      if(this.cacheStats)lines.push('PCM disk: '+(this.cacheStats.bytes/1048576).toFixed(1)+' MiB | cache hits: '+this.cacheStats.hits+'/'+this.cacheStats.files);
      if(this.streamError)lines.push('PCM error: '+this.streamError);
      if(t?.pcm)lines.push('PCM: '+t.pcm.mode+' | '+(t.pcm.pcmBytes/1048576).toFixed(1)+' MiB resident | missing frames: '+(t.pcm.missingSourceFrames??0)+' | delayed starts: '+(t.pcm.delayedStarts??0));
      if(this.outputProbeStatus){const o=this.outputProbeStatus;lines.push('Output probe: max callback gap '+o.maxWallGapMs+' ms | >100ms '+o.gapsOver100Ms+' | frame discontinuities '+o.frameDiscontinuities);}
      if(t?.pcm?.mode==='resident')lines.push('Complete files: '+t.pcm.residentFiles+' | pending: '+t.pcm.pendingFiles+' | delayed start blocks: '+t.pcm.delayedStarts+' | read errors: '+t.pcm.readErrors);
      if(i)lines.push('—— Last hidden interval ——','Hidden: '+((i.show-i.hide)/1000).toFixed(1)+' s',i.result||'Waiting for fresh worklet report…');
      this.debugText.textContent=lines.join('\n');
    }
    // Prepare the entire library without opening or resuming a real-time
    // AudioContext. The trusted playback gesture is still required to play.
    async preload(){
      this.button.disabled=true;this.loading.hidden=false;
      try{
        const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
        if(!Offline)throw Error('Web Audio unavailable');
        const decoder=new Offline(2,1,48000);
        const [manifest,hrtf,ir]=await Promise.all([
          file('./audio/manifest.json',{cache:'no-cache'}).then(r=>r.json()),file('./audio/ku100.json').then(r=>r.json()),
          file(CFG.irPath).then(r=>r.arrayBuffer()).then(b=>decoder.decodeAudioData(b))
        ]);
        this.hrtf=hrtf;this.ir=ir;
        this.assets=['long','short'].flatMap(kind=>manifest[kind].map(url=>({kind,url})));
        if(this.streamEnabled){
          try{
            const revisions=await file('./audio/pcm-revisions.json',{cache:'no-cache'}).then(r=>r.json()).catch(()=>({}));
            await this.cacheAssets(decoder,revisions);
          }catch(e){
            this.streamError=String(e);this.streamEnabled=false;this.cacheStats=null;
            this.assets=['long','short'].flatMap(kind=>manifest[kind].map(url=>({kind,url})));
          }
        }
        if(!this.streamEnabled)await this.decodeAssets(decoder);
        // Prebuild the likely layout without opening a realtime context.
        // A browser that selects a different quantum rebuilds only the bank,
        // never re-decodes audio or uses an incompatible filter bank.
        const AC=window.AudioContext||window.webkitAudioContext;
        this.bankBlock=this.buffered?renderingOptions().renderSizeHint:this.independentBlock||(AC&&'renderQuantumSize' in AC.prototype?renderingOptions().renderSizeHint:128);
        this.progress.removeAttribute('value');
        this.bank=await this.buildBank(48000,decoder,message=>{
          this.loading.querySelector('span').textContent=message;
        },this.bankBlock);
        this.ready=true;this.button.disabled=this.busy;
      }catch(e){
        this.assets=[];this.bank=null;
        console.error(e);this.report('Audio loading failed. Reload to retry.');
      }finally{this.loading.hidden=true;this.renderDiagnostics();}
    }
    async cacheAssets(decoder,revisions){
      const db=await SatellitePCMStore.open(),result=[];
      this.progress.max=this.assets.length||1;this.progress.value=0;
      let bytes=0,hits=0;
      try{
        for(const asset of this.assets){
          const meta=await SatellitePCMStore.prepare(db,asset,revisions[asset.url],decoder,url=>file(url,{cache:'no-cache'}));
          result.push(meta);bytes+=meta.length*4;if(meta.hit)hits++;
          this.progress.value=result.length;
          this.loading.querySelector('span').textContent='Caching audio… '+result.length+' / '+this.assets.length;
          await pause();
        }
        await SatellitePCMStore.prune(db,new Set(result.map(a=>a.id))).catch(e=>console.warn('PCM cache cleanup:',e));
        this.assets=result;this.cacheStats={files:result.length,hits,bytes};
      }finally{db.close();}
    }
    async connectReader(){
      const channel=new MessageChannel(),worker=new Worker(this.residentMode?'./background-pcm-resident-reader.js?v=1':'./background-pcm-reader.js?v=1',{type:'module'});
      this.reader=worker;
      let timeout;
      try{
        await new Promise((resolve,reject)=>{
          timeout=setTimeout(()=>reject(Error('PCM reader initialization timed out')),15000);
          worker.onmessage=({data:m})=>m.type==='ready'?resolve():reject(Error(m.message));
          worker.onerror=e=>reject(Error(e.message||'PCM reader failed'));
          worker.postMessage({type:'init',port:channel.port2},[channel.port2]);
        });
      }catch(e){channel.port1.close();worker.terminate();this.reader=null;throw e;}
      finally{clearTimeout(timeout);}
      worker.onerror=e=>{this.streamError=e.message||'PCM reader failed; reload or use debug memory mode';this.renderDiagnostics();};
      return channel.port1;
    }
    async sendStreamAssets(bank){
      if(this.residentMode&&!this.buffered){
        const port=await this.connectReader();
        this.sendControl({type:'assets-begin',bank,residentPort:port},[bank.buffer,port]);this.bank=null;
        for(const {kind,url,id,rate,length,chunk} of this.assets)this.sendControl({type:'asset',kind,asset:{url,id,rate,length,chunk}});
        return;
      }
      const port=await this.connectReader(),db=await SatellitePCMStore.open();
      // Only the realtime renderer pins all source heads. Idle producer
      // stages hold metadata only; read active windows on demand.
      const pinHeads=!this.buffered;
      // A bounded complete-file reserve lets the emergency render-thread
      // fallback keep sounding if Android freezes both dedicated workers.
      const reserve=new Set();let remaining=16*1048576;
      if(this.kind==='realtime')for(const kind of ['long','short']){
        let budget=remaining/(kind==='long'?2:1);
        for(const a of this.assets.filter(a=>a.kind===kind).sort((a,b)=>a.length-b.length)){
          const bytes=Math.max(0,a.length-a.chunk)*4;
          if(bytes<=budget){reserve.add(a.id);budget-=bytes;remaining-=bytes;}
        }
      }
      try{
        this.sendControl({type:'assets-begin',bank,streamPort:port,pinHeads},[bank.buffer,port]);this.bank=null;
        for(const {kind,url,id,rate,length,chunk} of this.assets){
          const head=pinHeads?await SatellitePCMStore.read(db,id,0):null;
          if(pinHeads&&(!(head instanceof Float32Array)||head.length!==Math.min(chunk,length)))throw Error('PCM cache missing: '+url);
          const tail=reserve.has(id)?[]:null;
          if(tail)for(let i=1;i<Math.ceil(length/chunk);i++){
            const pcm=await SatellitePCMStore.read(db,id,i);
            if(!(pcm instanceof Float32Array)||pcm.length!==Math.min(chunk,length-i*chunk))throw Error('PCM reserve missing: '+url);
            tail.push(pcm);
          }
          this.sendControl({type:'asset',kind,asset:{url,id,rate,length,chunk,head,reserve:tail}},[...(head?[head.buffer]:[]),...(tail??[]).map(x=>x.buffer)]);
        }
      }finally{db.close();}
    }
    async decodeAssets(decoder){
      const jobs=this.assets.filter(asset=>!asset.pcm?.byteLength);
      let cursor=0,done=0;
      this.progress.max=jobs.length||1;this.progress.value=0;
      const label=this.loading.querySelector('span');
      let failure;
      await Promise.all(Array.from({length:2},async()=>{
        while(!failure&&cursor<jobs.length){
          const asset=jobs[cursor++];
          try{
            const buffer=await decoder.decodeAudioData(await (await file(asset.url)).arrayBuffer());
            if(buffer.numberOfChannels!==1)throw Error('Expected mono: '+asset.url);
            // Store one transferable PCM copy, not both AudioBuffer and PCM.
            asset.rate=buffer.sampleRate;asset.pcm=buffer.getChannelData(0).slice();
            this.progress.value=++done;label.textContent='Loading audio… '+done+' / '+jobs.length;
            await pause();
          }catch(e){failure=e;}
        }
      }));
      if(failure)throw failure;
    }
    async buildBank(rate,context,progress=message=>this.report(message),block=128){
      const n=fftSize(rate,block),fft=new FFT(n),cols=360/AZ_STEP,bank=new Float32Array((R_STEPS+1)*cols*n*4);
      // Reuse the original KU100 minimum-phase HRTF generation, then sample
      // its impulse responses into a compact, interpolated frequency-domain bank.
      for(let r=0;r<=R_STEPS;r++){
        for(let a=0;a<cols;a++){
          const h=makeHrtf(context,this.hrtf,a*AZ_STEP,r/R_STEPS);
          for(let ch=0;ch<2;ch++){
            const data=h.getChannelData(ch),re=new Float32Array(n),im=new Float32Array(n);
            for(let i=0;i<Math.ceil(data.length*rate/48000);i++){
              const x=i*48000/rate,k=Math.floor(x),f=x-k;
              re[i]=((data[k]||0)*(1-f)+(data[k+1]||0)*f)*48000/rate;
            }
            // Unity impulse must remain unity at the centre at every sample rate.
            if(r===0){re.fill(0);re[0]=1;}
            fft.run(re,im);const off=(r*cols+a)*n*4+ch*n*2;
            bank.set(re,off);bank.set(im,off+n);
          }
        }
        progress('Preparing background audio… '+(r+1)+' / '+(R_STEPS+1));await pause();
      }
      return bank;
    }
    async prepareSplitReverb(){
      if(!this.wantSplitReverb||this.lateNode||!this.ir)return;
      let worker,node;
      try{
        await import('./background-buffered-reverb.js?v=2');
        const rate=this.ctx.sampleRate,chunk=8192,delayBlocks=4,split=chunk*delayBlocks;
        let impulse=this.ir;
        if(impulse.sampleRate!==rate){
          const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
          const context=new Offline(impulse.numberOfChannels,Math.ceil(impulse.duration*rate),rate);
          const source=context.createBufferSource();source.buffer=impulse;source.connect(context.destination);source.start();
          impulse=await context.startRendering();
        }
        if(impulse.length<=split)return;
        const channels=Array.from({length:impulse.numberOfChannels},(_,i)=>impulse.getChannelData(i));
        const scale=globalThis.SatelliteBufferedReverb.irScale(channels,rate);
        const early=this.ctx.createBuffer(channels.length,split,rate);
        const tail=channels.map((c,i)=>{
          const a=early.getChannelData(i);for(let j=0;j<split;j++)a[j]=c[j]*scale;
          const b=c.slice(split);for(let j=0;j<b.length;j++)b[j]*=scale;return b;
        });
        await this.ctx.audioWorklet.addModule('./background-late-reverb-player.js?v=2');
        node=new AudioWorkletNode(this.ctx,'satellite-late-reverb',{numberOfInputs:1,numberOfOutputs:1,
          outputChannelCount:[2],channelCount:2,channelCountMode:'explicit',
          processorOptions:{chunk,delayBlocks,capacity:12}});
        worker=new Worker('./background-late-reverb-worker.js?v=2',{type:'module'});
        const channel=new MessageChannel();
        node.port.postMessage({type:'attach',channel:channel.port1},[channel.port1]);
        let timer;
        try{await new Promise((resolve,reject)=>{
          timer=setTimeout(()=>reject(Error('Late reverb initialization timed out')),30000);
          worker.onmessage=({data:m})=>m.type==='ready'?resolve():reject(Error(m.message));
          worker.onerror=e=>reject(Error(e.message||'Late reverb initialization failed'));
          worker.postMessage({type:'init',rate,chunk,ir:tail,channel:channel.port2},[channel.port2,...tail.map(c=>c.buffer)]);
        });}finally{clearTimeout(timer);}
        this.lateNode=node;this.lateWorker=worker;this.earlyIR=early;this.splitError=null;
        const fail=message=>{
          this.splitError=message;this.wantSplitReverb=false;
          try{this.send?.disconnect(node);}catch{}node.disconnect();worker.terminate();
          this.lateNode=this.lateWorker=this.earlyIR=null;
          if(this.send)this.resetReverb();this.renderDiagnostics();
        };
        worker.onerror=e=>fail(e.message||'Late reverb worker failed');
        node.onprocessorerror=()=>fail('Late reverb worklet failed');
        node.port.onmessage=({data:m})=>{if(m.type==='late-status'){this.lateStatus=m;this.renderDiagnostics();}};
      }catch(e){node?.disconnect();worker?.terminate();this.splitError=e.message;this.wantSplitReverb=false;}
    }
    resetReverb(){
      if(this.buffered&&!this.motionBuffer)return; // Long buffer PCM already includes the reverb.
      if(this.lateNode){
        if(this.reverb){this.send.disconnect(this.reverb);this.reverb.disconnect();}
        this.reverb=this.ctx.createConvolver();this.reverb.normalize=false;this.reverb.buffer=this.earlyIR;
        this.send.connect(this.reverb).connect(this.mix);
        if(!this.lateConnected){this.send.connect(this.lateNode).connect(this.mix);this.lateConnected=true;}
        return;
      }
      if(!this.bypassReverb){super.resetReverb();return;}
      // Debug A/B only: preserve the wet signal's energy without running
      // ConvolverNode. Connect once; subsequent starts must not double it.
      if(this.reverb){this.send.disconnect(this.reverb);this.reverb.disconnect();this.reverb=null;}
      if(!this.directReverbSend){this.send.connect(this.mix);this.directReverbSend=true;}
    }
    sendControl(message,transfers=[]){(this.producer||this.worklet.port).postMessage(message,transfers);}
    async setupBackground(){
      const buffered=this.buffered,rate=this.ctx.sampleRate;
      await this.ctx.audioWorklet.addModule(buffered?'./background-buffered-player.js?v=4':'./background-processor.js?v=pcm-resident-1');
      const preferred=renderingOptions().renderSizeHint;
      const independent=!buffered&&this.independentBlock;
      const block=this.motionBuffer?selectBlock(1536,1536,rate):buffered?selectBlock(preferred,preferred,rate):independent||selectBlock(this.ctx.renderQuantumSize,this.renderSizeHint??preferred,rate);
      const bank=rate===48000&&this.bankBlock===block&&this.bank?.byteLength?this.bank:await this.buildBank(rate,this.ctx,undefined,block);
      const dsp=new URLSearchParams(location.search).get('dsp');
      const processorOptions={config:CFG,assetCount:this.assets.length,blockSize:block,staggered:Boolean(independent&&block>128),dsp:['js','reference','scalar'].includes(dsp)?dsp:'auto'};
      const chunk=this.motionBuffer?1536:8192,seconds=this.motionBuffer ? .256 : this.bufferSeconds,capacity=Math.max(2,Math.floor(this.motionBuffer?seconds*rate/chunk+.00001:Math.ceil(seconds*rate/chunk))),prefill=this.motionBuffer?Math.max(chunk,Math.floor(capacity*.8)*chunk):Math.ceil(this.bufferSeconds*.8*rate/chunk)*chunk;
      const node=new AudioWorkletNode(this.ctx,buffered?'satellite-buffered-player':'satellite-background',{
        numberOfInputs:0,numberOfOutputs:buffered&&!this.motionBuffer?1:2,outputChannelCount:buffered&&!this.motionBuffer?[2]:[2,2],
        processorOptions:buffered?{chunk,capacity,prefill,motion:this.motionBuffer}:processorOptions});
      this.worklet=node;
      let resolveReady,rejectReady;const ready=new Promise((r,j)=>{resolveReady=r;rejectReady=j;});ready.catch(()=>{});
      const timeout=setTimeout(()=>rejectReady(Error('Audio initialization timed out')),180000);
      const fail=message=>{clearTimeout(timeout);rejectReady(Error(message));this.report(message);this.active=false;this.finishRemap();clearInterval(this.syncTimer);this.producer?.terminate();this.reader?.terminate();if(this.output){const now=this.ctx.currentTime;this.output.gain.cancelScheduledValues(now);this.output.gain.setTargetAtTime(0,now,.025);}this.button.setAttribute('aria-pressed','false');this.onEngineFailure?.(message);this.renderDiagnostics();};
      node.onprocessorerror=()=>fail('Background audio processor failed. Reload to retry.');
      const receive=({data:m})=>{
        if(m.type==='ready'){clearTimeout(timeout);resolveReady();}
        else if(m.type==='error')fail(m.message);
        else if(m.type==='remap-done')this.finishRemap();
        else if(m.type==='telemetry')this.telemetry(m);
        else if(m.type==='motion-state'){this.motionTimeline?.push(m);}
        else if(m.type==='meters'){this.activeMeterIds=new Set(m.meters.map(x=>x[0]));for(const [id,value] of m.meters)this.meters.set(id,value);this.onMeters?.();}
        else if(m.type==='buffer-status'){
          this.bufferStatus=m;const i=this.pendingInterval;
          if(i&&this.buffered&&m.id===i.id){
            i.afterBuffer=m;
            if(i.beforeBuffer){
              const wall=(m.wall-i.beforeBuffer.wall)/1000,played=m.playedSeconds-i.beforeBuffer.playedSeconds;
              i.result='PCM consumed: '+played.toFixed(1)+' / '+wall.toFixed(1)+' s | Queue underruns: '+(m.underruns-i.beforeBuffer.underruns);
              if(i.hide-i.beforeBuffer.wall>2500||m.wall-i.show>2500)i.result+=' (boundary sample stale)';
            }else i.result='No pre-lock buffer sample.';
            this.pendingInterval=null;
          }
          this.renderDiagnostics();
        }
        else if(m.type==='pcm-status'){this.pcmStatus=m.pcm;this.renderDiagnostics();}
        else if(m.type==='producer-status'){this.producerStatus=m;this.renderDiagnostics();}
      };
      node.port.onmessage=receive;
      node.connect(this.mix,0,0);if(!buffered||this.motionBuffer)node.connect(this.send,1,0);
      try{
        if(buffered){
          // No SharedArrayBuffer or cross-origin isolation is necessary.
          const channel=new MessageChannel();
          const worker=new Worker('./background-buffered-worker.js?v=pcm-motion-2',{type:'module'});
          this.producer=worker;worker.onmessage=receive;worker.onerror=e=>fail(e.message||'Buffered audio worker failed. Reload to retry.');
          let ir=null;
          if(!this.bypassReverb&&!this.motionBuffer){
            let impulse=this.ir;
            if(impulse.sampleRate!==rate){
              const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
              const context=new Offline(impulse.numberOfChannels,Math.ceil(impulse.duration*rate),rate);
              const source=context.createBufferSource();source.buffer=impulse;source.connect(context.destination);source.start();
              impulse=await context.startRendering();
            }
            ir=Array.from({length:impulse.numberOfChannels},(_,i)=>impulse.getChannelData(i).slice());
          }
          node.port.postMessage({type:'attach',channel:channel.port1},[channel.port1]);
          worker.postMessage({type:'init',rate,chunk,capacity,processorOptions,channel:channel.port2,ir,motion:this.motionBuffer},[channel.port2,...(ir||[]).map(a=>a.buffer)]);
        }
        if(this.streamEnabled)await this.sendStreamAssets(bank);
        else {
        // Normally every asset is already decoded. A retry after a failed
        // transfer may need to restore the detached buffers.
        if(this.assets.some(asset=>!asset.pcm?.byteLength)){
          this.loading.hidden=false;
          const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
          await this.decodeAssets(new Offline(2,1,48000));
        }
        this.sendControl({type:'assets-begin',bank},[bank.buffer]);this.bank=null;
        for(const {kind,url,rate,pcm} of this.assets){
          const data=this.copyAssets?pcm.slice():pcm;
          this.sendControl({type:'asset',kind,asset:{url,rate,pcm:data}},[data.buffer]);
        }
        }
        this.sendControl({type:'assets-end'});
        await ready;if(!this.streamEnabled)this.assets=[];
      }finally{clearTimeout(timeout);this.loading.hidden=true;}
    }
    ensureBackground(){
      // A navigation can cancel playback while initialization is pending;
      // subsequent clicks must wait on the same initialization, not bypass it.
      if(this.setupPromise)return this.setupPromise;
      if(this.worklet)return Promise.resolve();
      const cleanup=()=>{this.worklet?.disconnect();this.worklet?.port.close();this.worklet=null;this.producer?.terminate();this.producer=null;this.reader?.terminate();this.reader=null;this.loading.hidden=true;};
      this.setupPromise=(async()=>{
        try{await this.setupBackground();}
        catch(e){
          cleanup();if(!this.streamEnabled)throw e;
          this.streamError=String(e);this.streamEnabled=false;
          this.assets=this.assets.map(({kind,url})=>({kind,url}));
          try{await this.setupBackground();}catch(error){cleanup();throw error;}
        }
      })().finally(()=>{this.setupPromise=null;});
      return this.setupPromise;
    }
    async setupOutputProbe(){
      if(!this.debug||new URLSearchParams(location.search).get('outputProbe')!=='1'||this.outputProbe)return;
      let node;
      try{
        await this.ctx.audioWorklet.addModule('./background-output-probe.js?v=1');
        node=new AudioWorkletNode(this.ctx,'satellite-output-probe',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]});
        node.port.onmessage=({data:m})=>{if(m.type==='output-probe'){this.outputProbeStatus=m;this.renderDiagnostics();}};
        this.volumeGain.connect(node);node.connect(this.ctx.destination);this.volumeGain.disconnect(this.ctx.destination);this.outputProbe=node;
      }catch(e){if(node){try{this.volumeGain.disconnect(node);}catch{}node.disconnect();}console.warn('Output probe unavailable:',e);}
    }
    async toggle({waitForPreload=false}={}){
      if(this.busy||(!this.ready&&!waitForPreload))return;
      if(this.active){this.stop();return;}
      const request=++this.startRequest,current=()=>request===this.startRequest;
      this.busy=true;this.button.disabled=true;
      try{
        if(navigator.audioSession)navigator.audioSession.type='playback';
        if(!this.ctx){
          const AC=window.AudioContext||window.webkitAudioContext;
          if(!AC)throw Error('Web Audio unavailable');
          // Audible latency is acceptable for a slowly evolving soundscape.
          // Request both a larger hardware/output buffer and a larger render
          // quantum. Older browsers can ignore the hint or reject the option.
          const requested=renderingOptions();
          if(this.buffered&&!new URLSearchParams(location.search).has('quantum'))requested.renderSizeHint=512;
          this.latencyHint=requested.latencyHint;this.renderSizeHint=requested.renderSizeHint;
          try{this.ctx=new AC({sampleRate:48000,...requested});}
          catch{
            // Some implementations accept only power-of-two quanta.
            this.renderSizeHint=Math.min(512,requested.renderSizeHint);
            try{this.ctx=new AC({sampleRate:48000,latencyHint:this.latencyHint,renderSizeHint:this.renderSizeHint});}
            catch{
              this.renderSizeHint=128;
              try{this.ctx=new AC({sampleRate:48000,latencyHint:this.latencyHint});}
              catch{this.latencyHint='playback';this.ctx=new AC({sampleRate:48000,latencyHint:'playback'});}
            }
          }
          this.ctx.onstatechange=()=>this.renderDiagnostics();
        }
        const resumed=this.ctx.resume();await resumed;
        if(!current())return;
        if(!this.ctx.audioWorklet)throw Error('AudioWorklet requires HTTPS (or localhost)');
        if(!this.ready)await this.preloadPromise;
        if(!current())return;
        if(!this.ready||this.ctx.state!=='running')throw Error('Audio unavailable');
        await this.prepareSplitReverb();
        if(!current())return;
        if(!this.output)this.setupGraph();
        await this.setupOutputProbe();
        await this.ensureBackground();
        if(!current())return;
        clearTimeout(this.stopTimer);
        if(this.hasPlayed)this.resetReverb();
        this.hasPlayed=true;this.active=true;this.button.setAttribute('aria-pressed','true');
        this.lastRecords=null;this.lastOrbitData=null;this.lastObserver=null;this.sentHeading=NaN;this.hiddenStart=null;this.pendingInterval=null;
        this.sync(true);this.sendControl({type:'visibility',visible:!document.hidden});
        const now=this.ctx.currentTime;this.output.gain.cancelScheduledValues(now);this.output.gain.setValueAtTime(1,now);
        if(this.debug)this.playbackBaseline=nativePlaybackStats(this.ctx);
        this.outputProbe?.port.postMessage({type:'reset'});this.outputProbeStatus=null;
        if(this.buffered){this.bufferStatus=null;this.producerStatus=null;}
        this.lateNode?.port.postMessage({type:'start'});
        const token=this.motionTimeline?(this.motionToken=(this.motionToken??0)+1):undefined;this.motionTimeline?.reset(token);this.sendControl({type:'start',token});
        this.syncTimer=setInterval(()=>this.sync(),50);
        this.report('');this.renderDiagnostics();
      }catch(e){
        if(current()){console.error(e);this.active=false;this.button.setAttribute('aria-pressed','false');this.report('Background audio: '+e.message);}
      }finally{if(current()){this.busy=false;this.button.disabled=!this.ready;}}
    }
    sync(force=false){
      if(!this.worklet||document.hidden&&!force)return;
      const records=this.getRecords(),obs=this.getObserver();
      if(records!==this.lastRecords&&records?.length){
        this.lastRecords=records;
        this.sendControl({type:'records-begin'});
        for(let i=0;i<records.length;i+=256){
          this.sendControl({type:'records-chunk',records:records.slice(i,i+256).map(r=>({id:r.id,orbit:this.orbit(r)}))});
        }
        this.sendControl({type:'records-end'});this.lastOrbitData=null;this.sentOrbitBlocks=null;
      }
      const blocks=this.getOrbitData?.();
      if(blocks&&blocks!==this.lastOrbitData){
        this.lastOrbitData=blocks;
        // Send only changes. Transfer new buffers (the radar keeps its own copy).
        const fresh=blocks.filter(b=>!this.sentOrbitBlocks?.includes(b)).map(b=>({...b,key:window.SatelliteOrbits.key(b),data:b.data.slice()}));
        this.sendControl({type:'orbit-data',keys:blocks.map(window.SatelliteOrbits.key),blocks:fresh,stats:this.getOrbitStats?.()},fresh.map(b=>b.data.buffer));
        this.sentOrbitBlocks=blocks;
      }
      if(obs&&obs!==this.lastObserver){this.lastObserver=obs;this.sendControl({type:'observer',observer:obs});}
      const h=this.heading(),f=this.displayFov(),pose=this.pose();
      // Send only changed poses; null explicitly restores the zenith mode.
      const changed=Boolean(pose)!==Boolean(this.sentPose)||Boolean(pose&&
        ['right','up','forward'].some(k=>pose[k].some((v,i)=>Math.abs(v-this.sentPose[k][i])>.0005)));
      if(force||changed||!Number.isFinite(this.sentHeading)||Math.abs(((h-this.sentHeading+180)%360+360)%360-180)>.05||f!==this.sentFov){
        this.sentHeading=h;this.sentFov=f;this.sentPose=pose;this.sendControl({type:'control',heading:h,fov:f,pose});
      }
    }
    visibility(){
      if(!this.active||!this.worklet)return;
      if(document.hidden){
        this.hiddenStart={hide:Date.now(),before:this.lastTelemetry,beforeBuffer:this.bufferStatus};
        // Stop sensors in the background but retain the same realtime engine.
        if(this.onRealtimeBackground){this.onRealtimeBackground();this.sync(true);}
        this.sendControl({type:'visibility',visible:false});
      }else{
        this.sendControl({type:'visibility',visible:true});this.sync(true);
        if(this.hiddenStart){
          const item={...this.hiddenStart,show:Date.now(),context:this.ctx.state,id:++this.snapshotId};
          this.hiddenStart=null;this.intervals.push(item);this.pendingInterval=item;
          this.sendControl({type:'snapshot',id:item.id});
          if(this.buffered)this.worklet.port.postMessage({type:'snapshot',id:item.id});
          setTimeout(()=>{if(this.pendingInterval===item){item.result='No fresh worklet response (possible interruption)';this.renderDiagnostics();}},4000);
        }
      }
      this.renderDiagnostics();
    }
    telemetry(t){
      this.lastTelemetry=t;
      if(!this.buffered){this.activeMeterIds=new Set(t.meters.map(x=>x[0]));for(const [id,value] of t.meters)this.meters.set(id,value);}
      const i=this.pendingInterval;
      if(i&&t.id===i.id){
        i.after=t;
        if(this.buffered){this.renderDiagnostics();return;}
        if(i.before){const wall=(t.wall-i.before.wall)/1000,audio=t.seconds-i.before.seconds,events=t.events-i.before.events,updates=t.positionUpdates-i.before.positionUpdates,sgp4=t.propagations-i.before.propagations;
          i.result='Audio '+audio.toFixed(1)+' / '+wall.toFixed(1)+' s ('+(wall>0?Math.round(audio/wall*100):0)+'%)\nNew sources: '+events+' | Updates: '+updates+'\nSGP4 calculations: '+sgp4+' | Gaps: '+(t.gaps-i.before.gaps);
          if(i.hide-i.before.wall>2500||t.wall-i.show>2500)i.result+='\nBoundary sample stale; interpretation uncertain.';
        }else i.result='No pre-lock sample; start and wait before locking.';
        this.pendingInterval=null;
      }
      this.renderDiagnostics();
    }
    remap(){
      if(!this.active||!this.worklet||this.remapResolve)return Promise.resolve();
      return new Promise(resolve=>{
        this.remapResolve=resolve;
        // Stop/error also releases the waiting UI; no audio or asset reload.
        this.remapTimer=setTimeout(()=>this.finishRemap(),this.buffered?(this.bufferSeconds+5)*1000:3000);
        this.sendControl({type:'remap'});
      });
    }
    finishRemap(){
      clearTimeout(this.remapTimer);this.remapTimer=null;
      const resolve=this.remapResolve;this.remapResolve=null;resolve?.();
    }
    stop(){
      this.finishRemap();
      this.active=false;clearInterval(this.syncTimer);this.syncTimer=null;this.button.setAttribute('aria-pressed','false');
      if(!this.worklet||!this.output)return;
      const now=this.ctx.currentTime;this.output.gain.cancelScheduledValues(now);this.output.gain.setTargetAtTime(0,now,.025);
      clearTimeout(this.stopTimer);this.stopTimer=setTimeout(()=>{if(!this.active){this.sendControl({type:'stop'});this.lateNode?.port.postMessage({type:'stop'});}},150);
    }
    playbackVisualState(){
      if(!this.active||!this.motionBuffer||!this.motionTimeline||!this.ctx)return null;
      const state=this.motionTimeline.at(SatelliteMotionSync.outputTime(this.ctx));
      if(state&&state!==this.lastMotionVisual){
        this.activeMeterIds=new Set(state.meters.map(x=>x[0]));
        for(const [id,value] of state.meters)this.meters.set(id,value);
        this.lastMotionVisual=state;
      }
      return state;
    }
    updateMeters(time){
      const active=this.activeMeterIds||new Set();
      const dt=this.meterTime==null?1/60:Math.min(1,Math.max(0,(time-this.meterTime)/1000));this.meterTime=time;
      for(const [id,value] of this.meters)if(!this.active||!active.has(id)){const n=value*Math.exp(-dt/4);if(n<.001)this.meters.delete(id);else this.meters.set(id,n);}
    }
  }
  window.SatelliteBackgroundSound=SatelliteBackgroundSound;
})();
