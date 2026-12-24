// Checks the PWA basics: the service worker activates, the manifest has
// installable icons, and a poem opened once still renders offline.
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8788';
const poem = '/hafez/ghazal/sh1';
const browser = await chromium.launch();
let failed = false;
try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(base + poem);
  await page.waitForSelector('.couplet');
  await page.evaluate(() => navigator.serviceWorker.ready);
  // Load once more under the active worker so the data cache holds the poem.
  await page.reload();
  await page.waitForSelector('.couplet');
  const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  const sizes = manifest.icons.map((i) => i.sizes);
  console.log('manifest icons', sizes.join(' '), 'display', manifest.display);
  if (!sizes.includes('192x192') || !sizes.includes('512x512')) failed = true;

  // The data cache must not grow without limit: fill it past the cap, read one
  // more poem through the worker and expect it trimmed.
  const dataName = (await page.evaluate(() => caches.keys())).find((k) => k.startsWith('divan-data'));
  await page.evaluate(async (name) => {
    const c = await caches.open(name);
    for (let i = 0; i < 450; i++) await c.put(`/api/junk?i=${i}`, new Response('{}'));
  }, dataName);
  await page.goto(base + '/hafez/ghazal/sh2');
  await page.waitForSelector('.couplet');
  await page.waitForTimeout(1000);
  const entries = await page.evaluate(async (name) => (await (await caches.open(name)).keys()).length, dataName);
  console.log('data cache entries', entries);
  if (entries > 400) failed = true;
  await page.goto(base + poem);
  await page.waitForSelector('.couplet');

  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('.couplet', { timeout: 5000 });
  const couplets = await page.locator('.couplet').count();
  console.log('offline couplets', couplets);
  if (couplets !== 7) failed = true;
} catch (err) {
  console.error(err.message);
  failed = true;
} finally {
  await browser.close();
}
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
