import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MotionDesign } from '../shared/motion-design';
import type { DesignPlan } from '../shared/design-planning';
import { motionSignatureSchema } from './motion-design';

export interface SelectionMainVisual {
  role: 'background' | 'hero' | 'title';
  family: string;
  entryIds: string[];
  description: string;
}

export interface SelectionVisualDirection {
  direction: string;
  palette: string[];
  typography: string;
  composition: string;
  surfaces: string;
  imagery: string;
  motion: string;
}

export interface SelectionHistoryRecord {
  id: string;
  pageKey: string;
  purpose: string;
  createdAt: string;
  referenceEntryIds: string[];
  mainVisuals?: SelectionMainVisual[];
  visualDirection?: SelectionVisualDirection;
  siteStructure?: ReturnType<typeof summarizeSiteStructure>;
  motionDesign?: Omit<MotionDesign, 'rationale'>;
}

export function summarizeSiteStructure(plan: DesignPlan) {
  return {
    entry: plan.composition.slice(0, 320),
    navigation: plan.navigation.slice(0, 320),
    views: plan.taskArchitecture.taskViews.slice(0, 3).map(view => ({
      workspace: view.workspace.slice(0, 180), interaction: view.interaction.slice(0, 180),
    })),
  };
}

const visualSchema = z.object({
  role: z.enum(['background', 'hero', 'title']),
  family: z.string(),
  entryIds: z.array(z.string()),
  description: z.string(),
});
const visualDirectionSchema = z.object({
  direction: z.string().max(200),
  palette: z.array(z.string().max(80)).min(1).max(8),
  typography: z.string().max(300),
  composition: z.string().max(500),
  surfaces: z.string().max(400),
  imagery: z.string().max(400),
  motion: z.string().max(400),
});
const recordSchema = z.object({
  id: z.string().min(1),
  pageKey: z.string().min(1),
  purpose: z.string(),
  createdAt: z.string().datetime(),
  referenceEntryIds: z.array(z.string()),
  mainVisuals: z.array(visualSchema).optional(),
  visualDirection: visualDirectionSchema.optional(),
  siteStructure: z.object({
    entry: z.string().max(320), navigation: z.string().max(320),
    views: z.array(z.object({ workspace: z.string().max(180), interaction: z.string().max(180) })).max(3),
  }).optional(),
  motionDesign: motionSignatureSchema.optional(),
});
const queues = new Map<string, Promise<void>>();

export class SelectionHistoryStore {
  private file: string;
  private queueKey: string;
  constructor(rootDir: string) {
    this.file = path.resolve(rootDir, 'data/selection-history.json');
    this.queueKey = process.platform === 'win32' ? this.file.toLowerCase() : this.file;
  }

  private async read(): Promise<SelectionHistoryRecord[]> {
    try {
      return z.array(recordSchema).parse(JSON.parse(await readFile(this.file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(`近期选材记录无法读取，请检查 ${this.file}；原文件已保留。`, { cause: error });
    }
  }

  async list(): Promise<SelectionHistoryRecord[]> {
    await queues.get(this.queueKey);
    return this.read();
  }

  record(record: Omit<SelectionHistoryRecord, 'id' | 'createdAt'>, options: { signal?: AbortSignal } = {}): Promise<void> {
    // Parsing projects the input onto the summary fields and excludes prompts or credentials.
    const summary = recordSchema.omit({ id: true, createdAt: true }).parse(record);
    const next = (queues.get(this.queueKey) || Promise.resolve()).then(async () => {
      options.signal?.throwIfAborted();
      const previous = await this.read();
      options.signal?.throwIfAborted();
      const records: SelectionHistoryRecord[] = [{ ...summary, id: randomUUID(), createdAt: new Date().toISOString() },
        ...previous.filter(item => item.pageKey !== summary.pageKey)].slice(0, 30);
      await mkdir(path.dirname(this.file), { recursive: true });
      options.signal?.throwIfAborted();
      const temporary = this.file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify(records, null, 2) + '\n', { encoding: 'utf8', signal: options.signal });
        options.signal?.throwIfAborted();
        await rename(temporary, this.file);
      } finally {
        await rm(temporary, { force: true });
      }
    });
    queues.set(this.queueKey, next.then(() => undefined, () => undefined));
    return next;
  }
}
