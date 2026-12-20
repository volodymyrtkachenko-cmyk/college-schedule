// Захист адмінки: перевіряє, що rate limiter відсікає перебір паролів і PIN-коду.
// Очікування (див. backend/app/routers/auth.py, settings.py):
//   /api/auth/login               — 5 спроб за хвилину з однієї IP, далі 429
//   /api/settings/verify-teacher-pin — 10 за хвилину, далі 429
// Лише локально: на продакшні тест заблокував би вашу IP і засмітив журнали.
import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";
import { BASE_URL, refuseProduction } from "./lib/config.js";

const limited = new Counter("blocked_429");
const accepted = new Counter("not_blocked");

export const options = {
  scenarios: {
    login_bruteforce: { executor: "shared-iterations", vus: 5, iterations: 40, exec: "login", maxDuration: "1m" },
    pin_bruteforce: { executor: "shared-iterations", vus: 5, iterations: 40, exec: "pin", maxDuration: "1m", startTime: "2s" },
  },
  thresholds: {
    // Не більше 5 + 10 «пропущених» спроб; решта мусить отримати 429.
    not_blocked: ["count<=15"],
    blocked_429: ["count>=60"],
    // Сервер не падає під перебором.
    "http_req_failed{status:500}": ["rate==0"],
  },
};

export function setup() {
  refuseProduction("ratelimit");
}

export function login() {
  const res = http.post(`${BASE_URL}/api/auth/login`, JSON.stringify({ username: "admin", password: `wrong-${__ITER}` }),
    { headers: { "Content-Type": "application/json" }, tags: { endpoint: "login" } });
  (res.status === 429 ? limited : accepted).add(1);
  check(res, { "login: 401 або 429": (r) => r.status === 401 || r.status === 429 });
}

export function pin() {
  const res = http.post(`${BASE_URL}/api/settings/verify-teacher-pin`, JSON.stringify({ pin: `0000${__ITER}` }),
    { headers: { "Content-Type": "application/json" }, tags: { endpoint: "teacher_pin" } });
  (res.status === 429 ? limited : accepted).add(1);
  check(res, { "pin: не 5xx": (r) => r.status < 500 });
}
