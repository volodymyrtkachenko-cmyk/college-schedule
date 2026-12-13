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
        // These responses depend on credentials. Only the application can select the correct offline copy.
        urlPattern: ({ url }) => /^\/api\/(?:schedule(?:-versions)?|classroom|push|auth|health|drafts|admin|users|metrics|ping)(?:\/|$)/.test(url.pathname),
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
  poweredByHeader: false,
  async headers() {
    const revalidate = [{ key: "Cache-Control", value: "no-cache, must-revalidate" }];
    return [
      { source: "/:path*", headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
      ] },
      { source: "/sw.js", headers: revalidate },
      { source: "/schedule-push.js", headers: revalidate },
    ];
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
