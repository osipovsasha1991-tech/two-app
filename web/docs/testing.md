# TWO — тестирование и локальный release gate

## Локальный изолированный стенд

Полный локальный прогон использует Docker Compose: PostgreSQL 19, приватное S3-совместимое RustFS, Mailpit, приложение в Linux Node.js 22, Caddy с локальным TLS и Playwright Chromium/WebKit. Сеть сервисов внутренняя; опубликованные порты привязаны к `127.0.0.1`. Используются только сгенерированные синтетические реквизиты и тестовые данные. Production/staging DB, S3, SMTP и их `.env.local` не используются.

Создать локальную конфигурацию один раз и выполнить полный gate:

```powershell
npm.cmd run local:env
npm.cmd run local:release-gate
```

`local:env` создаёт игнорируемый `.env.integration.local` с одноразовыми локальными значениями. Не копируйте этот файл в отчёты или Git. Release gate выполняет шаги по порядку и останавливается при первой ошибке:

1. запускает только фиксированный локальный Compose stack;
2. создаёт приватный локальный bucket;
3. запускает unit/source тесты, PostgreSQL, S3 и Mailpit. На чистой БД PostgreSQL-тест проверяет обновление предыдущей версии схемы;
4. завершает инициализацию локальной БД и сверяет журнал миграций;
5. запускает приложение в Linux Node.js 22 и ждёт готовности контейнера;
6. из test-runner ждёт HTTP 204 от `https://two.test:13443/api/health` через Caddy с проверкой TLS (до 60 секунд), затем один раз выполняет API smoke;
7. выполняет двухпользовательский E2E в Chromium desktop, Chromium iPhone 15 Pro Max, WebKit iPhone 16 Pro Max и компактном WebKit mobile.

Для отдельных операций:

| Команда | Действие |
| --- | --- |
| `npm.cmd run local:up` | Запуск локальных сервисов |
| `npm.cmd run storage:local:init` | Создание локального приватного bucket |
| `npm.cmd run local:integration` | Unit и локальные PostgreSQL/S3/Mailpit/API проверки |
| `npm.cmd run db:local:init` | Инициализация только фиксированной local-integration базы |
| `npm.cmd run db:local:state` | Read-only сверка локальной схемы и migration ledger |
| `npm.cmd run local:app:start` | Запуск локального приложения |
| `npm.cmd run local:postgres` | Только PostgreSQL integration suite |
| `npm.cmd run local:s3` | Только RustFS integration suite |
| `npm.cmd run local:mailpit` | Только Mailpit integration suite |
| `npm.cmd run local:e2e` | Только Playwright E2E |
| `npm.cmd run local:stop` | Остановка локальных контейнеров без удаления томов |
| `npm.cmd run local:reset` | Удаление только именованных локальных тестовых томов после отдельного интерактивного подтверждения |

Не запускайте сброс, если хотите сохранить локальные тестовые записи для повторной диагностики. Никакая команда локального стенда не принимает адреса или SQL через CLI; фиксированные targets проверяются guard-ом.

## Обычные проверки

```powershell
npm.cmd test
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
git diff --check
```

При запуске вне Compose `npm test` исполняет локальные unit/source tests и SMTP loopback test. PostgreSQL, локальные S3, Mailpit API и Timeweb S3 тесты без соответствующих явно заданных test-only флагов пропускаются. Пропущенный тест не считается интеграционным PASS. Полный локальный Compose gate выше запускает разрешённые локальные интеграции и API smoke.

## Что проверяет каждая интеграция

### PostgreSQL

`tests/integration/postgres.test.mjs` выполняется на отдельной локальной PostgreSQL 19, с раздельными migrator и runtime ролями и TLS `verify-full` с локальным CA. Suite моделирует предыдущий релиз до `2026120918_notification_web_push.sql`, применяет более новые миграции по порядку, повторно запускает очередь, проверяет ledger, привилегии runtime-роли, ENABLE/FORCE RLS, изоляцию независимых пар, создание/сохранение фото-метаданных, альбомы и календарные связи, конкурентное присоединение к паре, уведомления и cleanup outbox. Она включает регрессию PostgreSQL `42501` для targeted `ON CONFLICT` при скрытой RLS-строке и проверяет безопасный targetless conflict.

`db:local:init` дополнительно проверяет чистую инициализацию и полный schema-state. Эти команды рассчитаны только на именованную disposable локальную базу `two_local_test`; они не используют staging `two_stage`, integration `default_db` из Timeweb или production.

### S3 и изображения

`tests/integration/local-s3.test.mjs` работает только с приватным `two-local-integration` на локальном RustFS. В Linux Node.js 22 проверяются JPEG, PNG, WebP и нормализация HEIC/HEIF в JPEG, размер миниатюр, PDF bytes, чтение, приватность без credentials и удаление синтетических объектов. `tests/e2e/two-user-flow.spec.ts` проверяет через API создание общей и личной фотографий, видимость для обоих участников пары, запрет доступа к приватной фотографии партнёра и недоступность фотографии другой пары.

Suite `test:integration:s3` для удалённого Timeweb S3 в локальный gate не включается и здесь не запускалась. Для неё требуются отдельные разрешённые тестовые credentials и приватный тестовый бакет; production bucket запрещён.

### SMTP, API и E2E

Mailpit перехватывает локальные письма; письма реальным получателям не отправляются. Проверяются Email-first регистрация двух пользователей, подтверждение email, повторная отправка, неверный пароль, восстановление пароля, смена пароля и повторный вход. Прямой SMTP suite проверяет русское тело письма и отказ при недоступном локальном SMTP.

API smoke разрешает loopback либо исключительно фиксированный HTTPS origin `https://two.test:13443` при явном `local-integration` подтверждении. Он проверяет публичность/границы auth, Origin/CSRF и отказ без сессии. Произвольный внешний URL отклоняется.

Playwright использует независимые browser contexts. Двухпользовательский сценарий проверяет пару и одноразовое приглашение, профили и памятные даты, счётчик дней, календарь и главную, фотографии/альбомы, поездку через декабрь/январь, бронирование и PDF, задачу, совместный расход, уведомления/Web Push test transport, сохранность после обновления/повторного входа и изоляцию третьего пользователя. PNG/PDF и учетные данные синтетические. Успешные скриншоты сохраняются в `test-results/e2e-docker/` и не включаются в Git.

## Linux и GitHub Actions

`Dockerfile.local-integration` закреплён на Linux Node.js `22.24.0`; интеграции и браузеры используют отдельные фиксированные образы. Workflow `.github/workflows/ci.yml` выполняет TypeScript и ESLint на Node.js 22, генерирует только эфемерную локальную конфигурацию и запускает тот же Compose release gate. В workflow нет `deploy`, миграций на staging/production и секретов проекта.

## Отдельные ручные проверки

- Удалённый Timeweb S3 integration и реальные провайдерские права не подтверждаются RustFS и требуют отдельного тестового бакета.
- Физическая установка PWA, safe-area, push permissions и offline-переходы на настоящих iPhone не заменяются эмуляцией WebKit/Chromium.
- Production/Timeweb окружение не проверяется локальным release gate; перед production остаются отдельные операторские проверки и release steps.
- GitHub Actions workflow должен быть фактически запущен после публикации изменений; локально проверяется только эквивалентный Compose gate.

## Diagnostics и health endpoints

- `GET /api/health` — liveness `HTTP 204`, не открывает соединений с сервисами.
- `GET /api/health/readiness` — проверяет PostgreSQL `SELECT 1`, возвращает `204/503` без деталей.
- `POST /api/internal/service-diagnostics` требует `SERVICE_DIAGNOSTICS_SECRET`; он проверяет DB SELECT, S3 `HeadBucket` и SMTP `verify()` без отправки писем и не выводит адреса, SQLSTATE, provider response или секреты.
- Диагностика сообщает ограниченные `PASS`, `DEGRADED`, `FAIL`, `SKIP` или `NOT_CONFIGURED`; она не заменяет тестирование worker scheduler и реальных внешних провайдеров.

Не вызывайте production/staging diagnostics во время локальной проверки. Диагностика этих окружений требует отдельного решения владельца.
