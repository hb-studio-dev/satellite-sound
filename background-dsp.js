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
  // Real-input FFT from the N/2 transform of even/odd samples.
  function reconstructReal(n,a,b,cos,sin,re,im){
    const m=n/2;re[0]=a[0]+b[0];re[m]=a[0]-b[0];im[0]=im[m]=0;
    for(let k=1;k<m;k++){
      const j=m-k,er=(a[k]+a[j])*.5,ei=(b[k]-b[j])*.5,
        or=(b[k]+b[j])*.5,oi=(a[j]-a[k])*.5,c=cos[k],s=sin[k];
      const r=er+c*or+s*oi,t=ei+c*oi-s*or;
      re[k]=re[n-k]=r;im[k]=t;im[n-k]=-t;
    }
  }
  function packStereo(n,re,im,filter,rr,ii){
    for(let k=0;k<n;k++){
      const a=filter[k]-filter[3*n+k],b=filter[n+k]+filter[2*n+k],r=re[k],t=im[k];
      rr[k]=r*a-t*b;ii[k]=r*b+t*a;
    }
  }
  function shuffle(pool){
    for(let i=pool.length-1;i>0;i--){
      const j=Math.floor(Math.random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];
    }
    return pool;
  }
  // Maximize the difference from the immediately previous mapping within each
  // sound class. Reuse old assets only to fill any shortage of unused assets.
  function remapAssignments(voices,assets){
    const result=new Map();
    for(const kind of ['long','short']){
      const group=voices.filter(v=>v.kind===kind);
      const pool=Array.from(new Map(assets[kind].map(a=>[a.url,a])).values());
      if(!group.length||pool.length<group.length)continue;
      const previous=new Set(group.map(v=>v.asset.url));
      const fresh=shuffle(pool.filter(a=>!previous.has(a.url)));
      const used=shuffle(pool.filter(a=>previous.has(a.url)));
      const selected=shuffle(fresh.slice(0,group.length).concat(used.slice(0,Math.max(0,group.length-fresh.length))));
      // Avoid assigning a reused asset to its previous voice, without changing
      // the selected set or introducing duplicates.
      for(let i=0;i<group.length;i++){
        if(selected.length>1&&selected[i].url===group[i].asset.url){
          const j=(i+1+Math.floor(Math.random()*(selected.length-1)))%selected.length;
          [selected[i],selected[j]]=[selected[j],selected[i]];
        }
      }
      for(let i=0;i<group.length;i++)result.set(group[i].id,selected[i]);
    }
    return result;
  }
  // Preserve the full 384-sample (48 kHz) impulse response and enough
  // overlap for linear convolution, whichever render quantum is selected.
  // Overlap-save is most efficient near the end of a power-of-two FFT's
  // available output span. 1664 + 383 fits in FFT 2048 at 48 kHz.
  const BLOCK_CHOICES=[1664,1536,640,512,128];
  function selectBlock(quantum,preferred=1664,rate=48000){
    if(!Number.isSafeInteger(quantum)||quantum<=0)return 128;
    return BLOCK_CHOICES.find(b=>b<=preferred&&b<=rate*.05&&quantum%b===0)??128;
  }
  g.SatelliteDSP={FFT,reconstructReal,packStereo,BLOCK:128,BLOCK_CHOICES,AZ_STEP:10,R_STEPS:8,remapAssignments,selectBlock,
    fftSize(rate,block=128){let n=128;while(n<Math.ceil(384*rate/48000)+block-1)n*=2;return n;}};
})(globalThis);
