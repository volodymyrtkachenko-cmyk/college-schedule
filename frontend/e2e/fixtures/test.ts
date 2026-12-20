import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import { FIXED_NOW, GROUPS } from "./data";

type Allow = RegExp | string;

interface ConsoleGuard {
  /** Дозволити очікувані помилки консолі (наприклад, від навмисних моків). */
  allowConsole(pattern: Allow): void;
  /** Дозволити очікувані HTTP-відповіді 4xx/5xx або збої запитів за URL. */
  allowHttp(pattern: Allow): void;
  /** Зібрані проблеми на поточний момент. */
  problems(): string[];
}

interface Fixtures {
  guard: ConsoleGuard;
  /** Детермінований час (середа 23.12.2026 09:30, Київ). */
  frozenClock: void;
}

const matches = (value: string, patterns: Allow[]) =>
  patterns.some((p) => (typeof p === "string" ? value.includes(p) : p.test(value)));

// Шум, що не пов'язаний із застосунком (скасовані prefetch-запити Next.js тощо).
const IGNORED_FAILURES: Allow[] = [/net::ERR_ABORTED/, /NS_BINDING_ABORTED/];

// Артефакт тестового середовища: serviceWorkers:"block" змушує navigator.serviceWorker.register()
// повертати undefined, і workbox-window (next-pwa) падає на registration.waiting. У справжньому браузері цього немає.
const IGNORED_PAGE_ERRORS: Allow[] = [/Cannot read properties of undefined \(reading 'waiting'\)/];

export const test = base.extend<Fixtures>({
  frozenClock: [
    async ({ page }, use) => {
      await page.clock.install({ time: FIXED_NOW });
      await use();
    },
    { auto: true },
  ],

  guard: [
    async ({ page }, use, testInfo: TestInfo) => {
      const consoleAllow: Allow[] = [];
      const httpAllow: Allow[] = [];
      const found: string[] = [];

      page.on("console", (msg) => {
        if (msg.type() !== "error") return;
        const text = `${msg.text()} @ ${msg.location().url ?? ""}`;
        if (matches(text, consoleAllow)) return;
        // Браузер дублює кожну HTTP-помилку в консоль; самі відповіді перевіряємо нижче.
        if (/Failed to load resource/.test(text) && matches(msg.location().url ?? "", httpAllow)) return;
        found.push(`console.error: ${text}`);
      });
      page.on("pageerror", (err) => {
        const text = `${err.name}: ${err.message}`;
        if (!matches(text, consoleAllow) && !matches(text, IGNORED_PAGE_ERRORS)) found.push(`pageerror: ${text}`);
      });
      page.on("response", (res) => {
        const status = res.status();
        if (status < 400) return;
        const url = res.url();
        if (matches(url, httpAllow)) return;
        found.push(`http ${status}: ${res.request().method()} ${url}`);
      });
      page.on("requestfailed", (req) => {
        const failure = req.failure()?.errorText ?? "unknown";
        if (matches(failure, IGNORED_FAILURES) || matches(req.url(), httpAllow)) return;
        found.push(`request failed (${failure}): ${req.method()} ${req.url()}`);
      });

      await use({
        allowConsole: (p) => consoleAllow.push(p),
        allowHttp: (p) => httpAllow.push(p),
        problems: () => [...found],
      });

      // Діагностика для CI: при падінні друкуємо URL і ARIA-знімок сторінки (артефакти можуть бути недоступні).
      if (testInfo.status !== testInfo.expectedStatus && !page.isClosed()) {
        try {
          const snapshot = await page.locator("body").ariaSnapshot({ timeout: 3_000 });
          console.log(`\n[diag] ${testInfo.project.name} › ${testInfo.title}\n[diag] url: ${page.url()}\n${snapshot.slice(0, 7000)}\n[diag-end]`);
        } catch {
          console.log(`[diag] ${testInfo.title}: не вдалося зняти ARIA-знімок`);
        }
      }

      if (found.length > 0) {
        await testInfo.attach("console-and-network-problems", {
          body: found.join("\n"),
          contentType: "text/plain",
        });
      }
      expect(found, "Неочікувані помилки консолі або мережі").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export const isMobileLayout = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024;

/** Зберегти «домашню» групу так, як це робить онбординг. */
export async function seedHomeGroup(page: Page, groupId: number = GROUPS.g85.id) {
  await page.addInitScript((gid) => {
    if (sessionStorage.getItem("e2e:seeded")) return;
    sessionStorage.setItem("e2e:seeded", "1");
    localStorage.setItem("schedule:groupId", String(gid));
    localStorage.setItem("schedule:mode", "student");
    localStorage.setItem("schedule:setupComplete", "1");
  }, groupId);
}
