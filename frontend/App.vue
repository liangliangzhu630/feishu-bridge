<script setup lang="ts">
import { computed } from 'vue';
import { navigation, confirmation } from './state';
const groups = computed(() => [
  {title:'概览', items:[{tab:'overview',icon:'grid',label:'仪表盘'}]},
  {title:'飞书机器人', items:[
    ...navigation.bots.map(bot => ({...bot,tab:'bot',icon:'bot'})),
    {tab:'add',icon:'add',label:'添加机器人'},
  ]},
  {title:'配置',items:[
    {tab:'backends',icon:'backend',label:'后端 Agent'},
    {tab:'doctor',icon:'doctor',label:'宿主机体检'},
    {tab:'logs',icon:'logs',label:'实时日志'},
  ]},
]);
function confirm() {
  const action = confirmation.value?.onConfirm;
  confirmation.value = null;
  action?.();
}
</script>
<template>
  <div class="app">
    <aside class="sidebar" id="sidebar">
      <div class="side-brand">
        <span class="side-logo"><img src="/vendor/logo.png" alt="Feishu Bridge"></span>
        <div class="side-brand-txt"><b>Feishu Bridge</b><span>本机控制台</span></div>
      </div>
      <nav class="side-nav" id="sideNav">
        <template v-for="group in groups" :key="group.title">
          <div class="nav-sec">{{ group.title }}</div>
          <button v-for="item in group.items" :key="'botId' in item ? item.botId : item.tab"
            class="nav-item" :class="{add:item.tab==='add', on:item.tab===navigation.tab && (!('botId' in item) || item.botId===navigation.botId)}"
            @click="navigation.go(item)">
            <span class="ic" v-html="navigation.icon(item.icon)"></span>
            <span class="lbl">{{ item.label }}</span>
            <span v-if="'running' in item" class="nav-dot" :class="item.running?'on':'off'"></span>
          </button>
        </template>
      </nav>
      <div class="side-foot" id="sideFoot">
        <span class="nav-dot" :class="navigation.online?'on':'off'"></span>
        <span>Feishu Bridge {{ navigation.online?'运行中':'未运行' }} · v{{ navigation.version }}</span>
      </div>
    </aside>
    <div class="side-scrim" id="sideScrim"></div>
    <div class="main">
      <header class="topbar">
        <button class="hamburger" id="hamburger" title="菜单" aria-label="菜单">☰</button>
        <div class="crumb" id="crumb"></div>
        <div class="topbar-actions" id="topActions"></div>
        <div class="gsum" id="globalSummary"></div>
      </header>
      <div class="content" id="tabContent"></div>
    </div>
  </div>
  <div id="confirmMask" :class="{open:confirmation}" @click.self="confirmation=null">
    <section v-if="confirmation" class="wiz" id="confirmBody" style="max-width:440px" role="dialog" aria-modal="true">
      <h3>{{ confirmation.title }}</h3>
      <div v-for="line in confirmation.lines" :key="line" class="note">{{ line }}</div>
      <div class="actions">
        <button class="btn" @click="confirmation=null">取消</button>
        <div class="grow"></div>
        <button class="btn" :class="confirmation.danger?'danger':'primary'" @click="confirm">{{ confirmation.confirmLabel || '确认' }}</button>
      </div>
    </section>
  </div>
</template>
