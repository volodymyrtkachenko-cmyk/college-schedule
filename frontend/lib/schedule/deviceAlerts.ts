import { request } from "../api/client";

export interface AlertSettings {
  kind: "group" | "teacher";
  target: number;
  owner: string;
  minutes: number;
  changes: boolean;
  evening?: boolean;
  due: boolean;
  subgroup?: 1 | 2 | null;
  quiet?: [number, number] | null;
  local?: boolean;
}

export const SETTINGS = "schedule:alerts:v1";
const TOKEN = "schedule:alerts:device";
const DATES = "schedule:alerts:dates";

export function readAlerts(): AlertSettings | null {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS) || "null");
  } catch {
    return null;
  }
}

export function canNotifyLocally() {
  return typeof window !== "undefined" && window.isSecureContext && "Notification" in window && "serviceWorker" in navigator;
}

export function canNotify() {
  return typeof window !== "undefined" && window.isSecureContext && "Notification" in window &&
    "serviceWorker" in navigator && "PushManager" in window;
}

export async function checkPush() {
  if (!canNotify()) return null;
  const [current, config] = await Promise.all([
    navigator.serviceWorker.getRegistration(),
    request<{ publicKey?: string }>("/api/push/key", { cache: "no-store" }),
  ]);
  if (!config.publicKey) return null;
  const registration = current?.active ? current : await Promise.race([
    navigator.serviceWorker.ready, new Promise<null>(resolve => setTimeout(() => resolve(null), 12000)),
  ]);
  if (!registration?.active) return null;
  const encoded = config.publicKey.replace(/-/g, "+").replace(/_/g, "/");
  const key = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
  return { registration, key };
}

function token() {
  let value = localStorage.getItem(TOKEN);
  if (!value) {
    value = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(TOKEN, value);
  }
  return value;
}

async function register(subscription: PushSubscription, settings: AlertSettings, days: string[]) {
  const { target, kind, minutes, changes, due } = settings;
  const deadlines = due ? days : [];
  await request("/api/push/subscribe", {
    method: "POST",
    body: JSON.stringify({ subscription, token: token(), kind, target, preferences: { changes, minutes, deadlines, evening: !!settings.evening, subgroup: settings.subgroup, quiet: settings.quiet } }),
  });
  localStorage.setItem(SETTINGS, JSON.stringify(settings));
  localStorage.setItem(DATES, JSON.stringify(deadlines));
  window.dispatchEvent(new Event(SETTINGS));
}

let queue = Promise.resolve();
function enqueue(work: () => Promise<void>) {
  const run = () => navigator.locks ? navigator.locks.request(SETTINGS, work) : work();
  queue = queue.then(run, run);
  return queue;
}

export async function enableAlerts(
  service: NonNullable<Awaited<ReturnType<typeof checkPush>>>, settings: AlertSettings, days: string[]
) {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Дозвольте сповіщення у браузері.");
  return enqueue(async () => {
    const manager = service.registration.pushManager;
    const existing = await manager.getSubscription();
    const sub = existing ?? await manager.subscribe({ userVisibleOnly: true, applicationServerKey: service.key });
    try {
      await register(sub, settings, days);
    } catch (err) {
      if (!existing) await sub.unsubscribe();
      throw err;
    }
  });
}

export async function enableLocalAlerts(settings: AlertSettings) {
  if (!canNotifyLocally() || await Notification.requestPermission() !== "granted") {
    throw new Error("Дозвольте сповіщення у браузері.");
  }
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active || !registration.showNotification) throw new Error("Немає активного застосунку");
  return enqueue(async () => {
    const previous = readAlerts();
    if (previous && !previous.local) throw new Error("Спочатку вимкніть підписку на сервері.");
    localStorage.setItem(SETTINGS, JSON.stringify({ ...settings, local: true }));
    window.dispatchEvent(new Event(SETTINGS));
  });
}

export async function testAlert() {
  const saved = readAlerts();
  const device = localStorage.getItem(TOKEN);
  if (!saved || saved.local || !device || Notification.permission !== "granted") {
    throw new Error("Спочатку дозвольте та збережіть фонові сповіщення.");
  }
  await request("/api/push/test", { method: "POST", body: JSON.stringify({ token: device }) });
}

export function disableAlerts() {
  return enqueue(async () => {
    const local = readAlerts()?.local;
    if (!local) await request("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ token: token() }) });
    localStorage.removeItem(SETTINGS);
    localStorage.removeItem(DATES);
    window.dispatchEvent(new Event(SETTINGS));
    if (local) return;
    const registration = await navigator.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  });
}

export function refreshDeadlines(kind: AlertSettings["kind"], target: number, days: string[]) {
  return enqueue(async () => {
    const saved = readAlerts();
    if (!saved?.due || saved.local || saved.kind !== kind || saved.target !== target) return;
    if (JSON.stringify(days) === localStorage.getItem(DATES)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) await register(subscription, saved, days);
  });
}
