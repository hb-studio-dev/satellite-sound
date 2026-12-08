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
  // Approximate a constant patch of a reference LEO shell. The solid-angle
  // to surface-area Jacobian is distance² / cos(incidence). A tangent-based
  // conversion also accounts for the finite width of the zenith cone.
  // Only the optical axis matters, so roll never changes the zoom.
  function fovScale(frame,displayFov,altitudeKm=550){
    if(!frame)return 1;
    const R=6371,S=R+altitudeKm,u=Math.max(-1,Math.min(1,frame.forward[2]));
    const incidence=Math.sqrt(1-(R/S)**2*(1-u*u));
    const distance=S*incidence-R*u;
    const half=displayFov*RAD/2;
    return Math.min(1,Math.atan(Math.tan(half)*altitudeKm/distance*Math.sqrt(incidence))/half);
  }
  // With zoom, express the angular radius in the original zenith FOV units.
  // This keeps the radar, audio envelopes and HRTF spatial mapping aligned.
  function project(e,n,u,frame,scale=1){
    const v=[e,n,u],x=dot(v,frame.right),y=dot(v,frame.up),z=dot(v,frame.forward);
    const angle=Math.atan2(Math.hypot(x,y),z)*DEG/scale;
    return {az:(Math.atan2(x,y)*DEG+360)%360,el:90-angle,a:2*angle};
  }
  globalThis.SatelliteTelescope={quaternion,smooth,basis,inside,project,fovScale};
})();
