const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
require('../sound-config.js');
global.window={SatelliteSoundConfig:SatelliteConfig.normalize(require('./fixtures/reference-config.json'))};
require('../sound.js');
const {level,wet,strength,makeHrtf,meterDbLevel,meterEnvelope,shortLevel,markerAppearance}=window.SatelliteSoundMath;
const {SatelliteSound}=window;
const hrtf=JSON.parse(fs.readFileSync(__dirname+'/../audio/ku100.json'));
class Param {
  constructor(){this.value=0;}
  setValueAtTime(v){this.value=v;} setTargetAtTime(v){this.value=v;}
  linearRampToValueAtTime(v){this.value=v;}
  cancelAndHoldAtTime(){}
}
class Node {
  constructor(){this.gain=new Param();this.starts=[];this.stops=[];this.disconnected=false;this.sample=.2;this.bufferWrites=0;}
  set buffer(v){this._buffer=v;this.bufferWrites++;} get buffer(){return this._buffer;}
  getFloatTimeDomainData(a){a.fill(this.sample);}
  connect(n){return n;} disconnect(n){if(!n)this.disconnected=true;} start(t){this.starts.push(t);} stop(t){this.stops.push(t);}
}
const ctx={currentTime:1,state:'running',createGain:()=>new Node(),createConvolver:()=>new Node(),createBufferSource:()=>new Node(),createAnalyser:()=>new Node(),
  createBuffer:(c,n,s)=>{const data=Array.from({length:c},()=>new Float32Array(n));return {getChannelData:i=>data[i],length:n,numberOfChannels:c,sampleRate:s}}};
test('envelope, wet and measured filter strength checkpoints',()=>{
  for(const fov of [30,40,50,60]){
    assert.equal(level(0,fov),1);assert.equal(level(fov,fov),.25);assert.equal(level(65,fov),0);
    assert.ok(Math.abs(level(fov/2,fov)-.625)<1e-12);
    assert.ok(Math.abs(level((fov+65)/2,fov)-.125)<1e-12);
  }
  for(const fov of [20,40,50,60]){
    assert.equal(shortLevel(0,fov),1);
    assert.ok(Math.abs(shortLevel(fov/2,fov)-.85)<1e-12);
    assert.ok(Math.abs(shortLevel(fov,fov)-.7)<1e-12);
  }
  assert.equal(wet('short',0,100),.15);
  assert.equal(wet('short',0,50000),.30);
  assert.ok(Math.abs(wet('short',0,16000)-.225)<1e-12);
  for(const fov of [20,40,50,60]){
    const dead=fov*.1;
    assert.equal(wet('long',0,500,fov),0);
    assert.equal(wet('long',dead,500,fov),0);
    assert.equal(wet('long',fov,500,fov),.5);
    assert.equal(wet('long',65,500,fov),1);
    assert.ok(Math.abs(wet('long',(dead+fov)/2,500,fov)-.25)<1e-12);
    assert.ok(Math.abs(wet('long',(fov+65)/2,500,fov)-.75)<1e-12);
  }
  assert.deepEqual([0,.25,.5,.75,1].map(strength),[0,.5,1,1.25,1.5]);
  for(let az=0;az<360;az+=10)for(const r of [0,.25,.5,.75,1]){
    const f=makeHrtf(ctx,hrtf,az,r);
    for(let ch=0;ch<2;ch++)assert.ok([...f.getChannelData(ch)].every(Number.isFinite));
  }
  assert.equal(makeHrtf(ctx,hrtf,0,0).getChannelData(0)[0],1);
});
test('pool uniqueness, repeat intervals and release on exit',async()=>{
  ctx.currentTime=1;
  const assets=(kind,n)=>Array.from({length:n},(_,i)=>({url:kind+i,buffer:{duration:20}}));
  let sats=Array.from({length:4},(_,i)=>({id:String(i),kind:i===3?'meo':'leo',az:90,el:80,altitude:500}));
  let fov=40;
  const s=Object.assign(Object.create(SatelliteSound.prototype),{
    active:true,ctx,hrtf,positions:()=>sats,orbit:s=>s.kind,heading:()=>0,displayFov:()=>fov,
    buffers:{long:assets('long',2),short:assets('short',1)},voices:new Map(),blocked:new Map(),retiring:new Set(),
    mix:new Node(),send:new Node(),meters:new Map(),meterSamples:new Float32Array(2048),meterTime:null
  });
  s.tick();
  assert.equal(s.voices.size,3);assert.equal(s.blocked.size,1);
  assert.equal(new Set([...s.voices.values()].map(v=>v.asset.url)).size,3);
  for(const v of s.voices.values()){
    const start=[...v.sources][0].src.starts[0],diff=v.next-start;
    assert.ok(v.kind==='long'?diff>=17&&diff<=19:diff>=25&&diff<=30);
  }
  const v=s.voices.get('0');
  assert.equal(v.gain.gain.value,level(20,40));
  fov=20;s.tick();
  assert.equal(v.gain.gain.value,.25);
  assert.equal(v.send.gain.value,.5);assert.equal(v.dry.gain.value,.5);
  s.updateMeters(1000);const initial=s.markerLevel('0');assert.ok(initial>0);
  v.analyser.sample=0;s.updateMeters(1100);assert.ok(s.markerLevel('0')>initial*.95);
  const original=v.filter.filter;assert.equal(original.bufferWrites,1);
  sats=sats.map(x=>({...x,az:160}));ctx.currentTime=1.2;s.tick();
  assert.ok(v.transition);assert.equal(original.bufferWrites,1);assert.notEqual(v.transition.next.filter,original);
  assert.ok([...s.voices.values()].filter(x=>x.transition).length<=2);
  ctx.currentTime=1.4;s.tick();assert.ok(original.disconnected);
  sats=sats.filter(x=>x.id!=='0');s.tick();assert.equal(s.voices.size,2);assert.ok(s.blocked.has('2'));
  sats=[];s.tick();assert.equal(s.voices.size,0);assert.equal(s.blocked.size,0);
  ctx.currentTime=2;await new Promise(resolve=>setTimeout(resolve,350));assert.equal(s.retiring.size,0);
});

test('actual signal envelope has fast attack and very slow release',()=>{
  assert.equal(meterDbLevel(new Float32Array(2048)),0);
  assert.equal(meterDbLevel(new Float32Array(0)),0);
  assert.equal(meterDbLevel(new Float32Array(2048).fill(.0001)),0);
  for(const db of [-60,-50,-40,-30,-20,-10,0]){
    const samples=new Float32Array(2048).fill(10**(db/20));
    assert.ok(Math.abs(meterDbLevel(samples)-(db+60)/60)<1e-7);
  }
  assert.equal(meterDbLevel(new Float32Array(2048).fill(2)),1);
  const impulse=new Float32Array(2048);impulse[0]=1;
  assert.ok(Math.abs(meterDbLevel(impulse)-(20*Math.log10(.35)+60)/60)<1e-7);
  assert.ok(meterEnvelope(0,1,.075)>.94);
  assert.ok(meterEnvelope(1,0,1)>.77);
  assert.ok(meterEnvelope(1,0,12)<.051);
});

test('master dB fader follows the playback fade, restores before start and reaches true silence',()=>{
  const gain=()=>{
    const node=new Node();
    node.connections=[];
    node.connect=(target,channel=0)=>{node.connections.push({target,channel});return target;};
    return node;
  };
  const audio={currentTime:2,destination:gain(),createGain:gain,createWaveShaper:gain,createConvolver:gain,
    createChannelSplitter:count=>{assert.equal(count,2);return gain();},createAnalyser:gain,
    createDynamicsCompressor:()=>Object.assign(gain(),Object.fromEntries(
      ['threshold','knee','ratio','attack','release'].map(key=>[key,new Param()])
    ))};
  const engine=Object.assign(Object.create(SatelliteSound.prototype),{ctx:audio});
  engine.setVolumeDb(-12);
  engine.setupGraph();
  assert.equal(engine.output.gain.value,0);
  assert.equal(engine.output.connections[0].target,engine.volumeGain);
  const [speakers,split]=engine.volumeGain.connections;
  assert.equal(speakers.target,audio.destination);
  assert.equal(split.target.connections.length,2);
  for(const [channel,analyser] of engine.masterAnalysers.entries()){
    assert.equal(split.target.connections[channel].target,analyser);
    assert.equal(split.target.connections[channel].channel,channel);
    assert.equal(analyser.fftSize,2048);
    assert.equal(analyser.connections.length,0);
  }
  assert.equal(engine.volumeGain.gain.value,10**(-12/20));

  const changes=[];
  engine.volumeGain.gain.linearRampToValueAtTime=(value,end)=>changes.push([value,end]);
  for(const [db,target] of [[-60,.001],[-12.5,10**(-12.5/20)],[-Infinity,0],[0,1]]){
    engine.setVolumeDb(db);
    assert.deepEqual(changes.at(-1),[target,2.025]);
  }
  assert.equal(engine.output.gain.value,0); // moving the fader must never unmute the transport
});

test('fader marker measures the louder ear, releases faster and rests on mute or stop',()=>{
  const left=new Node(),right=new Node();
  left.sample=0;right.sample=.1;
  const engine=Object.assign(Object.create(SatelliteSound.prototype),{
    active:true,ctx:{state:'running'},volumeLevel:1,masterMeter:0,masterMeterTime:null,
    masterAnalysers:[left,right],meterSamples:new Float32Array(2048)
  });
  const first=engine.masterMarkerLevel(0),loud=engine.masterMarkerLevel(1000);
  assert.ok(first>0&&first<loud);
  assert.ok(Math.abs(loud-2/3)<1e-6); // −20 dBFS on the right alone
  left.sample=-right.sample;
  assert.ok(Math.abs(engine.masterMarkerLevel(1100)-loud)<1e-6);
  left.sample=right.sample=0;
  assert.ok(Math.abs(engine.masterMarkerLevel(2100)-loud*Math.exp(-1/.4))<1e-6);
  engine.volumeLevel=0;
  assert.equal(engine.masterMarkerLevel(2200),0);
  left.sample=.01;engine.volumeLevel=1;
  assert.ok(engine.masterMarkerLevel(2300)>0);
  engine.ctx.state='suspended';assert.equal(engine.masterMarkerLevel(2400),0);
  engine.ctx.state='running';engine.active=false;assert.equal(engine.masterMarkerLevel(2500),0);
});

test('stationary satellites use short and short is limited to the display FOV',async()=>{
  ctx.currentTime=1;
  let sats=[
    {id:'static-leo',kind:'leo',moving:false,az:90,el:75,altitude:500},
    {id:'static-geo',kind:'geo',moving:false,az:90,el:70,altitude:35000},
    {id:'outside-short',kind:'meo',moving:true,az:90,el:65,altitude:15000},
    {id:'outside-long',kind:'leo',moving:true,az:90,el:65,altitude:500}
  ];
  const assets=(kind,n)=>Array.from({length:n},(_,i)=>({url:kind+i,buffer:{duration:20}}));
  const s=Object.assign(Object.create(SatelliteSound.prototype),{
    active:true,ctx,hrtf,positions:()=>sats,orbit:s=>s.kind,heading:()=>0,displayFov:()=>40,
    voices:new Map(),blocked:new Map(),retiring:new Set(),mix:new Node(),send:new Node(),
    buffers:{long:assets('long',2),short:assets('short',3)}
  });
  s.tick();
  assert.equal(s.voices.get('static-leo').kind,'short');
  assert.equal(s.voices.get('static-geo').kind,'short');
  assert.ok(Math.abs(s.voices.get('static-geo').gain.gain.value-.7)<1e-12);
  assert.ok(Math.abs(s.voices.get('static-geo').send.gain.value-.30)<1e-12);
  assert.ok(Math.abs(s.voices.get('static-geo').dry.gain.value-.70)<1e-12);
  assert.ok(Math.abs(s.voices.get('static-leo').send.gain.value-.15)<1e-12);
  assert.equal(s.voices.get('static-leo').lastR,30/65);
  assert.ok(!s.voices.has('outside-short'));assert.equal(s.voices.get('outside-long').kind,'long');
  sats=sats.map(x=>x.id==='static-geo'?{...x,el:69}:x);s.tick();
  assert.ok(!s.voices.has('static-geo'));
  sats=sats.map(x=>x.id==='outside-short'?{...x,el:71}:x);s.tick();
  assert.equal(s.voices.get('outside-short').kind,'short');
  sats=[];s.tick();ctx.currentTime=2;await new Promise(resolve=>setTimeout(resolve,350));
  assert.equal(s.retiring.size,0);
});

test('marker size and bloom retain the sound-only response',()=>{
  const silent=markerAppearance(false,0);
  assert.equal(silent.radius,3.2);assert.equal(silent.bloomAlpha,.35);
  for(const meter of [.05,.125,.25,.5,1]){
    const current=markerAppearance(false,meter);
    assert.ok(current.radius>silent.radius);
    assert.ok(current.bloomAlpha>silent.bloomAlpha);
    assert.ok(current.bloomRadius>silent.bloomRadius);
  }
  assert.ok(markerAppearance(false,1).bloomRadius>markerAppearance(false,.5).bloomRadius);
});

test('Listen unlocks AudioContext in the click before waiting for preload',async()=>{
  let resumeCalls=0,graphCalls=0,finish;
  window.AudioContext=class {
    constructor(){this.sampleRate=48000;this.state='suspended';this.currentTime=1;}
    resume(){resumeCalls++;this.state='running';return Promise.resolve();}
  };
  const button={disabled:false,pressed:'false',setAttribute(k,v){if(k==='aria-pressed')this.pressed=v;}};
  const s=Object.assign(Object.create(SatelliteSound.prototype),{
    ready:false,active:false,busy:false,startRequest:0,button,
    voices:new Map(),blocked:new Map(),retiring:new Set(),
    preloadPromise:new Promise(resolve=>{finish=resolve;}),report(){},tick(){},
    setupGraph(){graphCalls++;this.output=new Node();}
  });
  await s.toggle(); // a regular disabled Sound Mode must not auto-unlock
  assert.equal(resumeCalls,0);
  const starting=s.toggle({waitForPreload:true});
  assert.equal(resumeCalls,1);
  assert.equal(graphCalls,0);assert.equal(button.pressed,'false');
  s.ready=true;finish();await starting;
  assert.equal(graphCalls,1);assert.equal(s.active,true);assert.equal(button.pressed,'true');
  s.cancelStart();assert.equal(s.active,false);assert.equal(button.pressed,'false');
  delete window.AudioContext;
});

test('history navigation cancels a pending Listen activation',async()=>{
  let finish;
  window.AudioContext=class {
    constructor(){this.sampleRate=48000;this.state='suspended';this.currentTime=1;}
    resume(){this.state='running';return Promise.resolve();}
  };
  const button={disabled:false,pressed:'false',setAttribute(k,v){if(k==='aria-pressed')this.pressed=v;}};
  const s=Object.assign(Object.create(SatelliteSound.prototype),{
    ready:false,active:false,busy:false,startRequest:0,button,
    voices:new Map(),blocked:new Map(),retiring:new Set(),
    preloadPromise:new Promise(resolve=>{finish=resolve;}),report(){},tick(){},
    setupGraph(){assert.fail('cancelled request must not start sound');}
  });
  const pending=s.toggle({waitForPreload:true});
  await Promise.resolve();s.cancelStart();s.ready=true;finish();await pending;
  assert.equal(s.active,false);assert.equal(button.pressed,'false');
  delete window.AudioContext;
});

test('master fades in over three seconds from first playback, including restart',async()=>{
  const audio={...ctx,currentTime:1,resume:async()=>{}};
  let events=[];
  const output=new Node();
  output.gain.setValueAtTime=(value,time)=>events.push(['set',value,time]);
  output.gain.linearRampToValueAtTime=(value,time)=>events.push(['ramp',value,time]);
  const button={disabled:false,setAttribute(){}};
  const s=Object.assign(Object.create(SatelliteSound.prototype),{
    ctx:audio,ready:true,active:false,busy:false,startRequest:0,button,output,
    voices:new Map(),blocked:new Map(),retiring:new Set(),report(){},tick(){},resetReverb(){}
  });
  const voice=()=>({kind:'long',asset:{buffer:{duration:20}},input:new Node(),sources:new Set(),next:audio.currentTime+.025});
  await s.toggle({waitForPreload:true});
  assert.equal(s.fadeInPending,true);
  assert.deepEqual(events,[]); // still silent while waiting for satellite data
  audio.currentTime=10;
  s.schedule(voice(),10);
  assert.deepEqual(events,[['set',0,10.025],['ramp',1,13.025]]);
  s.schedule(voice(),10);
  assert.equal(events.length,2); // subsequent satellite does not restart the master fade
  s.stop();
  assert.equal(s.fadeInPending,false);
  assert.deepEqual(events.at(-1),['ramp',0,10.1]);
  audio.currentTime=11;
  events=[];
  await s.toggle();
  s.schedule(voice(),11);
  assert.deepEqual(events,[['set',0,11.025],['ramp',1,14.025]]);
  s.stop();
});

test('legacy engine waits for pending first source and cancels future starts on exit',async()=>{
  ctx.currentTime=1;
  const engine=Object.assign(Object.create(SatelliteSound.prototype),{ctx,retiring:new Set()});
  const v={kind:'long',asset:{buffer:{duration:20}},input:new Node(),gain:new Node(),sources:new Set(),next:2,firstPending:true};
  engine.schedule(v,1.8);assert.equal(v.sources.size,0);
  ctx.currentTime=1.98;engine.schedule(v,1.98);
  assert.equal(v.sources.size,1);
  const {src,at}=[...v.sources][0];assert.ok(at>=2);
  // Avoid asynchronous graph disposal in this focused scheduling assertion.
  const timer=global.setTimeout;try{global.setTimeout=()=>0;engine.retire(v,1.98);}finally{global.setTimeout=timer;}
  assert.deepEqual(src.stops,[1.98]);
});
