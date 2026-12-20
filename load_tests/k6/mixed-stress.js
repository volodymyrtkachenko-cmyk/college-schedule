// Стрес-сценарій (mixed): студенти читають розклад, поки адмін редагує пари.
// Кожна правка скидає кеш групи (cache_rev), тож читачі отримують не 304, а повний перерахунок —
// як під час імпорту з kre.dp.ua або синхронізації Classroom.
//
// Потрібен локальний адмін: ADMIN_USER / ADMIN_PASSWORD (див. README).
//   PROFILE=stress     — 60 читань/с + правка кожні 2 с, 3 хв
//   PROFILE=breakpoint — читання 20 → 400 запитів/с, тест зупиняється, коли SLA зламано
import http from "k6/http";
import { check, sleep } from "k6";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import { BASE_URL, BROWSER_HEADERS, addDays, mondayIso, pickIds, refuseProduction } from "./lib/config.js";

const PROFILE = (__ENV.PROFILE || "stress").toLowerCase();

const READERS = {
  stress: {
    executor: "constant-arrival-rate", rate: 60, timeUnit: "1s", duration: "3m",
    preAllocatedVUs: 50, maxVUs: 300, exec: "reader",
  },
  breakpoint: {
    executor: "ramping-arrival-rate", startRate: 20, timeUnit: "1s",
    stages: [{ duration: "4m", target: 400 }],
    preAllocatedVUs: 100, maxVUs: 800, exec: "reader",
  },
};

export const options = {
  scenarios: {
    readers: READERS[PROFILE] || READERS.stress,
    editor: {
      executor: "constant-arrival-rate", rate: 1, timeUnit: "2s",
      duration: PROFILE === "breakpoint" ? "4m" : "3m",
      preAllocatedVUs: 2, maxVUs: 4, exec: "editor",
    },
  },
  thresholds: {
    "http_req_failed{scenario:readers}": [{ threshold: "rate<0.01", abortOnFail: PROFILE === "breakpoint", delayAbortEval: "20s" }],
    "http_req_duration{scenario:readers}": [{ threshold: "p(95)<800", abortOnFail: PROFILE === "breakpoint", delayAbortEval: "20s" }],
    "http_req_failed{scenario:editor}": ["rate<0.05"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

const edits = new Counter("admin_edits");

export function setup() {
  refuseProduction(PROFILE);
  const groups = pickIds(http.get(`${BASE_URL}/api/groups`, { headers: BROWSER_HEADERS }).json(), 25);
  // No token here on purpose: setup() data is written into --summary-export files.
  return { groups, monday: mondayIso(0) };
}

// Each editor VU signs in once (2–4 VUs, below the 5/min login limit) and keeps the token in memory.
let adminToken = null;

function token() {
  if (adminToken) return adminToken;
  const login = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ username: __ENV.ADMIN_USER || "admin", password: __ENV.ADMIN_PASSWORD || "" }),
    { headers: { "Content-Type": "application/json" }, tags: { endpoint: "admin_login" } },
  );
  if (login.status !== 200) {
    exec.test.abort(`Вхід адміна не вдався (${login.status}). Задайте ADMIN_USER/ADMIN_PASSWORD; після admin-ratelimit.js зачекайте хвилину.`);
  }
  adminToken = login.json("access_token");
  return adminToken;
}

export function reader(data) {
  const group = data.groups[Math.floor(Math.random() * data.groups.length)];
  const roll = Math.random();
  let res;
  if (roll < 0.5) {
    res = http.get(`${BASE_URL}/api/schedule/week?group_id=${group}&target_date=${data.monday}`, { headers: BROWSER_HEADERS, tags: { endpoint: "week" } });
  } else if (roll < 0.8) {
    res = http.get(`${BASE_URL}/api/schedule/today?group_id=${group}`, { headers: BROWSER_HEADERS, tags: { endpoint: "today" } });
  } else if (roll < 0.95) {
    res = http.get(`${BASE_URL}/api/classroom/groups/${group}/status`, { headers: BROWSER_HEADERS, tags: { endpoint: "classroom_status" } });
  } else {
    // Найважчий публічний запит: тиждень усього коледжу (сторінка пошуку вільних аудиторій).
    res = http.get(`${BASE_URL}/api/schedule/week?target_date=${data.monday}`, { headers: BROWSER_HEADERS, tags: { endpoint: "college_week" } });
  }
  check(res, { "reader 200/304": (r) => r.status === 200 || r.status === 304 });
}

// Скасувати й одразу відновити пару: дані після тесту такі самі, а кеш групи щоразу скидається.
export function editor(data) {
  const group = data.groups[Math.floor(Math.random() * data.groups.length)];
  const body = JSON.stringify({ group_id: group, date: addDays(data.monday, 1 + Math.floor(Math.random() * 3)), lesson_number: 1 + Math.floor(Math.random() * 4) });
  const params = { headers: { "Content-Type": "application/json", Authorization: `Bearer ${token()}` }, tags: { endpoint: "admin_edit" } };
  const cancel = http.post(`${BASE_URL}/api/schedule/dated/cancel`, body, params);
  const restore = http.post(`${BASE_URL}/api/schedule/dated/restore`, body, params);
  check(cancel, { "edit ok": (r) => r.status < 300 || r.status === 404 || r.status === 409 });
  check(restore, { "restore ok": (r) => r.status < 300 || r.status === 404 || r.status === 409 });
  edits.add(1);
  sleep(0.1);
}
