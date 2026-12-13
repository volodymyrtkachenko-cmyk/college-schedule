import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ScheduleResponse } from "../../lib/api";
import { readStoredItem } from "../../lib/browserStorage";
import { hiddenIds, visibleDay } from "../../lib/schedule/visibility";
import { useToast } from "../ToastProvider";

const changed = "schedule:visibility";
function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(changed, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(changed, callback);
  };
}

export function useLessonVisibility(mode: string, target: number | null, week: ScheduleResponse[]) {
  const key = ["schedule:hidden:v1",readStoredItem("schedule:classroom_google_user_id") || "guest",mode,target].join(":");
  const raw = useSyncExternalStore(subscribe, () => readStoredItem(key), () => null);
  const {showToast} = useToast();
  const change = useCallback((id?: string) => {
    try {
      const ids = hiddenIds(localStorage.getItem(key));
      if (!id) localStorage.removeItem(key);
      else {
        if (ids.has(id)) ids.delete(id);
        else if (id.length <= 800) ids.add(id);
        else throw new Error();
        localStorage.setItem(key, JSON.stringify(Array.from(ids).slice(-300)));
      }
      window.dispatchEvent(new Event(changed));
    } catch { showToast("Браузер не зберіг видимість пар.", "error"); }
  }, [key, showToast]);
  return useMemo(() => {
    const ids = hiddenIds(raw);
    const visible = ids.size ? week.map(day => visibleDay(day, ids)) : week;
    return { ids, change, visible };
  }, [raw, week, change]);
}
export type Visibility = ReturnType<typeof useLessonVisibility>;
