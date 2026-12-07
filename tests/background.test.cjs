const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const satellite=require('../vendor/satellite.min.js');
global.satellite=satellite;global.sampleRate=48000;
global.AudioWorkletProcessor=class {constructor(){this.messages=[];this.port={postMessage:m=>this.messages.push(m)};}};
let Processor;global.registerProcessor=(n,p)=>Processor=p;
require('../background-dsp.js');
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
test('FFT round trip and actual satellite library',()=>{
  const n=512,fft=new FFT(n),r=Float32Array.from({length:n},(_,i)=>Math.sin(i*.123)),original=r.slice(),im=new Float32Array(n);
  fft.run(r,im);fft.run(r,im,true);for(let i=0;i<n;i++)assert.ok(Math.abs(r[i]-original[i])<1e-5);
  assert.equal(typeof satellite.propagate,'function');
});
test('autonomous real catalog propagation, new sources and stereo output while hidden',()=>{
  const p=new Processor();setup(p);
  const records=catalog();assert.ok(records.length>16000);
  send(p,{type:'records-begin'});
  for(let i=0;i<records.length;i+=256)send(p,{type:'records-chunk',records:records.slice(i,i+256)});
  send(p,{type:'records-end'});send(p,{type:'visibility',visible:false});
  const old=Date.now,epoch=Date.parse('2026-12-07T00:00:00Z');
  let peak=0,maxMs=0;const out=[[new Float32Array(128),new Float32Array(128)],[new Float32Array(128),new Float32Array(128)]];
  try{Date.now=()=>epoch+p.frames/sampleRate*1000;send(p,{type:'start'});
    for(let i=0;i<3750;i++){const start=performance.now();assert.equal(p.process([],out),true);maxMs=Math.max(maxMs,performance.now()-start);for(const a of out)for(const ch of a)for(const v of ch){assert.ok(Number.isFinite(v));peak=Math.max(peak,Math.abs(v));}}
    assert.ok(p.propagations>records.length*5);assert.ok(p.events>0);assert.ok(peak>0);assert.ok(p.positionUpdates>=190);
    assert.equal(p.messages.filter(m=>m.type==='telemetry').length,0);
    send(p,{type:'snapshot',id:7});const report=p.messages.at(-1);assert.equal(report.id,7);assert.equal(report.seconds,10);assert.ok(report.events>0);
    send(p,{type:'stop'});p.process([],out);assert.ok(out.flat().every(a=>a.every(x=>x===0)));
    console.log({catalog:records.length,events:report.events,updates:report.positionUpdates,propagations:report.propagations,voices:report.voices,peak,maxBlockMs:maxMs.toFixed(2)});
  }finally{Date.now=old;}
});
