// Helpers for the installed app (PWA): stale-chunk recovery and install-banner timing.

/**
 * After a deploy an open tab can ask for a JS chunk of the previous build that no longer
 * exists. Browsers word that failure differently; all of them mean "reload to get the new build".
 */
export function isStaleChunkError(reason: unknown): boolean {
  if (!reason) return false;
  const name = typeof reason === "object" && reason !== null ? String((reason as { name?: unknown }).name ?? "") : "";
  const message =
    typeof reason === "string"
      ? reason
      : typeof reason === "object" && reason !== null
        ? String((reason as { message?: unknown }).message ?? "")
        : "";
  return (
    name === "ChunkLoadError" ||
    /Loading (?:CSS )?chunk [\w-]+ failed/i.test(message) ||
    /Failed to fetch dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /error loading dynamically imported module/i.test(message)
  );
}

/** Reload at most once a minute, so a genuinely broken deploy cannot cause a reload loop. */
export function mayReloadForStaleChunk(lastReloadAt: number | null, now: number): boolean {
  return !lastReloadAt || !Number.isFinite(lastReloadAt) || now - lastReloadAt > 60_000;
}

export const INSTALL_DISMISS_KEY = "pwa_install_prompt_dismissed";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The install banner comes back after a while instead of never: 30 days after "×",
 * 14 days after cancelling the system dialog. Older builds stored "true" (= never again):
 * that is treated as a dismissal at an unknown time, i.e. now, so the banner stays quiet.
 */
export function installBannerHiddenUntil(stored: string | null, now: number): number {
  if (!stored) return 0;
  if (stored === "true") return now + 30 * DAY_MS;
  const parsed = JSON.parse(stored) as { at?: number; days?: number };
  if (typeof parsed?.at !== "number" || typeof parsed?.days !== "number") return 0;
  return parsed.at + parsed.days * DAY_MS;
}

export function installDismissal(days: number, now: number): string {
  return JSON.stringify({ at: now, days });
}
