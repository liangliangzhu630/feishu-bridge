<template>
  <div class="bots-view">
    <el-card shadow="never">
      <template #header>
        <div class="card-header">
          <span>机器人管理</span>
          <el-button type="primary" @click="showRegisterDialog = true">
            <el-icon><Plus /></el-icon>
            添加机器人
          </el-button>
        </div>
      </template>

      <el-alert v-if="statusUnavailable" type="warning" :closable="false" title="暂时无法获取机器人状态，正在重试" />
      <el-table :data="bots" v-loading="loading" stripe row-key="appId">
        <el-table-column prop="name" label="名称" min-width="150">
          <template #default="{ row }">
            <div class="bot-name">
              {{ row.name }}
              <el-tag v-if="row.current" type="primary" size="small" style="margin-left: 4px">当前</el-tag>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="defaultAgentName" label="默认 Agent" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.defaultAgentName || '—' }}</template>
        </el-table-column>
        <el-table-column prop="modelName" label="当前模型" min-width="170" show-overflow-tooltip>
          <template #header>
            <el-tooltip content="显示默认 Agent 最近会话的模型。Claude 暂无会话模型时显示本机配置，Harness 显示本机配置。" placement="top">
              <span>当前模型</span>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <span v-if="row.modelName">{{ row.modelName }}</span>
            <span v-else class="text-gray">—</span>
          </template>
        </el-table-column>
        <el-table-column prop="appId" label="App ID" width="180" show-overflow-tooltip />
        <el-table-column label="租户" width="80" align="center">
          <template #default="{ row }">
            <el-tag size="small">{{ row.tenant === 'lark' ? 'Lark' : '飞书' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100" align="center">
          <template #default="{ row }">
            <el-tag :type="row.running ? 'success' : 'info'" size="small">
              {{ row.running ? '运行中' : '未运行' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="活跃" width="80" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="row.active"
              @change="(val: string | number | boolean) => toggleEnabled(row.appId, val as boolean)"
            />
          </template>
        </el-table-column>
        <el-table-column label="连接" width="100" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.connection" size="small" :type="row.connection === 'connected' ? 'success' : 'warning'">
              {{ row.connection }}
            </el-tag>
            <span v-else class="text-gray">—</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="235" fixed="right">
          <template #default="{ row }">
            <el-button text type="primary" size="small" @click="showSetupStatus(row as AdminBot)">
              初始化
            </el-button>
            <el-button text type="danger" size="small" @click="handleDelete(row as AdminBot)">
              删除
            </el-button>
            <el-button text type="primary" size="small" @click="personalId = row.appId">个人任务</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && !statusUnavailable && bots.length === 0" description="暂无机器人，点击「添加机器人」开始">
        <el-button type="primary" @click="showRegisterDialog = true">添加第一个机器人</el-button>
      </el-empty>
    </el-card>

    <PersonalTasks v-if="personalId" :key="personalId" :app-id="personalId" :token="consoleToken()" @close="personalId = ''" />
    <!-- 添加机器人对话框 -->
    <el-dialog v-model="showRegisterDialog" title="添加机器人" width="560px" :close-on-click-modal="false" align-center @close="resetRegister">
      <div v-if="!qrData" class="register-step-1">
        <p class="section-label">选择默认 Agent 后端</p>
        <p>新建机器人下的私聊和新建项目默认完全访问、允许联网。已有项目按各自的设置执行。</p>
        <div class="backend-cards">
          <div
            v-for="be in backends"
            :key="be.id"
            class="backend-card"
            :class="{ active: selectedBackend === be.id }"
            @click="selectedBackend = be.id"
          >
            <div class="backend-card-header">
              <span class="backend-card-name">{{ be.displayName }}</span>
              <el-tag v-if="be.isDefault" size="small" type="primary">默认</el-tag>
              <el-tag v-if="be.depState === 'installed'" size="small" type="success">已检测</el-tag>
              <el-tag v-else-if="be.installable" size="small" type="warning">需下载</el-tag>
              <el-tag v-else size="small" type="info">需安装</el-tag>
              <el-radio :model-value="be.id" :value="be.id" class="backend-radio" />
            </div>
            <p class="backend-card-desc">{{ be.blurb }}</p>
            <p v-if="be.hint" class="backend-card-hint">{{ be.hint }}</p>
            <el-button
              v-if="be.installable"
              type="primary"
              size="small"
              class="mt-2"
              :loading="installingBackend === be.id"
              :disabled="!!installingBackend && installingBackend !== be.id"
              @click.stop="downloadBackend(be)"
            >{{ installingBackend === be.id ? '下载中' : be.access === 'sdk' ? '下载 SDK' : '下载' }}</el-button>
          </div>
        </div>
      </div>

      <div v-else class="register-step-2">
        <p class="qr-tip">请使用飞书 App 扫描下方二维码</p>
        <div class="qr-container">
          <qrcode-vue :value="qrData.qrUrl" :size="220" level="H" />
        </div>
        <p v-if="qrData.expireIn" class="qr-expire">
          二维码有效期 {{ Math.round(qrData.expireIn / 60) }} 分钟
        </p>
        <el-progress
          v-if="qrStatus"
          :text-inside="true"
          :stroke-width="20"
          :percentage="qrStatus === 'polling' ? 30 : qrStatus === 'slow_down' ? 60 : 100"
          :status="qrStatus === 'slow_down' ? 'warning' : 'success'"
          style="margin-top: 12px"
        />
      </div>

      <template #footer>
        <el-button v-if="!qrData" type="primary" @click="startRegister" :loading="registering">
          开始扫码
        </el-button>
        <el-button v-else @click="cancelRegister">取消</el-button>
      </template>
    </el-dialog>

    <!-- 初始化状态对话框 -->
    <el-dialog v-model="showSetupDialog" title="初始化状态" width="600px" @close="showSetupDialog = false">
      <div v-if="setupStatus">
        <el-steps :active="getSetupStep(setupStatus)" finish-status="success" simple style="margin-bottom: 24px">
          <el-step title="密钥" />
          <el-step title="连接" />
          <el-step title="事件" />
          <el-step title="权限" />
        </el-steps>

        <el-descriptions :column="1" border>
          <el-descriptions-item label="App ID">{{ setupStatus.appId }}</el-descriptions-item>
          <el-descriptions-item label="Bot 名称">{{ setupStatus.botName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="密钥">
            <el-tag :type="setupStatus.credentials.ok ? 'success' : 'danger'" size="small">
              {{ setupStatus.credentials.ok ? '有效' : '无效' }}
            </el-tag>
            <span v-if="!setupStatus.credentials.ok" class="text-error">{{ setupStatus.credentials.reason }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="长连接">
            <el-tag :type="setupStatus.connection.running ? 'success' : 'info'" size="small">
              {{ setupStatus.connection.running ? '运行中' : '未运行' }}
            </el-tag>
            <span v-if="setupStatus.connection.connection" class="text-gray ml-2">
              {{ setupStatus.connection.connection }}
            </span>
          </el-descriptions-item>
          <el-descriptions-item label="事件订阅">
            <el-tag :type="setupStatus.event.state === 'ok' ? 'success' : setupStatus.event.state === 'unpublished' ? 'warning' : 'info'" size="small">
              {{ eventStateLabel(setupStatus.event.state) }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="缺失权限" v-if="setupStatus.scopes.missingRequired?.length">
            <div v-for="s in setupStatus.scopes.missingRequired" :key="s" class="scope-item">
              {{ s }}
            </div>
            <el-button text type="primary" size="small" :icon="Link" @click="openUrl(setupStatus.scopes.grantUrl)">
              一键授权
            </el-button>
          </el-descriptions-item>
          <el-descriptions-item v-if="setupStatus.scopes.imported" label="本地权限清单">
            <template v-if="setupStatus.scopes.imported.state === 'loaded'">
              应用身份 {{ setupStatus.scopes.imported.tenantCount }} 项，用户身份 {{ setupStatus.scopes.imported.userCount }} 项
              <div v-if="setupStatus.scopes.imported.missingTenantScopes?.length">
                清单缺少 {{ setupStatus.scopes.imported.missingTenantScopes.length }} 项 Bridge 所需的应用身份权限
                <details>
                  <summary>查看权限标识</summary>
                  <div v-for="scope in setupStatus.scopes.imported.missingTenantScopes" :key="scope">{{ scope }}</div>
                </details>
              </div>
              <div>授权状态以飞书开放平台的检测结果为准。</div>
            </template>
            <span v-else>无法读取清单，请检查 permission_list.json 的格式。</span>
          </el-descriptions-item>
        </el-descriptions>

        <el-button type="primary" text class="mt-2" :icon="Link" @click="openUrl(setupStatus.eventConfigUrl)">
          事件配置 → 飞书开放平台
        </el-button>
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, watch, onMounted, onUnmounted } from 'vue'
import PersonalTasks from '../components/PersonalTasks.vue'
const personalId = ref('')
const consoleToken = () => localStorage.getItem('token') || undefined
import {
  listBots,
  getSetupStatus,
  setBotEnabled,
  deleteBot,
  listBackends,
  installBackend,
  registerBotByQr,
} from '@/api'
import type { AdminBot, AdminSetupStatus, AdminBackendCatalogEntry } from '@/types'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Link } from '@element-plus/icons-vue'
import QrcodeVue from 'qrcode.vue'

const bots = ref<AdminBot[]>([])
const loading = ref(false)
const statusUnavailable = ref(false)
let mounted = false
let botsRequest: AbortController | undefined
let botsRefresh: ReturnType<typeof setTimeout> | undefined
const backends = ref<AdminBackendCatalogEntry[]>([])
const installingBackend = ref('')
let installAbort: AbortController | undefined

// 注册对话框
const showRegisterDialog = ref(false)
const registering = ref(false)
const selectedBackend = ref('')
const qrData = ref<{ qrUrl: string; expireIn: number } | null>(null)
const qrStatus = ref<string | null>(null)
let registerAbort: AbortController | null = null

// 初始化状态对话框
const showSetupDialog = ref(false)
const setupBot = shallowRef<AdminBot | null>(null)
const setupStatus = ref<AdminSetupStatus | null>(null)

function eventStateLabel(state: string): string {
  const map: Record<string, string> = {
    ok: '已订阅',
    missing: '未添加',
    unpublished: '未发布',
    unchecked: '未检查',
  }
  return map[state] || state
}

function getSetupStep(status: AdminSetupStatus): number {
  let step = 0
  if (status.credentials.ok) step++
  if (status.connection.connection === 'connected') step++
  if (status.event.state === 'ok') step++
  if (!status.scopes.missingRequired?.length) step++
  return step
}

function openUrl(url: string) {
  window.open(url, '_blank')
}

// A manual refresh supersedes any pending poll. Schedule the next poll only
// after the current request settles so slow status reads cannot pile up.
async function loadBots(background = false) {
  if (!mounted) return
  clearTimeout(botsRefresh)
  botsRequest?.abort()
  const controller = new AbortController()
  botsRequest = controller
  const { signal } = controller
  loading.value = !background
  try {
    const snapshot = await listBots({ signal, silent: background })
    if (signal.aborted) return
    bots.value = snapshot
    statusUnavailable.value = false
  } catch {
    if (!signal.aborted) statusUnavailable.value = true
  } finally {
    if (!signal.aborted) {
      loading.value = false
      botsRefresh = setTimeout(() => void loadBots(true), 5000)
    }
  }
}

// 加载后端 catalog
async function loadBackends() {
  try {
    const res = await listBackends()
    backends.value = res.entries
    if (backends.value.length > 0 && !backends.value.some(be => be.id === selectedBackend.value)) {
      selectedBackend.value = res.defaultBackend || backends.value.find(be => be.isDefault)?.id || backends.value[0].id
    }
  } catch {
    // Default
    backends.value = [
      { id: 'codex-appserver', displayName: 'AI Server', blurb: '能力最全（goal/steer/compact/resume + 真沙箱只读档）', access: 'app-server', depKind: 'external-cli', depState: 'installed', installable: false, version: '1.0.0', installedVersion: null, canUninstall: false, isDefault: true } as AdminBackendCatalogEntry,
      { id: 'dsh-acp', displayName: 'DeepSeek Harness', blurb: '使用本地 Harness 默认模型，仅支持完全访问的可信项目', access: 'acp', depKind: 'external-cli', depState: 'external-missing', installable: false, version: null, installedVersion: null, canUninstall: false, isDefault: false } as AdminBackendCatalogEntry,
      { id: 'claude-agent', displayName: 'Claude', blurb: 'Claude Code（复用本机登录和模型配置）', access: 'sdk', depKind: 'npm-ondemand', depState: 'not-installed', installable: true, approxSizeMB: 265, version: null, installedVersion: null, canUninstall: false, isDefault: false } as AdminBackendCatalogEntry,
    ]
  }
}

async function downloadBackend(backend: AdminBackendCatalogEntry) {
  if (installingBackend.value) return
  const controller = new AbortController()
  installAbort = controller
  installingBackend.value = backend.id
  try {
    await installBackend(backend.id, controller.signal)
    await loadBackends()
    if (!controller.signal.aborted) ElMessage.success(`${backend.displayName} SDK 已安装`)
  } catch (error) {
    if (!controller.signal.aborted) ElMessage.error(error instanceof Error ? error.message : '下载失败')
  } finally {
    installAbort = undefined
    installingBackend.value = ''
  }
}

// 开始注册
async function startRegister() {
  registering.value = true
  showRegisterDialog.value = true
  qrData.value = null
  qrStatus.value = null

  registerAbort?.abort()
  registerAbort = registerBotByQr(selectedBackend.value, (event, data) => {
    if (event === 'qr') {
      qrData.value = data as { qrUrl: string; expireIn: number }
      registering.value = false
    } else if (event === 'status') {
      qrStatus.value = (data as { status: string }).status
    } else if (event === 'done') {
      const result = data as { name: string; appId: string }
      showRegisterDialog.value = false
      ElMessage.success(`机器人「${result.name}」已注册`)
      void loadBots().then(() => {
        const bot = bots.value.find(item => item.appId === result.appId)
        if (bot) showSetupStatus(bot)
      })
    } else if (event === 'error') {
      const err = data as { message: string }
      registering.value = false
      ElMessage.error(`注册失败：${err.message}`)
    }
  })
}

// 取消注册
function cancelRegister() {
  registerAbort?.abort()
  registerAbort = null
  showRegisterDialog.value = false
}

// 关闭对话框时重置状态
function resetRegister() {
  registerAbort?.abort()
  registerAbort = null
  qrData.value = null
  qrStatus.value = null
  registering.value = false
}

// 切换启用状态
async function toggleEnabled(appId: string, enabled: boolean) {
  try {
    const result = await setBotEnabled(appId, enabled)
    if (result.ok) {
      ElMessage.success(`已${enabled ? '启用' : '禁用'}。重启后生效。`)
      loadBots()
    } else {
      ElMessage.warning(result.reason)
      loadBots() // 恢复
    }
  } catch {
    loadBots() // 恢复
  }
}

// 删除机器人
async function handleDelete(row: AdminBot) {
  try {
    await ElMessageBox.confirm(
      `确定删除机器人「${row.name}」吗？此操作不可恢复。`,
      '确认删除',
      { type: 'warning' },
    )
    const result = await deleteBot(row.appId)
    if (result.ok) {
      ElMessage.success('已删除')
      loadBots()
    } else {
      ElMessage.warning(result.reason)
    }
  } catch {
    // Cancelled or error
  }
}

// 查看初始化状态
function showSetupStatus(row: AdminBot) {
  if (showSetupDialog.value && setupBot.value?.appId === row.appId) return
  setupStatus.value = null
  setupBot.value = row
  showSetupDialog.value = true
}

watch([showSetupDialog, setupBot], ([open, bot], _previous, onCleanup) => {
  if (!open || !bot) return
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    controller.abort()
    clearTimeout(timer)
  })

  const refresh = async () => {
    try {
      const status = await getSetupStatus(bot.appId, signal)
      if (signal.aborted) return
      setupStatus.value = status
    } catch {
      if (!signal.aborted && setupStatus.value === null) {
        setupStatus.value = {
          appId: bot.appId,
          tenant: bot.tenant,
          credentials: { ok: false, reason: '配置缺失' },
          connection: { running: bot.running },
          event: { state: 'unchecked' },
          scopes: { grantUrl: '' },
          eventConfigUrl: '',
        }
      }
    } finally {
      if (!signal.aborted) timer = setTimeout(refresh, 5000)
    }
  }
  void refresh()
}, { flush: 'sync' })

onMounted(() => {
  mounted = true
  loadBots()
  loadBackends()
})

onUnmounted(() => {
  mounted = false
  clearTimeout(botsRefresh)
  botsRequest?.abort()
  registerAbort?.abort()
  installAbort?.abort()
})
</script>

<style scoped>
.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.bot-name {
  display: flex;
  align-items: center;
}

.text-gray {
  color: #909399;
}

.text-error {
  color: #f56c6c;
  margin-left: 8px;
}

.ml-2 {
  margin-left: 8px;
}

.mt-2 {
  margin-top: 12px;
}

.register-step-1 {
  padding: 4px 0;
}

.section-label {
  margin: 0 0 14px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.backend-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.backend-card {
  padding: 14px 16px;
  border: 1.5px solid #e4e7ed;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s ease;
  background: #fff;
}

.backend-card:hover {
  border-color: #409eff;
  background: #f5f7fa;
}

.backend-card.active {
  border-color: #409eff;
  background: #ecf5ff;
}

.backend-card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.backend-card-name {
  font-weight: 600;
  font-size: 14px;
  color: #303133;
  flex: 1;
}

.backend-radio {
  margin: 0;
}

.backend-card-desc {
  margin: 0;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}

.backend-card-hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: #e6a23c;
  line-height: 1.5;
}

.register-step-2 {
  text-align: center;
  padding: 8px 0;
}

.qr-tip {
  margin: 0 0 18px;
  font-weight: 500;
  font-size: 14px;
  color: #606266;
}

.qr-container {
  display: flex;
  justify-content: center;
  margin: 0 auto;
  padding: 20px;
  background: #fafbfc;
  border-radius: 12px;
  border: 1px solid #ebeef5;
}

.qr-expire {
  margin: 10px 0 0;
  font-size: 13px;
  color: #e6a23c;
}

.qr-hint {
  font-size: 12px;
  color: #909399;
}

.scope-item {
  font-size: 12px;
  color: #606266;
  margin-bottom: 2px;
}
</style>
