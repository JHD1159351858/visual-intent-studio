import { describe, expect, it } from 'vitest';
import { motionMethods, selectMotionMethods, loadMotionGuidance, motionDesignSchema } from '../server/motion-design';

describe('task-led motion methods', () => {
  it('offers multiple methods without binding a subject to one template', () => {
    const selected = selectMotionMethods({ brief: '做一个物理波动实验网站', selections: [] }, []);
    expect(selected.methods).toHaveLength(10);
    expect(selected.allowedPrimary.length).toBeGreaterThan(3);
    expect(motionMethods.map(method => method.id)).toContain('procedural-fields');
  });
  it('prevents a dominant family exceeding thirty percent once there is enough history', () => {
    const history = Array.from({ length: 9 }, (_, i) => ({ motionDesign: { primary: i < 3 ? 'spatial-scenes' : 'diagram-paths' } }));
    const selected = selectMotionMethods({ brief: '做一个化学学习网站', selections: [] }, history);
    expect(selected.allowedPrimary).not.toContain('spatial-scenes');
    expect(selected.allowedPrimary).not.toContain('diagram-paths');
    expect(selected.allowedPrimary).toContain('image-compositing');
    expect(selected).not.toHaveProperty('measuredRepeatRate');
  });
  it('does not apply dynamic family quotas to an explicitly static page', () => {
    const history = Array.from({ length: 10 }, () => ({ motionDesign: { primary: 'diagram-paths' } }));
    expect(selectMotionMethods({ brief: '做一个纯静态的知识关系页面，不要动画', selections: [] }, history).allowedPrimary).toHaveLength(10);
  });
  it('keeps ordinary source-text preservation under the normal motion quota', () => {
    const history = Array.from({ length: 10 }, () => ({ motionDesign: { primary: 'diagram-paths' } }));
    expect(selectMotionMethods({ brief: '做一个历史学习网站，保持史料原文不变', selections: [] }, history).allowedPrimary).not.toContain('diagram-paths');
  });
  it('does not exempt the whole page when only an auxiliary border is confirmed', () => {
    const history = Array.from({ length: 10 }, () => ({ motionDesign: { primary: 'spatial-scenes' } }));
    const request = { brief: '做一个物理实验网站', selections: [{ entryId: 'border-beam', stage: 'effect' as const, placement: '开始按钮', target: '开始按钮', layer: 'border' as const, adjustments: '保留这项边框效果' }] };
    expect(selectMotionMethods(request, history).allowedPrimary).not.toContain('spatial-scenes');
  });
  it('exempts the explicitly requested technique without exempting unrelated saturated families', () => {
    const history = Array.from({ length: 9 }, (_, index) => ({ motionDesign: { primary: index < 3 ? 'spatial-scenes' : 'diagram-paths' } }));
    const selected = selectMotionMethods({ brief: '使用三维空间拆解模型做装配演示', selections: [] }, history);
    expect(selected.allowedPrimary).toContain('spatial-scenes');
    expect(selected.allowedPrimary).not.toContain('diagram-paths');
  });
  it('does not treat a rejected technique as a protected direction', () => {
    const history = Array.from({ length: 10 }, () => ({ motionDesign: { primary: 'spatial-scenes' } }));
    expect(selectMotionMethods({ brief: '做一个作品网站，不要三维模型', selections: [] }, history).allowedPrimary).not.toContain('spatial-scenes');
    expect(selectMotionMethods({ brief: '做一个三维作品网站', messages: [{ role: 'user', content: '不要三维模型，改用其他合适的呈现' }], selections: [] }, history).allowedPrimary).not.toContain('spatial-scenes');
  });
  it('preserves explicit techniques, local edits and confirmed selections', () => {
    const history = Array.from({ length: 10 }, () => ({ motionDesign: { primary: 'spatial-scenes' } }));
    for (const brief of ['只改标题，保留现有页面', '使用三维空间拆解模型做装配演示']) {
      expect(selectMotionMethods({ brief, selections: [] }, history).allowedPrimary).toContain('spatial-scenes');
    }
  });
  it('loads only selected allowlisted resources and rejects unknown paths', async () => {
    const guidance = await loadMotionGuidance(['diagram-paths', 'kinetic-type']);
    expect(guidance).toContain('diagram-paths');
    expect(guidance).toContain('kinetic-type');
    expect(guidance).not.toContain('## spatial-scenes');
    await expect(loadMotionGuidance(['../private'])).rejects.toMatchObject({ code: 'MOTION_SKILL_UNAVAILABLE' });
  });
  it('bounds and deduplicates the motion contract', () => {
    const valid = { primary: 'diagram-paths', secondary: ['kinetic-type'], trigger: 'action', orchestration: 'reactive', layout: 'flow', rationale: '沿关系路径解释因果变化' };
    expect(motionDesignSchema.safeParse(valid).success).toBe(true);
    expect(motionDesignSchema.safeParse({ ...valid, secondary: ['diagram-paths'] }).success).toBe(false);
    expect(motionDesignSchema.safeParse({ ...valid, secondary: ['kinetic-type', 'kinetic-type'] }).success).toBe(false);
    expect(motionDesignSchema.safeParse({ ...valid, primary: '../../secret' }).success).toBe(false);
  });
});
