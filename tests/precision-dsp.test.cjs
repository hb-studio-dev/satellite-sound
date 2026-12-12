const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../background-dsp.js');require('../background-wasm-bytes.js');require('../background-wasm-fft.js');
require('../sound-config.js');require('../background-orbits.js');require('../background-telescope-math.js');
const {FFT,fftSize}=SatelliteDSP,config=SatelliteConfig.normalize(require('./fixtures/reference-config.json'));
function exact(a,b){assert.equal(Buffer.compare(Buffer.from(a.buffer,a.byteOffset,a.byteLength),Buffer.from(b.buffer,b.byteOffset,b.byteLength)),0);}
test('WASM FFT matches reference Float32 bits at all supported common rates',()=>{
  for(const rate of [22050,32000,44100,48000,88200,96000,192000])for(const blockSize of [128,512,640,1536,1664]){
    const n=fftSize(rate,blockSize),f=new FFT(n),w=new SatelliteWasmFFT(n,f,0,blockSize);
    const h=Float32Array.from({length:n},(_,i)=>Math.sin(i*.712)*Math.cos(i*.23)+Math.sin(i*3401)*.04),r=h.slice(),im=new Float32Array(n);
    f.run(r,im);w.forward(h);exact(w.re,r);exact(w.im,im);
    // Complex-valued inverse input, not just a real-signal FFT round trip.
    for(let i=0;i<n;i++){r[i]*=Math.cos(i*.2);im[i]*=Math.sin(i*.1);}
    w.outR.set(r);w.outI.set(im);f.run(r,im,true);w.inverse();exact(w.outR,r);exact(w.outI,im);
  }
});
const source=fs.readFileSync(__dirname+'/../background-processor.js','utf8').replace(/^import .*;$/gm,'');
function processor(dsp='auto',enable=true,sourceCode=source,assetCount=0,blockSize=128,staggered=false){
  let P;const scope={sampleRate:48000,SatelliteConfig,SatelliteDSP,SatelliteOrbits,SatelliteTelescope,SatelliteWasmFFT:enable?SatelliteWasmFFT:undefined,
    registerProcessor:(name,p)=>P=p,AudioWorkletProcessor:class{constructor(){this.port={postMessage(){}};}},Float32Array,Math};
  vm.createContext(scope);vm.runInContext(sourceCode,scope);
  const V=vm.runInContext('Voice',scope);return {p:new P({processorOptions:{config,dsp,assetCount,blockSize,staggered}}),V};
}
global.window={SatelliteSoundConfig:config};require('../sound.js');
const hrtf=JSON.parse(fs.readFileSync(__dirname+'/../audio/ku100.json','utf8'));
const ctx={createBuffer:(channels,n,rate)=>{const a=Array.from({length:channels},()=>new Float32Array(n));return {getChannelData:i=>a[i],length:n,numberOfChannels:channels,sampleRate:rate};}};
function filterAt(n,az,r){
  const f=new FFT(n),result=new Float32Array(n*4),h=window.SatelliteSoundMath.makeHrtf(ctx,hrtf,az,r);
  for(let ch=0;ch<2;ch++){const re=new Float32Array(n),im=new Float32Array(n);re.set(h.getChannelData(ch));f.run(re,im);result.set(re,ch*n*2);result.set(im,ch*n*2+n);}
  return result;
}
// Reference from the previous render path: full smoothing and three FFTs.
function referenceConvolve(p,v,history,gain,wets){
  const n=p.n,B=p.blockSize,r=history.slice(),m=new Float32Array(n),f=p.fft;f.run(r,m);
  const k=1-Math.exp(-B/(48000*.12));
  for(let i=0;i<v.filter.length;i++)v.filter[i]+=(v.target[i]-v.filter[i])*k;
  const output=[];
  for(let ch=0;ch<2;ch++){
    const re=new Float32Array(n),im=new Float32Array(n),off=ch*n*2;
    for(let i=0;i<n;i++){const a=v.filter[off+i],b=v.filter[off+n+i];re[i]=r[i]*a-m[i]*b;im[i]=m[i]*a+r[i]*b;}
    f.run(re,im,true);const dry=new Float32Array(B),wet=new Float32Array(B);
    for(let i=0;i<B;i++){const y=re[n-B+i]*gain[i];dry[i]+=y*(1-wets[i]);wet[i]+=y*wets[i];}
    output.push(dry,wet);
  }
  return output;
}
function voice(p,V,filter,storage=null){
  const pcm=Float32Array.from({length:400000},(_,i)=>.2*Math.sin(i*.1)+.1*Math.cos(i*.047));
  const v=new V({id:'x'},'long',{rate:48000,pcm},0,p.n,.025,storage);
  v.next=Infinity;v.sources=[0];v.goal=.7;v.wet=.42;v.filter.set(filter);v.target.set(filter);return v;
}
test('real KU100 output is bit-identical for both WASM and JS, including changing filters',()=>{
  const n=fftSize(48000),first=filterAt(n,30,.7),second=filterAt(n,147,.25),third=filterAt(n,265,.9);
  for(const [mode,enable] of [['reference',true],['js',true],['reference',false]]){
    const {p,V}=processor(mode,enable),v=voice(p,V,first),ref={filter:first.slice(),target:first.slice()};
    assert.equal(Boolean(p.wasm),mode==='reference'&&enable);
    for(let block=0;block<650;block++){
      if(block===20||block===300){const f=block===20?second:third;v.target.set(f);v.filterMoving=true;ref.target.set(f);}
      [p.dryL,p.wetL,p.dryR,p.wetR].forEach(a=>a.fill(0));
      p.renderVoice(v,block*128);
      const expected=referenceConvolve(p,ref,v.history,p.gain,p.wets);
      [p.dryL,p.wetL,p.dryR,p.wetR].forEach((a,i)=>exact(a,expected[i]));exact(v.filter,ref.filter);
    }
  }
});

test('resident WASM filters, envelopes and mixed output exactly match the JS fallback',()=>{
  const a=processor('reference',true,source,2),b=processor('js');
  const f=filterAt(a.p.n,52,.83),next=filterAt(a.p.n,121,.4);
  const va=voice(a.p,a.V,f,a.p.wasm.voiceStorage()),vb=voice(b.p,b.V,f);
  assert.equal(va.filter.buffer,a.p.wasm.memory.buffer);
  for(const v of [va,vb]){v.asset.rate=44100;v.sources=[0,777,1900];}
  // Includes overlapping sources, fractional source positions, changing gain,
  // wet amounts and filter targets. Neither path shares the reference state.
  for(let block=0;block<350;block++){
    if(block===20||block===180)for(const v of [va,vb]){
      v.goal=block===20?.24:.91;v.wet=block===20?.8:.12;
      v.target.set(block===20?next:f);v.filterMoving=true;
    }
    for(const {p} of [a,b])for(const k of ['dryL','dryR','wetL','wetR'])p[k].fill(0);
    a.p.renderVoice(va,block*128);b.p.renderVoice(vb,block*128);
    for(const k of ['dryL','dryR','wetL','wetR','gain','wets'])exact(a.p[k],b.p[k]);
    exact(va.history,vb.history);exact(va.filter,vb.filter);
    assert.equal(va.g,vb.g);assert.equal(va.w,vb.w);assert.equal(va.meter,vb.meter);
  }
});

for(const B of [512,1664])test(B+'-frame overlap-save preserves full HRTF and WASM/JS bit precision',()=>{
  const n=fftSize(48000,B);
  assert.equal(n,B===512?1024:2048);assert.equal(SatelliteDSP.selectBlock(128),128);
  assert.equal(SatelliteDSP.selectBlock(512),512);assert.equal(SatelliteDSP.selectBlock(1024),512);
  assert.equal(SatelliteDSP.selectBlock(480),128);assert.equal(SatelliteDSP.selectBlock(undefined),128);
  assert.equal(SatelliteDSP.selectBlock(512,128),128);
  assert.equal(SatelliteDSP.selectBlock(1664),1664);assert.equal(fftSize(48000,1664),2048);
  assert.equal(SatelliteDSP.selectBlock(1536),1536);assert.equal(SatelliteDSP.selectBlock(640),640);
  assert.equal(SatelliteDSP.selectBlock(1664,1664,22050),128);
  const a=processor('reference',true,source,2,B),b=processor('js',true,source,0,B);
  const first=filterAt(n,30,.7),next=filterAt(n,147,.25);
  const va=voice(a.p,a.V,first,a.p.wasm.voiceStorage()),vb=voice(b.p,b.V,first);
  assert.equal(a.p.wasm.block,B);assert.equal(a.p.wasm.n,n);
  for(const v of [va,vb]){v.asset.rate=44100;v.sources=[0,777,1900];}
  for(let block=0;block<Math.ceil(180000/B);block++){
    if(block===20||block===90)for(const v of [va,vb]){
      v.goal=block===20?.24:.91;v.wet=block===20?.8:.12;
      v.target.set(block===20?next:first);v.filterMoving=true;
    }
    for(const {p} of [a,b])for(const k of ['dryL','dryR','wetL','wetR'])p[k].fill(0);
    a.p.renderVoice(va,block*B);b.p.renderVoice(vb,block*B);
    for(const k of ['dryL','dryR','wetL','wetR','gain','wets'])exact(a.p[k],b.p[k]);
    exact(va.history,vb.history);exact(va.filter,vb.filter);
  }
});
for(const B of [512,1664])test(B+'-frame FFT produces the same static stereo linear convolution across block boundaries',()=>{
  const a=processor('reference',true,source,2,128),b=processor('reference',true,source,2,B);
  const va=voice(a.p,a.V,filterAt(a.p.n,73,.87),a.p.wasm.voiceStorage());
  const vb=voice(b.p,b.V,filterAt(b.p.n,73,.87),b.p.wasm.voiceStorage());
  va.filterMoving=vb.filterMoving=false;
  let max=0;
  for(let k=0;k<80;k++){
    for(const field of ['dryL','dryR','wetL','wetR'])b.p[field].fill(0);
    b.p.renderVoice(vb,k*B);
    for(let j=0;j<B/128;j++){
      for(const field of ['dryL','dryR','wetL','wetR'])a.p[field].fill(0);
      a.p.renderVoice(va,k*B+j*128);
      for(const field of ['dryL','dryR','wetL','wetR'])for(let i=0;i<128;i++)
        max=Math.max(max,Math.abs(a.p[field][i]-b.p[field][j*128+i]));
    }
  }
  assert.ok(max<1e-6,'static FIR error '+max);
  console.log('128/'+B+' static convolution maximum absolute difference:',max);
});

test('silent-source shortcut preserves FIR tails and per-sample envelopes',()=>{
  const B=1664;
  for(const mode of ['reference','js']){
    const a=processor(mode,true,source,2,B),b=processor(mode,true,source,2,B);
    const f=filterAt(a.p.n,61,.56);
    const va=voice(a.p,a.V,f,a.p.wasm?.voiceStorage()),vb=voice(b.p,b.V,f,b.p.wasm?.voiceStorage());
    for(const [p,v] of [[a.p,va],[b.p,vb]]){p.renderVoice(v,0);v.sources=[];v.goal=.19;v.wet=.72;}
    for(let k=1;k<=4;k++){
      // Force the original synthesis loop to run using an expired source.
      vb.sources=[-500000];
      for(const {p} of [a,b])for(const field of ['dryL','dryR','wetL','wetR'])p[field].fill(0);
      a.p.renderVoice(va,k*B);b.p.renderVoice(vb,k*B);
      for(const field of ['dryL','dryR','wetL','wetR','gain','wets'])exact(a.p[field],b.p[field]);
      exact(va.history,vb.history);assert.equal(va.g,vb.g);assert.equal(va.w,vb.w);assert.equal(va.meter,vb.meter);
    }
  }
});

test('real-packed SIMD, scalar WASM and pure JS match the original stereo convolution with dynamic KU100 filters',()=>{
  for(const B of [128,512,1664]){
    const ref=processor('reference',true,source,2,B),fr=filterAt(ref.p.n,83,.87),ft=filterAt(ref.p.n,285,.39);
    const variants=[processor('auto',true,source,2,B),processor('scalar',true,source,2,B),processor('auto',false,source,0,B)];
    assert.equal(variants[0].p.wasm.simd,true);
    // Force the same scalar WASM path used on browsers without SIMD.
    assert.equal(variants[1].p.wasm.simd,false);assert.ok(variants[1].p.wasm.fast?.reconstruct);
    const all=[ref,...variants],voices=all.map(({p,V})=>voice(p,V,fr,p.wasm?.voiceStorage()));
    let max=0;
    for(let k=0;k<100;k++){
      for(let i=0;i<all.length;i++){
        const p=all[i].p,v=voices[i];
        if(k===20||k===70){v.target.set(k===20?ft:fr);v.filterMoving=true;v.goal=k===20?.21:.8;v.wet=k===20?.7:.25;}
        for(const field of ['dryL','dryR','wetL','wetR'])p[field].fill(0);
        p.renderVoice(v,k*B);
        if(i)for(const field of ['dryL','dryR','wetL','wetR'])for(let j=0;j<B;j++){
          assert.ok(Number.isFinite(p[field][j]));max=Math.max(max,Math.abs(p[field][j]-ref.p[field][j]));
        }
        exact(v.history,voices[0].history);exact(v.filter,voices[0].filter);
      }
    }
    assert.ok(max<1e-6,'real-packed stereo error '+max);
    console.log(B+'-frame real-packed stereo maximum absolute difference:',max);
  }
});
test('SIMD FFT supports all common sample rates and matches scalar complex FFT',()=>{
  for(const rate of [22050,44100,48000,96000,192000])for(const B of [128,1664]){
    const n=fftSize(rate,B),f=new FFT(n),w=new SatelliteWasmFFT(n,f,0,B),h=Float32Array.from({length:n},(_,i)=>Math.sin(i*.9)*.4),r=h.slice(),im=new Float32Array(n);
    w.re.set(h);w.im.fill(0);w.fast.fft(n,0,0,w.stride,4*w.stride,5*w.stride,6*w.stride);
    f.run(r,im);for(let i=0;i<n;i++){assert.ok(Math.abs(w.re[i]-r[i])<1e-7);assert.ok(Math.abs(w.im[i]-im[i])<1e-7);}
    w.fast.fft(n,1,0,w.stride,4*w.stride,5*w.stride,6*w.stride);
    for(let i=0;i<n;i++){assert.ok(Math.abs(w.re[i]-h[i])<1e-6);assert.ok(Math.abs(w.im[i])<1e-6);}
  }
});


for(const B of [640,1664])test('staggered '+B+'-frame DSP matches the complete reference mix, delayed by exactly one block',()=>{
  const a=processor('auto',true,source,16,B),b=processor('auto',true,source,16,B,true);
  const voices=13,keys=['dryL','dryR','wetL','wetR'];
  for(const {p,V} of [a,b]){
    p.running=true;p.bank=true;p.firstSound=0;p.nextControl=Infinity;p.nextPass=Infinity;
    for(let i=0;i<voices;i++){
      const v=voice(p,V,filterAt(p.n,23+i*19,.72),p.wasm.voiceStorage());
      v.id='v'+i;v.sources=[0,i*23];v.goal=.2+i*.025;v.wet=.1+i*.04;p.voices.set(v.id,v);
    }
  }
  const Q=128,blocks=10,expected=keys.map(()=>new Float32Array(blocks*B));
  for(let k=0;k<blocks;k++){
    a.p.frames=k*B;
    if(k===4)for(const v of a.p.voices.values()){v.goal=.3;v.wet=.1;}
    a.p.renderBlock(k*B,0);
    for(let ch=0;ch<4;ch++)expected[ch].set(a.p[keys[ch]],k*B);
  }
  const actual=keys.map(()=>new Float32Array((blocks+1)*B)),out=[[new Float32Array(Q),new Float32Array(Q)],[new Float32Array(Q),new Float32Array(Q)]];
  for(let f=0;f<actual[0].length;f+=Q){
    if(f===4*B)for(const v of b.p.voices.values()){v.goal=.3;v.wet=.1;}
    b.p.process([],out);for(let ch=0;ch<4;ch++)actual[ch].set(out.flat()[ch],f);
  }
  for(let ch=0;ch<4;ch++){
    assert.ok(actual[ch].subarray(0,B).every(x=>x===0));
    exact(actual[ch].subarray(B),expected[ch]);
  }
  assert.equal(b.p.staggerMaxVoices,Math.ceil(voices*Q/B));assert.equal(b.p.staggerBlocks,blocks+1);
  assert.equal(b.p.quantumSize,Q);
  b.p.port.onmessage({data:{type:'stop'}});b.p.process([],out);
  assert.ok(out.flat().every(c=>c.every(x=>x===0)));
});
