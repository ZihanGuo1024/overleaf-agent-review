'use strict';
const Core = require('./suggestions');
const Tree = require('../vendor/treeOperations');
const ProjectFiles = require('../vendor/projectFiles');
const Ready = require('./editorReady');
function create(window, document) {
  const store = () => window.overleaf?.unstable?.store || window.Overleaf?.unstable?.store;
  function read(path) { try { return store()?.get(path); } catch (_) { return undefined; } }
  function connected(v) {
    return v?.state?.doc && typeof v.dispatch === 'function' && typeof v.state.doc.toString === 'function'
      && v.dom?.isConnected && v.dom.querySelector('.cm-content') && !v.dom.closest('[data-suggestion-importer]');
  }
  function rawView() {
    const exposed = read('editor.view');
    if (connected(exposed)) return exposed;
    const fallback = [read('editor.view.camel'), read('editor')?.view, window.overleaf?.unstable?.editorView,
      window.Overleaf?.editorView, window._ide?.editorView].find(connected);
    if (fallback) return fallback;
    for (const node of document.querySelectorAll('.cm-content')) {
      if (connected(node.cmView?.view)) return node.cmView.view;
    }
    return null;
  }
  const docId = () => read('editor.open_doc_id') || read('editor.openDocId') || '';
  function storePath() {
    const name = read('editor.open_doc_name') || read('editor.openDocName') || window._ide?.editor?.open_doc_name;
    try { return typeof name === 'string' ? Core.normalizePath(name) : ''; } catch (_) { return ''; }
  }
  const tree = Tree.create({ window, document, projectFiles: ProjectFiles, normalizePath: value => { try { return Core.normalizePath(value); } catch (_) { return ''; } },
    readActiveEditorText: () => rawView()?.state.doc.toString() ?? '', getActiveEditorIdentity: rawView,
    activeEditorIdentityChanged: before => before !== rawView(), getActiveFilePathFromEditorStore: storePath,
    getActiveDocId: docId });
  const projectId = () => window.location.pathname.match(/^\/project\/([a-f\d]{24})(?:\/|$)/i)?.[1] || '';
  const path = () => tree.getActiveFilePath();

  // The store changes id/name BEFORE the network request finishes. Overleaf
  // then installs a fresh EditorState (including its root extensions) on the
  // existing view. A normal edit or a selection transaction is not a switch.
  // Keep the last verified binding even after a timeout, including on retry.
  let bound = null;
  function view() {
    const active = rawView();
    if (!active || document.querySelector('.ide-redesign-editor-panel .loading-panel')) return null;
    const file = path(), owner = projectId(), id = docId();
    if (!file || !owner) return null;
    const {doc, config} = active.state;
    const previous = bound?.owner === owner ? bound : null;
    if (previous) {
      const changedId = id !== previous.id;
      const changedPath = previous.file && file !== previous.file;
      if (previous.id && (!id || (!changedId && changedPath))) return null;
      if (active === previous.view && (changedId || changedPath)) {
        const reset = config?.base && previous.base && config.base !== previous.base && doc !== previous.doc;
        if (!previous.id || !id || !changedId || !reset) return null;
      }
    }
    bound = {owner, file, id, view:active, doc, base:config?.base};
    return active;
  }
  async function open(file, owner, current = () => true) {
    const alive = () => projectId() === owner && current();
    if (!alive()) return false;
    const active = view();
    const selected = path();
    if (selected === file && active) return true;
    if (selected !== file) {
      // A collapsed source folder can hide the previous path. Still require
      // a real document transition before trusting the destination label.
      const before = rawView();
      if (!active && before && bound?.owner !== owner) {
        bound = {owner, file:selected, id:docId(), view:before, doc:before.state.doc, base:before.state.config?.base};
      }
      const opened = await tree.openFileByPath(file, { activeWaitMs:1200, retryWaitMs:1200, settleDelayMs:0,
        shouldContinue:alive, waitForActive:(target,timeoutMs)=>Ready.wait({window,document,timeoutMs,alive,check:()=>path()===target}) });
      if (!opened.ok) return false;
    }
    return Ready.wait({window,document,timeoutMs:8000,alive,check:()=>path()===file && Boolean(view())});
  }
  return { projectId, path, view, open };
}
module.exports = { create };
