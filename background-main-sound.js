/* Experimental background engine. The original sound.js remains intact as the
   reference implementation and provides the original decoding/graph/HRTF math. */
import './background-pcm-store.js?v=1';
(() => {
  'use strict';
  const Base=window.SatelliteSound;
  const CFG=window.SatelliteSoundConfig;
  const {FFT,AZ_STEP,R_STEPS,fftSize}=window.SatelliteDSP;
  const {makeHrtf}=window.SatelliteSoundMath;
  const pause=()=>new Promise(r=>setTimeout(r,0));
  const file=async (url,options)=>{const r=await fetch(url,options);if(!r.ok)throw Error(url+' HTTP '+r.status);return r;};
  class SatelliteMainSound extends Base {
    constructor(options){
      super(options);
      this.getOrbitData=options.getOrbitData;this.getRecords=options.getRecords;this.getObserver=options.getObserver;this.pose=options.pose??(()=>null);
      this.lastRecords=null;this.lastOrbitData=null;this.lastObserver=null;this.sentHeading=NaN;this.hiddenStart=null;
      this.intervals=[];this.syncTimer=null;this.lastTelemetry=null;this.snapshotId=0;
      this.pendingInterval=null;
      const query=new URLSearchParams(location.search);
      this.debug=query.get('debug')==='1';this.streamEnabled=!(this.debug&&query.get('pcm')==='memory');this.cacheStats=null;this.residentMode=!(this.debug&&query.get('pcm')==='stream');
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
      button.onclick=async()=>{const data=JSON.stringify({userAgent:navigator.userAgent,sampleRate:this.ctx?.sampleRate,session:navigator.audioSession?.type,pcmCache:this.cacheStats,pcmError:this.streamError,pcmMode:this.streamEnabled?(this.residentMode?'resident':'stream'):'memory',last:this.lastTelemetry,intervals:this.intervals},null,2);try{await navigator.clipboard.writeText(data);button.textContent='Copied';}catch{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'application/json'}));a.download='satellitone-background-test.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}};
      panel.append(button);document.body.append(panel);this.renderDiagnostics();
    }
    renderDiagnostics(){
      if(!this.debugText)return;
      const t=this.lastTelemetry,i=this.intervals.at(-1);
      const lines=['Context: '+(this.ctx?.state||'not started'),'AudioSession: '+(navigator.audioSession?.type||'unavailable')];
      if(t)lines.push('Audio: '+t.seconds.toFixed(1)+' s | Sources: '+t.events,'50ms updates: '+t.positionUpdates,'SGP4: '+t.propagations+' | Precomputed: '+(t.predictions||0)+' | Catalog: '+t.catalog,'Voices: '+t.voices+' | Sweep: '+t.passMs+' ms','DSP: '+(t.dsp==='wasm'?'WASM DSP':'JavaScript DSP'),'Voice pool: '+(t.voicePool??'-')+' | Extra voice allocations: '+(t.voiceAllocations??'-'),'Max process gap: '+t.maxGap+' ms | >500ms: '+t.gaps);
      if(this.cacheStats)lines.push('PCM cache: '+this.cacheStats.hits+' hits / '+this.cacheStats.files+' files | '+(this.cacheStats.bytes/1048576).toFixed(1)+' MiB on disk');
      if(this.streamError)lines.push('PCM cache/reader: '+this.streamError);
      if(t?.pcm)lines.push('PCM: '+t.pcm.mode+' | '+(t.pcm.pcmBytes/1048576).toFixed(1)+' MiB resident'+(t.pcm.mode!=='memory'?' | peak '+(t.pcm.peakPcmBytes/1048576).toFixed(1)+' MiB | missing frames '+t.pcm.missingSourceFrames+' | read errors '+t.pcm.readErrors:''));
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
            // PR previews are built by the trusted main generator. Older
            // previews have no revision sidecar; hash the fetched files there.
            const revisions=await file('./audio/pcm-revisions.json',{cache:'no-cache'}).then(r=>r.json()).catch(()=>({}));
            await this.cacheAssets(decoder,revisions);
          }
          catch(e){
            // Storage is not guaranteed in private/embedded browsers or
            // under quota pressure. Preserve the main playback path.
            this.streamError=String(e);this.streamEnabled=false;this.cacheStats=null;
            this.assets=['long','short'].flatMap(kind=>manifest[kind].map(url=>({kind,url})));
            console.warn('PCM cache unavailable; using memory:',e);
          }
        }
        if(!this.streamEnabled)await this.decodeAssets(decoder);
        // Precompute the expected 48 kHz filter bank as well. A device that
        // chooses another rate can rebuild only the bank after the gesture.
        this.progress.removeAttribute('value');
        this.bank=await this.buildBank(48000,decoder,message=>{
          this.loading.querySelector('span').textContent=message;
        });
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
    async sendStreamAssets(node,bank){
      if(this.residentMode){
        const port=await this.connectReader();
        node.port.postMessage({type:'assets-begin',bank,residentPort:port},[bank.buffer,port]);this.bank=null;
        for(const {kind,url,id,rate,length,chunk} of this.assets)node.port.postMessage({type:'asset',kind,asset:{url,id,rate,length,chunk}});
        return;
      }
      const db=await SatellitePCMStore.open();
      let port;this.loading.hidden=false;
      try{
        port=await this.connectReader();
        node.port.postMessage({type:'assets-begin',bank,streamPort:port},[bank.buffer,port]);this.bank=null;
        this.progress.max=this.assets.length||1;this.progress.value=0;
        for(const {kind,url,id,rate,length,chunk} of this.assets){
          const head=await SatellitePCMStore.read(db,id,0);
          if(!(head instanceof Float32Array)||head.length!==Math.min(chunk,length))throw Error('PCM cache missing: '+url);
          node.port.postMessage({type:'asset',kind,asset:{url,id,rate,length,chunk,head}},[head.buffer]);
          this.loading.querySelector('span').textContent='Preparing audio… '+(++this.progress.value)+' / '+this.assets.length;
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
    async buildBank(rate,context,progress=message=>this.report(message)){
      const n=fftSize(rate),fft=new FFT(n),cols=360/AZ_STEP,bank=new Float32Array((R_STEPS+1)*cols*n*4);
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
    async setupBackground(){
      await this.ctx.audioWorklet.addModule('./background-main-processor.js?v=pcm-resident-1');
      const rate=this.ctx.sampleRate;
      const bank=rate===48000&&this.bank?.byteLength?this.bank:await this.buildBank(rate,this.ctx);
      const node=new AudioWorkletNode(this.ctx,'satellite-main-background',{numberOfInputs:0,numberOfOutputs:2,outputChannelCount:[2,2],processorOptions:{config:CFG,assetCount:this.assets.length,dsp:new URLSearchParams(location.search).get('dsp')==='js'?'js':'auto'}});
      this.worklet=node;
      node.onprocessorerror=()=>{this.reader?.terminate();this.reader=null;this.report('Background audio processor failed. Reload to retry.');this.active=false;this.finishRemap();clearInterval(this.syncTimer);this.button.setAttribute('aria-pressed','false');this.renderDiagnostics();};
      let resolveReady,rejectReady;const ready=new Promise((r,j)=>{resolveReady=r;rejectReady=j;});
      ready.catch(()=>{});
      const timeout=setTimeout(()=>rejectReady(Error('AudioWorklet initialization timed out')),180000);
      node.port.onmessage=({data:m})=>{
        if(m.type==='ready'){clearTimeout(timeout);resolveReady();}
        else if(m.type==='error'){clearTimeout(timeout);rejectReady(Error(m.message));this.report(m.message);}
        else if(m.type==='remap-done')this.finishRemap();
        else if(m.type==='telemetry')this.telemetry(m);
        else if(m.type==='meters'){this.activeMeterIds=new Set(m.meters.map(x=>x[0]));for(const [id,value] of m.meters)this.meters.set(id,value);}
      };
      node.connect(this.mix,0,0);node.connect(this.send,1,0);
      try{
        if(this.streamEnabled){
          await this.sendStreamAssets(node,bank);
        }else{
          // Normally every asset is already decoded. A retry after a failed
          // worklet transfer may need to restore the detached buffers.
          if(this.assets.some(asset=>!asset.pcm?.byteLength)){
            this.loading.hidden=false;
            const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
            await this.decodeAssets(new Offline(2,1,48000));
          }
          node.port.postMessage({type:'assets-begin',bank},[bank.buffer]);
          this.bank=null;
          for(const {kind,url,rate,pcm} of this.assets){
            node.port.postMessage({type:'asset',kind,asset:{url,rate,pcm}},[pcm.buffer]);
          }
        }
        node.port.postMessage({type:'assets-end'});
        await ready;
        // The worklet now owns the PCM. Drop detached references.
        if(!this.streamEnabled)this.assets=[];
      }finally{clearTimeout(timeout);this.loading.hidden=true;}
    }
    ensureBackground(){
      // A navigation can cancel playback while initialization is pending;
      // subsequent clicks must wait on the same initialization, not bypass it.
      if(this.setupPromise)return this.setupPromise;
      if(this.worklet)return Promise.resolve();
      const cleanup=()=>{
        this.worklet?.disconnect();this.worklet?.port.close();this.worklet=null;
        this.reader?.terminate();this.reader=null;this.loading.hidden=true;
      };
      this.setupPromise=(async()=>{
        try{await this.setupBackground();}
        catch(e){
          cleanup();
          if(!this.streamEnabled)throw e;
          this.streamError=String(e);this.streamEnabled=false;
          console.warn('PCM streaming unavailable; using memory:',e);
          this.assets=this.assets.map(({kind,url})=>({kind,url}));
          try{await this.setupBackground();}
          catch(error){cleanup();throw error;}
        }
      })().catch(e=>{throw Error(e.message+' (retry or reload)');}).finally(()=>{this.setupPromise=null;});
      return this.setupPromise;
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
          this.ctx=new AC({sampleRate:48000});
          this.ctx.onstatechange=()=>this.renderDiagnostics();
        }
        const resumed=this.ctx.resume();await resumed;
        if(!current())return;
        if(!this.ctx.audioWorklet)throw Error('AudioWorklet requires HTTPS (or localhost)');
        if(!this.ready)await this.preloadPromise;
        if(!current())return;
        if(!this.ready||this.ctx.state!=='running')throw Error('Audio unavailable');
        if(!this.output)this.setupGraph();
        await this.ensureBackground();
        if(!current())return;
        clearTimeout(this.stopTimer);
        if(this.hasPlayed)this.resetReverb();
        this.hasPlayed=true;this.active=true;this.button.setAttribute('aria-pressed','true');
        this.lastRecords=null;this.lastOrbitData=null;this.lastObserver=null;this.sentHeading=NaN;this.hiddenStart=null;this.pendingInterval=null;
        this.sync(true);this.worklet.port.postMessage({type:'visibility',visible:!document.hidden});
        const now=this.ctx.currentTime;this.output.gain.cancelScheduledValues(now);this.output.gain.setValueAtTime(1,now);
        this.worklet.port.postMessage({type:'start'});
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
        this.worklet.port.postMessage({type:'records-begin'});
        for(let i=0;i<records.length;i+=256){
          this.worklet.port.postMessage({type:'records-chunk',records:records.slice(i,i+256).map(r=>({id:r.id,satrec:r.satrec,orbit:this.orbit(r)}))});
        }
        this.worklet.port.postMessage({type:'records-end'});this.lastOrbitData=null;this.sentOrbitBlocks=null;
      }
      const source=this.getOrbitData?.();
      const blocks=source===this.mainOrbitSource?this.mainOrbitBlocks:source?.filter(b=>!b.key||b.key.startsWith('server:'));
      this.mainOrbitSource=source;this.mainOrbitBlocks=blocks;
      if(blocks&&blocks!==this.lastOrbitData){
        this.lastOrbitData=blocks;
        // Send only changes. Transfer new buffers (the radar keeps its own copy).
        const fresh=blocks.filter(b=>!this.sentOrbitBlocks?.includes(b)).map(b=>({start:b.start,data:b.data.slice()}));
        this.worklet.port.postMessage({type:'orbit-data',starts:blocks.map(b=>b.start),blocks:fresh},fresh.map(b=>b.data.buffer));
        this.sentOrbitBlocks=blocks;
      }
      if(obs&&obs!==this.lastObserver){this.lastObserver=obs;this.worklet.port.postMessage({type:'observer',observer:obs});}
      const h=this.heading(),f=this.displayFov(),pose=this.pose();
      // Send only changed poses; null explicitly restores the zenith mode.
      const changed=Boolean(pose)!==Boolean(this.sentPose)||Boolean(pose&&
        ['right','up','forward'].some(k=>pose[k].some((v,i)=>Math.abs(v-this.sentPose[k][i])>.0005)));
      if(force||changed||!Number.isFinite(this.sentHeading)||Math.abs(((h-this.sentHeading+180)%360+360)%360-180)>.05||f!==this.sentFov){
        this.sentHeading=h;this.sentFov=f;this.sentPose=pose;this.worklet.port.postMessage({type:'control',heading:h,fov:f,pose});
      }
    }
    visibility(){
      if(!this.active||!this.worklet)return;
      if(document.hidden){
        this.hiddenStart={hide:Date.now(),before:this.lastTelemetry};
        this.worklet.port.postMessage({type:'visibility',visible:false});
      }else{
        this.worklet.port.postMessage({type:'visibility',visible:true});this.sync(true);
        if(this.hiddenStart){
          const item={...this.hiddenStart,show:Date.now(),context:this.ctx.state,id:++this.snapshotId};
          this.hiddenStart=null;this.intervals.push(item);this.pendingInterval=item;
          this.worklet.port.postMessage({type:'snapshot',id:item.id});
          setTimeout(()=>{if(this.pendingInterval===item){item.result='No fresh worklet response (possible interruption)';this.renderDiagnostics();}},4000);
        }
      }
      this.renderDiagnostics();
    }
    telemetry(t){
      this.lastTelemetry=t;
      this.activeMeterIds=new Set(t.meters.map(x=>x[0]));for(const [id,value] of t.meters)this.meters.set(id,value);
      const i=this.pendingInterval;
      if(i&&t.id===i.id){
        i.after=t;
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
        this.remapTimer=setTimeout(()=>this.finishRemap(),3000);
        this.worklet.port.postMessage({type:'remap'});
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
      clearTimeout(this.stopTimer);this.stopTimer=setTimeout(()=>{if(!this.active)this.worklet.port.postMessage({type:'stop'});},150);
    }
    updateMeters(time){
      const active=this.activeMeterIds||new Set();
      const dt=this.meterTime==null?1/60:Math.min(1,Math.max(0,(time-this.meterTime)/1000));this.meterTime=time;
      for(const [id,value] of this.meters)if(!this.active||!active.has(id)){const n=value*Math.exp(-dt/4);if(n<.001)this.meters.delete(id);else this.meters.set(id,n);}
    }
  }
  window.SatelliteMainSound=SatelliteMainSound;
})();
