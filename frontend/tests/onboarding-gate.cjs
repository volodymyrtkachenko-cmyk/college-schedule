const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

test("public directories and direct timetables do not require a saved profile", () => {
  const mod = loadTsModule("lib/onboarding.ts");

  for (const exemptPath of [
    "/login",
    "/login?next=/admin",
    "/admin",
    "/admin/",
    "/admin/import",
    "/~offline",
    "/group/75?day=1",
    "/teacher/ivanenko-o-v/",
    "/groups#course",
    "/teachers",
    "/bells",
    "/statistics",
    "/educational-process",
    "/atlas",
  ]) {
    assert.equal(mod.isOnboardingExemptPath(exemptPath), true, `Expected exempt: ${exemptPath}`);
  }

  for (const gatedPath of [
    "/",
    "/group/",
    "/teacher/",
    "/group/75/settings",
    "/groups-other",
    "/teachers/help",
    "/settings",
    "/admin-panel",
    "/login-help",
    null,
    undefined,
    "",
  ]) {
    assert.equal(mod.isOnboardingExemptPath(gatedPath), false, `Expected gated: ${String(gatedPath)}`);
  }
});

test("readStoredSetupComplete and writeStoredSetupComplete handle keys, admin session, errors, and events", () => {
  const dispatchedEvents = [];
  const storeMap = new Map();
  const mockStorage = {
    getItem: (key) => (storeMap.has(key) ? storeMap.get(key) : null),
    setItem: (key, val) => storeMap.set(key, String(val)),
  };

  class MockEvent {
    constructor(type) {
      this.type = type;
    }
  }

  const mod = loadTsModule("lib/onboarding.ts", {
    Event: MockEvent,
    window: {
      localStorage: mockStorage,
      dispatchEvent: (event) => {
        dispatchedEvents.push(event.type);
        return true;
      },
    },
  });

  assert.equal(mod.readStoredSetupComplete(mockStorage), false);

  storeMap.set(mod.ADMIN_SESSION_STORAGE_KEY, "1");
  assert.equal(mod.readStoredSetupComplete(mockStorage), true);

  storeMap.clear();
  assert.equal(mod.readStoredSetupComplete(mockStorage), false);

  mod.writeStoredSetupComplete(mockStorage);
  assert.equal(storeMap.get(mod.SETUP_COMPLETE_STORAGE_KEY), "1");
  assert.equal(mod.readStoredSetupComplete(mockStorage), true);
  assert.deepEqual(dispatchedEvents, [mod.ONBOARDING_CHANGE_EVENT]);

  const throwingStorage = {
    getItem: () => {
      throw new Error("storage blocked");
    },
    setItem: () => {
      throw new Error("quota exceeded");
    },
  };
  assert.equal(mod.readStoredSetupComplete(throwingStorage), false);
  assert.doesNotThrow(() => mod.writeStoredSetupComplete(throwingStorage));
});

test("saving the current schedule is explicit, works for both modes and reports write failure", () => {
  const { saveHomeSchedule } = loadTsModule("lib/onboarding.ts");
  const values = new Map();
  const store = { setItem: (key, value) => values.set(key, value) };
  assert.equal(saveHomeSchedule("student", 0, store), false);
  assert.equal(values.size, 0);
  assert.equal(saveHomeSchedule("student", 15, store), true);
  assert.equal(values.get("schedule:mode"), "student");
  assert.equal(values.get("schedule:groupId"), "15");
  assert.equal(values.get("schedule:setupComplete"), "1");
  assert.equal(saveHomeSchedule("teacher", 12, store), true);
  assert.equal(values.get("schedule:teacherId"), "12");
  assert.equal(values.get("schedule:mode"), "teacher");
  const denied = { setItem() { throw new Error("storage unavailable"); } };
  assert.equal(saveHomeSchedule("student", 3, denied), false);
});
