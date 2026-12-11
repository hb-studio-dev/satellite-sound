const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function setup(){
  const classes={},reports=[];
  let wall=1000;
  const scope={Date:{now:()=>wall},Math,Number,sampleRate:48000,currentFrame:0,
    AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>reports.push(m)};}},
    registerProcessor:(name,C)=>classes[name]=C};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../background-output-probe.js','utf8'),scope);
  return {classes,reports,scope,advance:(ms,frames)=>{wall+=ms;scope.currentFrame+=frames;}};
}
test('output probe is transparent and separately captures wall gap and frame discontinuity',()=>{
  const {classes,reports,advance}=setup(),p=new classes['satellite-output-probe']();
  const left=Float32Array.from([.03,.02,.01,0]),right=Float32Array.from([-.01,-.02,-.03,-.04]);
  const out=[new Float32Array(4),new Float32Array(4)];
  p.process([[left,right]],[out]);assert.deepEqual(out,[left,right]);
  advance(125,4);p.process([[left,right]],[out]);
  advance(3,8);p.process([[left,right]],[out]);p.port.onmessage({data:{type:'snapshot'}});
  const r=reports.at(-1);
  assert.equal(r.maxWallGapMs,125);assert.equal(r.gapsOver100Ms,1);assert.equal(r.frameDiscontinuities,1);assert.equal(r.audioSeconds,12/48000);
  assert.equal(r.nonFiniteSamples,0);assert.equal(r.largeSampleSteps,0);
  p.port.onmessage({data:{type:'reset'}});p.port.onmessage({data:{type:'snapshot'}});assert.equal(reports.at(-1).frameDiscontinuities,0);
});
test('diagnostic oscillator stays phase-continuous across worklet block boundaries',()=>{
  const {classes}=setup(),p=new classes['satellite-diagnostic-tone']();
  const out=[new Float32Array(128),new Float32Array(128)];
  for(let block=0;block<40;block++){
    p.process([], [out]);
    for(let i=0;i<128;i++){assert.equal(out[0][i],out[1][i]);assert.ok(Math.abs(out[0][i]-.08*Math.sin(2*Math.PI*220*(block*128+i)/48000))<1e-7);}
  }
});
