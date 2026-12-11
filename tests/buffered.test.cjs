const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {Worker,MessageChannel}=require('node:worker_threads'),{pathToFileURL}=require('node:url'),path=require('node:path');
require('../background-dsp.js');require('../background-buffered-reverb.js');require('../sound-config.js');
const {BufferedReverb,irScale}=SatelliteBufferedReverb;
function direct(input,ir,i){let x=0;for(let j=0;j<ir.length&&j<=i;j++)x+=(input[i-j]||0)*ir[j];return x;}
test('partitioned reverb retains full stereo impulse response at every chunk boundary and resets tails',()=>{
  const B=64,L=193,T=B*12;
  const ir=[Float32Array.from({length:L},(_,i)=>Math.cos(i*.1)*Math.exp(-i/100)*.2),Float32Array.from({length:L},(_,i)=>Math.sin(i*.13)*Math.exp(-i/80)*.3)];
  const input=[Float32Array.from({length:T},(_,i)=>i<400?Math.sin(i*.07)*.1:0),Float32Array.from({length:T},(_,i)=>i<400?Math.cos(i*.11)*.1:0)];
  const rv=new BufferedReverb(ir,48000,B,false);
  for(let o=0;o<T;o+=B){
    const out=[new Float32Array(B).fill(.03),new Float32Array(B).fill(.02)];
    rv.process(input.map(c=>c.subarray(o,o+B)),out);
    for(let ch=0;ch<2;ch++)for(let j=0;j<B;j++)assert.ok(Math.abs(out[ch][j]-((ch===0?.03:.02)+direct(input[ch],ir[ch],o+j)))<3e-6);
  }
  rv.reset();const silence=[new Float32Array(B),new Float32Array(B)];rv.process(silence,silence.map(c=>c.slice()));
  const out=silence.map(c=>c.slice());rv.process(silence,out);assert.ok(out.every(c=>c.every(v=>v===0)));
  assert.ok(Math.abs(irScale([new Float32Array([.5,.5])],48000)-.00125/.5*44100/48000)<1e-12);
});
test('mono and four-channel reverb route stereo inputs without truncating channels',()=>{
  const B=16,wet=[new Float32Array(B),new Float32Array(B)];wet[0][0]=1;wet[1][0]=2;
  for(const impulses of [[1],[1,2,3,4]]){
    const rv=new BufferedReverb(impulses.map(x=>new Float32Array([x])),48000,B,false),out=[new Float32Array(B),new Float32Array(B)];
    rv.process(wet,out);
    const expected=impulses.length===1?[1,2]:[7,10];assert.ok(Math.abs(out[0][0]-expected[0])<1e-6);assert.ok(Math.abs(out[1][0]-expected[1])<1e-6);
  }
});
function player(chunk,capacity,prefill,rate=48000,motion=false){
  let P;const outbound=[];
  const scope={AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>outbound.push(m)};}},registerProcessor:(_name,c)=>P=c,sampleRate:rate,currentTime:0,Float32Array};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../background-buffered-player.js'),'utf8'),scope);
  const p=new P({processorOptions:{chunk,capacity,prefill,motion}});
  return {p,outbound};
}
function render(p,length){
  const out=[new Float32Array(length),new Float32Array(length)];assert.equal(p.process([], [out]),true);return out;
}
function packet(gen,n,value){const data=new Float32Array(n*2);data.fill(value,0,n);data.fill(-value,n);return {type:'pcm',generation:gen,buffer:data.buffer};}
test('player waits for prefill, preserves stereo order, recycles bounded buffers and recovers from underrun',()=>{
  const {p}=player(8,3,16,1000),recycled=[];
  p.channel={postMessage:m=>recycled.push(m.buffer)};
  p.receive({type:'begin',generation:1});
  p.receive(packet(1,8,.1));assert.ok(render(p,8)[0].every(v=>v===0));assert.equal(p.underruns,0);
  p.receive(packet(1,8,.2));p.receive(packet(1,8,.3));
  const out=render(p,24);assert.ok(Math.abs(out[0][23]-.3)<1e-6);assert.ok(Math.abs(out[1][23]+.3)<1e-6);
  assert.equal(recycled.length,3);assert.equal(p.playedFrames,24);
  const gap=render(p,16);assert.equal(p.underruns,1);assert.equal(p.playing,false);assert.equal(gap[0].at(-1),0);
  p.receive(packet(1,8,.4));assert.ok(render(p,8)[0].every(v=>v===0));
  p.receive(packet(1,8,.5));render(p,16);assert.equal(p.underruns,1);assert.equal(p.playedFrames,40);
  p.receive({type:'begin',generation:2});p.receive(packet(1,8,.9));assert.equal(p.queued,0);assert.equal(p.underruns,0);
  p.receive(packet(2,8,.6));p.receive({type:'stop',generation:2});assert.equal(p.queued,0);assert.ok(render(p,16)[0].every(v=>v===0));
});
for(const streamed of [false,true])for(const motion of [false,true])test('real dedicated worker transfers '+(motion?'motion dry/wet PCM with playback metadata':'precomputed PCM')+(streamed?' from delayed PCM reader':' from memory')+' directly into the playback queue', {timeout:20000},async()=>{
  const url=pathToFileURL(path.join(__dirname,'../background-buffered-worker.js')).href;
  const worker=new Worker(`const {parentPort}=require('node:worker_threads');globalThis.onmessage=null;globalThis.postMessage=m=>parentPort.postMessage(m);import(${JSON.stringify(url)}).then(()=>parentPort.on('message',m=>globalThis.onmessage({data:m}))).catch(e=>{throw e});`,{eval:true});
  const chunk=motion?1536:512,capacity=8,prefill=4*chunk,{p,outbound}=player(chunk,capacity,prefill,48000,motion),channel=new MessageChannel(),messages=[];
  p.channel=channel.port1;channel.port1.onmessage=({data:m})=>p.receive(m);
  const reader=new MessageChannel();const source=Float32Array.from({length:12000},(_,i)=>Math.sin(i*.04)*.2);let requests=0;
  reader.port1.onmessage=({data:m})=>{reader.port1.postMessage({type:'plan-ack'});for(const j of m.jobs){requests++;setTimeout(()=>{const pcm=source.slice(j.index*2400,(j.index+1)*2400);reader.port1.postMessage({type:'chunk',id:j.id,index:j.index,pcm},[pcm.buffer]);},40);}};
  let failure;worker.on('error',e=>failure=e);worker.on('message',m=>{messages.push(m);if(m.type==='error')failure=Error(m.message);});
  const wait=async(pred)=>{const deadline=Date.now()+8000;while(!pred()){if(failure)throw failure;if(Date.now()>deadline)throw Error('Worker timeout: '+JSON.stringify(messages.slice(-3)));await new Promise(r=>setTimeout(r,10));}};
  try{
    const config=SatelliteConfig.normalize(require('./fixtures/reference-config.json')),cfg={...config,entryDelayMin:0,entryDelayMax:0,masterFadeIn:0};
    const ir=[new Float32Array([1,.5,0,.25]),new Float32Array([1,.2])];
    // Same length stereo IR, current configuration is transferred once.
    ir[1]=new Float32Array([1,.2,0,0]);
    const block=motion?1536:128,n=SatelliteDSP.fftSize(48000,block),bank=new Float32Array(9*36*n*4);
    for(let i=0;i<9*36;i++){bank.fill(1,i*n*4,i*n*4+n);bank.fill(1,i*n*4+2*n,i*n*4+3*n);}
    worker.postMessage({type:'init',rate:48000,chunk,capacity,channel:channel.port2,ir:motion?null:ir,motion,processorOptions:{config:cfg,assetCount:1,blockSize:block,dsp:'auto'}},[channel.port2]);
    if(streamed){
      worker.postMessage({type:'assets-begin',bank,streamPort:reader.port2,pinHeads:false},[bank.buffer,reader.port2]);
      worker.postMessage({type:'asset',kind:'short',asset:{id:'short',url:'short',rate:48000,chunk:2400,length:source.length}});
    }else{
      worker.postMessage({type:'assets-begin',bank},[bank.buffer]);
      worker.postMessage({type:'asset',kind:'short',asset:{url:'short',rate:48000,pcm:source}});
    }
    worker.postMessage({type:'assets-end'});
    await wait(()=>messages.some(m=>m.type==='ready'));
    const start=Math.floor(Date.now()/60000)*60000,data=new Float32Array(33*3);
    for(let i=0;i<33;i++)data.set([7000,0,0],i*3);
    for(const m of [{type:'records-begin'},{type:'records-chunk',records:[{id:'one',orbit:'other'}]},{type:'records-end'},
      {type:'orbit-data',keys:['server:'+start],blocks:[{start,data}]},{type:'observer',observer:{latitude:0,longitude:0,height:0}},
      {type:'control',heading:0,fov:40,pose:null},{type:'start'}])worker.postMessage(m);
    await wait(()=>p.count===capacity);
    let peak=0;for(let i=0;i<20;i++){
      const out=render(p,chunk);for(const c of out)for(const v of c){assert.ok(Number.isFinite(v));peak=Math.max(peak,Math.abs(v));}
      await wait(()=>p.count===capacity);
    }
    if(motion)assert.ok(outbound.some(m=>m.type==='motion-state'&&Number.isFinite(m.orbitTime)&&m.meters.length));
    assert.ok(peak>.001,'PCM is audible');assert.equal(p.underruns,0);assert.equal(p.playedFrames,20*chunk);
    assert.ok(messages.some(m=>m.type==='producer-status'));
    if(streamed){
      worker.postMessage({type:'snapshot',id:73});await wait(()=>messages.some(m=>m.type==='telemetry'&&m.id===73));
      const t=messages.find(m=>m.id===73);
      assert.ok(requests>0);assert.equal(t.pcm.missingSourceFrames,0);
      assert.ok(messages.some(m=>m.type==='producer-status'&&m.streamWaits>0));
    }
    worker.postMessage({type:'stop'});await wait(()=>!p.active);assert.equal(p.queued,0);
    if(streamed)assert.equal(messages.filter(m=>m.type==='pcm-status').at(-1).pcm.pcmBytes,0);
    worker.postMessage({type:'start'});await wait(()=>p.count===capacity);assert.equal(p.generation,2);
  }finally{channel.port1.close();reader.port1.close();if(!streamed)reader.port2.close();await worker.terminate();}
});
