import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import type { DemoPhoto } from './demo-photos';

const maxBytes = 320_000;
const agent = { 'User-Agent': 'VisualIntentStudio/1.0 (https://github.com/JHD1159351858/visual-intent-studio)' };

type CommonsImage = {
  title: string; index: number; pageid: number;
  imageinfo?: { mime: string; thumburl?: string; descriptionurl: string; width: number; height: number;
    extmetadata?: { LicenseShortName?: { value: string }; Artist?: { value: string } } }[];
};

// One public subject query, one verified JPEG, no browser network access.
export async function findPublicPhoto(query: string, parent?: AbortSignal): Promise<DemoPhoto | undefined> {
  if (!/^[a-z]+(?:[ -][a-z]+){1,5}$/i.test(query) || query.length > 72) return;
  const timeout = AbortSignal.timeout(8500);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  try {
    const api = new URL('https://commons.wikimedia.org/w/api.php');
    api.search = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', generator: 'search',
      gsrsearch: query + ' filetype:bitmap haslicense:unrestricted', gsrnamespace: '6', gsrlimit: '8',
      prop: 'imageinfo', iiprop: 'url|extmetadata|mime|size', iiextmetadatafilter: 'LicenseShortName|Artist', iiurlwidth: '1280' }).toString();
    const search = await fetch(api, { headers: agent, redirect: 'error', signal });
    if (!search.ok) return;
    const pages: CommonsImage[] = (await search.json()).query?.pages || [];
    const words = query.toLowerCase().split(/[ -]/);
    const candidates = pages.flatMap(page => {
      const info = page.imageinfo?.[0];
      const license = info?.extmetadata?.LicenseShortName?.value;
      if (!info?.thumburl || !license || !['CC0', 'Public domain'].includes(license) || info.mime !== 'image/jpeg' || info.width < 800 || info.height < 420) return [];
      if (new URL(info.thumburl).origin !== 'https://upload.wikimedia.org' || new URL(info.descriptionurl).origin !== 'https://commons.wikimedia.org') return [];
      const title = page.title.replace(/^File:/i, '').replace(/\.jpe?g$/i, '').slice(0, 180);
      const rank = words.filter(word => title.toLowerCase().includes(word)).length;
      return rank ? [{ page, info, title, license, rank }] : [];
    }).sort((a, b) => b.rank - a.rank || a.page.index - b.page.index);
    const match = candidates[0];
    if (!match) return;
    const image = await fetch(match.info.thumburl!, { headers: agent, redirect: 'error', signal });
    if (!image.ok || image.headers.get('content-type')?.split(';')[0] !== 'image/jpeg' || Number(image.headers.get('content-length')) > maxBytes) { await image.body?.cancel(); return; }
    const reader = image.body?.getReader();
    if (!reader) return;
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > maxBytes) { await reader.cancel(); return; }
      chunks.push(part.value);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return;
    const credit = load(match.info.extmetadata?.Artist?.value || '').text().trim().slice(0, 180) || 'Wikimedia Commons';
    return { id: 'commons-' + createHash('sha256').update(bytes).digest('hex').slice(0, 16), title: match.title, description: match.title,
      keywords: [], focalPoint: '50% 50%', credit, license: match.license, sourceUrl: match.info.descriptionurl, dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64') };
  } catch {
    parent?.throwIfAborted();
    return;
  }
}
