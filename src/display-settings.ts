export const displayViewports = [
  { id: 'laptop-1366', label: '笔记本', width: 1366, height: 768 },
  { id: 'laptop-1440', label: '宽屏笔记本', width: 1440, height: 900 },
  { id: 'full-hd', label: '1080P', width: 1920, height: 1080 },
  { id: 'qhd', label: '2K', width: 2560, height: 1440 },
  { id: 'ultra-hd', label: '4K', width: 3840, height: 2160 },
] as const;

export interface DisplayRequirements {
  mobile: 'auto' | 'required' | 'not-required';
  tablet: 'auto' | 'required' | 'not-required';
  viewports: string[];
}

export const defaultDisplayRequirements = (): DisplayRequirements => ({ mobile: 'auto', tablet: 'auto', viewports: [] });
const adaptationLabels = { auto: '按需决定', required: '需要', 'not-required': '不要求' };

export function isDisplayRequirements(value: unknown): value is DisplayRequirements {
  const item = value as DisplayRequirements;
  return !!item && ['auto', 'required', 'not-required'].includes(item.mobile) && ['auto', 'required', 'not-required'].includes(item.tablet) && Array.isArray(item.viewports) && item.viewports.length <= displayViewports.length && item.viewports.every(id => displayViewports.some(viewport => viewport.id === id));
}

export function normalizeDisplayRequirements(value: DisplayRequirements): DisplayRequirements {
  return { mobile: value.mobile, tablet: value.tablet, viewports: displayViewports.filter(viewport => value.viewports.includes(viewport.id)).map(viewport => viewport.id) };
}

export function displayRequirementsSummary(value?: DisplayRequirements): string {
  if (!value) return '按页面需求决定';
  const screens = displayViewports.filter(viewport => value.viewports.includes(viewport.id)).map(viewport => `${viewport.label}（${viewport.width}×${viewport.height}）`);
  return [`手机：${adaptationLabels[value.mobile]}`, `平板：${adaptationLabels[value.tablet]}`, screens.length ? screens.join('、') : '桌面尺寸按需决定'].join(' · ');
}

export function displayRequirementsText(value: DisplayRequirements): string {
  const mobile = value.mobile === 'required' ? '必须适配手机，检查320、375、390、430px视口；触控目标至少44px，核心功能可用，无横向溢出。' : value.mobile === 'not-required' ? '本轮不要求额外设计手机布局，以约定的目标设备为交付范围。' : '手机适配按页面需求决定，未指定为强制交付。';
  const tablet = value.tablet === 'required' ? '必须适配平板，检查768和1024px视口，横竖屏均可操作。' : value.tablet === 'not-required' ? '本轮不要求额外设计平板布局。' : '平板适配按页面需求决定，未指定为强制交付。';
  return `${displayRequirementsSummary(value)}。${mobile}${tablet}所选桌面尺寸是参考视口，实际按浏览器可用宽度自适应，不能锁死页面宽度或靠整体缩放适配；保留构图层次，较矮笔记本上的主要操作须可达。`;
}
