# 飞书 Codex 管理后台

基于 Vue 3 + TypeScript + Vite + Element Plus 构建的管理控制台。

## 技术栈

- **Vue 3** - 渐进式 JavaScript 框架（Composition API）
- **TypeScript** - 类型安全的 JavaScript 超集
- **Vite 6** - 下一代前端构建工具
- **Element Plus** - 基于 Vue 3 的组件库
- **Vue Router 4** - 官方路由管理器
- **Pinia** - 官方状态管理库
- **Axios** - HTTP 客户端

## 项目结构

```
frontend/
├── public/              # 静态资源
├── src/
│   ├── api/             # API 请求层
│   │   ├── index.ts     # API 函数定义
│   │   └── request.ts   # Axios 封装
│   ├── layouts/         # 布局组件
│   │   └── MainLayout.vue
│   ├── router/          # 路由配置
│   │   └── index.ts
│   ├── stores/          # Pinia 状态管理
│   │   └── auth.ts
│   ├── types/           # TypeScript 类型定义
│   │   └── index.ts
│   ├── views/           # 页面组件
│   │   ├── LoginView.vue       # 登录页
│   │   ├── DashboardView.vue   # 概览页
│   │   ├── SessionsView.vue    # 会话管理
│   │   ├── LogsView.vue        # 日志查看
│   │   └── ConfigView.vue      # 系统配置
│   ├── App.vue          # 根组件
│   ├── main.ts          # 入口文件
│   └── env.d.ts         # 类型声明
├── index.html
├── vite.config.ts
├── tsconfig.json
└── package.json
```

## 功能模块

| 模块 | 说明 |
|------|------|
| 登录页 | 用户名/密码登录，Token 存储 |
| 概览 | 系统统计、服务状态、最近会话 |
| 会话管理 | 会话列表、状态筛选、分页 |
| 日志查看 | 日志列表、级别筛选、详情查看 |
| 系统配置 | 通用设置、飞书配置、Codex 配置 |

## 开发

```bash
# 安装依赖
npm install

# 启动开发服务器 (http://localhost:3000)
npm run dev

# 类型检查
npm run typecheck

# 生产构建
npm run build

# 预览生产构建
npm run preview
```

## 构建

从项目根目录构建：

```bash
cd ..
npm run build:web
```

## API 代理

开发模式下，`/api` 请求自动代理到后端 `http://localhost:3001`。
可在 `vite.config.ts` 中修改代理配置。
