import test from "node:test";
import assert from "node:assert/strict";
import { preparePartnerPush, queuePartnerReminder } from "../src/lib/partner-event-reminder.mjs";

const base = { senderId: "a", eventId: "e", occurrenceId: "2026-12-18", requestId: "r1" };
const path = ({ eventId, occurrenceId }) => "/space?event=" + eventId + "&on=" + occurrenceId;
const snapshot = () => ({
  coupleId: "pair",
  members: [
    { userId: "a", membershipId: "ma", deviceIds: ["a1"], pushEnabled: true },
    { userId: "b", membershipId: "mb", deviceIds: ["b1", "b2", "b1"], pushEnabled: true },
  ],
  event: {
    id: "e", coupleId: "pair", occurrenceId: "2026-12-18", kind: "event", saved: true,
    visibleToBoth: true, visibility: "shared", surprise: false,
    title: "Ужин вдвоём", date: "2026-12-18", time: "19:30", notes: "Секретные заметки",
  },
});

// Имитация сериализующего адаптера для тестов. Только в памяти одного процесса.
function harness(current = snapshot()) {
  const seen = new Set();
  const recent = new Map();
  const outbox = [];
  let tail = Promise.resolve();
  let nowMs = 0;
  let abort = false;
  function transact(req, work) {
    const next = tail.then(async () => {
      const key = JSON.stringify([req.senderId, req.requestId]);
      const recipient = current?.members?.find(member => member?.userId !== req.senderId);
      const scope = JSON.stringify([current?.coupleId, req.eventId, req.occurrenceId, req.senderId, recipient?.userId]);
      let staged;
      const result = await work({
        snapshot: current, nowMs, requestSeen: seen.has(key), lastQueuedMs: recent.get(scope) ?? null,
        async enqueue(job) {
          await Promise.resolve();
          assert.equal(staged, undefined);
          staged = job;
        },
      });
      if (abort) throw new Error("Rollback");
      if (staged) {
        seen.add(key);
        recent.set(scope, nowMs);
        outbox.push(staged);
      }
      return result;
    });
    tail = next.catch(() => {});
    return next;
  }
  return {
    outbox, send: (patch = {}, delay) => queuePartnerReminder({ ...base, ...patch }, transact, delay),
    advance(ms) { nowMs += ms; },
    fail(value) { abort = value; },
  };
}

test("Адресат определяется на сервере в обе стороны, запись в outbox содержит только ID", async () => {
  const state = snapshot();
  const h = harness(state);
  assert.deepEqual(await h.send(), { status: "queued" });
  assert.deepEqual(h.outbox, [{
    senderId: "a", senderMembershipId: "ma", recipientId: "b", recipientMembershipId: "mb",
    eventId: "e", occurrenceId: "2026-12-18", coupleId: "pair",
  }]);
  assert.deepEqual(await h.send({ senderId: "b" }), { status: "queued" });
  assert.equal(h.outbox[1].recipientId, "a");
  assert.deepEqual(preparePartnerPush(h.outbox[1], state, path).deviceIds, ["a1"]);
});

test("Нельзя задать получателя, URL или произвольный текст. Невалидный запрос не обращается к БД", async () => {
  for (const patch of [{ recipientId: "c" }, { text: "Сообщение" }, { url: "/" }, { eventId: "../other" },
    { requestId: "" }, { occurrenceId: null }, { requestId: "x".repeat(161) }]) {
    assert.equal((await queuePartnerReminder({ ...base, ...patch }, assert.fail)).status, "invalid");
  }
});

test("Посторонние, несуществующие события, праздники, скрытые, личные и отменённые экземпляры исключены", async () => {
  for (const patch of [
    { kind: "holiday" }, { kind: "unknown" }, { visibility: "private" }, { visibility: "hidden" },
    { saved: false }, { visibleToBoth: false }, { surprise: true }, { surprise: undefined },
    { id: "mismatch" }, { occurrenceId: "other" }, { coupleId: "another-pair" },
  ]) {
    const state = snapshot();
    Object.assign(state.event, patch);
    const h = harness(state);
    assert.deepEqual(await h.send(), { status: "unavailable" });
    assert.equal(h.outbox.length, 0);
  }
  assert.equal((await harness(null).send()).status, "unavailable");
  assert.equal((await harness().send({ senderId: "c" })).status, "unavailable");
});

test("Один результат при недоступности партнёра, отказе от уведомлений и отсутствии устройств", async () => {
  for (const change of [
    s => s.members.pop(),
    s => s.members.push({ ...s.members[1], userId: "x" }),
    s => { s.members[1].userId = "a"; },
    s => { s.members[1].pushEnabled = false; },
    s => { s.members[1].deviceIds = []; },
    s => { s.members[1].deviceIds = ["a1"]; },
  ]) {
    const state = snapshot();
    change(state);
    const h = harness(state);
    assert.deepEqual(await h.send(), { status: "unavailable" });
    assert.equal(h.outbox.length, 0);
  }
});

test("Одновременные нажатия с одним и разными ключами создают одну задачу", async () => {
  const h = harness();
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) =>
    h.send({ requestId: i % 2 ? "other-" + i : "r1" })));
  assert.equal(h.outbox.length, 1);
  assert.equal(results.filter(r => r.status === "queued").length, 1);
  assert.equal(results.filter(r => r.status === "cooldown").length, 30);
  assert.equal(results.filter(r => r.status === "duplicate").length, 29);
});

test("После 5 минут проходит новое действие. Повтор старого запроса не порождает Push", async () => {
  const h = harness();
  await h.send();
  h.advance(299999);
  assert.deepEqual(await h.send({ requestId: "r2" }), { status: "cooldown", retryAfterMs: 1 });
  h.advance(1);
  assert.deepEqual(await h.send(), { status: "duplicate" });
  assert.deepEqual(await h.send({ requestId: "r2" }), { status: "queued" });
  assert.equal(h.outbox.length, 2);
});

test("Лимит настраивается и изолирован для каждого экземпляра", async () => {
  const state = snapshot();
  const h = harness(state);
  await h.send();
  assert.deepEqual(await h.send({ requestId: "r2" }, 1000), { status: "cooldown", retryAfterMs: 1000 });
  state.event.occurrenceId = "2026-12-25";
  assert.equal((await h.send({ occurrenceId: "2026-12-25", requestId: "r3" })).status, "queued");
  await assert.rejects(h.send({}, 0), RangeError);
});

test("Откат транзакции позволяет безопасно повторить тот же запрос", async () => {
  const h = harness();
  h.fail(true);
  await assert.rejects(h.send(), /Rollback/);
  assert.equal(h.outbox.length, 0);
  h.fail(false);
  assert.deepEqual(await h.send(), { status: "queued" });
  assert.equal(h.outbox.length, 1);
});

test("Нет повторной доставки через старую задачу после смены пары, доступа или членства", async () => {
  const h = harness();
  await h.send();
  const [job] = h.outbox;
  assert.equal(preparePartnerPush(job, null, assert.fail), null);
  for (const change of [
    s => { s.coupleId = s.event.coupleId = "new"; },
    s => { s.members[1].userId = "other"; },
    s => { s.members[0].membershipId = "ma2"; },
    s => { s.members[1].membershipId = "mb2"; },
    s => { s.members[1].pushEnabled = false; },
    s => { s.members[1].deviceIds = []; },
    s => { s.event.visibility = "private"; },
    s => { s.event.visibleToBoth = false; },
    s => { s.event.surprise = true; },
    s => { s.event = null; },
  ]) {
    const state = snapshot();
    change(state);
    assert.equal(preparePartnerPush(job, state, assert.fail), null);
  }
});

test("Без явного разрешения текст нейтрален, устройства актуальны и без повторов", async () => {
  const state = snapshot();
  const h = harness(state);
  await h.send();
  state.members[1].deviceIds = ["b2", "b3", "b3", "a1"];
  assert.deepEqual(preparePartnerPush(h.outbox[0], state, path), {
    deviceIds: ["b2", "b3"],
    payload: { title: "TWO", body: "У вас новое напоминание.", url: "/space?event=e&on=2026-12-18" },
  });
});

test("В разрешённом тексте актуальные название и время без заметок. Некорректная дата даёт нейтральное сообщение", async () => {
  const state = snapshot();
  const h = harness(state);
  await h.send();
  state.members[1].showDetails = true;
  state.event.title = "Кино\nвместе";
  state.event.time = "20:45";
  const body = () => preparePartnerPush(h.outbox[0], state, path).payload.body;
  assert.match(body(), /^Кино вместе · 18 декабря 2026.* в 20:45$/u);
  state.event.time = "25:11";
  assert.equal(body(), "У вас новое напоминание.");
  state.event.time = "12:02";
  state.event.date = "2026-02-29";
  assert.equal(body(), "У вас новое напоминание.");
});

test("Общий день рождения открывает точный экземпляр и не показывает полночь", async () => {
  const state = snapshot();
  state.members[1].showDetails = true;
  Object.assign(state.event, { kind: "birthday", time: null, title: "День рождения Марины" });
  const h = harness(state);
  assert.deepEqual(await h.send(), { status: "queued" });
  const { payload } = preparePartnerPush(h.outbox[0], state, path);
  assert.match(payload.body, /^День рождения Марины · 18 декабря 2026.*, весь день$/u);
  assert.equal(payload.url, "/space?event=e&on=2026-12-18");
});

test("Внешние адреса, подмена origin и противоречивые пути не отправляются", async () => {
  const h = harness();
  await h.send();
  for (const bad of ["https://else.invalid", "//else.invalid", "/\\else.invalid",
    "/%2fother", "/x/..//other", "/\n/other", "javascript:void(0)", null]) {
    assert.equal(preparePartnerPush(h.outbox[0], snapshot(), () => bad), null);
  }
});
