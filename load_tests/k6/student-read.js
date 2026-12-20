// Студентський трафік (read-heavy): розклад на тиждень/день, перемикання груп, ДЗ.
//   PROFILE=smoke  — 2 VU, 30 с (перевірка, що все відповідає)
//   PROFILE=load   — плавний підйом до 100 VU (звичайна пара)
//   PROFILE=spike  — 0 → 250 VU за 10 с (ранок понеділка, усі відкривають розклад)
// Запуск: k6 run -e BASE_URL=http://127.0.0.1:8000 -e PROFILE=load load_tests/k6/student-read.js
import http from "k6/http";
import { check, group, sleep } from "k6";
import { Counter, Rate } from "k6/metrics";
import { BASE_URL, BROWSER_HEADERS, addDays, mondayIso, pickIds, refuseProduction } from "./lib/config.js";

const PROFILE = (__ENV.PROFILE || "smoke").toLowerCase();

const PROFILES = {
  smoke: { executor: "constant-vus", vus: 2, duration: "30s" },
  load: {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "30s", target: 50 },
      { duration: "1m", target: 100 },
      { duration: "1m", target: 100 },
      { duration: "20s", target: 0 },
    ],
    gracefulRampDown: "10s",
  },
  spike: {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "10s", target: 250 },
      { duration: "1m", target: 250 },
      { duration: "10s", target: 0 },
    ],
    gracefulRampDown: "10s",
  },
};

// SLA: під звичайним навантаженням p95 < 500 мс, під спайком p95 < 1500 мс, помилок < 1 %.
const P95 = { smoke: 500, load: 500, spike: 1500 }[PROFILE] || 500;

export const options = {
  scenarios: { students: PROFILES[PROFILE] || PROFILES.smoke },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{expected_response:true}": [`p(95)<${P95}`],
    "http_req_duration{endpoint:week}": [`p(95)<${P95}`],
    "http_req_duration{endpoint:today}": [`p(95)<${P95}`],
    "http_req_duration{endpoint:classroom_status}": [`p(95)<${P95 * 2}`],
    checks: ["rate>0.99"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

const notModified = new Rate("not_modified_ratio");
const rateLimited = new Counter("rate_limited_429");

export function setup() {
  if (PROFILE !== "smoke") refuseProduction(PROFILE);
  const groups = http.get(`${BASE_URL}/api/groups`, { headers: BROWSER_HEADERS, tags: { endpoint: "directory" } });
  const teachers = http.get(`${BASE_URL}/api/teachers`, { headers: BROWSER_HEADERS, tags: { endpoint: "directory" } });
  const groupIds = pickIds(groups.json());
  if (!groupIds.length) throw new Error(`Порожній довідник груп на ${BASE_URL}: заповніть базу перед тестом`);
  return { groupIds, teacherIds: pickIds(teachers.json(), 15), monday: mondayIso(0) };
}

// ETag-кеш на рівні VU: як браузер, що надсилає If-None-Match при повторному відкритті.
const etags = {};

function cachedGet(url, endpoint) {
  const headers = Object.assign({}, BROWSER_HEADERS);
  if (etags[url]) headers["If-None-Match"] = etags[url];
  const res = http.get(url, { headers, tags: { endpoint } });
  if (res.status === 429) rateLimited.add(1);
  const tag = res.headers.Etag || res.headers.ETag;
  if (tag) etags[url] = tag;
  notModified.add(res.status === 304);
  check(res, { [`${endpoint}: 200/304`]: (r) => r.status === 200 || r.status === 304 });
  return res;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

export default function (data) {
  // Студент «закріплений» за своєю групою: VU id стабільно вибирає групу.
  const home = data.groupIds[(__VU - 1) % data.groupIds.length];

  group("відкрити розклад своєї групи", () => {
    cachedGet(`${BASE_URL}/api/schedule/week?group_id=${home}&target_date=${data.monday}`, "week");
    cachedGet(`${BASE_URL}/api/schedule/today?group_id=${home}`, "today");
  });
  sleep(1 + Math.random() * 2);

  group("домашні завдання", () => {
    const res = http.get(`${BASE_URL}/api/classroom/groups/${home}/status`, {
      headers: BROWSER_HEADERS,
      tags: { endpoint: "classroom_status" },
    });
    check(res, { "classroom_status: 200": (r) => r.status === 200 });
  });

  if (Math.random() < 0.3) {
    group("перегляд дня", () => {
      const day = addDays(data.monday, Math.floor(Math.random() * 5));
      cachedGet(`${BASE_URL}/api/schedule?group_id=${home}&target_date=${day}`, "day");
    });
  }
  if (Math.random() < 0.2) {
    group("перемкнути групу / наступний тиждень", () => {
      cachedGet(`${BASE_URL}/api/schedule/week?group_id=${pick(data.groupIds)}&target_date=${addDays(data.monday, 7)}`, "week");
    });
  }
  if (Math.random() < 0.1 && data.teacherIds.length) {
    group("розклад викладача", () => {
      cachedGet(`${BASE_URL}/api/schedule/week?teacher_id=${pick(data.teacherIds)}&target_date=${data.monday}`, "week_teacher");
    });
  }
  if (Math.random() < 0.1) {
    cachedGet(`${BASE_URL}/api/settings/bells`, "bells");
    cachedGet(`${BASE_URL}/api/groups`, "directory");
  }
  sleep(2 + Math.random() * 3);
}
