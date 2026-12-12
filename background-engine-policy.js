/* Platform defaults and explicit diagnostic overrides. No acoustic processing. */
(function(g){
  'use strict';
  function isAndroid(navigator){
    return navigator?.userAgentData?.platform==='Android'||/Android/i.test(navigator?.userAgent||'');
  }
  function audioMode(navigator,search){
    const q=new URLSearchParams(search),debug=q.get('debug')==='1',android=isAndroid(navigator);
    const explicit=q.get('audioEngine');
    if(q.get('engine')==='legacy')return 'legacy';
    if(debug&&['main','buffered','motion','realtime','realtime-native'].includes(explicit))return explicit;
    if(q.get('buffered')==='1')return 'buffered';
    if(q.get('splitReverb')==='1')return 'realtime';
    if(debug&&(q.has('dsp')||q.has('latencyMs')||q.has('quantum')||q.get('reverb')==='off'))return 'realtime-native';
    return android?'adaptive':'main';
  }
  function desired(hidden,motion){return hidden||!motion?'buffered':'motion';}
  g.SatelliteEnginePolicy={isAndroid,audioMode,desired};
})(globalThis);
