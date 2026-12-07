# v1.10.1 · Multi-file review / 多文件审阅

Overleaf can [set the document ID and name before loading the document](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/ide-react/context/editor-manager-context.tsx) and [install a fresh state on the existing CodeMirror view](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hooks/use-codemirror-scope.ts). The previous check waited for a different view. Its timeout could skip the first suggestion even when the right file had already loaded.

In a local comparison with a 120 ms simulated fetch and timer-based readiness checks, v1.10.0 timed out after 4,020 ms and succeeded on reopening the file. The patched adapter succeeded on the first attempt in 158 ms. This measures a synthetic case, not network performance on Overleaf.

## Checks

- Automated coverage includes 24 consecutive file switches with reused and replaced views, duplicate basenames in nested folders, edits during loading, missing rows, timeout followed by retry, cancellation and a transient preview failure. The native tree fixture checks that switching avoids the generic full-tree traversal.
- The queue keeps unavailable items pending during preparation, preview or a confirmed no-write failure. Retry creates a fresh preview. Stop records no decision. A manual skip affects only the selected suggestion. Stale and ambiguous originals still fail exact matching.
- The local browser fixture uses real CodeMirror and persistent storage. Run `npm run demo` and append `?persistent&reuse` to the printed URL. Choose **All files**. Navigation between the root and a nested file retained the queue. Accepting one suggestion produced one character-range write. Retrying a missing file kept the position at 2/3, and explicitly skipping it moved to 2/2. Manual switching suspended acceptance until returning to the item. No browser errors were observed.
- No live manuscript was used. Editor state and native file tree integration depend on Overleaf internals. If identity cannot be verified, review pauses for user action.

## 更新与恢复

旧版等待编辑器对象更换，在 Overleaf 复用编辑器时可能超时并跳过第一项。新版核对文档身份和实际载入状态。加载失败会保留当前建议，点击“重试定位”即可重新核对。已确认的批量操作在此处中断，重试后需要重新确认。

本地模拟延迟 120 毫秒时，旧版首次等待约 4 秒后失败，再次打开成功。新版首次定位耗时 158 毫秒。实际速度取决于网络和项目。测试使用合成文档，未操作真实论文。

将新版覆盖到原扩展目录，重新加载扩展。确认 Overleaf 已保存后刷新页面，选择原审阅范围并恢复上次审阅。无需清除进度。
