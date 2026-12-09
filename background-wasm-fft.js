/* Fixed-size scratch memory, one instance per AudioWorklet processor.
   No allocation, compilation, network or JS/Wasm buffer copies inside FFT.run. */
(function(g){
  'use strict';
  class WasmFFT {
    constructor(n,reference){
      this.n=n;
      // Separate input spectrum and reusable inverse-transform scratch.
      const memory=new WebAssembly.Memory({initial:Math.ceil(n*7*4/65536)});
      const module=new WebAssembly.Module(g.SatelliteWasmBytes);
      this.kernel=new WebAssembly.Instance(module,{env:{memory}}).exports.fft;
      const view=(i,length=n)=>new Float32Array(memory.buffer,i*n*4,length);
      this.re=view(0);this.im=view(1);this.outR=view(2);this.outI=view(3);
      this.rev=new Uint32Array(memory.buffer,4*n*4,n);this.rev.set(reference.rev);
      this.cos=view(5,n/2);this.cos.set(reference.cos);
      this.sin=view(6,n/2);this.sin.set(reference.sin);
      this.stride=n*4;
    }
    forward(history){
      this.re.set(history);this.im.fill(0);
      const s=this.stride;this.kernel(this.n,0,0,s,4*s,5*s,6*s);
    }
    inverse(){
      const s=this.stride;this.kernel(this.n,1,2*s,3*s,4*s,5*s,6*s);
    }
  }
  g.SatelliteWasmFFT=WasmFFT;
})(globalThis);
