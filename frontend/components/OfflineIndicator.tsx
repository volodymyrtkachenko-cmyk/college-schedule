"use client";

import { useEffect, useState } from "react";
import { useOnlineStatus, invalidateScheduleCache } from "../lib/hooks";
import { WifiOffIcon } from "./ui/Icons";

export function OfflineIndicator({ estimated, canRetry }: { estimated: boolean; canRetry: boolean }) {
  const online = useOnlineStatus();
  const [offline, setOffline] = useState(false);

  // Short network changes (e.g. Wi-Fi to mobile) should not move the timetable.
  useEffect(() => {
    if (online) {
      setOffline(false);
      return;
    }
    const timer = window.setTimeout(() => setOffline(true), 3000);
    return () => window.clearTimeout(timer);
  }, [online]);

  if (!estimated && (online || !offline)) return null;

  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-2 border-b border-sys-border bg-sys-card px-4 py-2 text-center text-xs font-medium text-sys-text-secondary">
      {estimated ? (
        <span className="text-sys-status-warnText">Орієнтовний розклад з іншого тижня. Час і заміни можуть відрізнятися.</span>
      ) : (
        <>
          <WifiOffIcon className="size-4" />
          <span>Ви офлайн. Показано збережений розклад.</span>
        </>
      )}
      {estimated && online && canRetry && (
        <button type="button" onClick={() => invalidateScheduleCache()} className="px-2 py-1 font-semibold text-sys-accent hover:underline">
          Оновити
        </button>
      )}
    </div>
  );
}
