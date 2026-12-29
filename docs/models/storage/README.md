# 数据模型与备份范围

[模型首页](../README.md) · [个人库实体](domain.puml) · [知识库实体](knowledge.puml) · [日程 JSON 导入](flow.mmd) · [整档恢复](restore.puml)

## 数据在哪里

```mermaid
flowchart TB
  A["主进程 · loadStateFile"] --> P["个人库 · schema_version 5"]
  K["KnowledgeManager"] --> Q["资料索引库 · user_version 8"]
  P --> T["关系表 · 任务、日程、专注、草案、复盘"]
  P --> D["documents · 按键存 JSON"]
  D --> M["托管元数据与根目录"]
  M -.-> F["托管文件 · 默认 course-materials"]
  Q --> I["文件位置、解析页、检索、分类与引用"]
  I -.-> E["用户登记的外部目录"]
  T -.->|"任务按来源重新解析"| I
  H["Renderer"] --> L["localStorage · 界面偏好、草稿及浏览器数据"]
```

实线表示打开或存储，虚线表示应用层引用。两个 SQLite 文件按需打开。个人库提供只读课程目录给资料服务，资料服务返回可复核的出处。作业任务保存来源快照，打开时再解析。没有跨库外键或跨库统一提交。参见 [主进程装配](../../../desktop/main.cjs)、[KnowledgeManager](../../../modules/knowledge/main/knowledge-manager.ts) 与 [作业转任务](../tasks/flow.mmd)。

## 个人库 qishi-personal-os.sqlite

[PersonalOsStore.open](../../../desktop/personal-os-store.cjs) 开启外键与 WAL。无版本时尝试读取旧 `qishi-state.json`，存在时先保留 `.pre-personal-os.bak`，初始化到 v3。已有 v2 补齐时间字段到 v3。v4 重建日程块、加入批注及历史，v5 为草案加入 `new_task`。进入 v4 和 v5 前分别在缺少对应副本时备份。打开后做快速检查，未结束片段按开始时间封口，运行中及暂停的会话转为 interrupted。

| 数据 | 键与约束 | 如何使用 |
|---|---|---|
| metadata、documents | 都以 key 为主键 | 前者保存版本、日程修订号与旧数据摘要，后者按键读取 JSON |
| tasks、calendar_blocks | id 主键、行级 revision。块通过 task_id 可选关联任务 | `replaceTasks` 删除任务前清除块 payload 中的 taskId。`replaceBlocks` 统一时间并核对关联 |
| activity_sessions、activity_segments | 会话可引用任务和块，片段按 session_id 级联 | [FocusReviewStore](../../../modules/focus-review/main.cjs) 管理开始、暂停和结束 |
| plan_proposals | id 主键，base_revision、actions、status、expires_at、task_id、new_task | 应用时校验基线和选择范围。task_id 在此表中没有 SQL 外键 |
| calendar_annotations、annotation_history | 按批注 ID 记录当前状态，历史含 proposal_id 及前后 JSON | `readState` 只读 active，撤销写入历史并保留 revoked 行 |
| daily_plan_snapshots、daily_reviews | 快照以 local_date 为主键，复盘以 (local_date, version) 唯一 | 计划基准与多版本复盘分别保存，区别于课程 reviews |

`documents` 的普通写入白名单是 `storageKeys`。课程、课后小结为 `courses`、`reviews`，托管资料为 `materials`、`materialCollections`、`materialsRoot`，个人工具为 `milestones`、`picker`，健康为 `workouts`、`health`、`meals`、`nutritionGoals`、`bodyProfile`，另有 `chatHistory` 与 `ai`。扩展服务直接在同一表维护 [preferenceMemory](../../../modules/preferences/memory-store.ts)、[proactiveSuggestions](../../../modules/suggestions/suggestion-store.ts) 和草案的 `agentProposalMemoryGuard:<id>`。`qishi:state:load` 挑选返回字段，AI 配置经 `publicAiConfig` 转换。

## 资料索引库 qishi-knowledge.sqlite

[KnowledgeDatabase](../../../modules/knowledge/main/knowledge-database.ts) 读取 `PRAGMA user_version`，拒绝高于 8 的版本。建表、兼容旧文件记录、补 parser_version、旧版目录节点回填和外键检查放在同一迁移事务。下表省略所有对象名共有的 `knowledge_` 前缀。

| 存储对象 | 关联规则 | 定义 |
|---|---|---|
| folders、files、file_locations | path_key 唯一标识登记目录，hash 唯一标识内容。位置主键为目录 ID 与相对位置键，允许同一内容有多个位置 | [数据库](../../../modules/knowledge/main/knowledge-database.ts) |
| explorer_nodes | (folder_id, path_key) 定位浏览节点，删除目录时级联 | [浏览树](../../../modules/knowledge/main/explorer/explorer-store.ts) |
| documents、document_pages | file_hash 唯一，(document_id, page_number) 唯一 | [解析页](../../../modules/knowledge/main/parser/document-store.ts) |
| search_pages、search_meta、search_content、page_search | 页 ID 映射到稳定整数，视图提供正文，触发器维护 FTS5 trigram 索引。meta 记录版本和重建时间 | [搜索](../../../modules/knowledge/main/search/search-store.ts) |
| classifications、classification_reviews | 机器分类按文件、分类器版本和提供方区分，人工评审按文件单列 | [分类](../../../modules/knowledge/main/classification/classification-store.ts) |
| document_profiles、document_profile_overrides | 分析结果按文件、解析和分析版本区分，手动覆盖独立保存 | [画像](../../../modules/knowledge/main/analysis/profile-store.ts) |
| assignment_sections、citations | 作业区域与引用持有内容标识，需再次核对解析版本、页和来源可用性 | [区域](../../../modules/knowledge/main/assignment/assignment-section-detector.ts) · [引用](../../../modules/knowledge/main/citation/citation-store.ts) |

## 三种备份的恢复边界

| 路径 | 包含内容 | 约束及失败处理 |
|---|---|---|
| 界面导出和导入 `qishi.schedule` v1 | 日程、课程、重要日、抽取、饮食与目标、分类、课后小结、任务、训练、健康与身体资料 | `prepareBackup` 要求课程不变，合并分类并保留未命中的旧分类。桌面先备份再提交。没有正文文件、聊天、完整复盘或索引。浏览器下载后按本地路径更新 |
| `qishi:personal:backup` | 单个个人库文件 | `backupTo` 拒绝指向当前数据库，复制后只读 quick_check。这个入口不复制资料索引或文件目录 |
| `backupProfile` / `restoreProfile` | 两个数据库、托管文件树和 manifest | 要求两库均存在且版本为 5 和 8。外部原件仅保留引用。恢复时可重定位托管路径，已存在的目标默认拒绝替换 |

[Home.makeBackup 与 applyBackup](../../../app/page.tsx) 构造和解释 JSON，[validateBackupEntities](../../../lib/backup-validation.ts) 校验实体。主进程对导入文本和导出序列化结果限制长度 2,000,000。导入结果不明时重新读档核对，不把桌面写入扩展为对文件系统的原子保证。

[维护工具](../../../tooling/profile-maintenance.cjs) 为备份分别取得写锁，复制后核对库版本、清单与托管树。恢复先校验暂存副本，再发布目录。若替换失败会尝试恢复原目录，二次失败会报告保留路径。验证见 [档案维护](../../../tooling/verify-profile-maintenance.cjs)、[存储回归](../../../desktop/verify-engineering-store.cjs) 和 [文件恢复](../../../desktop/verify-material-crash.cjs)。
