/* Render-thread PCM window cache. No storage access, promises or waiting.
   Chunk zero is pinned for all sounds; on-demand windows are the union of
   the active/repeating/retiring playback heads, not whole decoded files. */
(function(g){
  'use strict';
  const aheadSeconds=4,behindSeconds=.25;
  class PCMStream{
    constructor(port,rate){
      this.port=port;this.rate=rate;this.assets=new Map();this.wanted=new Map();this.pending=new Map();
      this.bytes=0;this.peak=0;this.received=0;this.errors=0;this.missingFrames=0;this.maxPending=0;
      this.lastPlan='';this.nextRefresh=0;this.waiting=false;this.latestPlan=null;this.port.onmessage=({data:m})=>this.receive(m);
    }
    add(asset){
      asset.chunks=[];asset.chunks[0]=asset.head;delete asset.head;
      this.assets.set(asset.id,asset);this.bytes+=asset.chunks[0].byteLength;this.peak=Math.max(this.peak,this.bytes);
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
      if(m.index<=0||m.index*a.chunk>=a.length||m.pcm.length!==Math.min(a.chunk,a.length-m.index*a.chunk)){this.errors++;return;}
      if(!a.chunks[m.index]){a.chunks[m.index]=m.pcm;this.bytes+=m.pcm.byteLength;this.received++;this.peak=Math.max(this.peak,this.bytes);}
      this.pending.delete(k);
    }
    refresh(voices,retiring,frame){
      const next=new Map();
      const range=(a,position,end,lead=0)=>{
        const first=Math.max(1,Math.floor(position/a.chunk)),last=Math.min(Math.ceil(a.length/a.chunk)-1,Math.floor(end/a.chunk));
        for(let index=first;index<=last;index++){
          const key=a.id+'\n'+index,deadline=lead+Math.max(0,index*a.chunk-position)/a.rate;
          if(!next.has(key)||deadline<next.get(key).deadline)next.set(key,{id:a.id,index,deadline});
        }
      };
      const visit=v=>{
        const a=v.asset;if(!a?.chunks)return;
        const step=a.rate/this.rate,ahead=a.rate*aheadSeconds,behind=a.rate*behindSeconds;
        for(const source of v.sources){
          const pos=Math.max(0,(frame-source)*step);
          if(pos<a.length)range(a,Math.max(0,pos-behind),pos+ahead+1);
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
        const last=this.pending.get(k),retry=last!==undefined&&frame-last>=this.rate;
        if(last===undefined||retry)this.pending.set(k,frame);
        jobs.push(retry?{...j,retry:true}:j);
      }
      this.maxPending=Math.max(this.maxPending,jobs.length);
      jobs.sort((a,b)=>a.deadline-b.deadline);
      const signature=jobs.map(j=>j.id+'\n'+j.index).sort().join('\t');
      if(signature!==this.lastPlan||jobs.some(j=>j.retry)){
        this.lastPlan=signature;this.latestPlan=jobs;this.flush();
      }
    }
    update(voices,retiring,frame){
      if(frame<this.nextRefresh)return;
      this.nextRefresh=frame+Math.round(this.rate*.25);this.refresh(voices,retiring,frame);
    }
    clear(frame){this.nextRefresh=frame;this.refresh([],[],frame);}
    stats(){return {mode:'stream',pcmBytes:this.bytes,peakPcmBytes:this.peak,receivedChunks:this.received,missingSourceFrames:this.missingFrames,readErrors:this.errors,pendingChunks:this.pending.size,maxPendingChunks:this.maxPending,lookaheadSeconds:aheadSeconds};}
  }
  // Returns NaN only for a missing chunk; past the end is the original zero
  // interpolation endpoint, not a cache miss.
  function sample(a,k){
    if(k>=a.length)return 0;
    const i=Math.floor(k/a.chunk),c=a.chunks[i];return c?c[k-i*a.chunk]:NaN;
  }
  g.SatellitePCMStream={PCMStream,sample};
})(globalThis);
