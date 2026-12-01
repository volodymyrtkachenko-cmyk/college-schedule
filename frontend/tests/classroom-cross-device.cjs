const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [String(k), String(v)]));
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(String(k), String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
  };
}

test("classroomClientState merges manual_done and subgroup across devices with LWW and prunes TURNED_IN", () => {
  const csMod = loadTsModule(path.join(__dirname, "../lib/classroomClientState.ts"));
  const storage = createMemoryStorage();

  // Device A marks task 1 done at t=1000, sets subgroup=1 at t=1500
  csMod.recordManualDoneClientState(
    storage,
    { url: "https://classroom.google.com/c/100/a/200/details", id: "200" },
    true,
    1000
  );
  csMod.recordSubgroupClientState(storage, 1, 1500);

  // Incoming state from Device B: unmarks 100_200 at t=2500, marks 100_300 at t=2600, sets subgroup="all" at t=3000
  const incoming = {
    manual_done: {
      "100_200": { done: false, ts: 2500 },
      "200": { done: false, ts: 2500 },
      "100_300": { done: true, ts: 2600 },
      "100_400": { done: true, ts: 2000 },
    },
    default_subgroup: { value: "all", ts: 3000 },
    show_hw_badges: { value: false, ts: 2800 },
  };

  const syncedTasks = [
    { id: "400", url: "https://classroom.google.com/c/100/a/400/details", state: "TURNED_IN" },
  ];

  const res = csMod.applyIncomingClientState(storage, incoming, syncedTasks);
  assert.equal(res.manualChanged, true);
  assert.equal(res.subgroupChanged, true);
  assert.equal(res.hwBadgesChanged, true);

  assert.equal(storage.getItem("schedule_selected_subgroup"), "all");
  assert.equal(storage.getItem("schedule:show_hw_badges"), "false");

  const manualRaw = JSON.parse(storage.getItem("schedule:classroom_manual_done_tasks"));
  assert.equal(manualRaw.includes("100_300"), true);
  assert.equal(manualRaw.includes("100_200"), false);
  assert.equal(manualRaw.includes("100_400"), false);
});

test("saveClassroomSyncData never clobbers manual defaultSubgroup when client_state has newer value", () => {
  const localStorage = createMemoryStorage({
    schedule_selected_subgroup: "all",
  });
  const dispatched = [];
  const win = {
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: (e) => {
      dispatched.push(e.type);
      return true;
    },
  };
  const ts = require("typescript");
  const helperPath = require.resolve("./helpers/load-ts-module.cjs");
  const prevHelperCache = require.cache[helperPath];
  const origLoad = Module._load;
  const origTranspile = ts.transpileModule;
  const wrappedTranspile = function (source, opts) {
    const isTsx = opts?.fileName?.endsWith(".tsx") || /<\/[A-Za-z.]/.test(source);
    return origTranspile.call(ts, source, {
      ...opts,
      ...(isTsx ? { fileName: opts?.fileName || "module.tsx" } : {}),
      compilerOptions: {
        ...(opts?.compilerOptions || {}),
        ...(isTsx ? { jsx: ts.JsxEmit.React } : {}),
      },
    });
  };
  const tsProxy = new Proxy(ts, {
    get(target, prop) {
      if (prop === "transpileModule") return wrappedTranspile;
      return Reflect.get(target, prop);
    },
  });
  Module._load = function (request, parent, isMain) {
    if (request === "react") {
      return {
        createContext: () => ({}),
        useContext: () => ({ user: null }),
        useState: (v) => [typeof v === "function" ? v() : v, () => {}],
        useEffect: () => {},
        useCallback: (fn) => fn,
        useSyncExternalStore: (_s, g) => g(),
      };
    }
    if (request === "typescript") return tsProxy;
    return origLoad.call(this, request, parent, isMain);
  };
  delete require.cache[helperPath];
  const { loadTsModule: loadFreshTsModule } = require("./helpers/load-ts-module.cjs");
  let subMod;
  try {
    subMod = loadFreshTsModule(path.join(__dirname, "../lib/useClassroomSubmissions.ts"), {
      window: win,
      localStorage,
      Event: class {
        constructor(type) {
          this.type = type;
        }
      },
      CustomEvent: class {
        constructor(type, init) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    });
  } finally {
    Module._load = origLoad;
    if (prevHelperCache) require.cache[helperPath] = prevHelperCache;
    else delete require.cache[helperPath];
  }

  // Server detects subgroup [1] from courses, but user has "all" locally and no server override
  subMod.saveClassroomSyncData(
    "student@kre.dp.ua",
    [],
    null,
    null,
    "uid-1",
    10,
    [],
    [1],
    "sess-1",
    null
  );

  assert.equal(localStorage.getItem("schedule:classroom_personal_subgroup"), "1");
  assert.equal(localStorage.getItem("schedule_selected_subgroup"), "all");
});
