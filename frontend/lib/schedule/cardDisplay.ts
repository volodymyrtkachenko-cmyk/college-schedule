export type CardSize = "compact" | "normal" | "large";
export interface CardDisplay {
  size: CardSize;
  abbreviate: boolean;
  dimPast: boolean;
  hideNotes: boolean;
}

export function parseCardDisplay(raw: string | null): CardDisplay {
  let value;
  try { value = JSON.parse(raw || "null"); } catch {}
  return {
    size: value?.size === "compact" || value?.size === "large" ? value.size : "normal",
    abbreviate: value?.abbreviate === true,
    dimPast: value?.dimPast === true,
    hideNotes: value?.hideNotes === true,
  };
}

// Keep the first word and the distinguishing end of a long title.
export function shortSubject(title: string) {
  if (title.length <= 30) return title;
  return title.trim().split(/\s+/).map((word, index, words) =>
    index && index < words.length - 1 && /^[а-яіїєґ]{7,}$/i.test(word) ?
      word.slice(0, 4) + "." : word
  ).join(" ");
}
