const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const route=html.split('// A URL change is a view transition, not a new document navigation.')[1].split('// End of the normal satellite application')[0];
function mock(url){
  let href=url,initCalls=0,listenCalls=0,cancelCalls=0,helpFlushes=0,helpResets=0;
  const events={},button={disabled:true,addEventListener(name,fn){events[name]=fn;}};
  const dataset={};
  let finishPreload;const preloadPromise=new Promise(resolve=>{finishPreload=resolve;});
  const scope={
    URL,URLSearchParams,
    location:{get search(){return new URL(href).search;},get href(){return href;}},
    document:{documentElement:{dataset}},history:{pushState(a,b,url){href=url.href;}},
    $:id=>id==='listenButton'?button:{open:false},
    sound:{preloadPromise,toggle(options){assert.equal(options.waitForPreload,true);listenCalls++;},cancelStart(){cancelCalls++;}},
    compass:{enabled:false,pending:false},selected:null,async init(){initCalls++;},draw(){},
    requestCurrentLocation(){},stopCurrentLocation(){},
    permissionHelp:{flush(){helpFlushes++;},reset(){helpResets++;}},locationError:false,showStatus(){},
    window:{addEventListener(name,fn){events[name]=fn;}},
  };
  vm.runInNewContext(route,scope);
  return {dataset,button,events,finishPreload,counts:()=>({initCalls,listenCalls,cancelCalls,helpFlushes,helpResets}),url:()=>href,setUrl:x=>{href=x;}};
}
test('landing has no autoplay or geolocation and Listen opens the radar once',async()=>{
  const app=mock('https://example.com/satellite-sound/');
  assert.equal(app.dataset.view,'landing');assert.equal(app.button.disabled,true);assert.equal(app.counts().helpResets,1);
  app.finishPreload();await new Promise(setImmediate);
  assert.equal(app.button.disabled,false);
  assert.equal(app.counts().initCalls,0);assert.equal(app.counts().listenCalls,0);
  const entrance=app.events.click();
  assert.equal(app.dataset.view,'loading');
  await entrance;
  assert.equal(app.dataset.view,'sky');assert.match(app.url(),/view=sky/);assert.equal(app.counts().helpFlushes,1);
  assert.equal(app.counts().initCalls,1);assert.equal(app.counts().listenCalls,1);
  app.setUrl('https://example.com/satellite-sound/');app.events.popstate();
  assert.equal(app.dataset.view,'landing');assert.equal(app.counts().helpResets,2);
  app.setUrl('https://example.com/satellite-sound/?view=sky');app.events.popstate();
  assert.equal(app.dataset.view,'loading');
  await new Promise(setImmediate);
  assert.equal(app.dataset.view,'sky');assert.equal(app.counts().initCalls,1);assert.equal(app.counts().helpFlushes,2);
  assert.equal(app.counts().listenCalls,1); // forward does not unlock sound
});
test('direct radar URL finishes loading with sound off',async()=>{
  const app=mock('https://example.com/satellite-sound/?view=sky');
  assert.equal(app.dataset.view,'loading');
  await new Promise(setImmediate);assert.equal(app.dataset.view,'loading');
  app.finishPreload();await new Promise(setImmediate);
  assert.equal(app.dataset.view,'sky');assert.equal(app.counts().initCalls,1);
  assert.equal(app.counts().listenCalls,0);assert.equal(app.counts().helpFlushes,1);
});

test('only visible radar frames update the volume marker',()=>{
  const animate=html.match(/function animate\(timeMs\)\{[\s\S]*?\n\}/)[0];
  const doc={hidden:false,documentElement:{dataset:{view:'landing'}}};
  const frames=[];
  const scope={observer:null,radarTestOff:false,document:doc,draw(){},updateRadarCursor(){},requestAnimationFrame(){},
    drawVolumeMarker:time=>frames.push(time)};
  vm.runInNewContext(animate,scope);
  scope.animate(10);
  doc.documentElement.dataset.view='loading';scope.animate(20);
  doc.documentElement.dataset.view='sky';scope.animate(30);
  doc.hidden=true;scope.animate(40);
  doc.hidden=false;scope.animate(50);
  assert.deepEqual(frames,[30,50]);
});
