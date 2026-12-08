<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## TWO project rules

1. TWO is a mobile PWA for couples. The user interface is in Russian.
2. Keep the premium editorial style: Ivory, Forest Green, muted Gold, Stone, Ink, expressive typography, and generous whitespace.
3. Before changing code, study the existing architecture and reuse its current solutions instead of creating parallel infrastructure.
4. Never print passwords, tokens, `.env.local` contents, backup-file contents, or other secrets in reports.
5. Do not delete or move user files without permission.
6. Never add `.env.local`, `Pass/`, backup copies, or private keys to Git.
7. Do not run production SQL or migrations, change production settings, commit, push, or deploy without separate user authorization.
8. Do not modify the production database during ordinary checks or tests.
9. After each logical stage, run the relevant tests, TypeScript, lint, and build checks.
10. Do not hide errors or report work as complete when checks have failed.
11. Make small, reviewable changes and report changed files and check results.
12. Ask before ambiguous or potentially dangerous actions.
