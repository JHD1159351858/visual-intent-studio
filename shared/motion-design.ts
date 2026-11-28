export const motionFamilyIds = ['scroll-scenes', 'spatial-scenes', 'procedural-fields', 'diagram-paths', 'image-compositing', 'kinetic-type', 'material-light', 'state-transitions', 'audio-sync', 'data-motion'] as const;
export type MotionFamily = typeof motionFamilyIds[number];
export interface MotionDesign {
  primary: MotionFamily;
  secondary: MotionFamily[];
  trigger: 'load' | 'scroll' | 'pointer' | 'action' | 'time' | 'audio';
  orchestration: 'continuous' | 'staged' | 'scrub' | 'reactive' | 'sequential';
  layout: 'editorial' | 'stage' | 'split' | 'grid' | 'flow' | 'canvas';
  rationale: string;
}
