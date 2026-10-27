import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadDesignSkill } from '../server/design-skills';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture(interaction = false, review = true) {
  const root = await mkdtemp(path.join(tmpdir(), 'design-skill-')); roots.push(root);
  const directory = path.join(root, 'skills/frontend-design');
  await mkdir(path.join(directory, 'references'), { recursive: true });
  await writeFile(path.join(directory, 'SKILL.md'), 'PRIMARY_DESIGN_METHOD');
  if (interaction) await writeFile(path.join(directory, 'references/interaction.md'), 'INTERACTION_METHOD');
  if (review) await writeFile(path.join(directory, 'references/review.md'), 'REVIEW_METHOD');
  return root;
}

describe('project design skill guidance', () => {
  it('loads one primary method and reserves critique for review without reading an irrelevant reference', async () => {
    const result = await loadDesignSkill({ brief: '设计静态天文展览海报', selections: [] }, await fixture());
    expect(result.planning).toContain('PRIMARY_DESIGN_METHOD');
    expect(result.review).toContain('PRIMARY_DESIGN_METHOD');
    expect(result.review).toContain('REVIEW_METHOD');
    expect(result.planning).not.toContain('REVIEW_METHOD');
    expect(JSON.stringify(result)).not.toContain('INTERACTION_METHOD');
  });

  it('loads interaction guidance for existing user tasks without treating assistant suggestions as requirements', async () => {
    const root = await fixture(true);
    const input = { brief: '设计天文展览海报', selections: [], messages: [{ role: 'assistant' as const, content: '建议添加登录、上传与练习' }] };
    const first = await loadDesignSkill(input, root);
    expect(JSON.stringify(first)).not.toContain('INTERACTION_METHOD');
    const second = await loadDesignSkill({ ...input, messages: [...input.messages, { role: 'user', content: '学生能提问，手机操作方便' }] }, root);
    for (const guidance of Object.values(second)) expect(guidance).toContain('INTERACTION_METHOD');
    expect(input.messages).toHaveLength(1);
  });

  it('keeps user scope, confirmed choices, output protocol and motion intent above general methods', async () => {
    const result = await loadDesignSkill({ brief: '只改标题，保留强动效与已确认配色', selections: [] }, await fixture());
    for (const guidance of Object.values(result)) {
      expect(guidance).toContain('最新明确要求');
      expect(guidance).toContain('已确认');
      expect(guidance).toContain('输出协议');
      expect(guidance).toContain('强动效');
      expect(guidance).toContain('局部修改');
    }
  });

  it('recognizes the placement in confirmed selections created before the optional target field existed', async () => {
    const result = await loadDesignSkill({ brief: '按已确认方案生成', selections: [{ entryId: 'confirmed-input', stage: 'style', placement: '问题输入框', adjustments: '' }] }, await fixture(true));
    expect(result.planning).toContain('INTERACTION_METHOD');
    expect(result.review).toContain('INTERACTION_METHOD');
  });

  it.each([false, true])('reports missing packaged resources before generation without exposing local paths: interaction=%s', async interaction => {
    const root = await fixture(false, false);
    await expect(loadDesignSkill({ brief: interaction ? '手机提问表单' : '静态海报', selections: [] }, root)).rejects.toMatchObject({
      code: 'DESIGN_SKILL_UNAVAILABLE', status: 503, message: expect.not.stringContaining(root),
    });
  });

  it('uses the repository resources without depending on personal Codex skill folders', async () => {
    const result = await loadDesignSkill({ brief: '手机提问学习助手', selections: [] });
    const primary = await readFile('skills/frontend-design/SKILL.md', 'utf8');
    const interaction = await readFile('skills/frontend-design/references/interaction.md', 'utf8');
    const review = await readFile('skills/frontend-design/references/review.md', 'utf8');
    expect(result.planning).toContain(primary);
    expect(result.planning).toContain(interaction);
    expect(result.review).toContain(review);
    expect(result.planning).not.toMatch(/Administrator|CODEX_HOME|\.claude/);
  });
});
