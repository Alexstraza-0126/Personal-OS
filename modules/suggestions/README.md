# suggestions

SuggestionCenter 与 SuggestionPreview 从 renderer.ts 导出。task-risk 和 daily-planning 根据受限事实生成建议，experience 在接受前重新核验。main 通过 Tasks 与 Calendar 入口读取事实。

在仓库根目录运行 `pnpm module:preview`，选择 suggestions。预览使用内存数据。运行 `pnpm module:suggestions:test` 执行该模块的回归。模块接入宿主的位置是 `application/module-registry.ts`。
