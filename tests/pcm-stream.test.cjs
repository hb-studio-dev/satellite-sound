const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../background-pcm-stream.js');
const {PCMStream,sample}=SatellitePCMStream;
const makePort=()=>({messages:[],postMessage(m){this.messages.push(m);},send(m){this.onmessage({data:m});},ack(){this.send({type:'plan-ack'});}});
const makeAsset=(id,length=48000*15)=>({id,url:id,rate:48000,chunk:48000,length,head:new Float32Array(Math.min(48000,length)).fill(.1)});
function deliver(stream,port,job,fill=.2){
  const a=stream.assets.get(job.id);
  port.send({type:'chunk',id:job.id,index:job.index,pcm:new Float32Array(Math.min(a.chunk,a.length-job.index*a.chunk)).fill(fill)});
}
test('head only, active lookahead, retirement, stop and stale result eviction',()=>{
  const p=makePort(),s=new PCMStream(p,48000),a=makeAsset('a'),b=makeAsset('b');
  s.add(a);s.add(b);assert.equal(s.bytes,2*48000*4);
  const v={asset:a,sources:[0],next:15*48000};
  s.refresh([v],[],0);
  const jobs=p.messages.at(-1).jobs;
  assert.deepEqual(jobs.map(j=>j.index),[1,2,3,4]);
  assert.ok(jobs.every(j=>j.id==='a'));p.ack();
  for(const j of jobs)deliver(s,p,j);
  assert.equal(s.bytes,6*48000*4);assert.equal(sample(a,47999),a.chunks[0][47999]);assert.equal(sample(a,48000),a.chunks[1][0]);
  s.refresh([v],[],6*48000);
  assert.ok(!a.chunks[1]&&!a.chunks[2]&&!a.chunks[3]&&!a.chunks[4]);
  assert.ok(a.chunks[0]&&b.chunks[0]);assert.equal(s.bytes,2*48000*4);
  p.ack();const jobs2=p.messages.at(-1).jobs;
  assert.deepEqual(jobs2.map(j=>j.index),[5,6,7,8,9,10]);
  s.refresh([], [{...v,retired:true}],6*48000);
  assert.ok(s.wanted.size>0);s.clear(6*48000);
  for(const j of jobs2)deliver(s,p,j);
  assert.equal(s.bytes,2*48000*4);assert.equal(s.pending.size,0);
});
test('overlapping repeat heads, future start and short final chunk',()=>{
  const p=makePort(),s=new PCMStream(p,48000),a=makeAsset('a',48000*10+15);
  s.add(a);
  s.refresh([{asset:a,sources:[0,7*48000],next:16*48000}],[],8*48000);
  const jobs=p.messages.at(-1).jobs;
  assert.ok(jobs.some(j=>j.index===1));
  assert.ok(jobs.some(j=>j.index===10));
  for(const j of jobs)deliver(s,p,j);
  assert.equal(a.chunks[10].length,15);
  assert.equal(sample(a,a.length),0);
  assert.ok(Number.isNaN(sample(a,6*48000)));
});
test('suspended reader keeps only one in-flight plan plus latest replacement',()=>{
  const p=makePort(),s=new PCMStream(p,48000),a=makeAsset('a',48000*100);s.add(a);
  const v={asset:a,sources:[0],next:Infinity};
  for(let f=0;f<60*48000;f+=48000)s.refresh([v],[],f);
  assert.equal(p.messages.length,1);assert.ok(s.latestPlan);
  p.ack();assert.equal(p.messages.length,2);
  assert.ok(p.messages[1].jobs.every(j=>j.index>50));
  s.clear(60*48000);p.ack();assert.deepEqual(p.messages.at(-1).jobs,[]);
});
test('failed read waits before retry, accepts valid data only, no unbounded buffer',()=>{
  const p=makePort(),s=new PCMStream(p,48000),a=makeAsset('a');s.add(a);
  const v={asset:a,sources:[0],next:Infinity};s.refresh([v],[],0);p.ack();
  p.send({type:'read-error',id:'a',index:1,message:'evicted'});
  s.refresh([v],[],100);assert.equal(p.messages.length,1);
  s.refresh([v],[],48000);assert.equal(p.messages.length,2);
  assert.ok(p.messages.at(-1).jobs.some(j=>j.index===1&&j.retry));
  p.send({type:'chunk',id:'a',index:1,pcm:new Float32Array(8)});
  assert.equal(s.errors,2);assert.equal(s.bytes,48000*4);
  deliver(s,p,{id:'a',index:1});assert.equal(s.bytes,2*48000*4);
  deliver(s,p,{id:'a',index:1});assert.equal(s.bytes,2*48000*4);
});
global.satellite=require('../vendor/satellite.min.js');global.sampleRate=48000;
global.AudioWorkletProcessor=class{constructor(){this.port={postMessage(){}};}};
let Processor;global.registerProcessor=(n,p)=>Processor=p;
for(const f of ['background-dsp','background-wasm-bytes','background-wasm-fft','sound-config','background-telescope-math','background-orbits'])require('../'+f+'.js');
vm.runInThisContext(fs.readFileSync(__dirname+'/../background-processor.js','utf8').replace(/^import .*;$/gm,''));
const config=SatelliteConfig.normalize(require('../config.json'));
function renderSetup(rate,stream){
  global.sampleRate=rate;const p=new Processor({processorOptions:{config,assetCount:1}});
  const pcm=Float32Array.from({length:48000*3+23},(_,i)=>Math.sin(i*.054)*.07);
  const asset={id:'a',url:'a',rate:48000,length:pcm.length,chunk:48000};
  if(stream){
    const port=makePort();p.stream=new PCMStream(port,rate);
    asset.head=pcm.slice(0,48000);p.stream.add(asset);
    for(let i=1;i<4;i++)asset.chunks[i]=pcm.slice(i*48000,(i+1)*48000);
  }else asset.pcm=pcm;
  const v=p.acquireVoice({id:'v'},'long',asset,0);
  v.sources=[0,Math.round(rate*.8)];v.next=Infinity;v.goal=.8;v.wet=.3;
  v.filter.fill(0);v.target.fill(0);
  v.filter.fill(1,0,p.n);v.filter.fill(1,2*p.n,3*p.n);v.target.set(v.filter);
  return {p,v};
}
for(const rate of [48000,44100])test('streaming and main PCM/DSP match sample-for-sample at '+rate+' Hz',()=>{
  const original=renderSetup(rate,false),stream=renderSetup(rate,true);
  const base=rate-256;
  for(let i=0;i<16;i++){
    const frame=base+i*128;
    for(const {p,v} of [original,stream]){
      p.dryL.fill(0);p.dryR.fill(0);p.wetL.fill(0);p.wetR.fill(0);p.renderVoice(v,frame);
    }
    for(const key of ['dryL','dryR','wetL','wetR'])assert.deepEqual(stream.p[key],original.p[key],key);
    assert.equal(stream.v.meter,original.v.meter);
  }
  assert.equal(stream.p.stream.missingFrames,0);
});
test('missing chunk pauses source clock and resumes continuously even before fade-out completes',()=>{
  const {p,v}=renderSetup(48000,true);v.sources=[0];delete v.asset.chunks[1];
  p.renderVoice(v,47872);p.renderVoice(v,48000);
  assert.equal(p.stream.missingFrames,128);assert.equal(v.sources[0],128);
  assert.ok(v.streamStalled);assert.ok(v.streamGain>0);
  const boundary=v.streamLast;
  v.asset.chunks[1]=new Float32Array(48000).fill(.1);
  p.renderVoice(v,48128);
  assert.equal(v.streamStalled,false);
  assert.equal(v.history[p.n-128],Math.fround(boundary));
  assert.equal(v.sources[0],128);assert.ok(p.dryL.every(Number.isFinite));
  for(let f=48256;f<48768;f+=128)p.renderVoice(v,f);
  assert.equal(v.streamGain,1);assert.equal(v.streamRecovering,false);
  assert.equal(p.stream.stallEvents,1);
});
test('new occurrences wait for a two-second prefix; already sounding occurrences are not paused',()=>{
  const {p,v}=renderSetup(48000,true);v.sources=[];v.next=0;
  const second=v.asset.chunks[1];delete v.asset.chunks[1];
  p.renderVoice(v,0);assert.equal(p.events,0);assert.equal(v.sources.length,0);assert.equal(p.stream.delayedStarts,1);
  v.asset.chunks[1]=second;p.renderVoice(v,128);
  assert.equal(p.events,1);assert.equal(v.sources[0],128);
  // A repeat is due but its prefix has not been prefetched. The active
  // source is well past that prefix, so it must continue independently.
  v.sources=[0];v.next=120000;delete v.asset.chunks[1];
  p.renderVoice(v,120000);
  assert.equal(p.events,1);assert.equal(v.sources[0],0);assert.equal(p.stream.stallEvents,0);
  assert.ok(p.dryL.some(x=>x!==0));
});
test('many long assets keep only the four-second active windows; retirement releases them',()=>{
  const port=makePort(),s=new PCMStream(port,48000),assets=Array.from({length:80},(_,i)=>makeAsset('asset'+i,48000*60));
  for(const a of assets)s.add(a);
  const pinned=s.bytes,voices=assets.slice(0,30).map(a=>({asset:a,sources:[0],next:Infinity}));
  s.refresh(voices,[],0);for(const job of port.messages.at(-1).jobs)deliver(s,port,job);port.ack();
  assert.equal(s.bytes-pinned,30*4*48000*4);
  s.refresh(voices,[],10*48000);
  for(const job of port.messages.at(-1).jobs)deliver(s,port,job);port.ack();
  assert.ok(s.bytes-pinned<=30*6*48000*4);
  s.clear(10*48000);assert.equal(s.bytes,pinned);
  assert.ok(s.peak<assets.reduce((n,a)=>n+a.length*4,0));
});
test('producer requests head lazily, gates entire active range, and releases everything on stop',()=>{
  const p=makePort(),s=new PCMStream(p,48000,{pinHeads:false,producer:true}),a=makeAsset('a');
  delete a.head;s.add(a);assert.equal(s.bytes,0);
  const v={asset:a,sources:[],next:0};
  s.refresh([v],[],0);const jobs=p.messages.at(-1).jobs;assert.equal(jobs[0].index,0);
  assert.equal(s.readyFor([v],[],0,8192),false);
  deliver(s,p,jobs[0]);assert.equal(s.readyFor([v],[],0,8192),true);
  v.sources=[0];v.next=Infinity;
  assert.equal(s.readyFor([v],[],47000,8192),false);
  deliver(s,p,jobs[1]);assert.equal(s.readyFor([v],[],47000,8192),true);
  s.clear(48000);assert.equal(s.bytes,0);assert.ok(!a.chunks[0]);
});
test('bounded emergency reserve is still playable after reader is unavailable',()=>{
  const p=makePort(),s=new PCMStream(p,48000),a=makeAsset('reserve',48000*3);
  a.reserve=[new Float32Array(48000).fill(.3),new Float32Array(48000).fill(.4)];
  s.add(a);assert.equal(s.reserveBytes,96000*4);
  const v={asset:a,sources:[0],next:Infinity};
  s.refresh([v],[],48000*2);s.clear(48000*3);
  assert.equal(s.bytes,144000*4);assert.ok(Math.abs(sample(a,100000)-.4)<1e-6);
  assert.equal(s.readyFor([v],[],48000,48000),true);
});
