import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  buildDynamicMask,
  compareMotionFingerprints,
  summarizeMotionBatch,
} from '../scripts/motion-fingerprint.mjs';

const mask = (cells: number[]) => ({ width: 4, height: 4, cells });

const observed = (overrides: Record<string, unknown> = {}) => ({
  status: 'observed',
  dominantTrigger: 'load',
  triggers: ['load'],
  channels: ['transform'],
  looping: true,
  coverage: 0.25,
  mask: mask([
    1, 1, 0, 0,
    1, 1, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ]),
  ...overrides,
});

describe('runtime motion evidence', () => {
  it('builds a dynamic mask from changed grayscale pixels', () => {
    const first = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]);
    const second = new Uint8Array([0, 0, 255, 255, 0, 0, 255, 255]);

    expect(buildDynamicMask([first, second], 4, 2, {
      gridWidth: 2,
      gridHeight: 1,
      pixelThreshold: 20,
      activePixelRatio: 0.5,
    })).toEqual({
      width: 2,
      height: 1,
      cells: [0, 1],
      coverage: 0.5,
      meaningful: true,
    });
  });

  it('treats translated versions of the same observed motion as duplicates', () => {
    const translated = observed({
      mask: mask([
        0, 0, 0, 0,
        0, 0, 1, 1,
        0, 0, 1, 1,
        0, 0, 0, 0,
      ]),
      declaredFamily: '完全不同的模型自报标签',
      palette: '白色',
      copy: '另一套页面文案',
    });

    expect(compareMotionFingerprints(observed(), translated)).toMatchObject({
      status: 'duplicate',
    });
  });

  it('does not count a palette or wording change as motion diversity', () => {
    const recolored = observed({ palette: '荧光绿', copy: '替换全部措辞' });
    expect(compareMotionFingerprints(observed(), recolored).status).toBe('duplicate');
  });

  it('does not let one small secondary trigger hide the same dominant motion', () => {
    const secondaryPointer = observed({ triggers: ['load', 'pointer'] });
    expect(compareMotionFingerprints(observed(), secondaryPointer).status).toBe('duplicate');
  });

  it('distinguishes materially different runtime channels', () => {
    const opacityOnly = observed({ channels: ['opacity'] });
    expect(compareMotionFingerprints(observed(), opacityOnly).status).toBe('distinct');
  });

  it('preserves the shape of horizontal and vertical dynamic regions', () => {
    const horizontal = observed({
      coverage: 0.5,
      mask: mask([
        0, 0, 0, 0,
        1, 1, 1, 1,
        1, 1, 1, 1,
        0, 0, 0, 0,
      ]),
    });
    const vertical = observed({
      coverage: 0.5,
      mask: mask([
        0, 1, 1, 0,
        0, 1, 1, 0,
        0, 1, 1, 0,
        0, 1, 1, 0,
      ]),
    });
    expect(compareMotionFingerprints(horizontal, vertical).status).toBe('distinct');
  });

  it('returns unknown when either page lacks meaningful runtime evidence', () => {
    expect(compareMotionFingerprints(observed(), {
      status: 'unknown',
      reason: '没有捕获到可判定的帧变化',
    })).toMatchObject({ status: 'unknown' });
  });
});

describe('batch repetition gate', () => {
  const cases = Array.from({ length: 16 }, (_, index) => ({ id: `case-${index + 1}` }));

  const auditsWithParticipants = (participantCount: number) => cases.map((item, index) => ({
    id: item.id,
    status: 'observed',
    htmlSha256: createHash('sha256').update(item.id).digest('hex'),
    evidence: { screenshots: [`frames/${item.id}-load-0.png`, `frames/${item.id}-load-1.png`], interaction: `${item.id}.json` },
    fingerprint: index < participantCount
      ? observed()
      : observed({ channels: [`channel-${index}`] }),
  }));

  // Synthetic protocol fixtures verify validation and arithmetic, not real visual quality.
  const visualReviewFor = (audits: ReturnType<typeof auditsWithParticipants>, participantCount = 4) => ({
    schemaVersion: 1,
    reviewer: 'assistant-visual-review',
    pages: audits.map(audit => ({ id: audit.id, htmlSha256: audit.htmlSha256, motion: { mechanism: 'synthetic observed mechanism', trajectory: 'synthetic observed trajectory', trigger: 'synthetic observed trigger', orchestration: 'synthetic observed timing' }, evidence: audit.evidence })),
    pairs: audits.flatMap((left, leftIndex) => audits.slice(leftIndex + 1).map((right, offset) => ({ left: left.id, right: right.id, leftHtmlSha256: left.htmlSha256, rightHtmlSha256: right.htmlSha256, decision: leftIndex < participantCount && leftIndex + offset + 1 < participantCount ? 'duplicate' : 'distinct', reason: 'Synthetic observable comparison for protocol arithmetic only.', leftEvidence: [left.evidence.screenshots[0]], rightEvidence: [right.evidence.screenshots[0]] }))),
  });

  it('keeps five candidate participants separate from actual repetition without visual review', () => {
    const report = summarizeMotionBatch(cases, auditsWithParticipants(5));
    expect(report).toMatchObject({
      totalPlanned: 16,
      audited: 16,
      candidateScreening: { participantCount: 5, candidateRate: 0.3125 },
      repetitionRate: null,
      threshold: 0.3,
      verdict: 'needs_visual_review',
      passed: false,
      visualReview: { schemaVersion: 1, complete: false },
    });
  });

  it('never automatically passes even when the candidate rate is below thirty percent', () => {
    const report = summarizeMotionBatch(cases, auditsWithParticipants(4));
    expect(report).toMatchObject({
      candidateScreening: { participantCount: 4, candidateRate: 0.25 },
      repetitionRate: null,
      verdict: 'needs_visual_review',
      passed: false,
    });
  });

  it.each(['same-fade-different-layout', 'different-canvas-same-region'] as const)('keeps the %s counterexample as candidate evidence only', example => {
    const audits = auditsWithParticipants(0);
    if (example === 'same-fade-different-layout') {
      audits[0].fingerprint = observed({ channels: ['opacity', 'raster'], coverage: 0.5, mask: mask([0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]) });
      audits[1].fingerprint = observed({ channels: ['opacity', 'raster'], coverage: 0.5, mask: mask([0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0]) });
    } else {
      audits[0].fingerprint = observed({ channels: ['raster'] });
      audits[1].fingerprint = observed({ channels: ['raster'] });
    }
    expect(summarizeMotionBatch(cases, audits)).toMatchObject({ candidateScreening: { candidateRate: example === 'same-fade-different-layout' ? 0 : 0.125 }, repetitionRate: null, verdict: 'needs_visual_review', passed: false });
  });

  it.each([[4, 0.25, 'pass', true], [5, 0.3125, 'fail', false]] as const)('computes actual repetition for %s synthetic participants only after a complete bound 120-pair review', (count, rate, verdict, passed) => {
    const audits = auditsWithParticipants(0);
    const report = summarizeMotionBatch(cases, audits, { visualReview: visualReviewFor(audits, count) });
    expect(report).toMatchObject({ candidateScreening: { candidateRate: 0 }, participantCount: count, repetitionRate: rate, verdict, passed, visualReview: { schemaVersion: 1, complete: true, status: 'complete', reviewedPairs: 120, reviewer: 'assistant-visual-review' } });
  });

  it.each(['missing-pair', 'duplicate-pair', 'hash-mismatch', 'unknown-page', 'missing-evidence', 'wrong-reviewer', 'failed-page', 'uncertain'] as const)('cannot pass with %s in a synthetic visual review', issue => {
    const audits = auditsWithParticipants(0); const review = visualReviewFor(audits);
    if (issue === 'missing-pair') review.pairs.pop();
    if (issue === 'duplicate-pair') review.pairs[119] = review.pairs[0];
    if (issue === 'hash-mismatch') review.pairs[0].leftHtmlSha256 = '0'.repeat(64);
    if (issue === 'unknown-page') review.pages[0].id = 'unknown';
    if (issue === 'missing-evidence') review.pages[0].evidence = { screenshots: [], interaction: '' };
    if (issue === 'wrong-reviewer') review.reviewer = 'automatic-family-labels';
    if (issue === 'failed-page') audits[0].status = 'failed';
    if (issue === 'uncertain') review.pairs[0].decision = 'uncertain';
    const report = summarizeMotionBatch(cases, audits, { visualReview: review });
    expect(report).toMatchObject({ repetitionRate: null, passed: false, visualReview: { complete: false } });
    expect(report.verdict).not.toBe('pass');
  });

  it('retains failed cases in the denominator and never records missing evidence as zero', () => {
    const audits = auditsWithParticipants(4).slice(0, 15);
    const report = summarizeMotionBatch(cases, audits);
    expect(report).toMatchObject({
      totalPlanned: 16,
      audited: 15,
      unknownCount: 1,
      repetitionRate: null,
      verdict: 'unknown',
      passed: false,
    });
  });
});

describe('browser motion fixture', () => {
  it('keeps a long static page unknown while detecting a moving one-pixel SVG line', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'motion-audit-fixture-'));
    try {
      const htmlDir = path.join(root, 'html');
      await mkdir(htmlDir, { recursive: true });
      const ids = ['static-long', 'thin-line', 'paused-css-leak', 'reduced-js-leak'];
      const cases = Array.from({ length: 16 }, (_, index) => ({ id: ids[index] || `missing-${index}` }));
      const pause = '<button onclick="document.getAnimations().forEach(a=>a.pause())">暂停动效</button>';
      await writeFile(path.join(htmlDir, 'static-long.html'), `<!doctype html><style>body{margin:0}section{height:900px;border-bottom:1px solid #ccc}</style>${pause}<section>静态第一屏</section><section>静态第二屏</section><section>静态第三屏</section>`);
      const labelledPause = '<button onclick="const off=document.body.classList.toggle(\'no-motion\');this.textContent=off?\'动效：关\':\'动效：开\'">动效：开</button>';
      const thinLineHtml = `<!doctype html><style>body{margin:0}@keyframes move{from{transform:translateX(0)}to{transform:translateX(420px)}}#line{animation:move 1s linear infinite alternate}body.no-motion #line{animation-play-state:paused}@media(prefers-reduced-motion:reduce){#line{animation:none}}</style>${labelledPause}<button aria-current="true">当前总览</button><button onclick="const l=document.getElementById('line');l.setAttribute('stroke',l.getAttribute('stroke')==='#111'?'#d30':'#111')">切换线条颜色</button><svg width="900" height="900"><line id="line" x1="40" y1="40" x2="40" y2="860" stroke="#111" stroke-width="1"/></svg>`;
      await writeFile(path.join(htmlDir, 'thin-line.html'), thinLineHtml);
      const cssLeakHtml = `<!doctype html><style>body{margin:0}#box{width:900px;height:600px;background:#111;opacity:.1;transition:opacity 1s linear}#box.on{opacity:.9}@media(prefers-reduced-motion:reduce){*{transition:none!important}}</style>${labelledPause}<button>总览导航</button><button id="content-toggle" onclick="document.getElementById('box').classList.toggle('on')">切换内容</button><div id="box"></div>`;
      await writeFile(path.join(htmlDir, 'paused-css-leak.html'), cssLeakHtml);
      await writeFile(path.join(htmlDir, 'reduced-js-leak.html'), `<!doctype html><style>body{margin:0}#box{width:300px;height:300px;background:#111}</style><button onclick="stopped=true;this.textContent='恢复动效'">暂停动效</button><button onclick="stopped=false;tick()">启动演示</button><div id="box"></div><script>let stopped=true,t=0;function tick(){if(stopped)return;t+=.1;document.getElementById('box').style.transform='translateX('+(240+240*Math.sin(t))+'px)';requestAnimationFrame(tick)}</script>`);
      await writeFile(path.join(root, 'cases.json'), JSON.stringify(cases));
      await writeFile(path.join(root, 'generation-report.json'), JSON.stringify({ results: cases.map((item, index) => index < ids.length
        ? { id: item.id, status: 'generated', htmlFile: `html/${item.id}.html` }
        : { id: item.id, status: 'failed' }) }));

      const interactionProfile = path.join(root, 'interaction-profile.json');
      const profile = { schemaVersion: 1, cases: { 'paused-css-leak': { htmlSha256: createHash('sha256').update(cssLeakHtml).digest('hex'), description: '直接切换内容，而不是点总览导航', prepare: [{ scrollY: 0 }], trigger: '#content-toggle' } } };
      await writeFile(interactionProfile, JSON.stringify(profile));
      const audit = spawnSync(process.execPath, [path.resolve('scripts/audit-demo-motion.mjs'), root, '--interaction-profile', interactionProfile], { encoding: 'utf8', timeout: 65_000 });
      expect(audit.error).toBeUndefined();
      const staticEvidence = JSON.parse(await readFile(path.join(root, 'motion-evidence', 'static-long.json'), 'utf8'));
      const thinLineEvidence = JSON.parse(await readFile(path.join(root, 'motion-evidence', 'thin-line.json'), 'utf8'));
      expect(staticEvidence.fingerprint.status).toBe('unknown');
      expect(staticEvidence.fingerprint.coverage).toBe(0);
      expect(staticEvidence.pause).toMatchObject({ status: 'not_exercised', afterInteraction: { status: 'not_exercised' } });
      expect(thinLineEvidence.fingerprint.status).toBe('observed');
      expect(thinLineEvidence.fingerprint.channels).toContain('transform');
      expect(thinLineEvidence.pause.status).toBe('pass');
      expect(thinLineEvidence.pause.afterInteraction).toMatchObject({ status: 'pass', control: 'button' });
      expect(thinLineEvidence.reducedMotion.afterInteraction).toMatchObject({ status: 'pass', coverage: 0 });
      const cssLeak = JSON.parse(await readFile(path.join(root, 'motion-evidence', 'paused-css-leak.json'), 'utf8'));
      expect(cssLeak.pause).toMatchObject({ status: 'fail', idle: { status: 'pass' }, afterInteraction: { status: 'fail' } });
      expect(cssLeak.reducedMotion).toMatchObject({ status: 'pass', afterInteraction: { status: 'pass' } });
      expect(cssLeak.primaryInteraction).toMatchObject({ htmlSha256: profile.cases['paused-css-leak'].htmlSha256, description: profile.cases['paused-css-leak'].description, trigger: '#content-toggle', source: { path: interactionProfile } });
      const jsLeak = JSON.parse(await readFile(path.join(root, 'motion-evidence', 'reduced-js-leak.json'), 'utf8'));
      expect(jsLeak.reducedMotion).toMatchObject({ status: 'fail', idle: { status: 'pass' }, afterInteraction: { status: 'fail' } });
      expect(thinLineEvidence.htmlSha256).toBe(createHash('sha256').update(thinLineHtml).digest('hex'));
      expect(thinLineEvidence.evidence.screenshots).toContain('frames/thin-line-load-0.png');
      expect(thinLineEvidence.evidence.interaction).toBe('thin-line.json');

      const validRepair = path.join(root, 'repairs', 'thin-line', '1');
      const unversionedRepair = path.join(root, 'repairs', 'thin-line', '2');
      await mkdir(validRepair, { recursive: true });
      await mkdir(unversionedRepair, { recursive: true });
      const hash = createHash('sha256').update(thinLineHtml).digest('hex');
      await writeFile(path.join(validRepair, 'result.html'), thinLineHtml);
      await writeFile(path.join(validRepair, 'result.json'), JSON.stringify({ status: 'ready', htmlFile: 'result.html' }));
      await writeFile(path.join(validRepair, 'metadata.json'), JSON.stringify({ status: 'succeeded', attempt: 1, source: { digest: 'fixture-source' }, originalHtmlSha256: hash, resultHtmlSha256: hash }));
      await writeFile(path.join(unversionedRepair, 'result.html'), thinLineHtml);
      await writeFile(path.join(unversionedRepair, 'metadata.json'), JSON.stringify({ status: 'succeeded', attempt: 2, originalHtmlSha256: hash, resultHtmlSha256: hash }));
      const incompleteReview = path.join(root, 'visual-review.json');
      await writeFile(incompleteReview, JSON.stringify({ schemaVersion: 1, reviewer: 'assistant-visual-review', pages: [], pairs: [] }));
      const repairedAudit = spawnSync(process.execPath, [path.resolve('scripts/audit-demo-motion.mjs'), root, '--case', 'thin-line', '--use-repairs', '--visual-review', incompleteReview], { encoding: 'utf8', timeout: 45_000 });
      expect(repairedAudit.error).toBeUndefined();
      const repairedEvidence = JSON.parse(await readFile(path.join(root, 'motion-evidence-repairs', 'thin-line.json'), 'utf8'));
      expect(repairedEvidence.htmlSource).toEqual({ kind: 'repair', attempt: 1, sourceDigest: 'fixture-source' });
      const repairedReport = JSON.parse(await readFile(path.join(root, 'motion-evidence-repairs', 'motion-report.json'), 'utf8'));
      expect(repairedReport.rates.repairedCasesAudit).toEqual({ passed: 1, total: 1, rate: 1 });
      expect(repairedReport).toMatchObject({ schemaVersion: 2, repetitionRate: null, passed: false, renderedPageVerified: false, visualReview: { schemaVersion: 1, complete: false, status: 'invalid' }, visualReviewSource: { path: incompleteReview } });
      profile.cases['paused-css-leak'].htmlSha256 = '0'.repeat(64);
      await writeFile(interactionProfile, JSON.stringify(profile));
      const mismatchedAudit = spawnSync(process.execPath, [path.resolve('scripts/audit-demo-motion.mjs'), root, '--case', 'paused-css-leak', '--interaction-profile', interactionProfile], { encoding: 'utf8', timeout: 15_000 });
      expect(mismatchedAudit.error).toBeUndefined();
      const mismatched = JSON.parse(await readFile(path.join(root, 'motion-evidence', 'paused-css-leak.json'), 'utf8'));
      expect(mismatched).toMatchObject({ status: 'failed', error: 'Primary interaction profile HTML hash does not match the selected page.', evidence: { screenshots: [] } });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 100_000);
});
