const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

const { scheduleShareUrl, parseSharedPeriod } = loadTsModule("lib/schedule/shareLink.ts");
const parse = search => parseSharedPeriod(search, "2026-09-01", "2027-01-10");

test("a public day URL only carries a safely encoded group and a date", () => {
  const url = new URL(scheduleShareUrl("student", " КІ 23?# ", "2026-12-16", false));
  assert.equal(url.pathname, "/group/" + encodeURIComponent("КІ 23?#"));
  assert.equal(url.search, "?date=2026-12-16");
  assert.equal(url.hash, "");
  assert.deepEqual({ ...parse(url.search) }, { view: "today", weekStart: "2026-12-14", dayIndex: 2 });
});

test("teacher week URLs use the same slug as the directory, including across New Year", () => {
  const url = new URL(scheduleShareUrl("teacher", "Коваль А.", "2027-01-01", true));
  assert.equal(url.pathname, "/teacher/koval-a");
  assert.equal(url.search, "?week=2026-12-28");
  assert.deepEqual({ ...parse(url.search) }, { view: "week", weekStart: "2026-12-28", dayIndex: 0 });
  assert.equal(scheduleShareUrl("teacher", "!Приховано", "2027-01-01", false), null);
  assert.equal(scheduleShareUrl("teacher", "А, Б", "2027-01-01", false), null);
  assert.equal(scheduleShareUrl("student", "..", "2027-01-01", false), null);
});

test("a link respects semester boundaries, including a partial first week", () => {
  assert.equal(parse("?week=2026-08-31").weekStart, "2026-08-31");
  assert.equal(parse("?date=2026-08-31"), null);
  assert.equal(parse("?date=2026-09-01").dayIndex, 1);
  assert.equal(parse("?date=2027-01-08&tab=schedule").dayIndex, 4);
  assert.equal(parse("?tab=tasks"), undefined);
});

test("bad, ambiguous, weekend and out-of-range dates cannot silently select another day", () => {
  for (const query of ["date=", "date=2026-11-31", "date=2026-12-12", "date=2026-12-13",
    "date=2026-12-14%20", "week=2026-12-15", "week=2027-01-11", "date=2026-12-15&date=2026-12-16",
    "date=2026-12-15&week=2026-12-14", "week=2026-08-24"]) {
    assert.equal(parse("?" + query), null, query);
  }
});
