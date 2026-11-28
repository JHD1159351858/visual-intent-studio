import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const item = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(item) : [item];
  }));
  return files.flat();
}

export async function fingerprintSources(sourceFiles: readonly string[], resourceDirectories: readonly string[]) {
  const resourceFiles = (await Promise.all(resourceDirectories.map(filesUnder))).flat();
  const paths = [...new Set([...sourceFiles, ...resourceFiles])].sort((a, b) => a.localeCompare(b));
  const files = await Promise.all(paths.map(async file => ({ path: file.replaceAll('\\', '/'), content: await readFile(file) })));
  const digest = createHash('sha256');
  for (const file of files) digest.update(file.path).update('\0').update(file.content).update('\0');
  let commit = 'unavailable';
  try { commit = (await execFile('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })).stdout.trim(); }
  catch { /* The content digest remains authoritative. */ }
  return {
    commit,
    digest: digest.digest('hex'),
    files: files.map(file => ({ path: file.path, sha256: createHash('sha256').update(file.content).digest('hex') })),
  };
}
