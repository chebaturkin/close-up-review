export const HOUR = 60 * 60 * 1000;
export const HOLD_TIME = 10 * 60 * 1000;
export const UPDATE_WINDOW = 7 * 24 * HOUR;
export const GUIDE = 'bookshop';

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function text(value, limit, label, optional = false) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((!optional && !clean) || clean.length > limit) {
    throw new Problem(400, `${label} нужно заполнить. Максимум ${limit} знаков.`);
  }
  return clean;
}

export function pageUrl(value, demo = false) {
  let parsed;
  try {
    parsed = new URL(text(value, 2048, 'Ссылка'));
  } catch {
    throw new Problem(400, 'Введите полную ссылку, которая начинается с https://.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Problem(400, 'Введите ссылку по HTTPS без имени и пароля.');
  }
  if (demo && !/(^|\.)example\.(com|org|net)$|\.(example|test|invalid)$/i.test(parsed.hostname)) {
    throw new Problem(400, 'Для веб-демо используйте вымышленный адрес, например https://knizhnaya.example/.');
  }
  return parsed.href;
}

export function submission(input, demo = false) {
  return { url: pageUrl(input.url, demo), question: text(input.question, 500, 'Вопрос') };
}

export function reviewText(input) {
  if (!Array.isArray(input.edits) || input.edits.length < 1 || input.edits.length > 3) {
    throw new Problem(400, 'Добавьте от одной до трёх правок.');
  }
  return { comment: text(input.comment, 3000, 'Комментарий'), edits: input.edits.map((edit) => text(edit, 500, 'Правка')) };
}

export function nextSlots(now = Date.now()) {
  const day = new Date(now);
  return [2, 4, 7].map((days) => {
    const due = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + days, 15);
    return { id: `slot-${due}`, due, open: true };
  });
}
