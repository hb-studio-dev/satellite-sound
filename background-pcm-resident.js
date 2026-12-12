/* Whole-file PCM ownership on the render thread. Storage and assembly happen
   in a dedicated worker; playback uses only complete, contiguous arrays. */
(function(g){
  'use strict';
  class ResidentPCM{
    constructor(port,rate){
      this.port=port;this.rate=rate;this.assets=new Map();this.wanted=new Map();
      this.inFlight=new Map();this.sequence=0;this.frame=0;
      this.bytes=0;this.peak=0;this.loaded=0;this.errors=0;this.delayedStarts=0;
      port.onmessage=({data:m})=>this.receive(m);
    }
    add(asset){this.assets.set(asset.id,asset);}
    retain(asset,deadline=0){
      let entry=this.wanted.get(asset.id);
      if(entry){entry.refs++;entry.deadline=Math.min(entry.deadline,deadline);}
      else this.wanted.set(asset.id,{asset,refs:1,deadline,retryAt:0});
      this.pump();
    }
    release(asset){
      const entry=this.wanted.get(asset.id);
      if(!entry||--entry.refs>0)return;
      this.wanted.delete(asset.id);
      if(asset.pcm){this.bytes-=asset.pcm.byteLength;delete asset.pcm;}
      // An in-flight load remains bounded until its reply arrives. If the
      // asset is selected again in the meantime the result can be reused.
    }
    update(frame){this.frame=frame;this.pump();}
    pump(){
      while(this.inFlight.size<2){
        let next=null;
        for(const entry of this.wanted.values()){
          if(entry.asset.pcm||this.inFlight.has(entry.asset.id)||entry.retryAt>this.frame)continue;
          if(!next||entry.deadline<next.deadline)next=entry;
        }
        if(!next)return;
        const {id,length,chunk}=next.asset,token=++this.sequence;
        this.inFlight.set(id,token);
        this.port.postMessage({type:'load-file',id,length,chunk,token});
      }
    }
    receive(m){
      if(this.inFlight.get(m.id)!==m.token)return;
      this.inFlight.delete(m.id);
      const entry=this.wanted.get(m.id);
      if(entry){
        const a=entry.asset;
        if(m.type==='file'&&m.pcm instanceof Float32Array&&m.pcm.length===a.length){
          a.pcm=m.pcm;this.bytes+=m.pcm.byteLength;this.peak=Math.max(this.peak,this.bytes);this.loaded++;
        }else{this.errors++;entry.retryAt=this.frame+this.rate;}
      }
      this.pump();
    }
    stats(){return {mode:'resident',pcmBytes:this.bytes,peakPcmBytes:this.peak,loadedFiles:this.loaded,
      residentFiles:[...this.wanted.values()].filter(e=>e.asset.pcm).length,
      pendingFiles:[...this.wanted.values()].filter(e=>!e.asset.pcm).length,
      inFlightFiles:this.inFlight.size,missingSourceFrames:0,readErrors:this.errors,delayedStarts:this.delayedStarts};}
  }
  g.SatelliteResidentPCM={ResidentPCM};
})(globalThis);
