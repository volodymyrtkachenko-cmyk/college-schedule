// БЕЗПЕЧНА перевірка продакшну. Це НЕ навантажувальний тест.
// 1 віртуальний користувач, 20 запитів із паузою 3 с (~0.3 запиту/с), лише публічні GET.
// Запускати свідомо і не частіше, ніж потрібно:
//   k6 run -e BASE_URL=https://my-college-schedule-api-8ffebe58b2b9.herokuapp.com -e CONFIRM_PROD=yes load_tests/k6/prod-smoke-safe.js
// Без CONFIRM_PROD=yes скрипт нічого не надсилає.
import http from "k6/http";
import { check, sleep } from "k6";
import exec from "k6/execution";
import { BASE_URL, BROWSER_HEADERS, isProduction, mondayIso, pickIds } from "./lib/config.js";

export const options = {
  vus: 1,
  iterations: 20,
  thresholds: {
    http_req_failed: ["rate<0.05"],
    http_req_duration: ["p(95)<2000"], // з урахуванням холодного старту dyno
  },
};

export function setup() {
  if (isProduction() && __ENV.CONFIRM_PROD !== "yes") {
    exec.test.abort("Це продакшн. Додайте -e CONFIRM_PROD=yes, якщо справді хочете виконати 20 легких запитів.");
  }
  console.warn(`⚠️  Легка перевірка ${BASE_URL}: 20 GET-запитів, 1 користувач. Не збільшуйте VU/ітерації для продакшну.`);
  const groups = pickIds(http.get(`${BASE_URL}/api/groups`, { headers: BROWSER_HEADERS }).json(), 5);
  return { groups, monday: mondayIso(0) };
}

export default function (data) {
  const group = data.groups[__ITER % data.groups.length];
  const res = http.get(`${BASE_URL}/api/schedule/week?group_id=${group}&target_date=${data.monday}`, { headers: BROWSER_HEADERS });
  check(res, { "week 200": (r) => r.status === 200 || r.status === 304 });
  sleep(3);
}
