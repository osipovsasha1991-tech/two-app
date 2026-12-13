import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildExpenseSplits, budgetUsage, calculateBalances, formatCurrencyAmount, formatMoneyUnits, normalizeCurrency, parseMoneyUnits } from "../src/lib/finance-core.mjs";

const root = new URL("../", import.meta.url);

test("money uses fixed four-place integer units without floating point calculations", () => {
  assert.equal(parseMoneyUnits("0.1"), BigInt(1000));
  assert.equal(parseMoneyUnits("1.005"), BigInt(10050));
  assert.equal(formatMoneyUnits(BigInt(10001)), "1.0001");
  assert.equal(parseMoneyUnits("1e2"), null);
  assert.equal(parseMoneyUnits("-1"), null);
});

test("currency amounts use Russian currency formatting without floating-point rounding", () => {
  assert.equal(formatCurrencyAmount("28000.0000", "RUB"), "28\u00a0000\u00a0₽");
  assert.equal(formatCurrencyAmount("12400.0000", "RUB"), "12\u00a0400\u00a0₽");
  assert.equal(formatCurrencyAmount("1250.50", "RUB"), "1\u00a0250,50\u00a0₽");
  assert.equal(formatCurrencyAmount("99999999999999.0001", "RUB"), "99\u00a0999\u00a0999\u00a0999\u00a0999,0001\u00a0₽");
  assert.equal(formatCurrencyAmount("12.50", "EUR"), "12,50\u00a0€");
});

test("expense split methods conserve every minor unit", () => {
  const members = [{ id: "alice" }, { id: "bob" }];
  const equal = buildExpenseSplits({ amount: "10.01", method: "equal", paidBy: "alice", members });
  assert.deepEqual(equal.splits.map((row) => row.amount), ["5.005", "5.005"]);
  const percent = buildExpenseSplits({ amount: "10.01", method: "percent", paidBy: "alice", members, distribution: { alice: "33.33", bob: "66.67" } });
  assert.deepEqual(percent.splits.map((row) => row.amount), ["3.3363", "6.6737"]);
  const assigned = buildExpenseSplits({ amount: "10.00", method: "amount", paidBy: "alice", members, distribution: { alice: "7.25", bob: "2.75" } });
  assert.equal(assigned.splits.reduce((sum, row) => sum + parseMoneyUnits(row.amount), BigInt(0)), BigInt(100000));
  assert.match(buildExpenseSplits({ amount: "10.00", method: "amount", paidBy: "alice", members, distribution: { alice: "7", bob: "2" } }).error, /совпадать/u);
  const payer = buildExpenseSplits({ amount: "10.00", method: "payer", paidBy: "alice", members });
  assert.deepEqual(payer.splits.map((row) => row.amount), ["10", "0"]);
});

test("balances keep currencies separate and record settlements outside expenses", () => {
  const balances = calculateBalances([
    { amount: "100.00", currency: "RUB", paidBy: "alice", splits: [{ userId: "alice", amount: "50" }, { userId: "bob", amount: "50" }] },
    { amount: "20", currency: "EUR", paidBy: "bob", splits: [{ userId: "alice", amount: "10" }, { userId: "bob", amount: "10" }] },
  ], [{ fromUserId: "bob", toUserId: "alice", amount: "50", currency: "RUB" }]);
  assert.equal(balances.find((row) => row.currency === "RUB" && row.userId === "alice").amount, "0");
  assert.equal(balances.find((row) => row.currency === "RUB" && row.userId === "bob").amount, "0");
  assert.equal(balances.find((row) => row.currency === "EUR" && row.userId === "alice").amount, "-10");
  assert.equal(normalizeCurrency(" rub "), "RUB");
  assert.equal(normalizeCurrency("US"), null);
});

test("budget usage derives from exact decimal units", () => {
  assert.deepEqual(budgetUsage("100.00", "25.25"), { planned: "100", spent: "25.25", remaining: "74.75", percent: 25.25 });
  assert.equal(budgetUsage("0", "1"), null);
});

test("trip and finance migrations stay pair-scoped, forced-RLS, and keep historical ledgers after membership changes", async () => {
  const tripMigration = await readFile(new URL("database/migrations/2026120915_trips.sql", root), "utf8");
  const financeMigration = await readFile(new URL("database/migrations/2026120916_shared_finances.sql", root), "utf8");
  const schema = await readFile(new URL("database/schema.sql", root), "utf8");
  const marker = "-- TWO 3.1 schema additions: structured trips and shared finances";
  const markerStart = schema.indexOf(marker);
  const nextBlock = schema.indexOf("-- Private memories, multi-album links", markerStart + marker.length);
  const schemaBlock = schema.slice(markerStart + marker.length, nextBlock < 0 ? undefined : nextBlock).replace(/\r\n/gu, "\n").trim();
  assert.equal(schemaBlock, `${tripMigration}\n${financeMigration}`.replace(/\r\n/gu, "\n").trim());
  for (const table of ["couple_trips", "trip_itinerary_items", "trip_bookings", "trip_packing_items", "couple_finance_categories", "couple_finance_expenses", "couple_finance_expense_splits", "couple_finance_settlements", "couple_finance_budgets"]) {
    assert.match(tripMigration + financeMigration, new RegExp(`'${table}'`, "u"));
  }
  assert.match(tripMigration + financeMigration, /ALTER TABLE %I ENABLE ROW LEVEL SECURITY/u);
  assert.match(tripMigration + financeMigration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/u);
  for (const policy of ["two_couple_trips_access", "two_trip_itinerary_access", "two_trip_bookings_access", "two_trip_packing_access", "two_finance_categories_access", "two_finance_expenses_access", "two_finance_splits_access", "two_finance_settlements_access", "two_finance_budgets_access"]) assert.match(tripMigration + financeMigration, new RegExp(`CREATE POLICY ${policy}`, "u"));
  assert.match(financeMigration, /amount NUMERIC\(18,4\)/u);
  assert.match(financeMigration, /two_validate_finance_expense_splits/u);
  assert.match(financeMigration, /two_validate_finance_member_scope/u);
  assert.match(financeMigration, /FOR KEY SHARE/u);
  assert.doesNotMatch(financeMigration, /FOREIGN KEY \(couple_id, (?:paid_by|user_id|from_user_id|to_user_id)\) REFERENCES couple_members/u);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS couple_trips/u);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS couple_finance_budgets/u);
});

test("trip and finance API routes enforce same-origin writes and pair-scoped queries", async () => {
  const tripRoute = await readFile(new URL("src/app/api/couples/trips/route.ts", root), "utf8");
  const tripItems = await readFile(new URL("src/app/api/couples/trips/items/route.ts", root), "utf8");
  const financeRoute = await readFile(new URL("src/app/api/couples/finance/route.ts", root), "utf8");
  for (const source of [tripRoute, tripItems, financeRoute]) {
    assert.match(source, /isSameOriginRequest\(request\)/u);
    assert.match(source, /couple_id=\$1/u);
    assert.match(source, /Cache-Control.*no-store/u);
    assert.doesNotMatch(source, /console\.(?:log|error)\([^\n]*(?:password|token|secret|email)/iu);
  }
  assert.match(financeRoute, /buildExpenseSplits/u);
  assert.match(financeRoute, /BEGIN/u);
  assert.match(financeRoute, /COMMIT/u);
  assert.match(tripRoute, /ON CONFLICT \(couple_id, trip_id\)/u);
  assert.match(tripRoute, /starts_on::text AS "startsOn"/u);
  assert.match(tripRoute, /ends_on::text AS "endsOn"/u);
  assert.match(tripRoute, /trip_date::text AS "tripDate"/u);
  assert.match(tripItems, /trip_date::text AS "tripDate"/u);
  assert.match(tripRoute, /DELETE FROM couple_trips WHERE id=\$1 AND couple_id=\$2/u);
});
