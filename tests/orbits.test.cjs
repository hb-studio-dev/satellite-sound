const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {generate,catalog,frame}=require('../generate_orbits.cjs');
const {CHUNK,STEP,FRAMES,sampler,Cache}=SatelliteOrbits;
const source=path.join(__dirname,'../satellites.csv');
const START=Date.parse('2026-12-08T00:00:00Z');
test('server predictions cover boundaries and match SGP4 across the real catalog',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'orbits-'));
  try{
    const m=generate(source,dir,START,2),records=catalog(fs.readFileSync(source,'utf8'));
    assert.equal(m.ids.length,records.length);assert.ok(records.length>16000);
    const blocks=[START,START+CHUNK].map(start=>{
      const raw=fs.readFileSync(path.join(dir,m.sha256+'-'+start+'.bin'));
      return {start,data:new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4)};
    });
    assert.equal(blocks[0].data.length,FRAMES*records.length*3);
    for(const ms of [START,START+15000,START+STEP/2,START+CHUNK-15000,START+CHUNK,START+CHUNK+15000,START+2*CHUNK]){
      const exact=frame(records,ms),sample=sampler(blocks,ms,records.length);let matched=0;
      for(let i=0;i<records.length;i++){
        const q=sample(i);if(!q||!Number.isFinite(exact[3*i]))continue;
        assert.ok(Math.hypot(q.x-exact[3*i],q.y-exact[3*i+1],q.z-exact[3*i+2])<.15,'position error '+records[i].id);
        matched++;
      }
      assert.ok(matched>records.length*.99);
    }
    assert.equal(sampler(blocks,START-1,records.length),null);
    assert.equal(sampler(blocks,START+2*CHUNK+1,records.length),null);
    assert.equal(sampler(blocks,START,records.length+1),null);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('cache accepts only matching catalog and binary length, prefetches next chunk, and retains data offline',async()=>{
  const csv='fixture',ids=['1','2'],sha256=require('node:crypto').createHash('sha256').update(csv).digest('hex');
  let now=START,offline=false,bad=false;
  const calls=[],manifest={version:1,sha256,step:STEP,chunk:CHUNK,start:START,end:START+4*CHUNK,ids};
  const fetcher=async url=>{
    calls.push(url);
    if(offline)throw Error('offline');
    if(url.endsWith('index.json'))return {ok:true,json:async()=>({...manifest,sha256:bad?'wrong':sha256})};
    return {ok:true,arrayBuffer:async()=>new Float32Array(FRAMES*ids.length*3).buffer};
  };
  const cache=new Cache({fetcher,now:()=>now});
  await cache.setCatalog(csv,ids.map(id=>({id})));
  assert.deepEqual(cache.blocks.map(b=>b.start),[START,START+CHUNK]);
  assert.equal(calls.length,3);
  await cache.refresh();assert.equal(calls.length,3);
  offline=true;now+=CHUNK;await cache.refresh();
  assert.ok(sampler(cache.blocks,now+1000,ids.length));
  now+=2*CHUNK;await cache.refresh();assert.equal(sampler(cache.blocks,now,ids.length),null);
  offline=false;bad=true;await cache.setCatalog(csv+'changed',ids.map(id=>({id})));
  assert.equal(cache.blocks.length,0);
});
test('invalid samples individually trigger local fallback',()=>{
  const data=new Float32Array(FRAMES*6).fill(5000);
  data[0]=NaN;
  const sample=sampler([{start:START,data}],START+15000,2);
  assert.equal(sample(0),null);assert.ok(sample(1));
});
test('radar spreads complete position pairs across frames and reuses samples without SGP4',()=>{
  const vm=require('node:vm'),html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const state=html.slice(html.indexOf('let sampleStart=null, sampleEnd=null'),html.indexOf('// Show only errors'));
  const code=html.slice(html.indexOf('function newSample(ms,owner)'),html.indexOf('function interpolate(p,t)'));
  const count=16926,records=Array.from({length:count},(_,i)=>({id:String(i)}));
  const data=new Float32Array(FRAMES*count*3).fill(4000);
  for(let j=0;j<FRAMES;j++){for(let i=0;i<count;i++)data[(j*count+i)*3]+=i+j;}
  data[3]=NaN;
  let calls=0;
  const scope={records,orbitCache:{blocks:[{start:START,data}]},SatelliteOrbits,observer:{latitude:0,longitude:0,height:0},
    SAMPLE_MS:1000,MOTION_EPSILON:1e-8,location:{search:''},URLSearchParams,performance:{now:()=>0},satellite:{propagate:()=>{calls++;throw Error('SGP4 on main');}}};
  vm.runInNewContext(state+code,scope);
  const read=expr=>vm.runInContext(expr,scope);
  scope.ensureSamples(START);
  assert.equal(read('sampleStart'),null);assert.equal(read('sampleJob.index'),2048);
  for(let i=0;i<20;i++)scope.ensureSamples(START);
  assert.equal(read('sampleStart.ms'),START);
  assert.equal(read('pairs.length'),count-1);
  assert.equal(read('preparedSample.start'),START+1000);
  const previousEnd=read('sampleEnd'),previousStart=read('sampleStart');
  scope.ensureSamples(START+1000);
  assert.equal(read('sampleStart'),previousEnd);
  assert.equal(read('sampleJob.b'),previousStart);
  for(let i=0;i<20;i++)scope.ensureSamples(START+1000);
  scope.ensureSamples(START+2000);
  assert.equal(read('sampleStart.ms'),START+2000);
  assert.equal(read('pairs[0].a.rec.id'),'0');
  assert.equal(read('pairs[0].a.x'),SatelliteOrbits.sampler(scope.orbitCache.blocks,START+2000,count)(0).x);
  scope.orbitCache.blocks=[];scope.ensureSamples(START+35000);
  assert.equal(read('sampleStart.ms'),START+2000);assert.equal(calls,0);
  scope.invalidateSamples();assert.equal(read('sampleStart'),null);assert.equal(read('sampleJob'),null);
});
test('short local chunks are interchangeable with server blocks and merge contiguous coverage',()=>{
  const count=2,local={start:START,span:STEP,key:'local:1',data:new Float32Array(4*count*3).fill(100)};
  const remote={start:START+STEP,data:new Float32Array(FRAMES*count*3).fill(200)};
  assert.equal(sampler([remote,local],START+STEP/2,count)(0).x,100);
  assert.equal(sampler([remote,local],START+STEP,count)(0).x,200);
  assert.equal(SatelliteOrbits.coverageEnd([remote,local],START,count),START+STEP+CHUNK);
  assert.equal(SatelliteOrbits.coverageEnd([local],START-1,count),null);
});
test('allocation-free observer projection agrees with satellite.js',()=>{
  const sat=require('../vendor/satellite.min.js');
  for(const observer of [{latitude:0,longitude:0,height:0},{latitude:.6,longitude:2.4,height:.12},{latitude:-1.4,longitude:-2,height:1}]){
    const frame=SatelliteOrbits.observerFrame(observer);
    for(const ecf of [{x:7000,y:200,z:1000},{x:-30000,y:-5000,z:2000}]){
      const expected=sat.ecfToLookAngles(observer,ecf),actual=SatelliteOrbits.look(frame,ecf);
      assert.ok(Math.abs(expected.rangeSat-actual.range)<1e-6);
      assert.ok(Math.abs(Math.cos(expected.elevation)*Math.sin(expected.azimuth)-actual.e)<1e-8);
      assert.ok(Math.abs(Math.cos(expected.elevation)*Math.cos(expected.azimuth)-actual.n)<1e-8);
      assert.ok(Math.abs(Math.sin(expected.elevation)-actual.u)<1e-8);
    }
  }
});

test('worker locally generates reusable prediction blocks while server unavailable',async()=>{
  const vm=require('node:vm'),sat=require('../vendor/satellite.min.js');
  const records=catalog(fs.readFileSync(source,'utf8')).slice(0,10);
  const messages=[],timers=[];
  let propagations=0;
  const scope={SatelliteOrbits,satellite:{...sat,propagate(...args){propagations++;return sat.propagate(...args);}},
    importScripts(){},Date:{now:()=>START}, // replaced with constructable test clock below
    Float32Array,Map,Set,postMessage:(m,transfer)=>messages.push(structuredClone(m,{transfer})),
    setTimeout:(callback)=>{queueMicrotask(callback);return 1;},clearTimeout(){},
    setInterval:()=>1,clearInterval(){}};
  scope.Date=class extends Date{static now(){return START;}};
  // Use the worker's actual generator and publication code; no real network.
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../background-orbit-worker.js'),'utf8')+
    ';globalThis.testWorker=async records=>{const s={generation:1,records,local:[],frames:new Map(),sent:new Set(),propagations:0,cache:{blocks:[]}};workerState=s;'+
    'const first=await makeBlock(s,Date.now(),STEP);s.local.push(first);publish(s);'+
    'const second=await makeBlock(s,Date.now()+STEP,2*STEP);s.local.push(second);publish(s);return s.propagations;};',scope);
  const total=await scope.testWorker(records);
  // 4 first samples + 2 new samples; reuse the boundary triples.
  assert.equal(total,6*records.length);assert.equal(propagations,total);
  assert.equal(messages.length,2);assert.equal(messages[0].blocks.length,1);assert.equal(messages[1].blocks.length,1);
  const blocks=messages.flatMap(x=>x.blocks);
  assert.equal(SatelliteOrbits.coverageEnd(blocks,START,records.length),START+3*STEP);
  const expected=frame(records,START+STEP+15000),sample=sampler(blocks,START+STEP+15000,records.length);
  for(let i=0;i<records.length;i++){
    const actual=sample(i);
    assert.ok(actual);assert.ok(Math.hypot(actual.x-expected[3*i],actual.y-expected[3*i+1],actual.z-expected[3*i+2])<.15);
  }
});

test('WorkerCache preserves immutable block identity and ignores replaced catalog data',()=>{
  const {WorkerCache}=SatelliteOrbits;
  class FakeWorker{
    constructor(){this.messages=[];}
    postMessage(m){this.messages.push(m);}
    emit(data){this.onmessage({data});}
  }
  const cache=new WorkerCache({WorkerClass:FakeWorker});
  cache.setCatalog('one',[{id:'1',satrec:{}}]);
  const block={start:START,key:'local:1',span:STEP,data:new Float32Array(12)};
  cache.worker.emit({type:'orbit-blocks',generation:1,keys:['local:1'],blocks:[block],stats:{localBlocks:1}});
  assert.equal(cache.blocks[0],block);
  cache.worker.emit({type:'orbit-blocks',generation:1,keys:['local:1'],blocks:[],stats:{localBlocks:1}});
  assert.equal(cache.blocks[0],block);
  cache.setCatalog('two',[{id:'2',satrec:{}}]);
  cache.worker.emit({type:'orbit-blocks',generation:1,keys:['local:1'],blocks:[block]});
  assert.equal(cache.blocks.length,0);
});

test('default server generation covers 24 hours while preserving the cache format',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'orbits-horizon-'));
  try{
    const csv=path.join(dir,'one.csv'),lines=fs.readFileSync(source,'utf8').trim().split(/\r?\n/);
    fs.writeFileSync(csv,lines.slice(0,2).join('\n')+'\n');
    const m=generate(csv,path.join(dir,'out'),START);
    assert.equal(m.end-m.start,24*3600000);
    assert.equal(m.chunk,CHUNK);assert.equal(m.step,STEP);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
