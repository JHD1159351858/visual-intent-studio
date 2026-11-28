import type { VisualLayer } from './types';
import type { MotionDesign } from './motion-design';

export interface DesignPlan {
  subject: string;
  userTask: string;
  taskArchitecture: {
    learningActions: string[];
    structureCandidates: string[];
    chosenStructure: string;
    choiceReason: string;
    taskViews: { name: string; task: string; workspace: string; interaction: string; motion: string; support: string }[];
  };
  concept: string;
  composition: string;
  primaryVisual: { subject: string; visibleScale: string; material: string; motion: string };
  navigation: string;
  readingArea: string;
  motionDesign: MotionDesign;
  style: {
    direction: string;
    alternatives: string[];
    palette: string[];
    typography: string;
    composition: string;
    surfaces: string;
    imagery: string;
    motion: string;
    differentiation: string;
  };
  assets: { name: string; acquisition: string; quality: string; fallback: string; photoQuery?: string }[];
  searches: { query: string; purpose: string; layer?: VisualLayer }[];
  acceptance: string[];
}

export interface DesignReview {
  verdict: 'pass' | 'revise';
  summary: string;
  issues: {
    category: 'requirements' | 'composition' | 'assets' | 'references' | 'motion' | 'implementation' | 'readability' | 'delivery';
    problem: string;
    evidence: string;
    fix: string;
  }[];
}
