# TWO 3.1 — автономный план подготовки release candidate

Рабочая ветка: `codex/two-3-1`. План не разрешает работу с внешними базами, S3, SMTP, Timeweb или production. Изменения в рабочей копии до начала плана сохранены.

## Этапы и критерии

| Этап | Задачи | Критерий / ограничение | Статус |
| --- | --- | --- | --- |
| A | Уведомления, настройки и Web Push | Код/schema/API/worker/SW/fake transport есть; scheduler и significant-partner notifications остаются блокерами | Частично; локальный code path готов |
| B | Сверить авторизацию, пару, профиль, главную, календарь, воспоминания, коллекцию, поездки, финансы и уведомления | Матрица UI/API/storage/edit/delete/test/external blocker | Матрица создана; user flows на staging не выполнены |
| C | Дизайн-система, контраст, адаптивность и reduced motion | AST/CSS tests; browser/computed-style отдельно маркируются | Статические проверки есть; нет browser/physical acceptance |
| D | Изолированные API/E2E тесты | Синтетические, без staging/production | Unit/static есть; API smoke/PG/S3 skipped; Playwright E2E не настроен |
| E | Build warnings, HEIC и старые миниатюры | Локальные fixtures; backfill должен быть dry-run и ограниченным | HEIC проверен Windows Node 26; warning проверяется финальным build; backfill отсутствует; Linux 22 не проверен |
| F | Manifest, SW, private cache, logout и обновление с TWO 3.0 | Локальные проверки; физическую установку делает владелец | Cache/update/push handlers покрыты unit/static; два iPhone не проверялись |
| G | Миграции 0912–0918, schema guards и совместимость | Статический анализ/tests; внешние миграции запрещены | Статические проверки есть; применение к фактической схеме не выполнено |
| H | Targeted качество/безопасность и зависимости | Подтверждённые локальные P0/P1 исправить | Только ограниченная локальная проверка; внешние проверки skipped |
| I | Полный regression suite | `npm.cmd test`, TypeScript, lint, build, diffcheck; external skipped явно | Завершён: 224/0/3; TS/lint/build/diffcheck PASS; см. финальный отчёт |
| J | RC, deployment/rollback, env и iPhone acceptance | Не обещать readiness без интеграций | Документы подготовлены; acceptance блокеры перечислены, staging/production readiness не подтверждены |

## Порядок приоритетов

1. Сначала уведомления, Web Push и надёжность фоновой очереди.
2. Затем исправить подтверждённые функциональные пробелы по матрице B.
3. Проверить image warning/backfill, PWA и миграции.
4. Повторить все локальные тесты.
5. Составить фактический release-candidate отчёт с блокерами и точкой передачи владельцу.

## Запрещённые операции

Production/staging PostgreSQL, S3 и SMTP не использовать; миграции не запускать; реальные письма/push не отправлять; DNS/Timeweb не менять; push/merge/deployment не выполнять. Локальный commit возможен только для полностью проверенного изолированного изменения и не должен включать несвязанные pre-existing изменения; при сомнении оставить дерево незакоммиченным.
