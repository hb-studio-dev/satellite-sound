const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const source=html.split('function setupLanguagePicker(){')[1].split('setupLanguagePicker();')[0];
function mock(){
  const nodes={},events={};
  const document={activeElement:null,addEventListener(name,fn){events[name]=fn;},createElement(){return element();}};
  const window={innerWidth:320,innerHeight:568,events:{},addEventListener(name,fn){this.events[name]=fn;}};
  function element(){
    return {hidden:false,children:[],style:{},attributes:{},events:{},
      addEventListener(name,fn){this.events[name]=fn;},
      setAttribute(name,value){this.attributes[name]=value;},
      append(child){this.children.push(child);},
      dispatchEvent(e){this.onchange?.(e);this.events[e.type]?.(e);},
      focus(){document.activeElement=this;},scrollIntoView(){},
      getBoundingClientRect(){return {right:315,bottom:90,width:90};},
      offsetWidth:160,
      contains(target){return this===target||this.children.some(child=>child.contains(target));}
    };
  }
  for(const id of ['language','languagePicker','languageTrigger','languagePopup','languageValue'])nodes[id]=element();
  const select=nodes.language;let value='auto',changes=0;
  select.options=['auto','ja','en'].map((id,i)=>({value:id,textContent:['自動','日本語','English'][i],get selected(){return value===id;}}));
  Object.defineProperties(select,{value:{get:()=>value,set:v=>value=v},selectedIndex:{get:()=>select.options.findIndex(o=>o.selected)}});
  select.onchange=()=>{changes++;select.options[0].textContent=value==='en'?'Auto':'自動';};
  const {languagePicker:picker,languageTrigger:trigger,languagePopup:popup,languageValue:label}=nodes;
  picker.append(select);picker.append(trigger);picker.append(popup);
  popup.hidden=true;trigger.hidden=true;
  const scope={document,window,$:id=>nodes[id],Event:class{constructor(type){this.type=type;}}};
  vm.runInNewContext('function setupLanguagePicker(){'+source+'\nsetupLanguagePicker();',scope);
  return {select,picker,trigger,popup,label,document,window,events,changes:()=>changes};
}
test('language popup retains native language changes, does not close on internal pointer events',()=>{
  const app=mock(),{trigger,popup,select,label,events,document}=app;
  assert.equal(select.hidden,true);assert.equal(trigger.hidden,false);
  assert.equal(label.textContent,'自動');
  trigger.events.click();
  assert.equal(popup.hidden,false);assert.equal(trigger.attributes['aria-expanded'],'true');
  events.pointerdown({target:popup.children[2]});
  assert.equal(popup.hidden,false);
  // Native change handler translates the automatic option before the popup refresh.
  popup.children[2].events.click();
  assert.equal(select.value,'en');assert.equal(app.changes(),1);
  assert.equal(label.textContent,'English');
  assert.equal(popup.children[0].textContent,'Auto');
  assert.equal(popup.children[2].attributes['aria-selected'],'true');
  assert.equal(popup.hidden,true);assert.equal(document.activeElement,trigger);
});
test('outside pointer, Escape, repeat click and navigation dismiss the popup',()=>{
  const {trigger,popup,events,document,window}=mock();
  trigger.events.click();events.pointerdown({target:{}});
  assert.equal(popup.hidden,true);
  trigger.events.click();popup.events.keydown({key:'Escape',preventDefault(){}});
  assert.equal(popup.hidden,true);assert.equal(document.activeElement,trigger);
  trigger.events.click();trigger.events.click();assert.equal(popup.hidden,true);
  trigger.events.click();window.events.popstate();assert.equal(popup.hidden,true);
});
test('keyboard navigation and narrow viewport positioning',()=>{
  const {trigger,popup,document,window}=mock();
  trigger.events.keydown({key:'ArrowDown',preventDefault(){}});
  assert.equal(popup.hidden,false);assert.equal(document.activeElement,popup.children[0]);
  popup.events.keydown({key:'End',preventDefault(){}});
  assert.equal(document.activeElement,popup.children[2]);
  popup.events.keydown({key:'ArrowDown',preventDefault(){}});
  assert.equal(document.activeElement,popup.children[0]);
  popup.events.keydown({key:'ArrowUp',preventDefault(){}});
  assert.equal(document.activeElement,popup.children[2]);
  assert.equal(popup.style.left,'152px');
  window.innerWidth=280;window.events.resize();assert.equal(popup.style.left,'112px');
});
