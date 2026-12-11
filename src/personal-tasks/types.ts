export const PERSONAL_TASK_BACKENDS = [
  { id: 'codex-appserver', name: 'Codex' },
  { id: 'claude-agent', name: 'Claude' },
  { id: 'dsh-acp', name: 'Harness' },
] as const;

export interface Fields {
  project: string;
  platform: string;
  updates: string;
  acceptance: string;
}
export interface Target {
  cwd: string;
  backend: string;
}
export type Status = 'queued' | 'running' | 'done' | 'failed' | 'aborted' | 'cancelled';
export type TaskSource = 'group' | 'p2p';
export interface MentionRecord {
  id: string;
  account: string;
  owner: string;
  chat: string;
  sender: string;
  created: number;
}
export interface Task extends Fields, MentionRecord {
  /** Older tasks have no source field and originated in a group. */
  source?: TaskSource;
  status: Status;
  backend?: string;
  result?: string;
  // Persist privately deliverable reports with the transition that produced them.
  reports: { id: string; text: string }[];
}
export interface State {
  version: 1;
  templates: string[];
  tasks: Task[];
  ignored: MentionRecord[];
  auth?: { owner: string; account: string; since: number };
  device?: { url: string; code: string; expires: number };
  cursor?: number;
  lastScan?: number;
  diagnostic?: string;
  directScan?: { since: number; cursor: number; lastScan?: number; diagnostic?: string };
  deliveryError?: string;
}
export type Action =
  | { kind: 'authorize' | 'disconnect' | 'scan' }
  | { kind: 'templates'; ids: string[] };
export interface Message {
  message_id: string; chat_id?: string; msg_type?: string; create_time?: string;
  deleted?: boolean; chat_type?: string;
  sender?: { id?: string; id_type?: string; sender_type?: string };
  mentions?: { key?: string; id?: string | { open_id?: string }; id_type?: string }[];
  body?: { content?: string };
}
export interface Identity { owner: string; account: string }
export interface PersonalView {
  authorized: boolean;
  ownerRegistered: boolean;
  device?: State['device'];
  cursor?: number;
  lastScan?: number;
  diagnostic?: string;
  directScan?: Pick<NonNullable<State['directScan']>, 'lastScan' | 'diagnostic'>;
  deliveryError?: string;
  defaultAgentName?: string;
  backendOrder: typeof PERSONAL_TASK_BACKENDS;
  templates: string[];
  tasks: (Omit<Task, 'account' | 'owner' | 'reports'> & { backendName?: string })[];
  ignored: Omit<MentionRecord, 'account' | 'owner'>[];
  scopes: string[]; permissionsUrl: string;
}
export interface Token { access: string; refresh: string; expires: number }
export interface Source {
  device(signal?: AbortSignal): Promise<{ url: string; code: string; privateCode: string; expires: number; interval: number }>;
  exchange(code: string, signal?: AbortSignal): Promise<Token | 'pending' | 'slow_down'>;
  refresh(token: Token, signal?: AbortSignal): Promise<Token>;
  identity(token: string, signal?: AbortSignal): Promise<Identity>;
  search(token: string, start: number, end: number, page?: string, signal?: AbortSignal, source?: TaskSource): Promise<{ ids: string[]; next?: string }>;
  read(token: string, ids: string[], signal?: AbortSignal): Promise<Message[]>;
}
