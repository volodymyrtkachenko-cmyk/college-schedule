const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

function setup() {
  const data = new Map();
  const localStorage = {
    get length() { return data.size; },
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    key: index => [...data.keys()][index],
    removeItem: key => data.delete(key),
  };
  const cache = loadTsModule(path.resolve(__dirname, "../lib/schedule/scheduleCache.ts"), {
    window: { localStorage },
  });
  const params = {
    mode: "student", groupId: 1, teacherId: null, includeCancelled: false,
    dateKey: "2026-12-07", matchesInitialSsrSeed: false, initialWeek: [],
    initialSeedToday: null, initialWeekJson: "",
  };
  const keys = cache.buildScheduleStorageKeys(params);
  const read = overrides => cache.resolveCachedScheduleSnapshot({ ...params, ...overrides }).snapshot;
  return { data, keys, cache, read, params };
}

test("a saved week cannot inherit today's lessons from another week", () => {
  const { data, keys, read } = setup();
  data.set(keys.weekKey, JSON.stringify([{ date: "2026-12-07", lessons: [] }]));
  data.set(keys.todayKey, JSON.stringify({ date: "2026-12-14", lessons: [] }));
  assert.equal(read().today.date, "2026-12-07");
});

test("malformed, incomplete or misdated storage does not mask server data", () => {
  const { data, keys, read } = setup();
  const week = [{ date: "2026-12-07", lessons: [] }];
  for (const raw of ["{", "[]", "[null]", '[{"date":"2026-12-07"}]', '[{"date":"2026-12-14","lessons":[]}]']) {
    data.set(keys.weekKey, raw);
    const snapshot = read({ matchesInitialSsrSeed: true, initialWeek: week,
      initialWeekJson: JSON.stringify(week), initialSeedToday: week[0] });
    assert.equal(snapshot.kind, "ssr");
  }
});

test("adjacent prefetch keeps the active summary and only warms the requested week", () => {
  const { data, keys, cache, read, params } = setup();
  cache.storeScheduleWeek(keys, [{ date: params.dateKey, lessons: [] }], "active");
  const adjacent = cache.buildScheduleStorageKeys({ ...params, dateKey: "2026-12-14" });
  cache.storeScheduleWeek(adjacent, [{ date: "2026-12-14", lessons: [] }], "prefetch");
  assert.equal(JSON.parse(data.get(keys.todayKey)).date, params.dateKey);
  assert.equal(read({ dateKey: "2026-12-14" }).kind, "memory");
  cache.clearWeekMemory();
  assert.equal(cache.isWeekFresh(adjacent), true);
  assert.equal(read({ dateKey: "2026-12-14" }).kind, "storage");
});

test("a guest cannot access an authenticated week via memory, storage or fallback", () => {
  const { data, cache, read, params } = setup();
  data.set("schedule:classroom_linked_email", "example@example.org");
  const auth = cache.buildScheduleStorageKeys(params);
  cache.storeScheduleWeek(auth, [{ date: params.dateKey, lessons: [] }], "active");
  data.clear();
  data.set(auth.weekKey, JSON.stringify([{ date: params.dateKey, lessons: [] }]));
  assert.equal(read(), null);
  assert.equal(read({ dateKey: "2026-12-14" }), null);
});

test("a public page can seed offline navigation without postponing a refresh or overwriting live data", () => {
  const { cache, keys, read, params } = setup();
  const initial = [{ date: params.dateKey, lessons: [], week_type: "both" }];
  cache.rememberPublicWeek(keys, JSON.stringify(initial));
  assert.equal(read().kind, "storage");
  assert.equal(cache.isWeekFresh(keys), false);
  const newer = [{ ...initial[0], is_shortened_day: true }];
  cache.storeScheduleWeek(keys, newer, "active");
  cache.clearWeekMemory();
  cache.rememberPublicWeek(keys, JSON.stringify(initial));
  assert.equal(read().week[0].is_shortened_day, true);
});

test("public seeds cannot populate authenticated or admin caches", () => {
  const { data, cache, params } = setup();
  const raw = JSON.stringify([{ date: params.dateKey, lessons: [] }]);
  const all = cache.buildScheduleStorageKeys({ ...params, includeCancelled: true });
  cache.rememberPublicWeek(all, raw);
  assert.equal(data.has(all.weekKey), false);
  data.set("schedule:classroom_linked_email", "example@example.org");
  const auth = cache.buildScheduleStorageKeys(params);
  cache.rememberPublicWeek(auth, raw);
  assert.equal(data.has(auth.weekKey), false);
});

test("a damaged lesson or repeated date cannot override or block recovery from the server", () => {
  const { cache, data, keys, read, params } = setup();
  const monday = { date: params.dateKey, lessons: [] };
  for (const broken of [[null], [{}], [{ lesson_number: 1, time: null }]]) {
    data.set(keys.weekKey, JSON.stringify([{ ...monday, lessons: broken }]));
    assert.equal(read(), null);
  }
  data.set(keys.weekKey, JSON.stringify([monday, monday]));
  data.set("schedule:fetched_at:" + keys.weekKey, String(Date.now()));
  assert.equal(read(), null);
  cache.rememberPublicWeek(keys, JSON.stringify([monday]));
  assert.equal(read().week.length, 1);
  assert.equal(cache.isWeekFresh(keys), false);
});

test("an offline estimate keeps Wednesday on Wednesday when Monday is missing", () => {
  const { data, keys, read } = setup();
  data.set(keys.weekKey, JSON.stringify([{ date: "2026-12-09", lessons: [] }]));
  const snapshot = read({ dateKey: "2026-12-14" });
  assert.equal(snapshot.kind, "fallback");
  assert.equal(snapshot.week[0].date, "2026-12-16");
  assert.equal(snapshot.week[0].estimatedFrom, "2026-12-09");
});
