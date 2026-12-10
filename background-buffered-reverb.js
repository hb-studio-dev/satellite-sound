/* Streaming, full-length partitioned linear convolution for the dedicated
   PCM producer. No convolution runs on the audio rendering thread. */
(function(g){
  'use strict';
  function irScale(channels,rate){
    let energy=0,n=0;
    for(const c of channels)for(let i=0;i<c.length;i++){energy+=c[i]*c[i];n++;}
    const rms=Math.sqrt(energy/n);
    return .00125/Math.max(.000125,Number.isFinite(rms)?rms:0)*44100/rate*(channels.length===4?.5:1);
  }
  class BufferedReverb{
    constructor(channels,rate,block=8192,normalize=true){
      if(![1,2,4].includes(channels.length)||!channels[0]?.length||channels.some(c=>c.length!==channels[0].length))throw Error('Unsupported impulse response');
      this.block=block;this.n=block*2;this.partitions=Math.ceil(channels[0].length/block);
      this.fft=new g.SatelliteDSP.FFT(this.n);
      const {n,partitions:k}=this,scale=normalize?irScale(channels,rate):1;
      const spectrum=()=>({r:new Float32Array(n),i:new Float32Array(n)});
      this.filters=channels.map(channel=>Array.from({length:k},(_,p)=>{
        const f=spectrum(),start=p*block;
        for(let j=0;j<block&&start+j<channel.length;j++)f.r[j]=channel[start+j]*scale;
        this.fft.run(f.r,f.i);return f;
      }));
      this.inputs=Array.from({length:2},()=>Array.from({length:k},spectrum));
      this.accR=new Float64Array(n);this.accI=new Float64Array(n);
      this.outR=new Float32Array(n);this.outI=new Float32Array(n);
      this.tails=[new Float32Array(block),new Float32Array(block)];
      this.cursor=0;this.count=0;
      this.routes=channels.length===4?[[[0,0],[1,2]],[[0,1],[1,3]]]:[[[0,0]],[[1,channels.length===1?0:1]]];
    }
    reset(){
      this.cursor=0;this.count=0;
      for(const t of this.tails)t.fill(0);
      // count excludes all old spectra until each ring slot is overwritten.
    }
    process(wet,dry){
      const {n,block,partitions:k}=this;
      for(let ch=0;ch<2;ch++){
        const x=this.inputs[ch][this.cursor];x.r.fill(0);x.r.set(wet[ch]);x.i.fill(0);this.fft.run(x.r,x.i);
      }
      this.count=Math.min(k,this.count+1);
      for(let ch=0;ch<2;ch++){
        const r=this.accR,i=this.accI;r.fill(0);i.fill(0);
        for(const [input,filter] of this.routes[ch])for(let p=0;p<this.count;p++){
          const a=this.inputs[input][(this.cursor-p+k)%k],b=this.filters[filter][p];
          const ar=a.r,ai=a.i,br=b.r,bi=b.i;
          for(let j=0;j<n;j++){r[j]+=ar[j]*br[j]-ai[j]*bi[j];i[j]+=ar[j]*bi[j]+ai[j]*br[j];}
        }
        this.outR.set(r);this.outI.set(i);this.fft.run(this.outR,this.outI,true);
        const tail=this.tails[ch],output=dry[ch];
        for(let j=0;j<block;j++){output[j]+=this.outR[j]+tail[j];tail[j]=this.outR[block+j];}
      }
      this.cursor=(this.cursor+1)%k;
    }
  }
  g.SatelliteBufferedReverb={BufferedReverb,irScale};
})(globalThis);
