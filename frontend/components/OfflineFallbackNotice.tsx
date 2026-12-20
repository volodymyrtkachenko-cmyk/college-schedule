"use client";

import { useEffect, useState } from "react";
import { WifiOffIcon } from "./ui/Icons";

function hasSavedSchedule(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith("schedule:week:") || key.startsWith("schedule:today:")) && localStorage.getItem(key)) {
        return true;
      }
    }
  } catch {
    // Storage blocked (private mode): nothing saved on this device.
  }
  return false;
}

/**
 * Shown on the service-worker fallback page (/~offline) when there is no network and this
 * device has never saved a timetable, so the schedule screen below would only show an error.
 * With a saved timetable the regular screen and its "Ви офлайн" strip take over.
 */
export function OfflineFallbackNotice() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const update = () => setVisible(!navigator.onLine && !hasSavedSchedule());
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!visible) return null;

  return (
    <section
      role="status"
      aria-live="polite"
      className="mx-auto mt-6 flex max-w-xl flex-col items-center gap-3 rounded-2xl border border-sys-border bg-sys-card px-5 py-6 text-center text-sys-text-primary shadow-sm"
    >
      <WifiOffIcon className="size-8 text-sys-text-secondary" />
      <h1 className="text-lg font-semibold">Немає з’єднання з інтернетом</h1>
      <p className="text-sm text-sys-text-secondary">
        На цьому пристрої ще немає збереженого розкладу. Коли з’явиться мережа, відкрийте свою групу
        або викладача: розклад на цей і наступний тиждень збережеться для перегляду без інтернету.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="min-h-11 rounded-xl px-4 font-semibold text-sys-accent hover:underline"
      >
        Спробувати ще раз
      </button>
    </section>
  );
}
