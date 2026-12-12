/* Render-thread PCM window cache. No storage access, promises or waiting.
   Realtime pins chunk zero; buffered producers load it on demand. Windows are the union of
   the active/repeating/retiring playback heads, not whole decoded files. */
(function(g){
  'use strict';
  const aheadSeconds=4,behindSeconds=.25,startSeconds=2,recoverySeconds=.01;
  const ramp=t=>.5-.5*Math.cos(Math.PI*Math.min(1,t));
  const random=(lo,hi)=>lo+(hi-lo)*Math.random();
  class PCMStream{
    constructor(port,rate,{pinHeads=true,producer=false}={}){
      this.port=port;this.rate=rate;this.pinHeads=pinHeads;this.producer=producer;this.delayedStarts=0;this.reserveBytes=0;this.assets=new Map();this.wanted=new Map();this.pending=new Map();
      this.bytes=0;this.peak=0;this.received=0;this.errors=0;this.missingFrames=0;this.maxPending=0;this.stallEvents=0;this.stalledBlocks=0;this.scratch=new Float64Array(1664);
      this.lastPlan='';this.nextRefresh=0;this.waiting=false;this.latestPlan=null;this.port.onmessage=({data:m})=>this.receive(m);
    }
    add(asset){
      asset.chunks=[];if(asset.head)asset.chunks[0]=asset.head;delete asset.head;
      if(asset.reserve){for(let i=0;i<asset.reserve.length;i++){asset.chunks[i+1]=asset.reserve[i];this.reserveBytes+=asset.reserve[i].byteLength;}asset.resident=true;delete asset.reserve;}
      this.assets.set(asset.id,asset);for(const chunk of asset.chunks)if(chunk)this.bytes+=chunk.byteLength;this.peak=Math.max(this.peak,this.bytes);
    }
    flush(){
      if(this.waiting||!this.latestPlan)return;
      const jobs=this.latestPlan;this.latestPlan=null;this.waiting=true;this.port.postMessage({type:'plan',jobs});
    }
    receive(m){
      if(m.type==='plan-ack'){this.waiting=false;this.flush();return;}
      const a=this.assets.get(m.id),k=m.id+'\n'+m.index;
      if(!a||!this.wanted.has(k))return; // stale reads after movement/stop
      if(m.type==='read-error'){this.errors++;return;}
      if(m.type!=='chunk'||!(m.pcm instanceof Float32Array))return;
      if(m.index<0||m.index*a.chunk>=a.length||m.pcm.length!==Math.min(a.chunk,a.length-m.index*a.chunk)){this.errors++;return;}
      if(!a.chunks[m.index]){a.chunks[m.index]=m.pcm;this.bytes+=m.pcm.byteLength;this.received++;this.peak=Math.max(this.peak,this.bytes);}
      this.pending.delete(k);this.onData?.();
    }
    refresh(voices,retiring,frame){
      const next=new Map();
      const range=(a,position,end,lead=0,playPosition=position)=>{
        if(a.resident)return;
        const first=Math.max(this.pinHeads?1:0,Math.floor(position/a.chunk)),last=Math.min(Math.ceil(a.length/a.chunk)-1,Math.floor(end/a.chunk));
        for(let index=first;index<=last;index++){
          const key=a.id+'\n'+index,deadline=lead+Math.max(0,index*a.chunk-playPosition)/a.rate;
          if(!next.has(key)||deadline<next.get(key).deadline)next.set(key,{id:a.id,index,deadline});
        }
      };
      const visit=v=>{
        const a=v.asset;if(!a?.chunks)return;
        const step=a.rate/this.rate,ahead=a.rate*aheadSeconds,behind=a.rate*behindSeconds;
        for(const source of v.sources){
          const pos=Math.max(0,(frame-source)*step);
          if(pos<a.length)range(a,Math.max(0,pos-behind),pos+ahead+1,0,pos);
        }
        if(!v.retired&&v.next-frame<=aheadSeconds*this.rate){
          const lead=Math.max(0,(v.next-frame)*step);
          range(a,0,Math.max(a.chunk,ahead-lead)+1,lead/a.rate);
        }
      };
      for(const v of voices)visit(v);
      for(const v of retiring)visit(v);
      for(const [k,j] of this.wanted)if(!next.has(k)){
        const a=this.assets.get(j.id),pcm=a.chunks[j.index];
        if(pcm){this.bytes-=pcm.byteLength;delete a.chunks[j.index];}
        this.pending.delete(k);
      }
      this.wanted=next;
      const jobs=[];
      for(const [k,j] of next){
        if(this.assets.get(j.id).chunks[j.index])continue;
        const clock=this.producer?Date.now():frame,interval=this.producer?1000:this.rate;
        const last=this.pending.get(k),retry=last!==undefined&&clock-last>=interval;
        if(last===undefined||retry)this.pending.set(k,clock);
        jobs.push(retry?{...j,retry:true}:j);
      }
      this.maxPending=Math.max(this.maxPending,jobs.length);
      jobs.sort((a,b)=>a.deadline-b.deadline);
      const signature=jobs.map(j=>j.id+'\n'+j.index).join('\t');
      if(signature!==this.lastPlan||jobs.some(j=>j.retry)){
        this.lastPlan=signature;this.latestPlan=jobs;this.flush();
      }
    }
    // Verify a whole render block before touching source samples. The clocks
    // are deliberately separate: the audio callback never waits for storage.
    hasRange(a,first,last){
      first=Math.max(0,Math.floor(first));last=Math.min(a.length-1,Math.ceil(last));
      if(first>last)return true;
      for(let i=Math.floor(first/a.chunk);i<=Math.floor(last/a.chunk);i++)if(!a.chunks[i])return false;
      return true;
    }
    readyToStart(a,frames){
      return this.hasRange(a,0,Math.max(this.producer?0:a.rate*startSeconds-1,(frames-1)*a.rate/this.rate));
    }
    renderPCM(v,base,frames,fadeFrames,renderer){
      const a=v.asset,step=a.rate/this.rate,len=a.length,end=base+frames;
      if(this.scratch.length<frames)this.scratch=new Float64Array(frames);
      const out=this.scratch;out.fill(0,0,frames);
      // Expired sources do not require cache reads. Preserve reverse-order
      // accumulation and the exact original interpolation/envelopes.
      for(let j=v.sources.length-1;j>=0;j--){
        if((base-v.sources[j])*step>=len){
          for(let k=j+1;k<v.sources.length;k++)v.sources[k-1]=v.sources[k];
          v.sources.length--;
        }
      }
      const fade=Math.max(1,Math.round(this.rate*recoverySeconds));
      let ready=true;
      for(const source of v.sources){
        if(!this.hasRange(a,(Math.max(base,source)-source)*step,(end-1-source)*step)){ready=false;break;}
      }
      if(!ready){
        // Pause only the affected voice; never skip unread samples. Preserve
        // source and repeat spacing while the reader catches up.
        this.missingFrames+=frames;this.stalledBlocks++;
        if(!v.streamStalled){v.streamStalled=true;v.streamRecovering=false;v.streamFadeAt=0;v.streamFadeFrom=v.streamLast;this.stallEvents++;}
        for(let j=0;j<v.sources.length;j++)v.sources[j]+=frames;
        if(Number.isFinite(v.next))v.next+=frames;
        for(let i=0;i<frames;i++){
          const w=ramp(v.streamFadeAt/fade);out[i]=v.streamFadeFrom*(1-w);
          v.streamFadeAt=Math.min(fade,v.streamFadeAt+1);v.streamGain=1-w;
        }
        v.streamLast=out[frames-1];return out;
      }
      // Do not start a new occurrence until at least two seconds (or the
      // whole short file) is available. Existing occurrences keep playing.
      if(!v.retired&&v.next<end){
        if(!this.readyToStart(a,frames)){this.delayedStarts++;v.next=end;}
        else while(v.next<end){
          const f=Math.max(base,v.next);v.sources.push(f);v.firstPending=false;renderer.events++;
          if(renderer.firstSound===null||f<renderer.firstSound)renderer.firstSound=f;
          const d=len/step,cfg=renderer.cfg;
          v.next=f+Math.max(1,Math.round(v.kind==='long'?d*random(cfg.longRepeatMin,cfg.longRepeatMax):d+random(cfg.shortGapMin,cfg.shortGapMax)*this.rate));
        }
      }
      for(let j=v.sources.length-1;j>=0;j--){
        const source=v.sources[j],start=Math.max(base,source),stop=Math.min(end,source+Math.ceil(len/step));
        if(start>=stop)continue;
        if(step===1){
          // Tight contiguous-chunk loops: no per-sample index division,
          // chunk lookup, cache-miss checks or interpolation.
          let f=start,age=f-source;
          while(f<stop){
            const index=Math.floor(age/a.chunk),c=a.chunks[index],offset=age-index*a.chunk;
            const count=Math.min(stop-f,c.length-offset);
            for(let i=0;i<count;i++){
              const t=age+i,env=Math.min(1,Math.max(0,Math.min(t,len-t)/fadeFrames));
              out[f-base+i]+=c[offset+i]*env;
            }
            f+=count;age+=count;
          }
        }else{
          for(let f=start;f<stop;f++){
            const age=f-source,pos=age*step,k=Math.floor(pos),t=pos-k;
            const x=sample(a,k),y=t===0?0:sample(a,k+1);
            const env=Math.min(1,Math.max(0,Math.min(age,(len-pos)/step)/fadeFrames));
            out[f-base]+=(x*(1-t)+y*t)*env;
          }
        }
      }
      for(let j=v.sources.length-1;j>=0;j--){
        if((end-1-v.sources[j])*step>=len){
          for(let k=j+1;k<v.sources.length;k++)v.sources[k-1]=v.sources[k];
          v.sources.length--;
        }
      }
      // Recovery can occur before fade-out completes. Crossfade from the
      // last actual emitted sample rather than jumping abruptly to zero.
      if(v.streamStalled){v.streamStalled=false;v.streamRecovering=true;v.streamFadeAt=0;v.streamFadeFrom=v.streamLast;}
      if(v.streamRecovering){
        for(let i=0;i<frames;i++){
          const w=ramp(v.streamFadeAt/fade);out[i]=v.streamFadeFrom*(1-w)+out[i]*w;
          v.streamFadeAt=Math.min(fade,v.streamFadeAt+1);v.streamGain=w;
        }
        if(v.streamFadeAt===fade){v.streamRecovering=false;v.streamGain=1;}
      }
      v.streamLast=out[frames-1];return out;
    }
    // The producer may run much faster than the audio clock. Never synthesize
    // an already-active source past the data that has actually arrived.
    readyFor(voices,retiring,frame,frames){
      const check=(a,first,last)=>{
        first=Math.max(0,Math.floor(first));last=Math.min(a.length-1,Math.ceil(last));if(first>last)return true;
        for(let i=Math.floor(first/a.chunk);i<=Math.floor(last/a.chunk);i++)if(!a.chunks[i])return false;
        return true;
      };
      const visit=v=>{
        const a=v.asset,step=a.rate/this.rate;
        for(const f of v.sources)if(!check(a,(frame-f)*step,(frame+frames-f)*step+1))return false;
        if(!v.retired&&v.next<frame+frames&&!check(a,0,(frame+frames-Math.max(frame,v.next))*step+1))return false;
        return true;
      };
      for(const v of voices)if(!visit(v))return false;
      for(const v of retiring)if(!visit(v))return false;
      return true;
    }
    update(voices,retiring,frame){
      if(frame<this.nextRefresh)return;
      this.nextRefresh=frame+Math.round(this.rate*.25);this.refresh(voices,retiring,frame);
    }
    clear(frame){this.nextRefresh=frame;this.refresh([],[],frame);}
    stats(){return {mode:'stream',pcmBytes:this.bytes,peakPcmBytes:this.peak,receivedChunks:this.received,missingSourceFrames:this.missingFrames,readErrors:this.errors,pendingChunks:this.pending.size,maxPendingChunks:this.maxPending,lookaheadSeconds:aheadSeconds,pinnedHeads:this.pinHeads,reserveBytes:this.reserveBytes,delayedStarts:this.delayedStarts,stallEvents:this.stallEvents,stalledBlocks:this.stalledBlocks,startPrefillSeconds:startSeconds};}
  }
  // Returns NaN only for a missing chunk; past the end is the original zero
  // interpolation endpoint, not a cache miss.
  function sample(a,k){
    if(k>=a.length)return 0;
    const i=Math.floor(k/a.chunk),c=a.chunks[i];return c?c[k-i*a.chunk]:NaN;
  }
  g.SatellitePCMStream={PCMStream,sample};
})(globalThis);
