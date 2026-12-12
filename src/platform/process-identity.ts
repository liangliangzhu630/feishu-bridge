import { readCliOutput, spawnProcessSync, windowsPowerShell } from './spawn';

const QUERY_TIMEOUT_MS = 2_000;
const PID_REUSE_SLACK_MS = 15_000; // ps etime has second precision. Allow clock adjustment too.
const selfStartedAt = Date.now() - process.uptime() * 1_000;

export function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function startTimeQuery(pid: number): [string, string[]] {
  if (process.platform !== 'win32') return ['ps', ['-p', String(pid), '-o', 'etime=']];
  const script = `$p = Get-Process -Id ${pid} -ErrorAction Stop; ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()`;
  return [windowsPowerShell(), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ]];
}

function parseStartTime(output: string | null): number | undefined {
  const value = output?.trim() ?? '';
  if (process.platform === 'win32') {
    const timestamp = Number(value);
    return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : undefined;
  }
  // ps etime is [[dd-]hh:]mm:ss.
  const elapsed = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(value);
  if (!elapsed) return undefined;
  const [, days, hours, minutes, seconds] = elapsed;
  const elapsedSeconds = Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds);
  return Date.now() - elapsedSeconds * 1_000;
}

export function readProcessStartMs(pid: number): number | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const [command, args] = startTimeQuery(pid);
  try {
    const result = spawnProcessSync(command, args, { encoding: 'utf8', timeout: QUERY_TIMEOUT_MS });
    return result.status === 0 ? parseStartTime(String(result.stdout ?? '')) : undefined;
  } catch {
    return undefined;
  }
}

function matchesRecord(startedAt: number | undefined, recordedAt: number): boolean {
  // A process that started after the record was written cannot have written it.
  return startedAt === undefined || startedAt <= recordedAt + PID_REUSE_SLACK_MS;
}

export function isRecordedProcessAlive(pid: number, recordedAt?: number): boolean {
  if (!isPidAlive(pid)) return false;
  if (typeof recordedAt !== 'number' || !Number.isFinite(recordedAt)) return true;
  return matchesRecord(pid === process.pid ? selfStartedAt : readProcessStartMs(pid), recordedAt);
}

export async function isRecordedProcessAliveAsync(pid: number, recordedAt?: number): Promise<boolean> {
  if (!isPidAlive(pid)) return false;
  if (typeof recordedAt !== 'number' || !Number.isFinite(recordedAt)) return true;
  if (pid === process.pid) return matchesRecord(selfStartedAt, recordedAt);
  const [command, args] = startTimeQuery(pid);
  return matchesRecord(parseStartTime(await readCliOutput(command, args, QUERY_TIMEOUT_MS)), recordedAt);
}
