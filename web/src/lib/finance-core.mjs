const MONEY_PATTERN = /^(\d{1,14})(?:[.,](\d{1,4}))?$/u;
const PERCENT_PATTERN = /^(\d{1,3})(?:[.,](\d{1,2}))?$/u;
const CURRENCY_PATTERN = /^[A-Z]{3}$/u;
const SCALE = 10_000n;

export function parseMoneyUnits(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = MONEY_PATTERN.exec(String(value).trim());
  if (!match) return null;
  const fraction = (match[2] ?? "").padEnd(4, "0");
  return BigInt(match[1]) * SCALE + BigInt(fraction || "0");
}

export function formatMoneyUnits(units) {
  if (typeof units !== "bigint") throw new TypeError("Money units must be a bigint.");
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const integer = absolute / SCALE;
  const fraction = String(absolute % SCALE).padStart(4, "0").replace(/0+$/u, "");
  return (negative ? "-" : "") + integer + (fraction ? "." + fraction : "");
}

export function normalizeCurrency(value) {
  if (typeof value !== "string") return null;
  const currency = value.trim().toUpperCase();
  return CURRENCY_PATTERN.test(currency) ? currency : null;
}

/** Format a stored decimal without converting its amount through IEEE-754. */
export function formatCurrencyAmount(value, currency) {
  if ((typeof value !== "string" && typeof value !== "number") || typeof currency !== "string") return "—";
  const amount = /^(-?)(\d{1,14})(?:[.,](\d{1,4}))?$/u.exec(String(value).trim());
  const normalizedCurrency = normalizeCurrency(currency);
  if (!amount || !normalizedCurrency) return `${String(value)} ${currency}`;

  const [, sign, integer, rawFraction = ""] = amount;
  const groupedInteger = BigInt(integer).toLocaleString("ru-RU");
  let currencySymbol = normalizedCurrency;
  let minimumFractionDigits = 2;
  try {
    const currencyFormat = new Intl.NumberFormat("ru-RU", {
      style: "currency",
      currency: normalizedCurrency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
    currencySymbol = currencyFormat.formatToParts(0).find((part) => part.type === "currency")?.value ?? normalizedCurrency;
    minimumFractionDigits = new Intl.NumberFormat("ru-RU", { style: "currency", currency: normalizedCurrency }).resolvedOptions().minimumFractionDigits;
  } catch {
    // Unknown ISO currency codes remain legible as a grouped amount plus code.
  }
  const significantFraction = rawFraction.replace(/0+$/u, "");
  const fraction = significantFraction
    ? significantFraction.padEnd(Math.max(minimumFractionDigits, significantFraction.length), "0")
    : "";
  return `${sign}${groupedInteger}${fraction ? `,${fraction}` : ""}\u00a0${currencySymbol}`;
}

function percentageBasisPoints(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = PERCENT_PATTERN.exec(String(value).trim());
  if (!match) return null;
  const integer = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const basisPoints = integer * 100 + fraction;
  return basisPoints <= 10000 ? basisPoints : null;
}

function normalizeMembers(members, paidBy) {
  if (!Array.isArray(members) || members.length < 1 || members.length > 2) return null;
  const ids = members.map((member) => member?.id);
  if (ids.some((id) => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) return null;
  if (paidBy !== undefined && !ids.includes(paidBy)) return null;
  return [...ids].sort((a, b) => a.localeCompare(b));
}

/** Returns fixed-scale decimal strings so no financial value passes through JS floating-point arithmetic. */
export function buildExpenseSplits({ amount, method, paidBy, members, distribution = {} }) {
  const total = parseMoneyUnits(amount);
  const userIds = normalizeMembers(members, paidBy);
  if (total === null || total <= 0n || total > 999999999999999999n || !userIds) return { error: "Проверьте сумму и участников." };
  const amounts = new Map(userIds.map((id) => [id, 0n]));
  const basisPoints = new Map();

  if (method === "equal") {
    const each = total / BigInt(userIds.length);
    let remainder = total % BigInt(userIds.length);
    for (const id of userIds) {
      amounts.set(id, each + (remainder > 0n ? 1n : 0n));
      if (remainder > 0n) remainder -= 1n;
    }
  } else if (method === "payer") {
    if (!paidBy) return { error: "Укажите плательщика." };
    amounts.set(paidBy, total);
  } else if (method === "amount") {
    for (const id of userIds) {
      const units = parseMoneyUnits(String(distribution[id] ?? ""));
      if (units === null || units < 0n) return { error: "Проверьте суммы долей." };
      amounts.set(id, units);
    }
    if ([...amounts.values()].reduce((sum, item) => sum + item, 0n) !== total) return { error: "Сумма долей должна совпадать с расходом." };
  } else if (method === "percent") {
    let points = 0;
    const remainders = [];
    for (const id of userIds) {
      const pointsForUser = percentageBasisPoints(String(distribution[id] ?? ""));
      if (pointsForUser === null) return { error: "Укажите доли в процентах." };
      basisPoints.set(id, pointsForUser);
      points += pointsForUser;
      const product = total * BigInt(pointsForUser);
      amounts.set(id, product / 10000n);
      remainders.push({ id, remainder: product % 10000n });
    }
    if (points !== 10000) return { error: "Сумма долей должна составлять 100%." };
    let remainder = total - [...amounts.values()].reduce((sum, item) => sum + item, 0n);
    remainders.sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1);
    for (let index = 0; remainder > 0n; index += 1, remainder -= 1n) {
      const id = remainders[index % remainders.length].id;
      amounts.set(id, amounts.get(id) + 1n);
    }
  } else {
    return { error: "Выберите способ распределения." };
  }

  return {
    splits: userIds.map((userId) => ({
      userId,
      amount: formatMoneyUnits(amounts.get(userId)),
      shareBasisPoints: basisPoints.has(userId) ? basisPoints.get(userId) : null,
    })),
  };
}

export function calculateBalances(expenses, settlements = []) {
  const totals = new Map();
  const add = (currency, userId, amount) => {
    if (!normalizeCurrency(currency) || typeof userId !== "string") throw new TypeError("Invalid finance ledger row.");
    const key = currency + ":" + userId;
    totals.set(key, (totals.get(key) ?? 0n) + amount);
  };
  for (const expense of expenses) {
    const currency = normalizeCurrency(expense.currency);
    const paid = parseMoneyUnits(String(expense.amount));
    if (!currency || paid === null || typeof expense.paidBy !== "string") throw new TypeError("Invalid expense row.");
    add(currency, expense.paidBy, paid);
    for (const split of expense.splits ?? []) {
      const share = parseMoneyUnits(String(split.amount));
      if (share === null) throw new TypeError("Invalid expense split.");
      add(currency, split.userId, -share);
    }
  }
  for (const settlement of settlements) {
    const currency = normalizeCurrency(settlement.currency);
    const amount = parseMoneyUnits(String(settlement.amount));
    if (!currency || amount === null || typeof settlement.fromUserId !== "string" || typeof settlement.toUserId !== "string") throw new TypeError("Invalid settlement row.");
    add(currency, settlement.fromUserId, amount);
    add(currency, settlement.toUserId, -amount);
  }
  const balances = [...totals.entries()].map(([key, units]) => {
    const separator = key.indexOf(":");
    const currency = key.slice(0, separator);
    const userId = key.slice(separator + 1);
    return { currency, userId, amount: formatMoneyUnits(units), units };
  });
  return balances.sort((a, b) => a.currency.localeCompare(b.currency) || a.userId.localeCompare(b.userId));
}

export function budgetUsage(planned, actual) {
  const plan = parseMoneyUnits(String(planned));
  const spent = parseMoneyUnits(String(actual));
  if (plan === null || plan <= 0n || spent === null || spent < 0n) return null;
  const remaining = plan - spent;
  const percent = Number((spent * 10000n) / plan) / 100;
  return { planned: formatMoneyUnits(plan), spent: formatMoneyUnits(spent), remaining: formatMoneyUnits(remaining), percent };
}
