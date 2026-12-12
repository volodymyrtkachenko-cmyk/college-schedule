export const SETUP_COMPLETE_STORAGE_KEY = "schedule:setupComplete";
export const ADMIN_SESSION_STORAGE_KEY = "schedule:has_admin_session";
export const ONBOARDING_CHANGE_EVENT = "college-schedule:onboarding-change";

const EXEMPT_ROUTE_PREFIXES = ["/admin", "/login", "/~offline"] as const;

// These routes are useful without a saved profile, including when opened from search.
export const publicPaths = [
  "/", "/bells", "/groups", "/teachers", "/educational-process", "/statistics", "/atlas",
];

export function isOnboardingExemptPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return (path !== "/" && publicPaths.includes(path)) ||
    /^\/(group|teacher)\/[^/]+$/.test(path) ||
    EXEMPT_ROUTE_PREFIXES.some(prefix => path === prefix || path.startsWith(prefix + "/"));
}

export function readStoredSetupComplete(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    if (!store) return false;
    return (
      store.getItem(SETUP_COMPLETE_STORAGE_KEY) === "1" ||
      store.getItem(ADMIN_SESSION_STORAGE_KEY) === "1"
    );
  } catch {
    return false;
  }
}

export function writeStoredSetupComplete(storage?: Pick<Storage, "setItem"> | null): boolean {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    if (!store) return false;
    store.setItem(SETUP_COMPLETE_STORAGE_KEY, "1");
  } catch {
    return false;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ONBOARDING_CHANGE_EVENT));
  }
  return true;
}

/** Store the choice before signalling readiness to the rest of the app. */
export function saveHomeSchedule(
  mode: "student" | "teacher",
  id: number,
  storage?: Pick<Storage, "setItem">
): boolean {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  try {
    const store = storage ?? window.localStorage;
    store.setItem(mode === "student" ? "schedule:groupId" : "schedule:teacherId", String(id));
    store.setItem("schedule:mode", mode);
    return writeStoredSetupComplete(store);
  } catch {
    return false;
  }
}
