# TWO 3.3.2 — Service Reliability & Integration Testing

## Итог

**Статус: NOT READY для полного тестового/production-релиза.** Локальные unit/source-проверки, сборка и browser smoke прошли. Полный PostgreSQL, S3 и API integration release gate намеренно не запускался: в окружении нет подтверждённой disposable PostgreSQL/S3-конфигурации и отдельного локального API fixture. Пропущенные интеграции не считаются успешными.

Работа выполнена в `codex/two-3-3-2-travel`. Production PostgreSQL, S3 и SMTP не использовались; SQL и миграции не запускались. SMTP-проверка работала только с локальным loopback-приёмником. Новых production-переменных в `.env.local` не задавали.

## Что проверено и изменено

### Тестовое покрытие

- Разделены unit/source проверки и реальные сервисные сценарии. Наличие SQL или фрагмента компонента в тесте само по себе не считается доказательством интеграции.
- PostgreSQL harness использует отдельные migration и runtime login, проверяет свойства runtime-роли, применяет очередь миграций с предыдущей версии `2026120918`, затем новые миграции, повторный запуск и пользовательские операции от имени runtime-роли.
- API smoke по-прежнему проверяет только локальные unauthenticated/Origin границы; он не заменяет сценарий двух зарегистрированных пользователей.
- Browser smoke проверяет публичную оболочку, Email-first форму, liveness, отсутствие горизонтальной прокрутки и изоляцию двух browser contexts. Это не полный сценарий пары и не доказательство изоляции PostgreSQL-сессий.

### Надёжность и диагностика

- Добавлены раздельные liveness (`/api/health`), readiness (`/api/health/readiness`) и закрытая service diagnostics (`POST /api/internal/service-diagnostics`). Readiness проверяет ограниченный `SELECT 1`; диагностика проверяет DB, S3 через `HeadBucket` и SMTP через `verify()` без отправки письма. Ответы содержат фиксированные статусы/категории и не включают исходные ошибки или адреса инфраструктуры.
- Проверка объектного хранилища и SMTP не равна успешной загрузке объекта или доставке письма. Очереди планировщика и cleanup находятся в отдельных процессах, поэтому диагностика помечает их `SKIP`.
- Расширены тесты supervisor: ожидание готовности, падение и перезапуск Next, single-flight планировщика, таймаут/отмена запроса, SIGINT/SIGTERM и безопасные логи.
- Добавлен локальный SMTP TCP sink. Интеграционный тест реально отправляет MIME-сообщение в loopback, проверяет русское тело, recipient allowlist и недоступный транспорт; наружу письмо не уходит.
- Добавлен Playwright smoke для desktop Chromium, мобильной эмуляции Chromium и WebKit. Найденная причина первого WebKit-сбоя — `upgrade-insecure-requests` переводила HTTP loopback-ресурсы тестового сервера на HTTPS. Теперь директива включается для HTTPS `APP_URL`, а локальный HTTP E2E её не получает; для некорректного/пустого адреса поведение остаётся fail-closed.
- Создан локальный release gate, который сначала требует явного разрешения и exact allowlist для disposable PostgreSQL, тестового S3 и localhost API/E2E. Без них прекращает работу до запуска тестов и подключений.
- Добавлен GitHub Actions workflow без deploy-шага: Node.js 22, disposable PostgreSQL service, ограниченные роли, статические проверки, PostgreSQL integration и браузерный smoke. Сам workflow в GitHub не запускался.

## Проверки

| Проверка | Результат |
| --- | --- |
| `npm.cmd test` | **319 прошли, 0 упали, 3 пропущены** из 322 тестов |
| `npx.cmd tsc --noEmit` | **PASS** |
| `npm.cmd run lint` | **PASS**, предупреждений после правки нет |
| `npm.cmd run build` | **PASS**, Next.js 16.5.0; сборка выполнена с локальными недействительными DB/SMTP/S3 endpoints |
| `npm.cmd run test:e2e` | **6 passed**: Chromium desktop, Chromium mobile emulation, WebKit mobile emulation |
| `npm.cmd run test:e2e:install` | **PASS**, Chromium и WebKit локальные browser binaries установлены |
| `git diff --check` | **PASS**; Git сообщил только о будущей нормализации LF/CRLF в двух прежних диагностических файлах |
| `node scripts/release-gate.mjs` без integration-конфигурации | **BLOCKED как задумано**; не запускал тесты и не подключался к сервисам |

Локальная машина использует Node.js 26.14.0, а не Linux Node.js 22. Поэтому Linux/Node 22 совместимость **подготовлена workflow-ом, но фактически не подтверждена**.

## Не выполнено / блокеры

1. **PostgreSQL integration не запускался.** На машине нет Docker/Podman и отсутствуют явные переменные disposable test DB. Нельзя подтвердить реальное применение очереди, `schema.sql` parity, ограничения runtime-role, RLS под двумя парами, конкурентные транзакции и воспроизведение SQLSTATE `42501`.
2. **S3 integration не запускался.** Не подключались к Timeweb S3 и не использовали удалённые credentials без отдельного подтверждения. Нет локального S3-совместимого сервиса; реальные lifecycle, приватность, ошибки и cleanup outbox остаются непроверенными.
3. **Полный двухпользовательский E2E не реализован и не пройден.** Нужны одновременно disposable PostgreSQL, локальный перехватываемый SMTP с проверяемыми ссылками и отдельный приватный тестовый S3. Сейчас E2E — только browser smoke; он не выполняет регистрацию, приглашение, загрузку фото/PDF, поездку, расход или уведомление.
4. **SMTP auth journey не проверен.** Loopback-тест подтвердил SMTP sender и кодирование русского MIME, но не проверял API регистрации, подтверждение/повторную отправку, восстановление пароля и одноразовость токенов.
5. **API smoke пропущен.** Для него нужен работающий локальный app, заданный только на `127.0.0.1`, с изолированной тестовой конфигурацией.
6. **Мобильные тесты эмулируются.** Физические iPhone 15 Pro Max и iPhone 16 Pro Max, PWA install, нижняя навигация при реальных safe-area и потеря сети не проверялись.
7. **GitHub Actions не запускался.** Требуется первый CI run на Linux Node.js 22; он должен подтвердить доступность образа PostgreSQL 19, привилегии CI мигратора и успешность реального PostgreSQL suite.

## Команды

Локальные проверки без внешних сервисов (из `C:\Two\web`):

```powershell
npm.cmd run test:unit
npm.cmd run test:integration:smtp
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
$env:TWO_E2E_APP_URL = 'http://127.0.0.1:39177'
npm.cmd run test:e2e
Remove-Item Env:TWO_E2E_APP_URL
git diff --check
```

PostgreSQL/S3/API commands существуют, но допустимы только после подтверждения отдельной одноразовой цели и точного allowlist. Полный gate запускается как `npm.cmd run release:gate`; без `TWO_RELEASE_GATE_FULL=1`, disposable DB, runtime-role, private test bucket и localhost app он должен отказать до любых подключений. Не задавайте production или staging application credentials как test target.

Linux equivalents: `npm run test:unit`, `npm run test:integration:smtp`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, `TWO_E2E_APP_URL=http://127.0.0.1:39177 npm run test:e2e`, `git diff --check`.

## Изменённые файлы

- `.github/workflows/ci.yml`
- `TWO_3_3_2_SERVICE_RELIABILITY_REPORT.md`
- `web/.env.example`, `web/.gitignore`, `web/README.md`, `web/docs/operations.md`, `web/docs/testing.md`
- `web/next.config.ts`, `web/package.json`, `web/package-lock.json`, `web/playwright.config.ts`
- `web/scripts/diagnose-production-photo-permissions.mjs`, `web/scripts/e2e-server.mjs`, `web/scripts/production-supervisor.mjs`, `web/scripts/release-gate-core.mjs`, `web/scripts/release-gate.mjs`
- `web/src/app/api/health/readiness/route.ts`, `web/src/app/api/internal/service-diagnostics/route.ts`
- `web/src/lib/mailer.ts`, `web/src/lib/object-storage.ts`, `web/src/lib/security-headers-core.mjs`, `web/src/lib/service-diagnostics-core.mjs`
- `web/tests/e2e-server.test.mjs`, `web/tests/e2e/app-shell.spec.ts`, `web/tests/helpers/smtp-sink.mjs`, `web/tests/integration/postgres.test.mjs`, `web/tests/integration/smtp.test.mjs`, `web/tests/production-photo-diagnostics.test.mjs`, `web/tests/production-supervisor.test.mjs`, `web/tests/release-gate.test.mjs`, `web/tests/security-core.test.mjs`, `web/tests/service-diagnostics.test.mjs`

Изменения в `web/scripts/diagnose-production-photo-permissions.mjs` и `web/tests/production-photo-diagnostics.test.mjs` уже находились в рабочей копии до начала этой задачи; они сохранены отдельным локальным коммитом. Reliability-изменения и этот отчёт зафиксированы отдельным локальным коммитом. Ветка после фиксации чистая. Push, merge и deployment не выполнялись.
