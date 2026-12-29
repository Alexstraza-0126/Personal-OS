# [#14](https://github.com/Alexstraza-0126/Personal-OS/issues/14) [工程协作 · 问题] 统一模块开发指南、根说明和安装时的 Node 版本要求

## 问题分析

模块开发指南允许 Node 22.13 及以上版本，和 package.json 的 engines 约束及 Windows CI 选用的版本不同。

## 设计与兼容性

以 engines 为支持边界，列出 CI 基准版本及检查命令。只修改两份入门说明，可单独回退。

## 处理流程

```mermaid
flowchart TD
    A["打开任一开发入口"]
    B["运行版本检查"]
    C{"环境满足清单约束？"}
    D["冻结安装并预览"]
    E["切换 Node 和 pnpm 后重查"]
    A --> B
    B --> C
    C -->|是| D
    C -->|否| E
```

[Mermaid 源文件](flow.mmd) · [UML 时序图](sequence.puml)

## 验收场景

两份入口文档说明同一支持区间、推荐版本和 pnpm 版本，并给出预览前自检命令。对照 package.json 与 CI 示例确认一致。
