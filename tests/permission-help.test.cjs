const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../permission-help.js','utf8');

function mock(userAgent,maxTouchPoints,language){
  const nodes=Object.fromEntries([
    'permissionHelp','permissionHelpButton','permissionClose','permissionDismiss',
    'permissionRetry','permissionTitle','permissionReason','permissionSteps','permissionNote'
  ].map(id=>[id,{
    open:false,events:{},attributes:{},children:[],textContent:'',
    addEventListener(name,fn){this.events[name]=fn;},
    setAttribute(name,value){this.attributes[name]=value;},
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
  vm.runInNewContext(source,{document,window,navigator:{userAgent,maxTouchPoints}});
  let locale=language;
  const help=new window.SatellitePermissionHelp({language:()=>locale,retry:kind=>retried.push(kind)});
  return {help,nodes,retried,setLanguage(value){locale=value;help.refresh();}};
}

const browsers=[
  ['Chrome','Mozilla/5.0 (Macintosh) Chrome/130 Safari/537.36',0],
  ['Brave','Mozilla/5.0 (Macintosh) Chrome/130 Safari/537.36 Brave',0],
  ['Edge','Mozilla/5.0 (Windows NT 10.0) Chrome/130 Edg/130',0],
  ['Firefox','Mozilla/5.0 (Windows NT 10.0) Firefox/130',0],
  ['Safari','Mozilla/5.0 (Macintosh) Version/18 Safari/605',0],
  ['iOS','Mozilla/5.0 (iPhone) CriOS/130 Safari/604',5],
  ['iPad','Mozilla/5.0 (Macintosh) Version/18 Safari/605',5],
  ['Android','Mozilla/5.0 (Android) Firefox/130',5],
  ['in-app','Mozilla/5.0 (iPhone) Instagram',5],
  ['unknown','UnknownBrowser',0]
];

for(const [name,ua,touch] of browsers){
  for(const locale of ['ja','en']){
    test(name+' '+locale+' permission guidance uses no browser brand',()=>{
      const {help,nodes,retried}=mock(ua,touch,locale);
      for(const kind of ['location','compass']){
        help.report(kind,'denied');
        assert.equal(nodes.permissionHelp.open,true);
        const steps=nodes.permissionSteps.children.map(li=>li.textContent);
        assert.ok(steps.length>=2);
        assert.doesNotMatch([nodes.permissionTitle.textContent,nodes.permissionReason.textContent,...steps].join(' '),/Chrome|Chromium|Edge|Brave|Safari|Firefox|Opera/i);
        nodes.permissionRetry.events.click();
        assert.equal(nodes.permissionHelp.open,false);
        assert.equal(retried.at(-1),kind);
        help.resolved(kind);
      }
    });
  }
}

test('location instructions adapt to device and refresh language',()=>{
  const {help,nodes,setLanguage}=mock('Mozilla/5.0 (Android) Chrome/130',5,'ja');
  help.report('location','denied');
  assert.match(nodes.permissionSteps.children[1].textContent,/Android/);
  setLanguage('en');
  assert.match(nodes.permissionTitle.textContent,/location/i);
  assert.match(nodes.permissionSteps.children[1].textContent,/Android/);
  help.resolved('location');
  assert.equal(nodes.permissionHelpButton.hidden,true);
});
