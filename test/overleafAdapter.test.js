const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EditorState}=require('@codemirror/state');
const Adapter=require('../src/overleafAdapter');
const Service=require('../src/service');
const Runner=require('../src/runner');

const owner='0123456789abcdef01234567';
function fixture(){
  let id='a',name='main.tex',loading=false,observe,timeout,wideScans=0,clicks=0;
  const state=text=>EditorState.create({doc:text,extensions:[]});
  const makeView=text=>({state:state(text),dispatch(spec){this.state=this.state.update(spec).state},
    dom:{isConnected:true,querySelector:()=>true,closest:()=>null}});
  let view=makeView('old');
  const root={contains:()=>true,querySelectorAll:()=>rows,querySelector(selector){
    return rows.find(r=>selector.includes('"'+r.id+'"'))?.entity;
  }};
  function row(id,name,folder){
    const group=folder?{previousElementSibling:{getAttribute:key=>key==='role'?'treeitem':folder,querySelector:()=>true},
      parentElement:{closest:()=>root}}:root;
    const row={id,closest:selector=>selector==='[role="tree"]'?group:row,
      getAttribute:key=>({'aria-label':name,role:'treeitem'})[key],textContent:name,
      querySelector:()=>row.entity,querySelectorAll:()=>[],dispatchEvent(event){
        if(event.type==='click'){clicks++;select(id,name);loading=true}
      }};
    row.entity={closest:()=>row,getAttribute:()=>id,isConnected:true};
    return row;
  }
  const rows=[row('a','main.tex'),row('b','part.tex','one'),row('c','part.tex','two')];
  const document={body:{},querySelector:selector=>selector.includes('file-tree-list-root')?root:selector.includes('loading-panel')&&loading?{}:null,
    querySelectorAll(selector){if(selector.includes('.file-tree *')||selector==='*')wideScans++;return []}};
  const window={location:{pathname:'/project/'+owner},overleaf:{unstable:{store:{get:key=>({
    'editor.open_doc_id':id,'editor.open_doc_name':name,'editor.view':view})[key]}}},
    MouseEvent:class{constructor(type){this.type=type}},
    MutationObserver:class{constructor(callback){observe=callback}observe(){}disconnect(){observe=null}},
    setTimeout(fn){timeout=fn},clearTimeout(){timeout=null},setInterval(){},clearInterval(){}};
  function select(next,file){id=next;name=file}
  const adapter=Adapter.create(window,document);
  return {adapter,select,rows,get view(){return view},get clicks(){return clicks},get wideScans(){return wideScans},
    notify(){observe?.()},expire(){timeout?.()},loading(value){loading=value},
    load(text,replace=false){loading=false;if(replace)view=makeView(text);else view.state=state(text);observe?.()}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('same EditorView loads a nested namesake only after the document reset, without a broad tree scan',async()=>{
  const h=fixture(),a=h.adapter;
  assert.equal(a.path(),'main.tex');
  const pending=a.open('two/part.tex',owner);
  await tick();
  assert.equal(h.clicks,1);
  assert.equal(a.path(),'two/part.tex');
  assert.equal(a.view(),null);
  h.loading(false);
  h.view.dispatch({changes:{from:0,insert:'old file edit '}});
  h.notify();assert.equal(a.view(),null);
  h.load('old');
  assert.equal(await pending,true);
  assert.equal(a.view(),h.view);
  assert.equal(h.wideScans,0);
  assert.equal(await a.open('two/part.tex',owner),true);
  assert.equal(h.clicks,1);
});

test('a timed-out switch cannot trust an early filename on retry or capture the previous file as a baseline',async()=>{
  const h=fixture(),a=h.adapter;
  const service=Service.create({adapter:a,preview:{show:async()=>({ok:true}),clear(){}},crypto:globalThis.crypto});
  service.begin();
  const params={projectId:owner,item:{id:'x',file:'one/part.tex',original:'old',replacement:'edited'}};
  const first=service.prepare(params);
  await tick();h.loading(false);h.expire();
  assert.equal((await first).code,'file_not_ready');
  assert.equal(service.snapshot().ok,false);
  const retry=service.prepare(params);
  await tick();assert.equal(h.clicks,1);assert.equal(a.view(),null);
  h.load('new file old');
  const p=await retry;assert.equal(p.ok,true);
  assert.equal(p.journal[0].base,'new file old');
  assert.equal(service.apply({token:p.token}).verified,true);
  assert.equal(h.view.state.doc.toString(),'new file edited');
});

test('a replaced view and repeated same-view document switches keep every first suggestion in the queue',async()=>{
  const h=fixture(),a=h.adapter;
  const service=Service.create({adapter:a,preview:{show:async()=>({ok:true}),clear(){}},crypto:globalThis.crypto});
  service.begin();
  const suggestions=Array.from({length:24},(_,i)=>({file:['one/part.tex','two/part.tex','main.tex'][i%3],id:String(i),original:'old',replacement:'new'}));
  const reviewed=[];
  const results=await Runner.run({suggestions},{projectId:owner,assertCurrent(){},async call(method,p){
    const response=service[method](p);
    if(method==='prepare'){await tick();h.load('old',h.clicks%4===0)}
    return response;
  },async review(item){reviewed.push(item.id);return {accepted:false}},record(){}});
  assert.deepEqual(reviewed,suggestions.map(i=>i.id));
  assert.equal(results.some(r=>r.state==='skipped'),false);
  assert.equal(h.clicks,24);assert.equal(h.wideScans,0);
});

test('a mismatched or hidden tree row never falls back to a same-named root file',()=>{
  const h=fixture();
  h.select('b','main.tex');
  assert.equal(h.adapter.path(),'');
  h.select('unmounted','part.tex');
  assert.equal(h.adapter.path(),'');
  assert.equal(h.adapter.view(),null);
});
test('Stop cancels a pending reused-view load even if the requested document arrives later',async()=>{
  const h=fixture(),a=h.adapter;
  let running=true;
  const opened=a.open('one/part.tex',owner,()=>running);
  await tick();running=false;h.notify();
  assert.equal(await opened,false);
  h.load('old');assert.equal(h.clicks,1);
});
