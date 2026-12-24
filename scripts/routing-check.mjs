// Checks routing and focus behaviour: the skip link moves focus, a route change
// focuses the heading and does not make <main> a live region, Back restores the
// scroll position, a malformed URL shows a message, corrupt favourites storage
// does not break poem pages.
// Usage: npm run dev (in another shell), then node scripts/routing-check.mjs [base-url]
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8788';
const browser = await chromium.launch();
const problems = [];
let checks = 0;
const expect = (ok, msg) => {
  checks++;
  if (!ok) problems.push(msg);
};
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.goto(base + '/hafez');
  await page.waitForSelector('.books');

  // Skip link.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement.classList.contains('skip')), 'first Tab is not the skip link');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => document.activeElement.id === 'app' || !!document.activeElement.closest('#app')), 'skip link did not move focus into the page');
  expect((await page.getAttribute('#app', 'aria-live')) === null, '<main> is still a live region');
  expect(await page.locator('#route-status[role=status]').count() === 1, 'no status region');

  // Route change focuses the heading.
  await page.click('a[href^="/hafez/"]');
  await page.waitForSelector('#app h1');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.activeElement.tagName === 'H1'), 'route change did not focus the h1');
  expect((await page.textContent('#route-status')).includes('دیوان'), 'status region empty after a route change');

  // Back restores scroll.
  await page.goto(base + '/hafez/ghazal');
  await page.waitForSelector('#app li a');
  await page.evaluate(() => window.scrollTo(0, 2500));
  // A DOM click, so Playwright does not scroll the link into view first.
  const y0 = await page.evaluate(() => {
    const y = window.scrollY;
    document.querySelectorAll('#app li a')[60].click();
    return y;
  });
  await page.waitForSelector('article, .poem');
  await page.goBack();
  await page.waitForSelector('#app li a');
  await page.waitForTimeout(400);
  const y1 = await page.evaluate(() => window.scrollY);
  expect(y0 > 1000 && Math.abs(y1 - y0) < 300, `Back lost the scroll position (${y0} -> ${y1})`);

  // Malformed URL.
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/%E0%A4%A');
  await page.waitForTimeout(800);
  expect((await page.textContent('#app')).trim().length > 0, 'malformed URL left a blank page');
  expect(errors.length === 0, `malformed URL threw: ${errors}`);

  // Corrupt favourites.
  await page.goto(base + '/hafez');
  await page.evaluate(() => localStorage.setItem('divan-favorites', JSON.stringify({ poems: [null, 5, { url: 3 }], couplets: [null] })));
  const keys = await page.evaluate(() => Object.keys(localStorage));
  console.log('storage keys', keys);
  await page.goto(base + '/hafez/ghazal/sh1');
  await page.waitForSelector('article', { timeout: 15000 });
  expect(!(await page.textContent('#app')).includes('ارتباط با گنجور'), 'corrupt favourites broke the poem page');

  // Keyboard couplet favourites, and focus after removing one.
  await page.evaluate(() => localStorage.removeItem('divan-favorites'));
  await page.goto(base + '/hafez/ghazal/sh1');
  await page.waitForSelector('article .couplet');
  await page.focus('article .couplet');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => document.activeElement.classList.contains('fav-couplet')), 'Enter on a couplet did not open the bar with focus on its button');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('divan-favorites')).couplets.length === 1), 'keyboard did not save the couplet');
  await page.goto(base + '/favorites');
  await page.waitForSelector('.fav-remove');
  await page.click('.fav-remove');
  expect(await page.evaluate(() => document.activeElement.tagName === 'H1'), 'focus lost after removing the last favourite');

  // Touch targets at 390px.
  await page.goto(base + '/hafez/ghazal/sh1');
  await page.waitForSelector('article .couplet');
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('.icon-btn:not([hidden]), .listen, .fav-poem, .crumbs a')]
      .map((el) => [el.className || el.tagName, el.getBoundingClientRect().height, el.getBoundingClientRect().width])
      .filter(([, h]) => h < 43.5),
  );
  expect(small.length === 0, `touch targets under 44px: ${JSON.stringify(small)}`);
} finally {
  await browser.close();
}
console.log(`${checks} checks ran`);
if (problems.length) {
  console.log('FAIL\n' + problems.join('\n'));
  process.exit(1);
}
console.log('PASS');
