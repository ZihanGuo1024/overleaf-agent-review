# v1.11.0 · Skipped suggestions / 已跳过建议

## Automated checks

Run `npm test`, `npm run build:demo` and `npm run package`. The suite covers a 10,000-entry skipped list, file-scoped and original indexes, long excerpts, and reloading saved reasons after a worker restart. It verifies that a stale list, a different file, an expired tab or an existing decision prevents an invalid retry or skip update. Resuming still checks skipped items. Accept, reject, return without deciding and a second failed match all preserve the surrounding queue.

## Local browser check

Run `npm run demo` and append `?persistent&reuse` to the printed URL. This fixture uses CodeMirror and IndexedDB with a simulated extension message channel.

1. In the sample document, review five suggestions with two missing originals, one replacement already present, one ambiguous original and one valid edit.
2. The fifth suggestion was pending. **Details → Skipped** showed the four original numbers, filenames, excerpts and reasons. Retrying a missing original kept all four entries.
3. Insert the first missing original with the demo control. Locating it opened a preview. Returning without deciding kept all four entries. Accepting it after another lookup left three entries and returned to suggestion #5 with one confirmed decision.
4. Stop, refresh and open **View skipped suggestions**. Three entries remained. Retrying the ambiguous item showed its reason again. No browser errors were reported.

The checks used synthetic text. They did not exercise a live Overleaf project.

## 更新与恢复

用新版文件覆盖原扩展目录，重新加载扩展。确认 Overleaf 保存后刷新项目页面。在审阅管理中选择原审阅范围，点击“恢复上次审阅”。旧版没有保存跳过原因，恢复后会按当前原文重新核对未确认的建议。无需清除进度。

本地浏览器验证了跳过原因、单条重新定位、返回列表、确认后继续原审阅及刷新恢复。测试使用模拟项目，未操作在线论文。
