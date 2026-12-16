import { assertStagingApplicationConfig } from "../src/lib/staging-config-core.mjs";
import { sortMigrationFiles } from "./migration-queue-core.mjs";

export const STAGING_PREFLIGHT_REQUIRED_ENV = [
  "TWO_DEPLOYMENT_ENV", "APP_URL", "DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD",
  "STAGING_DB_HOST", "STAGING_DB_PORT", "STAGING_DB_NAME", "STAGING_DB_TARGETS", "PRODUCTION_DB_TARGETS",
  "STAGING_DB_SSL", "STAGING_DB_CA_FILE", "STAGING_DB_RUNTIME_ROLE", "STAGING_DB_MIGRATOR_ROLE",
  "STAGING_S3_ENDPOINT", "STAGING_S3_REGION", "STAGING_S3_BUCKET", "STAGING_S3_ACCESS_KEY_ID", "STAGING_S3_SECRET_ACCESS_KEY",
  "STAGING_SMTP_HOST", "STAGING_SMTP_PORT", "STAGING_SMTP_USER", "STAGING_SMTP_PASSWORD", "STAGING_SMTP_SANDBOX",
  "STAGING_SMTP_ALLOWED_RECIPIENTS", "STAGING_ACCESS_USER", "STAGING_ACCESS_PASSWORD", "STORAGE_CLEANUP_SECRET",
];

export function compareMigrationLedger(localVersions, registeredVersions) {
  const local = sortMigrationFiles(localVersions);
  if (!local.length || new Set(local.map(name => name.slice(0, 10))).size !== local.length) {
    throw new Error("The reviewed migration queue is empty or has a number collision.");
  }
  sortMigrationFiles(registeredVersions); // Validate syntax without reordering the received ledger.
  const registered = [...registeredVersions];
  const unknown = registered.filter(name => !local.includes(name));
  const duplicates = new Set(registered).size !== registered.length;
  const conflicts = registered.filter(name => local.some(file => file.slice(0, 10) === name.slice(0, 10) && file !== name));
  const mismatch = registered.findIndex((name, index) => name !== local[index]);
  const prefix = mismatch < 0 && registered.length > 0;
  return {
    local, registered, unknown, duplicates, conflicts, mismatch, prefix,
    pending: prefix ? local.slice(registered.length) : null,
    consistent: prefix && registered.length === local.length,
  };
}

export function compareLedgerExport(local, data) {
  if (data?.target_ok !== true || data.read_only !== true || !Array.isArray(data.versions) ||
      data.registered !== data.versions.length || data.registered > 500 || data.duplicates !== false) {
    throw new Error("Incomplete or unverified read-only ledger.");
  }
  return compareMigrationLedger(local, data.versions);
}

export function classifyStagingDatabaseState({ hasPublicObjects, hasJournal, hasBaselineMarker }) {
  if (![hasPublicObjects, hasJournal, hasBaselineMarker].every(flag => typeof flag === "boolean")) return { kind: "indeterminate", canInitialize: false };
  if (!hasPublicObjects && !hasJournal && !hasBaselineMarker) return { kind: "empty", canInitialize: true };
  if (hasPublicObjects && !hasJournal && hasBaselineMarker) return { kind: "baseline-only", canInitialize: false };
  if (hasPublicObjects && hasJournal && hasBaselineMarker) return { kind: "initialized", canInitialize: false };
  return { kind: "inconsistent", canInitialize: false };
}

export function buildStagingPreflight(env, { caFileExists, migrationFiles, staticSafety = {} }) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  const missing = STAGING_PREFLIGHT_REQUIRED_ENV.filter((name) => typeof env[name] !== "string" || env[name].length === 0);
  add("Обязательные переменные", missing.length ? "FAIL" : "PASS", missing.length ? `Отсутствуют: ${missing.join(", ")}` : "Все обязательные переменные заданы.");

  add("Окружение staging", env.TWO_DEPLOYMENT_ENV === "staging" ? "PASS" : "FAIL", env.TWO_DEPLOYMENT_ENV === "staging" ? "Маркер staging установлен." : "TWO_DEPLOYMENT_ENV должен быть staging.");
  add("Публичный origin", env.APP_URL === "https://stage.only-two.ru" ? "PASS" : "FAIL", env.APP_URL === "https://stage.only-two.ru" ? "APP_URL соответствует staging-домену." : "APP_URL должен быть https://stage.only-two.ru.");

  try {
    if (env.TWO_DEPLOYMENT_ENV !== "staging") throw new Error("TWO_DEPLOYMENT_ENV must be staging.");
    assertStagingApplicationConfig(env);
    add("Конфигурация приложения и production denylist", "PASS", "Цель БД, роли, origin, одноразовые флаги, S3, SMTP и защита доступа прошли проверку.");
  } catch (error) {
    add("Конфигурация приложения и production denylist", "FAIL", error instanceof Error ? error.message : "Проверка staging-конфигурации не пройдена.");
  }

  add("PostgreSQL TLS CA", caFileExists ? "PASS" : "FAIL", caFileExists ? "CA-файл найден в разрешённом каталоге certs/." : "CA-файл отсутствует или находится вне certs/.");
  try {
    const versions = sortMigrationFiles(migrationFiles);
    if (new Set(versions.map(name => name.slice(0, 10))).size !== versions.length) throw new Error("Duplicate migration number.");
    add("Локальная очередь миграций", versions.length ? "PASS" : "FAIL", versions.length ? `Найдено SQL-миграций: ${versions.length}; порядок имён корректен.` : "Каталог миграций пуст.");
  } catch {
    add("Локальная очередь миграций", "FAIL", "Имена файлов миграций имеют недопустимый формат.");
  }

  add("PWA и приватное кеширование", staticSafety.pwa ? "PASS" : "FAIL", staticSafety.pwa ? "Service worker не кеширует API/навигацию и содержит общий offline fallback." : "Статические проверки service worker не пройдены.");
  add("CSRF и доверенные origins", staticSafety.csrf ? "PASS" : "FAIL", staticSafety.csrf ? "Origin строится из конфигурации APP_URL без forwarded/Host fallback." : "Проверка CSRF исходников не пройдена.");
  add("Staging gate и health route", staticSafety.proxy && staticSafety.health ? "PASS" : "FAIL", staticSafety.proxy && staticSafety.health ? "Пути защищены; исключения ограничены пустым health check и Bearer cleanup endpoint." : "Проверка proxy/health route не пройдена.");

  add("Состояние PostgreSQL, ledger и RLS", "BLOCKED", "Не проверено: нужен отдельный явно включённый read-only preflight к staging PostgreSQL.");
  add("S3 CORS и bucket policy", "BLOCKED", "Требуют проверки в панели: только stage origin/POST, приватный бакет, доступ к two-test-integration и отказ для остальных бакетов.");
  add("Фактические права S3 credentials", "BLOCKED", "Не проверены сетью: владелец должен подтвердить разрешения бакетов в панели Timeweb; preflight не обращается к production-бакету.");
  add("SMTP sandbox", "BLOCKED", "Конфигурация и allowlist проверены локально, но изоляция провайдера требует подтверждения sandbox/recipient restriction владельцем.");
  add("Домен, TLS и health check Timeweb", "BLOCKED", "Требуют отдельного staging deployment и проверки в панели/браузере.");
  return checks;
}

export function appendDatabasePreflight(checks, { connection, ledger }) {
  checks.push({ name: "Staging PostgreSQL identity", status: "PASS", detail: `Подключение подтверждено; база ${connection.database}; роль runtime проверена.` });
  checks.push({ name: "Схема и права runtime-роли", status: "PASS", detail: "Обязательные таблицы/столбцы и ограничения runtime-роли прошли read-only проверку." });
  checks.push({ name: "RLS и member-limit trigger", status: "PASS", detail: "FORCE RLS, политики, триггер и свойства ролей проверены read-only." });
  const details = ledger.consistent
    ? `Ledger соответствует очереди (${ledger.registered.length} версий).`
    : ledger.prefix ? `Ожидают применения ${ledger.pending.join(", ")}.` : "Не подтверждён непрерывный префикс очереди.";
  checks.push({ name: "Migration ledger", status: ledger.consistent ? "PASS" : "FAIL", detail: details });
  return checks;
}

export function appendEmptyDatabasePreflight(checks, { connection }) {
  checks.push({ name: "Staging PostgreSQL identity", status: "PASS", detail: `Подключение подтверждено; база ${connection.database}; роль runtime проверена.` });
  checks.push({ name: "Состояние схемы", status: "PASS", detail: "Схема public пуста; migration journal и baseline marker отсутствуют. Изменения не выполнялись." });
  checks.push({ name: "Migration ledger", status: "BLOCKED", detail: "Журнал ещё не создан; проверка версий станет доступна после отдельно подтверждённой инициализации." });
  checks.push({ name: "RLS и member-limit trigger", status: "BLOCKED", detail: "Таблиц ещё нет; проверка RLS станет доступна после отдельно подтверждённой инициализации." });
  return checks;
}

export function appendBaselineOnlyPreflight(checks, { connection }) {
  checks.push({ name: "Staging PostgreSQL identity", status: "PASS", detail: `Подключение подтверждено; база ${connection.database}; роль runtime проверена.` });
  checks.push({ name: "Состояние схемы", status: "BLOCKED", detail: "Baseline marker есть, migration journal отсутствует; требуется расследование. Запуск init или очереди запрещён." });
  checks.push({ name: "Migration ledger", status: "BLOCKED", detail: "Журнал ещё не создан; версии миграций не зарегистрированы." });
  checks.push({ name: "RLS и member-limit trigger", status: "BLOCKED", detail: "Проверка полной схемы остановлена." });
  return checks;
}

export function renderStagingPreflight(checks) {
  return checks.map(({ name, status, detail }) => `${status.padEnd(7)} ${name}: ${detail}`).join("\n");
}

export function stagingPreflightExitCode(checks) {
  return checks.some((check) => check.status !== "PASS") ? 1 : 0;
}
