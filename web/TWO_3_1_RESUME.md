# TWO 3.1 — точка продолжения

- Ветка: `codex/two-3-1`.
- HEAD: `26ead0fbeee199f85836968c3de89c8e8f25987c`.
- Рабочее дерево: много существующих незакоммиченных изменений из предыдущих этапов; не сбрасывать, не очищать и не восстанавливать файлы через checkout.
- Последний завершённый этап: локальная реализация Web Push и полный локальный регрессионный прогон; 224 теста прошли, 0 упало, 3 opt-in теста skipped; TypeScript, lint, build и diff-check прошли. Build выдал нефатальные `Couldn't load fs/zlib`; причина не подтверждена, целевой Linux/Node.js 22 не запускался.
- Текущий этап: ожидание отдельного решения владельца о staging preflight/миграциях и дальнейшей физической приёмке. Сводка этапов A–J есть в `TWO_3_1_OVERNIGHT_PLAN.md` и `TWO_3_1_OVERNIGHT_REPORT.md`.
- Запрещено: внешние подключения и изменения staging/production, миграции, реальные SMTP/push доставки, Timeweb/DNS, push/merge/deployment. Не читать `.env.local`.
- Stage A code path готов к локальной проверке; scheduler/реальная доставка и significant partner notifications остаются незавершёнными.
- Блокеры: неприменённые миграции 0912–0918; staging DB/RLS/API/S3/SMTP integration; Linux Node.js 22 HEIC; browser E2E; физические iPhone; notification scheduler; старые thumbnail backfill.
- Следующие действия: проверить migration/schema preflight на отдельной staging базе и получить отдельное разрешение на применение миграций 0912–0918; затем выполнить интеграционные API/PostgreSQL/S3/SMTP/Push сценарии, Linux Node.js 22 build и двух-iPhone acceptance. До этого статус остаётся NOT READY; не применять миграции и не деплоить без отдельного разрешения владельца.
