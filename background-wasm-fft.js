/* Fixed-size scratch memory, one instance per AudioWorklet processor.
   No allocation, compilation or network access in the render kernels. */
(function(g){
  'use strict';
  class WasmFFT {
    constructor(n,reference,voiceSlots=0,block=g.SatelliteDSP.BLOCK,simdEnabled=true){
      this.n=n;this.block=block;
      // FFT tables, two filter arrays and shared stereo mix/gain arrays.
      const baseBytes=(n*15+this.block*6)*4+(this.block+2)*8;
      const sharedBytes=baseBytes+4*n;
      const memory=new WebAssembly.Memory({initial:Math.ceil((sharedBytes+voiceSlots*n*8*4)/65536)});
      this.memory=memory;this.voiceSlots=voiceSlots;this.nextSlot=0;this.voiceOffset=sharedBytes;
      const module=new WebAssembly.Module(g.SatelliteWasmBytes);
      this.kernels=new WebAssembly.Instance(module,{env:{memory}}).exports;
      if(!this.kernels.smooth||!this.kernels.multiply||!this.kernels.mix||!this.kernels.envelope)throw Error('Incomplete DSP module');
      const view=(i,length=n)=>new Float32Array(memory.buffer,i*n*4,length);
      this.re=view(0);this.im=view(1);this.outR=view(2);this.outI=view(3);
      this.rev=new Uint32Array(memory.buffer,4*n*4,n);this.rev.set(reference.rev);
      this.cos=view(5,n/2);this.cos.set(reference.cos);
      this.sin=view(6,n/2);this.sin.set(reference.sin);
      this.filter=view(7,n*4);this.target=view(11,n*4);
      const blockView=i=>new Float32Array(memory.buffer,(15*n+i*this.block)*4,this.block);
      this.gain=blockView(0);this.wets=blockView(1);
      this.dryL=blockView(2);this.dryR=blockView(3);this.wetL=blockView(4);this.wetR=blockView(5);
      this.mono=new Float64Array(memory.buffer,(15*n+6*this.block)*4,this.block);
      this.state=new Float64Array(memory.buffer,this.mono.byteOffset+this.block*8,2);
      this.stride=n*4;this.activeFilter=this.filter.byteOffset;
      const half=new g.SatelliteDSP.FFT(n/2);
      this.halfRev=new Uint32Array(memory.buffer,baseBytes,n/2);this.halfRev.set(half.rev);
      this.halfCos=new Float32Array(memory.buffer,baseBytes+2*n,n/4);this.halfCos.set(half.cos);
      this.halfSin=new Float32Array(memory.buffer,baseBytes+3*n,n/4);this.halfSin.set(half.sin);
      this.fast=null;this.simd=false;
      try{if(!simdEnabled)throw Error('Scalar mode');this.fast=new WebAssembly.Instance(new WebAssembly.Module(g.SatelliteSIMDBytes),{env:{memory}}).exports;this.simd=true;}catch{
        try{this.fast=new WebAssembly.Instance(new WebAssembly.Module(g.SatelliteRealFFTBytes),{env:{memory}}).exports;}catch{}
      }
    }
    forward(history){
      this.re.set(history);this.im.fill(0);
      const s=this.stride;this.kernels.fft(this.n,0,0,s,4*s,5*s,6*s);
    }
    realForward(history){
      const m=this.n/2,s=this.stride,a=this.outR,b=this.outI;
      for(let i=0;i<m;i++){a[i]=history[2*i];b[i]=history[2*i+1];}
      (this.simd?this.fast:this.kernels).fft(m,0,2*s,3*s,this.halfRev.byteOffset,this.halfCos.byteOffset,this.halfSin.byteOffset);
      if(this.fast)this.fast.reconstruct(this.n,2*s,3*s,5*s,6*s,0,s);
      else g.SatelliteDSP.reconstructReal(this.n,a,b,this.cos,this.sin,this.re,this.im);
    }
    packedInverse(filter){
      const s=this.stride,p=this.activeFilter;
      if(this.simd)this.fast.pack(this.n,0,s,p,p+s,p+2*s,p+3*s,2*s,3*s);
      else g.SatelliteDSP.packStereo(this.n,this.re,this.im,filter,this.outR,this.outI);
      if(this.simd)this.fast.fft(this.n,1,2*s,3*s,4*s,5*s,6*s);else this.inverse();
    }
    inverse(){
      const s=this.stride;this.kernels.fft(this.n,1,2*s,3*s,4*s,5*s,6*s);
    }
    voiceStorage(){
      if(this.nextSlot>=this.voiceSlots)return null;
      const offset=this.voiceOffset+this.nextSlot++*this.n*8*4;
      return {filter:new Float32Array(this.memory.buffer,offset,this.n*4),
        target:new Float32Array(this.memory.buffer,offset+this.n*4*4,this.n*4)};
    }
    loadFilter(filter){
      if(filter.buffer===this.memory.buffer)this.activeFilter=filter.byteOffset;
      else{this.filter.set(filter);this.activeFilter=this.filter.byteOffset;}
    }
    smooth(filter,target,alpha){
      const resident=filter.buffer===this.memory.buffer&&target.buffer===this.memory.buffer;
      if(!resident)this.target.set(target);
      const changed=this.kernels.smooth(this.n*4,this.activeFilter,resident?target.byteOffset:this.target.byteOffset,alpha);
      if(!resident)filter.set(this.filter);
      return Boolean(changed);
    }
    multiply(channel){
      const s=this.stride,p=this.activeFilter+channel*2*s;
      this.kernels.multiply(this.n,0,s,p,p+s,2*s,3*s);
    }
    envelope(voice,alpha){
      const power=this.kernels.envelope(this.block,this.mono.byteOffset,this.gain.byteOffset,this.wets.byteOffset,
        this.state.byteOffset,voice.g,voice.w,voice.goal,voice.wet,alpha);
      voice.g=this.state[0];voice.w=this.state[1];return power;
    }
    mix(dry,wet,right=false){
      this.kernels.mix(this.block,this.n-this.block,(right?this.outI:this.outR).byteOffset,this.gain.byteOffset,this.wets.byteOffset,dry.byteOffset,wet.byteOffset);
    }
  }
  g.SatelliteWasmFFT=WasmFFT;
})(globalThis);
