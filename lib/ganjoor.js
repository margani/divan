// Shapes api.ganjoor.net responses into the small payloads the reader needs,
// and serves them with edge caching so Ganjoor sees roughly one request per
// page per day, not one per reader.

export const UPSTREAM = 'https://api.ganjoor.net/api/ganjoor';

// Bump whenever a payload's shape changes. It is part of every edge cache
// key: v2 shipped verse orders, but poems cached by v1 kept being served
// without them for days, so highlighting silently failed.
export const SHAPE_VERSION = 6;

// Ganjoor paths are ASCII slugs such as /hafez/ghazal/sh1. Anything else is
// rejected before it reaches Ganjoor, so the proxy can't be used as an open relay.
const PATH_RE = /^(\/[A-Za-z0-9_-]{1,80}){1,8}$/;

export function isValidPath(path) {
  return typeof path === 'string' && PATH_RE.test(path);
}

// The poem endpoint returns comments, recitations, images and songs unless
// told not to; the reader needs none of them in v1.
export function poemUrl(path) {
  const q = new URLSearchParams({
    url: path,
    catInfo: 'true',
    catPoems: 'false',
    rhymes: 'false',
    recitations: 'false',
    images: 'false',
    songs: 'false',
    comments: 'false',
    // Despite the name, false drops the verses entirely, not just details.
    verseDetails: 'true',
    navigation: 'false',
  });
  return `${UPSTREAM}/poem?${q}`;
}

export function catUrl(path) {
  const q = new URLSearchParams({ url: path, poems: 'true', mainSections: 'false' });
  return `${UPSTREAM}/cat?${q}`;
}

const POSITIONS = {
  0: 'right',
  1: 'left',
  2: 'center1',
  3: 'center2',
  4: 'single',
  5: 'comment',
  '-1': 'prose',
};

function shapePoet(poet) {
  if (!poet) return null;
  return { name: poet.nickname || poet.name, fullName: poet.name, url: poet.fullUrl };
}

function link(cat) {
  return { title: cat.title, url: cat.fullUrl };
}

export function shapePoets(poets) {
  return poets
    .filter((p) => p.published !== false)
    .map((p) => ({
      name: p.nickname || p.name,
      // Searched too: readers know Rumi as مولوی, Ganjoor lists him as مولانا.
      fullName: p.name && p.name !== p.nickname ? p.name.trim() : null,
      url: p.fullUrl,
      // Lunar hijri years; 0 means unknown on Ganjoor.
      birth: p.birthYearInLHijri || null,
      death: p.deathYearInLHijri || null,
    }));
}

export function shapePoem(poem) {
  const cat = poem.category?.cat;
  const breadcrumb = cat ? [...(cat.ancestors || []).map(link), link(cat)] : [];
  return {
    type: 'poem',
    id: poem.id,
    title: poem.title,
    url: poem.fullUrl,
    poet: shapePoet(poem.category?.poet),
    breadcrumb,
    // coupletSummary is left out on purpose: many are AI-written paraphrases,
    // not part of the poem.
    verses: (poem.verses || [])
      .slice()
      .sort((a, b) => a.vOrder - b.vOrder)
      .map((v) => ({
        p: POSITIONS[v.versePosition] || 'single',
        t: v.text,
        c: v.coupletIndex,
        // Recitation sync points at verses by this order.
        o: v.vOrder,
      })),
  };
}

export function shapeCat({ poet, cat }) {
  const isRoot = !cat.ancestors || cat.ancestors.length === 0;
  return {
    type: 'cat',
    id: cat.id,
    title: cat.title,
    url: cat.fullUrl,
    poet: shapePoet(poet),
    // The poet's biography only belongs on the poet's own page.
    description: isRoot ? poet?.description || null : null,
    breadcrumb: (cat.ancestors || []).map(link),
    children: (cat.children || []).map(link),
    poems: (cat.poems || []).map((p) => ({
      title: p.title,
      url: `${cat.fullUrl}/${p.urlSlug}`,
      excerpt: p.excerpt || '',
    })),
  };
}

// RecitationType in GanjoorService: 0 normal, 1 commentary. Commentaries
// talk about the poem rather than read it, so they can't follow the verses.
const NORMAL_RECITATION = 0;

export function shapeRecitations(list) {
  return list
    .filter((r) => r.recitationType === NORMAL_RECITATION && r.mp3Url)
    .map((r) => ({
      id: r.id,
      artist: r.audioArtist,
      artistUrl: r.audioArtistUrl || null,
      mp3: r.mp3Url,
      synced: r.inSyncWithText === true,
    }));
}

// Ganjoor already corrects old files' timing and maps each entry to the
// verse's VOrder (0 is the title); pairs keep the payload small.
export function shapeSync(list) {
  return list.map((s) => [s.verseOrder, s.audioStartMilliseconds]);
}

// Songs made from a poem (Ganjoor's «ترانه‌ها»). trackType: 0 BeepTunes or
// Khosousi, 1 Golha, 2 iTunes, 3 Spotify, 4 any link Ganjoor's
// MusicUrlValidator accepts (YouTube, SoundCloud, Radio Javan…).
const GOLHA = 1;

// Golha entries have no artist; the singer is inside the description, e.g.
// «… خواننده ترانه: بنان، غلامحسین آهنگساز: …», surname first.
const GOLHA_LABELS = 'نوازندگان|ترانه سرا|خواننده|آهنگساز|تنظیم|مطلع شعر|سراینده|گوینده|دکلمه';
const GOLHA_SINGER = new RegExp(`خواننده (?:ترانه|آواز): (.+?)\\s*(?=(?:${GOLHA_LABELS})[^:]{0,20}:|$)`);
const GOLHA_OPENING = new RegExp(`مطلع شعر (?:ترانه|آواز): (.+?)\\s*(?=(?:${GOLHA_LABELS})[^:]{0,20}:|$)`);

function golhaDetails(text) {
  const singer = text.match(GOLHA_SINGER)?.[1].trim() || null;
  const swapped = singer?.match(/^([^،]+)،\s*([^،]+)$/);
  // A trailing «(کاروان)» names the song; otherwise its opening line does.
  let opening = text.match(GOLHA_OPENING)?.[1].trim() || null;
  const named = opening?.match(/\(([^()]+)\)$/);
  if (named) opening = opening.slice(0, named.index).trim();
  const time = text.match(/\(([۰-۹0-9:]+)\s*-\s*([۰-۹0-9:]+)\)/);
  return {
    artist: swapped ? `${swapped[2].trim()} ${swapped[1].trim()}` : singer,
    title: named?.[1].trim() || opening,
    from: time?.[1] || null,
    to: time?.[2] || null,
  };
}

const PLATFORMS = [
  [/(^|\.)spotify\.com$/, 'spotify'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
  [/(^|\.)golha\.co\.uk$/, 'golha'],
  [/(^|\.)beeptunes\.com$/, 'beeptunes'],
  [/(^|\.)khosousi\.com$/, 'khosousi'],
  [/(^|\.)(itunes|music)\.apple\.com$/, 'apple'],
  [/(^|\.)soundcloud\.com$/, 'soundcloud'],
  [/(^|\.)radiojavan\.com$/, 'radiojavan'],
];

// Only Spotify tracks and YouTube videos get an in-page player; ids are
// checked so nothing else can be framed.
function embedFor(platform, url) {
  if (platform === 'spotify') {
    const id = url.pathname.match(/^\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})$/)?.[1];
    return id ? `https://open.spotify.com/embed/track/${id}` : null;
  }
  if (platform === 'youtube') {
    const id =
      url.hostname.endsWith('youtu.be') ? url.pathname.slice(1)
      : url.pathname === '/watch' ? url.searchParams.get('v')
      : url.pathname.match(/^\/(?:shorts|embed)\/([^/]+)$/)?.[1];
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  return null;
}

function songLink(t) {
  let url;
  try {
    url = new URL(t.trackUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // golha.co.uk (and most others) redirect http to https; skip the hop.
  url.protocol = 'https:';
  const platform = PLATFORMS.find(([re]) => re.test(url.hostname))?.[1] || 'other';
  return { platform, url: url.toString(), embed: embedFor(platform, url) };
}

const fold = (s) => (s || '').replace(/[\u200c\s]+/g, ' ').trim();

// One row per singer: the same recording is often listed on BeepTunes and
// Spotify, and readers want to pick a place to listen, not see it twice.
export function shapeSongs(list) {
  const rows = new Map();
  for (const t of list) {
    if (t.brokenLink || t.rejected || t.approved === false) continue;
    const link = songLink(t);
    if (!link) continue;
    const golha = t.trackType === GOLHA ? golhaDetails(fold(t.trackName)) : null;
    const artist = fold(golha ? golha.artist : t.artistName) || null;
    const key = artist || `#${t.id}`;
    if (!rows.has(key)) {
      rows.set(key, {
        artist,
        title: fold(golha ? golha.title : t.trackName) || null,
        album: fold(t.albumName) || null,
        from: golha?.from || null,
        to: golha?.to || null,
        links: [],
      });
    }
    const row = rows.get(key);
    if (!row.links.some((l) => l.url === link.url)) row.links.push(link);
  }
  // Rows that can play in the page first; otherwise Ganjoor's order.
  return [...rows.values()].sort((a, b) => Number(b.links.some((l) => l.embed)) - Number(a.links.some((l) => l.embed)));
}

// Ganjoor's music index (/mundex/bypoet, rebuilt by GanjoorService-Mundex.cs
// from every approved song) lists each track as
// `<li><p><a href="/poet/book/shN">…</a> در {artist}  » {album} » <a …>{track}</a></p></li>`,
// with «گلها» for the artist of a Golha track (its singer is in the track
// text). Ganjoor has no per-poem "has songs" flag in category data, and
// asking /poem/{id}/songs for every poem of a book would cost Ganjoor
// hundreds of requests; this is one request a day.
export const SUNG_PAGE = '/mundex/bypoet';
const SUNG_ITEM = /<li><p>\s*<a href="([^"]+)"/g;
const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

function decode(html) {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi, (m, hex, dec, name) =>
      hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name.toLowerCase()] ?? m,
    );
}

// Ganjoor spells some names with Arabic yeh and kaf, extra spaces or an
// invisible direction mark (before «ایرج»); one singer must not show up twice in
// the filter.
const BIDI_MARKS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function singerName(name) {
  return fold((name || '').replace(BIDI_MARKS, '')).replace(/[\u064A\u0643]/g, (c) => (c === '\u064A' ? '\u06CC' : '\u06A9'));
}

// A track's singer, the platform its link is on and whether it plays in
// Divan's docked player: the same songLink as the poem page's songs list,
// so the filters and the «پخش» button agree.
function trackInfo(item) {
  const body = item.match(/<\/a> در ([\s\S]*)$/)?.[1];
  if (!body) return null;
  const [artist] = body.split('  » ');
  const link = [...body.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].pop();
  const song = link ? songLink({ trackUrl: decode(link[1]) }) : null;
  const golha = artist.trim() === 'گلها';
  const singer = golha ? (link ? singerName(golhaDetails(fold(decode(link[2]))).artist) : '') : singerName(decode(artist));
  return { singer: singer || null, platform: song?.platform || (golha ? 'golha' : 'other'), playable: Boolean(song?.embed) };
}

// The poem's link text is Ganjoor's full title, «حافظ » غزلیات » غزل شمارهٔ ۱»:
// the first part names the poet, the rest the poem within its books.
function poemTitle(item) {
  const text = item.match(/^<li><p>\s*<a [^>]*>([\s\S]*?)<\/a>/)?.[1];
  // Whitespace only: fold() would also turn the ZWNJ in «ترانه‌ها» into a space.
  const parts = decode(text || '').replace(/\s+/g, ' ').trim().split(' » ');
  return { poet: parts.length > 1 ? parts[0] : null, title: parts.length > 1 ? parts.slice(1).join(' » ') : parts[0] };
}

// { singers, platforms, poems: { path: [[singer, platform, playable], …] },
//   titles: { path: title }, poets: { '/hafez': 'حافظ' } }: per track, so
// "this singer on Spotify" means one track that is both. singer is -1 when a
// Golha track names none; playable is 0 or 1.
export function shapeSung(page) {
  const html = page?.htmlText || '';
  const counts = new Map();
  const found = [];
  const poems = new Set();
  const titles = {};
  const poets = {};
  for (const m of html.matchAll(SUNG_ITEM)) {
    const href = m[1];
    if (!isValidPath(href)) continue;
    poems.add(href);
    const end = html.indexOf('</li>', m.index);
    const item = html.slice(m.index, end === -1 ? undefined : end);
    if (!(href in titles)) {
      const { poet, title } = poemTitle(item);
      titles[href] = title;
      const root = href.slice(0, href.indexOf('/', 1));
      if (poet && !(root in poets)) poets[root] = poet;
    }
    const info = trackInfo(item);
    if (!info) continue;
    if (info.singer) counts.set(info.singer, (counts.get(info.singer) || 0) + 1);
    found.push([href, info]);
  }
  // A page Ganjoor is rebuilding (or redesigned) must not be cached as
  // "no poem has songs" for a day.
  if (poems.size === 0) throw new Error('Ganjoor music index has no poems');
  const singers = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
  const platforms = [...new Set(found.map(([, t]) => t.platform))];
  const singerAt = new Map(singers.map((name, i) => [name, i]));
  const out = Object.fromEntries([...poems].map((path) => [path, []]));
  const seen = new Set();
  for (const [path, t] of found) {
    const track = [t.singer ? singerAt.get(t.singer) : -1, platforms.indexOf(t.platform), t.playable ? 1 : 0];
    const key = `${path}|${track}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out[path].push(track);
  }
  return { singers, platforms, poems: out, titles, poets };
}

const ID_RE = /^[0-9]{1,9}$/;

const FRESH = 'public, max-age=3600, s-maxage=86400';
const MISSING = 'public, max-age=600, s-maxage=3600';

function json(body, status, cacheControl) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheControl,
      // Pages' _headers file does not apply to Function responses, so the
      // API sets its own.
      'x-content-type-options': 'nosniff',
      'strict-transport-security': 'max-age=31536000',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

async function upstream(fetchFn, url) {
  const res = await fetchFn(url, {
    headers: { accept: 'application/json', 'user-agent': 'divan (+https://divan.whosane.dev)' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Ganjoor answered ${res.status} for ${url}`);
  return res.json();
}

// Resolves the /api/ endpoints without caching; `fetchFn` is
// injected so tests can stub Ganjoor.
export async function resolve(apiPath, searchParams, fetchFn = fetch) {
  if (apiPath === 'poets') {
    const poets = await upstream(fetchFn, `${UPSTREAM}/poets`);
    return json(shapePoets(poets || []), 200, FRESH);
  }
  if (apiPath === 'page') {
    const path = searchParams.get('url');
    if (!isValidPath(path)) return json({ error: 'bad-path' }, 400, MISSING);
    // A path is either a poem or a category; Ganjoor 404s the wrong one.
    const poem = await upstream(fetchFn, poemUrl(path));
    if (poem) return json(shapePoem(poem), 200, FRESH);
    const cat = await upstream(fetchFn, catUrl(path));
    if (cat) return json(shapeCat(cat), 200, FRESH);
    return json({ error: 'not-found' }, 404, MISSING);
  }
  if (apiPath === 'recitations') {
    const id = searchParams.get('poem');
    if (!ID_RE.test(id ?? '')) return json({ error: 'bad-id' }, 400, MISSING);
    const list = await upstream(fetchFn, `${UPSTREAM}/poem/${id}/recitations`);
    return json(shapeRecitations(list || []), 200, FRESH);
  }
  if (apiPath === 'songs') {
    const id = searchParams.get('poem');
    if (!ID_RE.test(id ?? '')) return json({ error: 'bad-id' }, 400, MISSING);
    const list = await upstream(fetchFn, `${UPSTREAM}/poem/${id}/songs?approved=true`);
    return json(shapeSongs(list || []), 200, FRESH);
  }
  if (apiPath === 'sung') {
    const page = await upstream(fetchFn, `${UPSTREAM}/page?url=${encodeURIComponent(SUNG_PAGE)}`);
    return json(shapeSung(page), 200, FRESH);
  }
  if (apiPath === 'sync') {
    const id = searchParams.get('id');
    if (!ID_RE.test(id ?? '')) return json({ error: 'bad-id' }, 400, MISSING);
    const list = await upstream(fetchFn, `https://api.ganjoor.net/api/audio/verses/${id}`);
    if (!list) return json({ error: 'not-found' }, 404, MISSING);
    return json(shapeSync(list), 200, FRESH);
  }
  return json({ error: 'unknown-endpoint' }, 404, MISSING);
}

// Each endpoint's one parameter is the whole cache key, so extra query
// parameters can't fill the cache with copies.
const KEY_PARAMS = { page: 'url', recitations: 'poem', songs: 'poem', sync: 'id' };
const ENDPOINTS = new Set(['poets', 'sung', ...Object.keys(KEY_PARAMS)]);

// The same Functions answer on the project's pages.dev name, which is outside
// the whosane.dev zone: its rate limit can't apply there and the edge cache
// doesn't work, so every read would reach Ganjoor (#63). Exact name only, so
// preview deploys (subdomains of it) can still be checked.
const UNPROTECTED_HOST = 'divan-5yt.pages.dev';

export async function handle(request, { cache, waitUntil, fetchFn = fetch, version = null }) {
  const url = new URL(request.url);
  if (url.hostname.replace(/\.$/, '') === UNPROTECTED_HOST) return json({ error: 'host' }, 403, 'no-store');
  if (request.method !== 'GET') return json({ error: 'method' }, 405, 'no-store');
  const apiPath = url.pathname.replace(/^\/api\//, '').replace(/\/$/, '');
  // Lets a deploy be checked against the merged commit.
  if (apiPath === 'version') return json({ commit: version }, 200, 'no-store');
  // Keyed by the endpoint name, not the raw path: /api/sung/ used to be a
  // second entry and a second fetch of Ganjoor's 2.3 MB index (#42). Unknown
  // endpoints never reach the cache, so random paths can't fill it.
  if (!ENDPOINTS.has(apiPath)) return json({ error: 'unknown-endpoint' }, 404, 'no-store');
  const key = new URL(`${url.origin}/api/${apiPath}`);
  const param = KEY_PARAMS[apiPath];
  if (param && url.searchParams.has(param)) key.searchParams.set(param, url.searchParams.get(param));
  key.searchParams.set('shape', String(SHAPE_VERSION));
  const keyReq = new Request(key.toString());

  const now = Date.now();
  const hit = cache && (await cache.match(keyReq));
  // The Cache API leaves no trace of its own, so say it: this is how we can
  // check that readers aren't each costing Ganjoor a request.
  if (hit) {
    const stored = Number(hit.headers.get(STORED));
    const ttl = Number(hit.headers.get(TTL));
    // Entries from before this header existed expire on their own s-maxage.
    if (!stored || now - stored < ttl * 1000) return fromStore(hit, 'hit');
    // Past its day: serve it now and refresh behind the reader. The Cache API
    // ignores stale-while-revalidate, so without this a colo's entry simply
    // vanished after 24 h, the next reader waited on Ganjoor (the 2.3 MB
    // index for /api/sung) and a Ganjoor outage became a 502.
    waitUntil(refresh(hit.clone()));
    return fromStore(hit, 'stale');
  }

  let res;
  try {
    res = await resolve(apiPath, key.searchParams, fetchFn);
  } catch (err) {
    console.error(err);
    return json({ error: 'upstream' }, 502, 'no-store');
  }
  if (cache) waitUntil(cache.put(keyReq, forStore(res.clone(), now)));
  return withCacheHeader(res, 'miss');

  async function refresh(stale) {
    try {
      const fresh = await resolve(apiPath, key.searchParams, fetchFn);
      await cache.put(keyReq, forStore(fresh, Date.now()));
    } catch (err) {
      console.error(err);
      // Ganjoor is failing: keep the old copy and try again in 5 minutes
      // rather than on every read.
      const ttl = Number(stale.headers.get(TTL));
      const out = new Response(stale.body, stale);
      out.headers.set(STORED, String(Date.now() - ttl * 1000 + RETRY_MS));
      await cache.put(keyReq, out);
    }
  }
}

// The edge keeps an entry a week so a stale copy exists to serve; our own
// headers say when it was stored and how long it counts as fresh.
const STORED = 'x-divan-stored';
const TTL = 'x-divan-ttl';
const CC = 'x-divan-cc';
const RETRY_MS = 5 * 60 * 1000;
const WEEK = 7 * 24 * 3600;

function forStore(res, now) {
  const out = new Response(res.body, res);
  const ok = res.status === 200;
  out.headers.set(CC, res.headers.get('cache-control'));
  out.headers.set(STORED, String(now));
  out.headers.set(TTL, String(ok ? 86400 : 3600));
  out.headers.set('cache-control', `public, s-maxage=${ok ? WEEK : 3600}`);
  return out;
}

function fromStore(res, state) {
  const out = withCacheHeader(res, state);
  if (out.headers.has(CC)) out.headers.set('cache-control', out.headers.get(CC));
  for (const h of [CC, STORED, TTL]) out.headers.delete(h);
  return out;
}

function withCacheHeader(res, state) {
  const out = new Response(res.body, res);
  out.headers.set('x-divan-cache', state);
  return out;
}
