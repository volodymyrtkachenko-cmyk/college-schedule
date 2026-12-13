const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");
const { completeWeek, publicWeek } = loadTsModule("lib/schedule/publicWeek.ts");
const { buildCalendar, calendarSubscription } = loadTsModule("lib/schedule/calendarExport.ts");
const { localMessages, isQuiet } = loadTsModule("lib/schedule/localAlerts.ts");
const { weekEntries, filterWeek } = loadTsModule("lib/schedule/planner.ts");
const { filterAndRankEntities } = loadTsModule("lib/quickJump.ts");

const lesson = { id: 10, lesson_number: 1, group_id: 5, group_name: "КІ-23", subject_name: "Математика",
  teacher_name: "Мельник І. О. / Коваль М. І.", teacher_id: 4, second_teacher_id: 7, room: "208 / 310",
  time: "09:00-10:20", is_relevant_this_week: true, week_type: "both" };
const monday = "2026-12-07";
const student = { mode: "student", subgroup: 2 };
const schedule = (...lessons) => Array.from({ length: 5 }, (_, i) => ({
  date: "2026-12-" + String(7 + i).padStart(2, "0"), lessons: i ? [] : lessons,
}));
const now = new Date("2026-12-07T06:52:00Z");

test("subscription keeps slot UIDs on replacement and omits private content", () => {
  const feed = { name: "Розклад", scope: "group-5" };
  const initial = schedule({ ...lesson, room: "208 / 310 https://meet.google.com/private",
    note: "secret", teacher_name: "teacher@example.org", classroom: "private", phone: "secret" });
  initial[0].period_info = { name: "Навчання", private_field: "secret" };
  const safe = publicWeek(initial);
  assert.doesNotMatch(JSON.stringify(safe), /secret|private|@example/);
  const a = buildCalendar(safe, student, 0, now, feed).content;
  const b = buildCalendar(schedule({ ...lesson, id: 50, subject_name: "Фізика" }), student, 0, now, feed).content;
  assert.equal(a.match(/UID:.+/)[0], b.match(/UID:.+/)[0]);
  assert.match(b, /SUMMARY:Фізика/);
  assert.doesNotMatch(b, /Мельник|208|VALARM/);
  assert.match(b, /310/);
  assert.equal(calendarSubscription("student", 5, 2), "https://rozklad-dfkr.pp.ua/calendar/group/5-2.ics");
  assert.match(calendarSubscription("teacher", 8, 2), /teacher\/8\.ics$/);
  assert.equal(calendarSubscription("student", 0), "");
});

test("calendar and saved weeks reject partial, malformed, estimated or shifted data", () => {
  assert.equal(completeWeek(schedule(lesson), monday), true);
  for (const invalid of [[], schedule().slice(1), schedule(lesson).reverse(), schedule({}), schedule({ ...lesson, time: 1 })]) {
    assert.equal(completeWeek(invalid, monday), false);
  }
  const estimate = schedule(lesson);
  estimate[1].estimatedFrom = monday;
  assert.equal(completeWeek(estimate, monday), false);
});

test("local alerts respect quiet hours, subgroup, moves and duplicate time slots", () => {
  const settings = { kind: "group", target: 5, minutes: 10, subgroup: 2, changes: true, due: false };
  assert.equal(isQuiet(1320, [1320, 420]), true);
  assert.equal(isQuiet(0, [1320, 420]), true);
  assert.equal(isQuiet(420, [1320, 420]), false);
  const sent = new Set();
  const silent = localMessages({ ...settings, quiet: [480, 600] }, schedule(lesson), [], null, sent, now);
  assert.equal(silent.messages.length, 0);
  const first = localMessages(settings, schedule(lesson), [], null, sent, now);
  assert.equal(first.messages.length, 1);
  const changed = schedule({ ...lesson, room: "221 / 310", teacher_name: "Бойко І. О. / Коваль М. І." });
  assert.equal(localMessages(settings, changed, [], first.slots, sent, now).messages.length, 0);
  const shifted = schedule({ ...lesson, lesson_number: 2, time: "10:40-12:00" });
  const messages = localMessages(settings, shifted, [], first.slots, sent, now).messages;
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Перенесено/);
  assert.match(localMessages(settings, schedule(), [], first.slots, sent, now).messages[0], /прибрано/);
  assert.equal(localMessages(settings, schedule(lesson, lesson), [], null, new Set(), now).messages.length, 1);
});

test("weekly search recovers layouts and typos, preserving exact matches and numeric searches", () => {
  const entries = weekEntries(schedule(lesson), student);
  for (const q of ["vfntvfnbrf", "матемтаика", "математика 310", "матемтика", "математикаа"]) {
    assert.equal(filterWeek(entries, q, "all").length, 1, q);
  }
  assert.equal(filterWeek(entries, "математика 311", "all").length, 0);
  assert.equal(filterWeek(entries, "матемтика", "events").length, 0);
  const items = [{ id: 1, name: "Коваль І. Б." }, { id: 2, name: "Ковлаь Т. І." }];
  const result = filterAndRankEntities(items, "Ковлаь", "teacher");
  assert.equal(result[0].id, 2);
  assert.equal(result[1].id, 1);
});

test("display settings keep defaults on corrupt storage and abbreviate long names only", () => {
  const { parseCardDisplay, shortSubject } = loadTsModule("lib/schedule/cardDisplay.ts");
  assert.equal(parseCardDisplay("{").size, "normal");
  assert.equal(parseCardDisplay('{"size":"giant","dimPast":"yes"}').dimPast, false);
  assert.equal(shortSubject("Вища математика"), "Вища математика");
  assert.equal(shortSubject("Основи комп’ютерних інформаційних технологій"), "Основи комп’ютерних інфо. технологій");
});

test("manual offline save verifies storage, excludes credentials and preserves the last complete copy", async () => {
  const data = new Map([["schedule:groupId", "5"], ["schedule:has_admin_session", "1"],
    ["schedule:favorites:v1", JSON.stringify([{ id: 5, mode: "student" }, { id: 3, mode: "teacher" }])]]);
  const store = { getItem: key => data.get(key) ?? null, setItem: (key, val) => data.set(key, val) };
  let days = schedule({ ...lesson, note: "secret" });
  const offline = loadTsModule("lib/schedule/offline.ts", {
    window: { localStorage: store }, navigator: { onLine: true }, fetch: async (url, init) => {
      assert.equal(init.credentials, "omit");
      assert.match(url, /group_id=5/);
      return { ok: true, json: async () => days };
    },
  });
  const targets = offline.offlineTargets(true);
  assert.equal(targets.length, 2);
  assert.equal(offline.offlineTargets(false).length, 1);
  const save = () => offline.savePublicWeek(targets[0], monday, new AbortController().signal);
  await save();
  const key = "schedule:week:groupId:5:" + monday + ":guest";
  const snapshot = data.get(key);
  assert.doesNotMatch(snapshot, /secret/);
  assert.ok(offline.savedTime(targets[0], monday));
  days = days.slice(1);
  await assert.rejects(save(), /incomplete/);
  assert.equal(data.get(key), snapshot);
  days = schedule();
  store.setItem = () => { throw Error("quota"); };
  await assert.rejects(save(), /storage/);
});
