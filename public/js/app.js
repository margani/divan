import { buildBlocks, splitStanzas } from './layout.js';
import { faDigits } from './format.js';
import { h, nodes } from './dom.js';
import { loadRecitations, stopPlayer } from './player.js';
import { VERSION } from './version.js';
import { setupHeader } from './header.js';
import { homeView } from './home.js';
import { aboutView } from './about.js';
import { loadSongs, stopSong } from './songs.js';
import { markSung, songsView } from './sung.js';
import { favoritesView, setupFavorites } from './favorites.js';
import { api } from './api.js';
import { watchUpdates } from './update.js';

const app = document.getElementById('app');
const status = document.getElementById('route-status');
const GANJOOR = 'https://ganjoor.net';

function render(...children) {
  app.replaceChildren(...nodes(children));
}

function crumbs(items) {
  if (!items.length) return null;
  return h(
    'nav',
    { class: 'crumbs', 'aria-label': 'مسیر' },
    h('ol', {}, items.map((c) => h('li', {}, h('a', { href: c.url }, c.title)))),
  );
}

async function getJson(url) {
  const res = await fetch(url);
  if (res.status === 404 || res.status === 400) return { notFound: true };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function setTitle(...parts) {
  document.title = [...parts.filter(Boolean), 'دیوان'].join(' · ');
}

function showState(message, retry) {
  render(
    h('div', { class: 'state' }, h('p', {}, message), retry && h('button', { type: 'button' }, 'تلاش دوباره')),
  );
  if (retry) app.querySelector('button').addEventListener('click', retry);
}

function renderHome(poets) {
  setTitle();
  render(homeView(poets));
}

function renderCat(cat) {
  const isPoet = cat.breadcrumb.length === 0;
  setTitle(cat.title, !isPoet && cat.poet?.name);
  const bio = cat.description
    ? h('details', { class: 'bio' }, h('summary', {}, 'زندگی‌نامه'), h('p', {}, cat.description))
    : null;
  render(
    crumbs(cat.breadcrumb),
    h('h1', {}, isPoet ? cat.poet?.name || cat.title : cat.title),
    bio,
    cat.children.length > 0 && [
      h('h2', {}, isPoet ? 'آثار' : 'بخش‌ها'),
      h('ul', { class: 'books' }, cat.children.map((c) => h('li', {}, h('a', { href: c.url }, c.title)))),
    ],
    cat.poems.length > 0 && [
      h('h2', {}, `اشعار (${faDigits(cat.poems.length)})`),
      h(
        'ul',
        { class: 'poems' },
        cat.poems.map((p) =>
          h(
            'li',
            {},
            h(
              'a',
              { href: p.url },
              h('span', { class: 'poem-title' }, p.title),
              p.excerpt && h('span', { class: 'excerpt' }, p.excerpt),
            ),
          ),
        ),
      ),
    ],
  );
  const token = navToken;
  markSung({ root: app, isCurrent: () => token === navToken });
}

// data-o is the verse order a recitation's timings point at.
function line(b, i, cls) {
  return h('p', { class: cls, 'data-o': b.orders?.[i] ?? null }, b.lines[i]);
}

function renderBlock(b) {
  switch (b.type) {
    case 'couplet':
      return h('div', { class: 'couplet' }, line(b, 0, 'h1'), line(b, 1, 'h2'));
    case 'band':
    case 'free':
      return h('div', { class: b.type }, b.lines.map((_, i) => line(b, i)));
    default:
      return line(b, 0, b.type);
  }
}

function renderPoem(poem) {
  setTitle(poem.title, poem.poet?.name);
  const stanzas = splitStanzas(buildBlocks(poem.verses));
  const numbered = stanzas.length > 1;
  const original = GANJOOR + poem.url;
  const head = h(
    'header',
    { class: 'poem-head' },
    crumbs(poem.breadcrumb),
    h('h1', {}, poem.title),
    poem.poet && h('p', { class: 'by' }, 'سرودهٔ ', h('a', { href: poem.poet.url }, poem.poet.name)),
  );
  const article = h(
    'article',
    { class: 'poem', lang: 'fa' },
    stanzas.map((s, i) =>
      h(
        'section',
        { class: 'stanza', 'aria-label': numbered ? `بند ${faDigits(i + 1)}` : null },
        numbered && h('span', { class: 'stanza-title' }, `بند ${faDigits(i + 1)}`),
        s.blocks.map(renderBlock),
      ),
    ),
  );
  const songs = h('section', { class: 'songs', 'aria-label': 'ترانه‌ها' });
  render(
    head,
    article,
    songs,
    h(
      'aside',
      { class: 'credit' },
      h(
        'p',
        {},
        'متن این شعر و خوانش‌هایش از ',
        h('a', { href: GANJOOR, rel: 'noopener' }, 'گنجور'),
        ' است. ',
        h('a', { href: original, rel: 'noopener' }, 'این شعر را در گنجور ببینید'),
        '؛ با حاشیه‌ها و منابع.',
      ),
    ),
  );
  const token = navToken;
  loadRecitations(poem, { head, article, isCurrent: () => token === navToken });
  loadSongs(poem, { section: songs, isCurrent: () => token === navToken });
  setupFavorites(poem, { head, article });
}

let navToken = 0;

async function route() {
  const token = ++navToken;
  // A recitation or song belongs to its poem; leaving the page ends it.
  stopPlayer();
  stopSong();
  let path;
  try {
    path = decodeURIComponent(location.pathname).replace(/\/+$/, '') || '/';
  } catch {
    // A hand-typed or truncated %-escape throws URIError; without this the
    // page stayed blank.
    setTitle('پیدا نشد');
    showState('این صفحه در گنجور پیدا نشد.');
    return;
  }
  for (const a of document.querySelectorAll('.tools a')) {
    if (a.getAttribute('href') === path) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  // Divan's own pages, not Ganjoor paths (no poet is called about, songs or
  // favorites), so they skip the page fetch.
  const own = {
    '/about': ['درباره', () => aboutView()],
    '/songs': ['ترانه‌ها', () => songsView({ isCurrent: () => token === navToken })],
    '/favorites': ['علاقه‌مندی‌ها', () => favoritesView()],
  }[path];
  if (own) {
    setTitle(own[0]);
    render(own[1]());
    return;
  }
  showState('در حال بارگذاری…');
  try {
    const data = path === '/' ? await getJson(api('/api/poets')) : await getJson(api(`/api/page?url=${encodeURIComponent(path)}`));
    // A slower earlier request must not paint over the page the reader moved to.
    if (token !== navToken) return;
    if (data.notFound) {
      setTitle('پیدا نشد');
      showState('این صفحه در گنجور پیدا نشد.');
    } else if (path === '/') renderHome(data);
    else if (data.type === 'poem') renderPoem(data);
    else renderCat(data);
  } catch (err) {
    if (token !== navToken) return;
    console.error(err);
    setTitle('خطا');
    showState('ارتباط با گنجور برقرار نشد؛ کمی بعد دوباره تلاش کنید.', route);
  }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target || a.hasAttribute('download') || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  const url = new URL(a.href);
  if (url.origin !== location.origin) return;
  e.preventDefault();
  if (url.pathname + url.search === location.pathname + location.search) {
    // The skip link: the global handler used to swallow it, so focus never moved.
    if (url.hash === '#app') focusPage();
    return;
  }
  // Remember where Back should return to; the loading state shrinks the page
  // and would otherwise clamp the scroll to the top.
  history.replaceState({ y: window.scrollY }, '');
  // Keep the query: a poet page links to /songs?poet=/hafez.
  history.pushState(null, '', url.pathname + url.search);
  window.scrollTo(0, 0);
  route().then(focusPage);
});

// Focus the page's heading (a short thing to announce) rather than <main>,
// which would make a screen reader read the whole page.
function focusPage() {
  const heading = app.querySelector('h1');
  const target = heading || app;
  if (heading) heading.tabIndex = -1;
  target.focus({ preventScroll: true });
  status.textContent = document.title;
}

history.scrollRestoration = 'manual';
window.addEventListener('popstate', (e) => {
  const y = e.state?.y || 0;
  route().then(() => {
    window.scrollTo(0, y);
    status.textContent = document.title;
  });
});
setupHeader();
document.getElementById('version').textContent = `نسخهٔ ${faDigits(VERSION)}`;
route();

watchUpdates();
