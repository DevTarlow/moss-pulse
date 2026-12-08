# Moss Pulse

**Local inference telemetry & lab bench for `llama.cpp`.**

Moss Pulse is a small, local-first instrument for a `llama-server` on Linux. It
reads the machine while the model works: GPU utilization, VRAM, power and
temperature from `nvidia-smi`; CPU, RAM and swap from `/proc`; then exact prompt
eval and decode throughput from llama.cpp's own timings. Prompts and repeatable
lab suites stream into a calm reading surface, every completed step is written
to SQLite, and any past run can be pinned as a ghost baseline for comparison.

![Moss Pulse idle instrument](screenshots/pulse-idle.png)

---

## What it does

- **Model auto-discovery & engine telemetry** from `/props`, `/v1/models`, `/slots`, and Prometheus `/metrics` — filename, quantization, context size, parameter count, active/deferred slots, KV-cache hit ratio, chat-template family and tool support.
- **Streaming inference with exact timings** — `<think>` blocks (and `reasoning_content` deltas) are separated into a collapsible reasoning card; TTFT, client inter-token latency percentiles (`ITL p50/p95/p99`), `TPOT` (`ms/tok`), network overhead, and `cache_n` (KV-cache hits) are captured alongside llama.cpp's `prompt_per_second` / `predicted_per_second`.
- **Remote-aware hardware telemetry** from one persistent `nvidia-smi` process plus `/proc/stat` and `/proc/meminfo`, sampled every 500 ms over SSE. CPU-only machines get an honest fallback, and non-loopback targets (with `MOSS_PULSE_ALLOW_REMOTE=1`) clearly separate local-host GPU/CPU sensors from the remote inference engine.
- **Repeatable lab & calibration suites** (`suites/core-lab-v1.json` for Python CLI generation, verified reasoning trap, and strict tool-call schema validation; `suites/bench-sweep-v1.json` for `llama-bench`-style `pp512`–`pp16384` + `tg128` context scaling).
- **Standard Benchmark Mode** — run deterministic calibration sweeps (excluded warmup + N measured iterations with `p50`, `mean ± σ`, `p95`, and `CV %`), context-length scaling sweeps, or multi-slot concurrency checks with `cache_prompt=false` and fixed `seed`.
- **A custom SVG pulse** — 60 fps polyline with a sage gradient fill and an
  optional dashed ghost overlay from a pinned baseline.
- **SQLite lab notebook** — WAL-mode `runs` table, sortable by decode speed,
  prompt speed, TTFT or peak VRAM; pin any row as the comparison baseline.
- **`llama-server` logs** — live `journalctl` tail or a configurable log file,
  right inside the drawer.
- **Export Lab Card** — copies a GitHub-flavored Markdown table and downloads a
  2× high-DPI PNG summary card in the Moss AI Studio palette.

No cloud calls, no analytics, no remote fonts, no charting libraries.

## Requirements

- Linux with Node.js **22.12+** (Node 24 is used here).
- A running `llama.cpp` `llama-server`, usually on `http://127.0.0.1:8080`.
- *Optional:* an NVIDIA driver with `nvidia-smi` for the GPU strip.
- *Optional:* `journalctl` access for the default log source, or point the drawer
  at a `.log` file instead.

## Quick start

```bash
npm install
npm run dev
```

Open **http://127.0.0.1:4173**. The top ribbon shows the connection pill; if
`llama-server` is listening on the default URL, the model badge fills in
automatically. The URL is editable in the header and is remembered in
`data/settings.json`.

### Start `llama-server`

```bash
llama-server \
  -m /path/to/model-Q4_K_M.gguf \
  --host 127.0.0.1 --port 8080 \
  --ctx-size 8192 \
  -ngl 99 \
  --jinja
```

- `--jinja` enables the model's chat template, which the strict tool-call suite
  step needs.
- Reasoning models either stream `reasoning_content` (llama.cpp
  `--reasoning-format deepseek`) or inline `<think>…</think>` tags. Moss Pulse
  handles both and shows the reasoning separately from the final answer.
- `--reasoning-format none` will leave think markup in the content; it is still
  parsed when the model emits tags itself.

For a quick check from this repository:

```bash
curl -s http://127.0.0.1:8080/props | head -c 400
```

## Demo mode (no GPU or llama-server required)

```bash
npm run demo
```

This starts:

- a dependency-free **mock llama-server** (same `/props`, `/v1/models` and
  streaming `/v1/chat/completions` contract, including `usage` and `timings`) on
  `127.0.0.1:8080` — if 8080 is already occupied it falls back to
  `18080`–`18083`,
- the Fastify API with a simulated GPU feed and simulated `llama-server` logs on
  `127.0.0.1:4174`,
- the Vite UI on **http://127.0.0.1:4173**.

Simulated data is labelled with `DEMO` chips. Demo state lives in
`data/demo/`, so it never mixes with real runs. Use `MOCK_LLAMA_PORT` and
`MOCK_LLAMA_TPS` to change the mock server's port or token pacing.

## Demo recordings

1.0x captures against MiniCPM5-15B-A2.5B-Q4_K_M on `llama.cpp`. The MP4s are
hosted on the [Releases page](https://github.com/DevTarlow/moss-pulse/releases/tag/v0.1.0)
rather than in the clone:

- [Runtime demo · 262k context](https://github.com/DevTarlow/moss-pulse/releases/download/v0.1.0/moss-pulse-demo-262k.mp4)
- [Runtime demo · 32k context](https://github.com/DevTarlow/moss-pulse/releases/download/v0.1.0/moss-pulse-demo-32k.mp4)
- [Core Lab v1 suite run · 256k context](https://github.com/DevTarlow/moss-pulse/releases/download/v0.1.0/moss-pulse-core-lab-256k.mp4)

## Production build

```bash
npm run build     # typecheck + compile server to dist/server + Vite client to dist/client
npm start         # Fastify serves the built UI on http://127.0.0.1:4173
```

`npm run dev` puts Vite on `:4173` with an `/api` proxy to Fastify on `:4174`.
`npm start` serves the built bundle directly from Fastify on `:4173`. Both bind
loopback only.

## The instrument

**Top ribbon.** Model badge with quantization, context size, chat-template family
and tool support; editable server URL and connection pill; GPU strip (utilization,
VRAM, power, temperature) with thin sage bars that turn terracotta above 80 °C or
95 % VRAM; system strip (CPU %, RAM, swap).

**Runner (left).** Switch between **Single prompt**, **Lab suite**, and **Benchmark**. Lab suites list their steps, kinds, sampling temperatures and token caps, with an optional **Max tokens** override; **Benchmark** runs deterministic calibration sweeps (warmup + N iterations with `p50 / σ / CV %`), context-length scaling sweeps (`512` to `32k` clamped to `n_ctx`), or parallel concurrency checks with `cache_prompt=false` and fixed `seed`. Streaming output separates the muted reasoning card from the final response, renders fenced code blocks (pure-JSON and OpenAI `tool_calls` outputs are pretty-printed), shows `expect` validation chips, and flags token-limit truncations (`finish_reason: length`) without collapsing the reasoning trace. `Run` is also `⌘/Ctrl+Enter`; `Esc` stops a running bench.

**Pulse (right).** Large monospace decode (`tg`) readout, prompt eval (`pp`), TTFT, total tokens split by thinking/output, elapsed time, plus `TPOT`, `ITL p50/p95`, KV-cache hit count, overhead/efficiency (`tok/s/W`), calibration summary statistics, the live pulse sparkline, peak envelope, and the pinned baseline chip (with provenance mismatch flags if model, quant, context, or host differ).

**Drawer (bottom).** Tab 1 tails server logs (journal unit or file path, retry,
follow, clear). Tab 2 is the SQLite run history — sort by TG, PP, TTFT, VRAM or
time, and pin any row as the baseline. Pinned rows are highlighted and their
throughput series becomes the dashed ghost on the pulse.

**Lab card export.** `Export lab card` copies a Markdown table (ready for
`mossaistudio.com/lab/`) to the clipboard and downloads
`moss-pulse-lab-<suite>-<timestamp>.png`, a 2400 px-wide cream summary card with
the headline metrics, pulse trace, per-step table and peak envelope.

## Data & privacy

| Path | Contents |
| --- | --- |
| `data/moss-pulse.db` | WAL-mode SQLite run history (`runs` table) |
| `data/settings.json` | llama-server URL, log source, pinned baseline id |

There is no telemetry, no account, no remote asset and no cloud request. The
only network traffic is the HTTP/SSE conversation with the configured
`llama-server`. URLs are restricted to loopback unless
`MOSS_PULSE_ALLOW_REMOTE=1` is set. Even then, link-local targets
(`169.254.0.0/16`, `fe80::/10`) and cloud metadata endpoints are always
refused, so the URL setting can't be aimed at an instance-metadata service.

Delete `data/` to start a fresh notebook.

## API

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | version, uptime, DB path, simulation flag |
| `GET /api/model-props?baseUrl=` | probe `/props` + `/v1/models`, parse model metadata |
| `GET /api/telemetry` | SSE telemetry frames every 500 ms |
| `GET /api/logs` | SSE llama-server log status + lines |
| `POST /api/logs/retry` | restart the current log tail |
| `POST /api/run` | start a single or suite run; responds with an SSE event stream |
| `POST /api/run/:id/stop` | abort a live run |
| `GET /api/runs?sort=&dir=&limit=` | run history (whitelisted sort columns) |
| `GET /api/runs/:id` | one run |
| `GET/POST/DELETE /api/baseline` | read, pin or clear the comparison baseline |
| `GET /api/suites` | validated lab suites + loader warnings |
| `GET/PUT /api/settings` | persisted app settings |

Run SSE events: `run.started`, `step.started`, `step.delta`, `step.progress`,
`step.sample`, `step.metrics`, `step.saved`, `run.completed`, `run.stopped`,
`run.error`. Telemetry, log and runner events are typed in
[`shared/types.ts`](shared/types.ts).

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `MOSS_PULSE_PORT` | `4174` dev / `4173` via `npm start` | API/UI port |
| `MOSS_PULSE_HOST` | `127.0.0.1` | bind address |
| `MOSS_PULSE_DATA_DIR` | `data` | data directory |
| `MOSS_PULSE_DB` | `<data>/moss-pulse.db` | SQLite path |
| `MOSS_PULSE_BASE_URL` | `http://127.0.0.1:8080` | initial llama-server URL |
| `MOSS_PULSE_ALLOW_REMOTE` | off | permit non-loopback llama-server URLs (link-local and cloud metadata targets always refused) |
| `MOSS_PULSE_SIM_GPU` | off | simulated GPU telemetry (demo) |
| `MOSS_PULSE_SIM_LOGS` | off | synthetic `llama-server` logs (demo) |
| `MOCK_LLAMA_PORT` / `MOCK_LLAMA_TPS` | `8080` / `40` | mock server port and token rate |
| `MOSS_PULSE_E2E_PORT` / `MOSS_PULSE_E2E_MOCK_PORT` | `4175` / `18080` | Playwright harness ports |
| `MOSS_PULSE_PW_CHANNEL` | `chrome` | Playwright channel (`bundled` uses its own browser) |

## Project layout

```
server/          Fastify app, routes, services (runner, telemetry, logs, SQLite)
client/          React 19 + Vite + Tailwind v4 UI
shared/          DTOs, event unions, SSE parser shared by both sides
suites/          JSON lab suites (core-lab-v1.json ships by default)
scripts/         dev / demo / mock llama-server / e2e harness
tests/           Vitest unit + integration tests
e2e/             Playwright end-to-end and screenshot specs
screenshots/     captured instrument screens and an exported lab card (demo videos are hosted as release assets)
```

The UI uses Inter for labels, Playfair Display for the Moss Pulse title and
JetBrains Mono for every number. Fonts are bundled through `@fontsource`, not
fetched from a CDN.

## Testing & verification

```bash
npm run typecheck    # server (NodeNext), client (bundler), tests — all noEmit
npm test             # 51 Vitest tests: parsers, splitter, expect, DB, settings, stream, runner, routes
npm run test:e2e     # build + Playwright: 13 tests against a mock llama-server
npm run test:e2e:live # Playwright live smoke test against http://127.0.0.1:4173 (or MOSS_PULSE_LIVE_URL)
npm run verify       # typecheck + tests + build + Playwright
```

The Playwright suite starts its own app (`:4175`) and mock `llama-server`
(`:18080`), then verifies the ribbon, single-prompt thinking split, the 3-step
suite, stop handling, Markdown clipboard + PNG download, baseline ghost overlay,
history sorting, log tail, offline→online recovery, and mobile/keyboard navigation. It also writes
`screenshots/pulse-*.png` and `screenshots/lab-card.png`. One test drops the
telemetry SSE connection and checks that the UI reconnects and refills the GPU
strip.

CI runs `npm run verify` on every push and pull request (GitHub Actions, bundled
Chromium, mock `llama-server`). Live runs stay opt-in through
`MOSS_PULSE_LIVE_URL`, so the live specs are skipped in CI.

The suite defaults to Playwright's **system Chrome** channel because a cached
browser revision may not match; set `MOSS_PULSE_PW_CHANNEL=bundled` to use
Playwright's downloaded Chromium instead.

### Verified on this machine

- `tsc` for all three projects, 51 Vitest tests, production build: pass.
- 13 Playwright tests against the mock server: pass (screenshots included).
- A real `llama-server` (llama.cpp `b12965`, MiniCPM5-15B Q4_K_M, 32k context) on
  `http://127.0.0.1:8080` was discovered automatically; a streaming prompt run
  captured TTFT and snapped decode/prompt speeds to the server `timings`, then
  persisted a row. GPU telemetry correctly fell back to CPU-only because the
  NVIDIA driver is not reachable on this host.

## Troubleshooting

**Pill says Offline.** Check `curl http://127.0.0.1:8080/props`. The app retries
every 5 s while offline (30 s while online) and the URL is editable in the header.

**GPU zone says CPU-only.** `nvidia-smi` is missing, the driver is not reachable,
or the process cannot start. Moss Pulse shows the real reason instead of fake
numbers; the rest of the app keeps working.

**Logs say "unavailable".** The `llama-server.service` unit may not exist or the
user may lack journal access. Try:

```bash
systemctl --user list-units | grep -i llama
sudo usermod -aG systemd-journal "$USER"   # then log out and back in
```

Or switch the drawer source to `file` and paste an absolute log path.

**Port already in use.** `npm run dev` uses 4173/4174 and refuses to steal them.
Set `MOSS_PULSE_PORT` (and `MOSS_PULSE_API_URL` for the Vite proxy) or stop the
other process.

**Thinking token counts are approximate.** llama.cpp streams tokens in deltas;
Moss Pulse classifies each delta, then reconciles the split against
`usage.completion_tokens`, so totals are exact but a server that batches many
tokens into one delta will shift the thinking/output boundary slightly.

**Stopped runs are not in history.** Only completed steps are persisted — there
is no `status` column in the specified `runs` schema. Partial output remains on
screen until the next run.

**Export after a reload.** The lab card is built from the current session's run
summary and its full step table. After a page reload there is no in-session
summary, so export falls back to the newest saved run in history (a single step).

**Clipboard blocked.** The export falls back to a hidden textarea copy, but some
browsers still block programmatic clipboard access outside a user gesture. The
PNG download continues regardless.

## Limits & non-goals

Linux-only telemetry, a single displayed GPU (multi-GPU rows are parsed but the
first GPU is shown), no model downloads or file management, no conversation
history beyond the run notebook, no authentication, no remote-server mode by
default, no in-app suite editor (edit JSON in `suites/`; invalid files are
excluded with a warning), and no persistence of aborted runs.

## License

MIT © Moss AI Studio.
