'use strict';
const Core = require('./suggestions');

// Only UI labels are translated. Render source excerpts as inert text.
function create({dialog,readPage,retry,t}) {
  const find = selector => dialog.querySelector(selector);
  const list = find('.skip-list'), message = find('.skip-message');
  const previous = find('.skip-previous'), next = find('.skip-next');
  let page = 0, generation = 0, scrollTop = 0;
  function close() {
    generation++;
    if (dialog.open) dialog.close();
  }
  async function show(requested = 0, feedback = '', restoreScroll = false) {
    const own = ++generation;
    if (!dialog.open) dialog.showModal();
    previous.disabled = next.disabled = true;
    find('.skip-pages').hidden = true;
    list.replaceChildren();
    find('.skip-count').textContent = '';
    find('.skip-page').textContent = '';
    message.textContent = t('正在加载…');
    try {
      const data = await readPage(requested);
      if (own !== generation || !dialog.open) return;
      if (!data.ok) throw new Error(data.error);
      page = data.page;
      message.textContent = feedback || (data.total ? t('重新定位只检查所选建议，写入前仍需确认。') : t('当前范围没有已跳过的建议'));
      find('.skip-count').textContent = String(data.total);
      find('.skip-page').textContent = (page + 1) + ' / ' + data.pages;
      find('.skip-pages').hidden = data.pages < 2;
      previous.disabled = page === 0;
      next.disabled = page + 1 === data.pages;
      for (const row of data.rows) {
        const entry = document.createElement('article');
        entry.innerHTML = '<div class="skip-row"><strong></strong><button></button></div><div class="path"></div><div class="skip-text"><pre></pre><pre></pre></div>';
        entry.querySelector('strong').textContent = t(Core.skipped[row.code] || '已跳过：' + row.code);
        entry.querySelector('.path').textContent = '#' + (row.sourceIndex + 1) + ' · ' + row.file;
        const [before,after] = entry.querySelectorAll('pre');
        before.textContent = row.original;
        after.textContent = row.replacement || t('（删除此段）');
        before.setAttribute('aria-label',t('原文'));
        after.setAttribute('aria-label',t('建议修改'));
        const button = entry.querySelector('button');
        button.textContent = t('重新定位');
        button.onclick = () => {
          if (generation !== own) return;
          scrollTop = list.scrollTop;
          close();
          retry({...row,signature:data.signature,scope:data.file});
        };
        list.append(entry);
      }
      list.scrollTop = restoreScroll && requested === page ? scrollTop : 0;
    } catch (error) {
      if (generation === own) message.textContent = t(error.message);
    }
  }
  previous.onclick = () => show(page - 1);
  next.onclick = () => show(page + 1);
  find('.skip-close').onclick = close;
  dialog.addEventListener('cancel',close);
  return {show,close,returnToList:feedback=>show(page,feedback,true)};
}
module.exports={create};
