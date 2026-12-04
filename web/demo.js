import { GUIDE, HOLD_TIME, HOUR, UPDATE_WINDOW, Problem, nextSlots, pageUrl, reviewText, submission, text } from './domain.js';

const key = 'close-up-demo-v1';

export function demoApi(storage, invite, clock = Date.now) {
  function load() {
    try { return JSON.parse(storage.getItem(key)) || initial(); }
    catch { return initial(); }
  }
  function initial() { return { slots: nextSlots(clock()), hold: null, bookings: [], activations: [] }; }
  function save(state) { storage.setItem(key, JSON.stringify(state)); }
  function mutate(fn) {
    const state = load();
    const result = fn(state);
    save(state);
    return result;
  }
  function pick(state, id) {
    const booking = state.bookings.find((item) => item.id === id);
    if (!booking) throw new Problem(404, 'Разбор недоступен.');
    return booking;
  }
  function currentHold(state) {
    return state.hold?.expires > clock() ? state.hold : null;
  }

  return {
    isDemo: true,
    async session() { return { user: 'demo', author: true, invited: invite === GUIDE }; },
    async slots() {
      const state = load();
      return {
        hold: currentHold(state),
        slots: state.slots.filter((slot) => slot.open && slot.due > clock() &&
          !state.bookings.some((booking) => booking.slotId === slot.id && booking.status !== 'cancelled')),
      };
    },
    async reserve(id) {
      return mutate((state) => {
        if (invite !== GUIDE) throw new Problem(403, 'Для записи нужно действующее приглашение.');
        const slot = state.slots.find((item) => item.id === id && item.open && item.due > clock());
        if (!slot || state.bookings.some((booking) => booking.slotId === id && booking.status !== 'cancelled')) {
          throw new Problem(409, 'Эта дата уже занята. Выберите другую.');
        }
        if (currentHold(state)?.slotId === id) return state.hold;
        state.hold = { id: crypto.randomUUID(), slotId: id, due: slot.due, expires: clock() + HOLD_TIME };
        return state.hold;
      });
    },
    async confirm(input) {
      return mutate((state) => {
        const form = submission(input, true);
        const prior = state.bookings.find((item) => item.holdId === input.holdId);
        if (prior) return prior;
        const hold = currentHold(state);
        if (!hold || hold.id !== input.holdId) throw new Problem(409, 'Резерв истёк. Выберите дату ещё раз; ввод сохранён.');
        const booking = {
          id: crypto.randomUUID(), holdId: hold.id, slotId: hold.slotId, due: hold.due,
          created: clock(), status: 'confirmed', ...form, screenshot: null, review: null, update: null,
        };
        state.bookings.unshift(booking);
        state.hold = null;
        if (!state.activations.length) state.activations.push({ bookingId: booking.id, example: GUIDE });
        return booking;
      });
    },
    async mine() { return { bookings: load().bookings.map(({ authorDraft, ...booking }) => booking) }; },
    async queue() { const state = load(); return { bookings: state.bookings, slots: state.slots }; },
    async act(id, action, input = {}) {
      return mutate((state) => {
        const booking = pick(state, id);
        if (action === 'start' && booking.status === 'confirmed') booking.status = 'working';
        else if (action === 'issue' && booking.status === 'working') {
          booking.review = { ...reviewText(input), issued: clock(), video: null };
          booking.status = 'issued';
        } else if (action === 'draft' && booking.status === 'working') {
          booking.authorDraft = { comment: text(input.comment, 3000, 'Комментарий', true), edits: input.edits.slice(0, 3) };
        } else if (action === 'extend' && ['confirmed', 'working'].includes(booking.status)) {
          if (!Number.isSafeInteger(input.due) || input.due <= clock()) throw new Problem(400, 'Укажите дату в будущем.');
          booking.extensionReason = text(input.reason, 500, 'Причина');
          booking.extendedDue = input.due;
        } else if (action === 'answer' && booking.status === 'recheck') {
          booking.update.answer = text(input.comment, 1500, 'Ответ');
          booking.status = 'finished';
        } else if (action === 'cancel' && ['confirmed', 'working'].includes(booking.status)) {
          booking.cancelReason = text(input.reason, 500, 'Причина');
          booking.status = 'cancelled';
          state.slots.find((slot) => slot.id === booking.slotId).open = false;
        } else throw new Problem(409, 'Это действие сейчас недоступно.');
        return booking;
      });
    },
    async update(id, input) {
      return mutate((state) => {
        const booking = pick(state, id);
        if (booking.update) {
          if (input.key && input.key === booking.update.key) return booking;
          throw new Problem(409, 'Можно отправить только один обновлённый вариант.');
        }
        if (booking.status !== 'issued' || booking.review.issued + UPDATE_WINDOW <= clock()) {
          throw new Problem(409, 'Срок отправки обновления уже прошёл.');
        }
        booking.update = { key: input.key, url: pageUrl(input.url, true), note: text(input.note, 500, 'Что изменилось'), due: clock() + 48 * HOUR };
        booking.status = 'recheck';
        return booking;
      });
    },
    async slot(input) {
      return mutate((state) => {
        let slot = state.slots.find((item) => item.id === input.id);
        if (slot) slot.open = input.open === true;
        else {
          if (!Number.isSafeInteger(input.due) || input.due <= clock()) throw new Problem(400, 'Укажите дату в будущем.');
          slot = { id: crypto.randomUUID(), due: input.due, open: true };
          state.slots.push(slot);
        }
        return slot;
      });
    },
    snapshot: load,
  };
}
