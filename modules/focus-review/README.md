# focus-review

DailyReviewPanel 从 renderer.ts 导出。main.cjs 管理专注会话、执行片段、首次计划快照及逐版日复盘。宿主注入日程和任务事实。

在仓库根目录运行 `pnpm module:preview`，选择 focus-review。预览使用内存数据。运行 `pnpm module:focus-review:test` 执行该模块的回归。模块接入宿主的位置是 `application/module-registry.ts`。
