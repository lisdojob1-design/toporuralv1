const APP = 'topo-app-v1', MAPA = 'topo-mapa', MAX_BLOCOS = 3000, SETE_DIAS = 7 * 864e5;
const ARQUIVOS = ['./','index.html','app.css','app.js','geo.js','manifest.webmanifest','vendor/leaflet.js','vendor/leaflet.css','vendor/declinacao.js',
  'fonts/barlow-latin-500-normal.woff2','fonts/barlow-latin-700-normal.woff2','fonts/barlow-condensed-latin-700-normal.woff2','icons/icone-192.png','icons/icone-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('topo-app-') && k !== APP).map(k => caches.delete(k)))).then(() => self.clients.claim())));

// Blocos de mapa: guarda apenas o que foi visto; depois de 7 dias revalida, e sem rede usa a cópia
async function bloco(req) {
  const c = await caches.open(MAPA), guardado = await c.match(req.url);
  const data = guardado && Date.parse(guardado.headers.get('date') || '');
  if (guardado && (!data || Date.now() - data < SETE_DIAS)) return guardado;
  try {
    const r = await fetch(req);
    if (r.ok) { await c.put(req.url, r.clone()); const ks = await c.keys(); if (ks.length > MAX_BLOCOS) await c.delete(ks[0]); }
    return r;
  } catch (e) { if (guardado) return guardado; throw e; }
}
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin === location.origin) e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
  else if (e.request.destination === 'image') e.respondWith(bloco(e.request));
});
