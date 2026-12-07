/* Shared FFT and filter-bank layout, usable both in the window and an audio worklet. */
(function(g){
  'use strict';
  class FFT {
    constructor(n){
      this.n=n;this.rev=new Uint16Array(n);this.cos=new Float32Array(n/2);this.sin=new Float32Array(n/2);
      for(let i=0,j=0;i<n;i++){this.rev[i]=j;let bit=n>>1;while(bit&&(j&bit)){j^=bit;bit>>=1}j^=bit;}
      for(let i=0;i<n/2;i++){this.cos[i]=Math.cos(2*Math.PI*i/n);this.sin[i]=Math.sin(2*Math.PI*i/n);}
    }
    run(re,im,inv=false){
      const n=this.n,rev=this.rev,co=this.cos,si=this.sin;
      for(let i=0;i<n;i++){const j=rev[i];if(i<j){let x=re[i];re[i]=re[j];re[j]=x;x=im[i];im[i]=im[j];im[j]=x;}}
      for(let len=2;len<=n;len*=2){const h=len/2,step=n/len;
        for(let i=0;i<n;i+=len)for(let j=0,k=0;j<h;j++,k+=step){
          const a=i+j,b=a+h,c=co[k],s=inv?si[k]:-si[k],r=re[b]*c-im[b]*s,t=re[b]*s+im[b]*c;
          re[b]=re[a]-r;im[b]=im[a]-t;re[a]+=r;im[a]+=t;
        }
      }
      if(inv)for(let i=0;i<n;i++){re[i]/=n;im[i]/=n;}
    }
  }
  // Shuffle within each sound class, without duplicates or unchanged assignments
  // whenever the pool contains at least two distinct assets.
  function remapAssignments(voices,assets){
    const result=new Map();
    for(const kind of ['long','short']){
      const group=voices.filter(v=>v.kind===kind);
      const pool=Array.from(new Map(assets[kind].map(a=>[a.url,a])).values());
      if(!group.length||pool.length<group.length)continue;
      for(let i=pool.length-1;i>0;i--){
        const j=Math.floor(Math.random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];
      }
      for(let i=0;i<group.length;i++){
        if(pool.length>1&&pool[i].url===group[i].asset.url){
          const j=(i+1+Math.floor(Math.random()*(pool.length-1)))%pool.length;
          [pool[i],pool[j]]=[pool[j],pool[i]];
        }
      }
      for(let i=0;i<group.length;i++)result.set(group[i].id,pool[i]);
    }
    return result;
  }
  g.SatelliteDSP={FFT,BLOCK:128,AZ_STEP:10,R_STEPS:8,remapAssignments,
    fftSize(rate){let n=128;while(n<Math.ceil(384*rate/48000)+127)n*=2;return n;}};
})(globalThis);
