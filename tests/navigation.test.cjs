const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const route=html.split('// A URL change is a view transition, not a new document navigation.')[1].split('</script>')[0];
function mock(url){
  let href=url,initCalls=0,listenCalls=0,cancelCalls=0;
  const events={},button={disabled:true,addEventListener(name,fn){events[name]=fn;}};
  const dataset={};
  const scope={
    URL,URLSearchParams,
    location:{get search(){return new URL(href).search;},get href(){return href;}},
    document:{documentElement:{dataset}},history:{pushState(a,b,url){href=url.href;}},
    $:id=>id==='listenButton'?button:{open:false},
    sound:{toggle(options){assert.equal(options.waitForPreload,true);listenCalls++;},cancelStart(){cancelCalls++;}},
    compass:{enabled:false,pending:false},selected:null,init(){initCalls++;},draw(){},
    requestCurrentLocation(){},stopCurrentLocation(){},
    window:{addEventListener(name,fn){events[name]=fn;}},
  };
  vm.runInNewContext(route,scope);
  return {dataset,button,events,counts:()=>({initCalls,listenCalls,cancelCalls}),url:()=>href,setUrl:x=>{href=x;}};
}
test('landing has no autoplay or geolocation and Listen opens the radar once',async()=>{
  const app=mock('https://example.com/satellite-sound/');
  assert.equal(app.dataset.view,'landing');assert.equal(app.button.disabled,false);
  assert.equal(app.counts().initCalls,0);assert.equal(app.counts().listenCalls,0);
  const entrance=app.events.click();
  assert.equal(app.dataset.view,'loading');
  await entrance;
  assert.equal(app.dataset.view,'sky');assert.match(app.url(),/view=sky/);
  assert.equal(app.counts().initCalls,1);assert.equal(app.counts().listenCalls,1);
  app.setUrl('https://example.com/satellite-sound/');app.events.popstate();
  assert.equal(app.dataset.view,'landing');
  app.setUrl('https://example.com/satellite-sound/?view=sky');app.events.popstate();
  assert.equal(app.dataset.view,'sky');assert.equal(app.counts().initCalls,1);
  assert.equal(app.counts().listenCalls,1); // forward does not unlock sound
});
test('direct radar URL initializes with sound off',()=>{
  const app=mock('https://example.com/satellite-sound/?view=sky');
  assert.equal(app.dataset.view,'sky');assert.equal(app.counts().initCalls,1);
  assert.equal(app.counts().listenCalls,0);
});
