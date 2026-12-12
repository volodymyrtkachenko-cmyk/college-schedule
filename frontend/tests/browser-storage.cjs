const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

test("browsers that block storage access or reject writes can still open public pages", () => {
  for (const window of [
    { get localStorage() { throw new Error("SecurityError"); } },
    { localStorage: { getItem: () => null, setItem() { throw new Error("QuotaExceededError"); } } },
  ]) {
    const cache = loadTsModule("lib/browserStorage.ts", { window });
    assert.equal(cache.readStoredItem("schedule:groupId"), null);
    assert.equal(cache.readCachedDirectoryList("schedule:teachers").length, 0);
    assert.doesNotThrow(() => cache.cacheDirectoryList("schedule:groups", [{ id: 1, name: "A" }]));
  }
});

test("malformed directories cannot replace the server list, and hidden teachers stay hidden", () => {
  let raw;
  const localStorage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  const cache = loadTsModule("lib/browserStorage.ts", { window: { localStorage } });
  for (raw of ["{", "{}", "[null]", '[{"id":1,"name":" "}]', '[{"id":1,"name":5}]', '[{"name":"A"}]']) {
    assert.equal(cache.readCachedDirectoryList("schedule:groups").length, 0);
  }
  cache.cacheDirectoryList("schedule:teachers", [{ id: 1, name: "!A" }, { id: 2, name: "B" }]);
  assert.deepEqual(Array.from(cache.readCachedDirectoryList("schedule:teachers"), t => t.name), ["B"]);
});
