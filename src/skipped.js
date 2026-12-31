'use strict';
// A skip is diagnostic information, never a saved approval or rejection.
// Send small pages of excerpts. The original pack remains the only source
// for a retry, even when a suggestion is too long to display in the list.
const pageSize = 20;
function previews({original, replacement}) {
  let offset = 0;
  while (offset < original.length && original[offset] === replacement[offset]) offset++;
  function excerpt(text) {
    if (text.length <= 156) return text;
    let start = Math.max(0, Math.min(offset - 52, text.length - 154));
    if (/^[\uDC00-\uDFFF]$/.test(text[start])) start--;
    const segment = text.slice(start, start + 154).replace(/[\uD800-\uDBFF]$/, '');
    return (start ? '…' : '') + segment + (start + segment.length < text.length ? '…' : '');
  }
  return {original:excerpt(original), replacement:excerpt(replacement)};
}
function page(pack, decisions, file, requested = 0) {
  const matches = [];
  let index = 0;
  for (const [sourceIndex, item] of (pack?.suggestions || []).entries()) {
    if (file && item.file !== file) continue;
    const record = decisions[item.reviewKey];
    if (record?.state === 'skipped') matches.push({item, sourceIndex, index, code:record.code});
    index++;
  }
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Math.max(0, Math.min(pages - 1, Number.isInteger(requested) ? requested : 0));
  const rows = matches.slice(current * pageSize, (current + 1) * pageSize).map(({item,sourceIndex,index,code}) => ({
    sourceIndex, index, code, reviewKey:item.reviewKey, file:item.file,
    ...previews(item)
  }));
  return {rows, total:matches.length, page:current, pages};
}
function single(pack, decisions, file, key) {
  const sourceIndex = pack.suggestions.findIndex(item => item.reviewKey === key);
  const item = pack.suggestions[sourceIndex];
  if (!item || decisions[key]?.state !== 'skipped' || (file && file !== item.file)) {
    throw new Error('建议或审阅范围已变化，请重新打开已跳过列表');
  }
  return {...pack, suggestions:[{...item,sourceIndex}]};
}
const upgrade = '扩展后台不支持此操作，请重新加载扩展并刷新 Overleaf，再恢复上次审阅';
function unsupported(reply){
  // Prior workers checked pairing before reporting an unknown operation.
  return reply?.ok===false && (reply.code==='unsupported_operation' ||
    reply.error==='Unknown bridge operation' || reply.error==='Unknown review operation' ||
    reply.disconnected===true);
}

async function saveBatch(send,lease,skips){
  const result=await send({type:'saveSkips',lease,skips});
  if(!unsupported(result))return result;
  // Pre-1.11 workers can still record a skip through the leased progress
  // endpoint. Never retry a write, use this for an arbitrary failure, or
  // downgrade a saved human decision to a skip.
  if(!lease)return {ok:false,error:upgrade};
  const owner=await send({type:'reviewRenew',lease});
  if(!owner.ok)return unsupported(owner)?{ok:false,error:upgrade}:owner;
  const saved=await send({type:'session'});
  if(!saved.ok||!saved.decisions)return {ok:false,error:upgrade};
  for(const {reviewKey,code} of skips){
    const previous=saved.decisions[reviewKey];
    if(previous && previous.state!=='skipped')continue;
    const reply=await send({type:'progress',lease,decision:{reviewKey,code,state:'skipped'}});
    if(!reply.ok)return unsupported(reply)?{ok:false,error:upgrade}:reply;
  }
  return {ok:true};
}
module.exports = {page,single,saveBatch,unsupported,upgrade};
