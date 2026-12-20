import { updateServerTimeOffset } from "../date";
import {
  clearStoredAdminSession,
  isJwtFresh,
  loadStoredAdminSession,
  needsProactiveRefresh,
  purgePrivateClientCaches,
  saveStoredAdminSession,
} from "./authStorage";
import { ApiError, AuthSupersededError, parseApiError } from "./errors";
import type { AuthSession, AuthUser } from "./types";

// NEXT_PUBLIC_* values are embedded by Next.js at build time. Keep the
// production Heroku backend default explicit in production builds, while
// defaulting to http://localhost:8000 in local development.
const DEFAULT_API_URL =
  process.env.NODE_ENV === "development"
    ? "http://localhost:8000"
    : "https://my-college-schedule-api-8ffebe58b2b9.herokuapp.com";
const API_URL = process.env.NEXT_PUBLIC_API_URL || DEFAULT_API_URL;

let accessToken: string | null = null;
let currentSession: AuthSession | null = null;
let authGeneration = 0;
let etagCacheEpoch = 0;
let refreshPromise: Promise<AuthSession> | null = null;
let bootstrapPromise: Promise<AuthSession> | null = null;
let sessionPromise: Promise<AuthSession> | null = null;
let authHttpTail: Promise<void> = Promise.resolve();
let logoutPending = false;

function hashKeyPart(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function advanceAuthGeneration(): number {
  authGeneration++;
  etagCacheEpoch++;
  refreshPromise = null;
  bootstrapPromise = null;
  sessionPromise = null;
  etagResponseCache.clear();
  groupStatusCache.clear();
  return authGeneration;
}

function assertAuthGeneration(generation: number): void {
  if (generation !== authGeneration) throw new AuthSupersededError();
}

// Serialize cookie-changing operations in this tab. Web Locks also coordinate
// supported same-origin tabs. Browser tests are still required.
function authHttp<T>(operation: () => Promise<T>): Promise<T> {
  const execute = async () => {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return navigator.locks.request("college-schedule-auth", operation);
    }
    return operation();
  };
  const result = authHttpTail.then(execute, execute);
  authHttpTail = result.then(() => undefined, () => undefined);
  return result;
}

const directoryCache = new Map<string, { expiresAt: number; promise: Promise<unknown> }>();
const DIRECTORY_CACHE_TTL = 60_000;

interface EtagCacheEntry<T = any> {
  etag: string;
  data: T;
}
const etagResponseCache = new Map<string, EtagCacheEntry>();

export function invalidateEtagCache(): void {
  etagCacheEpoch++;
  etagResponseCache.clear();
}

export function invalidateDirectoryCache(): void {
  directoryCache.clear();
}

export const GROUP_STATUS_CACHE_TTL = 15000;
export const groupStatusCache = new Map<string, { expiresAt: number; promise: Promise<any> }>();

export function invalidateGroupStatusCache(): void {
  groupStatusCache.clear();
}

export function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function attachClassroomQueryParams(_params: URLSearchParams): void {
  // Classroom та teacher PIN передаються лише у заголовках запиту (X-Classroom-*, X-Teacher-Pin),
  // щоб не залишати секрети в URL-рядку, історії браузера та серверних логах.
}

export function getAuthContextCacheKey(): string {
  if (typeof window === "undefined") return `g:${authGeneration}`;
  try {
    const teacherPin = localStorage.getItem("college_schedule_teacher_pin") || "";
    const cSession = localStorage.getItem("schedule:classroom_session_token") || "";
    const cUid = localStorage.getItem("schedule:classroom_google_user_id") || "";
    const cEmail = localStorage.getItem("schedule:classroom_linked_email") || "";
    return `g:${authGeneration}:p:${hashKeyPart(teacherPin)}:s:${hashKeyPart(cSession)}:u:${hashKeyPart(cUid)}:e:${hashKeyPart(cEmail)}`;
  } catch {
    return `g:${authGeneration}`;
  }
}

const NETWORK_ERROR_MESSAGE =
  "Не вдалося з’єднатися із сервером. Перевірте підключення до інтернету та спробуйте ще раз.";

function raceWithSignal<R>(promise: Promise<R>, signal: AbortSignal | undefined | null): Promise<R> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new ApiError(0, NETWORK_ERROR_MESSAGE));
  }
  return new Promise<R>((resolve, reject) => {
    let settled = false;
    const handleAbort = () => {
      if (settled) return;
      settled = true;
      promise.catch(() => {});
      reject(new ApiError(0, NETWORK_ERROR_MESSAGE));
    };
    if (typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", handleAbort, { once: true });
    }
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        if (typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", handleAbort);
        }
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        if (typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", handleAbort);
        }
        reject(err);
      }
    );
  });
}

export async function rawRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  // Build headers via Headers constructor so existing Headers instances preserve Authorization.
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (typeof window !== "undefined") {
    const safeSetHeader = (name: string, value: string | null) => {
      if (!value || headers.has(name)) return;
      if (!/^[\x20-\x7E]+$/.test(value)) return;
      try {
        headers.set(name, value);
      } catch {}
    };
    try {
      safeSetHeader("X-Teacher-Pin", localStorage.getItem("college_schedule_teacher_pin"));
    } catch {}
    try {
      safeSetHeader("X-Classroom-Session", localStorage.getItem("schedule:classroom_session_token"));
    } catch {}
    try {
      safeSetHeader("X-Classroom-User-Id", localStorage.getItem("schedule:classroom_google_user_id"));
    } catch {}
    try {
      const classroomEmail = localStorage.getItem("schedule:classroom_linked_email");
      if (classroomEmail && classroomEmail !== "підключено") {
        safeSetHeader("X-Classroom-Email", classroomEmail);
      }
    } catch {}
  }

  const rawPin = headers.get("X-Teacher-Pin") || "";
  const rawAuth = headers.get("Authorization") || "";
  const rawSess = headers.get("X-Classroom-Session") || "";
  const rawUid = headers.get("X-Classroom-User-Id") || "";
  const rawEmail = headers.get("X-Classroom-Email") || "";
  const etagCacheKey =
    method === "GET"
      ? `${path}|gen:${authGeneration}|pin:${rawPin ? hashKeyPart(rawPin) : ""}|auth:${rawAuth ? hashKeyPart(rawAuth) : ""}|sess:${rawSess ? hashKeyPart(rawSess) : ""}|uid:${rawUid}|email:${rawEmail}`
      : "";
  const requestCacheEpoch = etagCacheEpoch;
  const cachedEtag = method === "GET" ? etagResponseCache.get(etagCacheKey) : undefined;
  if (cachedEtag && !headers.has("If-None-Match")) {
    headers.set("If-None-Match", cachedEtag.etag);
  }

  const externalSignal = init.signal;
  if (externalSignal?.aborted) {
    throw new ApiError(0, "Не вдалося з’єднатися із сервером. Перевірте підключення до інтернету та спробуйте ще раз.");
  }

  const defaultTimeout = method === "GET" ? 8500 : 15000;
  const timeoutMs = (init as any).timeoutMs ?? (path.includes("/admin/import") ? 90000 : defaultTimeout);
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let onExternalAbort: (() => void) | null = null;

  if (controller) {
    if (externalSignal) {
      onExternalAbort = () => controller.abort();
      if (typeof externalSignal.addEventListener === "function") {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  }
  const requestSignal = controller ? controller.signal : externalSignal;

  try {
    try {
      const cacheMode = init.cache ?? (method === "GET" ? "no-cache" : "no-store");
      response = await fetch(`${API_URL}${path}`, {
        ...init,
        signal: requestSignal,
        cache: cacheMode,
        next: { revalidate: 0 },
        credentials: "include",
        headers,
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR_MESSAGE);
    }

    updateServerTimeOffset(response.headers?.get ? response.headers.get("Date") : null);
    if (response.status === 304 && cachedEtag) {
      return cachedEtag.data as T;
    }
    if (!response.ok) {
      const errorMessage = await raceWithSignal(parseApiError(response), requestSignal);
      if (requestSignal?.aborted || externalSignal?.aborted) {
        throw new ApiError(0, NETWORK_ERROR_MESSAGE);
      }
      throw new ApiError(response.status, errorMessage);
    }
    if (response.status === 204) return undefined as T;

    const data = await raceWithSignal(response.json() as Promise<T>, requestSignal);
    if (requestSignal?.aborted || externalSignal?.aborted) {
      throw new ApiError(0, NETWORK_ERROR_MESSAGE);
    }
    const responseEtag = response.headers?.get ? response.headers.get("ETag") : null;
    if (method === "GET" && responseEtag && requestCacheEpoch === etagCacheEpoch) {
      etagResponseCache.set(etagCacheKey, { etag: responseEtag, data });
    }
    return data;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === "function") {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

async function refresh(): Promise<AuthSession> {
  if (logoutPending) throw new AuthSupersededError();
  if (!refreshPromise) {
    const generation = authGeneration;
    const stored = loadStoredAdminSession();
    const promise = authHttp(async () => {
      assertAuthGeneration(generation);
      const bodyPayload = stored.refreshToken
        ? JSON.stringify({ refresh_token: stored.refreshToken })
        : undefined;
      return rawRequest<AuthSession>("/api/auth/refresh", {
        method: "POST",
        ...(bodyPayload ? { body: bodyPayload } : {}),
      });
    })
      .then((session) => {
        assertAuthGeneration(generation);
        accessToken = session.access_token;
        currentSession = session;
        saveStoredAdminSession(session, stored.refreshToken);
        return session;
      })
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          if (generation === authGeneration) {
            authApi.clear();
          }
        }
        throw err;
      })
      .finally(() => {
        if (refreshPromise === promise) refreshPromise = null;
      });
    refreshPromise = promise;
  }
  return refreshPromise;
}

async function bootstrap(): Promise<AuthSession> {
  if (logoutPending) throw new AuthSupersededError();
  if (currentSession) {
    if (needsProactiveRefresh(currentSession.access_token)) {
      refresh().catch(() => {});
    }
    return currentSession;
  }
  const stored = loadStoredAdminSession();
  if (stored.session && stored.isAccessFresh) {
    accessToken = stored.session.access_token;
    currentSession = stored.session;
    if (needsProactiveRefresh(accessToken)) {
      refresh().catch(() => {});
    }
    return currentSession;
  }
  if (!bootstrapPromise) {
    const generation = authGeneration;
    const promise = refresh()
      .then((session) => {
        assertAuthGeneration(generation);
        return session;
      })
      .finally(() => {
        if (bootstrapPromise === promise) bootstrapPromise = null;
      });
    bootstrapPromise = promise;
  }
  return bootstrapPromise;
}

async function getSession(): Promise<AuthSession> {
  if (logoutPending) throw new AuthSupersededError();
  if (!sessionPromise) {
    const generation = authGeneration;
    const promise = bootstrap()
      .then(async (session) => {
        assertAuthGeneration(generation);
        const user = await rawRequest<AuthUser>("/api/auth/me", {
          headers: { Authorization: "Bearer " + session.access_token },
        });
        assertAuthGeneration(generation);
        currentSession = { ...session, user };
        saveStoredAdminSession(currentSession);
        return currentSession;
      })
      .finally(() => {
        if (sessionPromise === promise) sessionPromise = null;
      });
    sessionPromise = promise;
  }
  return sessionPromise;
}

export async function request<T>(
  path: string,
  init: RequestInit = {},
  retry = true,
  requiresAuth = false,
  authToken?: string,
): Promise<T> {
  const requestGeneration = authGeneration;
  if (requiresAuth && !authToken && !accessToken) {
    authToken = (await bootstrap()).access_token;
  }

  const headers = new Headers(init.headers);
  if (authToken || accessToken) headers.set("Authorization", "Bearer " + (authToken ?? accessToken));
  try {
    return await rawRequest<T>(path, { ...init, headers });
  } catch (error) {
    if (requiresAuth && requestGeneration !== authGeneration) throw new AuthSupersededError();
    if (requiresAuth && retry && error instanceof ApiError && error.status === 401) {
      try {
        const session = await refresh();
        return await request<T>(path, init, false, true, session.access_token);
      } catch (refreshErr) {
        if (
          requestGeneration === authGeneration &&
          !(refreshErr instanceof AuthSupersededError) &&
          refreshErr instanceof ApiError &&
          (refreshErr.status === 401 || refreshErr.status === 403)
        ) {
          authApi.clear();
        }
        throw refreshErr;
      }
    }
    throw error;
  }
}

export async function authenticatedRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const session = await authApi.ensureAuthenticated();
  return request<T>(path, init, true, true, session.access_token);
}

export function cachedDirectoryRequest<T>(path: string): Promise<T> {
  const cached = directoryCache.get(path);
  if (cached && cached.expiresAt > Date.now()) return cached.promise as Promise<T>;

  const promise = request<T>(path).catch((error) => {
    directoryCache.delete(path);
    throw error;
  });
  directoryCache.set(path, { expiresAt: Date.now() + DIRECTORY_CACHE_TTL, promise });
  return promise;
}

export const authApi = {
  login: async (username: string, password: string): Promise<AuthSession> => {
    if (logoutPending) throw new Error("Дочекайтеся завершення виходу.");
    const generation = advanceAuthGeneration();
    const session = await authHttp(async () => {
      assertAuthGeneration(generation);
      return rawRequest<AuthSession>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
    });
    assertAuthGeneration(generation);
    accessToken = session.access_token;
    currentSession = session;
    saveStoredAdminSession(session);
    return session;
  },
  getCachedUser: (): AuthUser | null => {
    if (currentSession?.user && isJwtFresh(currentSession.access_token, 5)) return currentSession.user;
    const stored = loadStoredAdminSession();
    return stored.session && stored.isAccessFresh ? stored.session.user : null;
  },
  hasValidAccessToken: (): boolean => Boolean(accessToken && isJwtFresh(accessToken, 5)),
  refresh,
  bootstrap,
  ensureAuthenticated: getSession,
  maybeSilentRefresh: async (): Promise<void> => {
    if (logoutPending) return;
    const token = currentSession?.access_token || loadStoredAdminSession().session?.access_token;
    if (!token) return;
    if (needsProactiveRefresh(token)) {
      await refresh().catch(() => {});
    }
  },
  generation: () => authGeneration,
  isCurrentSession: (session: AuthSession) => currentSession === session,
  clear: () => {
    advanceAuthGeneration();
    accessToken = null;
    currentSession = null;
    clearStoredAdminSession();
    purgePrivateClientCaches();
  },
  logout: async (): Promise<boolean> => {
    if (logoutPending) throw new Error("Вихід уже виконується.");
    logoutPending = true;
    const generation = advanceAuthGeneration();
    try {
      const stored = loadStoredAdminSession();
      const tokenToRevoke = accessToken || stored.session?.access_token;
      const refreshTokenToRevoke = stored.refreshToken;
      const headers = new Headers();
      if (tokenToRevoke) {
        headers.set("Authorization", "Bearer " + tokenToRevoke);
      }
      const bodyPayload = refreshTokenToRevoke
        ? JSON.stringify({ refresh_token: refreshTokenToRevoke })
        : undefined;

      // Wait for earlier cookie-changing requests before revoking the cookie.
      await authHttp(async () => {
        assertAuthGeneration(generation);
        await rawRequest<{ status: string }>("/api/auth/logout", {
          method: "POST",
          headers,
          ...(bodyPayload ? { body: bodyPayload } : {}),
        });
      });
      if (generation === authGeneration) authApi.clear();
      return true;
    } finally {
      logoutPending = false;
    }
  },
};
