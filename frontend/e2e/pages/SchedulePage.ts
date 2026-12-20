import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Page Object для публічного розкладу (/group/[code], /teacher/[slug]).
 * Приховує різницю між десктопом (≥1024px: тулбар + бічна панель)
 * та мобільним шаром (MobileChrome + смуга днів).
 */
export class SchedulePage {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  get isDesktop(): boolean {
    return (this.page.viewportSize()?.width ?? 1440) >= 1024;
  }

  async gotoGroup(name: string) {
    await this.page.goto(`/group/${encodeURIComponent(name)}`);
    await this.waitForSchedule();
  }

  /** Чекаємо, поки зникне скелетон і з'явиться хоча б одна картка пари. */
  async waitForSchedule() {
    await expect(this.page.getByRole("status", { name: "Завантаження розкладу" })).toHaveCount(0, { timeout: 20_000 });
    await expect(this.lessons.first()).toBeVisible({ timeout: 20_000 });
  }

  get main(): Locator {
    return this.page.locator("main#main-content");
  }

  get lessons(): Locator {
    return this.main.locator("article");
  }

  lessonTitle(subject: string): Locator {
    return this.main.getByRole("heading", { level: 3, name: subject, exact: true });
  }

  lessonCard(subject: string): Locator {
    return this.lessons.filter({ has: this.page.getByRole("heading", { level: 3, name: subject, exact: true }) });
  }

  get pickerTrigger(): Locator {
    return this.page.getByRole("button", { name: /змінити групу або викладача|Обрати групу або викладача/ });
  }

  get pickerDialog(): Locator {
    return this.page.getByRole("dialog", { name: "Оберіть групу або викладача" });
  }

  async openPicker() {
    await this.pickerTrigger.click();
    await expect(this.pickerDialog).toBeVisible();
  }

  async pickGroup(name: string) {
    await this.openPicker();
    await this.pickerDialog.getByRole("searchbox", { name: "Пошук групи" }).fill(name);
    await this.pickerDialog.getByRole("button", { name: new RegExp(`^${name}\\b`) }).first().click();
    await expect(this.pickerDialog).toBeHidden();
  }

  get viewToggle(): Locator {
    return this.page.getByRole("group", { name: "Режим відображення" });
  }

  async switchToWeek() {
    if (this.isDesktop) {
      await this.viewToggle.getByRole("button", { name: "Тиждень", exact: true }).click();
      await expect(this.viewToggle.getByRole("button", { name: "Тиждень", exact: true })).toHaveAttribute("aria-pressed", "true");
    } else {
      await this.page.getByRole("banner").getByRole("button", { name: "Тиждень", exact: true }).click();
    }
  }

  async switchToDay() {
    if (this.isDesktop) {
      await this.viewToggle.getByRole("button", { name: "День", exact: true }).click();
      await expect(this.viewToggle.getByRole("button", { name: "День", exact: true })).toHaveAttribute("aria-pressed", "true");
    } else {
      await this.page.getByRole("banner").getByRole("button", { name: "День", exact: true }).click();
    }
  }

  private async isWeekView(): Promise<boolean> {
    if (!this.isDesktop) return false;
    return (await this.viewToggle.getByRole("button", { name: "Тиждень", exact: true }).getAttribute("aria-pressed")) === "true";
  }

  /** Наступний тиждень. На десктопі в денному вигляді стрілки тулбару гортають дні, тому беремо кнопку бічної панелі. */
  async nextWeek() {
    if (!this.isDesktop) {
      await this.page.getByRole("button", { name: "Наступний тиждень", exact: true }).click();
    } else if (await this.isWeekView()) {
      await this.page.getByRole("button", { name: "Наступний період", exact: true }).click();
    } else {
      await this.page.getByRole("complementary").getByRole("button", { name: "Наступний →" }).click();
    }
  }

  /** Повернення на поточний (попередній) тиждень. */
  async backToCurrentWeek() {
    if (!this.isDesktop) {
      await this.page.getByRole("button", { name: "Попередній тиждень", exact: true }).click();
    } else if (await this.isWeekView()) {
      await this.page.getByRole("button", { name: "Попередній період", exact: true }).click();
    } else {
      await this.page.getByRole("complementary").getByRole("button", { name: "Цей тиждень" }).click();
    }
  }

  /** Обрати день у смузі днів (моб.) або в бічній панелі (десктоп). label — напр. «Пн 21». */
  async selectDay(label: string) {
    if (this.isDesktop) {
      await this.page.getByRole("complementary").getByRole("button", { name: new RegExp(`^${label}\\b`) }).click();
    } else {
      await this.page.getByRole("tablist", { name: "Дні тижня" }).getByRole("tab", { name: new RegExp(`^${label}\\b`) }).click();
    }
  }

  get weekTypeLabel(): Locator {
    return this.page.getByText(/^(чисельник|знаменник)$/i).first();
  }
}
