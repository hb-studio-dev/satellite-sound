const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {Worker,MessageChannel}=require('node:worker_threads'),{pathToFileURL}=require('node:url'),path=require('node:path');
require('../background-dsp.js');require('../background-buffered-reverb.js');
const {BufferedReverb}=SatelliteBufferedReverb;
function setup(chunk,delayBlocks,capacity){
  let P;const messages=[];
  const env={AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>messages.push(m)};}},registerProcessor:(_,p)=>P=p,Float32Array};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../background-late-reverb-player.js'),'utf8'),env);
  return {p:new P({processorOptions:{chunk,delayBlocks,capacity}}),messages};
}
function render(p,input){
  const out=input.map(c=>new Float32Array(c.length));p.process([input],[out]);return out;
}
test('early and Worker late convolution sum to the original full impulse response, across nonaligned quanta',async()=>{
  const chunk=32,delayBlocks=4,capacity=12,split=chunk*delayBlocks,T=chunk*30;
  const ir=[Float32Array.from({length:split+117},(_,i)=>Math.cos(i*.1)*Math.exp(-i/90)*.2),Float32Array.from({length:split+117},(_,i)=>Math.sin(i*.07)*Math.exp(-i/100)*.1)];
  const {p}=setup(chunk,delayBlocks,capacity),channel=new MessageChannel(),url=pathToFileURL(path.join(__dirname,'../background-late-reverb-worker.js')).href;
  const worker=new Worker(`const {parentPort}=require('node:worker_threads');globalThis.self=globalThis;globalThis.postMessage=m=>parentPort.postMessage(m);import(${JSON.stringify(url)}).then(()=>parentPort.on('message',m=>globalThis.onmessage({data:m}))).catch(e=>{throw e});`,{eval:true});
  let failure,ready=false,returned=0;
  worker.on('error',e=>failure=e);worker.on('message',m=>{if(m.type==='ready')ready=true;else if(m.type==='error')failure=Error(m.message);});
  p.port.onmessage({data:{type:'attach',channel:channel.port1}});
  channel.port1.onmessage=({data:m})=>{returned++;p.receive(m);};
  const wait=async(pred)=>{const end=Date.now()+5000;while(!pred()){if(failure)throw failure;if(Date.now()>end)throw Error('late worker timeout');await new Promise(r=>setTimeout(r,1));}};
  try{
    worker.postMessage({type:'init',rate:48000,chunk,ir:ir.map(c=>c.slice(split)),channel:channel.port2},[channel.port2]);await wait(()=>ready);
    p.port.onmessage({data:{type:'start'}});
    const input=[Float32Array.from({length:T},(_,i)=>i<250?Math.cos(i*.11)*.3:0),Float32Array.from({length:T},(_,i)=>i<300?Math.sin(i*.03)*.4:0)];
    const result=input.map(c=>new Float32Array(T));
    for(let at=0;at<T;){
      const end=Math.min(T,at+19),out=render(p,input.map(c=>c.subarray(at,end)));
      for(let ch=0;ch<2;ch++)result[ch].set(out[ch],at);
      at=end;await wait(()=>returned>=Math.floor(at/chunk));
    }
    const early=new BufferedReverb(ir.map(c=>c.slice(0,split)),48000,chunk,false),full=new BufferedReverb(ir,48000,chunk,false);
    let max=0;
    for(let at=0;at<T;at+=chunk){
      const wet=input.map(c=>c.subarray(at,at+chunk)),a=wet.map(()=>new Float32Array(chunk)),b=wet.map(()=>new Float32Array(chunk));
      early.process(wet,a);full.process(wet,b);
      for(let ch=0;ch<2;ch++)for(let i=0;i<chunk;i++)max=Math.max(max,Math.abs(b[ch][i]-a[ch][i]-result[ch][at+i]));
    }
    assert.ok(max<3e-6,'split error '+max);assert.equal(p.misses,0);assert.equal(p.dropped,0);assert.equal(p.stale,0);
    console.log('split reverb max absolute difference:',max);
    p.port.onmessage({data:{type:'stop'}});assert.equal(p.pool.length,capacity);
    p.port.onmessage({data:{type:'start'}});assert.equal(p.generation,2);assert.equal(p.index,0);assert.ok(render(p,[new Float32Array(13),new Float32Array(13)]).every(c=>c.every(x=>x===0)));
  }finally{channel.port1.close();await worker.terminate();}
});
test('missed tail packets stay silent, late packets are recycled and restart rejects stale generations',()=>{
  const B=8,{p}=setup(B,2,6),packets=[];
  p.port.onmessage({data:{type:'attach',channel:{postMessage:m=>{if(m.type==='wet')packets.push(m);}}}});
  p.port.onmessage({data:{type:'start'}});
  const zero=[new Float32Array(B),new Float32Array(B)];
  for(let i=0;i<3;i++)assert.ok(render(p,zero)[0].every(x=>x===0));
  assert.equal(p.misses,1);const packet=packets[0];new Float32Array(packet.buffer).fill(1);
  p.receive({...packet,type:'tail'});assert.equal(p.stale,1);
  assert.ok(render(p,zero)[0].every(x=>x===0));assert.equal(p.misses,2);
  p.port.onmessage({data:{type:'start'}});p.receive({...packets[1],type:'tail'});
  assert.ok(render(p,zero)[0].every(x=>x===0));assert.equal(p.misses,0);assert.equal(p.ready.filter(Boolean).length,0);
});
