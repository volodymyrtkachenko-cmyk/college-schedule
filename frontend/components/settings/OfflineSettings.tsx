"use client";

import { useEffect, useRef, useState } from "react";
import { autoKey } from "../schedule/useOfflineRefresh";
import { readStoredItem } from "../../lib/browserStorage";
import { offlineTargets, offlineWeeks, savedTime, savePublicWeek } from "../../lib/schedule/offline";

const stamp = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function OfflineSettings() {
  const [include, setInclude] = useState(true);
  const [auto, setAuto] = useState(false);
  function configure(enabled: boolean, favorites: boolean) {
    try {
      if (enabled) localStorage.setItem(autoKey, favorites ? "all" : "main");
      else localStorage.removeItem(autoKey);
      setAuto(enabled);
      window.dispatchEvent(new Event(autoKey));
    } catch { setProgress("Налаштування не збережено. Перевірте доступ до сховища браузера."); }
  }
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState("");
  const [mounted, setMounted] = useState(false);
  const request = useRef<AbortController | null>(null);
  const owners = mounted ? offlineTargets(include) : [];
  const starts = offlineWeeks();
  const times = owners.flatMap(owner => starts.map(start => savedTime(owner, start))).filter((n): n is number => n !== null);
  const total = owners.length * starts.length;
  useEffect(() => {
    setMounted(true);
    const previous = readStoredItem(autoKey);
    setAuto(Boolean(previous));
    setInclude(previous !== "main");
    return () => request.current?.abort();
  }, []);

  async function save() {
    if (request.current || !total) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    let saved = 0;
    let processed = 0;
    let storageError = false;
    try {
      setProgress("Готуємо розклади…");
      // Load the chooser and week view now so they work on first use without connectivity.
      await Promise.all([import("../schedule/ContextSelectionModal"), import("../ScheduleWeekGrid")]);
      for (const owner of owners) {
        for (const start of starts) {
          if (controller.signal.aborted) return;
          try {
            await savePublicWeek(owner, start, controller.signal);
            saved++;
          } catch (error) {
            if (error instanceof Error && error.message === "storage") storageError = true;
          }
          setProgress("Перевірено " + ++processed + " із " + total);
        }
      }
      setProgress("Оновлено " + saved + " із " + total + (saved === total ? ". Готово до перегляду офлайн." :
        storageError ? ". Перевірте вільне місце у браузері." : ". Перевірте інтернет і повторіть спробу."));
    } catch {
      setProgress("Не вдалося завантажити інтерфейс. Перевірте підключення.");
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  async function update() {
    setVersion("Перевіряємо…");
    try {
      const worker = await navigator.serviceWorker?.getRegistration();
      if (!worker || !navigator.onLine) throw new Error();
      await worker.update();
      setVersion(worker.installing || worker.waiting ? "Оновлення встановлюється. Відкрийте сайт повторно." :
        "Перевірку завершено. Нових версій для встановлення немає.");
    } catch { setVersion("Перевірка недоступна. Спробуйте пізніше."); }
  }

  return (
    <section className="space-y-3 rounded-2xl border border-sys-border bg-sys-card p-4 text-sm shadow-xs sm:p-5">
      <h2 className="font-bold">Розклад без інтернету</h2>
      <p className="text-xs leading-relaxed text-sys-text-secondary">
        Два навчальні тижні з {starts[0].slice(5).split("-").reverse().join(".")} · лише публічні дані пар без нотаток і посилань.
      </p>
      <label className="flex min-h-10 items-center gap-3">
        <input type="checkbox" className="size-5" checked={include} disabled={busy}
          onChange={e => { setInclude(e.target.checked); setProgress(""); if (auto) configure(true, e.target.checked); }} />
        Також зберегти обране
      </label>
      <label className="flex min-h-10 items-center gap-3">
        <input type="checkbox" className="size-5 shrink-0" checked={auto} disabled={busy || !total}
          onChange={e => configure(e.target.checked, include)} />
        Оновлювати автоматично
      </label>
      <p className="text-xs leading-relaxed text-sys-text-secondary">Під час відкриття розкладу та щогодини у видимій вкладці. За повільного з’єднання або економії трафіку автооновлення призупиняється.</p>
      {mounted && <p className="text-xs text-sys-text-secondary">
        {total ? "Збережено тижнів · " + times.length + " із " + total : "Спочатку виберіть основний розклад."}
        {!!times.length && " · Останнє оновлення " + stamp.format(Math.max(...times))}
      </p>}
      <button type="button" disabled={!total || busy} onClick={save}
        className="min-h-11 rounded-xl bg-sys-accentSolid px-4 font-semibold text-sys-onAccent disabled:opacity-50">
        {busy ? "Зберігаємо…" : "Зберегти на пристрої"}
      </button>
      <p role="status" className="text-xs empty:hidden">{progress}</p>
      <div className="border-t border-sys-border pt-1">
        <button type="button" className="min-h-11 text-sm font-semibold text-sys-accent" onClick={update}>
          Перевірити оновлення застосунку
        </button>
        <p role="status" className="text-xs empty:hidden">{version}</p>
      </div>
    </section>
  );
}
