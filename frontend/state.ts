import { reactive, shallowRef } from 'vue';

export const navigation = reactive({
  bots: [] as {botId:string;label:string;running:boolean}[],
  tab:'overview', botId:'', online:false, version:'?',
  icon: (_name:string) => '',
  go: (_route:{tab:string;botId?:string}) => {},
});
export const confirmation = shallowRef<{
  title:string; lines?:string[]; danger?:boolean; confirmLabel?:string; onConfirm:()=>void
} | null>(null);
