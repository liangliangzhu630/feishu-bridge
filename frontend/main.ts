import { createApp, type App } from 'vue';
import 'element-plus/theme-chalk/base.css';
import 'element-plus/theme-chalk/el-button.css';
import './console.css';
import Shell from './App.vue';
import AgentPicker from './AgentPicker.vue';
import PersonalTasks from './src/components/PersonalTasks.vue';
export { navigation, confirmation } from './state';

createApp(Shell).mount('#bridge-shell');
export function openPersonalTasks(appId: string) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp(PersonalTasks, { appId, onClose() { app.unmount(); root.remove(); } });
  app.mount(root);
}
import ScanBot from './ScanBot.vue';
let picker: App | undefined;
export function closeWizardStep() {
  picker?.unmount();
  picker = undefined;
}
export function showPicker(target: HTMLElement, props: InstanceType<typeof AgentPicker>['$props']) {
  closeWizardStep();
  picker = createApp(AgentPicker, props);
  picker.mount(target);
}


export function showScan(target: HTMLElement, props: InstanceType<typeof ScanBot>['$props']) {
  closeWizardStep();
  picker = createApp(ScanBot, props);
  picker.mount(target);
}
