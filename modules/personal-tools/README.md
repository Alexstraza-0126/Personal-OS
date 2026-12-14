# PersonalTools

在仓库根目录运行 `pnpm module:preview`。预览默认监听 `http://127.0.0.1:5186/`，使用内存数据和固定时钟。选择“编辑合成重要日”或“编辑合成抽取项目”可以操作与正式页面相同的组件。重要日管理器里可以让下一次写入失败，也可以在编辑过程中模拟另一窗口写入。M2 的卡片加载、空态和卸载演示保留在预览首页。

运行 `pnpm module:check` 检查依赖边界，运行 `node desktop/verify-personal-tools.cjs` 测试规则、受限写入、冲突、失败及通知。该测试仅使用一个临时 SQLite 档案。预览没有桌面桥。

- `index.ts` 导出读查询与命令契约、客户端绑定和部署适配器。`ToolsPort.read` 读取两份工具资料和各自的版本，`execute` 使用档案代次与受影响资源的版本，`subscribe` 只接收提交后的失效通知。
- `manifest.ts` 登记卡片、管理入口和导航。`renderer.tsx` 是 UI 入口，`milestone-manager.tsx`、`picker-manager.tsx`、`picker-session.ts` 和模块样式负责两项工具的界面与交互。卡片只接收 Task 和 Calendar 的窄读投影。
- `service.ts` 验证命令并计算写入内容。Main 的入口为 `main.ts`，由桌面宿主注入受限存储适配器和写队列。模块服务本身不接收 SQLite 连接。
- 桌面旧状态桥仍可读取两个键，旧保存桥不能再写它们。旧整包请求混入任一键会整体失败。浏览器使用原 localStorage 键和序列化方式，同一键只走模块的浏览器适配器。支持 Web Locks 的浏览器会串行处理同源标签页写入。

桌面写权交接在关闭旧进程、打开新进程时完成。切换前先处理未提交表单，确认旧保存完成，再退出。新进程在取得应用单实例锁并读出新代次后才开放编辑。M3 退出时停止接收新请求并排空已经接收的写入。反向交接时遵循同样的停写顺序，确认旧版能用原格式读写后再打开旧版。响应丢失时先重读并核对实际提交结果。命令回执仅在当前进程暂存，重启后旧代次命令拒绝执行。

完整档案维护使用停止运行的应用副本。备份前关闭所有使用该档案或托管目录的客户端。工具锁定两个 SQLite 数据库，复制托管文件并重新检查原目录。它要求个人库 v5 和 Knowledge v8 已初始化，并且目标目录尚不存在。

```powershell
node tooling/profile-maintenance.cjs backup <已停止的档案目录> <新备份目录> --offline
node tooling/profile-maintenance.cjs restore <备份目录> <新恢复档案目录> --offline
node tooling/verify-profile-maintenance.cjs <隔离构建目录中的-knowledge-core.cjs>
```

恢复默认写入新档案目录以便先验证。托管文件一同复制，绝对路径按新位置重定位。外部索引原件留在原位置，备份只包含它们在 Knowledge 库里的记录。生产档案替换需要单独确认并使用关闭后的档案，保留停机前档案用于返回。
