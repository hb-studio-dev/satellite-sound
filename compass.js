/* Absolute device heading, shared by the radar and audio. */
(() => {
  'use strict';
  const wrap=a=>((a+180)%360+360)%360-180;
  window.SatelliteCompass=class {
    constructor(button,status,{onFailure=()=>{},onSuccess=()=>{}}={}){
      this.button=button;this.status=status;this.enabled=false;this.pending=false;
      this.onFailure=onFailure;this.onSuccess=onSuccess;this.generation=0;
      this.angle=0;this.target=0;this.lastTime=performance.now();this.hasReading=false;
      this.onOrientation=e=>{
        if(!this.pending&&!this.enabled)return;
        let h;
        if(Number.isFinite(e.webkitCompassHeading)&&e.webkitCompassHeading>=0&&!(e.webkitCompassAccuracy<0))h=e.webkitCompassHeading;
        else if((e.absolute||e.type==='deviceorientationabsolute')&&Number.isFinite(e.alpha))h=360-e.alpha;
        else return;
        this.rawHeading=h;this.updateTarget();
        const first=!this.hasReading;
        if(first){this.angle=this.target;this.hasReading=true;}
        this.pending=false;this.enabled=true;this.button.setAttribute('aria-pressed','true');
        this.report('');clearTimeout(this.timeout);if(first)this.onSuccess();
      };
      this.onScreen=()=>{if(this.enabled)this.updateTarget();};
      button.addEventListener('click',()=>this.toggle());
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
      this.pending=true;this.report('Waiting for compass…');
      const generation=++this.generation;
      const fail=reason=>{
        if(generation!==this.generation)return;
        this.stop();this.onFailure(reason);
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
      ++this.generation;clearTimeout(this.timeout);this.pending=false;this.enabled=false;this.hasReading=false;this.target=0;
      this.button.setAttribute('aria-pressed','false');this.report('');
      window.removeEventListener('deviceorientationabsolute',this.onOrientation);
      window.removeEventListener('deviceorientation',this.onOrientation);
      window.removeEventListener('orientationchange',this.onScreen);
      screen.orientation?.removeEventListener('change',this.onScreen);
    }
  };
})();
