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
  g.SatelliteDSP={FFT,BLOCK:128,AZ_STEP:10,R_STEPS:8,
    fftSize(rate){let n=128;while(n<Math.ceil(384*rate/48000)+127)n*=2;return n;}};
})(globalThis);
