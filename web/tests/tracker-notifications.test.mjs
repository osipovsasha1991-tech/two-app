import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { change, initialize, coworkers } from "../src/app/tasks/board.ts";
import { recipients, subscribe } from "../src/app/tasks/subscriptions.ts";

function fixture() {
  const personal = {
    expires: new Date(Date.now() + 60000).toISOString(),
    people: coworkers.map((name, i) => ({ name, chat: String(i + 11) })),
  };
  return { chat: "10", groupChat: "-900", personal };
}
function example() {
  const board = initialize([]);
  const s = fixture();
  const act = (method, path, body = {}) =>
    recipients(s, change(board, method, path, body));
  const created = act("POST", "tasks", {
    title: "План",
    assignee: "Гуков",
    due_date: "2027-01-18",
  });
  return { act, created, s };
}
test("owner gets all changes once, no copies to group or unrelated employees", () => {
  const { act, created, s } = example();
  assert.deepEqual([...created.keys()], ["10", "12"]);
  assert.match(created.get("12"), /18.01.2027/);
  const updated = act("PATCH", "tasks/1", {
    status: "Отложена",
    due_date: null,
  });
  assert.deepEqual([...updated.keys()], ["10", "12"]);
  assert.match(updated.get("12"), /В работе → Отложена/);
  assert.match(updated.get("12"), /2027-01-18 → —/);
  assert.equal(act("PATCH", "tasks/1", { status: "Отложена" }).size, 0);
  assert.match(
    act("PATCH", "tasks/1", { completed: true, completion_comment: "OK" }).get(
      "12",
    ),
    /Выполнена/,
  );
  assert.match(
    act("PATCH", "tasks/1", { completed: false }).get("12"),
    /Снова в работе/,
  );
  assert.deepEqual(
    [...act("POST", "tasks", { title: "Моя", assignee: "Осипов" }).keys()],
    ["10"],
  );
  s.personal.people[1].paused = true;
  assert.deepEqual(
    [...act("PATCH", "tasks/1", { title: "Изменено" }).keys()],
    ["10"],
  );
  delete s.personal;
  assert.deepEqual([...act("DELETE", "tasks/1").keys()], ["10"]);
});
test("transfers isolate the old and new assignees and preserve the full owner event", () => {
  const { act } = example();
  const moved = act("PATCH", "tasks/1", {
    assignee: "Бодров",
    title: "Новый план",
    due_date: "2027-01-19",
  });
  assert.deepEqual([...moved.keys()], ["10", "12", "11"]);
  assert.match(moved.get("10"), /Гуков → Бодров/);
  assert.doesNotMatch(moved.get("12"), /Новый|2027/);
  assert.match(moved.get("11"), /Новый план/);
  assert.doesNotMatch(moved.get("11"), /2027-01-18/);
  assert.deepEqual([...act("DELETE", "tasks/1").keys()], ["10", "11"]);
});
test("subtasks follow their own assignee, including transfers and deletion of a parent", () => {
  const { act } = example();
  assert.deepEqual(
    [
      ...act("POST", "tasks/1/subtasks", {
        title: "I",
        assignee: "Бодров",
      }).keys(),
    ],
    ["10", "11"],
  );
  assert.deepEqual(
    [...act("PATCH", "subtasks/1", { completed: true }).keys()],
    ["10", "11"],
  );
  assert.deepEqual(
    [...act("PATCH", "subtasks/1", { assignee: "Чулисов" }).keys()],
    ["10", "11", "13"],
  );
  assert.deepEqual(
    [...act("POST", "tasks/1/subtasks", { title: "II" }).keys()],
    ["10", "12"],
  );
  assert.deepEqual([...act("DELETE", "subtasks/2").keys()], ["10", "12"]);
  act("POST", "tasks/1/subtasks", {
    title: "Только Бодров",
    assignee: "Бодров",
  });
  const removed = act("DELETE", "tasks/1");
  assert.deepEqual([...removed.keys()], ["10", "12", "13", "11"]);
  assert.doesNotMatch(removed.get("13"), /Бодров/);
});
test("private invitations are single use, expiring, scoped to one coworker and never grant owner access", () => {
  const s = fixture();
  const people = s.personal.people;
  const digest = (code) => createHash("sha256").update(code).digest("hex");
  for (const p of people) {
    delete p.chat;
    p.digest = digest(p.name === "Гуков" ? "abc" : "def" + p.name);
  }
  assert.match(subscribe(s, "10", "/start abc", 1), /уже получаете/);
  assert.equal(subscribe(s, "-900", "/start abc", 2), undefined);
  assert.match(subscribe(s, "44", "/start abc", 3), /Гуков/);
  assert.equal(people[1].chat, "44");
  assert.equal(people[1].digest, undefined);
  assert.equal(subscribe(s, "44", "/start abc", 3), undefined);
  assert.match(subscribe(s, "45", "/start abc", 4), /недействительна/);
  people[0].digest = digest("code2");
  subscribe(s, "44", "/start code2", 5);
  assert.equal(people[0].chat, undefined);
  subscribe(s, "44", "/stop", 6);
  assert.equal(people[1].paused, true);
  subscribe(s, "44", "/start", 7);
  assert.equal(people[1].paused, false);
  s.personal.expires = "2000-01-01";
  assert.match(subscribe(s, "45", "/start code2", 8), /недействительна/);
  assert.equal(people[0].chat, undefined);
  assert.equal(s.chat, "10");
});
