import { getSyncedNow } from "../date";
import type { AuthSession } from "./types";

const ADMIN_SESSION_STORAGE_KEY = "schedule:admin_session_data";

export function isJwtFresh(token: string | null | undefined, minSecondsRemaining = 60): boolean {
  if (!token || typeof window === "undefined") return false;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const payloadJson = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(payloadJson);
    if (typeof payload.exp !== "number") return false;
    return payload.exp * 1000 - getSyncedNow().getTime() > minSecondsRemaining * 1000;
  } catch {
    return false;
  }
}

/**
 * How early to renew an access token before it expires: a quarter of its lifetime,
 * between one minute and two days. Long-lived (30-day) tokens keep the old two-day lead;
 * short-lived ones are not renewed on every page load.
 */
export function refreshLeadSeconds(token: string | null | undefined): number {
  const MAX_LEAD = 2 * 86400;
  if (!token) return MAX_LEAD;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return MAX_LEAD;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof payload.exp !== "number" || typeof payload.iat !== "number") return MAX_LEAD;
    const lifetime = payload.exp - payload.iat;
    if (!(lifetime > 0)) return MAX_LEAD;
    return Math.min(MAX_LEAD, Math.max(60, Math.floor(lifetime / 4)));
  } catch {
    return MAX_LEAD;
  }
}

/** True when the token should be renewed in the background now. */
export function needsProactiveRefresh(token: string | null | undefined): boolean {
  return !isJwtFresh(token, refreshLeadSeconds(token));
}

export function loadStoredAdminSession(): {
  session: AuthSession | null;
  refreshToken: string | null;
  isAccessFresh: boolean;
} {
  if (typeof window === "undefined") {
    return { session: null, refreshToken: null, isAccessFresh: false };
  }
  try {
    const raw = localStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (!raw) return { session: null, refreshToken: null, isAccessFresh: false };
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed || !parsed.access_token || !parsed.user) {
      return { session: null, refreshToken: null, isAccessFresh: false };
    }
    return {
      session: parsed,
      refreshToken: parsed.refresh_token ?? null,
      isAccessFresh: isJwtFresh(parsed.access_token, 60),
    };
  } catch {
    return { session: null, refreshToken: null, isAccessFresh: false };
  }
}

export function saveStoredAdminSession(session: AuthSession, fallbackRefreshToken?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const toSave: AuthSession = {
      ...session,
      refresh_token: session.refresh_token ?? fallbackRefreshToken ?? null,
    };
    localStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(toSave));
    localStorage.setItem("schedule:has_admin_session", "1");
  } catch {}
}

export function clearStoredAdminSession(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    localStorage.removeItem("schedule:has_admin_session");
  } catch {}
}

export const PRIVATE_RUNTIME_CACHES = [
  "api-directory",
  "api-public",
  "cross-origin",
  "apis",
  "api-schedule",
  "api-classroom",
] as const;

export function purgePrivateClientCaches(): void {
  if (typeof window === "undefined") return;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.startsWith("schedule:today:") ||
        k.startsWith("schedule:week:") ||
        k.startsWith("schedule:classroom_group_tasks:") ||
        k === "schedule:classroom_tasks" ||
        k.startsWith("schedule:last_synced_at:")
      ) {
        localStorage.removeItem(k);
      }
    }
  } catch {}
  try {
    if ("caches" in window && typeof window.caches?.delete === "function") {
      // Keep in sync with PRIVATE_RUNTIME_CACHES in pwa/runtimeCaching.mjs. "cross-origin" and
      // "apis" may still hold API answers stored by older service-worker versions.
      for (const name of PRIVATE_RUNTIME_CACHES) {
        void window.caches.delete(name).catch(() => {});
      }
    }
  } catch {}
}
