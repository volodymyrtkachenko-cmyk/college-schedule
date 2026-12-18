"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, invalidateDirectoryCache, ImportStatusResponse } from "../../lib/api";
import { invalidateScheduleCache } from "../../lib/hooks";
import { PublicationHistory } from "./PublicationHistory";
import { PageHeader } from "./PageHeader";

const POLL_INTERVAL_MS = 2000;
const MAX_POLL_ATTEMPTS = 90;
const RUNNING_STALE_MS = 180_000;

function isRunningFresh(lastCheck: ImportStatusResponse["last_check"] | undefined): boolean {
  if (!lastCheck || lastCheck.status !== "running") return false;
  const ts = lastCheck.started_at || lastCheck.checked_at;
  if (!ts) return false;
  const parsed = Date.parse(ts);
  if (Number.isNaN(parsed)) return false;
  return Date.now() - parsed < RUNNING_STALE_MS;
}

export function ImportPanel() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "importing" | "unchanged" | "success">("idle");
  const [importStatus, setImportStatus] = useState<ImportStatusResponse | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [lastSummary, setLastSummary] = useState<{
    changesCount: number;
    substitutionsCount?: number;
    cancelledCount?: number;
    groupsFailed?: number;
  } | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await api.importer.getStatus();
      if (!mountedRef.current) return null;
      setImportStatus(res);
      return res;
    } catch (e) {
      console.error("Failed to load import status", e);
      return null;
    }
  }, []);

  const pollRun = useCallback(
    (runId: string | null, startedAtMs: number, attempt: number = 0) => {
      stopPolling();
      if (!mountedRef.current) return;
      if (attempt >= MAX_POLL_ATTEMPTS) {
        setLoading(false);
        setStatus("idle");
        setError("Синхронізація триває занадто довго. Оновіть сторінку за хвилину.");
        return;
      }

      pollTimerRef.current = window.setTimeout(async () => {
        if (!mountedRef.current) return;
        const st = await loadStatus();
        if (!mountedRef.current) return;

        const lc = st?.last_check;
        const matchesRun = Boolean(
          lc &&
            lc.status !== "running" &&
            ((runId && lc.run_id === runId) ||
              (!Number.isNaN(Date.parse(lc.checked_at)) &&
                Date.parse(lc.checked_at) >= startedAtMs - 2000)),
        );

        if (lc && matchesRun) {
          setLoading(false);
          if (lc.status === "published") {
            invalidateScheduleCache();
            invalidateDirectoryCache();
            setLastSummary({
              changesCount: lc.changes_count ?? 0,
              substitutionsCount: lc.substitutions_count,
              cancelledCount: lc.cancelled_count,
              groupsFailed: lc.groups_failed,
            });
            setHistoryKey((k) => k + 1);
            setStatus("success");
            return;
          }
          if (lc.status === "unchanged") {
            setStatus("unchanged");
            return;
          }
          if (lc.status === "error") {
            setError(lc.error_message || "Помилка синхронізації з kre.dp.ua.");
            setStatus("idle");
            return;
          }
        }

        pollRun(runId, startedAtMs, attempt + 1);
      }, POLL_INTERVAL_MS);
    },
    [loadStatus, stopPolling],
  );

  useEffect(() => {
    mountedRef.current = true;
    void (async () => {
      const st = await loadStatus();
      if (!mountedRef.current || !st) return;
      if (isRunningFresh(st.last_check)) {
        setLoading(true);
        setStatus("importing");
        const startedMs = Date.parse(st.last_check!.started_at || st.last_check!.checked_at) || Date.now();
        pollRun(st.last_check?.run_id ?? null, startedMs, 0);
      }
    })();

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible" && pollTimerRef.current === null) {
        void loadStatus();
      }
    }, 45000);
    const onFocus = () => {
      if (document.visibilityState === "visible" && pollTimerRef.current === null) {
        void loadStatus();
      }
    };
    window.addEventListener("focus", onFocus);

    return () => {
      mountedRef.current = false;
      stopPolling();
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [loadStatus, pollRun, stopPolling]);

  const handleImport = async () => {
    stopPolling();
    setLoading(true);
    setError(null);
    setLastSummary(null);
    setStatus("importing");
    const startedAtMs = Date.now();

    try {
      const session = await api.auth.ensureAuthenticated();
      const res = await api.importer.importData(session.access_token, 2, true);
      if (!mountedRef.current) return;

      if (res.meta?.auto_published) {
        invalidateScheduleCache();
        invalidateDirectoryCache();
        setLastSummary({
          changesCount:
            (res.report?.substitutions?.length ?? 0) + (res.report?.cancelled?.length ?? 0),
          substitutionsCount: res.report?.substitutions?.length ?? 0,
          cancelledCount: res.report?.cancelled?.length ?? 0,
          groupsFailed: res.groups_failed,
        });
        setHistoryKey((k) => k + 1);
        setLoading(false);
        setStatus("success");
        await loadStatus();
        return;
      }

      if (res.meta?.unchanged) {
        setLoading(false);
        setStatus("unchanged");
        await loadStatus();
        return;
      }

      const runId = res.run_id ?? res.meta?.run_id ?? null;
      pollRun(runId, startedAtMs, 0);
    } catch (err: any) {
      if (!mountedRef.current) return;
      setError(err?.message || "Помилка з'єднання з сервером.");
      setLoading(false);
      setStatus("idle");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="СИНХРОНІЗАЦІЯ"
        title="Імпорт розкладу"
        description="Пряма синхронізація поточного та наступного тижня з kre.dp.ua (1-в-1) та історія публікацій"
      />

      <div className="bg-sys-card rounded-xl p-4 sm:p-6 border border-sys-border">
        <div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-lg font-bold text-sys-text-primary">Синхронізація з kre.dp.ua</h2>
              {importStatus?.last_publication && (
                <div className="mt-1.5 text-xs text-sys-text-secondary flex items-start gap-2">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]" />
                  <span className="leading-relaxed">
                    Остання публікація:{" "}
                    <strong className="text-sys-text-primary">{importStatus.last_publication.source}</strong>,{" "}
                    {new Date(importStatus.last_publication.timestamp).toLocaleString("uk-UA")},{" "}
                    <strong className="text-sys-text-primary">
                      {importStatus.last_publication.changes_count} змін
                    </strong>
                  </span>
                </div>
              )}
              {importStatus?.last_check && (
                <div className="mt-1 text-xs text-sys-text-secondary flex items-start gap-2">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.5)]" />
                  <span className="leading-relaxed">
                    Остання перевірка сайту:{" "}
                    <strong className="text-sys-text-primary">{importStatus.last_check.source}</strong>,{" "}
                    {new Date(importStatus.last_check.checked_at).toLocaleString("uk-UA")} —{" "}
                    <strong className="text-sys-text-primary">
                      {importStatus.last_check.status === "running"
                        ? "синхронізація триває..."
                        : importStatus.last_check.status === "unchanged"
                        ? "змін не виявлено"
                        : importStatus.last_check.status === "published"
                        ? `опубліковано (${importStatus.last_check.changes_count} змін)`
                        : importStatus.last_check.status === "error"
                        ? `помилка зв'язку з сайтом коледжу (${importStatus.last_check.error_message || "таймаут"})`
                        : `оновлено (${importStatus.last_check.changes_count} змін)`}
                    </strong>
                  </span>
                </div>
              )}
            </div>
          </div>

          {error && (
            <div className="mb-4 bg-red-500/10 border border-red-500/30 text-rose-700 dark:text-rose-300 p-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          {status === "importing" && (
            <div className="animate-in fade-in py-10 text-center rounded-2xl border border-sys-accent/20 bg-sys-accent/5">
              <svg
                className="mx-auto mb-4 h-8 w-8 animate-spin text-sys-accent"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              <h3 className="text-xl font-bold text-sys-text-primary mb-2">Синхронізуємо розклад з kre.dp.ua</h3>
              <p className="text-sm text-sys-text-secondary max-w-md mx-auto">
                Завантажуємо поточний та наступний тиждень для всіх груп і одразу публікуємо точний збіг із сайтом коледжу.
              </p>
            </div>
          )}

          {status === "idle" && (
            <div>
              <p className="text-sys-text-secondary text-sm mb-6 max-w-xl">
                Повністю дзеркалить розклад із сайту kre.dp.ua на поточний і наступний тижні — без додаткових перевірок і підтверджень. Будь-яку публікацію можна відкотити в історії нижче.
              </p>
              <button
                type="button"
                onClick={() => void handleImport()}
                disabled={loading}
                className="bg-sys-accent text-white font-semibold shadow-xs py-2.5 px-6 rounded-lg disabled:opacity-50 flex items-center gap-2 hover:opacity-95 active:scale-98 transition-[opacity,transform]"
              >
                {loading ? (
                  <>
                    <svg className="animate-spin -ml-1 mr-2 h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      />
                    </svg>
                    Синхронізуємо...
                  </>
                ) : (
                  "Синхронізувати з kre.dp.ua"
                )}
              </button>
            </div>
          )}

          {status === "unchanged" && (
            <div className="animate-in fade-in text-center py-10 bg-sys-card/60 border border-sys-border rounded-2xl">
              <div className="w-16 h-16 bg-sys-accent/10 text-sys-accent rounded-full flex items-center justify-center mx-auto mb-4">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 6L9 17l-5-5" />
                </svg>
              </div>
              <h3 className="text-2xl font-bold text-sys-text-primary mb-2">Змін не знайдено</h3>
              <p className="text-sys-text-secondary max-w-md mx-auto mb-6">
                Розклад на kre.dp.ua вже відповідає поточному розкладу.
              </p>
              <button
                type="button"
                onClick={() => setStatus("idle")}
                className="bg-sys-card border border-sys-border px-6 py-2 rounded-lg text-sm font-semibold text-sys-text-primary hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
              >
                Зрозуміло
              </button>
            </div>
          )}

          {status === "success" && (
            <div className="animate-in zoom-in-95 fade-in text-center py-10 bg-emerald-500/5 border border-emerald-500/20 rounded-2xl">
              <div className="w-16 h-16 bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                  <polyline points="22 4 12 14.01 9 11.01" />
                </svg>
              </div>
              <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-300 mb-2">
                Розклад синхронізовано!
              </h3>
              <p className="text-emerald-700/80 dark:text-emerald-400/80 max-w-md mx-auto mb-6 text-sm">
                Усі зміни з kre.dp.ua опубліковано напряму.
              </p>

              {lastSummary && (
                <div className="flex flex-wrap justify-center gap-4 mb-6 text-left">
                  <div className="bg-sys-card px-4 py-3 rounded-lg border border-sys-border">
                    <div className="text-xs text-sys-text-secondary font-bold uppercase mb-1">Загалом змін</div>
                    <div className="text-xl text-sys-text-primary font-black">{lastSummary.changesCount}</div>
                  </div>
                  {typeof lastSummary.substitutionsCount === "number" && (
                    <div className="bg-sys-card px-4 py-3 rounded-lg border border-sys-border">
                      <div className="text-xs text-sys-text-secondary font-bold uppercase mb-1">Заміни / перестановки</div>
                      <div className="text-xl text-sys-text-primary font-black">{lastSummary.substitutionsCount}</div>
                    </div>
                  )}
                  {typeof lastSummary.cancelledCount === "number" && lastSummary.cancelledCount > 0 && (
                    <div className="bg-sys-card px-4 py-3 rounded-lg border border-sys-border">
                      <div className="text-xs text-sys-text-secondary font-bold uppercase mb-1">Скасовано</div>
                      <div className="text-xl text-sys-text-primary font-black">{lastSummary.cancelledCount}</div>
                    </div>
                  )}
                </div>
              )}

              {lastSummary && typeof lastSummary.groupsFailed === "number" && lastSummary.groupsFailed > 0 && (
                <p className="text-xs text-amber-700 dark:text-amber-300 mb-4">
                  Не вдалося завантажити {lastSummary.groupsFailed} груп(и) — їхній розклад залишено без змін.
                </p>
              )}

              <button
                type="button"
                onClick={() => setStatus("idle")}
                className="bg-sys-card border border-sys-border px-6 py-2 rounded-lg text-sm font-semibold text-sys-text-primary hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
              >
                Готово
              </button>
            </div>
          )}
        </div>
      </div>

      {status !== "importing" && <PublicationHistory key={historyKey} />}
    </div>
  );
}
