import request, { type BridgeRequestConfig } from './request'
import type {
  LoginRequest,
  Session,
  AdminBot,
  AdminSetupStatus,
  AdminBackendCatalog,
  BotMutationResult,
} from '@/types'

export interface LoginPayload {
  username: string
  password: string
}

export interface LoginResult {
  token: string
  username: string
  roles: string[]
}

export interface Paginated<T> {
  list: T[]
  total: number
}

/** 登录（模拟，后端无此接口） */
export async function login(_data: LoginRequest): Promise<LoginResult> {
  return { token: 'mock', username: 'admin', roles: ['admin'] }
}

/** 获取聚合状态（bots + projects）*/
export async function getState() {
  const res = await request.get('/state')
  return res.data as { version: string; generatedAt: number; bots: AdminBot[] }
}

/** 获取会话列表（模拟，后端无此接口） */
export async function getSessions(_page = 1, _pageSize = 20): Promise<Paginated<Session>> {
  return { list: [], total: 0 }
}

/** 读取 Bridge 当日真实日志尾部。 */
export async function getLogs(): Promise<string> {
  return (await request.get<string>('/logs', { responseType: 'text' })).data
}

export async function exportLogs(): Promise<string> {
  const { data } = await request.post<{ path: string }>('/logs/export', {}, { timeout: 0 })
  return data.path
}

/** 获取全部机器人列表 */
export async function listBots(options?: Pick<BridgeRequestConfig, 'signal' | 'silent'>): Promise<AdminBot[]> {
  const res = await request.get('/state', options)
  return (res.data as { bots: AdminBot[] }).bots
}

/** 获取机器人初始化状态 */
export async function getSetupStatus(appId: string, signal?: AbortSignal): Promise<AdminSetupStatus> {
  const res = await request.get(`/bots/${encodeURIComponent(appId)}/setup-status`, { signal })
  return res.data as AdminSetupStatus
}

/** 启用/禁用机器人 */
export async function setBotEnabled(appId: string, enabled: boolean): Promise<BotMutationResult> {
  const res = await request.patch(`/bots/${encodeURIComponent(appId)}`, { enabled })
  return res.data as BotMutationResult
}

/** 删除机器人 */
export async function deleteBot(appId: string): Promise<BotMutationResult> {
  const res = await request.delete(`/bots/${encodeURIComponent(appId)}`)
  return res.data as BotMutationResult
}

/** 获取后端 catalog（AI Agent 后端列表） */
export async function listBackends(): Promise<AdminBackendCatalog> {
  const res = await request.get('/backends')
  return res.data as AdminBackendCatalog
}

/** Wait for the Bridge's on-demand installer to finish. */
export async function installBackend(id: string, signal: AbortSignal): Promise<void> {
  const base = (request.defaults.baseURL ?? '/api').replace(/\/$/, '')
  const token = localStorage.getItem('token')
  const response = await fetch(`${base}/backends/${encodeURIComponent(id)}/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: '{}',
    signal,
  })
  if (!response.ok || !response.body) throw new Error(`无法打开安装连接（HTTP ${response.status}）`)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) throw new Error('安装连接已断开，请刷新检查安装状态。')
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split('\n\n')
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        if (!frame.startsWith('data: ')) continue
        const event = JSON.parse(frame.slice(6)) as { type: string; message?: string }
        if (event.type === 'done') return
        if (event.type === 'error') throw new Error(event.message?.trim() || '安装失败，请查看 Bridge 日志。')
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/**
 * 扫码注册机器人（SSE）
 * @param defaultProjectBackend 默认 Agent 后端 id
 * @param onEvent 接收 SSE 事件: qr / status / done / error
 * @returns abort 控制器
 */
export function registerBotByQr(
  defaultProjectBackend?: string,
  onEvent?: (event: string, data: unknown) => void,
): AbortController {
  const abort = new AbortController()
  const url = new URL('/api/bots/register-qr/stream', window.location.origin)
  if (defaultProjectBackend) url.searchParams.set('defaultProjectBackend', defaultProjectBackend)

  const es = new EventSource(url.toString())

  es.addEventListener('qr', (e: MessageEvent) => onEvent?.('qr', JSON.parse((e as MessageEvent).data)))
  es.addEventListener('status', (e: MessageEvent) => onEvent?.('status', JSON.parse((e as MessageEvent).data)))
  es.addEventListener('done', (e: MessageEvent) => {
    onEvent?.('done', JSON.parse((e as MessageEvent).data))
    es.close()
  })
  es.addEventListener('error', (event) => {
    const data = (event as MessageEvent).data
    es.close()
    onEvent?.('error', data ? JSON.parse(data) : { message: '扫码连接失败，请检查 Bridge 状态或重新打开授权链接。' })
  })
  abort.signal.addEventListener('abort', () => es.close(), { once: true })

  return abort
}
