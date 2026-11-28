# ClipIQ Cloud Gateway (MVP)

Server-side unified credit billing, dynamic tier model routing, and DashScope / OpenAI-compatible failover gateway for ClipIQ. Platform API keys stay strictly on the server.

## Quick Start

```bash
# Optional upstream keys (kept server-side)
export DASHSCOPE_API_KEY="sk-..."
export OPENAI_RELAY_API_KEY="sk-..."
export OPENAI_RELAY_BASE_URL="https://api.openai.com/v1"

# Start gateway on http://127.0.0.1:8787
npm run gateway:dev
```

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `CLIPIQ_GATEWAY_PORT` | `8787` | Listening port |
| `CLIPIQ_GATEWAY_HOST` | `127.0.0.1` | Bind host |
| `CLIPIQ_GATEWAY_DATA_PATH` | `.data/cloud-gateway-ledger.json` | JSON credit ledger persistence file |
| `CLIPIQ_GATEWAY_CONFIG` | _(unset)_ | Optional JSON routing & pricing config file |
| `CLIPIQ_GATEWAY_DEV_MODE` | `true` (non-production) | Auto-provisions dev starter credits & accepts dev bearer tokens |
| `CLIPIQ_GATEWAY_STARTER_CREDITS` | `500` | Starter credits for new users in dev mode |
| `CLIPIQ_GATEWAY_ADMIN_TOKEN` | _(unset)_ | Optional token protecting `/v1/admin/routing` |
| `DASHSCOPE_API_KEY` | _(unset)_ | Alibaba DashScope API key |
| `DASHSCOPE_BASE_URL` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | DashScope base URL |
| `OPENAI_RELAY_API_KEY` | _(unset)_ | OpenAI-compatible fallback relay API key |
| `OPENAI_RELAY_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible fallback relay base URL |

## Default Tier Pricing

| Tier | Uncached Material Rate | Minimum | Replan-Only |
|---|---:|---:|---:|
| `local` | 0 credits/min | 0 | 0 |
| `standard` | 1 credit/min | 1 | 2 |
| `pro` | 3 credits/min | 1 | 5 |

## HTTP API

All `/v1/*` routes accept `Authorization: Bearer <token>` (in dev mode, missing tokens or `dev-local-token` resolve to `dev-user`).

- `GET /health` — Service health, uptime, configured upstreams, and routing version.
- `GET /v1/credits/balance` — Current `balance`, `held` / `heldCredits`, and optional `?includeTransactions=1`.
- `POST /v1/credits/topup` — Body: `{ amount, note? }`.
- `POST /v1/credits/quote` — Body: `{ tier, totalDurationSec, cachedDurationSec?, operation? }`.
- `POST /v1/jobs/start` — Body: `{ tier, estimatedCredits? | totalDurationSec?, cachedDurationSec?, operation?, metadata? }`. Holds credits atomically (`402 INSUFFICIENT_CREDITS` if insufficient).
- `POST /v1/jobs/:jobId/complete` — Body: `{ actualCredits?, usageSummary? }`. Charges `min(held, actual)` and refunds difference automatically (idempotent).
- `POST /v1/jobs/:jobId/cancel` — Body: `{ reason? }`. Full refund of held credits (idempotent).
- `POST /v1/llm/complete-json` — Body: `{ tier, taskType, jobId?, request }`. Executes primary target with automatic fallback across configured targets and returns `AdapterResponse` + `routeUsed` + `remainingCredits`.
- `GET /v1/admin/routing` — Returns sanitized routing & pricing config (API keys redacted).
- `PUT /v1/admin/routing` — Hot-updates `pricing` and/or `routes` without restarting the server.
