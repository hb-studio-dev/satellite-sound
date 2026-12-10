/* Shared Earth-fixed ephemeris interpolation for radar and AudioWorklet.
   No network access in the audio thread. Positions are Float32 km, frame-major. */
(function(g){
  'use strict';
  const STEP=60000, CHUNK=1800000, FRAMES=CHUNK/STEP+3;
  const span=b=>b.span??CHUNK;
  const key=b=>b.key??'server:'+b.start;
  function covering(blocks,ms,count){
    // Prefer server data when both sources cover a time. Local blocks use the
    // very same 60-second cubic interpolation, but can be published in minutes.
    return blocks.find(b=>ms>=b.start&&ms<=b.start+span(b)&&
      b.data.length===(span(b)/STEP+3)*count*3);
  }
  function coverageEnd(blocks,ms,count){
    let end=ms, found=false;
    // Merge contiguous coverage, independent of source or publication order.
    for(let i=0;i<=blocks.length;i++){
      let next=end;
      for(const b of blocks)if(b.start<=end&&b.start+span(b)>=end&&
        b.data.length===(span(b)/STEP+3)*count*3){found=true;next=Math.max(next,b.start+span(b));}
      if(next===end)break;
      end=next;
    }
    return found?end:null;
  }
  function sampler(blocks,ms,count){
    const b=covering(blocks,ms,count);
    if(!b)return null;
    // Four consecutive samples, with one extra sample at each end.
    const u=(ms-b.start)/STEP,j=Math.min(span(b)/STEP-1,Math.floor(u)),t=u-j,t2=t*t,t3=t2*t;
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
  // Observer basis is constant between GPS updates. Equivalent to the
  // normalized ENU coordinates derived from satellite.js look angles.
  function observerFrame(observer){
    const {latitude:lat,longitude:lon,height=0}=observer;
    const sl=Math.sin(lat),cl=Math.cos(lat),so=Math.sin(lon),co=Math.cos(lon);
    const flattening=1/298.257223563,e2=flattening*(2-flattening);
    const n=6378.137/Math.sqrt(1-e2*sl*sl);
    return {...observer,sl,cl,so,co,x:(n+height)*cl*co,y:(n+height)*cl*so,z:(n*(1-e2)+height)*sl};
  }
  function look(f,ecf,out={}){
    const x=ecf.x-f.x,y=ecf.y-f.y,z=ecf.z-f.z;
    const range=Math.sqrt(x*x+y*y+z*z);
    if(!(range>0)||!Number.isFinite(range))return null;
    out.e=(-f.so*x+f.co*y)/range;out.n=(-f.sl*f.co*x-f.sl*f.so*y+f.cl*z)/range;
    out.u=(f.cl*f.co*x+f.cl*f.so*y+f.sl*z)/range;out.range=range;return out;
  }
  class Cache{
    constructor({base='./orbit-data/',fetcher=(...args)=>fetch(...args),now=()=>Date.now(),prefetch=2,onUpdate=()=>{}}={}){
      this.base=base;this.fetcher=fetcher;this.prefetch=prefetch;this.onUpdate=onUpdate;this.now=now;this.blocks=[];this.generation=0;this.manifest=null;this.nextManifest=0;this.pending=null;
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
      const wanted=Array.from({length:this.prefetch},(_,i)=>current+i*CHUNK).filter(start=>start>=m.start&&start<m.end);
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
          this.blocks=[...this.blocks.filter(b=>b.start>=current-CHUNK),{start,data}];this.onUpdate();
        }catch{}
      }
      if(gen!==this.generation)return;
      const retained=this.blocks.filter(b=>b.start>=current-CHUNK&&b.start<=current+(this.prefetch-1)*CHUNK);
      if(retained.length!==this.blocks.length){this.blocks=retained;this.onUpdate();}
    }
  }
  // The worker is the sole local SGP4 producer. The UI retains its own copy
  // of immutable blocks, and the audio worklet receives only new blocks.
  class WorkerCache{
    constructor({base='./orbit-data/',workerURL='./background-orbit-worker.js?v=1',onUpdate=()=>{},WorkerClass=g.Worker}={}){
      this.base=base;this.onUpdate=onUpdate;this.blocks=[];this.stats=null;this.generation=0;
      try{
        this.worker=new WorkerClass(workerURL);
        this.worker.onmessage=({data:m})=>{
          if(m.generation!==this.generation)return;
          if(m.type==='orbit-blocks'){
            const old=new Map(this.blocks.map(b=>[key(b),b]));
            for(const b of m.blocks)old.set(key(b),b);
            this.blocks=m.keys.map(k=>old.get(k)).filter(Boolean);
            this.stats=m.stats;this.onUpdate();
          }
        };
        this.worker.onerror=()=>{this.worker?.terminate();this.worker=null;this.useServerOnly();};
      }catch{this.worker=null;}
    }
    useServerOnly(){
      if(!this.csv)return;
      const gen=this.generation,retained=this.blocks;
      const update=()=>{
        if(gen!==this.generation||cache!==this.fallback)return;
        const remote=cache.blocks,now=Date.now();
        this.blocks=[...remote,...retained.filter(b=>b.start+span(b)>=now-STEP&&
          (coverageEnd(remote,b.start,this.records.length)??-Infinity)<b.start+span(b)&&
          !remote.some(r=>key(r)===key(b)))];
        this.stats={...this.stats,serverBlocks:remote.length,localBlocks:this.blocks.filter(b=>key(b).startsWith('local:')).length,workerUnavailable:true};
        this.onUpdate();
      };
      const cache=new Cache({base:this.base,prefetch:4,onUpdate:update});
      this.fallback=cache;
      cache.setCatalog(this.csv,this.records).then(update);
    }
    setCatalog(csv,records){
      if(this.csv===csv&&this.records===records)return this.refresh();
      this.csv=csv;this.records=records;this.blocks=[];this.stats=null;++this.generation;
      if(this.worker)this.worker.postMessage({type:'catalog',generation:this.generation,base:this.base,csv,
        records:records.map(r=>({id:r.id,satrec:r.satrec}))});
      else this.useServerOnly();
      this.onUpdate();
    }
    refresh(){
      if(this.worker)this.worker.postMessage({type:'refresh',generation:this.generation});
      else return this.fallback?.refresh();
    }
  }
  g.SatelliteOrbits={STEP,CHUNK,FRAMES,span,key,covering,coverageEnd,sampler,observerFrame,look,Cache,WorkerCache};
})(globalThis);
