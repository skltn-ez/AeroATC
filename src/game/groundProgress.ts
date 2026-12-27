const LESSON_KEY = 'vectors.groundLessons';

/** Finished Kathmandu Ground lesson ids, from storage. */
export function loadDoneLessons(): string[] {
  try {
    const raw = localStorage.getItem(LESSON_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Keep the finished Kathmandu Ground lesson ids. */
export function saveDoneLessons(ids: string[]) {
  try {
    localStorage.setItem(LESSON_KEY, JSON.stringify(ids));
  } catch {
    /* storage unavailable: lesson progress is not kept */
  }
}
