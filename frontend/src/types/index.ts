/** API 响应基础结构 */
export interface ApiResponse<T = unknown> {
  code: number
  message: string
  data: T
}

/** 登录请求 */
export interface LoginRequest {
  username: string
  password: string
}

/** 登录响应 */
export interface LoginResponse {
  token: string
  username: string
  roles: string[]
}

/** 系统概览统计 */
export interface DashboardStats {
  totalSessions: number
  activeSessions: number
  totalMessages: number
  todayMessages: number
  feishuBotStatus: 'online' | 'offline'
  codexStatus: 'online' | 'offline'
}

/** 会话信息 */
export interface Session {
  id: string
  title: string
  status: 'active' | 'idle' | 'completed' | 'error'
  createdAt: string
  updatedAt: string
  messageCount: number
  agentType: 'claude' | 'codex'
}

/** 日志条目 */
export interface LogEntry {
  id: string
  timestamp: string
  level: 'info' | 'warn' | 'error' | 'debug'
  module: string
  message: string
}

/** 飞书配置 */
export interface FeishuConfig {
  appId: string
  appSecret: string
  encryptionKey: string
  verificationToken: string
  botName: string
}

/** Codex 配置 */
export interface CodexConfig {
  apiKey: string
  model: string
  maxTokens: number
  temperature: number
}

/** 系统配置 */
export interface SystemConfig {
  feishu: FeishuConfig
  codex: CodexConfig
  general: {
    adminUsername: string
    adminPassword: string
    logLevel: string
    maxLogDays: number
  }
}

// ── 机器人管理 ──────────────────────────────────────────────

/** 已注册机器人 */
export interface AdminBot {
  name: string
  appId: string
  tenant: 'feishu' | 'lark'
  botName?: string
  defaultAgentName?: string
  modelName?: string
  active: boolean
  current: boolean
  running: boolean
  pid?: number
  startedAt?: number
  connection?: string
}

/** 机器人初始化 checklist */
export interface AdminSetupStatus {
  appId: string
  tenant: 'feishu' | 'lark'
  botName?: string
  credentials: { ok: boolean; reason?: string }
  connection: { running: boolean; connection?: string }
  event: { state: string; reason?: string; missingRequired?: string[] }
  scopes: {
    missingRequired?: string[]
    grantUrl: string
    imported?: { state: 'loaded' | 'invalid'; tenantCount?: number; userCount?: number; missingTenantScopes?: string[] }
  }
  eventConfigUrl: string
}

/** 机器人操作结果 */
export type BotMutationResult = { ok: true } | { ok: false; reason: string }

/** 后端 catalog 条目 */
export interface AdminBackendCatalogEntry {
  id: string
  displayName: string
  blurb?: string
  access: string
  depKind: string
  depState: 'installed' | 'not-installed' | 'external-missing'
  installable: boolean
  approxSizeMB?: number
  version: string | null
  installedVersion: string | null
  canUninstall: boolean
  hint?: string
  isDefault: boolean
}

/** 后端 catalog */
export interface AdminBackendCatalog {
  defaultBackend: string
  entries: AdminBackendCatalogEntry[]
}
