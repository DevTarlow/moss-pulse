# AGENTS.md

Guidelines for AI coding agents working in **Moss Pulse**.

## Development & Git Workflow

- **Local development:** Run `npm run dev` (Vite UI on `http://127.0.0.1:4173` + Fastify API on `:4174` with `tsx watch`). Use `npm run demo` when working without a live `llama-server` or NVIDIA GPU.
- **Verification:** Run `npm run typecheck` and `npm test` after edits. Run `npm run verify` (typecheck, Vitest, production build, and Playwright e2e) before wrapping up larger changes or releases.
- **CI:** GitHub Actions runs `npm run verify` on every push and pull request using the bundled Chromium and the mock `llama-server`; live specs are opt-in via `MOSS_PULSE_LIVE_URL`.
- **Committing:** Commit completed, verified work locally at the end of a task with a clear, concise message.
- **Pushing:** **Do not run `git push`** unless the user explicitly asks you to push.

## Keeping `README.md` & `AGENTS.md` Current

- Whenever a change affects anything covered by `README.md` (CLI scripts, UI behavior, API routes, environment variables, project layout, or requirements), update `README.md` so it stays accurate to the current build. If no `README.md` exists, create a clear, public-facing one.
- Do not rewrite existing `README.md` content unnecessarily — weave updates in cleanly and match the existing voice.
- Apply this same rule to `AGENTS.md` whenever development, testing, or release workflows change.

## Local Runtime & Ignored Files

- Never commit local runtime data or local agent skills (`data/`, `.e2e-data/`, `.npm-cache/`, `dist/`, `.agents/`).
- Demo recordings under `screenshots/videos/` are local-only; host them as GitHub Release assets and link them from `README.md` instead of committing MP4s.
