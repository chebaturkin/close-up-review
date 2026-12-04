import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoApi } from '../web/demo.js';

test('a confirmed booking survives reconnection and attribution is recorded once', async () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
  };
  const entry = demoApi(storage, 'bookshop');
  const slot = (await entry.slots()).slots[0];
  const hold = await entry.reserve(slot.id);
  const input = {
    holdId: hold.id,
    url: 'https://knizhnaya.example/',
    question: 'Что вынести в заголовок?',
  };
  const booking = await entry.confirm(input);
  assert.equal(booking.status, 'confirmed');
  assert.equal((await entry.confirm(input)).id, booking.id);
  const reopened = demoApi(storage, 'bookshop');
  assert.equal((await reopened.mine()).bookings[0].id, booking.id);
  assert.equal(reopened.snapshot().activations.length, 1);
});

test('delivery requires author action and one update can be reviewed', async () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const api = demoApi(storage, 'bookshop');
  const held = await api.reserve((await api.slots()).slots[0].id);
  const booking = await api.confirm({ holdId: held.id, url: 'https://knizhnaya.example/', question: 'Что уточнить?' });
  assert.equal(booking.review, null);
  await api.act(booking.id, 'start');
  await api.act(booking.id, 'issue', { comment: 'Первый вывод', edits: ['Назвать клуб'] });
  const first = await api.update(booking.id, { url: 'https://knizhnaya.example/new', note: 'Обновил заголовок' });
  assert.equal(first.status, 'recheck');
  await assert.rejects(api.update(booking.id, { url: 'https://knizhnaya.example/second', note: 'Другой вариант' }), /один/);
  await api.act(booking.id, 'answer', { comment: 'Теперь понятнее' });
  const reopened = (await api.mine()).bookings[0];
  assert.equal(reopened.review.comment, 'Первый вывод');
  assert.equal(reopened.update.answer, 'Теперь понятнее');
});
