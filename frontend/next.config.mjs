import withPWAInit from "@ducanh2912/next-pwa";

const withPwa = withPWAInit({
  dest: "public",
  register: true,
  skipWaiting: true,
  cacheOnFrontEndNav: true,
  cacheStartUrl: true,
  dynamicStartUrl: true, // NetworkFirst для "/", щоб не запікати застарілий HTML при білді
  reloadOnOnline: false,  // Не перезагружать страницу целиком при переключении Wi-Fi / LTE
  disable: process.env.NODE_ENV === "development",
  extendDefaultRuntimeCaching: true,
  workboxOptions: {
    navigationPreload: true,
    importScripts: ["/schedule-push.js"],
    runtimeCaching: [
      {
        // Розклад: мережа з таймаутом 7 с, офлайн — з кешу SW (localStorage-кеш застосунку лишається головним)
        urlPattern: ({ url }) => url.pathname.startsWith("/api/schedule") && !url.pathname.startsWith("/api/schedule-versions") && !url.pathname.startsWith("/api/schedule/template") && !url.pathname.startsWith("/api/schedule/now"),
        handler: "NetworkFirst",
        options: {
          cacheName: "api-schedule",
          networkTimeoutSeconds: 7,
          expiration: { maxEntries: 60, maxAgeSeconds: 7 * 24 * 60 * 60 },
          cacheableResponse: { statuses: [200] },
        },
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
        // Classroom завдання та статуси: спочатку мережа, при офлайні — кеш
        urlPattern: ({ url }) => url.pathname.startsWith("/api/classroom"),
        handler: "NetworkFirst",
        options: {
          cacheName: "api-classroom",
          networkTimeoutSeconds: 7,
          expiration: { maxEntries: 30, maxAgeSeconds: 24 * 60 * 60 },
          cacheableResponse: { statuses: [200] },
        },
      },
    ],
  },
  fallbacks: {
    document: "/~offline",
  },
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  eslint: {
    ignoreDuringBuilds: true,
  },
  experimental: {
    optimizePackageImports: ["framer-motion"],
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [
          {
            type: "host",
            value: "(?<host>.*\\.vercel\\.app)",
          },
        ],
        destination: "https://rozklad-dfkr.pp.ua/:path*",
        permanent: true,
      },
    ];
  },
};

export default withPwa(nextConfig);
