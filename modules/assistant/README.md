# assistant

聊天记录视图与 Proposal 编辑及部分确认从 renderer.ts 导出。index.ts 控制本地已知任务与模型解释的分流。

在仓库根目录运行 `pnpm module:preview`，选择 assistant。预览使用内存数据。运行 `pnpm module:assistant:test` 执行该模块的回归。模块接入宿主的位置是 `application/module-registry.ts`。

生产入口 sendAssistantTurn 接收受限的日程与任务事实、偏好详略、模型请求、草案确认与角色反馈端口。planning 目录包含意图解析、候选生成、规划与确认依据。独立预览使用同一业务入口，可选择对话、澄清、排期与失败，并可取消在途请求。
