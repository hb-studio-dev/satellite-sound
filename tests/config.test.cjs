const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../sound-config.js');
const {normalize,curves}=SatelliteConfig;
const raw=require('./fixtures/reference-config.json');
test('published config.json is valid',()=>{assert.doesNotThrow(()=>normalize(require('../config.json')));});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,`${a} != ${b}`);
test('reference settings retain previous default curves',()=>{
  const c=normalize(raw),{level,shortLevel,wet}=curves(c);
  assert.equal(c.displayFov,40);assert.equal(c.audioFov,65);
  near(level(20,40),.625);near(level(40,40),.25);near(level(65,40),0);
  near(shortLevel(20,40),.85);near(shortLevel(40,40),.7);
  near(wet('short',0,16000,40),.225);near(wet('long',4,500,40),0);
  near(wet('long',40,500,40),.5);near(wet('long',65,500,40),1);
});
test('custom settings control both curves, IR path and playback intervals',()=>{
  const r=structuredClone(raw);
  r.view={displayFovDeg:50,audioFovDeg:90};
  r.short.volume={center:.8,displayEdge:.4};
  r.short.reverb={min:.2,max:.6,minAltitudeKm:100,maxAltitudeKm:1100};
  r.long.volume={center:.9,displayEdge:.4,audioEdge:.1};
  r.long.reverb={center:.1,deadZoneRatio:.2,displayEdge:.6,audioEdge:.9};
  r.reverb.irPath='./audio/other.wav';r.short.repeatGapSeconds={min:1,max:2};r.long.repeatIntervalRatio={min:.7,max:.8};
  r.master={gain:.2,fadeInSeconds:1};
  const c=normalize(r),{level,shortLevel,wet}=curves(c);
  near(level(0,50),.9);near(level(50,50),.4);near(level(70,50),.25);near(level(90,50),.1);
  near(shortLevel(25,50),.6);near(wet('short',40,600,50),.4);
  near(wet('long',10,500,50),.1);near(wet('long',30,500,50),.35);near(wet('long',90,500,50),.9);
  assert.equal(c.irPath,'./audio/other.wav');assert.equal(c.shortGapMin,1);assert.equal(c.longRepeatMax,.8);assert.equal(c.masterFadeIn,1);
});
test('invalid or missing settings are rejected',()=>{
  for(const mutate of [
    r=>r.view.displayFovDeg=r.view.audioFovDeg,
    r=>r.short.reverb.max=1.1,
    r=>r.short.reverb.minAltitudeKm=r.short.reverb.maxAltitudeKm,
    r=>r.long.reverb.deadZoneRatio=1,
    r=>r.reverb.irPath='../other.wav',
    r=>delete r.master.gain,
    r=>r.long.repeatIntervalRatio.min=0
  ]){const r=structuredClone(raw);mutate(r);assert.throws(()=>normalize(r),/config.json/);}
});

test('published entry delay follows config and validates bounds',()=>{
  const published=require('../config.json'),c=normalize(published);
  assert.equal(c.entryDelayMin,published.entryDelaySeconds.min);assert.equal(c.entryDelayMax,published.entryDelaySeconds.max);
  const r=structuredClone(raw);delete r.entryDelaySeconds;
  assert.equal(normalize(r).entryDelayMax,2);
  r.entryDelaySeconds={min:2,max:1};assert.throws(()=>normalize(r),/entryDelaySeconds/);
});
