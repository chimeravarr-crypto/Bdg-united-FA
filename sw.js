/* ==========================================================================
   Badung United Football Academy — Service Worker (PWA v3)
   - Mengaktifkan instalasi "Tambahkan ke Layar Utama" (Android & iOS)
   - Network-first untuk halaman HTML/CSS/JS agar update langsung terlihat
   - Cache-first untuk ikon, logo & library QR lokal agar cepat dibuka
   - TIDAK PERNAH meng-cache endpoint API Google Apps Script / Drive
   ========================================================================== */

const CACHE_NAME = 'bufa-static-v8';
const PRECACHE_URLS = [
  './assets/admin-tailwind.css',
  './assets/daftar.css?v=8',
  './assets/izin.css?v=8',
  './assets/pwa-install.js',
  './assets/logo-128.webp',
  './assets/logo-256.webp',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/vendor/jsqr.js',
  './assets/vendor/qrcode-gen.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  // Jangan pernah intersep atau cache endpoint API Google Apps Script / Google Drive / CDN luar
  if (url.origin !== self.location.origin) return;
  if (url.hostname.includes('google.com') || url.hostname.includes('googleusercontent.com')) return;

  const p = url.pathname;
  const isStaticAsset = p.includes('/assets/icons/') ||
                        p.includes('/assets/vendor/') ||
                        p.includes('/assets/logo-') ||
                        p.includes('/assets/cap-kering');

  if (isStaticAsset) {
    // Cache-first untuk aset statis berat (ikon, logo, vendor QR)
    event.respondWith(
      caches.match(req).then(cached => {
        if (cached) return cached;
        return fetch(req).then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {});
          }
          return res;
        }).catch(() => Response.error());
      })
    );
    return;
  }

  // Network-first untuk HTML, CSS, JS, dan manifest agar update langsung aktif begitu online
  event.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then(r => r || Response.error()))
  );
});
