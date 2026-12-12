const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const makePort=()=>({messages:[],postMessage(m){this.messages.push(m);}});
function renderer(main,rate,block){
  const sandbox={console,Float32Array,Float64Array,Int32Array,Uint32Array,Uint8Array,ArrayBuffer,WebAssembly,Math,Date,Map,Set,Number,sampleRate:rate,
    satellite:require('../vendor/satellite.min.js'),AudioWorkletProcessor:class{constructor(){this.port={postMessage(){}};}},registerProcessor(n,p){sandbox.Processor=p;}};
  vm.createContext(sandbox);
  for(const path of ['background-pcm-stream',main?'background-main-dsp':'background-dsp',main?'background-main-wasm-bytes':'background-wasm-bytes',main?'background-main-wasm-fft':'background-wasm-fft','sound-config','background-telescope-math',main?'background-main-orbits':'background-orbits',main?'background-main-processor':'background-processor'])
    vm.runInContext(fs.readFileSync(__dirname+'/../'+path+'.js','utf8').replace(/^import .*;$/gm,''),sandbox);
  const config={...sandbox.SatelliteConfig.normalize(require('../config.json')),longRepeatMin:.5,longRepeatMax:.5};
  return {create:()=>new sandbox.Processor({processorOptions:{config,assetCount:1,blockSize:block}}),PCMStream:sandbox.SatellitePCMStream.PCMStream};
}
for(const [main,rate,block] of [[true,48000,128],[true,44100,128],[false,48000,1664],[false,44100,1664]])test((main?'Main':'Realtime')+' '+rate+' Hz / '+block+': block stream equals full PCM including repeat starts and final chunk',()=>{
  const {create,PCMStream}=renderer(main,rate,block),p=create(),q=create(),port=makePort();
  const pcm=Float32Array.from({length:48000*3+23},(_,i)=>Math.sin(i*.054)*.07);
  const a={id:'a',url:'a',rate:48000,length:pcm.length,chunk:48000,head:pcm.slice(0,48000)},b={...a,pcm};
  p.stream=new PCMStream(port,rate);p.stream.add(a);
  for(let i=1;i<4;i++)a.chunks[i]=pcm.slice(i*48000,(i+1)*48000);
  const v=p.acquireVoice({id:'v'},'long',a,0),w=q.acquireVoice({id:'v'},'long',b,0);
  const start=Math.round(rate*.8),end=Math.ceil(pcm.length*rate/48000);
  for(const voice of [v,w]){
    voice.sources=[0,start];voice.next=Math.round(rate*1.01);voice.goal=.8;voice.wet=.3;
    voice.filter.fill(0);voice.target.fill(0);voice.filter.fill(1,0,p.n);voice.filter.fill(1,2*p.n,3*p.n);voice.target.set(voice.filter);
  }
  // Chunk boundary, newly scheduled overlapping occurrence, and file ending.
  for(const base of [Math.floor(rate/block)*block-block,Math.floor(end/block)*block-block]){
    for(let i=0;i<6;i++){
      const frame=base+i*block;
      for(const [proc,voice] of [[p,v],[q,w]]){
        for(const key of ['dryL','dryR','wetL','wetR'])proc[key].fill(0);
        proc.renderVoice(voice,frame);
      }
      for(const key of ['dryL','dryR','wetL','wetR'])assert.deepEqual(p[key],q[key],key);
      assert.equal(p.events,q.events);assert.equal(v.meter,w.meter);
    }
  }
  assert.equal(p.stream.missingFrames,0);
});
