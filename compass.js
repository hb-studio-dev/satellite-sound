/* Absolute device heading, shared by the radar and audio. */
(() => {
  'use strict';
  const wrap=a=>((a+180)%360+360)%360-180;
  window.SatelliteCompass=class {
    constructor(button,status,{onFailure=()=>{},onSuccess=()=>{},telescopeButton=null}={}){
      this.button=button;this.status=status;this.enabled=false;this.pending=false;
      this.onFailure=onFailure;this.onSuccess=onSuccess;this.generation=0;
      this.telescopeButton=telescopeButton;this.telescopeRequested=false;this.telescopeEnabled=false;
      this.poseTarget=null;this.poseValue=null;this.yawOffset=null;this.poseTime=performance.now();this.failedTelescope=false;
      this.angle=0;this.target=0;this.lastTime=performance.now();this.hasReading=false;
      this.onOrientation=e=>{
        if(!this.pending&&!this.enabled)return;
        let h;
        if(Number.isFinite(e.webkitCompassHeading)&&e.webkitCompassHeading>=0&&!(e.webkitCompassAccuracy<0))h=e.webkitCompassHeading;
        else if((e.absolute||e.type==='deviceorientationabsolute')&&Number.isFinite(e.alpha))h=360-e.alpha;
        // A temporary invalid compass reading must not stop pose tracking.
        // Once anchored, relative alpha can bridge the gap.
        if(Number.isFinite(h)){this.rawHeading=h;this.updateTarget();}
        else if(!this.hasReading||this.yawOffset===null||!Number.isFinite(e.alpha))return;
        if([e.beta,e.gamma].every(Number.isFinite)){
          // Prefer an earth-referenced alpha. Safari also exposes a compass
          // heading when alpha is relative; use that to anchor the yaw.
          const absolute=(e.absolute||e.type==='deviceorientationabsolute')&&Number.isFinite(e.alpha);
          if(!absolute&&Number.isFinite(h)&&Number.isFinite(e.alpha)){
            const offset=wrap(-h-e.alpha);
            this.yawOffset=this.yawOffset===null?offset:this.yawOffset+wrap(offset-this.yawOffset)*.2;
          }
          const alpha=absolute?e.alpha:Number.isFinite(e.alpha)&&this.yawOffset!==null?e.alpha+this.yawOffset:-h;
          if(Number.isFinite(alpha)){
            this.poseTarget=SatelliteTelescope.quaternion(alpha,e.beta,e.gamma);
            if(!this.poseValue)this.poseValue=this.poseTarget.slice();
          }
        }
        if(this.telescopeRequested&&!this.poseTarget)return;
        const first=!this.hasReading;
        if(first){this.angle=this.target;this.hasReading=true;}
        this.pending=false;this.enabled=true;this.button.setAttribute('aria-pressed','true');
        this.report('');clearTimeout(this.timeout);
        if(this.telescopeRequested)this.setTelescopeActive(true);
        if(first)this.onSuccess();
      };
      this.onScreen=()=>{if(this.enabled)this.updateTarget();};
      button.addEventListener('click',()=>this.toggle());
      telescopeButton?.addEventListener('click',()=>this.toggleTelescope());
    }
    setTelescopeActive(active){
      if(active&&!this.telescopeEnabled){this.poseValue=this.poseTarget.slice();this.poseTime=performance.now();}
      this.telescopeEnabled=active;
      this.telescopeButton?.setAttribute('aria-pressed',String(active));
      this.telescopeButton?.setAttribute('aria-busy',String(this.telescopeRequested&&!active));
    }
    toggleTelescope(){
      if(this.telescopeRequested||this.telescopeEnabled){this.stop();return;}
      this.telescopeRequested=true;this.failedTelescope=false;this.setTelescopeActive(false);
      if(this.enabled&&this.poseTarget){this.setTelescopeActive(true);return;}
      if(this.pending)return; // The current permission request can serve both.
      if(this.enabled){
        this.report('Waiting for device orientation…');
        this.timeout=setTimeout(()=>this.fail('unavailable'),6000);
        return;
      }
      return this.start();
    }
    retry(){return this.failedTelescope?this.toggleTelescope():this.toggle();}
    pose(){
      if(!this.telescopeEnabled||!this.poseTarget)return null;
      const now=performance.now(),dt=Math.max(0,Math.min(1000,now-this.poseTime));this.poseTime=now;
      this.poseValue=SatelliteTelescope.smooth(this.poseValue,this.poseTarget,1-Math.exp(-dt/100));
      return SatelliteTelescope.basis(this.poseValue,screen.orientation?.angle??window.orientation??0);
    }
    fail(reason){
      this.failedTelescope=this.telescopeRequested;
      this.stop();this.onFailure(reason);
    }
    updateTarget(){
      const screenAngle=screen.orientation?.angle??window.orientation??0;
      this.target=(this.rawHeading+screenAngle+360)%360;
    }
    heading(){
      const now=performance.now(),dt=Math.min(1000,now-this.lastTime);this.lastTime=now;
      this.angle+=wrap(this.target-this.angle)*(1-Math.exp(-dt/100));
      return this.angle;
    }
    report(message){this.status.textContent=message;this.status.hidden=!message;}
    async toggle(){
      if(this.enabled||this.pending){this.stop();return;}
      this.failedTelescope=false;
      return this.start();
    }
    async start(){
      this.pending=true;this.report(this.telescopeRequested?'Waiting for device orientation…':'Waiting for compass…');
      const generation=++this.generation;
      const fail=reason=>{
        if(generation!==this.generation)return;
        this.fail(reason);
      };
      try{
        if(!window.isSecureContext){fail('insecure');return;}
        const O=window.DeviceOrientationEvent;
        if(!O){fail('unsupported');return;}
        if(typeof O.requestPermission==='function'){
          const permission=await O.requestPermission(true);
          if(generation!==this.generation)return;
          if(permission!=='granted'){fail('denied');return;}
        }
        if(!this.pending||generation!==this.generation)return;
        window.addEventListener('deviceorientationabsolute',this.onOrientation);
        window.addEventListener('deviceorientation',this.onOrientation);
        window.addEventListener('orientationchange',this.onScreen);
        screen.orientation?.addEventListener('change',this.onScreen);
        this.timeout=setTimeout(()=>{if(this.pending)fail('unavailable');},6000);
      }catch(e){fail(e?.name==='NotAllowedError'||e?.name==='SecurityError'?'denied':'unavailable');}
    }
    stop(){
      ++this.generation;clearTimeout(this.timeout);this.pending=false;this.enabled=false;this.hasReading=false;this.angle=this.target=0;
      this.telescopeRequested=false;this.setTelescopeActive(false);this.poseValue=this.poseTarget=this.yawOffset=null;
      this.button.setAttribute('aria-pressed','false');this.report('');
      window.removeEventListener('deviceorientationabsolute',this.onOrientation);
      window.removeEventListener('deviceorientation',this.onOrientation);
      window.removeEventListener('orientationchange',this.onScreen);
      screen.orientation?.removeEventListener('change',this.onScreen);
    }
  };
})();
