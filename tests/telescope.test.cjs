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

test('radar and legacy audio view use the same adaptive nadir FOV scale',()=>{
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  const source=html.slice(html.indexOf('function interpolate(p,t)'),html.indexOf('function tick(){'));
  const sample=(id,e,n,u)=>{
    const a={rec:{id},e,n,u,range:100,altitude:500};
    return {a,b:{...a},moving:false};
  };
  const theta=.65*Math.PI/180;
  const scope={SatelliteTelescope,SatelliteSoundConfig:{telescopeReferenceAltitudeKm:550},Math,DEG:180/Math.PI,RAD:Math.PI/180,fov:40,compass:{pose:()=>null},
    sampleStart:{ms:0},sampleEnd:{ms:1000},
    pairs:[sample('zenith',0,0,1),sample('nadir',0,0,-1),sample('lower-right',Math.sin(theta),0,-Math.cos(theta)),sample('north',0,1,0)]};
  vm.createContext(scope);vm.runInContext(source,scope);
  assert.equal(scope.positionsAt(500).map(s=>s.id).join(','),'zenith');
  const frame=basis(quaternion(0,0,0));
  const result=scope.positionsAt(500,0,40,frame);
  assert.equal(result.map(s=>s.id).join(','),'nadir,lower-right');
  near(result[1].el,90-.65/SatelliteTelescope.fovScale(frame,40));near(result[1].az,90);
  assert.equal(scope.positionsAt(500,0,20,frame).map(s=>s.id).join(','),'nadir');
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
  assert.equal(app.compass.yawOffset,0);
  // Turning the optical axis itself must still change the view.
  app.event({alpha:90,beta:65,gamma:0,webkitCompassHeading:270});app.advance(1000);
  assert.ok(app.compass.pose().forward[0]<-.9);
});
test('compass flips or invalid readings do not move the telescope, and disabling reanchors it',async()=>{
  const app=mock();await app.telescope.events.click();app.event({alpha:20,webkitCompassHeading:340});
  const before=app.compass.pose().forward;
  for(let i=0;i<20;i++){app.event({alpha:20,webkitCompassHeading:160});app.advance(100);vector(app.compass.pose().forward,before);}
  app.event({alpha:35,webkitCompassHeading:-1});app.advance(1000);
  assert.ok(app.compass.pose().forward[0]<before[0]);
  app.telescope.events.click();await app.telescope.events.click();
  app.event({alpha:20,webkitCompassHeading:160});assert.equal(app.compass.yawOffset,-180);
});
test('alternating absolute and relative sensor streams cannot change the chosen coordinate reference',async()=>{
  const app=mock();await app.telescope.events.click();app.event({absolute:true,alpha:0});
  const before=app.compass.pose().forward;
  app.event({absolute:false,alpha:180,webkitCompassHeading:0});app.advance(1000);
  vector(app.compass.pose().forward,before);
  app.event({absolute:true,alpha:90});app.advance(1000);
  assert.ok(app.compass.pose().forward[0]<-.999);
});

test('adaptive FOV is continuous, monotonic, independent of roll, and restores original zenith range',()=>{
  const {fovScale}=SatelliteTelescope;
  near(fovScale(null,40),1);
  let previous=0;
  for(let beta=0;beta<=180;beta++){
    const pose=basis(quaternion(0,beta,0)),scale=fovScale(pose,40);
    assert.ok(scale>=previous-1e-12&&scale<=1);
    if(beta)assert.ok(scale-previous<.02);
    near(fovScale(basis(quaternion(0,beta,0),90),40),scale);
    previous=scale;
  }
  near(previous,1);
  const nadir=basis(quaternion(0,0,0)),scale=fovScale(nadir,40);
  assert.ok(40*scale>1.65&&40*scale<1.8);
  assert.ok(40*fovScale(basis(quaternion(0,90,0)),40)>5);
  const edge=20*scale*Math.PI/180,point=[Math.sin(edge),0,-Math.cos(edge)];
  near(project(...point,nadir,scale).a,40);
  assert.ok(inside(...point,nadir,Math.cos(edge)));
  assert.ok(!inside(...point,nadir,Math.cos(edge*.99)));
});
// Measure the actual spherical shell patch with the area of a triangulated
// spherical polygon, independently of the Jacobian used by fovScale.
test('adaptive zoom keeps reference LEO footprint area approximately constant at every elevation',()=>{
  const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const R=6371,S=R+550;
  const shell=d=>{
    const t=-R*d[2]+Math.sqrt(S*S-R*R*(1-d[2]*d[2]));
    return [t*d[0]/S,t*d[1]/S,(R+t*d[2])/S];
  };
  const area=(pose,full)=>{
    const half=full*Math.PI/360,center=shell(pose.forward);
    const points=Array.from({length:128},(_,i)=>{
      const a=i*2*Math.PI/128;
      return shell(pose.forward.map((x,j)=>x*Math.cos(half)+Math.sin(half)*(pose.right[j]*Math.cos(a)+pose.up[j]*Math.sin(a))));
    });
    return points.reduce((sum,a,i)=>{
      const b=points[(i+1)%points.length];
      return sum+2*Math.atan2(Math.abs(dot(center,cross(a,b))),1+dot(center,a)+dot(a,b)+dot(b,center));
    },0);
  };
  const target=area(basis(quaternion(0,180,0)),40);
  for(let beta=0;beta<=180;beta+=5){
    const pose=basis(quaternion(0,beta,0)),actual=area(pose,40*SatelliteTelescope.fovScale(pose,40));
    assert.ok(Math.abs(actual/target-1)<.15,`beta=${beta} ratio=${actual/target}`);
  }
});
