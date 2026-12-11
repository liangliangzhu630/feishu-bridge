# feishu-codex-bridge

[![npm version](https://badgen.net/npm/v/@modelzen/feishu-codex-bridge)](https://www.npmjs.com/package/@modelzen/feishu-codex-bridge)
[![total downloads](https://badgen.net/npm/dt/@modelzen/feishu-codex-bridge)](https://www.npmjs.com/package/@modelzen/feishu-codex-bridge)
[![downloads/month](https://badgen.net/npm/dm/@modelzen/feishu-codex-bridge)](https://www.npmjs.com/package/@modelzen/feishu-codex-bridge)
[![license](https://badgen.net/npm/license/@modelzen/feishu-codex-bridge)](https://github.com/modelzen/feishu-codex-bridge/blob/main/LICENSE)
[![官网](https://badgen.net/badge/%E5%AE%98%E7%BD%91/vonvon.bot/blue)](https://vonvon.bot)

> **[Vonvon Bot](https://github.com/modelzen/vonvon-bot) 已开源。** 提供 macOS 和 Windows 桌面版，以及 Linux 服务端。
>
> [免费下载](https://vonvon.bot/get/) · [从 macOS 上的 Bridge 导入 Bot、群和会话](https://vonvon.bot/docs/bridge-import/)

🌐 **官网：<https://vonvon.bot>**

> 把飞书 / Lark 桥接到本机的 [Codex](https://github.com/openai/codex)、[Claude Code](https://www.anthropic.com/claude-code)、DeepSeek Harness 或 Cursor CLI。在群里 @ 机器人，或由管理员发起私聊任务，结果通过流式 Markdown 卡片返回。
>
> 每个项目绑定一个工作目录。多话题群按话题划分会话，单会话群和管理员私聊各使用一条连续会话。

> 🎀 **想先看它在飞书里长啥样、能干嘛？** 看这篇图文介绍 👉 [《让 Codex 当你飞书里的同事》](https://my.feishu.cn/docx/AFKNdf4QaooL5OxSR8bc5H7vn7b)

```
飞书群聊 / 私聊 ──长连接──▶ Bridge ──▶ Codex / Claude / DeepSeek Harness / Cursor CLI
       ▲                     │
       └── 流式 Markdown 卡片 ◀┘
```

---

## ⚡ 安装

需要 **Node.js 20 或更高版本**、一个能创建飞书或 Lark 机器人的账号，以及至少一个已安装并完成认证或模型配置的 [Agent 后端](#agent-后端)。以下命令安装 npm 上已发布的版本。要运行当前仓库的代码，请按 [源码运行与开发](#源码运行与开发) 操作。

```bash
npm i -g @modelzen/feishu-codex-bridge
feishu-codex-bridge web
```

1. 打开命令打印的本机控制台链接。若页面处于只读预览，点击「启动」，等待页面跳转到后台服务的控制台。
2. 点击「添加机器人」，选择该机器人的默认 Agent，然后用飞书或 Lark 扫码确认创建。飞书创建页默认填入 AgentBuddy，可在确认前修改。扫码账号成为机器人的所有者和管理员，新机器人会加入启用列表。
3. 根据接入检测补齐权限和事件订阅，并在飞书开放平台发布应用版本。新机器人会在当前 Bridge 中立即启动长连接。
4. 给机器人私聊发送一条测试任务。发送 `菜单` 或 `menu` 可打开项目管理菜单。后台服务运行后，可以关闭启动只读预览的终端命令。

也可以用 `feishu-codex-bridge bot init [名称]` 在终端选择 Agent 并扫码，再运行 `feishu-codex-bridge run` 前台连接。

### 三分钟，看它入职你的飞书

从全局装包、打开本机网页控制台，到扫码建机器人、私聊报到，一整段带解说录屏。点击下面封面去 B 站观看高清版。

[![3 分钟跑通：飞书里直接发任务，Codex 在你本机真干活](docs/assets/install-demo-cover.jpg)](https://www.bilibili.com/video/BV1xP7V6fESb)

---

## ✨ 特性

- **项目和会话**：群绑定指定本地目录，多话题群可并行处理独立任务。管理员可以直接私聊交代任务。
- **流式卡片**：思考摘要、进度和工具按时间顺序展示，连续工具分组折叠，展开后查看完整命令。卡片接近容量限制时先省略大段工具输出并保留操作；极端长度下显示明确的省略数量。运行中显示耗时，完成后收起过程、突出回答。⏹ 随时终止，卡死有 watchdog 自动回收。
- **运行中补充要求**：使用引导（steer）时，消息确认接收后创建新输出卡片，旧卡保留此前内容，后续输出在新卡继续；同一个 agent turn 持续执行。排队模式及不支持 steer 的后端仍在下一轮处理。[行为与验收说明](docs/testing/run-card-steer.md)。
- **免 @ + 自主目标**：已启用免 @ 的单会话群和项目话题可直接发任务。支持目标能力的后端可通过 `/goal <目标>` 自主执行。
- **附件**：文件附件可下载到本机交给 Agent 分析。图片输入取决于后端，DeepSeek Harness 当前接收文本和本地文件路径。
- **按需获取本地文件**：把正常回答里的本地文件引用原地替换为蓝色交互文字，保留文件名/路径、前后说明和顺序，不追加文末文件区或独立按钮。首次点击由 bridge 发送原文件附件到当前会话，不启动 agent、不导入在线文档；发送中防连点，成功后各处同文件入口都定位已发送消息，发送记录跨重启保存。支持 Markdown 链接、绝对路径、反引号路径/文件名（含空格）及 Codex 文件引用；每轮最多 10 处交互入口，单文件不超过 30 MB。获取时检查任务发起人/管理员身份、当前项目权限和文件变化。[识别规则与测试步骤](docs/testing/local-file-access.md)。
- **☕ 咖啡一下（反向桥）**：离开电脑时，把你本机正在跑的 Claude Code / Codex CLI 的「需要审批 / 提问 / 任务完成」接管到飞书私聊 —— 在手机上点确认 / 回答它就继续，机器保持不睡。
- **文档评论回复**：在飞书云文档（doc / docx / sheet / bitable 多维表格，含 wiki）的评论里 @ 机器人，它读评论、跑 agent、把答案回到同一条评论线程。
- **管理入口**：飞书私聊发送 `菜单` 可管理项目、查看用量和诊断。内嵌 Web 控制台可管理多机器人、查看实时日志和控制后台服务。
- **多飞书机器人**：一台机器注册多个机器人、可同时连接，各自项目 / 会话独立。
- **跨平台后台运行**：macOS 使用 launchd，Linux / WSL 使用用户级 systemd，Windows 使用当前用户登录自启并在后台隐藏运行。Windows 进程异常退出后需手动重启，或等待下次登录。

## Agent 后端

| 后端 | 本机准备 | 任务能力 |
| --- | --- | --- |
| **Codex**（`codex-appserver`） | 支持独立 CLI、包管理器安装的 CLI、Windows 桌面版导出的 CLI 和 macOS Codex.app 自带的 CLI。自定义位置可设置 `CODEX_BIN`。 | 支持目标、引导补充、上下文压缩和历史会话恢复。 |
| **Claude Code**（`claude-agent`） | 可复用本机原生或包管理器安装的 Claude Code，也可通过 `CLAUDE_BIN` 指定入口。Bridge 需要 Claude Agent SDK，可在控制台下载。未找到本机 CLI 时使用 SDK 自带版本。 | 支持历史会话恢复、上下文压缩和 `/goal`。运行中补充的消息排到下一轮。 |
| **DeepSeek Harness**（`dsh-acp`） | 支持独立 `dsh` 和 Windows、macOS 桌面版附带的 CLI。Windows 自定义安装目录可从应用注册信息查找，也可设置 `DSH_BIN`。 | 使用 ACP 接收文本任务，可传本地文件路径。项目使用「完全访问」。 |
| **Cursor CLI**（`cursor-acp`） | 支持旧版 `cursor-agent` 和新版 Grok Build 的 `grok`。安装并登录后可通过 `PATH` 或常用安装目录自动发现，也可设置 `CURSOR_AGENT_BIN` 指定入口。 | 使用 ACP 在项目目录运行文本任务，支持流式回复和取消。CLI 提供会话加载能力时可续用已保存的话题会话。项目使用「完全访问」。 |

Bridge 优先使用指定入口，然后查找 `PATH` 和常见的用户安装目录，包括 npm、pnpm、WinGet 和 Homebrew 的命令目录。自定义安装可给上表对应的环境变量填写可执行文件的完整路径。Windows 支持 `.exe`、`.cmd`、`.bat` 和符合系统执行策略的 `.ps1` 入口。Agent 安装在 WSL 内时，在同一个 WSL 发行版中运行 Bridge。

注册时选择的默认 Agent 用于新建项目的预选和首次私聊建项目。新建群项目时也可以单独选择后端，已有项目按各自的配置执行。可在内嵌控制台的「后端 Agent」检查各后端的可用状态。

启动前会检查 Node.js 版本、运行平台和本机各 Agent 后端。新建机器人时，已检测到的后端会优先作为默认选项；`doctor` 会列出缺少的组件、当前默认后端、飞书配置和事件订阅状态。部分后端的账号或模型配置会在首次任务时进一步确认。

---

## 💬 使用

**个人任务**可在「机器人管理 → 个人任务」授权启用。群成员在任务单里真实 @ 所有者，或直接把任务单私聊给所有者，都能进入筛选。项目号、平台、更新点和验收标准均为必填。校验通过后使用该机器人的默认 Agent，以完全访问权限执行。未配置默认 Agent 时按 Codex → Claude → Harness 探测。结果由机器人私聊所有者。 [授权步骤和消息样例](docs/design/feishu-task-to-local-agent-flow.md)

### 私聊发任务或打开菜单

管理员私聊机器人，发送普通文本即可发起任务。首次发任务时，Bridge 自动创建一个名为 `私聊-<chatId>` 的本地项目，后续消息继续同一会话。要管理项目或查看用量，请私聊发送 `菜单` 或 `menu`。Codex 用量卡可查看限额和重置时间，个人统计需要 ChatGPT 登录。

### 新建项目群或绑定已有群

- **新建项目群**：私聊发 `菜单`，选择「新建项目」，填写项目名和已有目录，或留空让 Bridge 创建目录，随后选择 Agent 和会话类型。机器人会建群并邀请你加入。
- **已有群**：把机器人拉入群后，机器人管理员首次 @ 它发送任务时，支持只读档的默认后端可自动绑定为多话题项目。项目使用新建的本地目录，默认只读且关闭项目联网选项。要指定已有目录，或使用仅支持完全访问的后端，请用私聊收到的进群通知进入绑定表单。
- **多话题群**：在群主区 @ 机器人发任务，它会开一条话题。话题之间会话独立，可以并行。免 @ 开启后，可在话题中继续发消息。
- **单会话群**：整群共用一个会话。由 Bridge 新建的单会话群默认开启免 @，已有群绑定为单会话时默认需要 @。
- **卡片与命令**：运行卡片支持终止任务。群里的 `/help` 可查看当前后端支持的 `/model`、`/resume`、`/compact`、`/context` 等命令。`/goal` 的实际执行方式取决于后端。

### 把本机 Agent 接到飞书（☕ 咖啡一下）

在本机用 Claude Code / Codex 干活、要离开电脑时开启「咖啡一下」：本机 agent 需要**审批 / 提问 / 报告完成**时，推到你的飞书私聊，你在手机上点一下就让它继续；机器保持不睡（屏幕可关、CPU 照跑），回到电脑自动交还终端。

### 语音转文字

在内嵌 Web 控制台选择机器人 → **语音转文字**，或在飞书私聊菜单进入 **设置 → 语音转文字**。开启后可检查权限并用内置短音频测试。缺少权限时，按提示授权并发布应用，再点「重新检测」。

飞书语音识别支持 60 秒、20 MB 以内的语音。转写成功后，Agent 收到转写文字，回复卡片会保留一段可折叠的原文。识别不可用时，Bridge 会尽可能保留原语音附件。Windows 和 macOS 可直接解码 Ogg Opus。飞书免费版租户的限制见 [飞书 ASR 文档](https://open.feishu.cn/document/server-docs/ai/speech_to_text-v1/file_recognize?lang=zh-CN)。

---

## 🖥️ CLI 一览

日常可用 `start` 启动后台服务，再用 `web` 打开控制台。

```
feishu-codex-bridge run [--bot <名>]            前台运行启用的机器人，或只运行指定机器人
feishu-codex-bridge start                       安装并启动后台服务
feishu-codex-bridge status|logs|restart|stop    daemon 生命周期（logs -f 跟随日志）
feishu-codex-bridge update [--check]            更新到最新版（npm i -g）并自动重启 daemon
feishu-codex-bridge web [--port <端口>]          打开本机控制台，可为只读预览指定端口
feishu-codex-bridge bot init [名称]             选择默认 Agent 并扫码注册
feishu-codex-bridge bot list                    查看已注册机器人
feishu-codex-bridge bot use [名称...]           选择启动时同时连接的机器人
feishu-codex-bridge bot rm <名称>               移除机器人
feishu-codex-bridge doctor                      启动前自检：Node / Agent / 飞书机器人配置与事件订阅
```

使用 `bot use` 修改启用列表后，后台运行用 `feishu-codex-bridge restart` 生效，前台运行则重新执行 `run`。在网页扫码新建的机器人会自动启动长连接。`bot use` 接受多个名称，每个机器人使用各自的进程和工作状态。

> ⚠️ 后台服务必须**全局安装**（`npm i -g`），别用 npx —— 服务里硬编码了 CLI 路径，npx 临时缓存会被清理。前台 `run` 用 npx 没问题（单次进程）。

需要使用指定版本的 Codex 时，在 `start` 时设置 `CODEX_BIN`，服务会保存该路径并在重启后继续使用。已有服务需要重新生成配置；详见[指定后台 Codex、更新和取消覆盖](docs/configuration/codex-bin.md)。

---

## ⚙️ 配置与数据

Bridge 的本地状态位于 `~/.feishu-codex-bridge/`，包括机器人注册表、各机器人的配置和项目及会话记录、AES-256-GCM 加密的密钥库、日志与控制台 token。手动绑定的已有项目目录和 Agent 自己的会话存储位于各自的目录。

### 自定义空白项目目录（可选）

新建或绑定项目时把**文件夹路径留空**，默认会创建到 `~/.feishu-codex-bridge/projects/<项目名>`。自动创建的私聊项目和自动绑定的群也使用这个项目根目录。如需改到其他磁盘，可编辑对应机器人 `~/.feishu-codex-bridge/bots/<appId>/config.json`，在已有 `preferences` 中加入如下配置。

```json
{
  "preferences": {
    "projectsRootDir": "D:\\feishu-codex-projects"
  }
}
```

也支持 `~/code` 这类路径。请保留配置文件里的其他字段，修改后重启 Bridge。设置适用于之后自动创建的目录，已绑定的路径继续按项目记录使用。

如果有导出的权限清单，可以放在 `~/.feishu-codex-bridge/permission_list.json`，也可以用 `FEISHU_PERMISSION_LIST` 指定文件。初始化状态可以展示清单里缺少的权限，实际授权状态以飞书开放平台检测结果为准。

---

## ⚠️ 安全须知

飞书发起的任务按项目设置直接执行。**新注册机器人的私聊和通过菜单新建的项目默认完全访问并允许联网。** 已有群自动绑定使用只读权限，且只对支持只读档的默认后端开放。完全访问会让 Agent 以运行 Bridge 的系统用户权限读取和修改本机文件，只用于可信群和已授权的成员。

| 后端 | 项目权限与平台限制 |
| --- | --- |
| **Codex** | macOS 和原生 Windows 可用只读、读写和完全访问。Linux / WSL 上的 Bridge 会拒绝启动配置为只读或读写的 Codex 任务。 |
| **Claude Code** | 原生 Windows 仅支持完全访问。macOS、Linux / WSL 的只读和读写依赖 Claude SDK 的操作系统沙箱。沙箱无法启动时任务会失败。Claude 在沙箱档仍可能读取项目目录外的文件。 |
| **DeepSeek Harness、Cursor CLI** | 仅支持完全访问。 |

通过网页或终端扫码新建的机器人，默认仅扫码的所有者可调用 Agent。所有者可私聊机器人打开「菜单 → 项目列表 → 设置 → 响应白名单」授权本项目成员。名单成员需要在该群 @ 机器人才能发起任务。清空名单后，该项目恢复仅所有者可用。此前创建的机器人继续按原有授权配置运行。

可在飞书项目设置或内嵌 Web 控制台调整项目权限。请把带 token 的控制台链接作为凭据保管。

---

## 🌐 Web 控制台

| 入口 | 用途 |
| --- | --- |
| **内嵌控制台**，`feishu-codex-bridge web` | 日常管理。扫码注册、查看接入检测、管理机器人和项目、浏览项目会话、查看实时日志，以及启停、重启和更新后台服务。 |
| **独立 Vue 管理后台**，`npm run dev:all` | 源码开发入口。可管理机器人、查看默认 Agent 和初始化状态、查看在线状态，以及读取当天日志尾部。会话页和系统配置页目前是占位，概览的会话和消息统计也待接入。 |

Bridge 的内嵌控制台只绑定 `127.0.0.1`。后台服务运行时优先使用 `51847`，端口被占用则使用临时端口。后台未运行时，`web` 提供只读预览，默认使用临时端口，可从页面启动后台服务。控制台 token 保存在本地 `web-token` 文件中，通常在服务重启后继续有效。首次打开带 token 的链接时，浏览器会换取用于后续请求的 Cookie。

---

## 源码运行与开发

在当前仓库根目录执行以下命令。

```bash
npm ci      # 安装锁定依赖，prepare 会安装前端依赖并构建 Bridge
npm start   # 前台运行当前源码构建产物
```

首次在交互式终端运行时按提示选择 Agent 并扫码。Bridge 开始运行后，另开终端执行 `node bin/feishu-codex-bridge.mjs web` 可打开该进程的内嵌控制台。修改后端或内嵌界面源码后，重新执行 `npm run build` 再启动。

开发独立 Vue 管理后台时，保持默认端口 `51847` 的 Bridge 运行，并在另一个终端执行 `npm run dev:all`。脚本会复用已运行的 Bridge、启动默认使用 `http://localhost:3000` 的 Vite 开发服务器，并打开带授权的页面。Vite 将 `/api` 请求代理到本机 Bridge。

```bash
npm run typecheck                    # 后端类型检查
npm --prefix frontend run typecheck  # 独立前端类型检查
npm run build                        # 构建内嵌控制台和 Bridge，输出到 dist/
npm run build:web                    # 构建独立前端，输出到 frontend/dist/
npm test                             # Vitest
```

`npm run build:web` 生成静态前端资源。运行时需要通过同源 `/api` 访问 Bridge，开发模式下的代理由 Vite 提供。架构背景见 [Bridge 设计](docs/design/feishu-codex-bridge-design.md) 和 [实施计划](docs/design/implementation-plan.md)。

每个 PR 自动在 **macOS / Windows / Linux × Node 20 / 22 / 24** 上检查类型、构建并运行测试。Node 24 任务还执行隔离的系统服务启动测试；不需要飞书凭据或模型账号。测试覆盖范围、虚拟机验收步骤及本地运行方式见 [跨平台验证指南](docs/testing/cross-platform-ci.md)。

---

## 💬 文档 & 交流

- 🌐 **官网**：<https://vonvon.bot>
- 🎀 **图文介绍**：<https://my.feishu.cn/docx/AFKNdf4QaooL5OxSR8bc5H7vn7b> —— 配大量截图，讲清它在飞书里长什么样、怎么用。
- 📖 **命令手册**：<https://my.feishu.cn/wiki/PZ23wGr7JiKK5RkIG4rcZXzGn5g> —— 各场景可用命令速查。
- 🐛 **反馈 / 贡献**：<https://github.com/modelzen/feishu-codex-bridge/issues>
- 👥 **交流群**：扫码加入「Vonvon 灵感研究所」👇

<p align="center"><img src="docs/assets/vonvon-group-qr.png" alt="Vonvon 灵感研究所 群二维码" width="300"></p>

---

## 📄 License

[MIT](LICENSE) © modelzen
