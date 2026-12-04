<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { ElButton } from 'element-plus';

const props = defineProps<{
  backend:string; label:string;
  qrSvg:(url:string, options:{size:number})=>string;
  statusText:(status:string)=>string;
  errorText:(code:string,message:string)=>string|null;
}>();
const emit = defineEmits<{back:[]; cancel:[]; done:[info:{appId:string;botName?:string}]}>();
const url = ref('');
const remaining = ref(0);
const status = ref('');
const failed = ref(false);
let stream: EventSource | undefined;
let timer: number | undefined;
let sessionId = '';

function stop() {
  stream?.close();
  stream = undefined;
  window.clearInterval(timer);
  if (sessionId) {
    fetch('/api/bots/register-qr?sessionId=' + encodeURIComponent(sessionId), {method:'DELETE'}).catch(() => {});
    sessionId = '';
  }
}

function fail(message:string) {
  stop();
  url.value = '';
  status.value = message;
  failed.value = true;
}

function start() {
  stop();
  failed.value = false;
  url.value = '';
  status.value = '正在生成二维码…';
  const source = new EventSource('/api/bots/register-qr/stream?backend=' + encodeURIComponent(props.backend));
  stream = source;
  for (const type of ['qr','status','done','error']) {
    source.addEventListener(type, event => {
      if (source !== stream) return;
      const data = (event as MessageEvent).data;
      if (!data) {
        if (source.readyState === EventSource.CLOSED) fail('扫码连接已关闭');
        return;
      }
      let info;
      try { info = JSON.parse(data); } catch { return fail('无法读取扫码响应'); }
      if (type === 'done') {
        sessionId = '';
        stop();
        emit('done',info);
      } else if (type === 'error') {
        fail(props.errorText(info.code,info.message) || '扫码已取消');
      } else if (type === 'status') {
        status.value = props.statusText(info.status);
      } else {
        sessionId = info.sessionId;
        url.value = info.qrUrl;
        status.value = '用飞书扫码并确认创建，随后将自动检查接入状态。';
        remaining.value = info.expireIn ?? 600;
        const expires = Date.now() + remaining.value * 1000;
        window.clearInterval(timer);
        timer = window.setInterval(() => {
          remaining.value = Math.ceil((expires - Date.now()) / 1000);
          if (remaining.value <= 0) fail('二维码已过期');
        },1000);
      }
    });
  }
}
onMounted(start);
onBeforeUnmount(stop);
</script>

<template>
  <h3>扫码添加机器人</h3>
  <button class="btn" @click="emit('back')">{{ label }} · 重新选择 Agent</button>
  <div class="qrbox">
    <template v-if="url">
      <div v-html="qrSvg(url,{size:220})"></div>
      <div class="qr-count">{{ remaining }} 秒后过期</div>
      <a :href="url" target="_blank" rel="noopener">在浏览器打开</a>
    </template>
    <p role="status" class="note">{{ status }}</p>
    <ElButton v-if="failed" type="primary" @click="start">重新生成二维码</ElButton>
  </div>
  <button class="btn" @click="emit('cancel')">取消</button>
</template>
