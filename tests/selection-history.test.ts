import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SelectionHistoryStore } from '../server/selection-history';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile), rename: vi.fn(actual.rename) };
});

const roots: string[] = [];
async function temporaryRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'selection-history-'));
  roots.push(root);
  return root;
}
const sample = (pageKey = 'page-one') => ({
  pageKey,
  purpose: '课程资料查询页',
  referenceEntryIds: ['aurora', 'floating-books'],
  mainVisuals: [{ role: 'hero' as const, family: 'floating-objects', entryIds: ['floating-books'], description: '悬浮的课程书册' }],
});
const visualDirection = (direction = '暖色档案编辑风格') => ({
  direction,
  palette: ['暖白', '朱红'],
  typography: '衬线标题配易读的无衬线正文',
  composition: '资料索引与长篇阅读并列',
  surfaces: '平面纸张质感与细分隔线',
  imagery: '与资料主题有关的实物图像',
  motion: '索引切换时短暂淡入，正文保持稳定',
});
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('recent selection history persistence', () => {
  it('starts empty and persists only summaries across store instances', async () => {
    const root = await temporaryRoot();
    const store = new SelectionHistoryStore(root);
    expect(await store.list()).toEqual([]);
    await store.record({ ...sample(), prompt: '不得保存完整提示词', apiKey: '不得保存密钥' } as ReturnType<typeof sample>);
    const records = await new SelectionHistoryStore(root).list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject(sample());
    expect(records[0].id).toEqual(expect.any(String));
    expect(new Date(records[0].createdAt).toISOString()).toBe(records[0].createdAt);
    const saved = await readFile(path.join(root, 'data/selection-history.json'), 'utf8');
    expect(saved).not.toContain('prompt');
    expect(saved).not.toContain('apiKey');
  });

  it('persists the compact visual direction across store instances', async () => {
    const root = await temporaryRoot();
    const summary = { ...sample(), visualDirection: visualDirection() };
    await new SelectionHistoryStore(root).record(summary);
    const records = await new SelectionHistoryStore(root).list();
    expect(records[0].visualDirection).toEqual(summary.visualDirection);
    expect(JSON.parse(await readFile(path.join(root, 'data/selection-history.json'), 'utf8'))[0].visualDirection).toEqual(summary.visualDirection);
  });

  it('reads legacy records without a visual direction and preserves them on the next write', async () => {
    const root = await temporaryRoot();
    const legacy = { ...sample('legacy-page'), id: 'legacy-record', createdAt: '2026-10-25T00:00:00.000Z' };
    await mkdir(path.join(root, 'data'), { recursive: true });
    await writeFile(path.join(root, 'data/selection-history.json'), JSON.stringify([legacy]), 'utf8');
    const store = new SelectionHistoryStore(root);
    expect(await store.list()).toEqual([legacy]);
    await store.record({ ...sample('new-page'), visualDirection: visualDirection() });
    expect((await new SelectionHistoryStore(root).list())[1]).toEqual(legacy);
  });

  it('strips unknown sensitive fields from the visual direction before saving', async () => {
    const root = await temporaryRoot();
    const summary = { ...sample(), visualDirection: { ...visualDirection(), prompt: 'PRIVATE_FULL_PROMPT', alternatives: ['PRIVATE_ALTERNATIVE'], differentiation: 'PRIVATE_COMPARISON', private: { conversation: 'PRIVATE_CHAT' } } };
    await new SelectionHistoryStore(root).record(summary);
    const records = await new SelectionHistoryStore(root).list();
    expect(records[0].visualDirection).toEqual(visualDirection());
    expect(await readFile(path.join(root, 'data/selection-history.json'), 'utf8')).not.toMatch(/PRIVATE_|prompt|alternatives|differentiation|conversation/);
  });

  it('replaces the visual direction when the same page is updated', async () => {
    const store = new SelectionHistoryStore(await temporaryRoot());
    await store.record({ ...sample('page-one'), visualDirection: visualDirection() });
    await store.record(sample('page-two'));
    const replacement = { ...visualDirection('冷色仪器控制台'), palette: ['深灰', '青色'], composition: '参数调节与实验结果分列' };
    await store.record({ ...sample('page-one'), visualDirection: replacement });
    const records = await store.list();
    expect(records.map(record => record.pageKey)).toEqual(['page-one', 'page-two']);
    expect(records[0].visualDirection).toEqual(replacement);
  });

  it('accepts the visual direction at every declared field limit', async () => {
    const store = new SelectionHistoryStore(await temporaryRoot());
    const maximum = { direction: '方'.repeat(200), palette: Array(8).fill('色'.repeat(80)), typography: '字'.repeat(300), composition: '构'.repeat(500), surfaces: '面'.repeat(400), imagery: '图'.repeat(400), motion: '动'.repeat(400) };
    await store.record({ ...sample(), visualDirection: maximum });
    expect((await store.list())[0].visualDirection).toEqual(maximum);
  });

  it.each([
    ['direction', { direction: '方'.repeat(201) }],
    ['empty palette', { palette: [] }],
    ['too many colors', { palette: Array(9).fill('蓝') }],
    ['long color', { palette: ['色'.repeat(81)] }],
    ['typography', { typography: '字'.repeat(301) }],
    ['composition', { composition: '构'.repeat(501) }],
    ['surfaces', { surfaces: '面'.repeat(401) }],
    ['imagery', { imagery: '图'.repeat(401) }],
    ['motion', { motion: '动'.repeat(401) }],
  ])('rejects a visual direction beyond its %s boundary without writing history', async (_label, change) => {
    const store = new SelectionHistoryStore(await temporaryRoot());
    const summary = { ...sample(), visualDirection: { ...visualDirection(), ...change } };
    await expect(async () => { await store.record(summary); }).rejects.toThrow();
    expect(await store.list()).toEqual([]);
  });

  it('replaces earlier revisions of the same page without increasing frequency', async () => {
    const store = new SelectionHistoryStore(await temporaryRoot());
    await store.record(sample('page-one'));
    await store.record(sample('page-two'));
    await store.record({ ...sample('page-one'), referenceEntryIds: ['new-effect'] });
    const records = await store.list();
    expect(records.map(record => record.pageKey)).toEqual(['page-one', 'page-two']);
    expect(records[0].referenceEntryIds).toEqual(['new-effect']);
  });

  it('keeps the latest thirty different pages', async () => {
    const store = new SelectionHistoryStore(await temporaryRoot());
    for (let index = 0; index < 35; index++) await store.record(sample(`page-${index}`));
    const records = await store.list();
    expect(records).toHaveLength(30);
    expect(records[0].pageKey).toBe('page-34');
    expect(records.at(-1)?.pageKey).toBe('page-5');
  });

  it('serializes concurrent writes from different instances sharing a root', async () => {
    const root = await temporaryRoot();
    const first = new SelectionHistoryStore(root);
    const second = new SelectionHistoryStore(path.join(root, '.'));
    await Promise.all(Array.from({ length: 25 }, (_, index) => (index % 2 ? first : second).record(sample(`concurrent-${index}`))));
    const records = await first.list();
    expect(records).toHaveLength(25);
    expect(new Set(records.map(record => record.pageKey)).size).toBe(25);
    expect(JSON.parse(await readFile(path.join(root, 'data/selection-history.json'), 'utf8'))).toEqual(records);
  });

  it('rejects an already-cancelled record without creating history', async () => {
    const root = await temporaryRoot();
    const store = new SelectionHistoryStore(root);
    const controller = new AbortController(); controller.abort();
    await expect(store.record(sample(), { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(await store.list()).toEqual([]);
    await expect(readFile(path.join(root, 'data/selection-history.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips a cancelled queued record and preserves the preceding commit', async () => {
    const root = await temporaryRoot();
    const store = new SelectionHistoryStore(root);
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let release!: () => void; let started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const writing = new Promise<void>(resolve => { started = resolve; });
    vi.mocked(writeFile).mockImplementationOnce(async (...args) => { started(); await waiting; return actual.writeFile(...args); });
    const first = store.record(sample('committed'));
    await writing;
    const controller = new AbortController();
    const cancelled = new SelectionHistoryStore(root).record(sample('cancelled'), { signal: controller.signal });
    controller.abort(); release();
    await first;
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect((await store.list()).map(record => record.pageKey)).toEqual(['committed']);
  });

  it('removes its temporary file when cancelled after writing and lets the next writer commit', async () => {
    const root = await temporaryRoot();
    const store = new SelectionHistoryStore(root);
    await store.record(sample('previous'));
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const controller = new AbortController();
    vi.mocked(writeFile).mockImplementationOnce(async (...args) => { await actual.writeFile(...args); controller.abort(); });
    const cancelled = store.record(sample('cancelled'), { signal: controller.signal });
    const next = new SelectionHistoryStore(root).record(sample('next'));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    await next;
    expect((await store.list()).map(record => record.pageKey)).toEqual(['next', 'previous']);
    expect(await readdir(path.join(root, 'data'))).toEqual(['selection-history.json']);
  });

  it('keeps a committed record when cancellation arrives after rename', async () => {
    const root = await temporaryRoot();
    const store = new SelectionHistoryStore(root);
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const controller = new AbortController();
    vi.mocked(rename).mockImplementationOnce(async (...args) => { await actual.rename(...args); controller.abort(); });
    const committed = store.record(sample('committed'), { signal: controller.signal });
    const next = new SelectionHistoryStore(root).record(sample('next'));
    await expect(committed).resolves.toBeUndefined();
    await next;
    expect((await store.list()).map(record => record.pageKey)).toEqual(['next', 'committed']);
  });

  it.each(['{broken', '{}', '[{"pageKey":"missing-fields"}]'])('reports damaged data without overwriting it: %s', async damaged => {
    const root = await temporaryRoot();
    const file = path.join(root, 'data/selection-history.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, damaged, 'utf8');
    const store = new SelectionHistoryStore(root);
    await expect(store.list()).rejects.toThrow(/selection-history\.json/);
    await expect(store.record(sample())).rejects.toThrow(/selection-history\.json/);
    expect(await readFile(file, 'utf8')).toBe(damaged);
  });
});
