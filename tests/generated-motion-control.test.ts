import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { secureHtml } from '../server/demo';

it('settles an opening transition and later interactions under manual pause or reduced motion', async () => {
  const source = '<!doctype html><html><head><style>#panel{opacity:.2;transition:opacity 4s}#panel.open{opacity:1}</style></head><body><button>打开或关闭</button><section id="panel">说明</section><script>document.querySelector("button").onclick=()=>document.querySelector("section").classList.toggle("open")</script></body></html>';
  const html = secureHtml(secureHtml(source, true), true);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    await expect(page.locator('style[data-vis-motion-control]').count()).resolves.toBe(1);
    const panel = page.locator('#panel');
    const click = () => page.getByRole('button').click();
    const active = () => panel.evaluate(el => el.getAnimations().filter(animation => animation.playState === 'running').length);
    await click();
    expect(await active()).toBeGreaterThan(0);
    await page.evaluate(() => { document.documentElement.dataset.motionPaused = 'true'; });
    expect(await panel.evaluate(el => getComputedStyle(el).opacity)).toBe('1');
    await click();
    expect(await active()).toBe(0);
    expect(await panel.evaluate(el => getComputedStyle(el).opacity)).toBe('0.2');
    await page.evaluate(() => { delete document.documentElement.dataset.motionPaused; });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await click();
    expect(await active()).toBe(0);
    expect(await panel.evaluate(el => getComputedStyle(el).opacity)).toBe('1');
  } finally { await browser.close(); }
}, 20000);
