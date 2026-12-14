# Calendar

运行 `pnpm module:preview`，选择 **Calendar**。预览用真实周课表和日程表单搭配合成课程、日程和时钟。可新增、编辑、删除、切换完成状态，查看冲突及空闲窗口，并模拟保存失败和版本冲突。

- `index.ts` 提供课程目录、周课表选择、日期范围查询、冲突和空闲查询、日程草稿校验。
- `domain.mjs` 是 Renderer 与 Main 共同使用的纯规则入口，包含上海时区、教学周、保护规则和 Proposal 时间校验。
- `renderer.ts` 提供周课表、每日安排、全部清单、课程导入和元数据界面、日程编辑。表单接收草稿与提交回调。
- `import/` 负责行解析、教学周和节次核对、导入预览及冲突规则。原生选文件、解析 Worker、OCR 和确认事务通过原课程导入桥接入。
- 日程命令由宿主交给应用工作流。日程与任务关联、课后总结生成任务和训练排期使用单笔提交。课程导入和元数据继续使用现有版本化确认端口。

```powershell
pnpm module:check
node --test desktop/verify-course-import.cjs desktop/verify-course-metadata.cjs desktop/verify-plan-experience.cjs desktop/verify-agent-context.cjs
node --test --test-name-pattern Calendar desktop/verify-agenda-owner.cjs
```

上述命令只使用合成资料。跨模块的真实 Electron 验收见 M5 工程报告。
