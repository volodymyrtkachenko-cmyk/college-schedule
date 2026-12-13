const sections = [
  {
    title: "Розклад",
    links: [
      { id: "schedule", title: "Сітка розкладу", keywords: "редактор заміни накладки" },
      { id: "history", title: "Історія редагувань", keywords: "відновити зміни журнал" },
      { id: "versions", title: "Версії та семестри", keywords: "семестр" },
      { id: "learning-mode", title: "Режим навчання", keywords: "онлайн очно дистанційно" },
      { id: "periods", title: "Графік процесу", keywords: "практики канікули сесії" },
    ],
  },
  {
    title: "Автоматизація",
    links: [
      { id: "curriculum", title: "Навантаження", keywords: "години програма" },
      { id: "constraints", title: "Обмеження викладачів", keywords: "побажання" },
      { id: "generator", title: "Генерація розкладу", keywords: "генератор" },
      { id: "system", title: "Стан системи", keywords: "сповіщення сервер синхронізація" },
      { id: "import", title: "Імпорт з КРЕ", keywords: "чернетки перевірка" },
    ],
  },
  {
    title: "Довідники",
    links: [
      { id: "groups", title: "Групи", keywords: "студенти" },
      { id: "teachers", title: "Викладачі", keywords: "педагоги" },
      { id: "subjects", title: "Предмети", keywords: "дисципліни" },
      { id: "faculties", title: "Спеціальності", keywords: "відділення" },
      { id: "users", title: "Користувачі", keywords: "доступ ролі" },
    ],
  },
] as const;

export type AdminDestination = typeof sections[number]["links"][number]["id"];

export function adminNavigation(role: string | undefined, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return sections.map(section => ({
    title: section.title,
    links: section.links.filter(item => {
      if (role !== "admin" && item.id !== "schedule" && !(role === "editor" && item.id === "groups")) return false;
      const text = [section.title, item.title, item.keywords].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    }),
  })).filter(section => section.links.length);
}
