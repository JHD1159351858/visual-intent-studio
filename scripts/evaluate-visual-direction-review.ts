import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { reviewDesignPrompt } from '../server/design-planning';
import { loadDesignSkill } from '../server/design-skills';
import { modelFromEnvironment } from '../server/model';
import type { DesignPlan } from '../shared/design-planning';

const model = modelFromEnvironment();
if (model?.provider !== 'deepseek') throw new Error('请先在服务端配置 DeepSeek；评测不输出凭据。');
if (!process.argv[2] || !process.argv[3]) throw new Error('请提供已知基线与近似方案的规划JSON文件。');
const previous = JSON.parse(await readFile(path.resolve(process.argv[2]), 'utf8'));
const repeated = JSON.parse(await readFile(path.resolve(process.argv[3]), 'utf8'));
const plan: DesignPlan = repeated.plan;
const { direction, palette, typography, composition, surfaces, imagery, motion } = previous.plan.style;
const request = repeated.request;
const developerPrompt = [
  '请在目标工程实际实现以下教学演示页面，保留用户已有任务和稳定的阅读、输入与手机操作。',
  ...plan.taskArchitecture.taskViews.map(view => `${view.name}：${view.task}；${view.workspace}；${view.interaction}；帮助：${view.support}`),
  `整页视觉方向：${plan.style.direction}`, `配色：${plan.style.palette.join('；')}`,
  `字体：${plan.style.typography}`, `构图：${plan.style.composition}`, `材质：${plan.style.surfaces}`,
  `图像：${plan.style.imagery}`, `动效：${plan.style.motion}`,
  ...plan.assets.map(asset => `${asset.name}：待获取方式${asset.acquisition}；品质${asset.quality}；不可用时${asset.fallback}`),
  '以上均为待实现要求，教学示意数据明确标注，来源机制未作库内引用；交付可运行页面后再报告实际检查结果，当前不宣称页面验收。',
].join('\n');
const guidance = await loadDesignSkill(request);
const review = await reviewDesignPrompt(model, {
  plan, request, draft: { message: '构造的风格重复回归草稿', developerPrompt, referenceEntryIds: [], assumptions: [] }, referenceDetails: [],
  recentVisualDirections: [{ purpose: '实际已生成规划基线，非渲染页面', visualDirection: { direction, palette, typography, composition, surfaces, imagery, motion } }],
}, { skillGuidance: guidance.review });
const output = path.resolve('artifacts/visual-direction-review-evaluation', 'run-' + Date.now().toString(36));
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'report.json'), JSON.stringify({
  scope: '真实模型文字审查回归：草稿由已知近似规划构造，非真实写稿结果；无页面渲染或图像相似度评分。',
  developerPrompt, review, renderedPageVerified: false,
}, null, 2));
console.log(JSON.stringify({ output, review }));
if (review.verdict !== 'revise') process.exitCode = 1;
