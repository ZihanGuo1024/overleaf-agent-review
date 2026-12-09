# v1.12.0 · Locate all skipped suggestions / 全部重新定位

The skipped list checks every page in the selected scope. It groups checks by file and reads the current editor text in bounded batches. It does not issue approval tokens or apply edits during the scan. The extension verifies the project, scope, pack, tab ownership and skipped keys before saving the results. Each recovered suggestion still requires a fresh preview and user approval before any write.

## Local browser checks

Run `npm run demo` and append `?persistent&reuse` to the demo URL. These checks use synthetic text, real CodeMirror and IndexedDB, and a simulated extension message channel.

- With 23 skipped suggestions on two pages, one simulated text insertion made #1 and #21 locatable. **Locate all again** returned both to the pending queue. Closing the list kept #24 selected at 3/3. Next visited #1 and #21. The editor still showed just the one simulated insertion and zero approvals.
- From setup, a second simulated edit made #23 locatable. It opened at 3/4. The 20 unresolved skips persisted after a reload.
- In all-files mode, 36 skipped suggestions spanned two files. The check recovered two suggestions and kept 34 skipped. The editor returned to #37 with zero approved suggestions and no additional writes. No browser errors were observed.

Automated checks include 10,000 entries, interleaved files, bounded reads, ambiguous and already-applied text, unavailable files, invalid tracking, cancellation, worker restart, expired ownership, stale results, and saved decisions. No live Overleaf manuscript was used.

## 使用与验证

选择“当前文件”或“全部文件”，打开“已跳过建议”，点击“全部重新定位”。操作完成后会显示找回数和仍跳过的数量。未能加载的文件保留跳过记录，其余文件继续核对。已接受和已拒绝的建议不参加本次检查。

本地双文件测试中，36 条跳过建议找回 2 条，剩余 34 条。关闭列表后仍在原来的第 37 条，待审计数从 1/1 变为 3/3。批量定位没有新增正文写入。
