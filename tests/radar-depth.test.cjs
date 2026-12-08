const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const depthSource=html.slice(html.indexOf('const RADAR_NEAR_KM='),html.indexOf('// Cache one soft radial texture'));
const pointerSource=html.slice(html.indexOf('const SATELLITE_HIT_RADIUS'),html.indexOf('function updateRadarCursor'));
require("../sound-config.js");
global.window={SatelliteSoundConfig:SatelliteConfig.normalize(require("./fixtures/reference-config.json"))};
require('../sound.js');
const {markerAppearance}=window.SatelliteSoundMath;

test('absolute logarithmic depth color is bounded and independent of motion and meter',()=>{
  const scope={};vm.runInNewContext(depthSource,scope);
  const {radarBrightness,color}=scope;
  assert.equal(radarBrightness(300),1);
  assert.equal(radarBrightness(40000),.4);
  assert.equal(radarBrightness(100),1);
  assert.equal(radarBrightness(80000),.4);
  assert.ok(Math.abs(radarBrightness(Math.sqrt(300*40000))-.7)<1e-12);
  assert.ok(radarBrightness(550)>radarBrightness(5000));
  assert.ok(radarBrightness(5000)>radarBrightness(36000));
  assert.equal(color({range:300}),'rgb(105,225,206)');
  assert.equal(color({range:40000}),'rgb(49,103,102)');
  assert.equal(color({range:550,moving:true,meter:1}),color({range:550,moving:false,meter:0}));
});

test('radar draws blooms behind opaque cores, far to near, keeping the sound response independent of range',()=>{
  const calls=[],arcs=[],sats=[
    {id:'near',range:550,el:90,az:0,moving:false},
    {id:'far',range:36000,el:90,az:0,moving:true},
    {id:'middle',range:5000,el:90,az:0,moving:true}
  ];
  let lastArc;
  const ctx=new Proxy({fillStyle:'',arc(...args){lastArc=args;},fill(){arcs.push([this.fillStyle,lastArc[2]]);calls.push('fill');}},{
    get(target,key){return key in target?target[key]:()=>{};}
  });
  const scope={ctx,canvas:{clientWidth:300,clientHeight:300,width:300,height:300},window:{devicePixelRatio:1},radarRadius:()=>120,
    radarAngularMargin:()=>2,RADAR_DRAW_MARGIN_PX:54,compass:{pose:()=>null,heading:()=>0},
    RAD:Math.PI/180,fov:40,drawn:[],sound:{updateMeters(){},markerLevel:()=>.5},
    performance:{now:()=>0},positionsAt:()=>sats,SatelliteSoundMath:{markerAppearance},selected:null,
    drawBloom(x,y,r,alpha){calls.push('glow');},drawRadarLabels(){},records:[{}]};
  vm.runInNewContext(depthSource+html.slice(html.indexOf('function draw(){'),html.indexOf('let selectedRecord')),scope);
  scope.draw();
  assert.equal(scope.drawn.map(p=>p.s.id).join(','),'far,middle,near');
  assert.equal(new Set(scope.drawn.map(p=>p.markerRadius)).size,1);
  assert.deepEqual(calls,['fill','glow','glow','glow','fill','fill','fill']);
  assert.deepEqual(arcs.slice(1).map(a=>a[0]),[scope.color(sats[0]),scope.color(sats[1]),scope.color(sats[2])]);
});

test('overlapping cores select the topmost near satellite; outside cores retains nearest-center selection',()=>{
  const far={s:{id:'far'},x:100,y:100,markerRadius:4,markerExtent:4};
  const near={s:{id:'near'},x:102,y:100,markerRadius:4,markerExtent:4};
  const scope={canvas:{clientWidth:200,clientHeight:200,getBoundingClientRect:()=>({left:0,top:0,width:200,height:200})},
    radarRadius:()=>90,radarLabels:[],drawn:[far,near]};
  vm.runInNewContext(pointerSource,scope);
  assert.equal(scope.satelliteAtPointer(100,100).s.id,'near');
  assert.equal(scope.satelliteAtPointer(91,100).s.id,'far');
});
