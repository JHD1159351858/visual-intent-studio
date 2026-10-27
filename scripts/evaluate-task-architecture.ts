import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { planDesign } from '../server/design-planning';
import { loadDesignSkill } from '../server/design-skills';
import { modelFromEnvironment } from '../server/model';
import { motionIntensity } from '../shared/motion';

const scenarios = [
  { id: 'virus-anatomy', brief: '做病毒学结构学习页面，学生选择病毒、观察外层与内部结构，旋转、剖切并点选部位，理解各部位的作用与联系，也能针对当前结构提问。要求明显精致的强动效，帮助观察结构变化，说明和输入保持稳定。用教学示意资料，手机可用，支持暂停与减少动态。请根据学习任务决定内容组织与页面结构。' },
  { id: 'virus-practice', brief: '做病毒学练习与错题学习页面，学生完成结构与复制机制的选择题，提交后阅读解析，回看自己的错误、重做并确认是否理解。不需要操作结构模型。希望交互反馈鲜明、有精致动效，题目和选项稳定，手机可用。题目与记录是明确标注的本地演示。请根据学生的作答、反馈和复习过程决定内容组织与页面结构。' },
  { id: 'history-evidence', brief: '做历史史料分析学习页面，学生阅读两份对同一事件观点不同的史料，查找对应段落、标记引文、比较异同，再用证据写出自己的解释。可以就当前原文提问，保留引文出处。希望有鲜明历史气质和有意义的动态反馈，原文与写作区稳定，手机可用，资料明确为教学示意。请根据阅读、比较和论证任务决定页面结构。' },
  { id: 'music-listening', brief: '做音乐节奏听辨学习页面，学生聆听两个乐句、重复片段、在乐谱上标记差异，再作答并阅读对应小节的反馈。示例音频与题目先用明确标注的教学演示，缺少音频时不能伪造播放或声学分析结果。希望声音与标记的同步表现鲜明精致，题目和输入稳定，手机可用，支持暂停与减少动态。请根据聆听、对照和听辨过程决定页面结构。' },
];
const requested = new Set(process.argv.slice(2));
const cases = scenarios.filter(item => !requested.size || requested.has(item.id));
if (!cases.length) throw new Error('请选择 virus-anatomy、virus-practice、history-evidence 或 music-listening。');
const model = modelFromEnvironment();
if (model?.provider !== 'deepseek') throw new Error('请先在服务端配置 DeepSeek；评测不输出凭据。');
const output = path.resolve('artifacts/task-architecture-evaluation', 'run-' + Date.now().toString(36));
await mkdir(output, { recursive: true });
console.log(JSON.stringify({ output, cases: cases.map(item => item.id) }));
const results: Record<string, unknown>[] = [];
for (let start = 0; start < cases.length; start += 2) {
  await Promise.all(cases.slice(start, start + 2).map(async item => {
    const started = Date.now();
    const request = { brief: item.brief, selections: [] };
    try {
      const guidance = await loadDesignSkill(request);
      const plan = await planDesign(model, { brief: item.brief, conversation: [], confirmedSelections: [], motion: motionIntensity(request), recentDesigns: [] }, { skillGuidance: guidance.planning });
      await writeFile(path.join(output, item.id + '-plan.json'), JSON.stringify({ request, plan }, null, 2));
      const result = { id: item.id, planningValidated: true, durationMs: Date.now() - started, planCharacters: JSON.stringify(plan).length, learningGoal: plan.userTask, taskArchitecture: plan.taskArchitecture };
      results.push(result); console.log(JSON.stringify(result));
    } catch (error) {
      const result = { id: item.id, planningValidated: false, durationMs: Date.now() - started, code: (error as { code?: string }).code || 'EVALUATION_FAILED' };
      results.push(result); console.log(JSON.stringify(result));
    }
  }));
  await writeFile(path.join(output, 'report.json'), JSON.stringify({
    scope: '真实模型的内部任务与结构规划；未执行写稿、审查或页面渲染，字段有效不等于设计质量通过。',
    model: model.name, validated: results.filter(item => item.planningValidated).length, total: cases.length,
    renderedPageVerified: false, results,
  }, null, 2));
}
if (results.some(item => !item.planningValidated)) process.exitCode = 1;
