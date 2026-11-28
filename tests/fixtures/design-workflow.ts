type AuthorFetch = (url: string, init: RequestInit) => Promise<Response>;

export function withPassingDesignWorkflow(authorFetch: AuthorFetch): AuthorFetch {
  return async (url, init) => {
    const body = JSON.parse(String(init.body));
    const context = JSON.parse(body.messages.find((message: { role: string }) => message.role === 'user').content);
    let value: unknown;
    if (context.task === 'plan_design') value = {
      subject: context.brief,
      userTask: '输入问题、查看资料，并阅读清楚标注来源的结果。',
      taskArchitecture: {
        learningActions: ['输入问题', '查看资料', '核对结果来源'],
        structureCandidates: ['问题与资料的共享工作区', '资料阅读与提问分视图'], chosenStructure: '问题与资料的共享工作区',
        choiceReason: '提问与资料对照共用上下文，来源可以随结果就近展开。',
        taskViews: [{ name: '资料问答', task: '结合课程资料解答当前问题', workspace: '问题输入、结果阅读与可展开来源组成共享工作区', interaction: '输入问题后查看结果与出处', motion: '仅在资料关系展示层按需变化，阅读保持稳定', support: '解释与帮助随当前结果展开' }],
      },
      concept: '以当前页面主题的可辨识实体组织视觉空间，功能入口清楚可用。',
      composition: '首屏主视觉与问题输入并列，导航连接资料查看和结果阅读区域。',
      motionDesign: { primary: 'diagram-paths' as const, secondary: [], trigger: 'action' as const, orchestration: 'reactive' as const, layout: 'flow' as const, rationale: '按任务关系描绘与联动，正文保持稳定' }, primaryVisual: { subject: '与页面需求相关的主题实体及资料', visibleScale: '首屏中清晰可辨的主体', material: '轮廓清楚、层次分明的主题材质', motion: '主体有可见变化，输入与阅读区域保持稳定，并提供暂停。' },
      navigation: '提问、资料与结果使用明确入口，并保留共享输入状态。',
      readingArea: '问题、答案与资料出处使用稳定的独立阅读面。',
      style: { direction: '资料关系与稳定阅读组成清晰的课程工作界面', alternatives: ['采用原文阅读为主、问题按需展开的连续页面'], palette: ['高对比正文与背景', '主题强调色'], typography: '系统字体，标题与正文层级清楚。', composition: '主题图形与问题输入并列，结果和来源形成连续阅读层级', surfaces: '阅读区域用实色表面，资料关系以细线区分', imagery: '资料形态与来源关系使用一致的清楚轮廓', motion: '资料关系按任务变化，问题与答案保持稳定', differentiation: '以资料图形、细线关系和连续阅读共同建立方向，无历史样本时不作相似度声明' },
      assets: [{ name: '主题主视觉', acquisition: '根据需求选择真实素材或独立绘制', quality: '主体清晰且适配首屏尺寸', fallback: '保留静态主题图形' }],
      searches: [],
      acceptance: ['主题主体可辨识且符合用户需求。', '问题输入、资料查看与结果阅读可实际操作。', '手机可阅读，暂停与减少动态模式有效。'],
    };
    else if (context.task === 'review_design_prompt') value = { verdict: 'pass', summary: '文字审查通过；未渲染页面。', issues: [] };
    else return authorFetch(url, init);
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(value), reasoning_content: 'DO_NOT_SHOW_THINKING' }, finish_reason: 'stop' }] }), { headers: { 'Content-Type': 'application/json' } });
  };
}
