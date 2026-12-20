// Service-worker routes for API calls. Order matters: the first match wins, and these run
// before the next-pwa defaults (whose catch-all would otherwise keep any cross-origin API
// response in a generic "cross-origin" cache for an hour).
//
// next-pwa copies each function into sw.js with Function#toString, so every matcher must be
// self-contained: no references to variables outside the function body.
//
// Schedule and homework responses depend on who asks (meeting links, tasks), so the service
// worker never stores them. Their offline copy is kept by the app itself, per group, in
// lib/schedule/scheduleCache.ts and shown with "Ви офлайн. Показано збережений розклад."

export const runtimeCaching = [
  {
    // Anything sent with credentials goes straight to the network and is never stored:
    // the cache key ignores headers, so a stored copy could be shown to the next user.
    urlPattern: ({ url, request }) =>
      url.pathname.startsWith("/api/") &&
      ["authorization", "x-teacher-pin", "x-classroom-session", "x-classroom-user-id", "x-classroom-email"]
        .some((name) => request.headers.has(name)),
    handler: "NetworkOnly",
  },
  {
    // These responses depend on credentials. Only the application can select the correct offline copy.
    urlPattern: ({ url }) =>
      /^\/api\/(?:schedule(?:-versions)?|classroom|push|auth|health|drafts|admin|users|metrics|ping|events|lesson-notes|generator)(?:\/|$)/.test(url.pathname),
    handler: "NetworkOnly",
  },
  {
    // Довідники груп/викладачів (публічні GET) змінюються рідко
    urlPattern: ({ url }) => /^\/api\/(groups|teachers)(\/|$)/.test(url.pathname),
    handler: "StaleWhileRevalidate",
    options: {
      cacheName: "api-directory",
      expiration: { maxEntries: 20, maxAgeSeconds: 24 * 60 * 60 },
      cacheableResponse: { statuses: [200] },
    },
  },
  {
    // Дзвінки, дати семестру, режим навчання: потрібні офлайн, однакові для всіх.
    urlPattern: ({ url }) =>
      /^\/api\/(?:settings\/(?:bells|semester-dates|semester-start|learning-mode|shortened-days)|terms\/active|faculties|subjects)\/?$/.test(url.pathname),
    handler: "StaleWhileRevalidate",
    options: {
      cacheName: "api-public",
      expiration: { maxEntries: 30, maxAgeSeconds: 7 * 24 * 60 * 60 },
      cacheableResponse: { statuses: [200] },
    },
  },
  {
    // Every other API call: network only, never the generic cross-origin cache.
    urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
    handler: "NetworkOnly",
  },
];

// Caches that may hold data of a signed-in user or an older app version. Cleared on logout
// and on unlinking Google Classroom (see purgePrivateClientCaches).
export const PRIVATE_RUNTIME_CACHES = ["api-directory", "api-public", "cross-origin", "apis", "api-schedule", "api-classroom"];
