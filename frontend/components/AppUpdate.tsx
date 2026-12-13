"use client";

import { useEffect, useState } from "react";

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
