import 'dotenv/config';
import { copyFile, cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateDemo } from '../server/demo';
import { modelFromEnvironment } from '../server/model';
import type { CatalogEntry, DemoResult } from '../shared/types';
import { fingerprintSources } from './source-fingerprint';

type EvaluationCase = { id: string; brief: string; repeatOf?: string };
type CaseResult = {
  id: string;
  status: 'pending' | 'running' | 'generated' | 'failed';
  repeatOf?: string;
  durationMs?: number;
  htmlFile?: string;
  errorCode?: string;
  attempt?: number;
  attemptedAt?: string;
  currentStage?: string;
  sourceCommit?: string;
  sourceDigest?: string;
  firstAttemptStatus?: 'generated' | 'failed';
  previousAttempts?: { attempt: number; status: 'generated' | 'failed'; durationMs?: number; errorCode?: string; attemptedAt?: string; sourceCommit?: string; sourceDigest?: string }[];
};
type SafeTrace = {
  id: string;
  attempt?: number;
  startedAt: string;
  stages: { stage: string; elapsedMs: number }[];
  requests: { index: number; task: string; requestCharacters: number; startedAt: string; durationMs?: number; responseFile?: string; httpStatus?: number; contentType?: string; finishReasons?: string[]; formalContentChars?: number; captureStatus?: 'captured' | 'no_formal_content' | 'capture_error' | 'fetch_error'; captureErrorCode?: 'MODEL_RESPONSE_CAPTURE_FAILED' | 'MODEL_FETCH_FAILED' }[];
  captures: Promise<void>[];
  previousAttempts?: CaseResult['previousAttempts'];
  source?: { commit: string; digest: string };
};

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const casesPath = new URL('./demo-diversity-cases.json', import.meta.url);
const cases = JSON.parse(await readFile(casesPath, 'utf8')) as EvaluationCase[];
if (cases.length !== 16 || new Set(cases.map(item => item.id)).size !== cases.length) {
  throw new Error('动效多样性评估必须包含 16 个唯一案例。');
}
if (cases.some(item => !/^[a-z0-9][a-z0-9-]*$/.test(item.id))) {
  throw new Error('案例 ID 只能包含小写字母、数字和连字符。');
}

const relevantSourceFiles = [
  'package.json',
  'package-lock.json',
  'scripts/evaluate-demo-diversity.ts',
  'scripts/source-fingerprint.ts',
  'server/demo.ts',
  'server/demo-photos.ts',
  'server/public-photo.ts',
  'shared/demo-photos.ts',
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
const sourceFingerprint = await fingerprintSources(relevantSourceFiles, ['skills/frontend-design', 'skills/motion-design', 'design-library/visual-assets']);

const configuredModel = modelFromEnvironment();
if (configuredModel?.provider !== 'deepseek') {
  throw new Error('请先在服务端配置 DeepSeek；本脚本不会读取或输出凭据。');
}
const model = configuredModel;

const resumeDir = option('--resume');
const requestedCase = option('--case');
const requestedLimit = option('--limit');
const retryFailed = process.argv.includes('--retry-failed');
const limit = requestedLimit === undefined ? undefined : Number.parseInt(requestedLimit, 10);
if (requestedLimit !== undefined && (!Number.isInteger(limit) || limit! < 1)) throw new Error('--limit 必须是正整数。');
if (requestedCase && !cases.some(item => item.id === requestedCase)) throw new Error(`未知案例：${requestedCase}`);
if (retryFailed && !resumeDir) throw new Error('--retry-failed 只能与 --resume 一起使用。');
const outputDir = resumeDir
  ? path.resolve(resumeDir)
  : path.resolve('artifacts/demo-diversity-evaluation', `run-${Date.now().toString(36)}`);
const htmlDir = path.join(outputDir, 'html');
await mkdir(htmlDir, { recursive: true });
const isolatedRoot = path.join(outputDir, 'isolated-root');
const entries: CatalogEntry[] = JSON.parse(await readFile('data/catalog.json', 'utf8'));
const previousReport = resumeDir
  ? JSON.parse(await readFile(path.join(outputDir, 'generation-report.json'), 'utf8')) as { results?: CaseResult[]; generatedAt?: string; sourceInvocations?: { startedAt: string; commit: string; digest: string; retryFailed?: boolean }[] }
  : undefined;
const previousById = new Map((previousReport?.results || []).map(item => [item.id, item]));
const results: CaseResult[] = cases.map(item => {
  const previous = previousById.get(item.id);
  if (!previous) return { id: item.id, status: 'pending', ...(item.repeatOf ? { repeatOf: item.repeatOf } : {}) };
  const { id: _id, repeatOf: _repeatOf, ...rest } = previous;
  return { ...rest, id: item.id, ...(item.repeatOf ? { repeatOf: item.repeatOf } : {}) };
});
const generatedAt = previousReport?.generatedAt || new Date().toISOString();
const sourceInvocations = [
  ...(previousReport?.sourceInvocations || []),
  { startedAt: new Date().toISOString(), commit: sourceFingerprint.commit, digest: sourceFingerprint.digest, retryFailed },
];

async function writeReport() {
  const attempted = results.filter(item => item.status !== 'pending');
  const sourceDigests = [...new Set(attempted.flatMap(item => item.sourceDigest ? [item.sourceDigest] : []))];
  const missingSourceDigestCaseIds = attempted.filter(item => !item.sourceDigest).map(item => item.id);
  const firstStatus = (item: CaseResult) => item.firstAttemptStatus
    || item.previousAttempts?.find(previous => previous.attempt === 1)?.status
    || ((item.attempt ?? 1) === 1 && (item.status === 'generated' || item.status === 'failed') ? item.status : undefined);
  const firstGenerated = results.filter(item => firstStatus(item) === 'generated').length;
  const firstFailed = results.filter(item => firstStatus(item) === 'failed').length;
  await writeFile(path.join(outputDir, 'generation-report.json'), JSON.stringify({
    schemaVersion: 1,
    generatedAt,
    updatedAt: new Date().toISOString(),
    model: model.name,
    totalPlanned: cases.length,
    generated: results.filter(item => item.status === 'generated').length,
    running: results.filter(item => item.status === 'running').length,
    failed: results.filter(item => item.status === 'failed').length,
    pending: results.filter(item => item.status === 'pending').length,
    renderedPageVerified: false,
    motionAudit: 'not_run',
    source: sourceFingerprint,
    sourceInvocations,
    sourceVersionCoverage: {
      digests: sourceDigests,
      missingSourceDigestCaseIds,
      mixed: sourceDigests.length > 1 || (sourceDigests.length > 0 && missingSourceDigestCaseIds.length > 0),
      singleVersionVerified: sourceDigests.length === 1 && missingSourceDigestCaseIds.length === 0,
    },
    outcomeRates: {
      firstAttempt: { generated: firstGenerated, failed: firstFailed, unresolved: cases.length - firstGenerated - firstFailed, total: cases.length, failureRate: firstFailed / cases.length },
      latest: { generated: results.filter(item => item.status === 'generated').length, failed: results.filter(item => item.status === 'failed').length, pending: results.filter(item => item.status === 'pending' || item.status === 'running').length, total: cases.length },
    },
    results,
  }, null, 2));
}

const traceWriteQueues = new WeakMap<SafeTrace, Promise<void>>();
async function persistTrace(trace: SafeTrace) {
  const { captures: _captures, ...safe } = trace;
  const snapshot = JSON.stringify(safe, null, 2);
  const write = (traceWriteQueues.get(trace) ?? Promise.resolve()).then(() =>
    writeFile(path.join(outputDir, 'cases', trace.id, 'trace.json'), snapshot));
  traceWriteQueues.set(trace, write);
  await write;
}

function responseEvidence(raw: string, contentType: string) {
  try {
    if (contentType.includes('text/event-stream')) {
      const content: string[] = [];
      const finishReasons = new Set<string>();
      for (const data of raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).filter(data => data && data !== '[DONE]')) {
        try {
          const body = JSON.parse(data);
          for (const choice of body.choices || []) {
            if (typeof choice.delta?.content === 'string') content.push(choice.delta.content);
            if (typeof choice.finish_reason === 'string') finishReasons.add(choice.finish_reason);
          }
        } catch { /* Malformed frames do not expose raw content. */ }
      }
      return { content: content.join(''), finishReasons: [...finishReasons] };
    }
    const body = JSON.parse(raw);
    const content = typeof body.choices?.[0]?.message?.content === 'string' ? body.choices[0].message.content : '';
    const finishReasons = [...new Set<string>((body.choices || []).flatMap((choice: { finish_reason?: unknown }) => typeof choice.finish_reason === 'string' ? [choice.finish_reason] : []))];
    return { content, finishReasons };
  } catch { return { content: '', finishReasons: [] }; }
}

let activeTrace: SafeTrace | undefined;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const trace = activeTrace;
  let task = 'model-request';
  if (trace && typeof init?.body === 'string') {
    try {
      const body = JSON.parse(init.body);
      const userMessage = [...(body.messages || [])].reverse().find((message: { role?: string }) => message.role === 'user');
      const context = typeof userMessage?.content === 'string' ? JSON.parse(userMessage.content) : undefined;
      if (typeof context?.task === 'string' && /^[a-z0-9_-]{1,80}$/i.test(context.task)) task = context.task;
    } catch { /* Only safe task metadata is retained. */ }
  }
  const request: SafeTrace['requests'][number] | undefined = trace ? {
    index: trace.requests.length + 1,
    task,
    requestCharacters: typeof init?.body === 'string' ? init.body.length : 0,
    startedAt: new Date().toISOString(),
  } : undefined;
  if (trace && request) {
    trace.requests.push(request);
    await persistTrace(trace);
  }
  const startedAt = Date.now();
  let response: Response;
  try { response = await nativeFetch(input, init); }
  catch (error) {
    if (trace && request) {
      request.durationMs = Date.now() - startedAt;
      request.captureStatus = 'fetch_error';
      request.captureErrorCode = 'MODEL_FETCH_FAILED';
      await persistTrace(trace);
    }
    throw error;
  }
  if (trace && request) {
    request.httpStatus = response.status;
    request.contentType = response.headers.get('content-type') || '';
    const capture = response.clone().text().then(async raw => {
      request.durationMs = Date.now() - startedAt;
      const { content, finishReasons } = responseEvidence(raw, request.contentType || '');
      request.finishReasons = finishReasons;
      request.formalContentChars = content.length;
      request.captureStatus = content.trim() ? 'captured' : 'no_formal_content';
      if (content.trim()) {
        const safeTask = request.task.replace(/[^a-z0-9_-]/gi, '-');
        request.responseFile = `${request.index}-${safeTask}-response.txt`;
        await writeFile(path.join(outputDir, 'cases', trace.id, request.responseFile), content);
      }
      await persistTrace(trace);
    }).catch(async () => {
      request.durationMs = Date.now() - startedAt;
      request.captureStatus = 'capture_error';
      request.captureErrorCode = 'MODEL_RESPONSE_CAPTURE_FAILED';
      await persistTrace(trace);
    });
    trace.captures.push(capture);
  }
  return response;
};

async function prepareIsolatedRoot() {
  await mkdir(path.join(isolatedRoot, 'data', 'case-knowledge'), { recursive: true });
  await mkdir(path.join(isolatedRoot, 'docs', 'coze-knowledge'), { recursive: true });
  for (const source of ['reactbits', 'aceternity', '60fps']) {
    await copyFile(`data/case-knowledge/${source}.json`, path.join(isolatedRoot, 'data', 'case-knowledge', `${source}.json`));
  }
  for (const name of ['design-pages.json', 'design-components.json']) {
    await copyFile(`data/${name}`, path.join(isolatedRoot, 'data', name));
  }
  await copyFile('docs/coze-knowledge/01-设计与使用规则.txt', path.join(isolatedRoot, 'docs', 'coze-knowledge', '01-设计与使用规则.txt'));
  await cp('design-library/pages', path.join(isolatedRoot, 'design-library', 'pages'), { recursive: true });
}

function safeResult(result: DemoResult, htmlFile: string) {
  return {
    status: result.status,
    message: result.message,
    pagePlan: result.pagePlan,
    htmlFile,
    htmlCharacters: result.html.length,
    developerPromptCharacters: result.developerPrompt.length,
  };
}

async function archiveFailedAttempt(index: number) {
  const previous = results[index];
  if (previous.status !== 'failed') return;
  const fixedId = cases[index].id;
  if (previous.id !== fixedId) throw new Error('报告案例 ID 与固定评估案例不一致。');
  const attempt = previous.attempt ?? 1;
  const resolvedOutputDir = path.resolve(outputDir);
  const archiveDir = path.resolve(outputDir, 'attempts', fixedId, `attempt-${attempt}`);
  const caseDir = path.resolve(outputDir, 'cases', fixedId);
  const archivedCaseDir = path.resolve(archiveDir, 'case');
  for (const target of [archiveDir, caseDir, archivedCaseDir]) {
    const relative = path.relative(resolvedOutputDir, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('拒绝在评估输出目录之外归档失败案例。');
    }
  }
  await mkdir(path.dirname(archiveDir), { recursive: true });
  await mkdir(archiveDir);
  try { await rename(caseDir, archivedCaseDir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await writeFile(path.join(archiveDir, 'case-report.json'), JSON.stringify(previous, null, 2));
  const archived = {
    attempt,
    status: 'failed' as const,
    ...(previous.durationMs !== undefined ? { durationMs: previous.durationMs } : {}),
    ...(previous.errorCode ? { errorCode: previous.errorCode } : {}),
    ...(previous.attemptedAt ? { attemptedAt: previous.attemptedAt } : {}),
    ...(previous.sourceCommit ? { sourceCommit: previous.sourceCommit } : {}),
    ...(previous.sourceDigest ? { sourceDigest: previous.sourceDigest } : {}),
  };
  results[index] = {
    id: fixedId,
    status: 'pending',
    ...(previous.repeatOf ? { repeatOf: previous.repeatOf } : {}),
    attempt: attempt + 1,
    firstAttemptStatus: previous.firstAttemptStatus || (attempt === 1 ? 'failed' : undefined),
    previousAttempts: [...(previous.previousAttempts || []), archived],
  };
  await writeReport();
}

console.log(JSON.stringify({ outputDir, cases: cases.map(item => item.id) }));
if (!resumeDir) {
  await prepareIsolatedRoot();
  await writeFile(path.join(outputDir, 'cases.json'), JSON.stringify(cases, null, 2));
  await writeReport();
}

// Sequential generation intentionally shares only this run's history so later pages can avoid earlier choices.
if (retryFailed) {
  for (let index = 0; index < results.length; index += 1) {
    if (results[index].status === 'failed' && (!requestedCase || results[index].id === requestedCase)) await archiveFailedAttempt(index);
  }
  await writeReport();
}
const pendingIndexes = cases
  .map((_item, index) => index)
  .filter(index => results[index].status === 'pending')
  .filter(index => !requestedCase || cases[index].id === requestedCase)
  .slice(0, limit ?? cases.length);
try {
for (const index of pendingIndexes) {
  const item = cases[index];
  const attempt = results[index].attempt ?? 1;
  const previousAttempts = results[index].previousAttempts;
  const firstAttemptStatus = results[index].firstAttemptStatus;
  const startedAt = Date.now();
  const attemptedAt = new Date().toISOString();
  const caseDir = path.join(outputDir, 'cases', item.id);
  await mkdir(caseDir, { recursive: true });
  const trace: SafeTrace = {
    id: item.id,
    attempt,
    startedAt: attemptedAt,
    stages: [{ stage: 'design-planning', elapsedMs: 0 }],
    requests: [],
    captures: [],
    ...(previousAttempts?.length ? { previousAttempts } : {}),
    source: { commit: sourceFingerprint.commit, digest: sourceFingerprint.digest },
  };
  activeTrace = trace;
  let currentStage = 'design-planning';
  let traceWrites = Promise.resolve();
  const onMessage = (message: string) => {
    const stage = message.startsWith('正在规划') ? 'design-planning'
      : message.startsWith('正在独立审查') ? 'design-review'
        : message.startsWith('正在为当前用途') ? 'design-diversity-repair'
          : message.startsWith('设计提示词已通过') ? 'html-generation'
            : message.startsWith('正在校验并修正页面') ? 'html-validation-repair'
              : 'html-generation-stream';
    if (stage === currentStage) return;
    currentStage = stage;
    results[index].currentStage = stage;
    trace.stages.push({ stage, elapsedMs: Date.now() - startedAt });
    console.log(JSON.stringify({ id: item.id, status: 'running', stage }));
    traceWrites = traceWrites.then(() => Promise.all([writeReport(), persistTrace(trace)]).then(() => undefined));
  };
  results[index] = {
    id: item.id,
    status: 'running',
    ...(item.repeatOf ? { repeatOf: item.repeatOf } : {}),
    attempt,
    attemptedAt,
    currentStage,
    sourceCommit: sourceFingerprint.commit,
    sourceDigest: sourceFingerprint.digest,
    ...(firstAttemptStatus ? { firstAttemptStatus } : {}),
    ...(previousAttempts?.length ? { previousAttempts } : {}),
  };
  await Promise.all([writeReport(), persistTrace(trace)]);
  console.log(JSON.stringify({ id: item.id, status: 'running', stage: currentStage }));
  try {
      const result = await generateDemo(model, {
        task: 'generate_demo',
        brief: item.brief,
        selections: [],
        conversationId: `demo-diversity-${item.id}`,
      }, entries, isolatedRoot, { onMessage });
      await traceWrites;
      await Promise.all(trace.captures);
      if (result.status !== 'ready' || !result.html.trim()) throw Object.assign(new Error('页面未生成'), { code: 'DEMO_NOT_READY' });
      const relativeHtml = path.posix.join('html', `${item.id}.html`);
      await writeFile(path.join(outputDir, relativeHtml), result.html);
      await writeFile(path.join(caseDir, 'approved-developer-prompt.md'), result.developerPrompt);
      await writeFile(path.join(outputDir, `${item.id}-result.json`), JSON.stringify({
        id: item.id,
        attempt,
        brief: item.brief,
        ...(item.repeatOf ? { repeatOf: item.repeatOf } : {}),
        ...(previousAttempts?.length ? { previousAttempts } : {}),
        source: { commit: sourceFingerprint.commit, digest: sourceFingerprint.digest },
        result: safeResult(result, relativeHtml),
      }, null, 2));
      results[index] = {
        id: item.id,
        status: 'generated',
        ...(item.repeatOf ? { repeatOf: item.repeatOf } : {}),
        durationMs: Date.now() - startedAt,
        htmlFile: relativeHtml,
        attempt,
        attemptedAt,
        currentStage: 'complete',
        sourceCommit: sourceFingerprint.commit,
        sourceDigest: sourceFingerprint.digest,
        firstAttemptStatus: firstAttemptStatus || (attempt === 1 ? 'generated' : undefined),
        ...(previousAttempts?.length ? { previousAttempts } : {}),
      };
  } catch (error) {
      await traceWrites;
      await Promise.all(trace.captures);
      results[index] = {
        id: item.id,
        status: 'failed',
        ...(item.repeatOf ? { repeatOf: item.repeatOf } : {}),
        durationMs: Date.now() - startedAt,
        errorCode: (error as { code?: string }).code || 'EVALUATION_FAILED',
        attempt,
        attemptedAt,
        currentStage,
        sourceCommit: sourceFingerprint.commit,
        sourceDigest: sourceFingerprint.digest,
        firstAttemptStatus: firstAttemptStatus || (attempt === 1 ? 'failed' : undefined),
        ...(previousAttempts?.length ? { previousAttempts } : {}),
      };
  }
  activeTrace = undefined;
  await writeReport();
  console.log(JSON.stringify(results[index]));
}
} finally {
  activeTrace = undefined;
  globalThis.fetch = nativeFetch;
}

if (results.some(item => item.status === 'failed')) process.exitCode = 1;
