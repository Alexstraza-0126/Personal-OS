# persona

课程、日程、任务与专注记录，在同一处安排。鲸鱼助理可以帮你查找空闲时间、整理资料和拟定计划。

## 协作开发版

Windows x64。支持 Node.js `>=24.21.0 <25`，推荐与 Windows CI 一致的 Node.js 24.21.0 和 pnpm 12.11.2。首次安装需要访问 npm、锁文件指定的 SheetJS 来源和 Electron 发行包。

```powershell
npm install --global pnpm@12.11.2
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm desktop:dev
```

开发启动先构建本工作区的 desktop-dist，再用 localhost 严格端口启动桌面。端口由工作区路径派生。碰撞时在当前 PowerShell 设置 `$env:QISHI_DESKTOP_DEV_PORT = '41231'` 后重启。浏览器开发用 `pnpm dev --port 41301`，不同副本使用不同端口和浏览器档案。

首次启动自动在系统 appData 下的 PersonalOS-Development/工作区摘要 初始化空白 data、session、documents。两库按需打开，托管文件默认在 data/course-materials。新克隆和 Worktree 自动分开。同一路径重用开发档案。不要选择私人资料目录。AI 可在开发版设置里自愿配置自己的端点、模型和密钥，空白档案可直接开发本地功能。

- [模块指南](MODULE-DEVELOPMENT.md)列出 11 个模块和 Dashboard 的命令。预览使用 `pnpm module:preview`，并行时按终端显示的端口访问。
- `pnpm typecheck`、`pnpm module:check`、`pnpm test` 执行静态检查和合成回归。
- `pnpm desktop:renderer` 构建桌面运行资源。之后运行 `node desktop/e2e-course-import.cjs` 生成合成课表并验证导入和重启。运行 `node desktop/e2e-module-preview.cjs` 验证全部预览。模块预览验收占用 5187，请顺序运行。
- `pnpm desktop:build` 生成 Windows portable 到 release。打包依赖可能需要下载额外工具。开发版标识与发行版分开。
- [项目现状模型](docs/models/README.md)按 11 个业务模块和宿主组织 Mermaid 与 UML 图，附跨模块提交、IPC 与数据存储说明。

## 品牌与旧数据

产品名统一写作 **persona**。侧栏和应用图标采用深海蓝底色，薄荷绿缎带折成小写 p。修改 [图标源文件](desktop/icon.svg) 后，在安装了 Edge 的 Windows 开发环境运行 `./desktop/create-icon.ps1`，同步生成 Windows PNG 和网页 favicon。打包文件名为 `persona-<版本>-portable.exe`。

已有档案沿用原目录、数据库文件名、浏览器存储键、IPC 及 `qishi.schedule` 兼容格式。新建的兼容备份放在当前档案的 `documents/persona 备份` 下。旧备份留在原目录，可从“导入、导出与备份”中选择原 JSON 文件。仓库地址与应用标识保持不变。

## 协作

从 main 创建 feature/fitness-workout 等短期分支，通过 PR 合并。由模块负责人审查私有实现、测试和 README。公开契约请先在 Issue 列出消费者、兼容方式和回退方案，请所有受影响模块审核。宿主、跨域工作流、IPC、迁移和锁文件还需集成负责人审核。账号分配见 .github/CODEOWNERS。正式发布前核对 [交接清单](HANDOFF.md)。
