/* Folio offline: keeps the app on the device so it opens with no internet.
   Your notes, PDFs and study apps are not here: they live in the app's own storage on each device.
   Every address is relative to this file, so the site works at any address or sub-folder.
   Jan 2: the parts that don't change between updates (lettering, the PDF reader and tools) are files of their own in lib/, named after
   their content. An update downloads only the page and the parts that are new. The page is taken only once every part it names is here. */
const VERSION = 'folio-shell 2027-01-02 lighter';
const PARTS = 'folio-parts 1';
const BASE = new URL('./', self.location).pathname;
const APP = BASE + 'index.html';
const EXTRA = [BASE + 'manifest.json', BASE + 'icon-192.png', BASE + 'icon-512.png',
  /* the lettering and pictures of the Iron Decree and Conduit themes, so they show without internet too */
  BASE + 'themes/iron.css', BASE + 'themes/conduit.css'];
const SHELL = [APP].concat(EXTRA);
const LIB_RE = /^lib\/[a-z]+\.([0-9a-f]{16})\.(js|css)$/;

/* the parts a page names; null when this is not a Folio page (a sign-in page, an error). Versions before Jan 2 hold everything themselves */
function partsOf(text) {
  const m = /<meta name="folio-parts" content="([^"]*)">/.exec(text);
  if (m) { const l = m[1].split(' ').filter(Boolean); return l.length && l.every(f => LIB_RE.test(f)) ? l : null; }
  return text.includes('__FOLIBS') ? [] : null;
}
/* every part, whole: what was downloaded has to match the name, so a cut-off or swapped file is never kept */
async function getPart(box, f) {
  const key = BASE + f;
  if (await box.match(key)) return;
  /* the second try goes past anything the browser itself remembers of a broken download */
  for (const cache of ['no-cache', 'reload']) {
    const r = await fetch(key, { cache }); if (!r.ok || r.redirected) throw new Error('part ' + f);
    const buf = await r.clone().arrayBuffer(), d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    if (Array.from(d.slice(0, 8)).map(x => (x < 16 ? '0' : '') + x.toString(16)).join('') === LIB_RE.exec(f)[1]) { await box.put(key, r); return; }
  }
  throw new Error('part ' + f + ' is not whole');
}
/* keeps a newly downloaded page, its parts first. False = not a Folio page, or a part is missing: the copy from before stays */
async function keepPage(c, r) {
  if (!r || !r.ok || r.redirected) return false;
  const parts = partsOf(await r.clone().text()); if (!parts) return false;
  const box = await caches.open(PARTS);
  /* all of them at once; the ones that made it stay, so a cut-off update carries on where it stopped */
  const got = await Promise.allSettled(parts.map(f => getPart(box, f)));
  if (got.some(x => x.status !== 'fulfilled')) return false;
  await c.put(APP, r.clone());
  return true;
}
/* parts of older versions go once neither this page nor the one before it uses them */
async function tidyParts(c) {
  const box = await caches.open(PARTS), hit = await c.match(APP); if (!hit) return;
  const now = partsOf(await hit.text()) || [], rec = BASE + 'lib/used', old = await box.match(rec);
  let list = []; try { list = old ? await old.json() : []; } catch (_) {}
  if (JSON.stringify(list[0]) === JSON.stringify(now)) return;
  list = [now].concat(list).slice(0, 2);
  await box.put(rec, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
  const keep = new Set(list.flat().map(f => BASE + f).concat(rec));
  for (const q of await box.keys()) if (!keep.has(new URL(q.url).pathname)) await box.delete(q);
}
async function tell(msg) {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const w of all) w.postMessage(msg);
}
const tag = r => r ? (r.headers.get('etag') || '').replace(/^W\//, '') : '';
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION), before = (await caches.keys()).filter(k => k.startsWith('folio-shell ') && k !== VERSION);
    const old = async u => { for (const k of before) { const r = await (await caches.open(k)).match(u); if (r) return r; } return null; };
    await Promise.all(EXTRA.map(async u => {
      try {
        /* icons and themes rarely change: when the site says it is the same file, this device's own copy is carried over */
        const o = await old(u);
        if (o && tag(o)) { const hd = await fetch(u, { method: 'HEAD', cache: 'no-cache' }); if (hd.ok && tag(hd) === tag(o)) { await c.put(u, o); return; } }
        const r = await fetch(u, { cache: 'reload' }); if (r.ok && !r.redirected) await c.put(u, r);
      } catch (_) { const o = await old(u); if (o) await c.put(u, o); }
    }));
    try { await keepPage(c, await fetch(APP, { cache: 'no-cache' }));/* asks the site, and takes what this opening already downloaded when it is the same */ } catch (_) {}
    /* the app page or one of its parts didn't download (weak signal): keep the copy this device already has, so Folio still opens offline */
    if (!(await c.match(APP))) { const o = await old(APP); if (o) await c.put(APP, o); }
    if (!(await c.match(APP))) throw new Error('The app page could not be saved on this device');
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter(k => k.startsWith('folio-shell ') && k !== VERSION);
    await Promise.all(old.map(k => caches.delete(k)));
    await self.clients.claim();
    await tidyParts(await caches.open(VERSION)).catch(() => {});
    if (old.length) tell({ type: 'folio-update', version: VERSION });
  })());
});
const none = () => new Response('Folio is not saved on this device yet. Open it once with internet.', { status: 503, headers: { 'content-type': 'text/plain' } });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  /* a part never changes under its name, so the saved one is always right */
  if (url.pathname.startsWith(BASE) && LIB_RE.test(url.pathname.slice(BASE.length))) {
    e.respondWith((async () => {
      const hit = await (await caches.open(PARTS)).match(url.pathname);
      if (hit) return hit;
      try { return await fetch(req); } catch (_) { return none(); }
    })());
    return;
  }
  const key = url.pathname === BASE || url.pathname === BASE.slice(0, -1) ? APP : url.pathname;
  if (!SHELL.includes(key)) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    /* the same file as the saved copy (the site gives each version its own tag): leave the saved copy as it is */
    const same = (a, b) => { const x = tag(a), y = tag(b); return !!(x && y && x === y); };
    /* the app page: open the copy saved on this device right away (no waiting on the internet), and fetch the newest
       version in the background. When it differs and all of it is here, the open page offers "New version ready · Tap to reload". */
    if (key === APP) {
      const hit = await c.match(key);
      if (hit) {
        e.waitUntil((async () => {
          const r = await fetch(key, { cache: 'no-cache' }); if (!r.ok || same(hit, r)) return;
          const la = hit.headers.get('last-modified'), lb = r.headers.get('last-modified');
          if (!(await keepPage(c, r))) return;
          await tidyParts(c).catch(() => {});
          if ((tag(hit) && tag(r)) || (la && lb && la !== lb)) await tell({ type: 'folio-update' });
        })().catch(() => {}));
        return hit;
      }
      try { const r = await fetch(key, { cache: 'no-cache' }); e.waitUntil(keepPage(c, r.clone()).then(() => tidyParts(c)).catch(() => {})); return r; } catch (_) { return none(); }
    }
    const fresh = fetch(key, { cache: 'no-cache' }).then(async r => { if (r.ok && !r.redirected && !same(await c.match(key), r)) await c.put(key, r.clone()); return r; });
    const hit = await c.match(key);
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    try { return await fresh; } catch (_) { return none(); }
  })());
});
