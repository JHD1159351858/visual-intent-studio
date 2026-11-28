import { load } from 'cheerio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeDemoPhotos, embedDemoPhotos, selectDemoPhotos } from '../server/demo-photos';
import { withoutBundledPhotoData, withoutPhotoData } from '../shared/demo-photos';
import { secureHtml } from '../server/demo';
import { findPublicPhoto } from '../server/public-photo';

afterEach(() => vi.unstubAllGlobals());

describe('offline subject photography', () => {
  it('embeds the same photograph once and keeps its placement on revision', async () => {
    const photos = await selectDemoPhotos('海洋保护主题展览，展示海洋生态与珊瑚');
    expect(photos.length).toBeGreaterThan(1);
    const id = photos[0].id;
    const html = `<!doctype html><html><head></head><body><figure data-vis-photo="${id}"></figure><aside data-vis-photo="${id}"></aside></body></html>`;
    const packed = await embedDemoPhotos(secureHtml(html), photos);
    expect((packed.match(/url\(data:image\/webp;base64,/g) || [])).toHaveLength(1);
    const $ = load(secureHtml(packed));
    expect($('figure').attr('data-photo-credit')).toBeTruthy();
    const compact = withoutPhotoData(packed);
    expect(compact).not.toContain('base64,');
    const retained = await selectDemoPhotos('扩大预约按钮', compact);
    expect(retained.map(photo => photo.id)).toContain(id);
    expect(await embedDemoPhotos(compact, retained)).toEqual(packed);
    expect(JSON.stringify(describeDemoPhotos(photos))).not.toContain('base64,');
  });
  it('leaves unmatched sites alone and rejects invented asset ids before reading a file', async () => {
    expect(await selectDemoPhotos('统计学回归训练')).toEqual([]);
    await expect(embedDemoPhotos('<figure data-vis-photo="../missing"></figure>', [])).rejects.toMatchObject({ code: 'DEMO_INVALID_ASSET' });
  });
  it('keeps a public photograph in the offline file and across revisions without sending JPEG bytes to the model', async () => {
    const info = { mime: 'image/jpeg', thumburl: 'https://upload.wikimedia.org/train.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Train.jpg', width: 1200, height: 900, extmetadata: { LicenseShortName: { value: 'Public domain' }, Artist: { value: '<span>Photographer</span>' } } };
    const search = { query: { pages: [{ title: 'File:Steam locomotive.jpg', pageid: 1, index: 1, imageinfo: [info] }] } };
    const network = vi.fn().mockResolvedValueOnce(Response.json(search)).mockResolvedValueOnce(new Response(new Uint8Array([255,216,255,217]), { headers: { 'content-type': 'image/jpeg' } }));
    vi.stubGlobal('fetch', network);
    const photo = (await findPublicPhoto('steam locomotive'))!;
    const packed = await embedDemoPhotos('<html><head></head><body><figure data-vis-photo="' + photo.id + '"></figure></body></html>', [photo]);
    const restored = await selectDemoPhotos('调整字号', withoutBundledPhotoData(packed));
    expect(restored[0]).toMatchObject({ id: photo.id, credit: 'Photographer', dataUrl: photo.dataUrl });
    expect(withoutPhotoData(packed)).not.toContain('base64,');
    expect(network).toHaveBeenCalledTimes(2);
    info.extmetadata.LicenseShortName.value = 'Rights reserved';
    network.mockResolvedValueOnce(Response.json(search));
    expect(await findPublicPhoto('steam locomotive')).toBeUndefined();
    expect(network).toHaveBeenCalledTimes(3);
  });
});
