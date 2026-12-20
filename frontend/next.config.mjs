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

const API_ORIGIN = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_API_URL || "https://my-college-schedule-api-8ffebe58b2b9.herokuapp.com").origin;
  } catch {
    return "https://my-college-schedule-api-8ffebe58b2b9.herokuapp.com";
  }
})();

// Full policy, shipped as Report-Only first: violations appear in the browser console
// without breaking anything. Once a release shows none, move it to the enforced header.
// 'unsafe-inline' scripts are still required by Next 14 hydration and the theme bootstrap.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${API_ORIGIN} https://accounts.google.com/gsi/ https://oauth2.googleapis.com https://www.googleapis.com https://classroom.googleapis.com https://vitals.vercel-insights.com`,
  "frame-src https://accounts.google.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "upgrade-insecure-requests",
].join("; ");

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
        { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        // Google Identity Services opens a popup and needs it to report back.
        { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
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
