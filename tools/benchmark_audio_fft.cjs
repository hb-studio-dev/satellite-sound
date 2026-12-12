// Run: node tools/benchmark_audio_fft.cjs
// Measures only one active source's forward FFT, spectral multiplies and
// inverse FFTs. It intentionally excludes PCM generation, envelopes, orbit
// computation, audio scheduling, reverb and browser/OS overhead.
require('../background-dsp.js');
require('../background-wasm-bytes.js');
require('../background-wasm-fft.js');
const iterations=4000,n=2048,fft=new SatelliteDSP.FFT(n);
const history=Float32Array.from({length:n},(_,i)=>Math.sin(i*.123)+Math.sin(i*.453));
const filter=new Float32Array(n*4);
for(let channel=0;channel<2;channel++){
  const re=Float32Array.from({length:n},(_,i)=>i<384?Math.sin(i*(channel+1)*.03)*.01:0),im=new Float32Array(n);
  fft.run(re,im);filter.set(re,channel*2*n);filter.set(im,channel*2*n+n);
}
const simd=new SatelliteWasmFFT(n,fft,0,1664),scalar=new SatelliteWasmFFT(n,fft,0,1664,false);
if(!simd.simd)throw Error('WASM SIMD unavailable');
for(const w of [simd,scalar])w.loadFilter(filter);
const modes={
  reference:()=>{simd.forward(history);simd.multiply(0);simd.inverse();simd.multiply(1);simd.inverse();},
  scalar:()=>{scalar.realForward(history);scalar.packedInverse(filter);},
  simd:()=>{simd.realForward(history);simd.packedInverse(filter);}
};
for(const step of Object.values(modes))for(let i=0;i<500;i++)step();
const results={reference:[],scalar:[],simd:[]};
for(let round=0;round<5;round++){
  const order=Object.keys(modes);if(round%2)order.reverse();
  for(const name of order){
    const start=performance.now();for(let i=0;i<iterations;i++)modes[name]();
    results[name].push((performance.now()-start)/iterations*1000);
  }
}
const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];
const output=Object.fromEntries(Object.entries(results).map(([mode,a])=>[mode,median(a)]));
console.log({unit:'microseconds per voice/block (median of 5 rounds)',fftSize:n,iterations,...output,
  simdReductionPercent:100*(1-output.simd/output.reference)});
