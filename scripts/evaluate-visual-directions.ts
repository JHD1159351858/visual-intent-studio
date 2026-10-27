import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { planDesign } from '../server/design-planning';
import { loadDesignSkill } from '../server/design-skills';
import { modelFromEnvironment } from '../server/model';
import { motionIntensity } from '../shared/motion';
import type { SelectionVisualDirection } from '../server/selection-history';

const model = modelFromEnvironment();
if (model?.provider !== 'deepseek') throw new Error('请先在服务端配置 DeepSeek；评测不输出凭据。');
const request = {
  brief: '做大学病毒学学习助手，学生选择病毒、观察结构与复制过程，阅读说明并完成练习，也能就当前内容提问。整套页面要有统一而鲜明的视觉风格和精致强动效，文字与操作稳定，手机可用，支持暂停与减少动态；内容是明确标注的教学示意。请自行决定适合的整体艺术方向、配色、字体、构图、材质、图像手法和动效节奏。',
  selections: [],
};
const output = path.resolve('artifacts/visual-direction-evaluation', 'run-' + Date.now().toString(36));
await mkdir(output, { recursive: true });
const recentVisualDirections: { purpose: string; visualDirection: SelectionVisualDirection }[] = [];
if (process.argv[2]) {
  const baseline = JSON.parse(await readFile(path.resolve(process.argv[2]), 'utf8')).plan.style;
  const { direction, palette, typography, composition, surfaces, imagery, motion } = baseline;
  recentVisualDirections.push({ purpose: '实际已生成的上一份规划基线，非实际交付历史', visualDirection: { direction, palette, typography, composition, surfaces, imagery, motion } });
}
const cases = recentVisualDirections.length ? ['next-project-same-brief'] : ['first-project', 'next-project-same-brief'];
console.log(JSON.stringify({ output, cases }));
const results: Record<string, unknown>[] = [];
for (const id of cases) {
  const started = Date.now();
  try {
    const guidance = await loadDesignSkill(request);
    const context = { brief: request.brief, conversation: [], confirmedSelections: [], motion: motionIntensity(request), recentDesigns: [], recentVisualDirections };
    const plan = await planDesign(model, context, { skillGuidance: guidance.planning });
    await writeFile(path.join(output, id + '-plan.json'), JSON.stringify({ request, recentVisualDirections, plan }, null, 2));
    const result = { id, planningValidated: true, durationMs: Date.now() - started, planCharacters: JSON.stringify(plan).length, style: plan.style };
    results.push(result); console.log(JSON.stringify(result));
    const { direction, palette, typography, composition, surfaces, imagery, motion } = plan.style;
    recentVisualDirections.push({ purpose: '同一病毒学需求的上一份规划基线，非实际交付历史', visualDirection: { direction, palette, typography, composition, surfaces, imagery, motion } });
  } catch (error) {
    const result = { id, planningValidated: false, durationMs: Date.now() - started, code: (error as { code?: string }).code || 'EVALUATION_FAILED' };
    results.push(result); console.log(JSON.stringify(result));
    process.exitCode = 1;
  }
  await writeFile(path.join(output, 'report.json'), JSON.stringify({
    scope: '同需求真实规划比较，可带入已有实际规划的视觉意图摘要；未写成功历史，未执行写稿、审查或页面渲染，字段有效不等于视觉质量通过。',
    model: model.name, validated: results.filter(item => item.planningValidated).length, total: cases.length,
    renderedPageVerified: false, results,
  }, null, 2));
  if (process.exitCode) break;
}
