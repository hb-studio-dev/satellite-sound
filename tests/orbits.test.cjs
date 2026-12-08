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
test('radar uses shared positions and only propagates a satellite if its prediction is missing',()=>{
  const vm=require('node:vm'),html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const code=html.slice(html.indexOf('function sampleAt(ms)'),html.indexOf('function ensureSamples(ms)'));
  const records=[{id:'1'},{id:'2'}];
  const data=new Float32Array(FRAMES*records.length*3).fill(4000);
  data[3]=NaN; // Invalid sample for the second object.
  let calls=0;
  const scope={records,orbitCache:{blocks:[{start:START,data}]},SatelliteOrbits,observer:{},
    satellite:{gstime:()=>0,propagate:()=>{calls++;return {position:{x:4000,y:4000,z:4000}};},eciToEcf:p=>p,
      ecfToLookAngles:()=>({elevation:1,azimuth:1,rangeSat:1000})}};
  vm.runInNewContext(code,scope);
  assert.equal(scope.sampleAt(START+15000).positions.size,2);assert.equal(calls,1);
  scope.orbitCache.blocks=[];assert.equal(scope.sampleAt(START+15000).positions.size,2);assert.equal(calls,3);
});
