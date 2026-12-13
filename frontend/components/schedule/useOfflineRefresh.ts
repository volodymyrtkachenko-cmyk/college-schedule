import { useEffect } from "react";
import { readStoredItem } from "../../lib/browserStorage";

export const autoKey = "schedule:offline-auto:v1";

export function useOfflineRefresh() {
  useEffect(() => {
    let timer: number | undefined;
    let active: AbortController | undefined;
    let disposed = false;
    const schedule = () => {
      window.clearTimeout(timer);
      const connection = (navigator as Navigator & {connection?: {saveData?: boolean; effectiveType?: string}}).connection;
      if (document.hidden || !navigator.onLine || connection?.saveData || connection?.effectiveType?.includes("2g")
          || !readStoredItem(autoKey)) {
        active?.abort();
        return;
      }
      timer = window.setTimeout(run, 4500);
    };
    const run = async () => {
      if (active || disposed || document.hidden || !navigator.onLine) return;
      active = new AbortController();
      try {
        const { refreshOffline } = await import("../../lib/schedule/offline");
        await refreshOffline(active.signal);
      } catch { /* Retry on a later visit, without interrupting the schedule. */ }
      finally {
        active = undefined;
        if (!disposed && !document.hidden && readStoredItem(autoKey)) timer = window.setTimeout(schedule, 3600000);
      }
    };
    const storage = (event: StorageEvent) => { if (event.key === autoKey || event.key === null) schedule(); };
    schedule();
    window.addEventListener("storage", storage);
    window.addEventListener("online", schedule);
    window.addEventListener(autoKey, schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      active?.abort();
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", schedule);
      window.removeEventListener(autoKey, schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, []);
}
