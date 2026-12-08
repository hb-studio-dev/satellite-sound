const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../permission-help.js','utf8');

function mock(navigator,language='ja'){
  const nodes=Object.fromEntries([
    'permissionHelp','permissionHelpButton','permissionClose','permissionDismiss',
    'permissionRetry','permissionTitle','permissionReason','permissionSteps','permissionNote',
    'permissionPlatform','permissionDocs'
  ].map(id=>[id,{
    open:false,events:{},attributes:{},children:[],textContent:'',
    addEventListener(name,fn){this.events[name]=fn;},
    setAttribute(name,value){this.attributes[name]=value;},
    removeAttribute(name){delete this.attributes[name];delete this[name];},
    replaceChildren(...children){this.children=children;},
    showModal(){this.open=true;},
    close(){this.open=false;this.events.close?.();}
  }]));
  const document={
    documentElement:{dataset:{view:'sky'}},
    getElementById:id=>nodes[id],
    createElement:()=>({textContent:''})
  };
  const window={},retried=[];
  vm.runInNewContext(source,{document,window,navigator});
  let locale=language;
  const help=new window.SatellitePermissionHelp({language:()=>locale,retry:kind=>retried.push(kind)});
  return {help,nodes,retried,setLanguage(value){locale=value;help.refresh();}};
}
const mac='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36';
const safari='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15';
const android='Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36';
const brand=(userAgent,brand,platform)=>({userAgent,userAgentData:{brands:[{brand},{brand:'Chromium'}],platform}});
const cases=[
  ['Mac Brave',brand(mac,'Brave','macOS'),'macOS · Brave',/Brave/,/Mac/,null],
  ['Mac Chrome',brand(mac,'Google Chrome','macOS'),'macOS · Chrome',/Chrome/,/Mac/,'support.google.com'],
  ['Windows Edge',{userAgent:'Mozilla/5.0 (Windows NT 10.0) Chrome/130 Edg/130'},'Windows · Edge',/Edge/,/Windows/,'support.microsoft.com'],
  ['Windows Firefox',{userAgent:'Mozilla/5.0 (Windows NT 10.0) Firefox/130'},'Windows · Firefox',/Firefox/,/Windows/,'support.mozilla.org'],
  ['Mac Safari',{userAgent:safari,maxTouchPoints:0},'macOS · Safari',/Safari/,/Mac/,'support.apple.com'],
  ['iPhone Safari',{userAgent:'Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604'},'iOS · Safari',/Safari/,/Safari/,'support.apple.com'],
  ['iPad desktop Safari',{userAgent:safari,maxTouchPoints:5},'iPadOS · Safari',/Safari/,/Safari/,'support.apple.com'],
  ['iOS Chrome',{userAgent:'Mozilla/5.0 (iPhone) CriOS/130 Mobile Safari/604'},'iOS · Chrome',null,null,null],
  ['iOS Brave',{userAgent:'Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604 Brave'},'iOS · Brave',null,null,null],
  ['Android Chrome',brand(android,'Google Chrome','Android'),'Android · Chrome',/Chrome/,/Android/,'support.google.com'],
  ['Android Firefox',{userAgent:'Mozilla/5.0 (Android) Firefox/130'},'Android · Firefox',/Firefox/,/Android/,null],
  ['Android Samsung',{userAgent:android+' SamsungBrowser/25'},'Android · Samsung Internet',null,/Android/,null],
  ['Android Edge',{userAgent:android+' EdgA/130'},'Android · Edge',null,/Android/,null],
  ['Linux Opera',{userAgent:'Mozilla/5.0 (X11; Linux x86_64) Chrome/130 OPR/110'},'Linux · Opera',null,/Linux/,null],
  ['Vivaldi',{userAgent:mac+' Vivaldi/7.0'},'macOS · Vivaldi',null,/Mac/,null],
  ['ambiguous Chromium',{userAgent:mac},'macOS',null,/Mac/,null],
  ['embedded',{userAgent:'Mozilla/5.0 (iPhone) Instagram'},'iOS ·',null,null,null],
  ['unknown',{userAgent:'UnknownBrowser'},'',null,null,null]
];
for(const [name,nav,label,siteMatch,osMatch,doc] of cases){
  for(const locale of ['ja','en']){
    test(name+' '+locale+' location and compass guidance',()=>{
      const {help,nodes,retried}=mock(nav,locale);
      for(const kind of ['location','compass']){
        help.report(kind,'denied');
        assert.equal(nodes.permissionHelp.open,true);
        assert.equal(nodes.permissionPlatform.hidden,!label);
        if(name==='embedded')assert.equal(nodes.permissionPlatform.textContent,locale==='ja'?'iOS · アプリ内ブラウザ':'iOS · In-app browser');
        else assert.equal(nodes.permissionPlatform.textContent,label);
        const steps=nodes.permissionSteps.children.map(li=>li.textContent);
        assert.ok(steps.length>=2);
        if(kind==='location'){
          if(siteMatch)assert.match(steps[0],siteMatch);
          if(osMatch)assert.match(steps[1],osMatch);
          if(doc)assert.ok(nodes.permissionDocs.href.includes(doc));
          else {assert.equal(nodes.permissionDocs.hidden,true);assert.equal(nodes.permissionDocs.href,undefined);}
        }
        if(kind==='compass'&&name==='Android Chrome'){
          assert.match(steps[0],/Chrome/);
          assert.match(steps[0],locale==='ja'?/モーションセンサー/:/Motion sensors/);
          assert.ok(nodes.permissionDocs.href.includes('Android'));
        }
        if(kind==='compass'&&name==='Mac Brave')assert.match(steps[0],/Brave/);
        if(kind==='compass'&&name==='iPad desktop Safari')assert.doesNotMatch(steps.join(' '),/Mac System Settings|Macの/);
        if(name==='ambiguous Chromium'||name==='unknown')assert.doesNotMatch(steps.join(' '),/Chrome|Edge|Brave|Safari|Firefox/);
        nodes.permissionRetry.events.click();
        assert.equal(nodes.permissionHelp.open,false);
        assert.equal(retried.at(-1),kind);
        help.resolved(kind);
      }
    });
  }
}
test('Brave API resolves asynchronously and refreshes an already open dialog',async()=>{
  let resolveBrave;
  const nav={...brand(mac,'Google Chrome','macOS'),brave:{isBrave:()=>new Promise(resolve=>{resolveBrave=resolve;})}};
  const {help,nodes}=mock(nav);
  help.report('location','denied');
  assert.equal(nodes.permissionPlatform.textContent,'macOS');
  await new Promise(setImmediate);
  resolveBrave(true);
  await new Promise(setImmediate);
  assert.equal(nodes.permissionPlatform.textContent,'macOS · Brave');
  assert.match(nodes.permissionSteps.children[0].textContent,/Brave/);
  assert.equal(nodes.permissionDocs.hidden,true);
});
test('Brave API failure keeps conservative guidance and does not break the dialog',async()=>{
  const nav={...brand(mac,'Google Chrome','macOS'),brave:{isBrave:()=>Promise.reject(new Error('unavailable'))}};
  const {help,nodes}=mock(nav);
  help.report('compass','denied');
  await new Promise(setImmediate);
  assert.equal(nodes.permissionPlatform.textContent,'macOS');
  assert.equal(nodes.permissionHelp.open,true);
});
test('changing language refreshes guidance and stale help links are removed',()=>{
  const {help,nodes,setLanguage}=mock(brand(mac,'Google Chrome','macOS'));
  help.report('location','denied');
  assert.equal(nodes.permissionDocs.hidden,false);
  setLanguage('en');
  assert.match(nodes.permissionTitle.textContent,/location/i);
  assert.match(nodes.permissionSteps.children[1].textContent,/Mac System Settings/);
  help.resolved('location');
  help.report('compass','denied');
  assert.equal(nodes.permissionDocs.hidden,true);
  assert.equal(nodes.permissionDocs.href,undefined);
});
test('insecure connections show HTTPS advice without an unrelated help link',()=>{
  const {help,nodes}=mock(brand(android,'Google Chrome','Android'));
  help.report('location','insecure');
  assert.equal(nodes.permissionSteps.children.length,1);
  assert.match(nodes.permissionSteps.children[0].textContent,/HTTPS/);
  assert.equal(nodes.permissionDocs.hidden,true);
});
