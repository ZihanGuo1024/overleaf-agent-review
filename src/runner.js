'use strict';
const Counts = require('./reviewCounts');
function halt(code) { return ['project_changed', 'cancelled', 'write_unconfirmed', 'bridge_failed', 'bridge_timeout', 'tracking_out_of_sync', 'review_lease_lost', 'review_file_mismatch'].includes(code); }
const unavailable = new Set(['file_not_ready','file_changed','editor_changed','review_context_changed','review_preview_expired','expired']);
async function run(pack, deps) {
  const results = new Map(), settled = new Set();
  const list = () => [...results.entries()].sort((a,b)=>a[0]-b[0]).map(([,result])=>result);
  const restored=deps.initialCounts?{counts:deps.initialCounts,indexes:deps.decidedIndexes || []}:Counts.restore(pack,deps.decisions);
  const counts={...restored.counts},finished=new Set(restored.indexes);
  const indexes=new Map(Object.entries(deps.decisionIndexes||restored.decisionIndexes||{}));
  const initial=new Set(restored.indexes),states=new Map();
  for(const [key,index] of indexes)states.set(index,deps.decisions?.[key]?.state);
  const notify=()=>deps.progress?.({...counts,total,completed:Counts.completed(counts),pending:total-Counts.completed(counts)});
  const save = (index,result) => {
    results.set(index,compact(result));settled.add(index);finished.add(index);
    if(result.state!=='retained')counts[result.state]++;
    states.set(index,result.state==='retained'?result.previous:result.state);
    notify();
  };
  const compact=result=>({...result,item:{id:result.item.id,file:result.item.file,reviewKey:result.item.reviewKey}});
  const total=pack.count ?? pack.suggestions.length;
  let index=0, suspended=null, revisit=null;notify();
  function reconcile(updates){
    for(const update of updates){
      if(update.state!=='pending')continue;
      const position=indexes.get(update.reviewKey),state=states.get(position)||deps.decisions?.[update.reviewKey]?.state;
      // Old edit history can also match a later manual change. Only a
      // still-confirmed write can be reopened by this undo notification.
      if(state!=='written')continue;
      if(deps.decisions)delete deps.decisions[update.reviewKey];
      if(position===undefined||!finished.has(position))continue;
      finished.delete(position);settled.delete(position);results.delete(position);states.delete(position);
      if(state&&counts[state]>0)counts[state]--;
      if(initial.delete(position))counts.retained--;
    }
    notify();
  }
  // A loading failure says nothing about the original. Only an explicit
  // skip can take it out of the queue. A retry always starts at prepare.
  async function recover(item,code) {
    if(!deps.unavailable)throw Object.assign(new Error(code),{code,file:item.file,results:list()});
    await deps.call('cancel',{});
    deps.assertCurrent();
    const choice=await deps.unavailable(item,{index,position:Counts.position(index,finished),remaining:total-finished.size});
    deps.assertCurrent();
    if(choice==='retry')return;
    if(choice!=='skip')throw Object.assign(new Error('已停止'),{code:'cancelled',results:list()});
    const result={item,state:'skipped',code:'manual_skip'};
    save(index,result);await deps.record(result);index++;
  }
  async function relocate(request) {
    await deps.call('cancel',{});
    deps.assertCurrent();
    const rows = await deps.relocate(request);
    deps.assertCurrent();
    let first = total;
    for (const row of rows) {
      const {index:at,reviewKey,code} = row;
      const previous = results.get(at);
      if ((finished.has(at) && previous?.state !== 'skipped') ||
          (previous && previous.item.reviewKey !== reviewKey)) throw new Error('Invalid relocation target');
      indexes.set(reviewKey,at);
      if (code) {
        if (!previous) counts.skipped++;
        results.set(at,{item:previous?.item || {id:row.id,file:row.file,reviewKey},state:'skipped',code});
        states.set(at,'skipped');finished.add(at);settled.add(at);
        if(deps.decisions)deps.decisions[reviewKey]={state:'skipped',code};
      } else {
        if (previous) counts.skipped--;
        finished.delete(at);settled.delete(at);results.delete(at);states.delete(at);
        if(deps.decisions)delete deps.decisions[reviewKey];
        first = Math.min(first,at);
      }
    }
    notify();
    return first;
  }
  deps.observe?.(reconcile);
  try{
  if(deps.relocateFirst){
    index=await relocate(deps.relocateFirst);
    if(index===total)return list();
  }
  while(settled.size<total){
    if(revisit && settled.has(revisit.target)){
      deps.revisited?.(results.get(revisit.target));
      index=revisit.from;
      revisit=null;
    }
    if(index>=total){index=0;while(settled.has(index))index++}
    if(settled.has(index)){index++;continue}
    deps.assertCurrent();
    const item = deps.itemAt ? await deps.itemAt(index) : pack.suggestions[index];
    deps.assertCurrent();
    if(item.reviewKey)indexes.set(item.reviewKey,index);
    const retained=deps.decisions?.[item.reviewKey];
    if(retained?.state==='unknown')throw Object.assign(new Error('先核对上次未确认的写入'),{code:'write_unconfirmed',results:list()});
    if(retained && ['written','rejected'].includes(retained.state)){save(index,{item,state:'retained',previous:retained.state});await deps.retained?.({item,state:retained.state});if(index%100===0)await new Promise(resolve=>setTimeout(resolve,0));index++;continue}
    let prepared;
    try { prepared = suspended?.index===index?suspended.prepared:await deps.call('prepare', { item, projectId: deps.projectId, presentation:deps.presentation?.({index,total,remaining:total-finished.size,position:Counts.position(index,finished)}) });suspended=null; }
    catch (error) { if(['review_lease_lost','cancelled','project_changed'].includes(error.code))throw error;throw Object.assign(new Error('连接中断，没有自动重试'), { code: 'bridge_timeout', results:list() }); }
    deps.assertCurrent();
    if (!prepared.ok) {
      if(unavailable.has(prepared.code)){await recover(item,prepared.code);continue}
      if(prepared.code==='tracking_out_of_sync')throw Object.assign(new Error('定位记录已失效'),{code:prepared.code,file:item.file,results:list()});
      const result = { item, state: 'skipped', code: prepared.code };
      save(index,result); await deps.record(result);
      if (halt(prepared.code)) throw Object.assign(new Error('审阅已停止'), { code: prepared.code, results:list() });
      index++;continue;
    }
    const decision = await deps.review(item, prepared, { index, total, single:Boolean(revisit||deps.single), get remaining(){return total-finished.size}, get position(){return Counts.position(index,finished)}, isPending:i=>!finished.has(i), isDecided:item=>['written','rejected'].includes(deps.decisions?.[item.reviewKey]?.state) });
    deps.assertCurrent();
    if(decision.defer){
      if(!revisit&&!deps.single)throw new Error('Invalid return to skipped list');
      await deps.call('cancel',{});deps.assertCurrent();
      if(deps.single)return list();
      // Returning from the preview makes no decision. Restore the previous
      // skip only if it had already left this run's pending queue.
      if(revisit.previous)save(index,revisit.previous);
      index=revisit.from;revisit=null;deps.revisited?.(null);
      continue;
    }
    if(decision.revisit?.all){
      if(revisit||deps.single)throw new Error('Invalid relocation request');
      await relocate(decision.revisit);
      // Keep the active suggestion and rebuild its preview with fresh source.
      continue;
    }
    if(decision.revisit){
      const {index:target,reviewKey}=decision.revisit;
      if(revisit||deps.single||!Number.isInteger(target)||target<0||target>=total)throw new Error('Invalid revisit target');
      const candidate=deps.itemAt?await deps.itemAt(target):pack.suggestions[target];
      deps.assertCurrent();
      const saved=results.get(target) || deps.decisions?.[reviewKey];
      if(!reviewKey||candidate.reviewKey!==reviewKey||saved?.state!=='skipped')throw new Error('Invalid skipped suggestion');
      await deps.call('cancel',{});deps.assertCurrent();
      const previous=results.get(target);
      if(settled.delete(target)){
        finished.delete(target);results.delete(target);states.delete(target);counts.skipped--;notify();
      }
      revisit={from:index,target,previous};
      index=target;continue;
    }
    if(unavailable.has(decision.skipped)){await recover(item,decision.skipped);continue}
    if(Number.isInteger(decision.navigate)){
      if(decision.navigate<0||decision.navigate>=total||finished.has(decision.navigate))throw new Error('无效的审阅导航目标');
      if(decision.skipped){const result={item,state:'skipped',code:decision.skipped};save(index,result);await deps.record(result)}
      await deps.call('cancel',{});deps.assertCurrent();index=decision.navigate;continue;
    }
    if (decision.skipped) {
      if(decision.skipped==='tracking_out_of_sync')throw Object.assign(new Error('定位记录已失效'),{code:decision.skipped,file:item.file,results:list()});
      const result = { item, state: 'skipped', code: decision.skipped };
      save(index,result); await deps.record(result);
      if (halt(decision.skipped)) throw Object.assign(new Error('审阅已停止'), { code: decision.skipped, results:list() });
      index++;continue;
    }
    if (decision.accepted !== true) {
      await deps.call('cancel', {});
      const result = { item, state: 'rejected' }; save(index,result); await deps.record(result); index++;continue;
    }
    let applied;
    try { applied = await deps.call('apply', { token: decision.token, projectId: deps.projectId }); }
    catch (error) { if(['review_lease_lost','cancelled','project_changed'].includes(error.code))throw error;throw Object.assign(new Error('写入状态未确认，检查当前文件；不要重复接受'), { code: 'write_unconfirmed', results:list() }); }
    // A manual file switch can race the acceptance RPC. Nothing was written:
    // wait for another human decision on this item, without prepare/open or
    // recording it as skipped. The previous approval is never replayed.
    if(applied.suspended===true && applied.changedDocument===false){suspended={index,prepared:{...prepared,token:decision.token,inline:false,suspended:true}};continue;}
    if(applied.changedDocument===false && unavailable.has(applied.code)){await recover(item,applied.code);continue}
    if(applied.code==='review_lease_lost')throw Object.assign(new Error('标签页审阅权限已失效，请重新开始审阅'),{code:applied.code,results:list()});
    if(applied.code==='tracking_out_of_sync')throw Object.assign(new Error('定位记录已失效'),{code:applied.code,file:item.file,results:list()});
    const verified = applied.ok === true && applied.verified === true;
    const code = applied.code || (verified ? '' : 'write_unconfirmed');
    const result = { item, state: verified ? 'written' : applied.changedDocument ? 'unknown' : 'skipped', code };
    save(index,result); await deps.record(result);
    if (!verified && halt(code)) throw Object.assign(new Error('写入未确认，停止后续项'), { code, results:list() });
    index++;
  }
  if(revisit)deps.revisited?.(results.get(revisit.target));
  return list();
  }finally{deps.observe?.(null)}
}
module.exports = { run, halt };
