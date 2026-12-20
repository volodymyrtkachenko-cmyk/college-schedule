"use client";

import { useEffect, useState } from "react";
import { isStaleChunkError, mayReloadForStaleChunk } from "../lib/pwa";

const interval = 60 * 60 * 1000;

export function AppUpdate() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    let previous = workers.controller;
    let last = 0;
    let pending = false;
    let disposed = false;
    const change = () => {
      if (previous && workers.controller && previous !== workers.controller) setAvailable(true);
      previous = workers.controller;
    };
    const check = async () => {
      if (pending || document.hidden || !navigator.onLine || Date.now() - last < interval) return;
      pending = true;
      try {
        const registration = await workers.getRegistration();
        if (!disposed && registration?.active && !registration.installing && !registration.waiting) {
          await registration.update();
          last = Date.now();
        }
      } catch { /* A failed check leaves the current offline copy usable. */ }
      finally { pending = false; }
    };
    // After a deploy an old tab may request a chunk that no longer exists: reload once to the
    // new build. If it happens again within a minute, offer the reload instead of looping.
    const RELOAD_KEY = "app:stale-chunk-reload-at";
    const recover = (reason: unknown) => {
      if (!isStaleChunkError(reason) || !navigator.onLine) return;
      let lastReload: number | null = null;
      try { lastReload = Number(sessionStorage.getItem(RELOAD_KEY)) || null; } catch { /* private mode */ }
      if (!mayReloadForStaleChunk(lastReload, Date.now())) {
        setAvailable(true);
        return;
      }
      try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())); } catch { /* private mode */ }
      window.location.reload();
    };
    const onError = (event: ErrorEvent) => recover(event.error ?? event.message);
    const onRejection = (event: PromiseRejectionEvent) => recover(event.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    // Navigation already checks for updates. Check again in long-lived tabs.
    last = Date.now();
    const timer = window.setInterval(check, interval);
    workers.addEventListener("controllerchange",change);
    document.addEventListener("visibilitychange",check);
    window.addEventListener("online",check);
    return () => {
      disposed = true;
      clearInterval(timer);
      workers.removeEventListener("controllerchange",change);
      document.removeEventListener("visibilitychange",check);
      window.removeEventListener("online",check);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  if (!available) return null;
  return <div role="status" className="fixed z-50 bottom-[calc(5rem+env(safe-area-inset-bottom))] lg:bottom-5 left-3 right-3 sm:left-auto sm:right-5 flex items-center flex-wrap gap-2 rounded-2xl border border-sys-border bg-sys-card shadow-lg text-sm text-sys-text-primary px-4 py-2">
    <span className="font-medium">Нова версія готова</span>
    <button type="button" className="min-h-11 px-2 text-sys-accent font-semibold"
      onClick={() => window.location.reload()}>Оновити</button>
    <button type="button" className="min-h-11 px-2 text-sys-text-secondary"
      onClick={() => setAvailable(false)}>Пізніше</button>
  </div>;
}
