/**
 * Глобальний прапорець «зараз показано сторінку 404».
 *
 * BottomNav будує посилання «Розклад/ДЗ/Налаштування» від поточного шляху
 * (`/group/[code]`). Для неіснуючої групи це давало петлю: кнопка «Розклад»
 * знову вела на ту саму 404. Сторінка not-found вмикає прапорець, і навігація
 * повертається до головної.
 *
 * Без React-імпортів, щоб логіку можна було тестувати через node --test.
 */
type Listener = () => void;

let notFound = false;
const listeners = new Set<Listener>();

export function setNotFoundActive(value: boolean): void {
  if (notFound === value) return;
  notFound = value;
  listeners.forEach((listener) => listener());
}

export function isNotFoundActive(): boolean {
  return notFound;
}

export function subscribeNotFound(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
