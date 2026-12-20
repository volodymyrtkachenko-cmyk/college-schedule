const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTsModule } = require('./helpers/load-ts-module.cjs');

const pwa = loadTsModule(path.join(__dirname, '../lib/pwa.ts'));
const manifestModule = loadTsModule(path.join(__dirname, '../app/manifest.ts'));

test('stale chunk errors from Chrome, Firefox, Safari and webpack are recognised', () => {
  const chunk = new Error('Loading chunk 734 failed.\n(error: https://x/_next/static/chunks/734.js)');
  chunk.name = 'ChunkLoadError';
  assert.equal(pwa.isStaleChunkError(chunk), true);
  assert.equal(pwa.isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js')), true);
  assert.equal(pwa.isStaleChunkError(new TypeError('Importing a module script failed.')), true);
  assert.equal(pwa.isStaleChunkError('Loading CSS chunk app-layout failed'), true);
  assert.equal(pwa.isStaleChunkError(new Error('Cannot read properties of undefined')), false);
  assert.equal(pwa.isStaleChunkError(null), false);
});

test('reload after a stale chunk happens at most once a minute', () => {
  assert.equal(pwa.mayReloadForStaleChunk(null, 1_000_000), true);
  assert.equal(pwa.mayReloadForStaleChunk(1_000_000 - 30_000, 1_000_000), false);
  assert.equal(pwa.mayReloadForStaleChunk(1_000_000 - 61_000, 1_000_000), true);
});

test('install banner: legacy "true", timed dismissals and garbage', () => {
  const now = 1_800_000_000_000;
  const day = 86_400_000;
  assert.equal(pwa.installBannerHiddenUntil(null, now), 0);
  assert.equal(pwa.installBannerHiddenUntil('true', now), now + 30 * day);
  assert.equal(pwa.installBannerHiddenUntil(pwa.installDismissal(14, now), now + 1), now + 14 * day);
  assert.equal(pwa.installBannerHiddenUntil('{"at":"x"}', now), 0);
});

test('web app manifest is installable: dark colours, standalone, maskable icons, Ukrainian', () => {
  const manifest = manifestModule.default();
  assert.equal(manifest.lang, 'uk');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, '/');
  assert.match(manifest.description, /[а-яіїєґ]/i);
  assert.equal(manifest.theme_color, '#080d18');
  assert.equal(manifest.background_color, '#080d18');
  const sizes = (purpose) => manifest.icons.filter((icon) => icon.purpose === purpose).map((icon) => icon.sizes).sort();
  assert.equal(sizes('any').join(','), '192x192,512x512');
  assert.equal(sizes('maskable').join(','), '192x192,512x512');
  const fs = require('node:fs');
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(__dirname, '../public', icon.src)), icon.src);
  }
  assert.ok(fs.existsSync(path.join(__dirname, '../public/apple-touch-icon.png')));
});

test('service-worker API routes: credentials and schedules are never cached', async () => {
  const { runtimeCaching } = await import(path.join(__dirname, '../pwa/runtimeCaching.mjs'));
  const API = 'https://my-college-schedule-api-8ffebe58b2b9.herokuapp.com';
  const route = (url, headers = {}) => {
    const request = { headers: new Headers(headers) };
    const hit = runtimeCaching.find((entry) => entry.urlPattern({ url: new URL(url), request }));
    return hit ? (hit.options?.cacheName || hit.handler) : 'default';
  };
  assert.equal(route(`${API}/api/schedule/week?group_id=1`), 'NetworkOnly');
  assert.equal(route(`${API}/api/classroom/groups/1/status`), 'NetworkOnly');
  assert.equal(route(`${API}/api/events`), 'NetworkOnly');
  assert.equal(route(`${API}/api/groups`), 'api-directory');
  assert.equal(route(`${API}/api/teachers`, { Authorization: 'Bearer x' }), 'NetworkOnly');
  assert.equal(route(`${API}/api/teachers`, { 'X-Teacher-Pin': '1' }), 'NetworkOnly');
  assert.equal(route(`${API}/api/settings/bells`), 'api-public');
  assert.equal(route(`${API}/api/terms/active`), 'api-public');
  assert.equal(route(`${API}/api/statistics/?group_id=1`), 'NetworkOnly');
  assert.equal(route(`${API}/api/anything-new`), 'NetworkOnly');
  assert.equal(route('https://rozklad-dfkr.pp.ua/group/85'), 'default');
  // Every matcher is copied into sw.js with toString(): it must not use outer variables.
  for (const entry of runtimeCaching) {
    const source = entry.urlPattern.toString();
    assert.doesNotMatch(source, /\bruntimeCaching\b|\bPRIVATE_RUNTIME_CACHES\b/);
  }
});

test('logout clears every runtime cache that can hold private API data', async () => {
  const { PRIVATE_RUNTIME_CACHES } = await import(path.join(__dirname, '../pwa/runtimeCaching.mjs'));
  const storage = loadTsModule(path.join(__dirname, '../lib/api/authStorage.ts'), { atob });
  assert.equal([...storage.PRIVATE_RUNTIME_CACHES].sort().join(','), [...PRIVATE_RUNTIME_CACHES].sort().join(','));
});
