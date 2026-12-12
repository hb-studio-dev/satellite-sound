const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../background-motion-sync.js');
require('../background-telescope-math.js');
const {MotionTimeline,outputTime}=SatelliteMotionSync;
const basin=SatelliteTelescope.basis(SatelliteTelescope.quaternion(0,30,0));
test('visual playback waits for the device output clock, ignores old generation, freezes on underrun',()=>{
  const t=new MotionTimeline();t.reset(9);
  const state={token:9,contextTime:3,orbitTime:1000,heading:350,pose:basin,meters:[['a',.25]]};
  t.push({...state,token:8});assert.equal(t.at(4),null);
  t.push(state);t.push({...state,contextTime:3.032,orbitTime:1032,heading:10,meters:[['a',.8]]});
  assert.equal(t.at(2.999),null);
  const midway=t.at(3.016);
  assert.ok(Math.abs(midway.heading-360)<1e-7);
  assert.equal(midway.meters[0][1],.25);assert.ok(Math.abs(midway.orbitTime-1016)<1e-7);
  assert.equal(t.at(3.033).meters[0][1],.8);
  assert.equal(t.at(4).orbitTime,1064);assert.ok(t.diagnostics().maxStateStalenessMs>900);
  t.reset(10);assert.equal(t.at(4),null);
});
test('uses output timestamp, with hardware/output latency fallback',()=>{
  assert.equal(outputTime({currentTime:4,baseLatency:.1,outputLatency:.2,getOutputTimestamp:()=>({contextTime:3.5})}),3.5);
  assert.ok(Math.abs(outputTime({currentTime:4,baseLatency:.1,outputLatency:.2})-3.7)<1e-10);
});
test('motion PCM output includes matching dry/wet and emits metadata only at playback',()=>{
  let P;const messages=[],env={currentTime:5,sampleRate:48000,AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>messages.push(m)};}},registerProcessor:(_,p)=>P=p};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-buffered-player.js','utf8'),env);
  const chunk=1536,p=new P({processorOptions:{motion:true,chunk,capacity:8,prefill:6*chunk}});
  p.channel={postMessage(){}};p.receive({type:'begin',generation:1,token:7});
  const packet=i=>{const data=new Float32Array(chunk*4);for(let c=0;c<4;c++)data.fill((c+1)/10,c*chunk,(c+1)*chunk);return {type:'pcm',generation:1,buffer:data.buffer,visual:{orbitTime:1000+i*32,pose:basin,heading:45,meters:[['a',i/10]]}};};
  const render=()=>{const out=Array.from({length:2},()=>[new Float32Array(128),new Float32Array(128)]);p.process([],out);env.currentTime+=128/48000;return out;};
  for(let i=0;i<5;i++)p.receive(packet(i));render();assert.ok(!messages.some(m=>m.type==='motion-state'));
  p.receive(packet(5));render();assert.equal(messages.filter(m=>m.type==='motion-state').length,1);
  for(let i=0;i<4;i++)render();const out=render();
  assert.ok(Math.abs(out[0][0][127]-.1)<1e-6);
  assert.ok(Math.abs(out[1][1][127]-.4)<1e-6);
  const state=messages.find(m=>m.type==='motion-state');assert.equal(state.orbitTime,1000);assert.equal(state.token,7);
  assert.ok(state.contextTime>5);
  assert.equal(p.underruns,0);
});
