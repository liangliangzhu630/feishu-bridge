import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

function desktopModelPatchPath(): string {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'profiles', 'desktop', 'cordis.patch.yml');
}

// Preserve Cordis YAML tags and credential references verbatim. Only forward
// model entries from the desktop-generated top-level patch list.
function parseDesktopModels(text: string) {
  const entries = text.split(/(?=^-\s)/m)
    .filter(entry => /^- +id: +['"]?(?:llm-[\w.-]+|agent-default-model)['"]?[ \t]*(?:#.*)?\r?$/m.test(entry));
  const defaults = entries.find(entry => /^- +id: +['"]?agent-default-model['"]?[ \t]*(?:#.*)?\r?$/m.test(entry));
  const field = (key: string) => defaults?.match(new RegExp('^ +' + key + ': +[\'"]?([^\'"\\s#]+)', 'm'))?.[1];
  const provider = field('provider');
  const model = field('model');
  return { entries, selected: provider && model ? { provider, model } : undefined };
}

/** Read the same model selection passed to ACP without creating a patch file. */
export async function readDesktopModelName(): Promise<string | undefined> {
  const text = await readFile(desktopModelPatchPath(), 'utf8').catch(() => undefined);
  return text === undefined ? undefined : parseDesktopModels(text).selected?.model;
}

export function desktopModels() {
  const file = desktopModelPatchPath();
  if (!existsSync(file)) return;
  const { entries, selected } = parseDesktopModels(readFileSync(file, 'utf8'));
  if (!entries.length) return;
  const dir = mkdtempSync(join(tmpdir(),'bridge-dsh-'));
  const path = join(dir,'models.yml');
  const dispose = () => rmSync(dir,{recursive:true,force:true});
  try {
    writeFileSync(path, entries.join('\n'), { mode: 0o600 });
    return { path, dispose, selection: selected ? JSON.stringify([selected.provider, selected.model]) : undefined };
  } catch (error) {
    dispose();
    throw error;
  }
}
