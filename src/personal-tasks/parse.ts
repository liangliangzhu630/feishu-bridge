import type { Action, Fields, Message, TaskSource } from './types';

function object(x: unknown): Record<string, unknown> {
  return x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
}
function field(x: unknown, max: number): string {
  if (typeof x !== 'string' || !x.trim() || x.trim().length > max || x.includes('\0')) throw new Error('字段为空或过长');
  return x.trim();
}
function key(x: unknown): string {
  const v = field(x, 80);
  if (/[\r\n]/.test(v)) throw new Error('项目号和平台必须各占一行');
  return v;
}
function list(x: unknown, max = 64): string[] {
  if (!Array.isArray(x) || x.length > max) throw new Error('列表格式不正确');
  return [...new Set(x.map(v => field(v, 100)))];
}
export function validateAction(input: unknown): Action {
  const x = object(input);
  switch (x.kind) {
    case 'authorize': case 'disconnect': case 'scan': return { kind: x.kind };
    case 'templates': return { kind: x.kind, ids: list(x.ids) };
    default: throw new Error('未知的个人任务操作');
  }
}

function fields(p: unknown, platform: unknown, updates: unknown, acceptance?: unknown): Fields {
  return { project: key(p), platform: key(platform), updates: field(updates, 12000), acceptance: field(acceptance, 4000) };
}
export function parseText(text: string): Fields | undefined {
  if (text.length > 18000) return;
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  if (lines.shift()?.trim() !== '【任务单】') return;
  const values = new Map<string, string[]>();
  let current = '';
  for (const line of lines) {
    const match = /^\s*(项目号|平台|更新点|验收标准)\s*[：:]\s*(.*)$/.exec(line);
    if (match) {
      current = match[1]!;
      if (values.has(current)) return;
      values.set(current, [match[2]!]);
    } else if (current === '更新点' || current === '验收标准') values.get(current)!.push(line);
    else if (line.trim()) return;
  }
  const get = (name: string) => values.get(name)?.join('\n').trim();
  try { return fields(get('项目号'), get('平台'), get('更新点'), get('验收标准')); } catch { return; }
}

export function ownerMentions(m: Message, owner: string): NonNullable<Message['mentions']> {
  if (m.deleted || m.chat_type === 'p2p' || m.sender?.sender_type !== 'user' || m.sender.id_type !== 'open_id' || !m.sender.id || !m.chat_id || !Array.isArray(m.mentions)) return [];
  return m.mentions.filter(v => typeof v?.id === 'string' ? v.id === owner && (!v.id_type || v.id_type === 'open_id') : v?.id?.open_id === owner);
}

export function matchesTaskSource(m: Message, owner: string, source: TaskSource): boolean {
  if (source === 'group') return ownerMentions(m, owner).length > 0;
  // Only callers that obtained this message ID through the owner's P2P search
  // or the persisted record of that search may use this branch. mget can omit
  // chat_type; an explicit conflicting type always invalidates the message.
  return !m.deleted && (m.chat_type === undefined || m.chat_type === 'p2p') && !!m.chat_id &&
    m.sender?.sender_type === 'user' && m.sender.id_type === 'open_id' && !!m.sender.id && m.sender.id !== owner;
}

export function parseMessage(m: Message, owner: string, templates: readonly string[], source: TaskSource = 'group'): Fields | undefined {
  if (!matchesTaskSource(m, owner, source)) return;
  try {
    if (!m.body?.content || m.body.content.length > 100000) return;
    const body = object(JSON.parse(m.body.content));
    if (m.msg_type === 'interactive') {
      // mget raw_card_content can wrap the original card in a serialized json_card.
      // Never infer a template ID or a submitter from editable rendered elements.
      const card = typeof body.json_card === 'string' ? object(JSON.parse(body.json_card)) : body;
      const data = object(card.data);
      if (card.type !== 'template' || typeof data.template_id !== 'string' || !templates.includes(data.template_id)) return;
      const v = object(data.template_variable);
      return fields(v['项目号'] ?? v.project, v['平台'] ?? v.platform, v['更新点'] ?? v.updates, v['验收标准'] ?? v.acceptance);
    }
    let text = '';
    if (m.msg_type === 'text' && typeof body.text === 'string') text = body.text;
    else if (m.msg_type === 'post') {
      const post = Array.isArray(body.content) ? body : object(body.zh_cn ?? body.en_us ?? Object.values(body)[0]);
      if (!Array.isArray(post.content)) return;
      text = [post.title || '', ...post.content.map(row => {
        if (!Array.isArray(row)) throw new Error();
        return row.map(node => {
          if (node.tag === 'at') return '';
          if (['text', 'a', 'md'].includes(node.tag) && typeof node.text === 'string') return node.text;
          throw new Error();
        }).join('');
      })].join('\n');
    } else return;
    const mentionKeys = new Set(m.mentions?.map(v => v?.key));
    text = text.replace(/@_user_\d+/g, token => mentionKeys.has(token) ? '' : token);
    return parseText(text);
  } catch { return; }
}
