import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { defaultDisplayRequirements, displayRequirementsText, isDisplayRequirements } from '../src/display-settings';
import { applyPageRequirements, promptNeedsRefresh, requirementsContextMessages, requirementsFingerprint } from '../src/requirements';
import { createSession, exportPayload, restoreSession, type PageRequirements } from '../src/session';

const requirements: PageRequirements = { audience: '大学生', features: ['查询资料'], visualStyle: '', motion: 'balanced', constraints: '保留导航' };
afterEach(() => vi.unstubAllGlobals());

describe('display requirements', () => {
  it('keeps older sessions valid and does not add adaptation requirements implicitly', () => {
    const draft = applyPageRequirements(createSession(), '地理学习页面', requirements);
    expect(restoreSession(JSON.stringify(draft)).pageRequirements?.display).toBeUndefined();
    expect(draft.messages.at(-1)?.content).not.toContain('显示适配');
  });
  it('persists settings and sends readable dimensions through the actual request/export messages', () => {
    const draft = applyPageRequirements(createSession(), '地理学习页面', { ...requirements, display: { mobile: 'required', tablet: 'not-required', viewports: ['qhd', 'laptop-1366'] } });
    const restored = restoreSession(JSON.stringify(draft));
    expect(restored.pageRequirements?.display?.viewports).toEqual(['laptop-1366', 'qhd']);
    const text = requirementsContextMessages(restored.messages).at(-1)?.content;
    expect(text).toContain('1366×768');
    expect(text).toContain('2560×1440');
    expect(text).toContain('必须适配手机');
    expect(text).toContain('不要求额外设计平板');
    expect(text).toContain('保留导航');
    expect(exportPayload(restored).messages?.at(-1)?.content).toBe(text);
  });
  it('marks an existing prompt outdated when target screens change and supersedes earlier preferences', () => {
    const first = applyPageRequirements(createSession(), '物理页面', { ...requirements, display: defaultDisplayRequirements() });
    const generated = { ...first, messages: [...first.messages, { role: 'assistant' as const, content: '专业开发提示词\n已有完整提示词' }], promptFingerprint: requirementsFingerprint(first) };
    const next = applyPageRequirements(generated, generated.brief, { ...requirements, display: { mobile: 'not-required', tablet: 'auto', viewports: ['full-hd'] } });
    expect(promptNeedsRefresh(next)).toBe(true);
    expect(next.messages.at(-1)?.content).toContain('不要求额外设计手机');
    expect(next.messages.at(-1)?.content).toContain('1920×1080');
  });
  it('rejects unknown viewport IDs and malformed adaptation options', () => {
    expect(isDisplayRequirements({ ...defaultDisplayRequirements(), viewports: ['invented-screen'] })).toBe(false);
    expect(isDisplayRequirements({ ...defaultDisplayRequirements(), mobile: true })).toBe(false);
    expect(displayRequirementsText({ mobile: 'not-required', tablet: 'required', viewports: ['ultra-hd'] })).toContain('3840×2160');
  });
  it('includes chosen device settings in the streaming request even after a long conversation', async () => {
    const draft = applyPageRequirements(createSession(), '物理实验台', { ...requirements, display: { mobile: 'required', tablet: 'auto', viewports: ['full-hd', 'qhd'] } });
    const messages = [...draft.messages, ...Array.from({ length: 45 }, (_, index) => ({ role: 'user' as const, content: `继续调整${index}` }))];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'result', result: { message: '完成', developerPrompt: '完整开发提示词', referenceEntryIds: [], assumptions: [] } })}\n\n`));
    vi.stubGlobal('fetch', fetchMock);
    await api.promptStream({ brief: draft.brief, messages, selections: [] }, () => {});
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(sent.messages).toHaveLength(40);
    expect(sent.messages[0].content).toContain('1920×1080');
    expect(sent.messages[0].content).toContain('2560×1440');
    expect(sent.messages[0].content).toContain('必须适配手机');
  });
});
