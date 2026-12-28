# 桌面运行、开发工具与 IPC

[模型首页](../README.md) · [进程部署图](domain.puml) · [启动和退出时序](flow.mmd) · [IPC 通道表](ipc.md)

## 桌面进程边界

1. [main.cjs](../../../desktop/main.cjs) 在 Electron 环境先调用 [configureDeveloperDataDirectory](../../../desktop/dev-data-directory.cjs)，再申请单实例锁。当前协作版按工作区路径摘要划分 data、session 与 documents。显式指定到该工作区 work 之下的测试档案走单独分支。第二个实例不再创建另一套写入者。
2. `createWindow` 使用隔离上下文和 sandbox，关闭 Node 集成。开发窗口加载本地开发地址，其余窗口加载 `desktop-dist/index.html`。[preload](../../../desktop/preload.cjs) 经 `contextBridge` 暴露 `window.qishiDesktop`。桥接将拖入文件转换成路径，并在 `loadState` 后缓存档案代次。
3. [Renderer](../../../desktop/renderer.tsx) 先导入 [theme-init](../../../lib/theme/theme-init.ts)，再挂载 `Home`。[theme-store](../../../lib/theme/theme-store.ts) 更新根元素和 theme-color，订阅 storage 变化，无法持久化时仍可修改当前主题。[宿主](../host/README.md) 负责路由、入口和界面状态。
4. `handleApplicationIpc` 在退出期间拒绝新请求，开发重启启用时才追踪执行中的操作。文件串行化由 `materialQueue` 承担，个人库的多种写操作进入 `writeQueue`。提案、复盘等处理器也有等待已有队列后直接调用存储方法的路径。
5. `runDailyReview` 在窗口创建后约 5 秒执行，随后依照 15 分钟定时器检查。`before-quit` 冻结工具、关闭课程导入、等待文件与业务队列和载入请求，按初始化状态关闭资料服务与个人库。退出流程与开发重启的准备阶段分开。

## 开发重启

[dev-runtime](../../../desktop/dev-runtime.cjs) 先执行 Vite build，再启动严格端口的 Vite 服务和 Electron 子进程。仅开发 URL、父进程连接及重启会话同时存在时，主进程才启用重启和诊断。下图状态名来自 [createRestartManager](../../../desktop/dev-restart/restart-manager.cjs)。

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> checking : 用户请求
    checking --> waiting : 编辑未完成、AI 请求或超时
    checking --> ready : 渲染器同意并锁定新操作
    ready --> waiting : 保存失败、草案阻塞或父进程未应答
    ready --> closing : 队列清空且父进程确认
    closing --> waiting : 关闭存储失败
    closing --> restarting : 存储已关闭
    restarting --> [*] : 通知父进程并退出
    waiting --> checking : 再次请求
    waiting --> idle : 取消
    checking --> idle : 取消
    ready --> idle : 取消
```

`ready` 期间 HMR 或页面卸载可撤销就绪。进入 closing 或 restarting 后取消不再改变状态。父进程 [supervisor](../../../desktop/dev-restart/supervisor.cjs) 根据协议和退出结果决定是否重建并启动新进程。[诊断服务](../../../desktop/dev-diagnostics/diagnostics-service.cjs) 提供构建、进程和存储观测，[导出器](../../../desktop/dev-diagnostics/diagnostic-export.cjs) 逐项格式化允许的摘要字段。

## 构建和外部交互

| 路径 | 执行内容 | 位置 |
|---|---|---|
| 桌面构建 | Vite 生成渲染资源，并在 closeBundle 构建 memory、proactive、personal-tools 三个 CommonJS 运行包 | [Vite 配置](../../../desktop/vite.config.ts) |
| 资料处理 | 单独打包 knowledge-core、解析 Worker 和搜索 Worker。PDF、OCR 等资源随构建准备 | [资料构建](../../../desktop/knowledge-build.mjs) |
| 文件导课 | 复制解析器、Worker、日历领域逻辑及所需依赖 | [导课构建](../../../desktop/course-import-build.mjs) |
| 桌面分发 | `desktop:build` 构建后调用 electron-builder，目标为 Windows x64 portable。打包清单与根脚本分别维护 | [根配置](../../../package.json) · [桌面配置](../../../desktop/package.json) |
| 浏览器与模块预览 | `pnpm dev` 使用 vinext，`module:preview` 使用独立 Vite 配置及合成数据。浏览器不提供 Electron 桥。requestChatCompletion 可直接 fetch，携带 knowledgeRevision 的请求会在发送前被拒绝 | [Web](../../../vite.config.ts) · [预览](../../../tooling/module-dev/vite.config.ts) |
| AI 与系统功能 | 桌面聊天通过主进程 net.fetch，配置保存用 safeStorage。系统文件选择器、通知、打开外部链接与 Windows 开机启动也在主进程 | [主进程](../../../desktop/main.cjs) · [AI 传输](../../../shared/ai-provider/chat-transport.ts) |

`pnpm desktop:renderer` 可能报告 INEFFECTIVE_DYNAMIC_IMPORT。例如日历的 renderer 同时由 manifest 动态导入和 Home 静态导入。React 槽位按需挂载与 Vite 分包是不同层面的行为。

开发流程回归可对照 [启动](../../../desktop/verify-dev-runtime.cjs)、[重启](../../../desktop/verify-dev-restart.cjs)、[诊断](../../../desktop/verify-dev-diagnostics.cjs) 和 [导出](../../../desktop/verify-dev-diagnostic-export.cjs)。
