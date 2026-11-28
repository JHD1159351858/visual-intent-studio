import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { load } from 'cheerio';
import { ApiError } from './core';

export type DemoPhoto = {
  id: string; title: string; description: string; keywords: string[];
  focalPoint: string; credit: string; sourceUrl: string; license: string; dataUrl?: string;
};

const directory = () => path.join(process.cwd(), 'design-library', 'visual-assets');

export async function selectDemoPhotos(brief: string, previousHtml = ''): Promise<DemoPhoto[]> {
  const catalog: DemoPhoto[] = JSON.parse(await readFile(path.join(directory(), 'catalog.json'), 'utf8'));
  const words = brief.toLowerCase();
  const existing = new Set<string>();
  if (previousHtml.includes('data-vis-photo')) {
    const $ = load(previousHtml);
    $('[data-vis-photo]').each((_i, node) => { existing.add($(node).attr('data-vis-photo')!); });
    // A downloaded page can be revised after a restart or on another server.
    for (const node of $('style[data-vis-public-photo]').toArray()) {
      const id = $(node).attr('data-vis-public-photo') || '';
      if (!/^commons-[a-f0-9]{16}$/.test(id) || !existing.has(id)) continue;
      const uri = $(node).text().match(/url\((data:image\/jpeg;base64,[a-zA-Z0-9+/=]{1,426668})\)/)?.[1];
      if (!uri) continue;
      const el = $(`[data-vis-photo="${id}"]`).first();
      const title = el.attr('data-photo-title') || '公共领域摄影';
      catalog.push({ id, title, description: title, keywords: [], focalPoint: '50% 50%', credit: el.attr('data-photo-credit') || '',
        sourceUrl: el.attr('data-photo-source') || '', license: el.attr('data-photo-license') || '', dataUrl: uri });
    }
  }
  const ranked = catalog.map(photo => ({ photo, score: photo.keywords.filter(keyword => words.includes(keyword.toLowerCase())).length }));
  const matches = ranked.filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  return catalog.filter(photo => existing.has(photo.id) || matches.some(match => match.photo === photo));
}

export function describeDemoPhotos(photos: DemoPhoto[]) {
  return photos.map(({ id, title, description, focalPoint, credit }) => ({ id, title, description, focalPoint, credit }));
}

export async function embedDemoPhotos(html: string, photos: DemoPhoto[]): Promise<string> {
  if (!html.includes('data-vis-photo')) return html;
  const $ = load(html);
  const rules: string[] = [];
  const used = new Set<string>();
  $('style[data-vis-photos],style[data-vis-public-photo]').remove();
  for (const node of $('[data-vis-photo]').toArray()) {
    const element = $(node);
    const id = element.attr('data-vis-photo');
    const photo = photos.find(item => item.id === id);
    if (!photo || !/^[a-z0-9-]+$/.test(photo.id)) {
      const fix = photos.length ? '可用的 id 为 ' + photos.map(item => item.id).join('、') : '本次没有摄影素材，移除全部 data-vis-photo 标记并实际绘制该对象';
      throw new ApiError(`未提供摄影素材「${id?.slice(0, 90)}」。${fix}。`, 502, 'DEMO_INVALID_ASSET');
    }
    element.attr('data-photo-title', photo.title).attr('data-photo-credit', photo.credit).attr('data-photo-license', photo.license).attr('data-photo-source', photo.sourceUrl);
    if (used.has(photo.id)) continue;
    used.add(photo.id);
    const uri = photo.dataUrl || 'data:image/webp;base64,' + (await readFile(/* turbopackIgnore: true */ path.join(directory(), photo.id + '.webp'))).toString('base64');
    const rule = `[data-vis-photo="${photo.id}"]{background-image:url(${uri})!important}:where([data-vis-photo="${photo.id}"]){background-size:cover;background-repeat:no-repeat;background-position:${photo.focalPoint}}`;
    if (photo.dataUrl) $('head').append($('<style>').attr('data-vis-public-photo', photo.id).text(rule));
    else rules.push(rule);
  }
  if (rules.length) $('head').append($('<style>').attr('data-vis-photos', '').text(rules.join('\n')));
  return $.html();
}
