<script setup lang="ts">
import { ElButton } from 'element-plus';
defineProps<{ choices: {id:string; displayName:string}[] }>();
defineEmits<{ choose:[id:string]; cancel:[] }>();
</script>

<template>
  <h3>选择机器人的默认 Agent</h3>
  <p class="note">新项目会预选这个 Agent，创建时可以单独更改。</p>
  <div class="choices">
    <ElButton v-for="choice in choices" :key="choice.id" @click="$emit('choose', choice.id)">
      {{ choice.displayName }}
      <small v-if="choice.id === 'dsh-acp'">使用本地模型配置，仅支持完全访问</small>
    </ElButton>
  </div>
  <button class="btn" @click="$emit('cancel')">取消</button>
</template>

<style scoped>
.choices { display:grid; gap:12px; margin:20px 0 }
.choices .el-button { margin:0; height:auto; padding:16px; justify-content:flex-start;
  background:transparent; color:inherit; border-color:#85859970; white-space:normal }
.choices .el-button:hover,.choices .el-button:focus-visible { border-color:var(--accent); background:var(--accent-dim) }
small { margin-left:12px; opacity:.8; line-height:1.5 }
</style>
