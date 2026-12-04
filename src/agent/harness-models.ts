import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Preserve Cordis YAML tags and credential references verbatim. Only forward
// model entries from the desktop-generated top-level patch list.
export function desktopModels() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const file = join(home, 'profiles', 'desktop', 'cordis.patch.yml');
  if (!existsSync(file)) return;
  const entries = readFileSync(file,'utf8').split(/(?=^-\s)/m)
    .filter(entry => /^- +id: +['"]?(?:llm-[\w.-]+|agent-default-model)['"]?[ \t]*(?:#.*)?\r?$/m.test(entry));
  if (!entries.length) return;
  const dir = mkdtempSync(join(tmpdir(),'bridge-dsh-'));
  const path = join(dir,'models.yml');
  const dispose = () => rmSync(dir,{recursive:true,force:true});
  try {
    writeFileSync(path,entries.join('\n'),{mode:0o600});
    const defaults = entries.find(entry => entry.split('\n')[0]?.includes('agent-default-model'));
    const field = (key:string) => defaults?.match(new RegExp('^ +'+key+': +[\'"]?([^\'"\\s#]+)', 'm'))?.[1];
    const provider = field('provider');
    const model = field('model');
    return {path,dispose,selection:provider && model ? JSON.stringify([provider,model]) : undefined};
  } catch (error) {
    dispose();
    throw error;
  }
}
