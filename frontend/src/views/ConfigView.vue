<template>
  <div class="config-view">
    <el-card shadow="never">
      <template #header>
        <span>系统配置</span>
      </template>
      <el-empty description="配置功能待对接后端 API">
        <el-button type="primary" @click="handleSave">提示</el-button>
      </el-empty>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'

function handleSave() {
  ElMessage.info('配置功能待对接后端 API')
}
</script>
