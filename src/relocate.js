'use strict';
const Core = require('./suggestions');
const validCode = code => typeof code === 'string' && (code === '' || Object.hasOwn(Core.skipped,code));
const changed = () => new Error('建议或审阅范围已变化，请重新打开已跳过列表');

// Indexes belong to the scoped queue, including its already decided entries.
// Group by file only for reading. Recovered suggestions keep their pack order.
function targets(pack, decisions, file) {
  const files = new Map();
  let index = 0;
  for (const item of pack?.suggestions || []) {
    if (file && item.file !== file) continue;
    if (decisions[item.reviewKey]?.state === 'skipped') {
      if (!files.has(item.file)) files.set(item.file, []);
      files.get(item.file).push({index, file:item.file, reviewKey:item.reviewKey});
    }
    index++;
  }
  return [...files.values()].flat();
}

// Only the skip diagnostics may change. The snapshot must still describe
// every skipped item in the same scope when the scan commits.
function validate(pack, decisions, file, results) {
  const expected = targets(pack, decisions, file);
  if (!Array.isArray(results) || expected.length !== results.length) throw changed();
  return expected.map(({reviewKey}, i) => {
    const row = results[i];
    if (row?.reviewKey !== reviewKey || !validCode(row.code)) throw changed();
    return {reviewKey, state:row.code ? 'skipped' : 'pending', code:row.code};
  });
}

async function scan(targets, {itemAt, check, assertCurrent, progress}) {
  const results = [];
  const report = () => progress?.(results.length, targets.length);
  let start = 0, revision, retries = 0;
  report();
  batches: for (let offset = 0; offset < targets.length;) {
    assertCurrent();
    const file = targets[offset].file;
    if (offset !== start && targets[start].file !== file) {
      start = offset;
      retries = 0;
      revision = undefined;
    }
    const items = [];
    let size = 0;
    while (offset < targets.length && targets[offset].file === file && items.length < 64 && size < 131072) {
      const row = targets[offset++];
      const item = await itemAt(row.index,offset-1);
      assertCurrent();
      if (!item || item.file !== file || item.reviewKey !== row.reviewKey) throw changed();
      items.push(item);
      size += item.original.length + item.replacement.length + (item.before?.length || 0) + (item.after?.length || 0);
    }
    let done = 0;
    while (done < items.length) {
      assertCurrent();
      const response = await check(file,items.slice(done));
      assertCurrent();
      // A collaborator can edit between any two slices, even in a single
      // batch. Never combine matches from two versions of one file.
      const changedSource = response.ok && revision !== undefined && response.revision !== revision;
      if (changedSource || !response.ok) {
        const code = changedSource ? 'source_changed' : response.code;
        if (!['file_not_ready','tracking_out_of_sync','source_changed'].includes(code)) throw Object.assign(new Error(code), {code,file});
        results.length = start;
        if (changedSource && ++retries <= 2) {
          offset = start;
          revision = undefined;
          report();
          continue batches;
        }
        while (offset < targets.length && targets[offset].file === file) offset++;
        while (results.length < offset) results.push({...targets[results.length],code});
        report();
        break;
      }
      revision = response.revision;
      const codes = response.codes;
      if (!Array.isArray(codes) || !codes.length || done + codes.length > items.length) throw changed();
      for (const code of codes) {
        if (!validCode(code)) throw changed();
        results.push({...targets[results.length],id:items[done++].id,code});
      }
      report();
    }
  }
  assertCurrent();
  return results;
}
module.exports = {targets,validate,scan};
