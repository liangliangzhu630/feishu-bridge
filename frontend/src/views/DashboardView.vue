<template>
  <div class="dashboard">
    <el-row :gutter="20">
      <!-- Stats cards -->
      <el-col :span="6" v-for="card in statCards" :key="card.title">
        <el-card shadow="hover" class="stat-card">
          <div class="stat-content">
            <div>
              <div class="stat-value">{{ card.value }}</div>
              <div class="stat-label">{{ card.title }}</div>
            </div>
            <el-icon :size="48" :color="card.color">
              <component :is="card.icon" />
            </el-icon>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="20" style="margin-top: 20px">
      <!-- Service status -->
      <el-col :span="12">
        <el-card shadow="hover">
          <template #header>
            <span class="card-title">服务状态</span>
          </template>
          <el-descriptions :column="1" border>
            <el-descriptions-item label="飞书 Bot">
              <el-tag :type="feishuStatus === 'online' ? 'success' : 'danger'">
                <el-icon><component :is="feishuStatus === 'online' ? 'CircleCheckFilled' : 'CircleCloseFilled'" /></el-icon>
                {{ feishuStatus === 'online' ? '在线' : '离线' }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="AI 服务">
              <el-tag type="info">按项目启动</el-tag>
            </el-descriptions-item>
          </el-descriptions>
        </el-card>
      </el-col>

      <!-- Recent sessions -->
      <el-col :span="12">
        <el-card shadow="hover">
          <template #header>
            <div class="card-header">
              <span class="card-title">最近会话</span>
              <el-button text type="primary" size="small" @click="$router.push('/sessions')">
                查看全部
              </el-button>
            </div>
          </template>
          <el-empty v-if="recentSessions.length === 0" description="暂无会话" :image-size="60" />
          <div v-else class="session-list">
            <div v-for="session in recentSessions" :key="session.id" class="session-item">
              <span class="session-title">{{ session.title || '未命名会话' }}</span>
              <el-tag :type="statusType(session.status)" size="small">
                {{ statusLabel(session.status) }}
              </el-tag>
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { getState } from '@/api'
import type { Session } from '@/types'

type TagType = 'success' | 'warning' | 'info' | 'danger'

const feishuStatus = ref<'online' | 'offline'>('offline')
const recentSessions = ref<Session[]>([])

const statCards = ref([
  { title: '总会话数', value: '0', icon: 'ChatLineRound', color: '#409eff' },
  { title: '在线机器人', value: '0', icon: 'Connection', color: '#67c23a' },
  { title: '总消息数', value: '0', icon: 'Message', color: '#e6a23c' },
  { title: '今日消息', value: '0', icon: 'Calendar', color: '#f56c6c' },
])

function statusType(status: string): TagType | undefined {
  const map: Record<string, TagType | undefined> = {
    active: 'success',
    idle: 'info',
    completed: undefined,
    error: 'danger',
  }
  return map[status]
}

function statusLabel(status: string) {
  const map: Record<string, string> = {
    active: '活跃',
    idle: '空闲',
    completed: '已完成',
    error: '错误',
  }
  return map[status] || status
}

async function loadDashboard() {
  try {
    const state = await getState()
    const connected = state.bots.some(bot => bot.running && bot.connection === 'connected')

    // State exposes bot connectivity, but does not report message counters.
    statCards.value[0].value = '—'
    statCards.value[1].value = String(state.bots.filter(bot => bot.running && bot.connection === 'connected').length)
    statCards.value[2].value = '—'
    statCards.value[3].value = '—'

    feishuStatus.value = connected ? 'online' : 'offline'
    recentSessions.value = []
  } catch {
    for (const card of statCards.value) card.value = '—'
    feishuStatus.value = 'offline'
    recentSessions.value = []
  }
}

onMounted(loadDashboard)
</script>

<style scoped>
.card-title {
  font-weight: 600;
  font-size: 15px;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.stat-card :deep(.el-card__body) {
  padding: 20px;
}

.stat-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.stat-value {
  font-size: 28px;
  font-weight: 700;
  color: #303133;
}

.stat-label {
  font-size: 13px;
  color: #909399;
  margin-top: 4px;
}

.session-list {
  max-height: 200px;
  overflow-y: auto;
}

.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0;
  border-bottom: 1px solid #f0f0f0;
}

.session-item:last-child {
  border-bottom: none;
}

.session-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-right: 12px;
  color: #606266;
}
</style>
