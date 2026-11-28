import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { summarizeMotionBatch } from './motion-fingerprint.mjs';

const runArgument = process.argv[2];
if (!runArgument || runArgument.startsWith('--')) {
  throw new Error('用法：node scripts/audit-demo-motion.mjs <generation-run-dir> [--case case-id] [--visual-review visual-review.json] [--interaction-profile interaction-profile.json]');
}
const runDir = path.resolve(runArgument);
const caseOption = process.argv.indexOf('--case');
const requestedCase = caseOption >= 0 ? process.argv[caseOption + 1] : undefined;
const useRepairs = process.argv.includes('--use-repairs');
const cases = JSON.parse(await readFile(path.join(runDir, 'cases.json'), 'utf8'));
if (!Array.isArray(cases) || cases.length !== 16) throw new Error('评估目录中的 cases.json 必须包含 16 项。');
if (requestedCase && !cases.some(item => item.id === requestedCase)) throw new Error(`未知案例：${requestedCase}`);
const generation = JSON.parse(await readFile(path.join(runDir, 'generation-report.json'), 'utf8'));
const generatedById = new Map((generation.results || []).map(item => [item.id, item]));
const evidenceDir = path.join(runDir, useRepairs ? 'motion-evidence-repairs' : 'motion-evidence');
const framesDir = path.join(evidenceDir, 'frames');
await mkdir(framesDir, { recursive: true });

const sha256 = value => createHash('sha256').update(value).digest('hex');
const profileOption = process.argv.indexOf('--interaction-profile');
let interactionProfiles = {}; let interactionProfileSource;
if (profileOption >= 0) {
  const argument = process.argv[profileOption + 1];
  if (!argument || argument.startsWith('--')) throw new Error('Primary interaction profile path is missing.');
  const source = await readFile(path.resolve(argument));
  if (source.length > 65536) throw new Error('Primary interaction profile is too large.');
  const profile = JSON.parse(source.toString('utf8'));
  const selector = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 300;
  const knownKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
  if (!knownKeys(profile, ['schemaVersion', 'cases']) || profile.schemaVersion !== 1 || !knownKeys(profile.cases, cases.map(item => item.id))) throw new Error('Invalid primary interaction profile.');
  for (const entry of Object.values(profile.cases)) {
    if (!knownKeys(entry, ['htmlSha256', 'description', 'prepare', 'trigger']) || !/^[a-f0-9]{64}$/.test(entry.htmlSha256 || '')
      || typeof entry.description !== 'string' || !entry.description.trim() || entry.description.length > 500 || !selector(entry.trigger)
      || !Array.isArray(entry.prepare) || entry.prepare.length > 8 || !entry.prepare.every(step => knownKeys(step, ['click', 'scrollY', 'waitMs'])
        && (selector(step.click) && step.scrollY === undefined || step.click === undefined && Number.isFinite(step.scrollY) && step.scrollY >= 0 && step.scrollY <= 100000)
        && (step.waitMs === undefined || Number.isInteger(step.waitMs) && step.waitMs >= 0 && step.waitMs <= 2000))) throw new Error('Invalid primary interaction profile case.');
  }
  interactionProfiles = profile.cases;
  interactionProfileSource = { path: path.resolve(argument), sha256: sha256(source) };
}
const reviewOption = process.argv.indexOf('--visual-review');
let visualReview; let visualReviewSource;
if (reviewOption >= 0) {
  const argument = process.argv[reviewOption + 1];
  visualReviewSource = { path: argument && !argument.startsWith('--') ? path.resolve(argument) : null };
  try {
    if (!visualReviewSource.path) throw new Error('Visual review path is missing');
    const source = await readFile(visualReviewSource.path);
    visualReviewSource.sha256 = sha256(source);
    visualReview = JSON.parse(source.toString('utf8'));
  } catch {
    visualReview = { schemaVersion: 0 };
    visualReviewSource.error = 'Visual review file is missing, unreadable or invalid JSON.';
  }
}
const capturedFrames = new Map();
async function selectHtmlSource(item, generationResult) {
  const originalPath = path.resolve(runDir, generationResult.htmlFile);
  if (!useRepairs) return { path: originalPath, htmlSource: { kind: 'original' } };
  const originalHtml = await readFile(originalPath);
  const originalHash = sha256(originalHtml);
  const repairRoot = path.join(runDir, 'repairs', item.id);
  const attempts = await readdir(repairRoot, { withFileTypes: true }).catch(() => []);
  const numeric = attempts.filter(entry => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name)).map(entry => Number(entry.name)).sort((left, right) => right - left);
  for (const attempt of numeric) {
    const directory = path.join(repairRoot, String(attempt));
    try {
      const metadata = JSON.parse(await readFile(path.join(directory, 'metadata.json'), 'utf8'));
      const result = JSON.parse(await readFile(path.join(directory, 'result.json'), 'utf8'));
      const html = await readFile(path.join(directory, 'result.html'));
      const sourceDigest = metadata.source?.digest || metadata.sourceDigest;
      if (metadata.status !== 'succeeded' || metadata.attempt !== attempt || typeof sourceDigest !== 'string' || !sourceDigest
        || metadata.originalHtmlSha256 !== originalHash || metadata.resultHtmlSha256 !== sha256(html)
        || result.status !== 'ready' || result.htmlFile !== 'result.html') continue;
      return { path: path.join(directory, 'result.html'), htmlSource: { kind: 'repair', attempt, sourceDigest } };
    } catch { /* Invalid or incomplete attempts are never selected. */ }
  }
  return { path: originalPath, htmlSource: { kind: 'original', repairRequested: true, validRepairFound: false } };
}

const browser = await chromium.launch({ headless: true });
const decoderContext = await browser.newContext();
const decoderPage = await decoderContext.newPage();

async function screenshotDynamicMask(sources) {
  if (sources.length < 2) return null;
  return decoderPage.evaluate(async ({ images: encoded, gridWidth, gridHeight, pixelThreshold, activePixelRatio }) => {
    const images = await Promise.all(encoded.map(source => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = `data:image/png;base64,${source}`;
    })));
    const width = images[0].naturalWidth;
    const height = images[0].naturalHeight;
    if (!images.every(image => image.naturalWidth === width && image.naturalHeight === height)) throw new Error('Screenshot dimensions differ');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas 2D unavailable');
    const minimum = new Uint8Array(width * height);
    minimum.fill(255);
    const maximum = new Uint8Array(width * height);
    for (const image of images) {
      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0);
      const rgba = context.getImageData(0, 0, width, height).data;
      for (let sourceIndex = 0, pixelIndex = 0; sourceIndex < rgba.length; sourceIndex += 4, pixelIndex += 1) {
        const gray = Math.round(rgba[sourceIndex] * 0.299 + rgba[sourceIndex + 1] * 0.587 + rgba[sourceIndex + 2] * 0.114);
        if (gray < minimum[pixelIndex]) minimum[pixelIndex] = gray;
        if (gray > maximum[pixelIndex]) maximum[pixelIndex] = gray;
      }
    }
    const active = new Uint32Array(gridWidth * gridHeight);
    const total = new Uint32Array(gridWidth * gridHeight);
    for (let y = 0; y < height; y += 1) {
      const gridY = Math.min(gridHeight - 1, Math.floor(y * gridHeight / height));
      for (let x = 0; x < width; x += 1) {
        const gridX = Math.min(gridWidth - 1, Math.floor(x * gridWidth / width));
        const cell = gridY * gridWidth + gridX;
        const pixel = y * width + x;
        total[cell] += 1;
        if (maximum[pixel] - minimum[pixel] >= pixelThreshold) active[cell] += 1;
      }
    }
    const cells = Array.from(active, (count, index) => total[index] > 0 && count / total[index] >= activePixelRatio ? 1 : 0);
    const coverage = cells.reduce((sum, value) => sum + value, 0) / cells.length;
    return { width: gridWidth, height: gridHeight, cells, coverage, meaningful: coverage > 0 };
  }, { images: sources, gridWidth: 32, gridHeight: 18, pixelThreshold: 20, activePixelRatio: 0.015 });
}

function mergeMasks(masks) {
  const available = masks.filter(Boolean);
  if (available.length === 0) return null;
  const { width, height } = available[0];
  const cells = Array.from({ length: width * height }, (_, index) => available.some(mask => mask.cells[index]) ? 1 : 0);
  return { width, height, cells };
}

function maskCoverage(mask) {
  return mask ? mask.cells.reduce((sum, value) => sum + value, 0) / mask.cells.length : 0;
}

function extraCoverage(mask, baseline) {
  if (!mask) return 0;
  if (!baseline) return maskCoverage(mask);
  let extra = 0;
  for (let index = 0; index < mask.cells.length; index += 1) if (mask.cells[index] && !baseline.cells[index]) extra += 1;
  return extra / mask.cells.length;
}

function runtimeChannels(animations) {
  const properties = new Set(animations.flatMap(item => item.properties || []));
  const channels = new Set();
  for (const property of properties) {
    if (/transform|translate|rotate|scale|offset/i.test(property)) channels.add('transform');
    else if (/opacity/i.test(property)) channels.add('opacity');
    else if (/filter|backdrop/i.test(property)) channels.add('filter');
    else if (/clip|mask|path|stroke-dash/i.test(property)) channels.add('reveal-path');
    else if (/color|background|shadow/i.test(property)) channels.add('paint');
    else channels.add('layout-state');
  }
  return [...channels].sort();
}

async function animationSnapshot(page) {
  return page.evaluate(() => document.getAnimations().map(animation => {
    const effect = animation.effect;
    const keyframes = effect && 'getKeyframes' in effect ? effect.getKeyframes() : [];
    const timing = effect && 'getTiming' in effect ? effect.getTiming() : {};
    return {
      playState: animation.playState,
      properties: [...new Set(keyframes.flatMap(frame => Object.keys(frame).filter(key => !['offset', 'easing', 'composite', 'computedOffset'].includes(key))))],
      iterations: typeof timing.iterations === 'number' ? timing.iterations : null,
    };
  }));
}

async function setupPage(context, htmlPath, errors, externalRequests) {
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (/^(?:https?|wss?):/i.test(url)) {
      externalRequests.push(url.slice(0, 500));
      await route.abort();
    } else await route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`pageerror: ${error.message.slice(0, 500)}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text().slice(0, 500)}`); });
  await page.addInitScript(() => {
    let seed = 0x2f6e2b1;
    Math.random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
  });
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'domcontentloaded', timeout: 15000 });
  return page;
}

async function capture(page, caseId, label, frames) {
  const buffer = await page.screenshot({ type: 'png', animations: 'allow' });
  const filename = `${caseId}-${label}.png`;
  await writeFile(path.join(framesDir, filename), buffer);
  capturedFrames.get(caseId)?.push(`frames/${filename}`);
  frames.push(buffer.toString('base64'));
}

const dynamicMask = frames => screenshotDynamicMask(frames);

async function triggerSafeAction(page) {
  const ranges = page.locator('input[type="range"]:visible');
  if (await ranges.count()) {
    await ranges.first().evaluate(element => {
      const input = element;
      const min = Number(input.min || 0);
      const max = Number(input.max || 100);
      const fraction = Number(input.value) > min + (max - min) * 0.5 ? 0.25 : 0.75;
      input.value = String(min + (max - min) * fraction);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    return 'range';
  }
  const controls = page.locator('button:visible, [role="button"]:visible, summary:visible');
  for (let index = 0; index < Math.min(await controls.count(), 20); index += 1) {
    const control = controls.nth(index);
    const text = ((await control.textContent()) || '').trim();
    if (/暂停|停止|关闭|删除|清空|重置|提交|购买|支付|退出|(?:恢复|继续|开启)(?:动效|动画)|^动效\s*[:：]\s*[开关]$/i.test(text)) continue;
    if (await control.isDisabled().catch(() => true)) continue;
    if (await control.evaluate(element => element.getAttribute('aria-selected') === 'true' || element.getAttribute('aria-pressed') === 'true' || /^(?:page|step|location|date|time|true)$/.test(element.getAttribute('aria-current') || '') || ['on', 'active', 'current'].some(name => element.classList.contains(name)))) continue;
    try { await control.click({ timeout: 2000 }); return 'button'; } catch { /* Try the next safe control. */ }
  }
  return null;
}

async function profileClick(page, selector) {
  const control = page.locator(selector);
  if (await control.count() !== 1) throw new Error('Primary interaction selector must identify one control.');
  await control.click({ timeout: 2000 });
}

async function prepareInteraction(page, profile) {
  for (const step of profile?.prepare || []) {
    if (step.click) await profileClick(page, step.click);
    else await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), step.scrollY);
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
  }
}

async function triggerInteraction(page, profile) {
  if (!profile) return triggerSafeAction(page);
  await profileClick(page, profile.trigger);
  return 'button';
}

async function motionAfterInteraction(page, caseId, label, profile) {
  await prepareInteraction(page, profile);
  const state = () => page.evaluate(() => JSON.stringify({ html: document.body.innerHTML, inputs: [...document.querySelectorAll('input,select,textarea')].map(input => [input.value, input.checked, input.selectedIndex]) }));
  const before = await state();
  const control = await triggerInteraction(page, profile);
  if (!control) return { status: 'not_exercised', coverage: null, control: null, activeCssAnimations: 0 };
  const frames = []; let activeCssAnimations = 0;
  for (const [index, wait] of [[0, 0], [1, 120], [2, 350], [3, 550]]) {
    if (wait) await page.waitForTimeout(wait);
    activeCssAnimations = Math.max(activeCssAnimations, await page.evaluate(() => document.getAnimations().filter(animation => {
      const target = animation.effect?.target;
      if (animation.playState !== 'running' || !(target instanceof Element)) return false;
      const box = target.getBoundingClientRect(); const style = getComputedStyle(target);
      return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight && style.visibility !== 'hidden' && style.display !== 'none';
    }).length));
    await capture(page, caseId, `${label}-action-${index}`, frames);
  }
  const coverage = (await dynamicMask(frames))?.coverage ?? null;
  const changed = before !== await state();
  const exercised = changed || (coverage !== null && coverage > 0) || activeCssAnimations > 0;
  return { status: !exercised ? 'not_exercised' : coverage !== null && coverage <= 0.01 && activeCssAnimations === 0 ? 'pass' : 'fail', coverage, control, stateChanged: changed, activeCssAnimations };
}

async function pauseMotion(page, caseId, profile) {
  // Earlier generic actions may leave a dialog over the pause control.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForTimeout(500);
  const controls = page.getByRole('button', { name: /暂停|停止动效|关闭动效|暂停动画|停止动画|^动效\s*[:：]\s*开$/i });
  if (!await controls.count()) return { status: 'missing', coverage: null, idle: null, afterInteraction: { status: 'not_exercised', control: null } };
  try { await controls.first().click({ timeout: 2000 }); }
  catch { return { status: 'fail', coverage: null, idle: null, afterInteraction: { status: 'not_exercised', control: null }, reason: 'Pause control could not be activated.' }; }
  await page.waitForTimeout(500);
  const frames = [];
  await capture(page, caseId, 'pause-0', frames);
  await page.waitForTimeout(1200);
  await capture(page, caseId, 'pause-1', frames);
  const coverage = (await dynamicMask(frames))?.coverage ?? null;
  const idle = { status: coverage !== null && coverage <= 0.01 ? 'pass' : 'fail', coverage };
  const afterInteraction = await motionAfterInteraction(page, caseId, 'pause', profile);
  return { status: idle.status === 'fail' || afterInteraction.status === 'fail' ? 'fail' : afterInteraction.status, coverage, idle, afterInteraction };
}

async function reducedMotionCheck(htmlPath, caseId, profile) {
  const errors = [];
  const externalRequests = [];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    const page = await setupPage(context, htmlPath, errors, externalRequests);
    await page.waitForTimeout(500);
    const frames = [];
    await capture(page, caseId, 'reduced-0', frames);
    await page.waitForTimeout(1200);
    await capture(page, caseId, 'reduced-1', frames);
    const coverage = (await dynamicMask(frames))?.coverage ?? null;
    const idle = { status: coverage !== null && coverage <= 0.01 ? 'pass' : 'fail', coverage };
    const afterInteraction = await motionAfterInteraction(page, caseId, 'reduced', profile);
    return {
      status: idle.status === 'fail' || afterInteraction.status === 'fail' || errors.length || externalRequests.length ? 'fail' : afterInteraction.status,
      coverage,
      idle,
      afterInteraction,
      errors,
      externalRequests,
    };
  } finally {
    await context.close();
  }
}

async function auditCase(item, htmlPath, profile) {
  const errors = [];
  const externalRequests = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'no-preference' });
  try {
    const page = await setupPage(context, htmlPath, errors, externalRequests);
    const animationEvidence = [];
    const loadFrames = [];
    await capture(page, item.id, 'load-0', loadFrames);
    for (const [label, wait] of [['load-1', 450], ['load-2', 750], ['load-3', 1100]]) {
      await page.waitForTimeout(wait);
      await capture(page, item.id, label, loadFrames);
      animationEvidence.push(...await animationSnapshot(page));
    }
    const loadMask = await dynamicMask(loadFrames);

    const pointerFrames = [];
    await capture(page, item.id, 'pointer-0', pointerFrames);
    for (const [index, point] of [[1, [360, 300]], [2, [1050, 350]], [3, [720, 720]]]) {
      await page.mouse.move(point[0], point[1]);
      await page.waitForTimeout(300);
      await capture(page, item.id, `pointer-${index}`, pointerFrames);
      animationEvidence.push(...await animationSnapshot(page));
    }
    const pointerMask = await dynamicMask(pointerFrames);

    await page.evaluate(() => window.scrollTo({ top: Math.max(0, (document.documentElement.scrollHeight - innerHeight) / 2), behavior: 'instant' }));
    const scrollFrames = [];
    await capture(page, item.id, 'scroll-0', scrollFrames);
    await page.waitForTimeout(350);
    await capture(page, item.id, 'scroll-1', scrollFrames);
    await page.waitForTimeout(700);
    await capture(page, item.id, 'scroll-2', scrollFrames);
    animationEvidence.push(...await animationSnapshot(page));
    const scrollMask = await dynamicMask(scrollFrames);

    await prepareInteraction(page, profile);
    const actionFrames = [];
    await capture(page, item.id, 'action-0', actionFrames);
    const action = await triggerInteraction(page, profile);
    if (action) {
      await page.waitForTimeout(150);
      await capture(page, item.id, 'action-1', actionFrames);
      await page.waitForTimeout(450);
      await capture(page, item.id, 'action-2', actionFrames);
      await page.waitForTimeout(700);
      await capture(page, item.id, 'action-3', actionFrames);
      animationEvidence.push(...await animationSnapshot(page));
    }
    const actionMask = await dynamicMask(actionFrames);
    const combinedMask = mergeMasks([loadMask, pointerMask, scrollMask, actionMask]);
    const coverage = maskCoverage(combinedMask);
    const triggers = [];
    if (loadMask?.meaningful) triggers.push('load');
    if (pointerMask?.meaningful && extraCoverage(pointerMask, loadMask) >= 0.01) triggers.push('pointer');
    if (scrollMask?.meaningful && extraCoverage(scrollMask, loadMask) >= 0.01) triggers.push('scroll');
    if (actionMask?.meaningful && extraCoverage(actionMask, loadMask) >= 0.01) triggers.push('action');
    const triggerStrength = {
      load: loadMask?.coverage || 0,
      pointer: extraCoverage(pointerMask, loadMask),
      scroll: extraCoverage(scrollMask, loadMask),
      action: extraCoverage(actionMask, loadMask),
    };
    const dominantTrigger = [...triggers].sort((left, right) => triggerStrength[right] - triggerStrength[left])[0];
    const channels = runtimeChannels(animationEvidence);
    if (loadMask?.meaningful) channels.push('raster');
    if (pointerMask?.meaningful && triggers.includes('pointer')) channels.push('pointer-state');
    if (scrollMask?.meaningful && triggers.includes('scroll')) channels.push('scroll-state');
    if (actionMask?.meaningful && triggers.includes('action')) channels.push('action-state');
    const lateLoadCoverage = (await dynamicMask(loadFrames.slice(-2)))?.coverage || 0;
    const looping = animationEvidence.some(animation => animation.iterations === Infinity) || lateLoadCoverage >= 0.01;
    const pause = await pauseMotion(page, item.id, profile);
    const reducedMotion = await reducedMotionCheck(htmlPath, item.id, profile);
    const reasons = [];
    let status = 'observed';
    if (!combinedMask || coverage < 0.05 || triggers.length === 0 || channels.length === 0) {
      status = 'unknown';
      reasons.push('没有捕获到覆盖至少 5% 视口的可判定动态证据');
    }
    if (pause.status === 'not_exercised' || reducedMotion.status === 'not_exercised') {
      status = 'unknown';
      reasons.push('暂停或减少动态后未完成可观察的核心交互，不能认定完整通过');
    }
    if (errors.length || externalRequests.length || ['missing', 'fail'].includes(pause.status) || reducedMotion.status === 'fail') {
      status = 'failed';
      if (errors.length) reasons.push('页面运行时出现错误');
      if (externalRequests.length) reasons.push('页面尝试访问外部网络');
      if (pause.status !== 'pass') reasons.push(pause.status === 'missing' ? '未找到可用的暂停入口' : '暂停后仍有明显动态');
      if (reducedMotion.status !== 'pass') reasons.push('减少动态模式仍有明显动态或运行错误');
    }
    return {
      id: item.id,
      status,
      reasons,
      ...(profile ? { primaryInteraction: { ...profile, source: interactionProfileSource } } : {}),
      fingerprint: {
        status,
        dominantTrigger,
        triggers: [...new Set(triggers)].sort(),
        channels: [...new Set(channels)].sort(),
        looping,
        coverage,
        mask: combinedMask,
      },
      segments: {
        load: loadMask ? { coverage: loadMask.coverage } : null,
        pointer: pointerMask ? { coverage: pointerMask.coverage } : null,
        scroll: scrollMask ? { coverage: scrollMask.coverage } : null,
        action: actionMask ? { coverage: actionMask.coverage, control: action } : null,
      },
      pause,
      reducedMotion,
      runtime: { errors, externalRequests },
    };
  } finally {
    await context.close();
  }
}

const audits = [];
try {
  for (const item of cases) {
    if (requestedCase && item.id !== requestedCase) continue;
    const generationResult = generatedById.get(item.id);
    if (generationResult?.status !== 'generated' || !generationResult.htmlFile) {
      const missing = {
        id: item.id,
        status: 'unknown',
        reasons: [`页面生成状态为 ${generationResult?.status || 'missing'}`],
        fingerprint: { status: 'unknown', reason: '没有可渲染的 HTML 证据' },
      };
      audits.push(missing);
      await writeFile(path.join(evidenceDir, `${item.id}.json`), JSON.stringify(missing, null, 2));
      continue;
    }
    const selected = await selectHtmlSource(item, generationResult).catch(() => ({ path: path.resolve(runDir, generationResult.htmlFile), htmlSource: { kind: 'original', repairRequested: useRepairs, validRepairFound: false } }));
    const htmlSha256 = await readFile(selected.path).then(sha256).catch(() => null);
    capturedFrames.set(item.id, []);
    const rawAudit = await (async () => {
      const profile = interactionProfiles[item.id];
      if (profile && profile.htmlSha256 !== htmlSha256) throw new Error('Primary interaction profile HTML hash does not match the selected page.');
      return auditCase(item, selected.path, profile);
    })().catch(error => ({
      id: item.id,
      status: 'failed',
      reasons: ['浏览器审计未完成'],
      fingerprint: { status: 'failed', reason: '浏览器审计未完成' },
      error: error instanceof Error ? error.message.slice(0, 500) : 'unknown audit error',
    }));
    const audit = { ...rawAudit, htmlSource: selected.htmlSource, htmlSha256, evidence: { screenshots: capturedFrames.get(item.id), interaction: `${item.id}.json` } };
    audits.push(audit);
    await writeFile(path.join(evidenceDir, `${item.id}.json`), JSON.stringify(audit, null, 2));
    console.log(JSON.stringify({ id: item.id, status: audit.status, coverage: audit.fingerprint.coverage ?? null }));
  }
} finally {
  await decoderContext.close();
  await browser.close();
}

const batch = summarizeMotionBatch(cases, audits, { visualReview });
const originalGenerated = cases.filter(item => generatedById.get(item.id)?.status === 'generated').length;
const repairedSelected = audits.filter(audit => audit.htmlSource?.kind === 'repair').length;
const repairedPassed = audits.filter(audit => audit.htmlSource?.kind === 'repair' && audit.status === 'observed').length;
const auditPassed = audits.filter(audit => audit.status === 'observed').length;
const completeAudit = !requestedCase && audits.length === cases.length;
const report = {
  schemaVersion: 2,
  auditedAt: new Date().toISOString(),
  sourceRun: runDir,
  mode: useRepairs ? 'repairs-when-valid' : 'original-only',
  renderedPageVerified: batch.passed,
  metric: 'visually reviewed pages participating in at least one duplicate dominant mechanism/trajectory/orchestration relationship / all 16 planned pages; palette, copy and position changes do not establish diversity',
  ...(visualReviewSource ? { visualReviewSource } : {}),
  ...(interactionProfileSource ? { interactionProfileSource } : {}),
  rates: {
    originalGeneration: { passed: originalGenerated, total: cases.length, rate: originalGenerated / cases.length },
    postRepairAudit: { passed: auditPassed, total: cases.length, rate: completeAudit ? auditPassed / cases.length : null, repairedSelected },
    repairedCasesAudit: { passed: repairedPassed, total: repairedSelected, rate: repairedSelected ? repairedPassed / repairedSelected : null },
  },
  ...batch,
  cases: audits.map(audit => ({ id: audit.id, status: audit.status, reasons: audit.reasons, htmlSource: audit.htmlSource, htmlSha256: audit.htmlSha256, evidence: audit.evidence })),
};
await writeFile(path.join(evidenceDir, 'motion-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 1;
