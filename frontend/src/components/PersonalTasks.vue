<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import type { Action, PersonalView } from '../../../src/personal-tasks/types'

const props = defineProps<{ appId: string; token?: string }>()
const emit = defineEmits<{ close: [] }>()
const view = ref<PersonalView>(), error = ref(''), busy = ref(false)
const templateIds = ref('')
const example = '【任务单】\n项目号：25467-1\n平台：QC8950\n更新点：\n1. 测试飞书消息过滤\n验收标准：本机 Agent 返回一条验证结果'
const states = { queued: '已排队', running: '执行中', done: '已完成', failed: '失败', aborted: '已中止', cancelled: '已取消' }
const url = '/api/bots/' + encodeURIComponent(props.appId) + '/personal-tasks'
const ctrl = new AbortController()
let timer: ReturnType<typeof setTimeout> | undefined
let revision = 0
function message(e: unknown) { return e instanceof Error ? e.message : '请求失败' }
async function api(action?: Action) {
  const headers: Record<string,string> = {}
  if (props.token) headers.Authorization = 'Bearer ' + props.token
  if (action) headers['Content-Type'] = 'application/json'
  const r = await fetch(url, { method: action ? 'POST' : 'GET', headers,
    body: action ? JSON.stringify(action) : undefined, signal: ctrl.signal, cache: 'no-store' })
  const data = await r.json()
  if (!r.ok) throw new Error(data.message || '管理操作失败')
  return data
}
async function load() {
  const n = ++revision
  const data = await api() as PersonalView
  if (n === revision) {
    if (!view.value) templateIds.value = data.templates.join(', ')
    view.value = data
  }
}
async function refresh() {
  try { await load() } catch (e) { if (!ctrl.signal.aborted) error.value = message(e) }
  if (!ctrl.signal.aborted) timer = setTimeout(refresh, view.value?.device ? 2500 : 10000)
}
async function save(action: Action) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await api(action); await load() } catch (e) { error.value = message(e) }
  finally { busy.value = false }
}
const split = (v: string) => v.split(/[,，\n]/).map(x => x.trim()).filter(Boolean)
function onKey(e: KeyboardEvent) { if (e.key === 'Escape') emit('close') }
onMounted(() => { document.addEventListener('keydown', onKey); void refresh() })
onUnmounted(() => { clearTimeout(timer); ctrl.abort(); document.removeEventListener('keydown', onKey) })
</script>
<template>
  <Teleport to="body">
    <div class="pt-mask" @click.self="emit('close')">
      <section class="pt-panel" role="dialog" aria-modal="true" aria-label="个人任务">
        <header><div><small>机器人管理 / {{ appId }}</small><h2>个人任务</h2></div><button type="button" @click="emit('close')">关闭</button></header>
        <p v-if="error" role="alert" class="pt-error">{{ error }}</p>
        <p v-if="!view">正在读取本机状态…</p>
        <template v-else>
          <h3>本机 Agent</h3>
          <p v-if="view.defaultAgentName">使用此机器人的默认 Agent <b>{{ view.defaultAgentName }}</b>，沿用 Bridge 的启动工作目录。</p>
          <p v-else>未指定默认 Agent 时，按 <b>{{ view.backendOrder.map(b => b.name).join(' → ') }}</b> 选择第一个本机可用的 Agent，沿用 Bridge 的启动工作目录。</p>
          <p class="pt-warn">合格任务自动执行，默认使用完全访问权限，可操作当前系统用户能访问的文件和网络。</p>
          <h3>我的飞书账号</h3>
          <p>授权后自动查询你有权读取的群聊和私聊。群聊需要在同一条消息里 @ 你，私聊直接把任务单发给你的个人账号即可。</p>
          <p><b>{{ view.authorized ? '已授权' : '未授权' }}</b> · 群聊最近查询 {{ view.lastScan ? new Date(view.lastScan).toLocaleString() : '暂无' }}</p>
          <p v-if="view.authorized && view.directScan">私聊最近查询 {{ view.directScan.lastScan ? new Date(view.directScan.lastScan).toLocaleString() : '暂无' }}</p>
          <p v-if="view.authorized && !view.directScan">在飞书应用权限管理中添加私聊读取权限，再点击「重新授权」开通私聊任务。</p>
          <p v-if="!view.ownerRegistered" class="pt-error">此机器人尚未登记所有者，无法绑定个人授权。</p>
          <p v-if="view.diagnostic || view.deliveryError" class="pt-error">{{ view.diagnostic }} {{ view.deliveryError }}</p>
          <p v-if="view.directScan?.diagnostic" class="pt-error">私聊查询失败 · {{ view.directScan.diagnostic }}</p>
          <div class="pt-actions">
            <button :disabled="busy || !view.ownerRegistered" @click="save({kind:'authorize'})">{{ view.authorized ? '重新授权' : '授权我的账号' }}</button>
            <button v-if="view.authorized" :disabled="busy" @click="save({kind:'scan'})">立即查询</button>
            <button v-if="view.authorized || view.device" :disabled="busy" @click="save({kind:'disconnect'})">断开本机授权</button>
          </div>
          <p v-if="view.device"><a :href="view.device.url" target="_blank" rel="noreferrer">打开飞书完成授权</a> · 验证码 <b>{{ view.device.code }}</b></p>
          <details><summary>需要哪些用户身份权限？</summary><p>{{ view.scopes.join('、') }}</p><a :href="view.permissionsUrl" target="_blank" rel="noreferrer">打开飞书应用权限管理</a></details>
          <details><summary>任务单样例</summary><pre>{{ example }}</pre></details>
          <details><summary>飞书交互卡片模板</summary>
            <p>交互卡片需要返回认可的模板 ID、四个字段和真实发送人。</p>
            <input v-model="templateIds" aria-label="认可的模板 ID" placeholder="认可的模板 ID，用逗号分隔">
            <button :disabled="busy" @click="save({kind:'templates',ids:split(templateIds)})">保存模板</button>
          </details>
          <h3>任务记录</h3><p v-if="!view.tasks.length">暂无任务。记录从个人授权完成后开始。</p>
          <details v-for="t in view.tasks" :key="t.id">
            <summary>{{ states[t.status] }} · {{ t.project }} / {{ t.platform }} · {{ t.updates.split('\n')[0] }}</summary>
            <p>{{ t.source === 'p2p' ? '来源私聊' : '来源群' }} {{ t.chat }} · 发送人 {{ t.sender }} · {{ new Date(t.created).toLocaleString() }}</p>
            <p v-if="t.backend">Agent {{ t.backendName || t.backend }}</p>
            <b>更新点</b><pre>{{ t.updates }}</pre><b>验收标准</b><pre>{{ t.acceptance }}</pre>
            <pre v-if="t.result">{{ t.result }}</pre>
          </details>
          <details><summary>未转发的 @ 记录（最近 {{ view.ignored.length }} 条）</summary>
            <p>仅显示真实 @ 中格式不符的来源、发送人和时间。</p>
            <ul>
              <li v-for="record in view.ignored" :key="record.id">
                {{ new Date(record.created).toLocaleString() }} · 来源群 {{ record.chat }} · 发送人 {{ record.sender }}
              </li>
            </ul>
          </details>
        </template>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
.pt-mask{position:fixed;inset:0;z-index:4000;background:#16223e77;display:grid;place-items:center;padding:14px}
.pt-panel{background:#fff;color:#203044;padding:22px;width:min(700px,96vw);max-height:88vh;overflow:auto;border-radius:12px;font:14px/1.5 system-ui,sans-serif}
.pt-panel header,.pt-actions{display:flex;align-items:center;justify-content:space-between;gap:8px}.pt-actions{justify-content:flex-start;flex-wrap:wrap}
.pt-panel h2,.pt-panel p{margin:5px 0 10px}.pt-panel h3{border-top:1px solid #dce2ea;padding-top:14px;margin:18px 0 6px}
.pt-panel button,.pt-panel input{padding:6px 9px;font:inherit;color:inherit;border:1px solid #b8c4d2;border-radius:5px;background:white}
.pt-panel button{cursor:pointer}.pt-panel button:disabled{opacity:.5}.pt-panel details{margin:10px 0}.pt-panel summary{cursor:pointer;overflow-wrap:anywhere}
.pt-panel pre,.pt-panel p{white-space:pre-wrap;overflow-wrap:anywhere}
.pt-error{color:#b42318}.pt-warn{color:#895306}
</style>
