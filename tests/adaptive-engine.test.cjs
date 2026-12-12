const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../background-engine-policy.js');
const {audioMode,desired}=SatelliteEnginePolicy;
const android={userAgent:'Mozilla/5.0 (Linux; Android 14; A303OP; wv) Chrome/158.0 Line/26 IAB'};
const ios={userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)'};
test('Android WebView/Chrome and userAgentData use realtime audio; all other platforms keep main',()=>{
  assert.equal(audioMode(android,''),'realtime');
  assert.equal(audioMode({userAgentData:{platform:'Android'},userAgent:''},''),'realtime');
  for(const n of [ios,{userAgent:'Macintosh Chrome'},{userAgent:'Windows NT Chrome'},{userAgent:'Linux Chrome'}])assert.equal(audioMode(n,''),'main');
  for(const n of [android,ios]){
    for(const mode of ['buffered','motion','realtime','realtime-native','main'])assert.equal(audioMode(n,'?debug=1&audioEngine='+mode),mode);
    assert.equal(audioMode(n,'?debug=1&buffered=1'),'buffered');
    assert.equal(audioMode(n,'?debug=1&splitReverb=1'),'realtime');
    assert.equal(audioMode(n,'?engine=legacy'),'legacy');
  }
  assert.equal(audioMode(android,'?audioEngine=main'),'realtime');
  assert.equal(audioMode(ios,'?audioEngine=buffered'),'main');
  assert.equal(audioMode(android,'?debug=1&audioEngine=auto'),'realtime');
  assert.equal(audioMode(ios,'?debug=1&audioEngine=auto'),'main');
});
test('Android mode decision prioritizes hidden Sound Mode over orientation',()=>{
  assert.equal(desired(false,false),'buffered');assert.equal(desired(false,true),'motion');
  assert.equal(desired(true,true),'buffered');assert.equal(desired(true,false),'buffered');
});
function mixer(){
  let Processor;const messages=[],retired=[];
  const env={sampleRate:1000,AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>messages.push(m)};}},registerProcessor:(_,p)=>Processor=p};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-engine-mixer.js','utf8'),env);
  const p=new Processor(),control=m=>p.port.onmessage({data:m});
  const real={postMessage:m=>retired.push([0,m])},buffer={postMessage:m=>retired.push([1,m])},motion={postMessage:m=>retired.push([2,m])};
  control({type:'attach',index:0,channel:real});control({type:'attach',index:1,channel:buffer});control({type:'attach',index:2,channel:motion});
  const render=n=>{
    const r=()=>new Float32Array(n).fill(1),b=()=>new Float32Array(n).fill(.25),o=[new Float32Array(n),new Float32Array(n)];
    const v=()=>new Float32Array(n).fill(.5);p.process([[r(),r()],[b(),b()],[v(),v()]],[o]);return o[0];
  };
  return {p,messages,retired,render,control,ready:token=>buffer.onmessage({data:{type:'buffer-ready',token}}),low:token=>buffer.onmessage({data:{type:'buffer-low',token}}),motionReady:token=>motion.onmessage({data:{type:'buffer-ready',token}}),fallbackReady:token=>real.onmessage({data:{type:'fallback-ready',token}})};
}
test('background handoff waits for PCM, then crossfades and retires realtime without main-thread calls',()=>{
  const m=mixer();m.control({type:'select',index:0,token:1,initial:true});assert.ok(m.render(20).every(x=>x===1));
  m.control({type:'select',index:1,token:2});assert.ok(m.render(1000).every(x=>x===1));assert.equal(m.messages.length,0);
  m.ready(1);assert.ok(m.render(20).every(x=>x===1)); // stale readiness does not switch
  m.ready(2);assert.equal(m.messages[0].type,'switched');
  const a=m.render(350);assert.ok(a[0]>.99);assert.ok(a[175]>.6&&a[175]<.65);assert.ok(a.at(-1)<.26);
  assert.equal(m.render(10)[0],.25);assert.equal(m.retired[0][0],0);assert.equal(m.retired[0][1].token,2);
  m.control({type:'select',index:0,token:3});const c=m.render(350);assert.ok(c[0]<.26);assert.ok(c.at(-1)>.99);
  assert.equal(m.retired[1][0],1);
});
test('pending buffer handoff can be canceled and late readiness cannot switch',()=>{
  const m=mixer();m.control({type:'select',index:0,token:1,initial:true});
  m.control({type:'select',index:1,token:2});m.control({type:'cancel',index:0});
  m.ready(2);assert.ok(m.render(500).every(x=>x===1));assert.equal(m.retired.length,0);
});
test('Android controller stops sensors and selects buffered on hide, without restoring sensor mode on show',()=>{
  let hidden=false,motion=true,stops=0;
  const env={window:{SatelliteBackgroundSound:class{constructor(){} renderDiagnostics(){}}},SatelliteEnginePolicy,
    document:{get hidden(){return hidden;}}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-adaptive-sound.js','utf8'),env);
  const s=new env.window.SatelliteAdaptiveSound({motionMode:()=>motion,onBackground:()=>{motion=false;stops++;}});
  const commands=[],stage=(kind)=>({kind,buffered:kind!=='realtime',active:kind==='motion',sync(){},resetReverb(){},sendControl:m=>commands.push([kind,m.type,m.token])});
  const r=stage('motion'),b=stage('buffered');s.stages.set('motion',r);s.stages.set('buffered',b);
  s.currentStage=r;s.active=true;s.ctx={state:'running'};s.intervals=[];
  s.engineMixer={port:{postMessage:m=>commands.push(['mixer',m.type,m.index])}};
  assert.equal(s.desiredEngine(),'motion');hidden=true;s.visibility();
  assert.equal(stops,1);assert.equal(motion,false);assert.equal(s.pendingStage,b);
  assert.ok(commands.some(x=>x[0]==='buffered'&&x[1]==='start'));
  hidden=false;s.visibility();assert.equal(s.desiredEngine(),'buffered');assert.equal(stops,1);
});

test('buffered player signals only when the prefill is actually playable and accepts audio-thread retirement',()=>{
  let P;const messages=[],producer=[];
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-buffered-player.js','utf8'),{
    sampleRate:1000,AudioWorkletProcessor:class{constructor(){this.port={postMessage(){}};}},registerProcessor:(_,p)=>P=p,Float32Array
  });
  const p=new P({processorOptions:{chunk:8,capacity:6,prefill:16}});
  const channel={postMessage:m=>producer.push(m)},engineChannel={postMessage:m=>messages.push(m)};
  p.port.onmessage({data:{type:'attach',channel}});p.port.onmessage({data:{type:'engine-channel',channel:engineChannel}});
  p.receive({type:'begin',generation:1,token:3});
  const packet=()=>({type:'pcm',generation:1,buffer:new Float32Array(16).fill(.5).buffer});
  const render=()=>p.process([],[[new Float32Array(8),new Float32Array(8)]]);
  p.receive(packet());render();assert.equal(messages.length,0);
  p.receive(packet());render();assert.equal(messages[0].type,'buffer-ready');assert.equal(messages[0].token,3);
  engineChannel.onmessage({data:{type:'retire-engine',token:2}});assert.ok(p.active); // newer generation survived
  engineChannel.onmessage({data:{type:'retire-engine',token:4}});assert.equal(p.active,false);
  assert.ok(producer.some(m=>m.type==='retire'&&m.generation===1));assert.equal(p.queued,0);
});

test('low PCM while hidden starts standby realtime without main thread and retires depleted producer',()=>{
  const m=mixer();m.control({type:'select',index:1,token:4,initial:true});m.ready(4);
  m.low(4);assert.equal(m.retired.length,0); // foreground unaffected
  m.control({type:'visibility',hidden:true});m.low(3);assert.equal(m.retired.length,0);
  m.low(4);assert.equal(m.retired[0][1].type,'fallback-start');
  assert.equal(m.render(300)[0],.25);m.fallbackReady(3);assert.equal(m.messages.length,0);
  m.fallbackReady(4);assert.equal(m.messages[0].type,'fallback');assert.equal(m.messages[0].reason,'buffer-low');
  assert.ok(m.render(350).at(-1)>.99);assert.equal(m.retired[1][0],1);assert.equal(m.retired[1][1].type,'retire-engine');
});
test('hidden initial buffer startup timeout also permits realtime recovery',()=>{
  const m=mixer();m.control({type:'select',index:1,token:6,initial:true});m.control({type:'visibility',hidden:true});
  m.render(5000);assert.equal(m.retired[0][1].type,'fallback-start');
  m.fallbackReady(6);assert.equal(m.messages[0].reason,'buffer-start-timeout');
});
test('Android automatic background mode overrides foreground diagnostic engine selection',()=>{
  let hidden=false;const env={window:{SatelliteBackgroundSound:class{}},SatelliteEnginePolicy,document:{get hidden(){return hidden;}}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-adaptive-sound.js','utf8'),env);
  const s=new env.window.SatelliteAdaptiveSound({motionMode:()=>false});s.debugOverride='realtime';
  assert.equal(s.desiredEngine(),'realtime');hidden=true;assert.equal(s.desiredEngine(),'buffered');
  s.backgroundFallback=true;assert.equal(s.desiredEngine(),'realtime');
});

test('motion stage waits for its own PCM, not the long-buffer token, and retires old stage',()=>{
  const m=mixer();m.control({type:'select',index:1,token:1,initial:true});
  m.control({type:'select',index:2,token:2});m.ready(2);
  assert.ok(m.render(100).every(x=>x===.25));m.motionReady(2);
  assert.equal(m.messages[0].index,2);m.render(350);assert.equal(m.retired[0][0],1);assert.equal(m.render(1)[0],.5);
  m.control({type:'select',index:1,token:3});m.motionReady(3);
  assert.equal(m.render(1)[0],.5);m.ready(3);m.render(350);
  assert.equal(m.retired[1][0],2);assert.equal(m.render(1)[0],.25);
});
