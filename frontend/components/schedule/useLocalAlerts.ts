"use client";

import { useEffect, useRef, useState } from "react";
import { formatKyivDateIso, getSyncedNow } from "../../lib/date";
import { completeWeek } from "../../lib/schedule/publicWeek";
import type { ScheduleResponse } from "../../lib/api";
import { readAlerts, SETTINGS } from "../../lib/schedule/deviceAlerts";
import type { ReviewedWeek } from "../../lib/schedule/weekChanges";

export function useLocalAlerts(
  kind: "group" | "teacher", target: number, week: ScheduleResponse[] | null, days: string[]
) {
  const [settings, setSettings] = useState(readAlerts);
  const baseline = useRef<{ key: string; slots: ReviewedWeek | null }>();
  const last = useRef({ key: "", sent: new Set<string>() });
  useEffect(() => {
    const refresh = (e: Event) => {
      if (e instanceof StorageEvent && e.key && e.key !== SETTINGS) return;
      setSettings(readAlerts());
    };
    window.addEventListener(SETTINGS, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(SETTINGS, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  useEffect(() => {
    if (!settings?.local || settings.target !== target || settings.kind !== kind || week?.length !== 5 ||
        !completeWeek(week, week[0].date) || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const key = [kind, target, week[0].date, settings.subgroup].join(":");

    let active = true;
    const tick = async () => {
      try {
        const [{ localMessages, localSlots }, registration] = await Promise.all([
          import("../../lib/schedule/localAlerts"), navigator.serviceWorker.getRegistration(),
        ]);
        if (!active || !registration?.active) return;
        if (baseline.current?.key !== key) baseline.current = { key, slots: localSlots(week, settings) };
        const notify = async () => {
          if (!active) return;
          const now = getSyncedNow();
          const id = [kind, target, formatKyivDateIso(now)].join(":");
          const storageKey = SETTINGS + ":sent";
          const sent = new Set(last.current.key === id ? last.current.sent : []);
          try {
            const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
            if (saved?.id === id && Array.isArray(saved.sent)) {
              saved.sent.forEach((value: string) => sent.add(value));
            }
          } catch { /* Keep an in-memory record if storage is unavailable. */ }
          const { slots, messages } = localMessages(settings, week, days, baseline.current?.slots ?? null, sent, now);
          if (messages.length) {
            await registration.showNotification("Розклад ДФКР", {
              tag: "dfkr-" + key, body: messages.slice(0, 5).join(". "), icon: "/icon-192.png", lang: "uk",
            });
            last.current = { key: id, sent };
            try { localStorage.setItem(storageKey, JSON.stringify({ id, sent: Array.from(sent) })); } catch {}
          }
          if (active) baseline.current = { key, slots };
        };
        if (navigator.locks) await navigator.locks.request(SETTINGS + ":sent", notify);
        else await notify();
      } catch { /* The browser may revoke permission while the page is open. */ }
    };
    void tick();
    const timer = window.setInterval(tick, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [kind, target, week, days, settings]);
}
