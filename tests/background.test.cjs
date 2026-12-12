const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const satellite=require('../vendor/satellite.min.js');
global.satellite=satellite;global.sampleRate=48000;
global.AudioWorkletProcessor=class {constructor(){this.messages=[];this.port={postMessage:m=>this.messages.push(m)};}};
let Processor;global.registerProcessor=(n,p)=>Processor=p;
require('../background-dsp.js');
require('../background-wasm-bytes.js');
require('../background-wasm-fft.js');
require('../sound-config.js');
require('../background-telescope-math.js');
require('../background-orbits.js');
const config=SatelliteConfig.normalize(require('./fixtures/reference-config.json'));
const {wet}=SatelliteConfig.curves(config);
const createProcessor=(cfg=config)=>new Processor({processorOptions:{config:cfg}});
vm.runInThisContext(fs.readFileSync(__dirname+'/../background-processor.js','utf8').replace(/^import .*;$/gm,''));
const {FFT,fftSize}=global.SatelliteDSP;
function send(p,data){p.port.onmessage({data});}
function setup(p){
  const n=fftSize(sampleRate),bank=new Float32Array(9*36*n*4);
  for(let i=0;i<9*36;i++){bank.fill(1,i*n*4,i*n*4+n);bank.fill(1,i*n*4+2*n,i*n*4+3*n);}
  send(p,{type:'assets-begin',bank});
  const pcm=Float32Array.from({length:96000},(_,i)=>Math.sin(i*2*Math.PI*180/48000)*.1);
  for(const kind of ['short','long'])for(let i=0;i<43;i++)send(p,{type:'asset',kind,asset:{url:kind+i,pcm,rate:48000}});
  send(p,{type:'assets-end'});send(p,{type:'observer',observer:{latitude:35.6812*Math.PI/180,longitude:139.7671*Math.PI/180,height:0}});
}
function catalog(){
  const lines=fs.readFileSync(__dirname+'/../satellites.csv','utf8').trim().split(/\r?\n/);
  const header=lines.shift().split(',');
  return lines.flatMap(line=>{
    const cols=line.split(',');if(cols.length!==header.length)return [];
    const row=Object.fromEntries(header.map((x,i)=>[x,cols[i]]));
    for(const k of ['MEAN_MOTION','ECCENTRICITY','INCLINATION','RA_OF_ASC_NODE','ARG_OF_PERICENTER','MEAN_ANOMALY','EPHEMERIS_TYPE','NORAD_CAT_ID','ELEMENT_SET_NO','REV_AT_EPOCH','BSTAR','MEAN_MOTION_DOT','MEAN_MOTION_DDOT'])row[k]=Number(row[k]);
    try{const satrec=satellite.json2satrec(row);if(satrec.error)return [];return [{id:String(row.NORAD_CAT_ID),satrec,orbit:row.MEAN_MOTION>11?'leo':'other'}];}catch{return []}
  });
}
test('short wet scales from 15% to 30% with altitude',()=>{
  for(const fov of [20,40,60])for(const a of [0,fov/2,fov]){
    assert.equal(wet('short',a,100,fov),.15);
    assert.equal(wet('short',a,2000,fov),.15);
    assert.ok(Math.abs(wet('short',a,16000,fov)-.225)<1e-12);
    assert.equal(wet('short',a,30000,fov),.30);
    assert.equal(wet('short',a,50000,fov),.30);
  }
});
test('FFT round trip and actual satellite library',()=>{
  const n=512,fft=new FFT(n),r=Float32Array.from({length:n},(_,i)=>Math.sin(i*.123)),original=r.slice(),im=new Float32Array(n);
  fft.run(r,im);fft.run(r,im,true);for(let i=0;i<n;i++)assert.ok(Math.abs(r[i]-original[i])<1e-5);
  assert.equal(typeof satellite.propagate,'function');
});
test('autonomous real catalog interpolation, new sources and stereo output while hidden',()=>{
  const p=createProcessor();setup(p);
  const records=catalog();assert.ok(records.length>16000);
  send(p,{type:'records-begin'});
  for(let i=0;i<records.length;i+=256)send(p,{type:'records-chunk',records:records.slice(i,i+256)});
  send(p,{type:'records-end'});send(p,{type:'visibility',visible:false});
  const old=Date.now,epoch=Date.parse('2026-12-07T00:00:00Z');
  const {frame}=require('../generate_orbits.cjs'),{STEP,FRAMES}=SatelliteOrbits;
  const data=new Float32Array(FRAMES*records.length*3);
  for(let j=0;j<FRAMES;j++)data.set(frame(records,epoch+(j-1)*STEP),j*records.length*3);
  send(p,{type:'orbit-data',starts:[epoch],blocks:[{start:epoch,data}]});
  let peak=0,maxMs=0;const out=[[new Float32Array(128),new Float32Array(128)],[new Float32Array(128),new Float32Array(128)]];
  try{Date.now=()=>epoch+p.frames/sampleRate*1000;send(p,{type:'start'});
    for(let i=0;i<3750;i++){const start=performance.now();assert.equal(p.process([],out),true);maxMs=Math.max(maxMs,performance.now()-start);for(const a of out)for(const ch of a)for(const v of ch){assert.ok(Number.isFinite(v));peak=Math.max(peak,Math.abs(v));}}
    assert.equal(p.propagations,0);assert.ok(p.predictions>records.length*5);assert.ok(p.events>0);assert.ok(peak>0);assert.ok(p.positionUpdates>=190);
    assert.equal(p.messages.filter(m=>m.type==='telemetry').length,0);
    send(p,{type:'snapshot',id:7});const report=p.messages.at(-1);assert.equal(report.id,7);assert.equal(report.seconds,10);assert.ok(report.events>0);
    send(p,{type:'stop'});p.process([],out);assert.ok(out.flat().every(a=>a.every(x=>x===0)));
    console.log({catalog:records.length,events:report.events,updates:report.positionUpdates,propagations:report.propagations,voices:report.voices,peak,maxBlockMs:maxMs.toFixed(2)});
  }finally{Date.now=old;}
});

test('remap assignments maximize unused assets, remain unique and change every possible voice',()=>{
  const {remapAssignments}=SatelliteDSP;
  for(let size=1;size<=8;size++)for(let count=1;count<=size;count++)for(let run=0;run<50;run++){
    const assets={long:Array.from({length:size},(_,i)=>({url:'L'+i})),short:Array.from({length:size},(_,i)=>({url:'S'+i}))};
    const voices=['long','short'].flatMap(kind=>assets[kind].slice(0,count).map((asset,i)=>({id:kind+i,kind,asset})));
    const next=remapAssignments(voices,assets);
    assert.equal(next.size,voices.length);
    assert.equal(new Set(Array.from(next.values(),a=>a.url)).size,voices.length);
    for(const kind of ['long','short']){
      const group=voices.filter(v=>v.kind===kind),previous=new Set(group.map(v=>v.asset.url));
      const reused=group.filter(v=>previous.has(next.get(v.id).url)).length;
      assert.equal(reused,Math.max(0,2*count-size));
    }
    for(const v of voices){assert.ok(assets[v.kind].includes(next.get(v.id)));if(size>1)assert.notEqual(next.get(v.id).url,v.asset.url);}
  }
});
test('worklet remaps active voices without replacing the graph, catalog or decoded assets',()=>{
  const p=createProcessor();setup(p);
  p.advanceOrbit=()=>{};
  p.candidates=new Set(['L1','L2','S1'].map(id=>({id})));
  p.position=s=>({id:s.id,az:25,a:20,alt:1000,moving:s.id.startsWith('L'),orbit:s.id.startsWith('L')?'leo':'other'});
  send(p,{type:'start'});p.firstSound=-3*sampleRate;
  const out=[[new Float32Array(128),new Float32Array(128)],[new Float32Array(128),new Float32Array(128)]];
  const render=n=>{for(let i=0;i<n;i++){p.process([],out);assert.ok(out.flat().every(ch=>ch.every(Number.isFinite)));}};
  render(30);
  const previous=new Map(p.voices),urls=new Map(Array.from(previous,([id,v])=>[id,v.asset.url])),assets=p.assets,bank=p.bank,records=p.records;
  send(p,{type:'remap'});const change=p.remap.change;send(p,{type:'remap'});
  assert.equal(p.remap.change,change);
  while(p.frames<change)render(1);
  render(1);
  assert.ok(out.flat().every(ch=>Math.abs(ch[0])<1e-8));
  render(200);
  assert.equal(p.remap,null);assert.equal(p.messages.filter(m=>m.type==='remap-done').length,1);
  assert.equal(p.assets,assets);assert.equal(p.bank,bank);assert.equal(p.records,records);
  for(const [id,v] of p.voices){assert.equal(v,previous.get(id));assert.ok(!new Set(urls.values()).has(v.asset.url));}
  assert.equal(p.running,true);
  send(p,{type:'remap'});send(p,{type:'stop'});assert.equal(p.remap,null);render(1);
  assert.ok(out.flat().every(ch=>ch.every(x=>x===0)));
});

test('worklet uses custom display and audio FOV, volume and reverb settings',()=>{
  const r=structuredClone(require('./fixtures/reference-config.json'));
  r.view={displayFovDeg:50,audioFovDeg:90};
  r.short.volume={center:.8,displayEdge:.4};r.short.reverb={min:.4,max:.6,minAltitudeKm:0,maxAltitudeKm:2000};
  r.long.volume={center:.9,displayEdge:.4,audioEdge:0};r.long.reverb={center:.1,deadZoneRatio:.2,displayEdge:.6,audioEdge:.9};
  const p=createProcessor(SatelliteConfig.normalize(r));setup(p);
  p.advanceOrbit=()=>{};
  const points=[{id:'short',a:45,alt:1000,orbit:'other'},{id:'long',a:70,alt:500,orbit:'leo'},{id:'short-out',a:55,alt:1000,orbit:'other'},{id:'long-out',a:95,alt:500,orbit:'leo'}];
  p.candidates=new Set(points);p.position=s=>({...s,az:0,moving:true});
  p.control(0);
  assert.equal(p.fov,50);assert.equal(p.voices.size,2);
  assert.ok(Math.abs(p.voices.get('short').wet-.5)<1e-12);
  assert.ok(Math.abs(p.voices.get('long').goal-.2)<1e-12);
  assert.ok(Math.abs(p.voices.get('long').wet-.75)<1e-12);
  assert.ok(!p.voices.has('short-out'));assert.ok(!p.voices.has('long-out'));
});

test('Telescope Mode moves the virtual observer, retains fixed audio FOV and restores zenith on OFF',()=>{
  const p=createProcessor();setup(p);
  const observer={latitude:0,longitude:0,height:0};send(p,{type:'observer',observer});
  const {basis,quaternion,virtualFrame}=SatelliteTelescope;
  const sample=(id,beta,angle=0,orbit='other')=>{
    const f=virtualFrame(basis(quaternion(0,beta,0)),observer),theta=angle*Math.PI/180;
    const [x,y,z]=f.origin.map((v,i)=>v+550*(Math.cos(theta)*f.forward[i]+Math.sin(theta)*f.right[i]));
    const range=Math.hypot(x-6378.137,y,z);
    const point={ms:1000,x,y,z,e:y/range,n:z/range,u:(x-6378.137)/range,alt:550};
    return {rec:{id,orbit},prev:point,next:point};
  };
  const north=sample('north',90),up=sample('up',180),down=sample('down',0);
  const right=sample('right',90,15),outside=sample('outside',90,25),long=sample('long',90,25,'leo'),far=sample('far',90,35,'leo');
  p.records=[north,up,down,right,outside,long,far];p.candidates=new Set([up]);
  send(p,{type:'control',heading:0,fov:40,pose:basis(quaternion(0,0,0))});
  p.control(1000);
  assert.deepEqual([...p.voices.keys()],['down']);
  const propagations=p.propagations;
  send(p,{type:'control',heading:0,fov:40,pose:basis(quaternion(0,90,0))});
  p.control(1000);
  assert.deepEqual([...p.voices.keys()],['north','right','long']);
  assert.ok(Math.abs(p.voices.get('right').az-90)<1e-8);
  assert.equal(p.propagations,propagations);
  send(p,{type:'control',heading:0,fov:40,pose:basis(quaternion(0,180,0))});
  p.control(1000);
  assert.deepEqual([...p.voices.keys()],['up']);
  send(p,{type:'control',heading:0,fov:40,pose:null});
  p.control(1000);
  assert.deepEqual([...p.voices.keys()],['up']);assert.equal(p.virtualFrame,null);
});

test('cached ECF coordinates survive expiry without any SGP4 on the audio thread',()=>{
  const p=createProcessor();setup(p);
  const records=catalog().slice(0,50),{CHUNK,FRAMES}=SatelliteOrbits;
  const start=Date.parse('2026-12-08T00:00:00Z');
  send(p,{type:'records-begin'});send(p,{type:'records-chunk',records});send(p,{type:'records-end'});
  // Fixed valid ECF coordinates (test the source selection, not orbital accuracy).
  const data=new Float32Array(FRAMES*records.length*3);
  for(let i=0;i<data.length;i+=3){data[i]=4000;data[i+1]=3000;data[i+2]=5000;}
  send(p,{type:'orbit-data',starts:[start],blocks:[{start,data}]});
  send(p,{type:'visibility',visible:false});
  do{p.advanceOrbit(start);}while(p.pass);assert.equal(p.predictions,records.length);assert.equal(p.propagations,0);
  const previous=p.records[0].next;
  do{p.advanceOrbit(start+CHUNK+1000);}while(p.pass);assert.equal(p.propagations,0);
  assert.equal(p.records[0].next,previous);assert.ok(p.records[0].next);
  send(p,{type:'snapshot',id:10});assert.equal(p.messages.at(-1).propagations,0);
  send(p,{type:'records-begin'});send(p,{type:'records-chunk',records});send(p,{type:'records-end'});
  assert.equal(p.orbitBlocks.length,0);
});

test('entry delay is independent per satellite, canceled on exit and redrawn on re-entry',()=>{
  const cfg=SatelliteConfig.normalize({...require('../config.json'),entryDelaySeconds:{min:0,max:5}});
  const p=createProcessor(cfg);setup(p);
  const ids=['A','B','C'];p.candidates=new Set(ids.map(id=>({id})));
  let visible=new Set(ids);
  p.position=s=>visible.has(s.id)?{id:s.id,az:25,a:20,alt:1000,moving:s.id!=='B',orbit:s.id==='B'?'other':'leo'}:null;
  const original=Math.random;let seq=[0,.1,0,.5,0,.95,0,.25];
  try{
    Math.random=()=>seq.shift()??.5;
    p.control(0);
    const [a,b,c]=ids.map(id=>p.voices.get(id));
    assert.deepEqual([a.next,b.next,c.next],[24000,120000,228000]);
    p.renderVoice(a,0);assert.equal(p.events,0);
    visible.delete('B');p.frames=4800;p.control(100);
    assert.ok(b.retired);p.renderVoice(b,120000);assert.equal(p.events,0);
    visible.add('B');p.control(100);assert.equal(p.voices.get('B').next,64800);
    p.renderVoice(a,24000);assert.equal(p.events,1);
    assert.ok(a.next>24000);assert.equal(a.firstPending,false);
  }finally{Math.random=original;}
});

test('voice storage is reused across retire/re-entry and stop without retaining source state',()=>{
  const p=new Processor({processorOptions:{config,assetCount:86}});setup(p);
  assert.equal(p.voicePool.length,172);assert.equal(p.voiceAllocations,0);
  p.advanceOrbit=()=>{};p.running=true;p.nextControl=Infinity;
  p.candidates=new Set([{id:'A'}]);p.position=s=>({id:s.id,az:20,a:5,alt:1000,moving:true,orbit:'leo'});
  p.control(0);const old=p.voices.get('A'),history=old.history,filter=old.filter,target=old.target;
  assert.equal(filter.buffer,p.wasm.memory.buffer);
  old.history.fill(.5);old.sources.push(0);old.g=.7;old.w=.4;
  p.candidates.clear();p.control(0);assert.equal(p.retiring.length,1);
  p.frames=old.retireAt;p.renderBlock(p.frames,0);assert.equal(p.retiring.length,0);
  p.candidates.add({id:'B'});p.control(0);const fresh=p.voices.get('B');
  assert.equal(fresh,old);assert.equal(fresh.history,history);assert.equal(fresh.filter,filter);assert.equal(fresh.target,target);
  assert.equal(fresh.sources.length,0);assert.ok(fresh.history.every(x=>x===0));assert.equal(fresh.g,0);assert.equal(fresh.w,0);
  assert.equal(p.voiceAllocations,0);send(p,{type:'stop'});assert.equal(p.voicePool.length,172);
});

test('render deadline and delayed-callback telemetry count short stalls',()=>{
  const p=createProcessor();setup(p);
  p.advanceOrbit=()=>{};p.control=()=>{};
  send(p,{type:'start'});
  const out=[[new Float32Array(128),new Float32Array(128)],[new Float32Array(128),new Float32Array(128)]];
  const original=p.renderBlock.bind(p);
  p.renderBlock=(...args)=>{original(...args);const until=performance.now()+5;while(performance.now()<until){}};
  p.process([],out);
  p.lastWall=Date.now()-100;p.process([],out);
  send(p,{type:'snapshot',id:222});const report=p.messages.at(-1);
  assert.equal(report.renderCount,2);assert.ok(report.overBudget>=2);assert.ok(report.renderMaxMs>=5);
  assert.ok(report.lateGaps>=1);assert.ok(report.maxGap>=90);
  assert.equal(report.gaps,0);
});

for(const B of [512,1664])test(B+'-frame callback keeps whole-catalog updates and audio timing without SGP4',()=>{
  const p=new Processor({processorOptions:{config,blockSize:B,assetCount:86}});
  const n=p.n,bank=new Float32Array(9*36*n*4);
  for(let i=0;i<9*36;i++){bank.fill(1,i*n*4,i*n*4+n);bank.fill(1,i*n*4+2*n,i*n*4+3*n);}
  send(p,{type:'assets-begin',bank});
  const pcm=Float32Array.from({length:96000},(_,i)=>Math.sin(i*.02)*.1);
  for(const kind of ['short','long'])for(let i=0;i<43;i++)send(p,{type:'asset',kind,asset:{url:kind+i,pcm,rate:48000}});
  send(p,{type:'assets-end'});send(p,{type:'observer',observer:{latitude:35.6812*Math.PI/180,longitude:139.7671*Math.PI/180,height:0}});
  const records=catalog(),{STEP,FRAMES}=SatelliteOrbits,{frame}=require('../generate_orbits.cjs');
  const epoch=Date.parse('2026-12-07T00:00:00Z'),data=new Float32Array(FRAMES*records.length*3);
  for(let j=0;j<FRAMES;j++)data.set(frame(records,epoch+(j-1)*STEP),j*records.length*3);
  send(p,{type:'records-begin'});send(p,{type:'records-chunk',records});send(p,{type:'records-end'});
  send(p,{type:'orbit-data',starts:[epoch],blocks:[{start:epoch,data}]});
  const original=Date.now;let peak=0;
  try{
    Date.now=()=>epoch+p.frames/sampleRate*1000;
    send(p,{type:'visibility',visible:false});send(p,{type:'start'});
    const out=[[new Float32Array(B),new Float32Array(B)],[new Float32Array(B),new Float32Array(B)]];
    const count=Math.ceil(480000/B);
    for(let i=0;i<count;i++){
      p.process([],out);for(const c of out.flat())for(const value of c){assert.ok(Number.isFinite(value));peak=Math.max(peak,Math.abs(value));}
    }
    assert.equal(p.frames,count*B);assert.equal(p.propagations,0);assert.ok(p.predictions>records.length*5);
    assert.ok(peak>0);assert.ok(p.events>0);assert.ok(p.positionUpdates>=195);
    send(p,{type:'snapshot',id:512});const report=p.messages.at(-1);
    assert.equal(report.blockSize,B);assert.equal(report.fftSize,B===512?1024:2048);assert.equal(report.renderQuantumSize,B);
    assert.equal(report.renderCount,count);
  }finally{Date.now=original;}
});

test('audio PCM is rendered before orbit work and low slack defers only orbit work',()=>{
  const p=createProcessor();p.running=true;p.bank=true;p.nextControl=Infinity;
  p.voices.set('a',{});p.firstSound=0;
  const order=[];p.renderVoice=()=>order.push('audio');
  p.advanceOrbit=()=>order.push('orbit');
  p.orbitBudget=1;p.renderBlock(0,0);
  assert.deepEqual(order,['audio','orbit']);
  p.orbitBudget=0;p.nextPass=0;p.renderBlock(128,1);
  assert.deepEqual(order,['audio','orbit','audio']);assert.equal(p.orbitDeferrals,1);
});
