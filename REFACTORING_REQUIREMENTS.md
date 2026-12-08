# 飞书 Codex Bridge 管理后台重构需求文档

## 一、项目背景

### 1.1 原始方案

飞书 Codex Bridge 是一个 Node.js/TypeScript CLI 项目，用于将飞书/Lark 消息机器人对接 OpenAI Codex、Anthropic Claude 等 AI Agent。

**原始管理界面：**
- 后端内置 Web 控制台（`http://localhost:51847`），由 Vue 3 + GSAP 构建
- 需要 token 认证（启动时随机生成），通过 `?token=xxx` 打开
- 功能聚焦于单 bot 管理：项目配置、后端切换、权限设置、事件诊断
- 不支持多 bot 管理、扫码注册、Agent 后端选择

**问题：**
1. **Token 壁垒**：每次启动生成新 token，URL 带 token 不安全，旧 cookie 导致 401
2. **功能局限**：无法添加多个机器人，无法选择不同 Agent 后端（Codex/Claude/Harness）
3. **体验割裂**：管理控制台与 CLI 混在一起，前端代码嵌入后端，无法独立迭代
4. **无独立前端**：没有独立的管理页面，功能入口少

### 1.2 目标方案

构建独立的前端管理后台，技术栈：**Vue 3 + TypeScript + Vite + Element Plus**

**目标：**
- 独立于后端运行，可单独开发、构建、部署
- 支持多机器人管理（添加/启用/禁用/删除）
- 支持扫码注册新机器人（对接飞书开放平台）
- 支持选择不同 Agent 后端（Codex / Claude / DeepSeek Harness）
- 提供概览仪表盘、会话管理、日志查看等管理功能

---

## 二、技术栈选型

| 组件 | 选型 | 理由 |
|------|------|------|
| 框架 | Vue 3.5 + Composition API | 成熟生态，TS 支持好 |
| 构建 | Vite 6 | 快速 HMR，ESM 原生支持 |
| 语言 | TypeScript 5.7 | 类型安全，与后端统一 |
| UI 库 | Element Plus 2.9 | 中文文档，组件丰富，企业级 |
| 路由 | Vue Router 4 | 官方路由，代码分割 |
| 状态 | Pinia 2 | 官方状态管理，TS 友好 |
| HTTP | Axios 1.7 | 拦截器，类型定义完善 |

---

## 三、功能需求

### 3.1 页面结构

| 页面 | 路由 | 说明 |
|------|------|------|
| 概览仪表盘 | `/dashboard` | 系统统计、服务状态、最近会话 |
| 会话管理 | `/sessions` | 会话列表、状态筛选、分页 |
| 机器人管理 | `/bots` | 添加/启用/禁用/删除机器人、扫码注册 |
| 日志查看 | `/logs` | 日志列表、级别筛选、详情弹窗 |
| 系统配置 | `/config` | 通用设置、飞书配置、Agent 配置 |

### 3.2 核心功能

#### 3.2.1 机器人管理（新增）

**功能清单：**
- [x] 显示已注册机器人列表（名称、App ID、租户、运行状态、连接状态）
- [x] 添加新机器人（扫码注册流程）
  - 选择默认 Agent 后端（Codex / Claude / DeepSeek Harness）
  - 展示飞书扫码二维码
  - SSE 推送注册进度（二维码/状态/完成/错误）
  - 注册成功后自动跳转初始化状态页
- [x] 启用/禁用机器人（开关切换，重启后生效）
- [x] 删除机器人（二次确认，保护唯一 bot 和运行中会话）
- [x] 初始化状态检查（密钥/连接/事件/权限四步向导）
  - 密钥有效性验证
  - 长连接状态
  - 事件订阅诊断（三态：已订阅/未添加/未发布）
  - 缺失权限清单 + 一键授权深链

#### 3.2.2 概览仪表盘

**功能清单：**
- [x] 统计卡片（总会话数、活跃会话、总消息数、今日消息）
- [x] 服务状态（飞书 Bot 在线/离线、Agent 服务在线/离线）
- [x] 最近会话列表（标题、状态标签、跳转链接）

#### 3.2.3 会话管理

**功能清单：**
- [x] 会话列表表格（ID、标题、Agent 类型、状态、消息数、时间）
- [x] 状态筛选（全部/活跃/空闲/已完成/错误）
- [x] 分页（每页 10/20/50 条）

#### 3.2.4 日志查看

**功能清单：**
- [x] 日志列表（时间、级别、模块、消息）
- [x] 级别筛选（INFO/WARN/ERROR/DEBUG）
- [x] 详情弹窗（完整日志信息）
- [x] 清空确认（二次确认）

#### 3.2.5 系统配置

**功能清单：**
- [x] 通用设置（管理员用户名/密码、日志级别、保留天数）
- [x] 飞书配置（App ID、App Secret、加密密钥、验证令牌、Bot 名称）
- [x] Agent 配置（API Key、Model、Max Tokens、Temperature）

### 3.3 认证与权限

| 需求 | 实现 |
|------|------|
| 登录页 | 开发阶段跳过，直接访问（无后端认证接口） |
| Token 认证 | 本地 loopback（127.0.0.1）跳过 token 验证 |
| 远程访问 | 保留 token 验证机制（生产环境启用） |

### 3.4 布局设计

```
┌─────────────────────────────────────────────┐
│  Logo    首页 / 概览              Admin ▼    │  Header
├─────────┬───────────────────────────────────┤
│         │                                   │
│ 📊 概览  │    页面内容区域                    │  Main
│ 💬 会话  │                                   │
│ 🤖 机器人│                                   │
│ 📝 日志  │                                   │
│ ⚙️ 配置  │                                   │
│         │                                   │
└─────────┴───────────────────────────────────┘
```

---

## 四、API 对接

### 4.1 后端已有 API

| 方法 | 路径 | 说明 | 前端对接 |
|------|------|------|---------|
| GET | `/api/state` | 聚合快照（bots + projects） | ✅ 概览页 |
| GET | `/api/bots` | 列出所有已注册机器人 | ✅ 机器人管理 |
| GET | `/api/bots/:id/setup-status` | 初始化 checklist | ✅ 机器人管理 |
| POST | `/api/bots/register-qr/stream` | 扫码注册 SSE | ✅ 机器人管理 |
| PATCH | `/api/bots/:id` | 启用/禁用机器人 | ✅ 机器人管理 |
| DELETE | `/api/bots/:id` | 删除机器人 | ✅ 机器人管理 |
| GET | `/api/backends` | 后端 catalog | ✅ 机器人管理 |
| GET | `/api/logs` | 文件日志尾部（纯文本） | ⚠️ 仅 mock |

### 4.2 缺失 API（Mock 数据替代）

| 功能 | 期望 API | 当前状态 |
|------|---------|---------|
| 登录认证 | `POST /api/auth/login` | Mock |
| 系统概览 | `GET /api/dashboard/stats` | Mock |
| 会话列表 | `GET /api/sessions` | Mock |
| 日志列表 | `GET /api/logs`（JSON） | Mock（后端返回纯文本） |
| 系统配置 | `GET/PUT /api/config` | Mock |
| 服务状态 | `GET /api/status` | Mock |

### 4.3 Agent 后端 Catalog

| ID | 名称 | 接入方式 | 安装方式 |
|----|------|---------|---------|
| `codex-appserver` | Codex | app-server | external-cli（全局安装） |
| `dsh-acp` | DeepSeek Harness | acp | external-cli（全局安装） |
| `claude-agent` | Claude | sdk | npm-ondemand（按需下载） |

---

## 五、项目结构

```
feishu-codex-bridge-main/
├── package.json              # 父项目（CLI + 后端）
├── src/                      # 后端源码
│   ├── web/server.ts         # Web 服务器（含 token 鉴权）
│   ├── admin/service.ts      # 管理面 Service 层
│   ├── bot/register-bot.ts   # 机器人注册
│   ├── bot/wizard.ts         # 扫码注册向导
│   └── agent/catalog.ts      # Agent 后端目录
│
└── frontend/                 # Vue 3 管理后台（新增）
    ├── package.json
    ├── vite.config.ts        # Vite 配置 + API 代理
    ├── tsconfig.json
    ├── index.html
    ├── src/
    │   ├── main.ts           # 入口（Element Plus + 中文）
    │   ├── App.vue
    │   ├── api/
    │   │   ├── index.ts      # API 函数定义
    │   │   └── request.ts    # Axios 封装 + 拦截器
    │   ├── layouts/
    │   │   └── MainLayout.vue
    │   ├── router/
    │   │   └── index.ts
    │   ├── stores/
    │   │   └── auth.ts
    │   ├── types/
    │   │   └── index.ts
    │   ├── views/
    │   │   ├── DashboardView.vue
    │   │   ├── SessionsView.vue
    │   │   ├── BotsView.vue
    │   │   ├── LogsView.vue
    │   │   └── ConfigView.vue
    │   ├── auto-imports.d.ts
    │   ├── components.d.ts
    │   └── env.d.ts
    └── dist/                 # 生产构建输出
```

---

## 六、关键决策记录

### 6.1 端口配置

| 服务 | 端口 | 说明 |
|------|------|------|
| 前端开发 | 3000 | Vite dev server |
| 后端 Web | 51847 | 后端内置 Web 控制台 |
| 代理 | `/api` → 51847 | Vite proxy 转发 |

### 6.2 Token 策略

- **开发环境**：loopback 请求（127.0.0.1）跳过 token 验证
- **生产环境**：保留 token 验证，通过 `?token=xxx` 或 Bearer token 认证
- **前端登录**：开发阶段跳过登录页，直接访问（无后端认证接口）

### 6.3 前后端关系

- **独立构建**：前端可独立 `npm run build` 输出静态文件
- **独立开发**：前端 `npm run dev` 自动代理 API 到后端
- **父项目集成**：`npm run build:web` 从父项目构建前端

---

## 七、开发指南

### 7.1 启动流程

```bash
# 终端 1：启动后端（含 Web 控制台）
cd feishu-codex-bridge-main
npm run start

# 终端 2：启动前端开发服务器
cd frontend
npm run dev

# 打开浏览器
# http://localhost:3000    → 前端管理页面
# http://localhost:51847   → 后端自带控制台
```

### 7.2 构建命令

```bash
# 仅构建前端
cd frontend && npm run build

# 从父项目构建前端
npm run build:web

# 前端开发预览
cd frontend && npm run preview
```

### 7.3 添加新机器人

1. 打开前端 → 机器人管理 → 添加机器人
2. 选择默认 Agent 后端（Codex / Claude / DeepSeek Harness）
3. 用飞书 App 扫码创建应用
4. 后端自动验证密钥、写入配置
5. 检查初始化状态（密钥/连接/事件/权限）
6. 配置事件订阅 → 发布应用版本 → 完成

---

## 八、待办事项

### P0 - 高优先级

- [ ] 对接真实登录认证接口
- [ ] 对接 `/api/dashboard/stats` 真实统计数据
- [ ] 对接 `/api/sessions` 真实会话数据
- [ ] 对接 `/api/logs` JSON 格式日志接口

### P1 - 中优先级

- [ ] 添加后端 API 类型自动生成（从后端 TypeScript 类型）
- [ ] 添加 WebSocket 实时日志推送
- [ ] 添加多 bot 并发会话管理
- [ ] 添加 Agent 后端按需安装（npm-ondemand）

### P2 - 低优先级

- [ ] 国际化（i18n）支持
- [ ] 深色主题切换
- [ ] 移动端响应式适配
- [ ] 操作审计日志

---

## 九、版本信息

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.6.15 | 2026-12-04 | 初始重构：Vue 3 + TS + Vite + Element Plus |
| | | - 5 个管理页面 |
| | | - 机器人管理（扫码注册/启用/删除） |
| | | - 本地 loopback 跳过 token 验证 |
| | | - 对接后端真实 API（state/bots/backends） |
| | | - 缺失 API 使用 Mock 数据 |
