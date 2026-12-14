# Knowledge

运行 `pnpm module:preview`，选择 **Knowledge**。预览使用真实资料浏览器、正文检索、作业确认和托管资料界面，数据由合成端口提供。可改变合成资料状态，检查失效、解析失败和索引异常。

| 位置 | 用途 |
| --- | --- |
| `manifest.ts`、`renderer.ts` | 静态注册、外部索引界面、引用入口和托管资料界面 |
| `index.ts`、`contracts/` | 文件和资料检索、课程筛选、引用、作业来源、托管 DTO |
| `main.ts`、`main/knowledge-manager.ts` | 桌面运行入口、独立资料库调度与生命周期 |
| `main/parser/`、`main/workers/` | 格式检测、解析和检索 Worker |
| `main/assignment/`、`main/citation/` | 作业候选、页码、引用及版本校验 |
| `main/managed-materials.cjs` | 个人库托管键和文件操作，复用主进程保存队列 |

新增解析格式时，从 `contracts/parser/document-types.ts` 中的格式标识和 `main/parser/document-parser.ts` 的分发开始。将合成测试文件接入 `desktop/verify-knowledge-parser.cjs`。正文与引用使用文件散列、解析版本、文本位置和内容指纹。

```powershell
pnpm module:check
pnpm module:knowledge:test
```

集成命令创建临时 SQLite、合成 PDF 和隔离目录，执行真实文件扫描、解析、检索、资料移动及来源失效测试。浏览器预览和真实 Electron 验收见 [M6 工程报告](../../.ai/reports/PERSONAL-OS-M6-KNOWLEDGE-REPORT.md)。
