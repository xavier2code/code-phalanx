# AI 研发协同平台（pi）

面向产品经理与开发人员的 AI 研发协同平台：自研云端控制面与交付基建，执行面基于 `pi-agent` / `pi-web` 生态采用「外层壳 + 插件扩展」构建。

## 设计文档索引

| 文档 | 图示 | 说明 |
| :--- | :--- | :--- |
| [平台架构总览](./docs/architecture.md) | [architecture.svg](./docs/architecture.svg) | 整体分层、PM 云端托管 / Dev 本地桌面端边界、控制面与容器基建职责 |
| [开发桌面端进程架构与鉴权链路设计](./docs/desktop-process-and-auth-design.md) | [desktop-process-and-auth.svg](./docs/desktop-process-and-auth.svg) | 托盘壳进程拓扑、Local Auth Broker 凭证隔离、OAuth PKCE / Ticket 门禁、即时吊销联动 |
| [需求草稿同步与迭代交付状态机设计](./docs/sync-and-delivery-design.md) | [sync-and-delivery-flow.svg](./docs/sync-and-delivery-flow.svg) | 草稿三通道分流、`asset://` 脱敏重写、不可变快照、Tech Lead 变更关卡、公司 Gitea 集成与一键预览 |
| [代码仓库与目录结构规划](./docs/repo-structure.md) | — | Monorepo 分仓边界、目录树、模块依赖红线与脚手架技术栈选型 |
