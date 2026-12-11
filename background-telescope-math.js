/* Device pose and satellite projection shared by the window and AudioWorklet.
   ENU = east, north, up; the optical axis is the rear camera (-device Z). */
(() => {
  'use strict';
  const RAD=Math.PI/180, DEG=1/RAD;
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const mul=(a,b)=>[
    a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],
    a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
    a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],
    a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]
  ];
  // DeviceOrientation uses intrinsic Z-X'-Y'' rotations.
  function quaternion(alpha,beta,gamma){
    const a=alpha*RAD/2,b=beta*RAD/2,c=gamma*RAD/2;
    return mul(mul([0,0,Math.sin(a),Math.cos(a)],[Math.sin(b),0,0,Math.cos(b)]),
      [0,Math.sin(c),0,Math.cos(c)]);
  }
  function smooth(a,b,t){
    if(!a)return b.slice();
    const sign=a.reduce((sum,v,i)=>sum+v*b[i],0)<0?-1:1;
    const q=a.map((v,i)=>v+(sign*b[i]-v)*t),length=Math.hypot(...q);
    return q.map(v=>v/length);
  }
  function basis(q,screenAngle=0){
    const [x,y,z,w]=q;
    const right=[1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y)];
    const up=[2*(x*y-w*z),1-2*(x*x+z*z),2*(y*z+w*x)];
    const forward=[-2*(x*z+w*y),-2*(y*z-w*x),-(1-2*(x*x+y*y))];
    const a=screenAngle*RAD,c=Math.cos(a),s=Math.sin(a);
    return {right:right.map((v,i)=>c*v-s*up[i]),up:up.map((v,i)=>c*v+s*right[i]),forward};
  }
  // Fast rejection before allocating or evaluating angles for the full catalog.
  function inside(e,n,u,frame,minDot){
    const forward=e*frame.forward[0]+n*frame.forward[1]+u*frame.forward[2];
    // For a cone at most a hemisphere, avoid a square root for most points.
    if(minDot>=0)return forward>=-1e-12&&forward*forward>=minDot*minDot*(e*e+n*n+u*u)-1e-12;
    return forward>=minDot*Math.hypot(e,n,u)-1e-12;
  }
  // Small attitude changes are held inside a 0.25° deadband. Slowly
  // follow modest changes (650 ms); large intentional turns use 80 ms.
  // Quaternion interpolation avoids Euler singularities and preserves roll.
  function stabilize(a,b,dt){
    if(!a)return b.slice();
    const cosine=Math.min(1,Math.abs(a.reduce((sum,v,i)=>sum+v*b[i],0)));
    const angle=2*Math.acos(cosine)*DEG;
    if(angle<=.25||dt<=0)return a;
    const blend=Math.max(0,Math.min(1,(angle-1)/7));
    const tau=650+(80-650)*blend*blend*(3-2*blend);
    return smooth(a,b,1-Math.exp(-dt/tau));
  }
  // Rotate the phone's local ENU frame into Earth-fixed (ECF) coordinates.
  // Its optical axis is the geodetic zenith of the virtual observer.
  // WGS84 surface normal (not a ray cast through the Earth); use the real
  // observer's altitude so pointing straight up exactly restores the view.
  function virtualFrame(pose,observer){
    if(!pose||!observer)return null;
    const lat=observer.latitude,lon=observer.longitude,height=observer.height||0;
    const sl=Math.sin(lat),cl=Math.cos(lat),so=Math.sin(lon),co=Math.cos(lon);
    const east=[-so,co,0],north=[-sl*co,-sl*so,cl],up=[cl*co,cl*so,sl];
    const ecf=v=>east.map((e,i)=>e*v[0]+north[i]*v[1]+up[i]*v[2]);
    const forward=ecf(pose.forward),right=ecf(pose.right),screenUp=ecf(pose.up);
    const [x,y,z]=forward,flattening=1/298.257223563,e2=flattening*(2-flattening);
    const N=6378.137/Math.sqrt(1-e2*z*z);
    const origin=[(N+height)*x,(N+height)*y,(N*(1-e2)+height)*z];
    return {forward,right,up:screenUp,origin,observer:{latitude:Math.atan2(z,Math.hypot(x,y)),longitude:Math.atan2(y,x),height}};
  }
  // Compute apparent satellite motion from the same (fixed for this sample
  // pair) virtual observer, not from movement of the user's phone.
  function movingAt(a,b,frame){
    const [ox,oy,oz]=frame.origin;
    const ax=a.x-ox,ay=a.y-oy,az=a.z-oz,bx=b.x-ox,by=b.y-oy,bz=b.z-oz;
    const al=Math.hypot(ax,ay,az),bl=Math.hypot(bx,by,bz);
    if(!(al>0&&bl>0))return false;
    return (ax/al-bx/bl)**2+(ay/al-by/bl)**2+(az/al-bz/bl)**2>1e-8;
  }
  function project(e,n,u,frame){
    const v=[e,n,u],x=dot(v,frame.right),y=dot(v,frame.up),z=dot(v,frame.forward);
    const angle=Math.atan2(Math.hypot(x,y),z)*DEG;
    return {az:(Math.atan2(x,y)*DEG+360)%360,el:90-angle,a:2*angle};
  }
  // Conservative geocentric cone for the radar. A virtual observer's
  // origin and every accepted sight-line lie in the view cone, so their
  // sum (the satellite ECF vector) does too for cone angles below 90°.
  // Bound normalized displacement for t in [0,3], including the radar's
  // two-second extrapolation, by 2*|p-a|/|a| <= 6*|b-a|/|a|.
  function preparePair(pair){
    const {a,b}=pair,r=Math.hypot(a.x,a.y,a.z);
    pair.gx=a.x/r;pair.gy=a.y/r;pair.gz=a.z/r;
    pair.gpad=6*Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z)/r;
  }
  class ConeCache{
    constructor(){this.values=[];this.source=null;}
    get(pairs,version,frame,halfAngle){
      const [ox,oy,oz]=frame.origin;
      if(halfAngle+8>=90||!inside(ox,oy,oz,frame,Math.cos(halfAngle*RAD)))return pairs;
      const f=frame.forward;
      if(this.source===pairs&&this.version===version&&halfAngle<=this.halfAngle&&dot(f,this.center)>=Math.cos(8*RAD))return this.values;
      this.source=pairs;this.version=version;this.center=f.slice();this.halfAngle=halfAngle;
      const threshold=Math.cos((halfAngle+8)*RAD),values=this.values;values.length=0;
      for(const p of pairs)if(!Number.isFinite(p.gpad)||p.gx*f[0]+p.gy*f[1]+p.gz*f[2]+p.gpad>=threshold-1e-10)values.push(p);
      return values;
    }
  }
  globalThis.SatelliteTelescope={preparePair,ConeCache,quaternion,smooth,basis,inside,project,stabilize,virtualFrame,movingAt};
})();
