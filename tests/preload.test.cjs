const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function mock(search='',{audioMode,android=false,onBackground}={}){
  const fetched=[],decoded=[],messages=[],workletOptions=[];
  let realtime=0,modules=0;
  const status={},label={},progress={removeAttribute(){}},loading={querySelector:()=>label};
  const button={};
  class Offline{
    async decodeAudioData(bytes){
      decoded.push(bytes);
      return {sampleRate:48000,numberOfChannels:1,getChannelData:()=>new Float32Array([.1,.2])};
    }
  }
  class Base{
    constructor(options){Object.assign(this,options);this.ready=false;this.busy=false;this.preloadPromise=this.preload();}
    report(message){this.status.textContent=message;}
  }
  const window={SatelliteEnginePolicy:{isAndroid:()=>android},SatelliteSound:Base,SatelliteSoundConfig:{irPath:'ir.flac'},
    SatelliteDSP:{FFT:class{run(){}},AZ_STEP:360,R_STEPS:1,fftSize:()=>4,BLOCK_CHOICES:[1664,1536,640,512,128],selectBlock:(quantum,requested)=>[1664,1536,640,512].find(b=>b<=requested&&quantum%b===0)||128},
    SatelliteOrbits:{key:b=>b.key??'server:'+b.start},SatelliteSoundMath:{makeHrtf:()=>({getChannelData:()=>new Float32Array([1])})},
    OfflineAudioContext:Offline,AudioContext:class{constructor(){realtime++;}}};
  class Worklet{
    constructor(ctx,name,options){
      workletOptions.push(options.processorOptions);
      this.port={postMessage:(message,buffers=[])=>{
        messages.push(structuredClone(message,{transfer:buffers}));
        if(message.type==='assets-end')queueMicrotask(()=>this.port.onmessage({data:{type:'ready'}}));
      }};
    }
    connect(){} disconnect(){}
  }
  const document={hidden:false,addEventListener(){}};
  const scope={window,navigator:{},URLSearchParams,location:{search},document,
    AudioWorkletNode:Worklet,Float32Array,setTimeout,clearTimeout,console,
    fetch:async url=>{
      fetched.push(url);
      return {ok:true,json:async()=>url.includes('manifest')?{long:['long.flac'],short:['short.flac']}:{},
        arrayBuffer:async()=>url};
    }};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-sound.js','utf8').replace(/^import .*;$/gm,'').replace("this.streamEnabled=!(this.debug&&query.get('pcm')==='memory')","this.streamEnabled=false").replace('if(!this.debug)return;','return;'),scope);
  const sound=new window.SatelliteBackgroundSound({button,loading,progress,status,audioMode,onBackground});
  const attachContext=(renderQuantumSize)=>{sound.ctx={sampleRate:48000,renderQuantumSize,audioWorklet:{async addModule(){modules++;}}};};
  return {sound,button,loading,fetched,decoded,messages,workletOptions,attachContext,document,counts:()=>({realtime,modules})};
}

test('all audio samples and HRTF bank are prepared before a playback gesture',async()=>{
  const {sound,button,loading,fetched,decoded,counts}=mock();
  assert.equal(button.disabled,true);
  assert.equal(loading.hidden,false);
  await sound.preloadPromise;
  assert.equal(sound.ready,true);
  assert.equal(button.disabled,false);
  assert.equal(loading.hidden,true);
  assert.deepEqual([...decoded].sort(),['ir.flac','long.flac','short.flac']);
  assert.equal(fetched.length,5);
  assert.equal(sound.assets.length,2);
  assert.ok(sound.bank.byteLength>0);
  assert.deepEqual(counts(),{realtime:0,modules:0});
});

test('worklet initialization transfers prepared PCM once with no further audio decoding or fetch',async()=>{
  const {sound,fetched,decoded,messages,attachContext,counts}=mock();
  await sound.preloadPromise;
  attachContext();
  const first=sound.ensureBackground();
  assert.equal(sound.ensureBackground(),first);
  await first;
  await sound.ensureBackground();
  assert.equal(fetched.length,5);
  assert.equal(decoded.length,3);
  assert.equal(counts().modules,1);
  assert.deepEqual(messages.map(m=>m.type),['assets-begin','asset','asset','assets-end']);
  assert.equal(sound.assets.length,0);
  assert.equal(sound.bank,null);
  assert.equal(messages[1].asset.pcm.length,2);
});

test('background controls transmit changing pose and explicit null when Telescope turns off',async()=>{
  const {sound,messages}=mock();
  await sound.preloadPromise;
  sound.worklet={port:{postMessage:m=>messages.push(m)}};
  sound.getRecords=()=>[];sound.getObserver=()=>null;sound.heading=()=>0;sound.displayFov=()=>40;
  let pose=null;sound.pose=()=>pose;
  sound.sync(true);
  pose={right:[1,0,0],up:[0,1,0],forward:[0,0,-1]};
  sound.sync();sound.sync();
  pose={right:[1,0,0],up:[0,0,1],forward:[0,1,0]};
  sound.sync();
  pose=null;sound.sync();
  assert.equal(messages.length,4);
  assert.equal(messages[0].pose,null);
  assert.deepEqual(messages[1].pose.forward,[0,0,-1]);
  assert.deepEqual(messages[2].pose.forward,[0,1,0]);
  assert.equal(messages[3].pose,null);
});

test('hidden worker publications transfer only fresh shared prediction buffers',async()=>{
  const {sound,messages}=mock();
  await sound.preloadPromise;
  sound.worklet={port:{postMessage:(m,buffers=[])=>messages.push(structuredClone(m,{transfer:buffers}))}};
  sound.getRecords=()=>records;sound.getObserver=()=>null;sound.heading=()=>0;sound.displayFov=()=>40;
  sound.orbit=()=> 'leo';
  const records=[{id:'1',satrec:{expensive:true}}],first={start:1,key:'local:1',span:60000,data:new Float32Array(12)};
  const second={start:60001,key:'local:2',span:60000,data:new Float32Array(12)};
  let blocks=[first];sound.getOrbitData=()=>blocks;sound.getOrbitStats=()=>({workerPropagations:4});
  sound.sync(true);
  assert.deepEqual(messages.find(m=>m.type==='records-chunk').records,[{id:'1',orbit:'leo'}]);
  const sent=messages.find(m=>m.type==='orbit-data');assert.equal(sent.keys[0],'local:1');assert.equal(sent.blocks[0].span,60000);
  assert.equal(first.data.byteLength,48);
  blocks=[first,second];sound.sync(true);
  const update=messages.filter(m=>m.type==='orbit-data').at(-1);
  assert.deepEqual(update.keys,['local:1','local:2']);assert.equal(update.blocks.length,1);assert.equal(update.blocks[0].key,'local:2');
});

test('confirmed larger render quantum uses a matching HRTF bank; older browsers keep 128',async()=>{
  for(const [quantum,expected] of [[undefined,128],[128,128],[512,512],[1664,1664],[2048,512]]){
    const {sound,attachContext,workletOptions}=mock();
    await sound.preloadPromise;attachContext(quantum);
    let rebuilt=0;const original=sound.buildBank.bind(sound);
    sound.buildBank=(...args)=>{rebuilt++;assert.equal(args[3],expected);return original(...args);};
    await sound.ensureBackground();
    assert.equal(workletOptions[0].blockSize,expected);
    assert.equal(rebuilt,expected!==128?1:0);
  }
});

test('ambient latency and quantum hints are bounded and selectable for A/B tests',()=>{
  const source=fs.readFileSync(__dirname+'/../background-sound.js','utf8');
  const options=source.slice(source.indexOf('function renderingOptions()'),source.indexOf('  const file='));
  for(const [search,expected] of [
    ['',{latencyHint:.5,renderSizeHint:1664}],
    ['?latencyMs=100&quantum=128',{latencyHint:.1,renderSizeHint:128}],
    ['?latencyMs=0&quantum=999',{latencyHint:.5,renderSizeHint:1664}],
    ['?latencyMs=1000&quantum=640',{latencyHint:1,renderSizeHint:640}]
  ]){
    const actual=vm.runInNewContext(options+'\nrenderingOptions();',{URLSearchParams,location:{search},BLOCK_CHOICES:[1664,1536,640,512,128]});
    assert.deepEqual({...actual},expected);
  }
});

test('native playback statistics preserve missing API and report session deltas in seconds',()=>{
  const source=fs.readFileSync(__dirname+'/../background-sound.js','utf8');
  const functions=source.slice(source.indexOf('function nativePlaybackStats'),source.indexOf('  const file='));
  const {nativePlaybackStats,playbackDelta}=vm.runInNewContext(functions+';({nativePlaybackStats,playbackDelta})',{});
  assert.equal(nativePlaybackStats({}),null);
  assert.equal(nativePlaybackStats({playbackStats:{underrunEvents:NaN}}),null);
  assert.equal(nativePlaybackStats({get playbackStats(){throw Error('unavailable');}}),null);
  const before=nativePlaybackStats({playbackStats:{underrunEvents:2,underrunDuration:.25,totalDuration:4}});
  const after=nativePlaybackStats({playbackStats:{underrunEvents:5,underrunDuration:.5,totalDuration:8,averageLatency:.4}});
  assert.deepEqual({...playbackDelta(after,before)},{underrunEvents:3,underrunDuration:.25,totalDuration:4});
  assert.equal(playbackDelta(after,null),null);
});
test('debug reverb bypass preserves the wet output without a duplicate connection',()=>{
  // Exercise the actual override without constructing/loading a DOM or audio context.
  const source=fs.readFileSync(__dirname+'/../background-sound.js','utf8');
  const method=source.slice(source.indexOf('    resetReverb(){'),source.indexOf('    async setupBackground(){'));
  const C=vm.runInNewContext('class Base {resetReverb(){this.normalCalls++;}}; class C extends Base {'+method+'}; C;', {});
  const e=new C();let connects=0;e.mix={};e.send={connect(target){assert.equal(target,e.mix);connects++;}};
  e.normalCalls=0;e.bypassReverb=false;e.resetReverb();assert.equal(e.normalCalls,1);
  e.bypassReverb=true;e.resetReverb();e.resetReverb();assert.equal(connects,1);assert.equal(e.normalCalls,1);
});

test('independent DSP block defaults to 1664 for Android realtime and accepts debug overrides',()=>{
  const source=fs.readFileSync(__dirname+'/../background-sound.js','utf8');
  const code=source.slice(source.indexOf('function realtimeDSPBlock('),source.indexOf('  function nativePlaybackStats('));
  for(const [search,expected] of [['?debug=1&realtimeBlock=640',640],['?debug=1&realtimeBlock=1664',1664],['?debug=1&realtimeBlock=1664&quantum=128',1664],['?realtimeBlock=640',0],['?debug=1&realtimeBlock=123',0]]){
    assert.equal(vm.runInNewContext(code+';realtimeDSPBlock()', {URLSearchParams,location:{search}}),expected);
  }
});

test('Android production realtime initializes 1664 DSP even with native quantum 128, and uses split reverb',async()=>{
  const {sound,workletOptions,attachContext}=mock('',{audioMode:'realtime',android:true});
  await sound.preloadPromise;
  assert.equal(sound.bankBlock,1664);
  assert.equal(sound.wantSplitReverb,true);
  assert.equal(sound.buffered,false);
  attachContext(128);sound.mix={};sound.send={};
  await sound.setupBackground();
  assert.equal(workletOptions[0].blockSize,1664);
  assert.equal(workletOptions[0].staggered,true);
  assert.equal(workletOptions[0].dsp,'auto');
});
test('Android realtime defaults to 1664, explicit debug 128 remains available',()=>{
  for(const [search,expected] of [['',1664],['?debug=1&realtimeBlock=128',128],['?debug=1&realtimeBlock=640',640],['?realtimeBlock=640',1664]]){
    const {sound}=mock(search,{audioMode:'realtime',android:true});
    assert.equal(sound.independentBlock,expected);
  }
});

test('Android realtime hides sensors without switching audio engines or restarting playback',async()=>{
  let heading=90,pose={right:[1,0,0],up:[0,1,0],forward:[0,0,-1]},stops=0;
  const {sound,messages,document}=mock('',{audioMode:'realtime',android:true,onBackground:()=>{stops++;heading=0;pose=null;}});
  await sound.preloadPromise;
  sound.active=true;sound.worklet={port:{postMessage:m=>messages.push(m)}};
  sound.getRecords=()=>[];sound.getObserver=()=>null;sound.heading=()=>heading;sound.pose=()=>pose;sound.displayFov=()=>40;
  sound.sync(true);document.hidden=true;sound.visibility();
  assert.equal(stops,1);
  assert.equal(sound.active,true);
  assert.equal(sound.buffered,false);
  assert.equal(messages.at(-2).type,'control');
  assert.equal(messages.at(-2).pose,null);
  assert.equal(messages.at(-2).heading,0);
  assert.deepEqual(messages.map(m=>m.type),['control','control','visibility']);
});
