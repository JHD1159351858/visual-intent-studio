import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadLatestSuccessfulRepair, nextRepairAttempt, validateRepairFeedback } from '../scripts/repair-demo-evaluation';

const temporaryRoots: string[] = [];
afterEach(async () => Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true }))));

async function writeRepair(root: string, attempt: number, metadata: Record<string, unknown>, html = '<main>修订</main>') {
  const directory = path.join(root, String(attempt));
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'metadata.json'), JSON.stringify({ attempt, ...metadata }));
  await writeFile(path.join(directory, 'result.html'), html);
  await writeFile(path.join(directory, 'result.json'), JSON.stringify({
    status: 'ready', message: `attempt-${attempt}`, pagePlan: { title: '修订页', sections: [] }, developerPrompt: '修订提示词', htmlFile: 'result.html',
  }));
}

describe('demo repair evaluation helpers', () => {
  it('allocates the next immutable numeric attempt directory', () => {
    expect(nextRepairAttempt(['1', '3', 'notes', '02'])).toBe(4);
    expect(nextRepairAttempt([])).toBe(1);
  });

  it('accepts bounded plain-text feedback and trims its outer whitespace', () => {
    expect(validateRepairFeedback('  修复减少动态，同时强化化学方程式和物质状态标识。\n')).toBe('修复减少动态，同时强化化学方程式和物质状态标识。');
  });

  it.each(['', '   ', '包含\u0000控制字符', 'x'.repeat(12_001)])('rejects unsafe or unbounded feedback', value => {
    expect(() => validateRepairFeedback(value)).toThrow();
  });

  it('loads the newest successful repair whose original and result hashes match', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'demo-repair-latest-'));
    temporaryRoots.push(root);
    const originalHash = createHash('sha256').update('original').digest('hex');
    const validHtml = '<main>保留此前修复</main>';
    await writeRepair(root, 1, {
      status: 'succeeded', originalHtmlSha256: originalHash,
      resultHtmlSha256: createHash('sha256').update(validHtml).digest('hex'),
    }, validHtml);
    await writeRepair(root, 2, { status: 'succeeded', originalHtmlSha256: originalHash, resultHtmlSha256: 'mismatch' });
    await writeRepair(root, 3, { status: 'failed', originalHtmlSha256: originalHash, resultHtmlSha256: createHash('sha256').update('<main>修订</main>').digest('hex') });

    const latest = await loadLatestSuccessfulRepair(root, originalHash);

    expect(latest?.attempt).toBe(1);
    expect(latest?.previous.html).toBe(validHtml);
    expect(latest?.previous.message).toBe('attempt-1');
    expect(latest?.htmlSha256).toBe(createHash('sha256').update(validHtml).digest('hex'));
  });

  it('returns no previous repair when no successful hash-matching result exists', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'demo-repair-none-'));
    temporaryRoots.push(root);
    await writeRepair(root, 1, { status: 'succeeded', originalHtmlSha256: 'wrong-original', resultHtmlSha256: 'wrong-result' });
    await expect(loadLatestSuccessfulRepair(root, 'expected-original')).resolves.toBeUndefined();
  });
});
