import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateDemo } from '../server/demo';
import { modelFromEnvironment } from '../server/model';
import type { CatalogEntry, DemoResult } from '../shared/types';
import { fingerprintSources } from './source-fingerprint';

export function nextRepairAttempt(names: string[]): number {
  const attempts = names.filter(name => /^[1-9]\d*$/.test(name)).map(Number);
  return attempts.length ? Math.max(...attempts) + 1 : 1;
}

export function validateRepairFeedback(value: string): string {
  const feedback = value.trim();
  if (!feedback || feedback.length > 12_000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(feedback)) {
    throw new Error('修订反馈必须是 1 至 12000 字符的安全纯文本。');
  }
  return feedback;
}

export async function loadLatestSuccessfulRepair(repairsRoot: string, originalHtmlSha256: string) {
  const entries = await readdir(repairsRoot, { withFileTypes: true }).catch(() => []);
  const attempts = entries
    .filter(entry => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name))
    .map(entry => Number(entry.name))
    .sort((left, right) => right - left);
  for (const attempt of attempts) {
    const directory = path.join(repairsRoot, String(attempt));
    try {
      const metadata = JSON.parse(await readFile(path.join(directory, 'metadata.json'), 'utf8')) as {
        attempt?: number; status?: string; originalHtmlSha256?: string; resultHtmlSha256?: string;
      };
      const stored = JSON.parse(await readFile(path.join(directory, 'result.json'), 'utf8')) as {
        status?: DemoResult['status']; message?: string; pagePlan?: DemoResult['pagePlan']; developerPrompt?: string; htmlFile?: string;
      };
      const html = await readFile(path.join(directory, 'result.html'), 'utf8');
      const htmlSha256 = sha256(html);
      if (metadata.status !== 'succeeded' || metadata.attempt !== attempt
        || metadata.originalHtmlSha256 !== originalHtmlSha256 || metadata.resultHtmlSha256 !== htmlSha256
        || stored.status !== 'ready' || stored.htmlFile !== 'result.html' || typeof stored.message !== 'string'
        || !stored.pagePlan || typeof stored.developerPrompt !== 'string') continue;
      return {
        attempt,
        htmlSha256,
        previous: { status: 'ready', message: stored.message, pagePlan: stored.pagePlan, developerPrompt: stored.developerPrompt, html } satisfies DemoResult,
      };
    } catch { /* Invalid or incomplete attempts cannot become the revision base. */ }
  }
  return undefined;
}

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const sourceFiles = [
  'package.json',
  'package-lock.json',
  'scripts/repair-demo-evaluation.ts',
  'scripts/source-fingerprint.ts',
  'server/demo.ts',
  'server/design-prompt.ts',
  'server/design-planning.ts',
  'server/deepseek.ts',
  'server/deepseek-tools.ts',
  'server/model.ts',
  'server/design-skills.ts',
  'server/design-library.ts',
  'server/case-knowledge.ts',
  'server/selection-diversity.ts',
  'server/selection-history.ts',
  'server/motion-design.ts',
  'shared/design-planning.ts',
  'shared/motion-design.ts',
  'shared/motion.ts',
  'shared/types.ts',
] as const;

type OriginalResultFile = {
  result?: {
    status?: DemoResult['status'];
    message?: string;
    pagePlan?: DemoResult['pagePlan'];
    htmlFile?: string;
  };
};

async function main() {
  const runValue = option('--run');
  const caseId = option('--case');
  const feedbackValue = option('--feedback');
  const fromLatest = process.argv.includes('--from-latest');
  if (!runValue || !caseId || !feedbackValue) throw new Error('用法：tsx scripts/repair-demo-evaluation.ts --run <目录> --case <id> --feedback <文件> [--from-latest]');
  const runDir = path.resolve(runValue);
  const feedbackPath = path.resolve(feedbackValue);
  const cases = JSON.parse(await readFile(path.join(runDir, 'cases.json'), 'utf8')) as { id: string; brief: string }[];
  const selectedCase = cases.find(item => item.id === caseId);
  if (!selectedCase) throw new Error(`评估案例不存在：${caseId}`);
  const generation = JSON.parse(await readFile(path.join(runDir, 'generation-report.json'), 'utf8')) as { results?: { id: string; status: string; htmlFile?: string; sourceDigest?: string }[] };
  const generated = generation.results?.find(item => item.id === caseId);
  if (generated?.status !== 'generated' || !generated.htmlFile) throw new Error('只允许修订已成功生成且仍有原始 HTML 的案例。');

  const originalFile = JSON.parse(await readFile(path.join(runDir, `${caseId}-result.json`), 'utf8')) as OriginalResultFile;
  const original = originalFile.result;
  if (original?.status !== 'ready' || !original.pagePlan || typeof original.message !== 'string') throw new Error('原始生成结果不完整，不能构造 revise_demo.previous。');
  const originalHtmlPath = path.resolve(runDir, generated.htmlFile);
  const originalHtml = await readFile(originalHtmlPath, 'utf8');
  const originalDeveloperPrompt = await readFile(path.join(runDir, 'cases', caseId, 'approved-developer-prompt.md'), 'utf8');
  const originalHtmlSha256 = sha256(originalHtml);
  let previous: DemoResult = { status: 'ready', message: original.message, pagePlan: original.pagePlan, html: originalHtml, developerPrompt: originalDeveloperPrompt };
  let previousRepairAttempt: number | null = null;
  let previousHtmlSha256 = originalHtmlSha256;
  const repairsRoot = path.join(runDir, 'repairs', caseId);
  await mkdir(repairsRoot, { recursive: true });
  if (fromLatest) {
    const latest = await loadLatestSuccessfulRepair(repairsRoot, originalHtmlSha256);
    if (latest) {
      previous = latest.previous;
      previousRepairAttempt = latest.attempt;
      previousHtmlSha256 = latest.htmlSha256;
    }
  }
  const feedback = validateRepairFeedback(await readFile(feedbackPath, 'utf8'));
  const model = modelFromEnvironment();
  if (model?.provider !== 'deepseek') throw new Error('请先在服务端配置 DeepSeek；本脚本不会读取或输出凭据。');
  const entries: CatalogEntry[] = JSON.parse(await readFile('data/catalog.json', 'utf8'));
  const isolatedRoot = path.join(runDir, 'isolated-root');
  const attempt = nextRepairAttempt(await readdir(repairsRoot));
  const attemptDir = path.join(repairsRoot, String(attempt));
  await mkdir(attemptDir);
  const source = await fingerprintSources(sourceFiles, ['skills/frontend-design', 'skills/motion-design']);
  const startedAt = new Date().toISOString();
  const started = Date.now();
  let stage = 'html-revision';
  const metadata = {
    schemaVersion: 1,
    caseId,
    attempt,
    status: 'running',
    startedAt,
    originalHtmlFile: path.relative(runDir, originalHtmlPath).replaceAll('\\', '/'),
    originalHtmlSha256,
    previousRepairAttempt,
    previousHtmlSha256,
    originalSourceDigest: generated.sourceDigest || null,
    source,
    feedbackFile: 'feedback.txt',
    feedbackSha256: sha256(feedback),
    feedbackCharacters: feedback.length,
    stage,
  };
  await writeFile(path.join(attemptDir, 'feedback.txt'), feedback);
  await writeFile(path.join(attemptDir, 'metadata.json'), JSON.stringify(metadata, null, 2));
  console.log(JSON.stringify({ caseId, attempt, status: 'running', stage, output: attemptDir }));

  try {
    const result = await generateDemo(model, {
      task: 'revise_demo',
      brief: selectedCase.brief,
      selections: [],
      previous,
      changeRequest: feedback,
      conversationId: `demo-diversity-${caseId}`,
    }, entries, isolatedRoot, {
      onMessage: message => {
        const next = message.startsWith('正在校验并修正页面') ? 'html-validation-repair' : 'html-revision-stream';
        if (next !== stage) { stage = next; console.log(JSON.stringify({ caseId, attempt, status: 'running', stage })); }
      },
    });
    if (result.status !== 'ready' || !result.html.trim() || !result.pagePlan) throw Object.assign(new Error('修订没有返回可审计页面'), { code: 'REPAIR_NOT_READY' });
    await writeFile(path.join(attemptDir, 'result.html'), result.html);
    await writeFile(path.join(attemptDir, 'result.json'), JSON.stringify({
      status: result.status,
      message: result.message,
      pagePlan: result.pagePlan,
      developerPrompt: result.developerPrompt,
      htmlFile: 'result.html',
    }, null, 2));
    const completed = {
      ...metadata,
      status: 'succeeded',
      stage: 'complete',
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      resultHtmlSha256: sha256(result.html),
    };
    await writeFile(path.join(attemptDir, 'metadata.json'), JSON.stringify(completed, null, 2));
    console.log(JSON.stringify({ caseId, attempt, status: 'succeeded', durationMs: completed.durationMs, output: attemptDir }));
  } catch (error) {
    const failed = {
      ...metadata,
      status: 'failed',
      stage,
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      errorCode: (error as { code?: string }).code || 'REPAIR_FAILED',
    };
    await writeFile(path.join(attemptDir, 'metadata.json'), JSON.stringify(failed, null, 2));
    console.log(JSON.stringify({ caseId, attempt, status: 'failed', errorCode: failed.errorCode, durationMs: failed.durationMs, output: attemptDir }));
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) await main();
