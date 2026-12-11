# Feishu Bridge 系统架构与功能说明

本页按「项目—会话」模型组织架构，沿用原设计以卡片和菜单承载交互、隔离会话故障、用接口扩展后端及服务平台的原则。功能、默认值和运行流程以当前工作区实现为准，`package.json` 版本为 `0.6.15`。[设计规格](feishu-codex-bridge-design.md)

- [系统总览](#1-系统总览)
  - [项目与会话模型](#项目与会话模型)
- [启动与扫码注册](#2-启动与扫码注册)
  - [飞书事件与权限配置](#飞书事件与权限配置)
- [飞书消息到 Agent](#3-飞书消息到-agent)
  - [交互入口](#交互入口)
  - [项目生命周期](#项目生命周期)
  - [运行可靠性](#运行可靠性)
- [Agent 接入与能力](#4-agent-接入与能力)
- [本机 CLI 接到飞书](#5-本机-cli-接到飞书)
- [Web 控制台与数据](#6-web-控制台与数据)
- [功能清单与代码位置](#7-功能清单与代码位置)

## 1. 系统总览

Bridge 在用户电脑上运行。飞书群绑定本地项目目录，群话题、单会话群或私聊绑定后端会话。飞书事件进入对应机器人的运行实例，实例完成授权、会话调度和结果回传。

```mermaid
flowchart TB
    users["飞书 / Lark<br/>群聊 · 私聊 · 文档评论 · 卡片"]
    browser["浏览器<br/>内嵌控制台 / 独立 Vue 管理后台"]
    host["CLI / 系统服务<br/>启动与诊断"]
    localcli["本机 Codex / Claude Code CLI<br/>可选 Hook"]

    subgraph bridge["本机 Feishu Bridge · Node.js"]
        direction TB
        web["Web API / AdminService<br/>汇总状态 · 扫码 · 管理写入"]
        sup["Supervisor<br/>活跃机器人 · IPC · 退出重试"]
        subgraph bot["机器人运行实例 · 按 App ID 隔离"]
            direction TB
            channel["LarkChannel<br/>飞书长连接 + API"]
            orch["任务编排器<br/>身份校验 · 项目 / 会话 · 调度"]
            cards["结果与交互<br/>流式卡片 · 附件 · 评论"]
            cliSvc["CLI Bridge<br/>本机审批与续聊"]
        end
        disk[("本地状态<br/>配置 · 项目 · 会话 · 密钥 · 日志")]
    end

    agents["本机 Agent 适配层<br/>Codex App Server · Claude SDK · Harness ACP"]
    work["项目目录与 Agent 原生会话"]

    browser --> web
    host --> sup
    web <-->|"状态 / 管理操作"| sup
    sup -->|"当前进程或受管子进程"| channel
    users -->|"飞书事件"| channel
    channel --> orch
    localcli -->|"本机 IPC"| cliSvc
    cliSvc -->|"通过飞书 API 发私聊卡片"| users
    orch <-->|"任务 / AgentEvent"| agents
    orch --> cards
    cards -->|"飞书 API 回传"| users
    agents --> work
    web -.->|"读状态快照"| disk
    orch -.->|"项目和会话读写"| disk
```

主运行入口是 [CLI](../../src/cli/index.ts) 和 [run 命令](../../src/cli/commands/run.ts)。[飞书连接](../../src/bot/bridge.ts) 负责把 SDK 事件交给 [任务编排器](../../src/bot/handle-message.ts)，[Supervisor](../../src/bot/supervisor.ts) 负责机器人进程和管理入口。

### 项目与会话模型

```mermaid
flowchart TB
    bot["机器人 App ID<br/>独立配置、项目和会话记录"]
    bot --> multi["多话题项目群<br/>绑定一个本地 cwd"]
    bot --> single["单会话项目群<br/>绑定一个本地 cwd"]
    bot --> private["机器人私聊<br/>首次任务绑定私聊项目"]
    multi --> a["话题 A → Agent 会话 A"]
    multi --> b["话题 B → Agent 会话 B"]
    single --> c["按 chatId 续接 Agent 会话"]
    private --> d["按 chatId 续接 Agent 会话"]
```

同一项目群的任务共享项目 `cwd`。多话题群按飞书 `threadId` 分离会话，单会话群和私聊按 `chatId` 保存映射。若项目为管理员和普通成员配置不同的权限档，会话键再按角色拆分。Bridge 将飞书会话键及对应的后端、会话 ID 和模型配置写入 `sessions.json`，重启后用这份映射续接。[项目注册表](../../src/project/registry.ts) · [会话存储](../../src/bot/session-store.ts)

| 层级 | 负责的配置 |
| --- | --- |
| **机器人** | `config.json` 保存新项目默认 Agent、所有者与调用策略，以及回复样式、并发和 watchdog 等运行偏好。 |
| **项目** | `projects.json` 保存群与 `cwd` 绑定、会话类型、后端和响应白名单。`mode`、`guestMode` 与 `network` 控制执行选项。新会话优先采用项目默认模型及推理强度，缺省时由后端提供默认值。 |
| **会话** | `sessions.json` 记录实际使用的模型与推理强度。运行卡的会话级修改从后续轮次生效，恢复的历史会话按记录路由到原后端。 |

## 2. 启动与扫码注册

```mermaid
flowchart TB
    boot["run / 系统服务 / dev:all"] --> pre["启动前体检<br/>Node 版本 · OS / 架构 · Agent 探测"]
    pre --> node{"Node.js ≥ 20"}
    node -->|"否"| fail["提示升级 Node.js"]
    node -->|"是"| selection["按 bots.json 选择活跃机器人<br/>缺少 Agent 时提示安装并继续接入"]
    selection -->|"指定机器人或一个活跃机器人"| single["在当前进程启动机器人<br/>独立运行时也挂载管理控制台"]
    selection -->|"多个活跃机器人"| multi["Supervisor 为每个机器人启动子进程"]
    selection -->|"首次运行且存在交互终端"| qrcli["终端扫码向导"]
    selection -->|"无活跃机器人，进入 Web 引导"| web["挂载 Web 控制台"]
    web --> qrweb["添加机器人<br/>选择默认 Agent · 扫码"]
    qrcli --> save["验证 App 凭据与扫码者身份<br/>保存密钥、配置和活跃注册表"]
    qrweb -->|"SSE 显示扫码进度"| save
    save -->|"终端继续启动"| single
    save -->|"Web 注册完成后通知 Supervisor"| multi
    single --> ready["按 App ID 取锁 · 读取配置<br/>连接飞书并登记事件处理"]
    multi --> ready
    ready --> state["管理端展示注册、运行、连接、事件与权限状态"]
```

- **环境探测** 检查 Node.js、平台及可用后端，输出版本、位置和缺失项。可用自动候选的优先级为 Codex、Claude、Harness。`doctor` 还检查已保存机器人的凭据、事件订阅和权限等接入条件。部分账号和模型配置在真实任务执行时确认。见 [启动前体检](../../src/startup/preflight.ts)、[后端发现](../../src/agent/detect.ts) 和 [doctor](../../src/cli/commands/doctor.ts)。
- **扫码与热启动** 终端和 Web 都通过飞书应用注册向导获取凭据，校验后保存扫码人身份。运行中通过 Web 添加机器人会由 Supervisor 启动对应实例，随后状态查询跟踪长连接。已保存的机器人改动活跃集后通过重启加载。见 [终端引导](../../src/bot/onboarding.ts)、[注册落盘](../../src/bot/register-bot.ts) 和 [管理服务](../../src/admin/service.ts)。
- **初始化状态** 页面分别读取密钥有效性、机器人进程与长连接、应用发布和事件订阅、授权 scope。本地导入的权限清单用于差异提示，实际授权由飞书 API 检测。事件就绪可在 Bridge 在线后继续轮询。见 [权限清单](../../src/config/permission-list.ts) 和 [事件诊断](../../src/utils/event-diagnosis.ts)。

### 飞书事件与权限配置

扫码注册应用后，可通过授权链接在开放平台申请对应的应用身份权限，再配置长连接事件和卡片回调。诊断读取已发布版本的订阅状态，核心事件是 `im.message.receive_v1`。卡片回调在开放平台的「回调配置」中单独确认。完整权限以当前代码清单为准。[权限清单定义](../../src/config/scopes.ts) · [订阅诊断](../../src/utils/event-diagnosis.ts)

| 交互能力 | 对应的飞书配置 |
| --- | --- |
| **收发消息** | `im.message.receive_v1` 接收入站事件。群 @、私聊、机器人发消息和免 @ 分别用各自的消息权限。 |
| **交互卡和机器人菜单** | `card.action.trigger` 提供卡片按钮与表单回调，`cardkit:card:write` 用于写卡片实体。配置机器人自定义菜单后，点击由 `application.bot.menu_v6` 分发。 |
| **项目群与公告** | 建群、设管理员、转让群主、编辑群公告、置顶横幅与标签页分别依赖对应的群权限。`im.chat.member.bot.added_v1` 和 `im.chat.member.bot.deleted_v1` 用于进群与退群处理。 |
| **文档评论和表情** | 评论流订阅 `drive.notice.comment_add_v1`，通过评论读取与回复权限访问原线程。功能表情依赖 `im.message.reaction.created_v1` 和表情权限。 |

## 3. 飞书消息到 Agent

```mermaid
sequenceDiagram
    autonumber
    actor User as 飞书用户
    participant Channel as LarkChannel
    participant Bot as 任务编排器
    participant State as 项目与会话
    participant Agent as Agent 后端

    User->>Channel: 群聊 @、私聊或话题续聊
    Channel->>Bot: 归一化事件
    Bot->>State: 读取群绑定和权限配置
    alt 请求通过准入
        Bot->>Bot: 匹配项目、会话与执行权限
        Bot->>Bot: 读取必要的引用、附件、图片或语音
        Bot->>State: 查找会话映射
        Bot->>Agent: 新建或恢复会话，提交任务
        Bot->>State: 记录会话归属与后端 ID
        Agent-->>Bot: AgentEvent 进度、工具、回复和状态
        Bot->>Channel: 创建并更新运行卡片
        Channel-->>User: 流式回复，完成后收起过程
        Bot->>State: 更新会话元数据与模型信息
    else 请求未通过准入
        Bot->>Bot: 结束处理
    end
```

**调用权限。** 新扫码机器人写入 `preferences.access.agentAccess = "owner-and-allowlist"`。所有者可调用 Agent，项目 `allowedUsers` 中的成员可在对应项目群通过 @ 发起任务，未授权消息在群入口静默返回。白名单为空时仅所有者可调用。普通私聊任务、文档评论任务和白名单编辑在该模式下由所有者发起。`admins` 控制其他管理权限，`allowedChats` 可限制机器人的响应范围。省略 `agentAccess` 的旧配置沿用原有项目规则，空项目白名单放行群内用户，管理员可通过项目白名单校验。[权限判断](../../src/config/schema.ts) · [消息入口](../../src/bot/handle-message.ts)

**其他飞书事件。** 卡片提交走 dispatcher 并复核操作人。机器人进群时可向管理员发送绑定入口，退群可清理项目绑定。符合条件的文档评论 @ 独立进入评论会话，在文档工作目录执行并回复原评论线程。同一评论线程串行，不同线程共享机器人并发上限。支持 doc、docx、sheet、bitable，wiki 节点先解析目标。见 [事件接线](../../src/bot/bridge.ts)、[卡片分发](../../src/card/dispatcher.ts) 和 [文档评论](../../src/bot/comments.ts)。

### 交互入口

| 位置 | 发起任务 | 管理与会话操作 |
| --- | --- | --- |
| **机器人私聊** | 所有者发送普通文本可直接发任务，首次发任务时创建对应的私聊项目。 | 发送「菜单」或点击机器人自定义菜单，进入新建项目、项目列表、设置和诊断。响应白名单在「项目列表 → 设置 → 响应白名单」。 |
| **多话题群主区** | @ 机器人并附上任务，Bridge 使用项目默认配置直接创建话题并执行。 | `/settings` 打开项目设置，`/help` 查看可用操作，`/resume` 打开历史会话选择。 |
| **多话题群的现有话题** | 在话题里继续同一个 Agent 会话。启用免 @ 后，符合调用条件的消息可直接进入原会话。 | 运行卡提供停止和会话设置。`/model`、`/compact`、`/context` 等入口按后端能力和当前场景使用。 |
| **单会话群** | 整个群共用一个会话，Bridge 在群内引用回复。 | `/resume` 可在原群切回历史记录，`/clear` 可从新会话开始，对应操作受权限控制。 |

新建的单会话群默认免 @，已有群绑定为单会话时默认需要 @。多话题群的普通新任务在主区用 @ 开话题；启用免 @ 时，受准入规则允许的显式命令可以直接在主区触发。免 @ 依赖 `im:message.group_msg`，新权限模式下白名单成员仍要 @ 机器人。话题操作放在运行卡上，最新卡承载会话设置。[命令解析与会话路由](../../src/bot/handle-message.ts) · [运行卡](../../src/card/run-card.ts)

**历史会话。** 支持历史恢复的后端先列出当前目录可选的会话。选中后读取历史、生成可折叠历史卡并保存新的飞书会话映射。多话题群用历史卡创建话题，单会话群在原群更新映射。后续消息到来时才启动恢复轮次。[历史卡](../../src/card/history-card.ts) · [会话路由](../../src/bot/handle-message.ts)

### 项目生命周期

| 操作 | Bridge 的处理 |
| --- | --- |
| **新建项目** | 先确认项目名与目录，指定已有目录或在项目根目录下创建空目录。随后创建群、邀请创建人、尝试授予群管理员并写入项目绑定。群公告和欢迎引导按授权补齐。 |
| **绑定已有群** | 从机器人进群通知打开绑定卡，选择项目目录、会话类型和 Agent。支持只读档的默认后端也可由管理员首次 @ 时自动绑定。机器人沿用在已有群里的成员身份。 |
| **展示项目上下文** | 新建项目群通过群公告置顶展示项目名；绑定已有目录时可展示路径，Git 项目可展示当前分支。新话题任务触发分支检查，分支有变化时更新公告。 |
| **删除项目绑定** | 私聊二次确认后移除项目记录并保留本地目录。机器人创建的群尝试把群主转给操作管理员；绑定的已有群尝试让机器人退出。 |

[创建与绑定](../../src/project/lifecycle.ts) · [公告与分支](../../src/project/announcement.ts) · [群操作](../../src/project/group-ops.ts)

### 运行可靠性

- **同会话有序，跨会话并发。** 编排器先预留会话运行状态，再申请机器人级执行名额。`maxConcurrentRuns` 默认 10，超出后按先到先得排队。
- **运行中补充任务。** `pendingPolicy` 默认 `steer`，在后端支持时引导当前轮。引导确认后创建后续输出卡，旧卡保留此前输出。排队模式及缺少引导能力的后端将补充内容留到下一轮。
- **卡死与停止。** `runIdleTimeoutSeconds` 默认 120 秒，可设为 0 关闭。watchdog 在判断超时时也检查后端可提供的活动时间。停止按钮优先请求中断，未能收尾时执行回收。结束后的任务由用户按卡片反馈重试。
- **连接与子进程恢复。** SDK 管理飞书长连接重连，Supervisor 对退出的受管机器人按退避策略重启。后端线程失活后，Bridge 按持久化会话映射尝试恢复；恢复失败时创建新线程以继续处理后续消息。

[配置默认值](../../src/config/schema.ts) · [watchdog 与并发控制](../../src/bot/watchdog.ts) · [steer](../../src/bot/steer-delivery.ts) · [Supervisor](../../src/bot/supervisor.ts)

## 4. Agent 接入与能力

```mermaid
flowchart TB
    create["新会话 · 项目后端<br/>新项目预选机器人默认 Agent"] --> factory
    resume["恢复会话 · 使用 sessions.json 中记录的后端"] --> factory
    catalog["Agent Catalog<br/>可用能力 · 探测 · 安装提示 · 默认优先级"] -.-> factory
    factory["Backend Registry<br/>AgentBackend → AgentThread → AgentRun"]
    factory --> codex["Codex<br/>本机 CLI / App Server JSON-RPC"]
    factory --> claude["Claude<br/>Claude Agent SDK"]
    factory --> harness["DeepSeek Harness<br/>本机 dsh / ACP"]
    factory --> cursor["Cursor CLI<br/>本机 Cursor 或 Grok Build / ACP"]
    codex --> event["统一 AgentEvent<br/>文本 · 思考摘要 · 工具 · 终态"]
    claude --> event
    harness --> event
    event --> cards["编排器 / 卡片渲染或评论回帖"]
```

| 后端 | 执行方式 | 任务能力 | 权限档与平台 |
| --- | --- | --- | --- |
| **Codex** · `codex-appserver` | 找到本机 CLI，通过 stdin/stdout JSON-RPC 接入 App Server。任务会话使用独立客户端，预热池缩短启动时间，元数据查询共用常驻客户端。 | 流式任务、图片输入、steer、目标、压缩、历史会话恢复。 | macOS 和 Windows 支持只读、读写和完全访问。Bridge 在 Linux / WSL 上拒绝以 Codex 的只读或读写档启动任务。 |
| **Claude** · `claude-agent` | 通过 Claude Agent SDK 接入，复用本机认证配置。管理端可为缺失的 SDK 按需安装。 | 流式任务、图片输入、压缩、历史会话恢复。`/goal` 由适配器运行自主任务，补充消息进入下一轮。 | macOS 和 Linux / WSL 的只读、读写使用操作系统沙箱。原生 Windows 支持完全访问档。 |
| **DeepSeek Harness** · `dsh-acp` | 发现本机 `dsh`，启动 ACP 会话。Windows 也查找 Harness 桌面版所带的 CLI。 | 流式文本任务，附件随提示词携带本地路径。已有 ACP 会话可尝试恢复，历史选择菜单、steer、压缩和目标能力按后端声明裁剪。 | 完全访问。 |
| **Cursor CLI** · `cursor-acp` | 发现本机 `cursor-agent` 或 `grok`，启动 ACP 会话。可通过 `CURSOR_AGENT_BIN` 指定程序。 | 流式文本任务、工具进度和取消。CLI 提供会话加载能力时可续用已保存的话题会话。 | 完全访问。 |

Codex App Server 通过 `initialize`、`initialized` 握手，再用 `thread/start` 或 `thread/resume` 绑定工作目录、模型和权限。Bridge 用 `turn/start` 执行一轮，`turn/steer` 补充内容，`turn/interrupt` 中止当前轮。模型选择读取 `model/list`，推理强度按所选模型支持的值校验；`thread/list`、`thread/read` 为历史选择和预览提供数据。[App Server 客户端](../../src/agent/codex-appserver/app-server-client.ts) · [Codex 适配器](../../src/agent/codex-appserver/backend.ts) · [预热池](../../src/agent/codex-appserver/client-pool.ts)

项目后端在创建或绑定时确定，历史会话按保存的后端恢复。机器人管理里的「默认 Agent」是新项目预选，右侧模型来自该后端的最近会话元数据或本机模型配置，读取过程无需启动任务。

扩展后端的接口和注册位置见 [AgentBackend](../../src/agent/types.ts)、[Backend Registry](../../src/agent/backend-registry.ts) 与 [Catalog](../../src/agent/catalog.ts)。实现分别位于 [Codex](../../src/agent/codex-appserver/backend.ts)、[Claude](../../src/agent/claude-agent/backend.ts) 和 [Harness](../../src/agent/harness.ts)。模型名聚合见 [AdminService](../../src/admin/service.ts)。

## 5. 本机 CLI 接到飞书

「咖啡一下」桥接在本机终端发起的 Codex CLI 或 Claude Code 会话。飞书上的操作回到发出 Hook 的本机任务。

```mermaid
sequenceDiagram
    participant CLI as 本机 Codex / Claude CLI
    participant Hook as Bridge Hook 命令
    participant IPC as 单机器人 CLI Bridge
    actor Owner as 飞书所有者

    CLI->>Hook: PermissionRequest 或 Stop
    Hook->>IPC: 归一化事件并选择目标机器人
    IPC->>IPC: 检查配置、来源、范围和离开状态
    alt 可以转发到飞书
        IPC-->>Owner: 私聊审批、提问或完成卡
        Owner->>IPC: 卡片操作或回复完成卡
        IPC-->>Hook: 当前交互的决策或续聊内容
        Hook-->>CLI: 用该 CLI 的协议返回
    else 本机处理
        IPC-->>Hook: 返回本机处理结果
        Hook-->>CLI: 继续本机流程
    end
```

入口支持审批、Claude 结构化提问和完成卡续聊。IPC 在 Windows 使用命名管道，在 Unix 使用套接字。按项目范围和离开状态决定是否转发，默认避免把由 Bridge 启动的 Agent 会话转发回来。macOS 提供等待时保活。Windows 离开检测为实验性，检测失败时转发到飞书。Linux 当前保留本机处理。见 [Hook 安装](../../src/cli-bridge/hooks.ts)、[IPC](../../src/cli-bridge/ipc.ts)、[反向桥服务](../../src/cli-bridge/service.ts) 和 [到离状态](../../src/cli-bridge/presence.ts)。

## 6. Web 控制台与数据

```mermaid
flowchart TB
    embedded["内嵌 Web 控制台<br/>src/web/ui.ts + frontend/main.ts"]
    vue["独立 Vue 管理后台<br/>frontend/src · Vite /api 代理"]
    web["本地 HTTP Server<br/>回环监听 · Host / Origin · Token"]
    read["AdminService 读<br/>状态、诊断、日志、会话"]
    write["AdminService 写<br/>项目设置、语音、完成提醒"]
    sup["Supervisor<br/>本地调用或 IPC"]
    ops["机器人进程<br/>共享 admin/ops.ts 写入逻辑"]
    dm["飞书私聊 / 项目管理卡片"]
    state[("按 App ID 存放的配置与项目状态")]

    embedded --> web
    vue --> web
    web --> read
    web --> write
    read -.->|"读取快照"| state
    read -.->|"查询长连接状态"| sup
    write --> sup
    sup --> ops
    dm --> ops
    ops --> state
```

| 管理入口 | 当前功能 |
| --- | --- |
| **飞书私聊「菜单」** | 新建项目、绑定已有群、项目设置与响应白名单、会话配置、诊断、用量、完成提醒、语音、评论设置和 CLI 反向桥设置。 |
| **内嵌 Web** | 概览、机器人与项目、接入检查、Agent 探测与按需安装、项目会话列表、实时日志 SSE、后台服务生命周期及更新。只读预览模式可查看状态和引导启动。 |
| **独立 Vue 后台** | 通过 `npm run dev:all` 启动。机器人管理、默认 Agent 和模型、扫码及初始化状态、概览在线状态、日志尾部读取已接入。独立会话页和系统配置页为占位。 |

内嵌界面由 [服务端页面](../../src/web/ui.ts) 和 [内嵌 Vue 组件入口](../../frontend/main.ts) 组成。独立后台走 [自己的路由和视图](../../frontend/src/router/index.ts)。两者使用同一个 [Web API](../../src/web/server.ts)，经 [AdminService](../../src/admin/service.ts) 聚合数据，项目写入经 [共享操作](../../src/admin/ops.ts) 执行。控制台只监听回环地址，服务优先使用 `51847`，并校验 Host、Origin 和 token。浏览器首次用带 token 的链接进入时可换取 Cookie，后续请求也可使用 Bearer token。

### 数据与隔离

默认数据根目录为 `~/.feishu-codex-bridge/`，Windows 下的 `~` 对应当前用户目录。路径定义见 [config/paths.ts](../../src/config/paths.ts)。

| 文件或目录 | 内容与职责 |
| --- | --- |
| `bots.json` | 本机注册的机器人、名称、选中和活跃记录。 |
| `bots/<appId>/config.json` | 应用凭据引用、所有者、默认 Agent、调用策略及其他偏好。 |
| `bots/<appId>/projects.json` | 群与本地目录的绑定、后端、权限档、免 @ 和项目响应白名单。 |
| `bots/<appId>/sessions.json` | 飞书话题或私聊与 Agent 会话 ID 的映射、后端、模型和摘要。Agent 原生历史由各后端保存。 |
| `bots/<appId>/processes.json` | 单实例锁与进程信息。控制台优先用 IPC 查询实时连接，锁文件提供进程状态兜底。 |
| `bots/<appId>/comments/`、`outbound-files/` | 文档任务目录与已发布的本地文件引用及发送状态。 |
| `secrets.enc`、`.keystore.salt` | AES-256-GCM 加密的应用密钥库与本机派生所用的盐。扫码配置保存 `SecretRef`。 |
| `web-token`、`web-console.json` | 持久控制台凭据与当前服务发现信息。 |
| `logs/`、`inbound/`、`media/`、`backends/` | 结构化日志、入站附件和媒体缓存、按需安装的 Agent 后端依赖。 |

飞书 scope 与事件订阅控制云端允许的操作，所有者及白名单控制谁可以提交任务。项目把权限档和联网选项传给所选后端，由适配器按平台落实执行边界。新扫码机器人的新建项目和首次私聊任务默认使用完全访问与联网。自动绑定已有群时，只有支持只读档的默认后端走自动绑定，使用只读档并关闭项目联网选项。

完全访问按运行 Bridge 的系统用户权限执行。Codex 在支持的沙箱平台将联网选项交给沙箱配置。Claude 的沙箱档仍可能读取项目目录外的文件，关闭联网会从 SDK 中移除 Web 搜索和抓取工具。见 [Codex 沙箱配置](../../src/agent/codex-appserver/backend.ts) 和 [Claude 权限适配](../../src/agent/claude-agent/permission.ts)。

## 7. 功能清单与代码位置

| 功能 | 现有实现 | 主要代码 |
| --- | --- | --- |
| **接入与发现** | 飞书/Lark 扫码、凭据存储、Agent 自动发现、优先级默认选择、启动前体检、长连接、事件和 scope 检查。 | [onboarding](../../src/bot/onboarding.ts) · [preflight](../../src/startup/preflight.ts) · [scopes](../../src/config/scopes.ts) |
| **多机器人与运行状态** | 并行连接、按机器人隔离、Web 新注册热启动、进程状态聚合、失败退避重试。 | [supervisor](../../src/bot/supervisor.ts) · [bots](../../src/config/bots.ts) · [single-instance](../../src/core/single-instance.ts) |
| **项目与群管理** | 新建项目群、绑定已有群、项目目录、群成员与公告等群能力、单会话和多话题。涉及群设置的操作受飞书权限与群身份约束。 | [lifecycle](../../src/project/lifecycle.ts) · [group-ops](../../src/project/group-ops.ts) · [registry](../../src/project/registry.ts) |
| **调用与执行权限** | 所有者、项目响应白名单、项目免 @、群范围、管理员与普通成员的执行档、后端平台兼容校验。 | [schema](../../src/config/schema.ts) · [handle-message](../../src/bot/handle-message.ts) · [admin ops](../../src/admin/ops.ts) |
| **会话、模型与用量** | 话题续聊、私聊任务、会话恢复和重建、模型与推理强度、会话标题同步、按后端展示帮助、Codex 用量。 | [session-store](../../src/bot/session-store.ts) · [session-title-coordinator](../../src/bot/session-title-coordinator.ts) · [command-cards](../../src/card/command-cards.ts) · [usage-cards](../../src/card/usage-cards.ts) |
| **任务调度** | 同会话有序、并发限制、排队、steer、目标、停止、空闲回收和上下文压缩。 | [handle-message](../../src/bot/handle-message.ts) · [watchdog](../../src/bot/watchdog.ts) · [steer-delivery](../../src/bot/steer-delivery.ts) |
| **内容输入** | 引用和话题上文、发送者信息、合并转发及卡片正文恢复、图片和附件下载、语音转写与失败保留。 | [context-weave](../../src/bot/context-weave.ts) · [card-content](../../src/bot/card-content.ts) · [media](../../src/bot/media.ts) · [voice](../../src/voice/service.ts) |
| **内容输出** | 流式卡片、工具折叠与限长、Markdown 和富文本、图片、原位文件引用、任务完成提醒。请求下载文件时复核身份、当前项目权限和文件变化。 | [run-card-stream](../../src/card/run-card-stream.ts) · [run-render](../../src/card/run-render.ts) · [outbound-files](../../src/bot/outbound-files.ts) · [completion-reminder](../../src/bot/completion-reminder.ts) |
| **文档评论** | 评论 @、wiki 目标解析、独立的评论会话、可编辑文档提示词、原评论线程回复。 | [comments](../../src/bot/comments.ts) · [handle-message](../../src/bot/handle-message.ts) |
| **本机 CLI 反向桥** | Codex / Claude Code Hook、离开时推送审批、Claude 提问、完成卡与续聊。 | [cli-bridge](../../src/cli-bridge/index.ts) · [service](../../src/cli-bridge/service.ts) |
| **Web 与运维** | 双 Web 界面、token 与 IPC、状态和日志、API 控制、CLI 生命周期、自更新。macOS 用 launchd，Linux / WSL 用用户级 systemd，Windows 用当前用户登录自启。日志文件发生写入错误时保留终端输出并延时重试。 | [server](../../src/web/server.ts) · [admin IPC](../../src/admin/ipc.ts) · [service adapter](../../src/service/adapter.ts) · [logger](../../src/core/logger.ts) |
| **构建与验证** | Node.js 20+、TypeScript、tsup。内嵌 Vue 3 资源随 CLI 构建，独立 Vue 3 / Element Plus 后台通过 Vite 单独构建。CI 覆盖 macOS、Windows、Linux 的 Node 20/22/24，Node 24 另做系统服务冒烟。 | [package.json](../../package.json) · [内嵌构建](../../frontend/build.mjs) · [CI](../../.github/workflows/ci.yml) · [测试指南](../testing/cross-platform-ci.md) |
