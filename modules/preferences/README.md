# preferences

MemorySettings 从 renderer.ts 导出。memory-service.ts 执行显式确认的变更。context 管理按意图授权的偏好读取，memory-store.ts 检查版本。

在仓库根目录运行 `pnpm module:preview`，选择 preferences。预览使用内存数据。运行 `pnpm module:preferences:test` 执行该模块的回归。模块接入宿主的位置是 `application/module-registry.ts`。
