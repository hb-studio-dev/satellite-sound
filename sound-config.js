/* Shared config validation and audio curves (window and AudioWorklet). */
(function(g){
  'use strict';
  const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
  const cosine=t=>(1-Math.cos(Math.PI*clamp(t)))/2;
  const mix=(a,b,t)=>a+(b-a)*cosine(t);
  function number(v,name,min,max){
    if(!Number.isFinite(v)||v<min||v>max)throw Error('config.json: '+name+' must be between '+min+' and '+max);
    return v;
  }
  function normalize(raw){
    if(!raw||typeof raw!=='object')throw Error('config.json: expected an object');
    const view=raw.view||{},short=raw.short||{},long=raw.long||{},sv=short.volume||{},lv=long.volume||{},sr=short.reverb||{},lr=long.reverb||{},sg=short.repeatGapSeconds||{},li=long.repeatIntervalRatio||{},master=raw.master||{};
    const val=(v,n)=>number(v,n,0,1);
    const audioFov=number(view.audioFovDeg,'view.audioFovDeg',.02,180);
    const displayFov=number(view.displayFovDeg,'view.displayFovDeg',.01,audioFov-.01);
    const irPath=raw.reverb?.irPath;
    if(typeof irPath!=='string'||!irPath.trim()||!/^(\.\/)?audio\/[^?#]+$/i.test(irPath)||irPath.split('/').includes('..'))throw Error('config.json: reverb.irPath must reference a file in audio/');
    const shortDistanceMin=number(sr.minAltitudeKm,'short.reverb.minAltitudeKm',0,1e9);
    const shortDistanceMax=number(sr.maxAltitudeKm,'short.reverb.maxAltitudeKm',shortDistanceMin+0.001,1e9);
    const shortWetMin=val(sr.min,'short.reverb.min'),shortWetMax=number(sr.max,'short.reverb.max',shortWetMin,1);
    const shortGapMin=number(sg.min,'short.repeatGapSeconds.min',0,3600);
    const shortGapMax=number(sg.max,'short.repeatGapSeconds.max',shortGapMin,3600);
    const longRepeatMin=number(li.min,'long.repeatIntervalRatio.min',.1,10);
    const longRepeatMax=number(li.max,'long.repeatIntervalRatio.max',longRepeatMin,10);
    const entry=raw.entryDelaySeconds||{min:0,max:2};
    const entryDelayMin=number(entry.min,'entryDelaySeconds.min',0,3600);
    const entryDelayMax=number(entry.max,'entryDelaySeconds.max',entryDelayMin,3600);
    return Object.freeze({
      displayFov,audioFov,irPath,entryDelayMin,entryDelayMax,
      shortLevelCenter:val(sv.center,'short.volume.center'),
      shortLevelAtDisplayEdge:val(sv.displayEdge,'short.volume.displayEdge'),
      shortWetMin,shortWetMax,shortDistanceMin,shortDistanceMax,shortGapMin,shortGapMax,
      longLevelCenter:val(lv.center,'long.volume.center'),
      levelAtDisplayEdge:val(lv.displayEdge,'long.volume.displayEdge'),
      longLevelAtAudioEdge:val(lv.audioEdge,'long.volume.audioEdge'),
      longWetCenter:val(lr.center,'long.reverb.center'),
      longWetDeadZone:number(lr.deadZoneRatio,'long.reverb.deadZoneRatio',0,.999),
      longWetAtDisplayEdge:val(lr.displayEdge,'long.reverb.displayEdge'),
      longWetAtAudioEdge:val(lr.audioEdge,'long.reverb.audioEdge'),
      longRepeatMin,longRepeatMax,
      masterGain:val(master.gain,'master.gain'),
      masterFadeIn:number(master.fadeInSeconds,'master.fadeInSeconds',0,60)
    });
  }
  function curves(cfg){
    const edge=f=>clamp(f,.001,cfg.audioFov-.001);
    const level=(a,f)=>{
      const e=edge(f);
      return a<=e?mix(cfg.longLevelCenter,cfg.levelAtDisplayEdge,a/e):mix(cfg.levelAtDisplayEdge,cfg.longLevelAtAudioEdge,(a-e)/(cfg.audioFov-e));
    };
    const shortLevel=(a,f)=>mix(cfg.shortLevelCenter,cfg.shortLevelAtDisplayEdge,a/edge(f));
    const wet=(kind,a,alt,f)=>{
      if(kind==='short')return cfg.shortWetMin+(cfg.shortWetMax-cfg.shortWetMin)*clamp((alt-cfg.shortDistanceMin)/(cfg.shortDistanceMax-cfg.shortDistanceMin));
      const e=edge(f),dead=e*cfg.longWetDeadZone;
      if(a<=dead)return cfg.longWetCenter;
      return a<=e?mix(cfg.longWetCenter,cfg.longWetAtDisplayEdge,(a-dead)/(e-dead)):mix(cfg.longWetAtDisplayEdge,cfg.longWetAtAudioEdge,(a-e)/(cfg.audioFov-e));
    };
    return {level,shortLevel,wet};
  }
  g.SatelliteConfig={normalize,curves};
})(globalThis);
