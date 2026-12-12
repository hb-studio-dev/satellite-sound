const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../background-pcm-resident.js');
const {ResidentPCM}=SatelliteResidentPCM;
const makePort=()=>({messages:[],postMessage(m){this.messages.push(m);},send(m){this.onmessage({data:m});}});
const asset=(id,length=96017)=>({id,url:id,rate:48000,length,chunk:48000});
function complete(p,job,pcm=new Float32Array(job.length)){p.send({type:'file',id:job.id,token:job.token,pcm});}
test('whole-file load is deduplicated and retained through overlapping active and retiring voices',()=>{
  const p=makePort(),s=new ResidentPCM(p,48000),a=asset('a'),b=asset('b');
  s.add(a);s.add(b);assert.equal(s.bytes,0);
  s.retain(a,100);s.retain(a,200);assert.equal(p.messages.length,1);
  assert.equal(a.pcm,undefined);
  const job=p.messages[0];complete(p,job);
  assert.equal(a.pcm.length,a.length);assert.equal(s.bytes,a.length*4);
  for(let f=0;f<48000*10;f+=2400)s.update(f);
  assert.equal(p.messages.length,1);
  s.release(a);assert.equal(s.bytes,a.length*4);
  s.release(a);assert.equal(a.pcm,undefined);assert.equal(s.bytes,0);
  assert.equal(b.pcm,undefined);assert.equal(s.stats().residentFiles,0);
});
test('bounded two reads, prioritization, stale results and retry after a bad file',()=>{
  const p=makePort(),s=new ResidentPCM(p,48000),a=asset('a'),b=asset('b'),c=asset('c'),d=asset('d');
  for(const x of [a,b,c,d])s.add(x);
  s.retain(a,50);s.retain(b,50);s.retain(c,1000);s.retain(d,100);
  assert.equal(p.messages.length,2);s.release(a);
  complete(p,p.messages[0]);assert.equal(a.pcm,undefined);
  assert.equal(p.messages[2].id,'d');assert.equal(s.inFlight.size,2);
  complete(p,p.messages[1],new Float32Array(1));assert.equal(s.stats().readErrors,1);
  assert.equal(p.messages[3].id,'c');
  complete(p,p.messages[2]);complete(p,p.messages[3]);
  s.update(47999);assert.equal(p.messages.length,4);
  s.update(48000);assert.equal(p.messages[4].id,'b');
  complete(p,p.messages[4]);assert.equal(b.pcm.length,b.length);
  for(const x of [b,c,d])s.release(x);assert.equal(s.bytes,0);
});
function renderer(main,rate,block){
  const sandbox={console,Float32Array,Float64Array,Int32Array,Uint32Array,Uint8Array,ArrayBuffer,WebAssembly,Math,Date,Map,Set,Number,sampleRate:rate,
    satellite:require('../vendor/satellite.min.js'),AudioWorkletProcessor:class{constructor(){this.port={postMessage(){}};}},registerProcessor(n,p){sandbox.Processor=p;}};
  vm.createContext(sandbox);
  const modules=['background-pcm-stream','background-pcm-resident',main?'background-main-dsp':'background-dsp',main?'background-main-wasm-bytes':'background-wasm-bytes',main?'background-main-wasm-fft':'background-wasm-fft','sound-config','background-telescope-math',main?'background-main-orbits':'background-orbits',main?'background-main-processor':'background-processor'];
  for(const path of modules)vm.runInContext(fs.readFileSync(__dirname+'/../'+path+'.js','utf8').replace(/^import .*;$/gm,''),sandbox);
  const config=sandbox.SatelliteConfig.normalize(require('../config.json'));
  return {create:()=>new sandbox.Processor({processorOptions:{config,assetCount:1,blockSize:block}}),Resident:sandbox.SatelliteResidentPCM.ResidentPCM};
}
for(const [main,rate,block] of [[true,48000,128],[true,44100,128],[false,48000,1664],[false,44100,128]])test((main?'Main':'Realtime')+' '+rate+' Hz / '+block+': waits before playing, then matches memory PCM and releases only after retirement',()=>{
  const {create,Resident}=renderer(main,rate,block),p=create(),q=create(),port=makePort(),a=asset('a'),b=asset('a');
  a.length=b.length=48000*4+17;
  const pcm=Float32Array.from({length:a.length},(_,i)=>Math.sin(i*.054)*.07);
  p.residentPCM=new Resident(port,rate);p.residentPCM.add(a);b.pcm=pcm;
  const v=p.acquireVoice({id:'v'},'long',a,0),w=q.acquireVoice({id:'v'},'long',b,0);
  v.goal=w.goal=.8;v.wet=w.wet=.3;
  for(const voice of [v,w]){
    voice.filter.fill(0);voice.target.fill(0);voice.filter.fill(1,0,p.n);voice.filter.fill(1,2*p.n,3*p.n);voice.target.set(voice.filter);
  }
  p.renderVoice(v,0);assert.equal(p.events,0);assert.equal(v.sources.length,0);assert.ok(p.residentPCM.delayedStarts>0);
  assert.ok(p.dryL.every(x=>x===0));
  // Matching envelope history after the waiting block.
  w.next=block;q.renderVoice(w,0);
  complete(port,port.messages[0],pcm);
  v.next=w.next=block;
  // Prevent random repeat scheduling from affecting the equality comparison.
  for(const voice of [v,w]){voice.sources=[block,Math.round(rate*.8)];voice.next=Infinity;}
  const base=rate-2*block;
  for(let i=0;i<12;i++){
    for(const [proc,voice] of [[p,v],[q,w]]){
      for(const key of ['dryL','dryR','wetL','wetR'])proc[key].fill(0);
      proc.renderVoice(voice,base+i*block);
    }
    for(const key of ['dryL','dryR','wetL','wetR'])assert.deepEqual(p[key],q[key],key);
  }
  assert.equal(port.messages.length,1);
  p.retire(v);assert.equal(p.residentPCM.bytes,pcm.byteLength);
  p.releaseVoice(v);assert.equal(p.residentPCM.bytes,0);assert.equal(a.pcm,undefined);
});
