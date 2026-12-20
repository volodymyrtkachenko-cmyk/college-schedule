// Спільні налаштування для всіх k6-сценаріїв.
// BASE_URL за замовчуванням — локальний бекенд. Продакшн захищено: важкі профілі
// (load, spike, stress, ratelimit) відмовляються стартувати проти боєвого домену.
import exec from "k6/execution";

export const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

const PRODUCTION_HOSTS = [
  "rozklad-dfkr.pp.ua",
  "www.rozklad-dfkr.pp.ua",
  "my-college-schedule-api-8ffebe58b2b9.herokuapp.com",
];

export function isProduction(url = BASE_URL) {
  const host = url.replace(/^https?:\/\//, "").split(/[/:]/)[0].toLowerCase();
  return PRODUCTION_HOSTS.includes(host) || host.endsWith(".herokuapp.com") || host.endsWith(".vercel.app");
}

// Викликати в setup() кожного важкого сценарію.
export function refuseProduction(profile) {
  if (isProduction()) {
    exec.test.abort(
      `Профіль «${profile}» заборонено запускати проти продакшну (${BASE_URL}). ` +
        "Використовуйте локальний бекенд або load_tests/k6/prod-smoke-safe.js.",
    );
  }
}

// Ідентифікатори груп/викладачів беремо з довідника, щоб сценарії працювали на будь-якій базі.
export function pickIds(rows, limit = 30) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => row && row.is_active !== false).slice(0, limit).map((row) => row.id);
}

// Понеділок поточного тижня (YYYY-MM-DD) зі зсувом на offsetWeeks.
export function mondayIso(offsetWeeks = 0) {
  const now = new Date();
  const day = (now.getUTCDay() + 6) % 7; // 0 = понеділок
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day + offsetWeeks * 7));
  return monday.toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  const date = new Date(iso + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Origin реального фронтенду: так бекенд відповідає з тими самими CORS-заголовками.
export const BROWSER_HEADERS = {
  Origin: __ENV.ORIGIN || "https://rozklad-dfkr.pp.ua",
  "Accept-Encoding": "gzip, br",
};
