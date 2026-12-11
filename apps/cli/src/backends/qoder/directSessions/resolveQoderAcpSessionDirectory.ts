import { lstat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';

import { readJsonlFileForward } from '@/api/directSessions/filePaging/jsonlForwardReader';
import { readOptionalFlagValue } from '@/cli/sessionStartArgs';

export async function resolveQoderAcpSessionDirectory(params: Readonly<{
  command: string;
  args: readonly string[];
  sessionId: string;
  resolveEnvironment: () => NodeJS.ProcessEnv;
  signal: AbortSignal;
}>): Promise<string | null> {
  const launcher = basename(params.command).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
  const isChinaCli = launcher === 'qoderclicn' || launcher === 'qodercn';
  if (launcher !== 'qodercli' && !isChinaCli) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(params.sessionId)) return null;

  const env = params.resolveEnvironment();
  const prefix = isChinaCli ? 'QODERCN' : 'QODER';
  const home = env[`${prefix}_CLI_HOME`] || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
  const configName = env[`${prefix}_CONFIG_DIR_NAME`]?.normalize('NFC') || (isChinaCli ? '.qoder-cn' : '.qoder');
  const explicitConfig = readOptionalFlagValue([...params.args], '--config-dir')
    ?? params.args.find((arg) => arg.startsWith('--config-dir='))?.slice('--config-dir='.length)
    ?? env[`${prefix}_CONFIG_DIR`];
  if (!explicitConfig && (configName === '.' || configName === '..' || /[/\\]/.test(configName))) return null;
  const projects = resolve(explicitConfig || join(home, configName), 'projects');
  const projectEntries = await readdir(projects, { withFileTypes: true }).catch(() => []);

  // Qoder can list sessions without a cwd, but session/load is scoped to the
  // original project. The project folder's encoded name is not reversible.
  for (const entry of projectEntries) {
    params.signal.throwIfAborted();
    if (!entry.isDirectory()) continue;
    const filePath = join(projects, entry.name, `${params.sessionId}.jsonl`);
    if (!(await lstat(filePath).catch(() => null))?.isFile()) continue;

    let offsetBytes = 0;
    while (true) {
      params.signal.throwIfAborted();
      const page = await readJsonlFileForward({ filePath, offsetBytes, maxBytes: 256 * 1024, maxItems: 32 });
      for (const { value } of page.items) {
        const record = value as { sessionId?: unknown; cwd?: unknown } | null;
        if (record?.sessionId === params.sessionId && typeof record.cwd === 'string' && isAbsolute(record.cwd)) {
          return record.cwd;
        }
      }
      if (page.reachedEnd || page.nextOffsetBytes <= offsetBytes) break;
      offsetBytes = page.nextOffsetBytes;
    }
  }
  return null;
}
