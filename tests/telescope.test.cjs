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
    event:(data)=>listeners.get('deviceorientation')?.({type:'deviceorientation',webkitCompassHeading:0,webkitCompassAccuracy:1,beta:65,gamma:0,alpha:0,...data}),
    advance:t=>{now+=t;}};
}
test('Telescope ON requests one permission, enables Compass, OFF stops both and detaches sensors',async()=>{
  const a=mock(),{compass,button,telescope}=a;
  await telescope.events.click();assert.equal(compass.pending,true);assert.equal(a.requests(),1);
  a.event({beta:null});assert.equal(compass.enabled,false);
  a.event({});assert.equal(compass.enabled,true);assert.equal(compass.telescopeEnabled,true);
  assert.equal(button.attributes['aria-pressed'],'true');assert.equal(telescope.attributes['aria-pressed'],'true');
  vector(compass.pose().forward,basis(quaternion(0,65,0)).forward);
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

test('radar and legacy audio use the same fixed-angle virtual observer',()=>{
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const source=html.slice(html.indexOf('function interpolate(p,t)'),html.indexOf('function tick(){'));
  const observer={latitude:0,longitude:0,height:0};
  const sample=(id,beta,angle=0)=>{
    const frame=SatelliteTelescope.virtualFrame(basis(quaternion(0,beta,0)),observer),theta=angle*Math.PI/180;
    const [x,y,z]=frame.origin.map((v,i)=>v+550*(frame.forward[i]*Math.cos(theta)+frame.right[i]*Math.sin(theta)));
    const range=Math.hypot(x-6378.137,y,z);
    const a={rec:{id},x,y,z,e:y/range,n:z/range,u:(x-6378.137)/range,range,altitude:550};
    return {a,b:{...a},moving:false};
  };
  const scope={SatelliteTelescope,observer,Math,DEG:180/Math.PI,RAD:Math.PI/180,fov:40,compass:{pose:()=>null},
    sampleStart:{ms:0},sampleEnd:{ms:1000},
    pairs:[sample('zenith',180),sample('nadir',0),sample('lower-right',0,15),sample('outside-display',0,25),sample('north',90)]};
  vm.createContext(scope);vm.runInContext(source,scope);
  assert.equal(scope.positionsAt(500).map(s=>s.id).join(','),'zenith');
  const frame=basis(quaternion(0,0,0));
  const result=scope.positionsAt(500,0,40,frame);
  assert.equal(result.map(s=>s.id).join(','),'nadir,lower-right');
  near(result[1].el,75);near(result[1].az,90);near(result[0].range,550);
  assert.equal(scope.positionsAt(500,0,65,frame).map(s=>s.id).join(','),'nadir,lower-right,outside-display');
});

// Convert an actual optical-axis roll to the W3C canonical Euler ranges.
// At gimbal/representation boundaries alpha, beta and gamma can all jump
// even though the physical pointing direction is identical.
function eulerFromFrame({right,up,forward}){
  const deg=180/Math.PI,wrap=x=>((x+180)%360+360)%360-180;
  let beta=Math.asin(Math.max(-1,Math.min(1,up[2])))*deg;
  let alpha=Math.atan2(-up[0],up[1])*deg;
  let gamma=Math.atan2(-right[2],-forward[2])*deg;
  if(Math.abs(gamma)>90){alpha+=180;beta=wrap(180-beta);gamma=wrap(gamma+180);}
  return {alpha:(alpha+360)%360,beta,gamma};
}
test('relative attitude holds optical axis and satellite membership through a full roll and compass flips',async()=>{
  const app=mock();await app.telescope.events.click();
  const frame=basis(quaternion(0,65,0));
  const sky=[frame.forward,frame.forward.map((v,i)=>v*Math.cos(.2)+frame.right[i]*Math.sin(.2)),[0,0,1],[0,-1,0]];
  const minDot=Math.cos(Math.PI/9),members=f=>sky.map(v=>inside(...v,f,minDot));
  const initial=members(frame);
  for(let roll=0;roll<=360;roll+=5){
    const r=roll*Math.PI/180,c=Math.cos(r),s=Math.sin(r);
    const rolled={forward:frame.forward,right:frame.right.map((v,i)=>c*v+s*frame.up[i]),up:frame.up.map((v,i)=>c*v-s*frame.right[i])};
    const e=eulerFromFrame(rolled);
    // Reproduce iOS top-edge heading, including a real 180° discontinuity.
    const h=(Math.atan2(rolled.up[0],rolled.up[1])*180/Math.PI+360)%360;
    vector(basis(quaternion(e.alpha,e.beta,e.gamma)).forward,frame.forward);
    app.event({...e,webkitCompassHeading:h});app.advance(16);
    const actual=app.compass.pose();
    vector(actual.forward,frame.forward);
    assert.deepEqual(members(actual),initial);
    near(project(...sky[1],actual).a, .4*180/Math.PI);
    const target=basis(app.compass.poseTarget);
    vector(target.right,rolled.right);vector(target.up,rolled.up);
    near((project(...sky[1],target).az-(90+roll)+540)%360-180,0);
  }
  near(app.compass.yawOffset,0);
  // Turning the optical axis itself must still change the view.
  app.event({alpha:90,beta:65,gamma:0,webkitCompassHeading:270});app.advance(1000);
  assert.ok(app.compass.pose().forward[0]<-.9);
});
test('compass flips or invalid readings do not move the telescope, and disabling reanchors with corrected bearing',async()=>{
  const app=mock();await app.telescope.events.click();app.event({alpha:20,webkitCompassHeading:340});
  const before=app.compass.pose().forward;
  for(let i=0;i<20;i++){app.event({alpha:20,webkitCompassHeading:160});app.advance(100);vector(app.compass.pose().forward,before);}
  app.event({alpha:35,webkitCompassHeading:-1});app.advance(1000);
  assert.ok(app.compass.pose().forward[0]<before[0]);
  app.telescope.events.click();await app.telescope.events.click();
  app.event({alpha:20,beta:115,webkitCompassHeading:160});near(app.compass.yawOffset,0);
});
test('alternating absolute and relative sensor streams cannot change the chosen coordinate reference',async()=>{
  const app=mock();await app.telescope.events.click();app.event({absolute:true,alpha:0});
  const before=app.compass.pose().forward;
  app.event({absolute:false,alpha:180,webkitCompassHeading:0});app.advance(1000);
  vector(app.compass.pose().forward,before);
  app.event({absolute:true,alpha:90});app.advance(1000);
  assert.ok(app.compass.pose().forward[0]<-.9);
});

test('virtual observer follows phone zenith on WGS84 and is roll invariant',()=>{
  const sat=require('../vendor/satellite.min.js'),obs={latitude:35*Math.PI/180,longitude:139*Math.PI/180,height:.1};
  const actual=sat.geodeticToEcf(obs);
  for(const beta of [0,30,90,120,180]){
    const pose=basis(quaternion(0,beta,0)),frame=SatelliteTelescope.virtualFrame(pose,obs);
    const expected=sat.geodeticToEcf(frame.observer);
    assert.ok(Math.hypot(frame.origin[0]-expected.x,frame.origin[1]-expected.y,frame.origin[2]-expected.z)<1e-6);
    near(Math.hypot(...frame.forward),1);near(Math.hypot(...frame.right),1);
    vector(SatelliteTelescope.virtualFrame(basis(quaternion(0,beta,0),90),obs).origin,frame.origin);
    const satellite=frame.origin.map((v,i)=>v+550*frame.forward[i]);
    const delta=satellite.map((v,i)=>v-frame.origin[i]);
    near(project(...delta,frame).a,0);
  }
  const up=SatelliteTelescope.virtualFrame(basis(quaternion(0,180,0)),obs);
  assert.ok(Math.hypot(up.origin[0]-actual.x,up.origin[1]-actual.y,up.origin[2]-actual.z)<1e-6);
  const down=SatelliteTelescope.virtualFrame(basis(quaternion(0,0,0)),obs);
  vector(down.origin,up.origin.map(v=>-v));
  const equator={latitude:0,longitude:0,height:0};
  const horizontal=SatelliteTelescope.virtualFrame(basis(quaternion(0,90,0)),equator);
  near(horizontal.observer.latitude,Math.PI/2);
  assert.ok(horizontal.origin.every(Number.isFinite));
});
test('adaptive stabilizer rejects jitter and follows intentional large rotations quickly',()=>{
  const {stabilize,virtualFrame}=SatelliteTelescope,initial=quaternion(0,0,0);
  let filtered=initial;
  for(let i=0;i<100;i++)filtered=stabilize(filtered,quaternion(0,i%2?.2:-.2,0),16);
  vector(filtered,initial);
  const angle=q=>Math.atan2(Math.hypot(...q.slice(0,3)),Math.abs(q[3]))*360/Math.PI;
  const small=stabilize(initial,quaternion(0,1,0),100);
  assert.ok(angle(small)>0&&angle(small)<.2);
  const large=stabilize(initial,quaternion(0,20,0),100);
  assert.ok(angle(large)>13&&angle(large)<20);
  const obs={latitude:0,longitude:0,height:0};
  vector(virtualFrame(basis(filtered),obs).origin,virtualFrame(basis(initial),obs).origin);
  for(let i=0;i<100;i++)filtered=stabilize(filtered,quaternion(0,20,0),20);
  assert.ok(Math.abs(20-angle(filtered))<.4);
});

// Compute the magnetic heading from the actual physical top edge (not Euler alpha).
function magneticHeading(alpha,beta,gamma){
  const [east,north]=basis(quaternion(alpha,beta,gamma)).up;
  return (Math.atan2(east,north)*180/Math.PI+360)%360;
}
function relativeReading(alpha,beta,gamma,offset){
  return {alpha:(alpha-offset+360)%360,beta,gamma,webkitCompassHeading:magneticHeading(alpha,beta,gamma)};
}

test('relative telescope calibration is invariant to initial inclination, roll and arbitrary yaw origin',async()=>{
  const final=[47,130,-25],target=basis(quaternion(...final));
  const observer={latitude:.61,longitude:2.43,height:.02};
  const wanted=SatelliteTelescope.virtualFrame(target,observer);
  for(const beta of [-180,-145,-110,-65,-20,0,25,65,110,145,179]){
    for(const gamma of [-70,0,70]){
      const app=mock(),offset=(beta+gamma+720)%360;
      await app.telescope.events.click();
      app.event(relativeReading(73,beta,gamma,offset));
      assert.equal(app.compass.telescopeEnabled,true);
      const initial=basis(quaternion(73,beta,gamma));
      vector(app.compass.pose().forward,initial.forward);
      vector(app.compass.pose().right,initial.right);
      app.event(relativeReading(...final,offset));
      // The exact target must not depend on the initialization posture.
      const exact=basis(app.compass.poseTarget);
      vector(exact.forward,target.forward);vector(exact.right,target.right);vector(exact.up,target.up);
      vector(SatelliteTelescope.virtualFrame(exact,observer).origin,wanted.origin);
      // The existing stabilizer may retain at most a quarter degree of jitter.
      for(let i=0;i<20;i++){app.advance(1000);app.compass.pose();}
      const settled=app.compass.pose().forward;
      assert.ok(Math.hypot(...settled.map((v,i)=>v-target.forward[i]))<.005);
    }
  }
});

test('near-vertical top edge cannot anchor relative heading; later valid tilt or absolute pose can',async()=>{
  const app=mock();await app.telescope.events.click();
  app.event({alpha:20,beta:90,gamma:35,webkitCompassHeading:160});
  assert.equal(app.compass.poseTarget,null);assert.equal(app.compass.yawOffset,null);
  assert.equal(app.compass.telescopeEnabled,false);assert.equal(app.compass.pending,true);
  assert.equal(app.timers.size,0);assert.deepEqual(app.failures,[]);
  app.event(relativeReading(47,120,20,137));
  assert.equal(app.compass.telescopeEnabled,true);
  vector(app.compass.pose().forward,basis(quaternion(47,120,20)).forward);
  const absolute=mock();await absolute.telescope.events.click();
  absolute.event({alpha:20,beta:90,gamma:35,webkitCompassHeading:160});
  absolute.event({absolute:true,alpha:47,beta:90,gamma:35});
  assert.equal(absolute.compass.telescopeEnabled,true);
  vector(absolute.compass.pose().forward,basis(quaternion(47,90,35)).forward);
});

test('repeated pose events do not rewrite mode attributes or provoke forced audio sync',async()=>{
  const a=mock();await a.telescope.events.click();a.event({});
  let writes=0;for(const b of [a.button,a.telescope]){
    const old=b.setAttribute;b.setAttribute=function(...args){writes++;old.apply(this,args);};
  }
  for(let i=0;i<120;i++)a.event({beta:65+i/10});
  assert.equal(writes,0);assert.ok(a.compass.telescopeEnabled);
});
test('conservative radar cache preserves all visible ECF points during turns and extrapolation',()=>{
  const {preparePair,ConeCache,virtualFrame}=SatelliteTelescope,cache=new ConeCache(),pairs=[];
  // Deterministic points spanning Earth; include very near and far orbits.
  for(let i=0;i<2000;i++){
    const z=2*(i+.5)/2000-1,r=6500+(i%7)*5000,phi=i*2.399963229728653;
    const a={x:r*Math.sqrt(1-z*z)*Math.cos(phi),y:r*Math.sqrt(1-z*z)*Math.sin(phi),z:r*z};
    const p={a,b:{x:a.x+7*Math.sin(phi),y:a.y+7*Math.cos(phi),z:a.z+3}};preparePair(p);pairs.push(p);
  }
  for(let alpha=0;alpha<360;alpha+=3){
    const frame=virtualFrame(basis(quaternion(alpha,95,2)),{latitude:.8,longitude:1.2,height:.05}),half=29,minDot=Math.cos(half*Math.PI/180);
    const found=cache.get(pairs,1,frame,half);assert.ok(found.length<pairs.length/2);
    const have=new Set(found);
    for(const t of [0,.5,1,2,3])for(const p of pairs){
      const {a,b}=p,[ox,oy,oz]=frame.origin;
      if(inside(a.x+(b.x-a.x)*t-ox,a.y+(b.y-a.y)*t-oy,a.z+(b.z-a.z)*t-oz,frame,minDot))assert.ok(have.has(p));
    }
  }
});
