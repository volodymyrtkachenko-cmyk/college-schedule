const ROOM_URL_RE = /https?:\/\/\S+/gi;
const ROOM_LOCKED_RE = /\[🔒[^\]]*\]/gi;

export function stripRoomNoise(raw?: string | null): string {
  if (!raw) return "";
  return raw
    .replace(ROOM_URL_RE, "")
    .replace(ROOM_LOCKED_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanSingleRoom(
  raw?: string | null,
  stripOnlineWord = false
): string | null {
  const cleaned = stripRoomNoise(raw)
    .replace(/^[,/;\s]+|[,/;\s]+$/g, "")
    .replace(/^ауд(?:иторія|\.)?\s*/i, "")
    .trim();
  if (!cleaned || cleaned === "-" || cleaned === "—" || cleaned === "–") {
    return null;
  }
  if (stripOnlineWord && /^(?:онлайн|online)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function splitRoomTokens(
  raw?: string | null,
  stripOnlineWord = false
): string[] {
  const cleaned = stripRoomNoise(raw);
  if (!cleaned) return [];
  return cleaned
    .split(/\s*[,/;]\s*/)
    .map((part) => cleanSingleRoom(part, stripOnlineWord))
    .filter((part): part is string => Boolean(part));
}

export function resolveSubgroupRooms(
  lesson: {
    room?: string | null;
    room_override?: string | null;
    teacher_room?: string | null;
    second_teacher_room?: string | null;
  },
  stripOnlineWord = false
): [string | null, string | null] {
  const overrideTokens = splitRoomTokens(lesson.room_override, stripOnlineWord);
  const t1Clean = cleanSingleRoom(lesson.teacher_room, stripOnlineWord);
  const t2Clean = cleanSingleRoom(lesson.second_teacher_room, stripOnlineWord);

  if (overrideTokens.length >= 2) {
    return [overrideTokens[0], overrideTokens[1]];
  }
  if (overrideTokens.length === 1) {
    return [overrideTokens[0], overrideTokens[0]];
  }

  const rawRooms = splitRoomTokens(lesson.room, stripOnlineWord);
  const sub1 =
    t1Clean ??
    rawRooms[0] ??
    (rawRooms.length === 1 && !t2Clean ? rawRooms[0] : null);
  const sub2 =
    t2Clean ??
    rawRooms[1] ??
    (rawRooms.length === 1 && !t1Clean ? rawRooms[0] : null);

  return [sub1, sub2];
}
