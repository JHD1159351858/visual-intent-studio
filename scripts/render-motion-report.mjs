import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { summarizeMotionBatch } from './motion-fingerprint.mjs';

const runIndex = process.argv.indexOf('--run');
if (runIndex < 0 || !process.argv[runIndex + 1]) throw Error('用法：node scripts/render-motion-report.mjs --run <运行目录>');
const run = await realpath(path.resolve(process.argv[runIndex + 1]));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sensitive = text => /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{35,})\b|Bearer\s+[A-Za-z0-9._~+/-]{24,}/i.test(text);
const href = relative => relative.split('/').map(encodeURIComponent).join('/');

async function file(relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\') || relative.split('/').some(part => part === '..' || part === '.') || /^[a-z][a-z0-9+.-]*:|^\//i.test(relative) || /[\0?#]/.test(relative)) return null;
  try {
    const absolute = await realpath(path.join(run, relative));
    const child = path.relative(run, absolute);
    if (!child || child.startsWith('..') || path.isAbsolute(child)) return null;
    const info = await stat(absolute);
    if (!info.isFile()) return null;
    const bytes = await readFile(absolute);
    return { path: relative, href: href(relative), bytes, mtime: info.mtimeMs };
  } catch { return null; }
}

async function json(relative) {
  const source = await file(relative);
  if (!source) return null;
  try { return { ...source, data: JSON.parse(source.bytes.toString('utf8')) }; } catch { return null; }
}
const text = (value, limit = 600) => {
  const result = typeof value === 'string' ? value.slice(0, limit) : '';
  return sensitive(result) ? '内容含敏感标记，未展示' : result;
};
const safeLink = source => source && !sensitive(source.bytes.toString('utf8')) && !/"(?:reasoning_content|rawResponse|raw_response|formalResponse|trace|authorization|access_token)"\s*:/i.test(source.bytes.toString('utf8')) ? { label: source.path, href: source.href } : null;
const casesFile = await json('cases.json');
const cases = casesFile?.data;
if (!Array.isArray(cases) || cases.length !== 16 || new Set(cases.map(item => item.id)).size !== 16 || cases.some(item => !/^[a-z0-9][a-z0-9-]*$/.test(item.id) || typeof item.brief !== 'string')) throw Error('运行目录的 cases.json 必须含16个唯一、有效的案例。');
const generation = await json('generation-report.json');
const generated = new Map((Array.isArray(generation?.data?.results) ? generation.data.results : []).map(item => [item.id, item]));
const titles = {
  'physics-interference': '物理 · 干涉', 'chemistry-reaction': '化学 · 反应', 'biology-structure': '生物 · 结构',
  'history-evidence': '历史 · 证据', 'poetry-reading': '古诗词 · 阅读', 'music-rhythm': '音乐 · 节奏',
  'statistics-regression': '统计 · 回归', 'mechanical-assembly': '机械 · 装配', portfolio: '个人作品集',
  'ecommerce-product': '音箱产品', event: '校园创意节', travel: '泉州旅行', saas: '团队知识库', recipe: '番茄炖牛腩',
  'physics-interference-repeat': '物理干涉 · 同需求复测', 'history-evidence-repeat': '历史证据 · 同需求复测',
};
const validStatus = status => ['generated', 'failed', 'running', 'pending'].includes(status) ? status : 'unknown';
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(value) ? value : '';
const folders = ['motion-evidence', 'motion-evidence-repairs'];
const reports = new Map(await Promise.all(folders.map(async folder => [folder, await json(folder + '/motion-report.json')])));
const frameNames = new Map(await Promise.all(folders.map(async folder => [folder, await readdir(path.join(run, folder, 'frames')).catch(() => [])])));
const longestIds = cases.map(item => item.id).sort((left, right) => right.length - left.length);

async function preview(source, kind, extra = {}) {
  if (!source) return null;
  const html = source.bytes.toString('utf8');
  if (sensitive(html) || !/<!doctype\s+html/i.test(html) || !/<head\b/i.test(html) || !/<body\b/i.test(html)) return null;
  return { kind, html, sha256: hash(source.bytes), mtime: source.mtime, file: { label: source.path, href: source.href }, ...extra };
}

async function repairVersions(item, original) {
  const directory = 'repairs/' + item.id;
  const directories = await readdir(path.join(run, directory), { withFileTypes: true }).catch(() => []);
  const attempts = directories.filter(entry => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name) && Number.isSafeInteger(Number(entry.name))).map(entry => Number(entry.name)).sort((a, b) => b - a);
  let latest = null; let validCount = 0; const records = [];
  for (const attempt of attempts) {
    const base = directory + '/' + attempt + '/';
    const metadata = (await json(base + 'metadata.json'))?.data;
    const result = (await json(base + 'result.json'))?.data;
    const source = await file(base + 'result.html');
    const digest = metadata?.source?.digest || metadata?.sourceDigest;
    records.push({ attempt, status: text(metadata?.status, 30), kind: metadata?.source?.kind === 'manual' ? 'manual' : 'model', metadata: base + 'metadata.json', htmlSha256: source ? hash(source.bytes) : null });
    if (!original || metadata?.status !== 'succeeded' || metadata?.caseId !== item.id || metadata?.attempt !== attempt || !/^[a-f0-9]{64}$/i.test(digest || '') || metadata.originalHtmlSha256 !== original.sha256 || !source || metadata.resultHtmlSha256 !== hash(source.bytes) || result?.status !== 'ready' || result.htmlFile !== 'result.html') continue;
    const candidate = await preview(source, 'repair', { attempt, sourceDigest: digest, manual: metadata.source?.kind === 'manual' });
    if (!candidate) continue;
    validCount += 1;
    latest ??= candidate;
  }
  return { attempts: attempts.length, validCount, latest, records };
}

function sourceMatches(source, variant) {
  if (!source || !variant || source.kind !== variant.kind) return false;
  if (variant.kind === 'repair' && (source.attempt !== variant.attempt || source.sourceDigest !== variant.sourceDigest)) return false;
  if (source.htmlSha256 && source.htmlSha256 !== variant.sha256) return false;
  return true;
}

async function browserEvidence(item, variant) {
  if (!variant) return { status: 'unknown', note: '没有可预览的有效版本', links: [] };
  const available = [];
  for (const folder of folders) {
    const evidence = await json(folder + '/' + item.id + '.json');
    if (evidence?.data?.id === item.id && sourceMatches(evidence.data.htmlSource, variant) && (!evidence.data.htmlSha256 || evidence.data.htmlSha256 === variant.sha256) && evidence.mtime >= variant.mtime) available.push({ folder, evidence });
  }
  available.sort((left, right) => right.evidence.mtime - left.evidence.mtime);
  if (!available.length) return { status: 'unknown', note: '当前版本待浏览器实测', links: [] };
  const { folder, evidence } = available[0];
  const data = evidence.data;
  const links = [safeLink(evidence)].filter(Boolean);
  const images = frameNames.get(folder).filter(name => /\.(?:png|jpe?g|webp)$/i.test(name) && longestIds.find(id => name.startsWith(id + '-')) === item.id);
  const representative = [...images.filter(name => /-(?:auto-0|mobile-0|pause-1|reduced-1)\./.test(name)), ...images].filter((name, index, all) => all.indexOf(name) === index).slice(0, 4);
  for (const name of representative) {
    const image = await file(folder + '/frames/' + name);
    if (image) links.push({ label: name, href: image.href });
  }
  const status = ['observed', 'failed', 'unknown'].includes(data.status) ? data.status : 'unknown';
  return {
    status, note: status === 'observed' ? '已有自动浏览器记录，仍需实际视觉复核' : status === 'failed' ? '浏览器检查失败' : '浏览器证据不完整',
    reasons: Array.isArray(data.reasons) ? data.reasons.slice(0, 8).map(reason => text(reason, 300)) : [],
    pause: ['pass', 'fail', 'missing'].includes(data.pause?.status) ? data.pause.status : 'unknown',
    reduced: ['pass', 'fail', 'missing'].includes(data.reducedMotion?.status) ? data.reducedMotion.status : 'unknown',
    runtimeErrors: Array.isArray(data.runtime?.errors) ? data.runtime.errors.length : null,
    externalRequests: Array.isArray(data.runtime?.externalRequests) ? data.runtime.externalRequests.length : null,
    links,
  };
}

const rows = [];
for (const item of cases) {
  const result = generated.get(item.id) || {};
  const previous = Array.isArray(result.previousAttempts) ? result.previousAttempts : [];
  const first = previous.find(attempt => attempt.attempt === 1);
  const firstStatus = validStatus(result.firstAttemptStatus || first?.status || ((result.attempt ?? 1) === 1 ? result.status : 'unknown'));
  const originalFile = result.status === 'generated' && result.htmlFile === 'html/' + item.id + '.html' ? await file(result.htmlFile) : null;
  const original = await preview(originalFile, 'original', { attempt: Number.isInteger(result.attempt) ? result.attempt : 1 });
  const repairs = await repairVersions(item, original);
  const variants = [original, repairs.latest].filter(Boolean);
  for (const variant of variants) variant.browser = await browserEvidence(item, variant);
  rows.push({
    id: item.id, title: titles[item.id] || text(item.brief, 30), brief: text(item.brief), repeatOf: typeof item.repeatOf === 'string' && longestIds.includes(item.repeatOf) ? item.repeatOf : null,
    firstStatus, firstError: code(first?.errorCode || (firstStatus === 'failed' && (result.attempt ?? 1) === 1 ? result.errorCode : '')),
    generationStatus: validStatus(result.status), generationAttempt: Number.isInteger(result.attempt) ? result.attempt : null, errorCode: code(result.errorCode),
    repairCount: repairs.attempts, validRepairCount: repairs.validCount, variants,
    provenance: { sourceCommit: text(result.sourceCommit, 80) || null, sourceDigest: text(result.sourceDigest, 64) || null, import: result.provenance?.kind === 'model-generation-retry' ? { kind: result.provenance.kind, sourceRun: text(result.provenance.sourceRun, 200), sourceAttempt: result.provenance.sourceAttempt, recoverySelected: false } : null,
      previousAttempts: previous.map(attempt => ({ attempt: attempt.attempt, status: validStatus(attempt.status), errorCode: code(attempt.errorCode) })), repairAttempts: repairs.records },
  });
}

const selected = rows.map(row => row.variants.at(-1));
const sourceSummary = {
  schemaVersion: 1, sourceGenerationUpdatedAt: generation?.data?.updatedAt || null, boundary: 'Source provenance only. Generation, retry and repair success do not establish visual acceptance or repetition rate.',
  counts: { planned: 16, firstAttemptGenerated: rows.filter(row => row.firstStatus === 'generated').length, firstAttemptFailed: rows.filter(row => row.firstStatus === 'failed').length,
    eventualGeneratedOriginals: rows.filter(row => row.generationStatus === 'generated').length, originalsGeneratedAfterRetry: rows.filter(row => row.generationStatus === 'generated' && row.generationAttempt > 1).length,
    selectedOriginals: selected.filter(variant => variant?.kind === 'original').length, selectedModelRepairs: selected.filter(variant => variant?.kind === 'repair' && !variant.manual).length, selectedManualRepairs: selected.filter(variant => variant?.kind === 'repair' && variant.manual).length, selectedRecovery: 0 },
  cases: rows.map(row => ({ id: row.id, firstAttemptStatus: row.firstStatus, firstAttemptError: row.firstError, generationStatus: row.generationStatus, generationAttempt: row.generationAttempt, ...row.provenance,
    variants: row.variants.map(variant => ({ kind: variant.kind === 'repair' ? variant.manual ? 'manual-repair' : 'model-repair' : 'model-generation', attempt: variant.attempt, htmlFile: variant.file.label, htmlSha256: variant.sha256, sourceDigest: variant.sourceDigest || row.provenance.sourceDigest, selected: variant === row.variants.at(-1), browserStatus: variant.browser.status })) })),
  preservedUnselectedRecovery: (await Promise.all(cases.map(async item => {
    const record = await json('recovery/' + item.id + '/recovery.json');
    return record ? { id: item.id, kind: 'model-recovery', status: text(record.data.status, 30), selected: false, provenanceFile: record.path, htmlSha256: text(record.data.htmlSha256, 64) } : null;
  }))).filter(Boolean),
};
await writeFile(path.join(run, 'source-samples.json'), JSON.stringify(sourceSummary, null, 2));

async function summarize(folder, latest) {
  const source = reports.get(folder);
  const value = source?.data;
  const reportCases = Array.isArray(value?.cases) ? value.cases : [];
  const complete = value?.totalPlanned === 16 && value.audited === 16 && value.unknownCount === 0 && reportCases.length === 16 && new Set(reportCases.map(item => item.id)).size === 16
    && rows.every(row => {
      const variant = latest ? row.variants.at(-1) : row.variants.find(item => item.kind === 'original');
      const record = reportCases.find(item => item.id === row.id);
      return record?.status === 'observed' && sourceMatches(record.htmlSource, variant) && variant.browser.status === 'observed' && source.mtime >= variant.mtime;
    });
  const proof = value?.visualReview;
  let protocol = null;
  if (value?.schemaVersion >= 2 && proof?.schemaVersion === 1 && proof.complete === true && proof.status === 'complete' && proof.reviewedPairs === 120 && value.visualReviewSource?.sha256) {
    const declared = value.visualReviewSource.path;
    const relative = typeof declared === 'string' && path.isAbsolute(declared) ? path.relative(run, declared).split(path.sep).join('/') : declared;
    for (const candidate of [...new Set([relative, 'visual-review.json'].filter(Boolean))]) {
      const record = await json(candidate);
      if (record && hash(record.bytes) === value.visualReviewSource.sha256) { protocol = record; break; }
    }
  }
  const audits = complete && protocol ? await Promise.all(rows.map(async row => (await json(folder + '/' + row.id + '.json'))?.data)) : [];
  const evidenceReferences = Array.isArray(protocol?.data?.pages) ? protocol.data.pages.flatMap(page => [...(Array.isArray(page.evidence?.screenshots) ? page.evidence.screenshots : []), page.evidence?.interaction].filter(Boolean)) : [];
  const evidenceExists = evidenceReferences.length > 0 && (await Promise.all(evidenceReferences.map(relative => typeof relative === 'string' ? file(folder + '/' + relative) : null))).every(Boolean);
  const evaluated = complete && protocol && audits.every(audit => audit && rows.some(row => row.id === audit.id && audit.htmlSha256 === (latest ? row.variants.at(-1) : row.variants.find(item => item.kind === 'original'))?.sha256)) && evidenceExists
    ? summarizeMotionBatch(cases, audits, { visualReview: protocol.data }) : null;
  const rate = evaluated?.visualReview?.complete === true && evaluated.visualReview.reviewedPairs === 120 && Number.isFinite(value?.repetitionRate) && value.repetitionRate === evaluated.repetitionRate ? value.repetitionRate : null;
  const candidate = value?.candidateScreening?.candidateRate;
  const candidateRate = value?.schemaVersion >= 2 && Number.isFinite(candidate) && candidate >= 0 && candidate <= 1 ? candidate : null;
  return { rate, candidateRate, link: safeLink(source), proofLink: rate === null ? null : safeLink(protocol), complete: rate !== null };
}
const report = {
  run: path.basename(run), builtAt: new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' }).format(new Date()),
  generationReportAvailable: !!generation, generationLink: safeLink(generation), rows, sourceCounts: sourceSummary.counts, sourceLink: { label: 'source-samples.json', href: 'source-samples.json' },
  unresolved: rows.filter(row => row.variants.at(-1)?.browser.status !== 'observed').map(row => ({ title: row.title, status: row.variants.at(-1)?.browser.status || 'unknown', reasons: row.variants.at(-1)?.browser.reasons || [] })),
  originalBatch: await summarize('motion-evidence', false),
  latestBatch: await summarize(reports.get('motion-evidence-repairs') ? 'motion-evidence-repairs' : 'motion-evidence', true),
};

function browserApp() {
  const report = JSON.parse(document.getElementById('report-data').textContent);
  const byId = new Map(report.rows.map(row => [row.id, row]));
  const names = { generated: '成功', failed: '失败', running: '生成中', pending: '待生成', unknown: '待测', observed: '已观察', pass: '已通过', fail: '失败', missing: '缺少入口' };
  const status = value => names[value] || '待测';
  const $ = id => document.getElementById(id);
  const set = (id, value) => { $(id).textContent = value; };
  function links(container, entries) {
    container.replaceChildren();
    for (const entry of entries.filter(Boolean)) {
      const link = document.createElement('a');
      link.href = entry.href; link.textContent = entry.label; link.target = '_blank'; link.rel = 'noopener';
      container.append(link);
    }
  }
  const originalSuccess = report.rows.filter(row => row.firstStatus === 'generated').length;
  const originalFailed = report.rows.filter(row => row.firstStatus === 'failed').length;
  const previewable = report.rows.filter(row => row.variants.length).length;
  const observed = report.rows.filter(row => row.variants.at(-1)?.browser.status === 'observed').length;
  const rateText = value => typeof value !== 'number' ? '未知' : (value * 100).toFixed(1).replace(/\.0$/, '') + '%';
  set('snapshot', report.run + ' · ' + report.builtAt + ' 北京时间');
  set('original-count', originalSuccess + ' 成功 / ' + originalFailed + ' 失败');
  set('available-count', previewable + ' / 16');
  set('browser-count', observed + ' / 16');
  set('repeat-rate', report.latestBatch.rate === null ? '待逐项视觉复核' : rateText(report.latestBatch.rate));
  set('quality-note', '这是旧16项历史样本，尚未获得用户本轮整站四轴验收认可。初次生成成功' + report.sourceCounts.firstAttemptGenerated + '/16，重试后可预览' + report.sourceCounts.eventualGeneratedOriginals + '/16；当前' + report.sourceCounts.selectedManualRepairs + '项默认使用人工修订。'
    + (report.unresolved.length ? ' 未通过或未判定：' + report.unresolved.map(item => item.title + '（' + status(item.status) + '：' + (item.reasons.join('；') || '缺少当前版本的完整证据') + '）').join('、') + '。' : '')
    + ' 30%实际重复率目标尚未证实；已有局部对比保留为历史证据，不能替代当前整站验收。');
  set('batch-note', '原件实际重复率：' + rateText(report.originalBatch.rate) + '；当前有效版本实际重复率：' + rateText(report.latestBatch.rate)
    + '。自动相似候选率：' + rateText(report.latestBatch.candidateRate) + '（仅筛查，不能视为实际重复率）。完整16项与120组逐对视觉复核前保持未知，目标≤30%；任一失败或未知均不能宣称整体验收通过。'
    + ' 当前页面来源：生成原件' + report.sourceCounts.selectedOriginals + '项（其中包含生成重试）；模型修订' + report.sourceCounts.selectedModelRepairs + '项；人工修订' + report.sourceCounts.selectedManualRepairs + '项。原始失败与未选用的模型补救版本均保留。');
  if (!report.generationReportAvailable) set('batch-note', '生成报告缺失或无法读取，各项按现有证据展示；重复率待完整实测。');
  links($('batch-links'), [report.generationLink, report.sourceLink, report.originalBatch.link, report.latestBatch.link, report.originalBatch.proofLink, report.latestBatch.proofLink].filter((entry, index, all) => entry && all.findIndex(other => other?.href === entry.href) === index));
  let selectedId = decodeURIComponent(location.hash.slice(1));
  if (!byId.has(selectedId)) selectedId = report.rows.find(row => row.variants.length)?.id || report.rows[0].id;
  let selectedVariant = 0;
  const buttons = new Map();
  for (const row of report.rows) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'case-item'; button.dataset.case = row.id;
    const title = document.createElement('strong'); title.textContent = row.title;
    const generation = document.createElement('span'); generation.textContent = '初次' + status(row.firstStatus) + ' · 当前生成' + status(row.generationStatus) + ' · 修订' + row.repairCount + '次';
    const browser = document.createElement('span'); browser.className = 'case-browser'; browser.textContent = '当前版本浏览器：' + status(row.variants.at(-1)?.browser.status || 'unknown');
    button.append(title, generation, browser); button.addEventListener('click', () => select(row.id));
    buttons.set(row.id, button); $('case-list').append(button);
  }
  function resize() {
    const width = $('preview-width').value;
    $('preview').style.width = width === 'auto' ? '100%' : width + 'px';
    $('preview').style.height = width === '390' ? '844px' : '850px';
  }
  function showVariant() {
    const row = byId.get(selectedId); const variant = row.variants[selectedVariant];
    if (!variant) {
      $('preview').srcdoc = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="font:16px system-ui;padding:32px;color:#596474">当前没有可预览的有效HTML。生成失败与待测记录仍保留在左侧。</body></html>';
      set('version-note', '原件缺失、无效或被敏感标记检查拦截，未用其他页面补位。');
      set('browser-detail', '浏览器待测'); links($('evidence-links'), []); return;
    }
    const policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">";
    $('preview').srcdoc = variant.html.replace(/<head\b[^>]*>/i, match => match + policy);
    const label = variant.kind === 'repair' ? (variant.manual ? '人工修订' : '模型修订') + '第' + variant.attempt + '次' : '生成原件' + (variant.attempt > 1 ? '（生成尝试' + variant.attempt + '）' : '');
    set('version-note', label + ' · HTML ' + variant.sha256.slice(0, 12) + ' · 加载预览不改变验收状态');
    const evidence = variant.browser;
    set('browser-detail', evidence.note + '；暂停：' + status(evidence.pause) + '；减少动态：' + status(evidence.reduced)
      + (evidence.runtimeErrors === null || evidence.runtimeErrors === undefined ? '' : '；运行错误' + evidence.runtimeErrors + '项')
      + (evidence.externalRequests === null || evidence.externalRequests === undefined ? '' : '；外部请求' + evidence.externalRequests + '项'));
    links($('evidence-links'), [variant.file, ...evidence.links]); resize();
  }
  function select(id) {
    selectedId = id; const row = byId.get(id); selectedVariant = Math.max(0, row.variants.length - 1);
    for (const [key, button] of buttons) button.setAttribute('aria-current', key === id ? 'true' : 'false');
    set('case-title', row.title); set('case-brief', row.brief);
    set('case-outcome', '初次生成：' + status(row.firstStatus) + (row.firstError ? '（' + row.firstError + '）' : '')
      + '；当前生成：' + status(row.generationStatus) + (row.errorCode ? '（' + row.errorCode + '）' : '')
      + '；已发起修订' + row.repairCount + '次，有效' + row.validRepairCount + '次。');
    $('variant').replaceChildren();
    for (const [index, variant] of row.variants.entries()) {
      const option = document.createElement('option'); option.value = index;
      option.textContent = variant.kind === 'repair' ? (variant.manual ? '人工修订' : '模型修订') + ' · 第' + variant.attempt + '次' : '生成原件';
      $('variant').append(option);
    }
    $('variant').disabled = row.variants.length < 2; $('variant').value = selectedVariant;
    history.replaceState(null, '', '#' + encodeURIComponent(id)); showVariant();
  }
  $('variant').addEventListener('change', () => { selectedVariant = Number($('variant').value); showVariant(); });
  $('preview-width').addEventListener('change', resize);
  $('reload').addEventListener('click', showVariant);
  select(selectedId);
}

const css = [
  ':root{color-scheme:light;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:#233244;background:#f5f7fa}*{box-sizing:border-box}body{margin:0}button,select{font:inherit}button,select,a{touch-action:manipulation}button,select{border:1px solid #ccd4df;border-radius:7px;background:#fff;color:#233244;padding:9px 12px}button{cursor:pointer}button:hover{background:#edf2f8}button:focus-visible,select:focus-visible,a:focus-visible{outline:3px solid #3d7c9a;outline-offset:2px}a{color:#1c617f;text-underline-offset:3px}header,.summary,.batch,.workspace{max-width:1640px;margin:auto}header{padding:28px 28px 18px}h1{font-size:25px;line-height:1.3;margin:0 0 8px}p{margin:7px 0}.muted{color:#637184}.summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:0 28px}.stat{border:1px solid #dae1e9;border-radius:10px;background:#fff;padding:15px 18px}.stat span{display:block;color:#637184;font-size:12px}.stat strong{display:block;margin-top:6px;font-size:21px;font-weight:650}.batch{padding:12px 28px 20px}.links{display:flex;flex-wrap:wrap;gap:6px 15px;font-size:12px;overflow-wrap:anywhere}.workspace{display:grid;grid-template-columns:330px minmax(0,1fr);gap:18px;padding:0 28px 32px}.list-panel,.preview-panel{border:1px solid #d6dee8;border-radius:11px;background:#fff;overflow:hidden}.list-heading{font-size:13px;font-weight:600;padding:14px 16px;border-bottom:1px solid #e3e8ef}.case-list{max-height:1020px;overflow:auto;padding:7px}.case-item{display:block;width:100%;text-align:left;border:1px solid transparent;border-radius:7px;margin:3px 0;padding:12px 10px}.case-item strong,.case-item span{display:block}.case-item strong{font-weight:600;font-size:14px}.case-item span{font-size:11px;color:#637184;margin-top:4px}.case-item[aria-current=true]{background:#edf5f8;border-color:#96bfce}.case-item .case-browser{color:#42616e}.preview-head{padding:19px 20px 13px;border-bottom:1px solid #e3e8ef}h2{font-size:19px;margin:0 0 8px}.brief{font-size:13px;color:#48596d;max-width:90ch}.outcome{font-size:12px;color:#48596d;margin-top:10px}.toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:9px;padding:12px 20px}.toolbar label{font-size:12px;color:#637184}.toolbar select{max-width:100%}.version,.browser-detail{font-size:12px;color:#637184;padding:0 20px 9px;margin:0}.browser-detail{color:#40586a}.evidence{padding:0 20px 14px}.viewport{background:#e9eef4;padding:12px;overflow:auto;border-top:1px solid #e3e8ef}iframe{display:block;border:1px solid #cbd5e0;background:#fff;width:100%;height:850px;margin:auto}.foot{max-width:1640px;margin:0 auto;padding:0 28px 30px;font-size:12px;color:#637184}@media(max-width:800px){header{padding:21px 16px 15px}.summary{grid-template-columns:repeat(2,minmax(0,1fr));padding:0 16px;gap:9px}.stat{padding:12px}.stat strong{font-size:18px}.batch{padding:12px 16px 17px}.workspace{grid-template-columns:1fr;padding:0 16px 22px}.case-list{max-height:310px}.preview-head{padding:16px}.toolbar{padding:12px 16px}.foot{padding:0 16px 25px}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}',
].join('\n');
const embedded = JSON.stringify(report).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const html = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; frame-src \'self\' about:; img-src data:; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">',
  '<title>动效批测成果 · 16项</title><style>' + css + '</style></head><body>',
  '<header><h1>动效批测成果</h1><p class="muted">16项固定需求的生成、修订与浏览器证据</p><p class="muted" id="snapshot"></p></header>',
  '<section class="summary" aria-label="批次摘要"><div class="stat"><span>初次生成 · 固定16项</span><strong id="original-count"></strong></div><div class="stat"><span>当前可预览页面</span><strong id="available-count"></strong></div><div class="stat"><span>当前自动检查状态通过</span><strong id="browser-count"></strong></div><div class="stat"><span>实际重复率 · 参与重复的页面 / 16</span><strong id="repeat-rate"></strong></div></section>',
  '<section class="batch"><p id="quality-note"></p><p class="muted" id="batch-note"></p><div class="links" id="batch-links"></div></section>',
  '<main class="workspace"><aside class="list-panel"><div class="list-heading">案例与原始状态</div><div class="case-list" id="case-list"></div></aside><section class="preview-panel"><div class="preview-head"><h2 id="case-title"></h2><p class="brief" id="case-brief"></p><p class="outcome" id="case-outcome"></p></div>',
  '<div class="toolbar"><label for="variant">预览版本</label><select id="variant" aria-label="预览版本"></select><label for="preview-width">画布</label><select id="preview-width" aria-label="预览画布"><option value="auto">适应窗口</option><option value="1440">桌面 1440</option><option value="390">手机 390</option></select><button type="button" id="reload">重新载入</button></div>',
  '<p class="version" id="version-note"></p><p class="browser-detail" id="browser-detail"></p><div class="links evidence" id="evidence-links"></div><div class="viewport"><iframe id="preview" title="所选页面的隔离交互预览" sandbox="allow-scripts"></iframe></div></section></main>',
  '<p class="foot">每次只载入一个页面。修订只有在状态、原件关联与HTML哈希有效时才可选择；初次失败不会被修订成功覆盖。页面状态来自生成本成果页时的文件快照，重新运行脚本可更新。</p>',
  '<script type="application/json" id="report-data">' + embedded + '</script><script>(' + browserApp.toString() + ')();</script></body></html>',
].join('\n');
const target = path.join(run, 'review.html');
const existing = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
if (existing?.isSymbolicLink()) throw Error('review.html 不能是符号链接。');
await writeFile(target, html);
console.log(JSON.stringify({ output: target, cases: rows.length, previewable: rows.filter(row => row.variants.length).length, latestRepetitionRate: report.latestBatch.rate, modelCalls: 0 }));
