const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");
const { guideFor, guideSections } = loadTsModule("lib/guide.ts");
const results = (role, query = "") => Array.from(guideFor(role, query)).flatMap(section => section.topics.map(t => t.id));

test("guide topics have stable, unique identifiers and actionable instructions", () => {
  const topics = guideSections.flatMap(s => s.topics);
  assert.equal(new Set(topics.map(t => t.id)).size, topics.length);
  for (const t of topics) assert.ok(t.title && t.path && t.steps.length >= 2);
});

test("both roles have current schedule tools and only relevant classroom or teacher steps", () => {
  for (const role of ["student", "teacher"]) {
    const ids = results(role);
    for (const id of ["search","week","favorites","visibility","history","load","plan","rooms","compare","alerts","share","calendar","offline"]) {
      assert.ok(ids.includes(id), id);
    }
    assert.equal(ids.includes("subgroup"), role === "student");
    assert.equal(ids.includes("stats"), role === "teacher");
    assert.equal(ids.includes("group"), role === "teacher");
  }
});

test("guide search matches titles, paths, body, aliases and mixed-case queries", () => {
  assert.deepEqual(results("student", "  ВИДИМІСТЬ  пар "), ["visibility"]);
  assert.deepEqual(results("teacher", "тихі PUSH"), ["alerts"]);
  assert.deepEqual(results("student", "під'єднайте Classroom"), ["subject", "zoom"]);
  assert.deepEqual(results("teacher", ".iCs"), ["calendar"]);
  assert.deepEqual(results("student", "жодногозбігу"), []);
  assert.deepEqual(results("teacher", "  "), results("teacher"));
});
