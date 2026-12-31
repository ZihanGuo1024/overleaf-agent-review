'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Skipped = require('../src/skipped');
const Runner = require('../src/runner');
const Keyboard = require('../src/reviewKeyboard');
const {translate} = require('../src/i18n');

test('10,000 skipped suggestions yield 20 excerpts at a time, with the change visible near the end', () => {
  const common = 'Long text '.repeat(40);
  const suggestions = Array.from({length:10000}, (_,i)=>({
    file:i%2 ? 'b.tex' : 'a.tex', reviewKey:String(i), original:common+'old', replacement:common+'new'
  }));
  const decisions = Object.fromEntries(suggestions.map(s=>[s.reviewKey,{state:'skipped',code:'original_missing'}]));
  const last = Skipped.page({suggestions},decisions,'',9999);
  assert.deepEqual([last.page,last.pages,last.total,last.rows.length],[499,500,10000,20]);
  assert.equal(last.rows[19].sourceIndex,9999);
  assert.match(last.rows[0].original,/old$/);
  assert.match(last.rows[0].replacement,/new$/);
  assert.ok(last.rows.every(r=>r.original.length<=156 && r.replacement.length<=156));
  delete decisions[1];
  const first = Skipped.page({suggestions},decisions,'b.tex',-1);
  assert.equal(first.total,4999);
  assert.equal(first.rows[0].sourceIndex,3);
  assert.equal(first.rows[0].index,1);
  assert.equal(Skipped.single({suggestions},decisions,'b.tex','3').suggestions[0].original, common+'old');
  assert.equal(Skipped.page(null,{},'').total,0);
});

for (const outcome of ['accepted','rejected','deferred','ambiguous']) {
  test('active retry returns to the original pending suggestion when '+outcome, async()=>{
    const suggestions=['a','b','c'].map(reviewKey=>({file:'main.tex',reviewKey,id:reviewKey}));
    const prepared=[], applied=[], returned=[], records=[], snapshots=[];
    let requested=false;
    const results=await Runner.run({suggestions},{
      assertCurrent(){}, progress:value=>snapshots.push(value),
      async call(method,params){
        if(method==='prepare'){
          const key=params.item.reviewKey;
          prepared.push(key);
          if(key==='a'&&!requested)return {ok:false,code:'original_missing'};
          if(key==='a'&&outcome==='ambiguous')return {ok:false,code:'ambiguous_match'};
          return {ok:true,token:'fresh-'+key};
        }
        if(method==='apply'){applied.push(params.token);return {ok:true,verified:true}}
        assert.equal(method,'cancel');
      },
      review(item,preview,options){
        if(!requested){
          assert.equal(item.id,'b');requested=true;
          return {revisit:{index:0,reviewKey:'a'}};
        }
        assert.equal(options.single,item.id==='a');
        if(item.id==='a'){
          if(outcome==='deferred')return {defer:true};
          return {accepted:outcome==='accepted',token:preview.token};
        }
        return {accepted:false};
      },
      revisited:result=>returned.push(result),record:r=>records.push(r)
    });
    assert.deepEqual(prepared,['a','b','a','b','c']);
    assert.deepEqual(applied,outcome==='accepted'?['fresh-a']:[]);
    assert.equal(returned.length,1);
    assert.equal(results.length,3);
    assert.equal(snapshots.at(-1).pending,0);
    assert.equal(snapshots.at(-1).skipped,['deferred','ambiguous'].includes(outcome)?1:0);
    if(outcome==='deferred'){assert.equal(returned[0],null);assert.equal(records.length,3)}
    if(outcome==='ambiguous')assert.equal(results[0].code,'ambiguous_match');
    if(outcome==='accepted')assert.equal(results[0].state,'written');
    if(outcome==='rejected')assert.equal(results[0].state,'rejected');
  });
}
test('standalone retry may be dismissed without recording a decision or applying text',async()=>{
  const calls=[];
  const result=await Runner.run({suggestions:[{reviewKey:'a'}]},{
    single:true,assertCurrent(){},record:()=>assert.fail('unexpected decision'),
    call:method=>{calls.push(method);return {ok:true}},
    review:(_,__,options)=>{assert.equal(options.single,true);return {defer:true}}
  });
  assert.deepEqual(result,[]);assert.deepEqual(calls,['prepare','cancel']);
});
test('an old list cannot redirect a retry to a different suggestion',async()=>{
  await assert.rejects(Runner.run({suggestions:[{reviewKey:'a'},{reviewKey:'b'}]},{
    decisions:{c:{state:'skipped'}},assertCurrent(){},
    call:method=>{assert.equal(method,'prepare');return {ok:true}},
    review:()=>({revisit:{index:1,reviewKey:'c'}})
  }),/Invalid skipped suggestion/);
});
test('Enter on the return button never accepts a suggestion, and the skip actions are bilingual',()=>{
  assert.equal(Keyboard.action({key:'Enter',target:{matches:s=>s==='.return-skips'}}),null);
  for(const label of ['返回列表','重新定位','查看已跳过建议','当前范围没有已跳过的建议','关闭列表','Enter 接受（审阅卡片内）']){
    assert.doesNotMatch(translate(label,'en'),/[\u3400-\u9fff]/);
  }
});

test('legacy skip persistence uses the existing lease and preserves every explicit decision',async()=>{
 for(const unsupported of [{error:'Unknown bridge operation'},{disconnected:true},{code:'unsupported_operation'}]){
  const decisions={a:{state:'written'},b:{state:'rejected'},c:{state:'unknown'}},sent=[];
  const result=await Skipped.saveBatch(async message=>{
   sent.push(message);
   if(message.type==='saveSkips')return {ok:false,...unsupported};
   if(message.type==='session')return {ok:true,decisions};
   return {ok:true};
  },'active',['a','b','c','d'].map(reviewKey=>({reviewKey,code:'original_missing'})));
  assert.equal(result.ok,true);
  assert.deepEqual(sent.map(m=>m.type),['saveSkips','reviewRenew','session','progress']);
  assert.equal(sent[1].lease,'active');
  assert.deepEqual(sent[3],{type:'progress',lease:'active',decision:{reviewKey:'d',code:'original_missing',state:'skipped'}});
 }
});

test('skip persistence never falls back on generic failures or continues with a lost lease',async()=>{
 const skips=[{reviewKey:'a',code:'original_missing'}];
 for(const result of [{ok:true},{ok:false,error:'Storage failed'},{ok:false,code:'review_lease_lost'}]){
  const sent=[];
  assert.equal(await Skipped.saveBatch(async m=>{sent.push(m.type);return result},'active',skips),result);
  assert.deepEqual(sent,['saveSkips']);
 }
 const lost={ok:false,code:'review_lease_lost'},sent=[];
 assert.equal(await Skipped.saveBatch(async m=>{
  sent.push(m.type);
  return m.type==='saveSkips'?{ok:false,error:'Unknown bridge operation'}:lost;
 },'expired',skips),lost);
 assert.deepEqual(sent,['saveSkips','reviewRenew']);
});
