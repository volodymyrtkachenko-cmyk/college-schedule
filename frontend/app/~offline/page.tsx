import HomePage from "../page";

export default function OfflinePage() {
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        className="mx-auto max-w-4xl px-4 pt-3 sm:px-6"
      >
        <div className="rounded-xl border border-sys-status-warnBg/40 bg-sys-status-warnBg/15 px-3.5 py-2 text-xs font-medium text-sys-status-warnText">
          Ви офлайн. Для некешованих сторінок показано останній збережений розклад.
        </div>
      </div>
      <HomePage />
    </>
  );
}
