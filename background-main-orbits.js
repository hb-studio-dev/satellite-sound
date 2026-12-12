/* Shared Earth-fixed ephemeris interpolation for radar and AudioWorklet.
   No network access in the audio thread. Positions are Float32 km, frame-major. */
(function(g){
  'use strict';
  const STEP=60000, CHUNK=1800000, FRAMES=CHUNK/STEP+3;
  function sampler(blocks,ms,count){
    const b=blocks.find(b=>ms>=b.start&&ms<=b.start+CHUNK&&b.data.length===FRAMES*count*3);
    if(!b)return null;
    // Four consecutive samples, with one extra sample at each end.
    const u=(ms-b.start)/STEP,j=Math.min(CHUNK/STEP-1,Math.floor(u)),t=u-j,t2=t*t,t3=t2*t;
    const w0=(-t+2*t2-t3)/2,w1=1-2.5*t2+1.5*t3,w2=(t+4*t2-3*t3)/2,w3=(-t2+t3)/2;
    const stride=count*3,base=j*stride,d=b.data;
    return (i,out)=>{
      const k=base+i*3;
      const x=w0*d[k]+w1*d[k+stride]+w2*d[k+2*stride]+w3*d[k+3*stride];
      const y=w0*d[k+1]+w1*d[k+stride+1]+w2*d[k+2*stride+1]+w3*d[k+3*stride+1];
      const z=w0*d[k+2]+w1*d[k+stride+2]+w2*d[k+2*stride+2]+w3*d[k+3*stride+2];
      if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z))return null;
      if(out){out.x=x;out.y=y;out.z=z;return out;}
      return {x,y,z};
    };
  }
  class Cache{
    constructor({base='./orbit-data/',fetcher=(...args)=>fetch(...args),now=()=>Date.now()}={}){
      this.base=base;this.fetcher=fetcher;this.now=now;this.blocks=[];this.generation=0;this.manifest=null;this.nextManifest=0;this.pending=null;
    }
    setCatalog(csv,records){
      if(this.csv===csv&&this.ids?.length===records.length&&records.every((r,i)=>r.id===this.ids[i]))return this.refresh();
      this.csv=csv;
      const gen=++this.generation;
      this.blocks=[];this.manifest=null;this.nextManifest=0;this.pending=null;
      this.ids=records.map(r=>r.id);
      // A manifest from a different CSV must never be applied to this catalog.
      this.hashPromise=Promise.resolve().then(async()=>{
        const buffer=await g.crypto.subtle.digest('SHA-256',new TextEncoder().encode(csv.replace(/^\uFEFF/,'')));
        return Array.from(new Uint8Array(buffer),b=>b.toString(16).padStart(2,'0')).join('');
      }).catch(()=>null);
      return this.refresh(gen);
    }
    refresh(gen=this.generation){
      if(!this.hashPromise||gen!==this.generation)return Promise.resolve();
      if(this.pending)return this.pending;
      const task=this.load(gen).catch(()=>{}).finally(()=>{if(this.pending===task)this.pending=null;});
      this.pending=task;return task;
    }
    async load(gen){
      const hash=await this.hashPromise;if(!hash||gen!==this.generation)return;
      const now=this.now();
      if(now>=this.nextManifest){
        this.nextManifest=now+60000;
        try{
          const r=await this.fetcher(this.base+'index.json',{cache:'no-cache',signal:AbortSignal.timeout(15000)});
          if(!r.ok)throw Error('ephemeris manifest');
          const m=await r.json();
          if(gen!==this.generation)return;
          if(m.version===1&&m.sha256===hash&&m.step===STEP&&m.chunk===CHUNK&&
             Array.isArray(m.ids)&&m.ids.length===this.ids.length&&m.ids.every((id,i)=>id===this.ids[i])&&
             Number.isSafeInteger(m.start)&&m.start%CHUNK===0&&Number.isSafeInteger(m.end)&&m.end>m.start&&m.end-m.start<=24*3600000){
            this.manifest=m;this.nextManifest=now+300000;
          }
        }catch{}
      }
      if(gen!==this.generation||!this.manifest)return;
      const m=this.manifest, current=Math.floor(now/CHUNK)*CHUNK;
      const wanted=[current,current+CHUNK].filter(start=>start>=m.start&&start<m.end);
      // Retain valid old data until replacement is downloaded, even across a transient request failure.
      for(const start of wanted){
        if(this.blocks.some(b=>b.start===start))continue;
        try{
          const r=await this.fetcher(this.base+hash+'-'+start+'.bin',{cache:'force-cache',signal:AbortSignal.timeout(20000)});
          if(!r.ok)throw Error('ephemeris chunk');
          const buffer=await r.arrayBuffer();
          if(gen!==this.generation)return;
          if(buffer.byteLength!==FRAMES*this.ids.length*12)throw Error('ephemeris length');
          // File format explicitly little-endian.
          const data=new Float32Array(buffer);
          if(new Uint8Array(new Uint32Array([1]).buffer)[0]!==1){const view=new DataView(buffer);for(let i=0;i<data.length;i++)data[i]=view.getFloat32(i*4,true);}
          this.blocks=[...this.blocks.filter(b=>b.start>=current-CHUNK),{start,data}];
        }catch{}
      }
      if(gen!==this.generation)return;
      const retained=this.blocks.filter(b=>b.start>=current-CHUNK&&b.start<=current+CHUNK);
      if(retained.length!==this.blocks.length)this.blocks=retained;
    }
  }
  g.SatelliteOrbits={STEP,CHUNK,FRAMES,sampler,Cache};
})(globalThis);
