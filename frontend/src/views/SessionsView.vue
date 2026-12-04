<template>
  <div class="sessions-view">
    <el-card shadow="never">
      <template #header>
        <div class="card-header">
          <span>会话管理</span>
          <div class="header-actions">
            <el-select
              v-model="filterStatus"
              placeholder="状态筛选"
              clearable
              style="width: 140px"
              @change="loadSessions"
            >
              <el-option label="全部" value="" />
              <el-option label="活跃" value="active" />
              <el-option label="空闲" value="idle" />
              <el-option label="已完成" value="completed" />
              <el-option label="错误" value="error" />
            </el-select>
            <el-button type="primary" @click="loadSessions" :loading="loading">
              <el-icon><Refresh /></el-icon>
              刷新
            </el-button>
          </div>
        </div>
      </template>

      <el-table :data="sessions" v-loading="loading" stripe>
        <el-table-column prop="id" label="ID" width="120" />
        <el-table-column prop="title" label="标题" min-width="200">
          <template #default="{ row }">
            {{ row.title || '未命名会话' }}
          </template>
        </el-table-column>
        <el-table-column label="Agent" width="100" align="center">
          <template #default="{ row }">
            <el-tag :type="row.agentType === 'claude' ? 'primary' : 'warning'" size="small">
              {{ row.agentType === 'claude' ? 'AI' : '其他' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100" align="center">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)" size="small">
              {{ statusLabel(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="消息数" width="80" align="center">
          <template #default="{ row }">
            {{ row.messageCount }}
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="170">
          <template #default="{ row }">
            {{ row.createdAt }}
          </template>
        </el-table-column>
        <el-table-column label="更新时间" width="170">
          <template #default="{ row }">
            {{ row.updatedAt }}
          </template>
        </el-table-column>
        <el-table-column label="操作" width="120" fixed="right">
          <template #default>
            <el-button text type="primary" size="small">
              查看
            </el-button>
            <el-button text type="danger" size="small">
              删除
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="pagination-wrapper">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="[10, 20, 50]"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="loadSessions"
          @current-change="loadSessions"
        />
      </div>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { getSessions } from '@/api'
import type { Session } from '@/types'

type TagType = 'success' | 'warning' | 'info' | 'danger'

const sessions = ref<Session[]>([])
const loading = ref(false)
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const filterStatus = ref('')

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

async function loadSessions() {
  loading.value = true
  try {
    const res = await getSessions(page.value, pageSize.value)
    sessions.value = res.list
    total.value = res.total
  } catch {
    // Mock data
    sessions.value = [
      { id: 'sess_001', title: '代码审查 - Vue 组件重构', status: 'active', createdAt: '2026-12-04 10:00', updatedAt: '2026-12-04 10:30', messageCount: 15, agentType: 'claude' },
      { id: 'sess_002', title: '文档撰写 - API 说明', status: 'completed', createdAt: '2026-12-04 09:00', updatedAt: '2026-12-04 09:45', messageCount: 8, agentType: 'claude' },
      { id: 'sess_003', title: 'Bug 修复 - 登录流程', status: 'idle', createdAt: '2026-12-03 16:00', updatedAt: '2026-12-03 17:00', messageCount: 22, agentType: 'claude' },
    ]
    total.value = 3
  } finally {
    loading.value = false
  }
}

onMounted(loadSessions)
</script>

<style scoped>
.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}
</style>
