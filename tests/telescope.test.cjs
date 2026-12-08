const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../background-telescope-math.js');
const {basis,quaternion,smooth,inside,project}=SatelliteTelescope;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
const vector=(a,b)=>a.forEach((v,i)=>near(v,b[i]));
test('rear-camera optical axis reaches all directions, including nadir and zenith',()=>{
  for(const [a,b,c,expected] of [[0,0,0,[0,0,-1]],[0,90,0,[0,1,0]],
    [0,180,0,[0,0,1]],[0,-90,0,[0,-1,0]],[270,90,0,[1,0,0]],[90,90,0,[-1,0,0]],
    [0,45,0,[0,Math.SQRT1_2,-Math.SQRT1_2]],[0,135,0,[0,Math.SQRT1_2,Math.SQRT1_2]]]){
    const f=basis(quaternion(a,b,c));vector(f.forward,expected);
    near(project(...expected,f).a,0);
    assert.equal(inside(...expected,f,Math.cos(Math.PI/9)),true);
    assert.equal(inside(...expected.map(x=>-x),f,Math.cos(Math.PI/9)),false);
  }
});
test('projection keeps screen right/up, angular edge, roll and landscape correct',()=>{
  const q=quaternion(0,90,0),f=basis(q),r=20*Math.PI/180;
  const p=[Math.sin(r),Math.cos(r),0],angles=project(...p,f);
  near(angles.a,40);near(angles.az,90);
  assert.equal(inside(...p,f,Math.cos(r)),true);
  assert.equal(inside(...p,f,Math.cos(r-.001)),false);
  const landscape=basis(q,90);
  vector(landscape.forward,f.forward);near(Math.sin(project(...p,landscape).az*Math.PI/180),0);
  const rolled=basis(quaternion(0,90,90));
  near(Math.hypot(...rolled.forward),1);
  for(const key of ['up','right','forward'])near(Math.hypot(...rolled[key]),1);
});
test('quaternion smoothing crosses heading wrap without a 360-degree jump',()=>{
  const q=smooth(quaternion(359,90,0),quaternion(1,90,0),.5);
  vector(basis(q).forward,[0,1,0]);
});
function mock(permission='granted'){
  let now=0,seq=0,requests=0;const listeners=new Map(),timers=new Map(),failures=[];
  const element=()=>({attributes:{'aria-pressed':'false'},events:{},setAttribute(k,v){this.attributes[k]=v;},addEventListener(k,f){this.events[k]=f;}});
  const button=element(),telescope=element(),status={};
  const window={isSecureContext:true,DeviceOrientationEvent:{requestPermission:async()=>{requests++;return permission;}},
    addEventListener(k,f){listeners.set(k,f);},removeEventListener(k,f){if(listeners.get(k)===f)listeners.delete(k);}};
  const scope={window,screen:{orientation:{angle:0,addEventListener(){},removeEventListener(){}}},SatelliteTelescope,
    performance:{now:()=>now},setTimeout:f=>{timers.set(++seq,f);return seq;},clearTimeout:k=>timers.delete(k)};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../compass.js','utf8'),scope);
  const compass=new window.SatelliteCompass(button,status,{telescopeButton:telescope,onFailure:r=>failures.push(r)});
  return {compass,button,telescope,failures,listeners,requests:()=>requests,timers,
    event:(data)=>listeners.get('deviceorientation')?.({type:'deviceorientation',webkitCompassHeading:0,webkitCompassAccuracy:1,beta:90,gamma:0,alpha:0,...data}),
    advance:t=>{now+=t;}};
}
test('Telescope ON requests one permission, enables Compass, OFF stops both and detaches sensors',async()=>{
  const a=mock(),{compass,button,telescope}=a;
  await telescope.events.click();assert.equal(compass.pending,true);assert.equal(a.requests(),1);
  a.event({beta:null});assert.equal(compass.enabled,false);
  a.event({});assert.equal(compass.enabled,true);assert.equal(compass.telescopeEnabled,true);
  assert.equal(button.attributes['aria-pressed'],'true');assert.equal(telescope.attributes['aria-pressed'],'true');
  vector(compass.pose().forward,[0,1,0]);
  a.event({beta:0});a.advance(1000);assert.ok(compass.pose().forward[2]<-.999);
  telescope.events.click();assert.equal(compass.enabled,false);assert.equal(compass.pose(),null);assert.equal(a.listeners.size,0);
  assert.equal(button.attributes['aria-pressed'],'false');assert.equal(telescope.attributes['aria-pressed'],'false');
});
test('Compass alone remains independent; enabling Telescope reuses active sensors and Compass OFF stops both',async()=>{
  const a=mock();await a.button.events.click();a.event({});
  assert.equal(a.compass.enabled,true);assert.equal(a.compass.telescopeEnabled,false);
  await a.telescope.events.click();assert.equal(a.requests(),1);assert.ok(a.compass.pose());
  a.button.events.click();assert.equal(a.compass.enabled,false);assert.equal(a.compass.telescopeEnabled,false);
});
test('denied permission and missing pose do not leave partial mode enabled; retry preserves intent',async()=>{
  const denied=mock('denied');await denied.telescope.events.click();
  assert.deepEqual(denied.failures,['denied']);assert.equal(denied.compass.enabled,false);assert.equal(denied.compass.telescopeEnabled,false);
  await denied.compass.retry();assert.equal(denied.requests(),2);
  const missing=mock();await missing.button.events.click();missing.event({beta:null});
  await missing.telescope.events.click();for(const f of [...missing.timers.values()])f();
  assert.deepEqual(missing.failures,['unavailable']);assert.equal(missing.compass.enabled,false);assert.equal(missing.compass.telescopeEnabled,false);
  await missing.compass.retry();missing.event({});assert.equal(missing.compass.telescopeEnabled,true);
});

test('radar and legacy audio view filter can rotate to nadir without changing the FOV',()=>{
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const source=html.slice(html.indexOf('function interpolate(p,t)'),html.indexOf('function tick(){'));
  const sample=(id,e,n,u)=>{
    const a={rec:{id},e,n,u,range:100,altitude:500};
    return {a,b:{...a},moving:false};
  };
  const theta=15*Math.PI/180;
  const scope={SatelliteTelescope,Math,DEG:180/Math.PI,RAD:Math.PI/180,fov:40,compass:{pose:()=>null},
    sampleStart:{ms:0},sampleEnd:{ms:1000},
    pairs:[sample('zenith',0,0,1),sample('nadir',0,0,-1),sample('lower-right',Math.sin(theta),0,-Math.cos(theta)),sample('north',0,1,0)]};
  vm.createContext(scope);vm.runInContext(source,scope);
  assert.equal(scope.positionsAt(500).map(s=>s.id).join(','),'zenith');
  const frame=basis(quaternion(0,0,0));
  const result=scope.positionsAt(500,0,40,frame);
  assert.equal(result.map(s=>s.id).join(','),'nadir,lower-right');
  near(result[1].el,75);near(result[1].az,90);
  assert.equal(scope.positionsAt(500,0,20,frame).map(s=>s.id).join(','),'nadir');
});
