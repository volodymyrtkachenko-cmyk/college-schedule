import {
  MANUAL_DONE_STORAGE_KEY,
  parseManualDoneList,
  resolveManualTaskIdentities,
} from "./classroomTaskFilter";

export const CLIENT_STATE_STORAGE_KEY = "schedule:classroom_client_state_v1";
const SUBGROUP_STORAGE_KEY = "schedule_selected_subgroup";
const HW_BADGES_STORAGE_KEY = "schedule:show_hw_badges";
const OVERDUE_BANNER_STORAGE_KEY = "schedule:overdue_banner_dismissal";

export interface ManualDoneEntry {
  done: boolean;
  ts: number;
}

export interface OverdueDismissalEntry {
  scopeKey: string;
  dateIso: string;
  keys: string[];
  ts: number;
}

export interface ClientStatePayload {
  manual_done?: Record<string, ManualDoneEntry>;
  default_subgroup?: { value: 1 | 2 | "all" | null; ts: number };
  show_hw_badges?: { value: boolean; ts: number };
  overdue_dismissal?: OverdueDismissalEntry;
}

export interface ApplyClientStateResult {
  manualChanged: boolean;
  subgroupChanged: boolean;
  hwBadgesChanged: boolean;
  overdueChanged: boolean;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function coerceTs(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function sanitizeState(raw: unknown): ClientStatePayload {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: ClientStatePayload = {};

  if (obj.manual_done && typeof obj.manual_done === "object") {
    const cleanManual: Record<string, ManualDoneEntry> = {};
    for (const [k, v] of Object.entries(obj.manual_done as Record<string, unknown>)) {
      if (!k || k.length > 300 || !v || typeof v !== "object") continue;
      const entry = v as Record<string, unknown>;
      const ts = coerceTs(entry.ts);
      if (typeof entry.done === "boolean" && ts > 0) {
        cleanManual[k] = { done: entry.done, ts };
      }
    }
    if (Object.keys(cleanManual).length > 0) {
      out.manual_done = cleanManual;
    }
  }

  if (obj.default_subgroup && typeof obj.default_subgroup === "object") {
    const sg = obj.default_subgroup as Record<string, unknown>;
    const ts = coerceTs(sg.ts);
    const val = sg.value;
    if (ts > 0 && (val === 1 || val === 2 || val === "all" || val === null)) {
      out.default_subgroup = { value: val, ts };
    } else if (ts > 0 && (val === "1" || val === "2")) {
      out.default_subgroup = { value: Number(val) as 1 | 2, ts };
    }
  }

  if (obj.show_hw_badges && typeof obj.show_hw_badges === "object") {
    const hb = obj.show_hw_badges as Record<string, unknown>;
    const ts = coerceTs(hb.ts);
    if (ts > 0 && typeof hb.value === "boolean") {
      out.show_hw_badges = { value: hb.value, ts };
    }
  }

  if (obj.overdue_dismissal && typeof obj.overdue_dismissal === "object") {
    const od = obj.overdue_dismissal as Record<string, unknown>;
    const ts = coerceTs(od.ts);
    if (
      ts > 0 &&
      typeof od.scopeKey === "string" &&
      typeof od.dateIso === "string" &&
      Array.isArray(od.keys)
    ) {
      out.overdue_dismissal = {
        scopeKey: od.scopeKey,
        dateIso: od.dateIso,
        keys: od.keys.filter((k): k is string => typeof k === "string" && k.length > 0).slice(0, 200),
        ts,
      };
    }
  }

  return out;
}

export function readClientStateV1(storage: StorageLike): ClientStatePayload {
  try {
    const raw = storage.getItem(CLIENT_STATE_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeState(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function writeClientStateV1(storage: StorageLike, state: ClientStatePayload): void {
  try {
    const clean = sanitizeState(state);
    if (Object.keys(clean).length === 0) {
      storage.removeItem(CLIENT_STATE_STORAGE_KEY);
    } else {
      storage.setItem(CLIENT_STATE_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {}
}

export function clearClientStateStorage(storage: StorageLike): void {
  try {
    storage.removeItem(CLIENT_STATE_STORAGE_KEY);
  } catch {}
}

export function recordManualDoneClientState(
  storage: StorageLike,
  target: { url?: string | null; id?: string | null },
  done: boolean,
  nowMs: number = Date.now()
): void {
  const identities = resolveManualTaskIdentities(target);
  if (identities.length === 0) return;
  const ts = coerceTs(nowMs) || Date.now();
  const state = readClientStateV1(storage);
  const manual = { ...(state.manual_done ?? {}) };
  for (const k of identities) {
    manual[k] = { done, ts };
  }
  state.manual_done = manual;
  writeClientStateV1(storage, state);
}

export function recordSubgroupClientState(
  storage: StorageLike,
  value: 1 | 2 | "all" | null,
  nowMs: number = Date.now()
): void {
  const ts = coerceTs(nowMs) || Date.now();
  const state = readClientStateV1(storage);
  state.default_subgroup = { value, ts };
  writeClientStateV1(storage, state);
}

export function recordHwBadgesClientState(
  storage: StorageLike,
  value: boolean,
  nowMs: number = Date.now()
): void {
  const ts = coerceTs(nowMs) || Date.now();
  const state = readClientStateV1(storage);
  state.show_hw_badges = { value, ts };
  writeClientStateV1(storage, state);
}

export function recordOverdueDismissalClientState(
  storage: StorageLike,
  dismissal: { scopeKey: string; dateIso: string; keys: string[] },
  nowMs: number = Date.now()
): void {
  const ts = coerceTs(nowMs) || Date.now();
  const state = readClientStateV1(storage);
  state.overdue_dismissal = {
    scopeKey: dismissal.scopeKey,
    dateIso: dismissal.dateIso,
    keys: Array.from(dismissal.keys).slice(0, 200),
    ts,
  };
  writeClientStateV1(storage, state);
}

export function buildOutgoingClientState(storage: StorageLike): ClientStatePayload {
  const state = readClientStateV1(storage);

  if (!state.manual_done) {
    const legacyManual = parseManualDoneList(storage.getItem(MANUAL_DONE_STORAGE_KEY));
    if (legacyManual.length > 0) {
      const seeded: Record<string, ManualDoneEntry> = {};
      for (const k of legacyManual) {
        seeded[k] = { done: true, ts: 1 };
      }
      state.manual_done = seeded;
    }
  }

  if (!state.default_subgroup) {
    try {
      const rawSub = storage.getItem(SUBGROUP_STORAGE_KEY);
      if (rawSub === "1" || rawSub === "2") {
        state.default_subgroup = { value: parseInt(rawSub, 10) as 1 | 2, ts: 1 };
      } else if (rawSub === "all") {
        state.default_subgroup = { value: "all", ts: 1 };
      }
    } catch {}
  }

  if (!state.show_hw_badges) {
    try {
      const rawBadges = storage.getItem(HW_BADGES_STORAGE_KEY);
      if (rawBadges !== null) {
        state.show_hw_badges = { value: rawBadges !== "false", ts: 1 };
      }
    } catch {}
  }

  if (!state.overdue_dismissal) {
    try {
      const rawOd = storage.getItem(OVERDUE_BANNER_STORAGE_KEY);
      if (rawOd) {
        const parsed = JSON.parse(rawOd) as {
          scopeKey?: unknown;
          dateIso?: unknown;
          keys?: unknown;
        };
        if (
          typeof parsed?.scopeKey === "string" &&
          typeof parsed?.dateIso === "string" &&
          Array.isArray(parsed?.keys)
        ) {
          state.overdue_dismissal = {
            scopeKey: parsed.scopeKey,
            dateIso: parsed.dateIso,
            keys: parsed.keys.filter((k): k is string => typeof k === "string"),
            ts: 1,
          };
        }
      }
    } catch {}
  }

  return state;
}

export function applyIncomingClientState(
  storage: StorageLike,
  incomingRaw: unknown,
  syncedTasks?: ReadonlyArray<{
    url?: string | null;
    alternate_link?: string | null;
    id?: string | null;
    state?: string | null;
  }>
): ApplyClientStateResult {
  const local = buildOutgoingClientState(storage);
  const incoming = sanitizeState(incomingRaw);
  const merged: ClientStatePayload = {};

  // 1. Merge manual_done (LWW per key)
  const manualMerged: Record<string, ManualDoneEntry> = { ...(local.manual_done ?? {}) };
  for (const [k, entry] of Object.entries(incoming.manual_done ?? {})) {
    const prev = manualMerged[k];
    if (!prev || entry.ts >= prev.ts) {
      manualMerged[k] = { ...entry };
    }
  }

  if (Array.isArray(syncedTasks) && syncedTasks.length > 0) {
    const completedIds = new Set<string>();
    for (const t of syncedTasks) {
      if (t?.state !== "TURNED_IN" && t?.state !== "RETURNED") continue;
      for (const id of resolveManualTaskIdentities({ url: t.url || t.alternate_link, id: t.id })) {
        completedIds.add(id);
      }
    }
    if (completedIds.size > 0) {
      for (const [k, v] of Object.entries(manualMerged)) {
        if (v.done === true && completedIds.has(k)) {
          delete manualMerged[k];
        }
      }
    }
  }

  if (Object.keys(manualMerged).length > 0) {
    merged.manual_done = manualMerged;
  }

  // 2. Merge scalar/object fields
  for (const field of ["default_subgroup", "show_hw_badges", "overdue_dismissal"] as const) {
    const lVal = local[field];
    const rVal = incoming[field];
    if (lVal && rVal) {
      (merged as any)[field] = rVal.ts >= lVal.ts ? rVal : lVal;
    } else if (rVal) {
      (merged as any)[field] = rVal;
    } else if (lVal) {
      (merged as any)[field] = lVal;
    }
  }

  writeClientStateV1(storage, merged);

  let manualChanged = false;
  try {
    const prevKeys = parseManualDoneList(storage.getItem(MANUAL_DONE_STORAGE_KEY));
    const nextKeys = Object.entries(merged.manual_done ?? {})
      .filter(([, v]) => v.done === true)
      .map(([k]) => k)
      .sort();
    const prevSorted = [...prevKeys].sort();
    if (JSON.stringify(prevSorted) !== JSON.stringify(nextKeys)) {
      manualChanged = true;
      if (nextKeys.length > 0) {
        storage.setItem(MANUAL_DONE_STORAGE_KEY, JSON.stringify(nextKeys));
      } else {
        storage.removeItem(MANUAL_DONE_STORAGE_KEY);
      }
    }
  } catch {}

  let subgroupChanged = false;
  if (merged.default_subgroup) {
    try {
      const prevSub = storage.getItem(SUBGROUP_STORAGE_KEY);
      const nextVal = merged.default_subgroup.value;
      const nextStr = nextVal === null ? null : String(nextVal);
      if (prevSub !== nextStr) {
        subgroupChanged = true;
        if (nextStr === null) {
          storage.removeItem(SUBGROUP_STORAGE_KEY);
        } else {
          storage.setItem(SUBGROUP_STORAGE_KEY, nextStr);
        }
      }
    } catch {}
  }

  let hwBadgesChanged = false;
  if (merged.show_hw_badges) {
    try {
      const prevHb = storage.getItem(HW_BADGES_STORAGE_KEY);
      const nextHb = String(merged.show_hw_badges.value);
      if (prevHb !== nextHb) {
        hwBadgesChanged = true;
        storage.setItem(HW_BADGES_STORAGE_KEY, nextHb);
      }
    } catch {}
  }

  let overdueChanged = false;
  if (merged.overdue_dismissal) {
    try {
      const nextPayload = JSON.stringify({
        scopeKey: merged.overdue_dismissal.scopeKey,
        dateIso: merged.overdue_dismissal.dateIso,
        keys: merged.overdue_dismissal.keys,
      });
      const prevOd = storage.getItem(OVERDUE_BANNER_STORAGE_KEY);
      if (prevOd !== nextPayload) {
        overdueChanged = true;
        storage.setItem(OVERDUE_BANNER_STORAGE_KEY, nextPayload);
      }
    } catch {}
  }

  return {
    manualChanged,
    subgroupChanged,
    hwBadgesChanged,
    overdueChanged,
  };
}
