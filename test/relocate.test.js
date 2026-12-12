'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Relocate = require('../src/relocate');
const Runner = require('../src/runner');
const Service = require('../src/service');
const I18n = require('../src/i18n');

const item = (reviewKey,original,file='main.tex') => ({reviewKey,id:reviewKey,original,replacement:'new-'+reviewKey,file});
const skipped = {state:'skipped',code:'original_missing'};
function setup(suggestions) {
  const decisions = Object.fromEntries(suggestions.map(i=>[i.reviewKey,skipped]));
  const targets = Relocate.targets({suggestions},decisions,'');
  const files = {'main.tex':'unique repeated repeated new-c','other.tex':'second'};
  let file='main.tex',projectId='project';
  const opens=[];
  const view = {state:{doc:{toString:()=>files[file]}},dispatch:()=>assert.fail('source write')};
  const adapter = {view:()=>view,path:()=>file,projectId:()=>projectId,open:async path=>{
    opens.push(path);
    if(!files[path])return false;
    file=path;return true;
  }};
  const service=Service.create({adapter,crypto:require('node:crypto'),preview:{show:()=>assert.fail('unexpected preview')}});
  const deps = {itemAt:i=>suggestions[i],assertCurrent(){},check:(file,items)=>service.checkSkipped({projectId:'project',file,items})};
  return {targets,decisions,deps,service,opens,files,adapter,changeProject:()=>{projectId='changed'}};
}

test('read-only checks group interleaved files, use live text and never create an acceptance token',async()=>{
  const suggestions = [item('a','unique'),item('b','second','other.tex'),item('c','gone'),item('d','repeated'),
    item('e','absent'),{...item('f','unique'),scope:{start:'no section'}}];
  const h=setup(suggestions);
  const result=await Relocate.scan(h.targets,h.deps);
  assert.deepEqual(result.map(r=>[r.index,r.code]),[[0,''],[2,'already_applied'],[3,'ambiguous_match'],[4,'original_missing'],[5,'scope_missing'],[1,'']]);
  assert.deepEqual(h.opens,['other.tex']);
  assert.equal(h.service.apply({token:'anything'}).code,'expired');
  assert.deepEqual(Relocate.validate({suggestions},h.decisions,'',result).filter(r=>r.state==='pending').map(r=>r.reviewKey),['a','b']);
  h.files['main.tex']='unique unique';
  assert.deepEqual((await h.deps.check('main.tex',[suggestions[0]])).codes,['ambiguous_match']);
});
test('scan time-slices 10,000 full suggestions, even when matching consumes only a partial batch',async()=>{
  const suggestions=Array.from({length:10000},(_,i)=>item(String(i),'x'.repeat(300)+'needle'));
  const h=setup(suggestions);
  let calls=0;
  const rows=await Relocate.scan(h.targets,{...h.deps,check:(_,items)=>{
    assert.ok(items.length<=64);assert.ok(items[0].original.endsWith('needle'));calls++;
    return {ok:true,codes:items.slice(0,13).map(row=>Number(row.id)%2?'':'original_missing')};
  }});
  assert.equal(rows.length,10000);assert.ok(calls>700);
  assert.equal(rows.filter(row=>!row.code).length,5000);
  assert.equal(rows[9999].reviewKey,'9999');
});
test('an unavailable file is attempted once and stays skipped without blocking other files',async()=>{
  const h=setup([...Array.from({length:160},(_,i)=>item(String(i),'old','missing.tex')),item('ok','unique')]);
  const result=await Relocate.scan(h.targets,h.deps);
  assert.deepEqual(h.opens,['missing.tex']);assert.equal(result.at(-1).code,'');
  assert.equal(result.filter(row=>row.code==='file_not_ready').length,160);
});
test('cancel, changed project, restricted file and mismatched queue cannot produce a successful scan',async()=>{
  const a=item('a','unique'), b=item('b','second','other.tex');
  const h=setup([a,b]);
  h.service.begin({file:'main.tex'});
  assert.equal((await h.deps.check('other.tex',[b])).code,'review_file_mismatch');
  h.service.begin({});
  h.adapter.open=async()=>{h.service.cancel();return true};
  await assert.rejects(Relocate.scan(h.targets,h.deps),{code:'cancelled'});
  await assert.rejects(Relocate.scan(h.targets,{...h.deps,itemAt:()=>b}),/已变化/);
  h.changeProject();
  await assert.rejects(Relocate.scan(h.targets,h.deps),{code:'project_changed'});
});

for(const initial of [false,true])test('bulk relocation restores pending counts in pack order '+(initial?'from setup':'during review'),async()=>{
  const suggestions=[item('a','one'),item('b','two'),item('c','three'),item('d','four'),item('e','five')];
  const decisions={a:skipped,b:skipped,c:skipped,e:{state:'rejected'}};
  const cards=[], records=[], progress=[];
  let relocated=false;
  const results=await Runner.run({suggestions},{
    decisions,assertCurrent(){},progress:p=>progress.push(p),relocateFirst:initial?{all:true}:null,
    call(method,{item}){
      assert.notEqual(method,'apply');
      if(method==='cancel')return {ok:true};
      assert.equal(method,'prepare');
      if(!relocated && item.id!=='d')return {ok:false,code:'original_missing'};
      return {ok:true,token:item.id};
    },
    relocate(request){
      assert.equal(request.all,true);relocated=true;
      return [2,1,0].map(index=>({...suggestions[index],index,code:index===1?'ambiguous_match':''}));
    },
    review(row,_,options){
      cards.push([row.id,options.position,options.remaining]);
      if(!relocated)return {revisit:{all:true}};
      assert.equal(options.single,false);
      assert.equal(options.isPending(1),false);assert.equal(options.isPending(4),false);
      return {accepted:false};
    },record:r=>records.push(r)
  });
  assert.deepEqual(cards,initial?[['a',1,3],['c',1,2],['d',1,1]]:[['d',1,1],['d',3,3],['a',1,2],['c',1,1]]);
  assert.equal(results[1].code,'ambiguous_match');assert.equal(results[4].state,'retained');
  assert.equal(progress.at(-1).skipped,1);
  assert.equal(progress.at(-1).pending,0);
  assert.equal(records.some(r=>r.state==='written'),false);
});
test('no match from setup leaves unrelated pending items alone',async()=>{
  const rows=await Runner.run({suggestions:[item('a','old'),item('b','other')]},{
    assertCurrent(){},relocateFirst:{all:true},decisions:{a:skipped},
    call(method){assert.equal(method,'cancel')},
    relocate:()=>[{index:0,reviewKey:'a',file:'main.tex',code:'original_missing'}],
    review:()=>assert.fail('unexpected preview'),record:()=>assert.fail('unexpected decision')
  });
  assert.equal(rows.length,1);assert.equal(rows[0].state,'skipped');
});
test('English relocation feedback keeps the counts and the no-write message',()=>{
  assert.equal(I18n.translate('全部重新定位','en'),'Locate all again');
  assert.equal(I18n.translate('已放回待审列表 8 项，仍跳过 2 项。未写入正文。','en'),'Returned to review: 8. Still skipped: 2. No source changes.');
});
test('unusable tracking for one file cannot discard successful matches in another file',async()=>{
  const h=setup([item('a','unique'),item('b','second','other.tex')]);
  h.service.begin({ledgers:{'main.tex':{base:'X'.repeat(10000),edits:[]}}});
  const result=await Relocate.scan(h.targets,h.deps);
  assert.deepEqual(result.map(r=>r.code),['tracking_out_of_sync','']);
});

test('changing text between pages invalidates old matches and rechecks only that file',async()=>{
  const suggestions=[item('before','second','other.tex'),...Array.from({length:65},(_,i)=>
    item(String(i),i===0?'unique':i===64?'later':'gone-'+i))];
  const h=setup(suggestions);
  h.service.begin({});
  let firstFileReads=0, switched=false;
  const rows=await Relocate.scan(h.targets,{...h.deps,check(file,items){
    if(file==='other.tex')firstFileReads++;
    if(items[0].id==='64'&&!switched){h.files[file]='later';switched=true}
    return h.deps.check(file,items);
  }});
  assert.equal(switched,true);
  assert.equal(firstFileReads,1);
  assert.deepEqual(rows.filter(r=>!r.code).map(r=>r.id),['before','64']);
  assert.equal(rows[1].code,'original_missing');
  assert.equal(rows.length,suggestions.length);
});

test('continuous changes within a batch have bounded retries and do not lose other files',async()=>{
  const h=setup([item('a','second','other.tex'),item('b','unique'),item('c','gone'),item('d','last','last.tex')]);
  h.files['last.tex']='last';
  let calls=0;
  const rows=await Relocate.scan(h.targets,{...h.deps,check(file,items){
    if(file!=='main.tex')return h.deps.check(file,items);
    assert.ok(++calls<=6);
    h.files[file]='unique '+calls;
    return h.deps.check(file,items.slice(0,1));
  }});
  assert.equal(calls,6);
  assert.deepEqual(rows.map(r=>r.code),['','source_changed','source_changed','']);
});

test('unavailable file after a partial result does not retain an early match',async()=>{
  const h=setup([item('a','unique'),item('b','gone')]);
  let calls=0;
  const rows=await Relocate.scan(h.targets,{...h.deps,check:()=>++calls===1?
    {ok:true,revision:1,codes:['']}:{ok:false,code:'file_not_ready'}});
  assert.deepEqual(rows.map(r=>r.code),['file_not_ready','file_not_ready']);
});

test('an empty multi-file scan can restore the starting file without a preview or write',async()=>{
  const h=setup([item('a','gone','other.tex'),item('b','gone','last.tex')]);
  h.files['last.tex']='last';
  const rows=await Relocate.scan(h.targets,h.deps);
  assert.ok(rows.every(row=>row.code));
  assert.equal((await h.service.restoreScanFile({projectId:'project'})).ok,true);
  assert.deepEqual(h.opens,['other.tex','last.tex','main.tex']);
  assert.equal(h.adapter.path(),'main.tex');
});

test('restoration respects manual switching, cancellation and project ownership',async()=>{
  for(const action of ['switch','cancel','project']){
    const h=setup([item('a','gone','other.tex')]);
    await Relocate.scan(h.targets,h.deps);
    if(action==='switch'){h.files['manual.tex']='manual';await h.adapter.open('manual.tex')}
    if(action==='cancel')h.service.cancel();
    if(action==='project')h.changeProject();
    const restored=await h.service.restoreScanFile({projectId:'project'});
    assert.equal(restored.ok,action!=='project');
    assert.equal(h.adapter.path(),action==='switch'?'manual.tex':'other.tex');
  }
});

test('stop while fetching the first recovered card prevents any new prepare or preview',async()=>{
  const a=item('a','unique');
  let stopped=false;
  const calls=[];
  await assert.rejects(Runner.run({suggestions:[a]},{
    relocateFirst:{all:true},decisions:{a:skipped},
    relocate:()=>[{...a,index:0,code:''}],
    assertCurrent(){if(stopped)throw Object.assign(new Error('stopped'),{code:'cancelled'})},
    async itemAt(){await Promise.resolve();stopped=true;return a},
    call(method){calls.push(method);return {ok:true}},
    review(){assert.fail('preview after stop')}
  }),{code:'cancelled'});
  assert.deepEqual(calls,['cancel']);
});

test('a manual switch after the scan wins over opening the first recovered preview',async()=>{
  const a=item('a','second','other.tex'),h=setup([a]);
  const rows=await Relocate.scan(h.targets,h.deps);
  assert.equal(rows[0].code,'');
  await h.adapter.open('main.tex');
  assert.equal((await h.service.prepare({item:a,projectId:'project'})).code,'file_changed');
  assert.equal(h.adapter.path(),'main.tex');
  assert.deepEqual(h.opens,['other.tex','main.tex']);
});
