<template>
  <div class="logs-view">
    <el-card shadow="never">
      <template #header>
        <div class="card-header">
          <span>日志查看</span>
          <div class="header-actions">
            <el-select
              v-model="filterLevel"
              placeholder="日志级别"
              clearable
              style="width: 120px"
              @change="loadLogs"
            >
              <el-option label="全部" value="" />
              <el-option label="INFO" value="info" />
              <el-option label="WARN" value="warn" />
              <el-option label="ERROR" value="error" />
              <el-option label="DEBUG" value="debug" />
            </el-select>
            <el-button type="primary" @click="loadLogs" :loading="loading">
              <el-icon><Refresh /></el-icon>
              刷新
            </el-button>
            <el-button @click="saveLogs" :loading="exporting">导出日志 TXT</el-button>
          </div>
        </div>
      </template>

      <div v-if="exportPath" class="export-result" role="status">
        <span>日志已保存到</span>
        <code>{{ exportPath }}</code>
        <el-button text type="primary" @click="copyExportPath">复制路径</el-button>
      </div>
      <el-table :data="logs" v-loading="loading" stripe max-height="600">
        <el-table-column prop="timestamp" label="时间" width="180" />
        <el-table-column label="级别" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="levelType(row.level)" size="small">
              {{ row.level }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="module" label="模块" width="150" />
        <el-table-column prop="message" label="消息" min-width="300" show-overflow-tooltip />
        <el-table-column label="操作" width="80" align="center">
          <template #default="{ row }">
            <el-button text type="primary" size="small" @click="showDetail(row as LogEntry)">
              详情
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="pagination-wrapper">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="[20, 50, 100]"
          layout="total, sizes, prev, pager, next"
          @size-change="loadLogs"
          @current-change="loadLogs"
        />
      </div>
    </el-card>

    <!-- Detail dialog -->
    <el-dialog v-model="detailVisible" title="日志详情" width="600px">
      <el-descriptions :column="1" border v-if="currentLog">
        <el-descriptions-item label="时间">{{ currentLog.timestamp }}</el-descriptions-item>
        <el-descriptions-item label="级别">
          <el-tag :type="levelType(currentLog.level)" size="small">
            {{ currentLog.level }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="模块">{{ currentLog.module }}</el-descriptions-item>
        <el-descriptions-item label="消息">{{ currentLog.message }}</el-descriptions-item>
      </el-descriptions>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import type { LogEntry } from '@/types'
import { exportLogs, getLogs } from '@/api'

type TagType = 'success' | 'warning' | 'info' | 'danger'

const logs = ref<LogEntry[]>([])
const loading = ref(false)
const exporting = ref(false)
const exportPath = ref('')
const page = ref(1)
const pageSize = ref(50)
const total = ref(0)
const filterLevel = ref('')
const detailVisible = ref(false)
const currentLog = ref<LogEntry | null>(null)

function levelType(level: string): TagType | undefined {
  const map: Record<string, TagType | undefined> = {
    info: undefined,
    warn: 'warning',
    error: 'danger',
    debug: 'info',
  }
  return map[level]
}

async function loadLogs() {
  loading.value = true
  try {
    const tail = await getLogs()
    const entries = tail.split(/\r?\n/).filter(Boolean).reverse().map((line, index): LogEntry => {
      try {
        const { ts, level, phase, event, err } = JSON.parse(line)
        return { id: String(index), timestamp: ts ?? '', level: level ?? 'info', module: phase ?? '', message: err ? `${event}: ${err}` : event ?? line }
      } catch {
        return { id: String(index), timestamp: '', level: 'info', module: '', message: line }
      }
    }).filter(entry => !filterLevel.value || entry.level === filterLevel.value)
    total.value = entries.length
    if ((page.value - 1) * pageSize.value >= total.value) page.value = 1
    const offset = (page.value - 1) * pageSize.value
    logs.value = entries.slice(offset, offset + pageSize.value)
  } catch {
    logs.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

function showDetail(row: LogEntry) {
  currentLog.value = row
  detailVisible.value = true
}

async function saveLogs() {
  exporting.value = true
  try {
    exportPath.value = await exportLogs()
  } catch {
    // The request interceptor displays the export error.
  } finally {
    exporting.value = false
  }
}

async function copyExportPath() {
  try {
    await navigator.clipboard.writeText(exportPath.value)
    ElMessage.success('路径已复制')
  } catch {
    ElMessage.info('请选择并复制页面上的日志路径')
  }
}

onMounted(loadLogs)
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

.export-result {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}

.export-result code {
  overflow-wrap: anywhere;
  user-select: all;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}
</style>
