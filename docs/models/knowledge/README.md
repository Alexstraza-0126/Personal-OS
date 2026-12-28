# 资料库、正文检索与来源核验 · knowledge

[模型首页](../README.md)

[模块声明](../../../modules/knowledge/manifest.ts) 注册 `knowledge.library`，可选依赖 calendar 和 tasks。[宿主](../../../app/page.tsx) 把托管资料页与外部索引页分开，设置页也可打开外部库。对话中的「问资料」只面向外部索引，所有可用目录合并为一个查询范围。

| 视图 | 关注点 |
| --- | --- |
| [资料流向 · Mermaid](flow.mmd) | 两套存储、磁盘文件、IPC 和消费者 |
| [索引与证据对象 · PlantUML](domain.puml) | 内容、位置、解析页、片段定位、作业区域与任务的身份 |
| [扫描和解析 · Mermaid](indexing.mmd) | 快照替换、解析队列、失败和迟到结果 |
| [工具与核验 · Mermaid](retrieval.mmd) | 目录范围、正文排名、引用复核和历史过滤 |
| [作业转任务 · PlantUML](assignment.puml) | 用户复核、两次来源检查、重复请求与主库提交 |

## 两条写入路径

| 入口 | 读写对象 | 边界 |
| --- | --- | --- |
| [ManagedLibrary](../../../modules/knowledge/components/ManagedLibrary.tsx) 经 `qishi:material:*` | 默认 `course-materials` 下的副本，以及主库 `qishi-personal-os.sqlite` 所保存的 materials、materialCollections 和 materialsRoot | [registerManagedMaterials](../../../modules/knowledge/main/managed-materials.cjs) 管理建目录、导入、拖放、移动、同步、打开、移除与换根。文件元数据见 [CourseMaterial](../../../modules/knowledge/contracts/managed.ts)。 |
| [KnowledgeSettings](../../../modules/knowledge/components/KnowledgeSettings.tsx) 和 [KnowledgeExplorer](../../../modules/knowledge/components/KnowledgeExplorer.tsx) 经 `qishi:knowledge:*` | 原文件留在用户选择的目录。位置、正文、检索索引、识别结果、作业区域与引用写入 `qishi-knowledge.sqlite` | [registerKnowledgeBridge](../../../modules/knowledge/main/bridge.cjs) 通过系统选择器添加目录，按需构造 [KnowledgeManager](../../../modules/knowledge/main/knowledge-manager.ts)。管理页、[助理](../assistant/README.md)及任务来源核验复用同一实例。 |
| [AssignmentTaskButton](../../../modules/knowledge/components/AssignmentTaskButton.tsx) 经 `qishi:personal:assignment-task:*` | 引用记录归索引库，正式任务与 knowledgeSource 归主库 | [主进程](../../../desktop/main.cjs) 组合两侧操作，任务写入使用主库事务。两个库各自持久化，没有跨库原子提交。 |

### 托管文件和状态如何保持一致

[托管处理器](../../../modules/knowledge/main/managed-materials.cjs) 与 [主进程队列](../../../desktop/main.cjs) 分工。托管根和外部根不能重叠。同步先检查宿主基线与预期分类，再遍历分类目录，跳过链接和未完成的导入临时文件。导入在写入元数据失败时尝试删除已发布的副本。移动先产生新副本并更新记录，删除旧文件失败时尝试还原记录。移除先保存新清单，再送系统回收站，文件已不存在视作完成，其他回收错误尝试恢复原清单。

切换根目录要求目标为空且与原根互不包含。复制到目标下的临时目录，核对目录树后逐项发布，最后保存根路径和改写过的 storedPath。发生错误时回移已发布项，原目录保留。这些是文件系统操作与状态保存之间的补偿步骤，不能等同于一次数据库事务。

## 外部目录和正文状态

1. [scanKnowledgeFolder](../../../modules/knowledge/main/knowledge-indexer.ts) 遍历目录、跳过符号链接并计算文件 SHA-256。[replaceFolderSnapshot](../../../modules/knowledge/main/knowledge-database.ts) 在事务中按目录替换位置和浏览树，更新上次扫描时间。同一内容以散列去重，可有多个位置。原路径内容变化会标记受影响的引用。失去全部位置后，有引用、资料画像、作业区域或人工覆盖引用的内容行仍可能保留。
2. 扫描本身先提交目录快照。资源浏览器请求 `recognize: true` 时，[scheduleRecognition](../../../modules/knowledge/main/knowledge-manager.ts) 再按内容去重、按需解析并检测作业区域。某个文件失败不清空已建目录。已有 failed 状态不会在这条自动路径反复重试，可单独请求解析。浏览器能先显示上次提交的快照。
3. [ParserQueue](../../../modules/knowledge/main/parser/parser-queue.ts) 同时只运行一个解析 Worker，等待队列上限 128。[parseDocument](../../../modules/knowledge/main/parser/document-parser.ts) 读取已登记位置并核实文件内容，支持 PDF、DOCX、PPTX、TXT、Markdown。[限制常量](../../../modules/knowledge/contracts/parser/document-types.ts) 包括文件 64 MiB、2000 页、正文 20 MiB 和处理超时 60 秒。TXT 和 Markdown 作为一页文本，PPTX 按幻灯片定位。
4. [DocumentStore](../../../modules/knowledge/main/parser/document-store.ts) 用文件散列与 attempt_id 区分每次任务，完成和失败都只作用于仍在 processing 的匹配记录。完成时事务内替换页，失败时清页并保留错误码和消息。数据库启动恢复会把中断的 processing 转回 pending 并更换尝试编号。

```mermaid
stateDiagram-v2
  [*] --> pending : 新建解析任务
  pending --> processing : 任务编号匹配
  processing --> completed : 校验通过并保存各页
  processing --> failed : 解析错误或资源超限
  processing --> pending : 关闭时重新入队或启动恢复
  failed --> pending : 再次请求解析
  completed --> pending : 解析器版本改变后重新调度
```

上图只描述解析记录。浏览界面还可以显示 missing、unsupported 和 ready，分别取决于目录节点、文件格式、解析完成状态和当前解析器版本。

## 分类、画像和人工复核

- [ClassificationQueue](../../../modules/knowledge/main/classification/classification-queue.ts) 负责分类建议。[prepareClassificationInput](../../../modules/knowledge/main/classification/classification-input.ts) 从已解析且有文字的页面中抽样，最多 8 页，每页最多取 1800 个字符串单位。空文本报告无法分类。[ClassificationStore](../../../modules/knowledge/main/classification/classification-store.ts) 把分类记录与用户复核分开保存。
- [AnalysisQueue](../../../modules/knowledge/main/analysis/analysis-queue.ts) 组合抽样文本、文件和课程线索。已完成记录可复用或显式要求重做。首轮仅取部分正文且类别未知或置信度低于 0.55 时，若扩大的样本确实不同，会再调用一次模型。读取与写回前比对输入标记和解析版本，处理期间正文改变则记录失败。[validateAnalysisResult](../../../modules/knowledge/main/analysis/analysis-input.ts) 限制作业候选页来自样本，证据引文须出现在对应页的片段里。[画像存储](../../../modules/knowledge/main/analysis/profile-store.ts) 另存人工指定的课程或类别。分类和画像使用各自的模型调用路径，扫描和本地全文检索不依赖模型。
- [explorerView](../../../modules/knowledge/main/explorer/explorer-view.ts) 优先采用人工类别，包括兼容的旧分类，再看缓存类别和路径规则。课程名人工覆盖优先于[课程匹配](../../../modules/knowledge/main/analysis/course-association.ts)。低置信度、类别未知或课程归属待核对时给出原因。[KnowledgeReview](../../../modules/knowledge/components/KnowledgeReview.tsx) 支持用户复核。浏览器按目录、名称、路径、课程、来源、类别和待核对状态过滤，`searchFiles` 走文件列表查询，搜正文另走检索服务。

## 从搜索到可引用证据

[createSearchSchema](../../../modules/knowledge/main/search/search-store.ts) 用整数行号映射解析页，FTS5 trigram 索引通过外部内容视图读取正文。页插入、删除或内容更新会触发索引维护。索引版本变化时重建并检查完整性，也可手动重建。[SearchService](../../../modules/knowledge/main/search/search-service.ts) 串行启动只读 Worker，未完成请求达到 8 个时拒绝新增，单次执行默认 5 秒超时。[normalizeSearchQuery](../../../modules/knowledge/main/search/search-query.ts) 最多接受 8 个词，每词至少 2 个码点。[searchDocumentPages](../../../modules/knowledge/main/search/search-engine.ts) 将至少 3 个码点的词组成 MATCH 条件并使用 BM25 排序，所有词还做字面匹配，两个码点的词直接进行字面匹配。

管理界面的普通 `searchDocuments` 支持按目录和分类筛选。[runKnowledgeTool](../../../modules/knowledge/main/retrieval.ts) 另行限制问答范围，目录与搜索只选启用、已扫描且根路径仍可解析的目录。停用操作保留索引，不能据此推导管理页的历史条目消失。

| 只读工具 | 输入与输出 |
| --- | --- |
| `knowledge_catalog` | 依据最近快照按内容去重，返回总数、可检索数、课程和类别各前 10 组。带筛选或条数参数时附最多 10 个条目。 |
| `knowledge_search` | 1 至 3 条查询，可先按课程或类别缩小文件集合。每条在选定范围内整体排名，按名次交替取结果，跳过同文件同页重叠区间。默认 5 段，最多 8 段，核验后才返回。 |
| `knowledge_read` | 宿主将本轮编号解析为本地来源，复核后在同页向前、向后或向两侧补读。默认 720、最多 1200 个码点，切为每段最多 240 个码点的独立定位。 |

[KnowledgeCitationSource](../../../modules/knowledge/contracts/citation/citation-types.ts) 用文件散列、文档、解析器版本、页码、定位区间和内容指纹标识摘录。区间按 Unicode 码点从零开始，结束位置不包含在内。[KnowledgeCitationResolver](../../../modules/knowledge/main/citation/knowledge-citation-resolver.ts) 先检查数据库片段，在启用且已扫描的目录中选择副本，再由 [verifyCitationSource](../../../modules/knowledge/main/citation/citation-source.ts) 检查至多 32 个位置、路径、大小和文件散列。磁盘读取后再次检查片段和当前位置。同批同文件可复用一次文件核验。管理页的 [checkSearchSource](../../../modules/knowledge/main/search/search-source.ts) 只检查元数据，不能代替创建引用时的复核。打开引用仍须通过验证，系统打开原件不保证跳页。

[checkKnowledgeContext](../../../modules/knowledge/main/retrieval.ts) 是宿主内部接口，每批最多检查 24 个已存引用 ID 和 24 个当轮来源。历史只返回仍有效的引文，当轮按原顺序返回标题或空值。目录增删、启停或扫描提交后，`commitFolderChange` 同步生成新 accessRevision，重启索引服务也会换版本。助理在每次模型请求前重新核验，详见[资料问答时序](../assistant/retrieval.mmd)。

## 作业区域如何成为正式任务

[区域检测](../../../modules/knowledge/main/assignment/assignment-section-detector.ts) 读已解析正文与可用的画像提示，用[确定性规则](../../../modules/knowledge/main/assignment/deterministic-detector.ts) 产生 candidate。用户可确认或忽略，校验失败时区域可呈现 invalid。区域记录页段、定位和指纹，重新检测可能替换旧区域。

[AssignmentTaskSources](../../../modules/knowledge/main/tasks/assignment-task-source.ts) 只为已确认、有效且非纯答案的区域准备任务，先建立引用并重新核对。截止时间初始为空。用户确认后 `withAssignmentTaskSource` 在资料队列内再次解析来源、刷新课程信息，再同步调用 [createAssignmentTask](../../../desktop/personal-os-store.cjs)。[assignmentTaskKey](../../../modules/tasks/domain.mjs) 以文件散列和区域指纹判重。默认复用已有任务，显式另建需要确认编号。带编号的请求校验档案代次，在主进程内有 10 分钟的重试窗口，相同编号不能替换请求内容。任务落为 inbox，不同时写入日程。后续从任务回看来源时再按任务 ID 加载并验证引用及区域。

## 回归入口

运行 `pnpm module:knowledge:test`。可单独核对[托管文件恢复](../../../desktop/verify-material-crash.cjs)、[解析](../../../desktop/verify-knowledge-parser.cjs)、[正文检索](../../../desktop/verify-knowledge-search.cjs)、[引用](../../../desktop/verify-knowledge-citation.cjs)、[问答范围](../../../desktop/verify-knowledge-tools.cjs)和[作业转任务](../../../desktop/verify-knowledge-task.cjs)。桌面交互见[资源浏览器](../../../desktop/e2e-knowledge-explorer.cjs)与[资料问答](../../../desktop/e2e-knowledge-agent.cjs)。
