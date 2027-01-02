# vercel-token-pass

A Hermes Agent plugin that shows your **Vercel AI Gateway Token Pass** usage — the same monthly % the Vercel dashboard shows — plus a projected end-of-cycle percentage, in the Hermes Desktop / Webapp status bar and on its own page.

- **Status-bar chip:** `VTP 6.7% → 36%` — % of the monthly Token Pass grant used, then the projected end-of-cycle % at the current pace.
- **Page** (sidebar entry *Vercel Token Pass*, or the command palette): used / projected / cycle elapsed / 5-hour window, with a projection chart.

![The Vercel Token Pass page](docs/screenshot.png)

The page shows *Used this cycle*, *Projected at reset*, *Cycle elapsed* and *5-hour window* cards, plus a chart of measured % with a dashed projection line to the reset.

## What it reads

One call: `GET https://ai-gateway.vercel.sh/v1/credits` with `Authorization: Bearer $AI_GATEWAY_API_KEY`.

- `used_pct = (total_used − AI Gateway Credits spend) / token_pass.granted * 100` — matches the Token Pass figure on the Vercel dashboard. `total_used` counts **all** AI Gateway credit consumption, including the pay-as-you-go AI Gateway Credits wallet; the Token Pass tab's monthly allowance only counts Token Pass spend. On the free tier the monthly AI Gateway credit is $5, so while `balance` sits inside that grant the wallet spend is `5 − balance`. (Purchased-credit teams — `balance` above $5 — have no readable grant in `/v1/credits`, so the wallet deduction is skipped.)
- `token_pass.remaining` is not used as the meter: it can lag `total_used` by a ledger offset and disagree with the dashboard by a wide margin.
- `token_pass.granted` is what the live API returns; Vercel's REST API docs don't list it, so when it is absent the monthly grant is derived from the documented `token_pass.window.limit` (= 20% of the monthly grant → `limit × 5`).
- `cycle_start` = `resets_at` minus one calendar month; `elapsed_pct` = share of that span passed.
- `projected_pct = used_pct / elapsed_fraction` — a straight-line forecast at the cycle-average pace. With ≥2 samples ≥6 h apart, `recent.projected_pct` adds a burn-rate forecast from the daily change.
- `window` = the 5-hour Token Pass window (`used` / `limit`).

## Install

```bash
hermes plugins install smhc/hermes-vercel-token-pass
hermes plugins enable vercel-token-pass
```

The installer prompts for the missing `requires_env` value — the key the Hermes `ai-gateway` provider already uses (`AI_GATEWAY_API_KEY`).

```
AI_GATEWAY_API_KEY=...
```

Create one at **Vercel → AI Gateway → API Keys** — any key on the team that owns the Token Pass works (a Token Pass–scoped key is fine).

The **Desktop/Webapp UI is opt-in** (the desktop half of a unified package ships off by default): open **Capabilities → Plugins → Filters → Installed → Vercel Token Pass** and switch on **Desktop**. The chip then shows in the status bar (classic shell); in the redesigned shell it is under the rail's **System** popover. The page appears in the sidebar. In the Webapp, append `?shell=classic` to the URL for the status-bar chip.

## Layout

```
vercel-token-pass/
├── plugin.yaml
├── __init__.py                # hermes_sdk.Plugin() — no agent tools or hooks
├── dashboard/
│   ├── manifest.json          # dashboard API entry
│   └── plugin_api.py          # GET /api/plugins/vercel-token-pass/usage
└── desktop/
    └── plugin.js              # status-bar chip, page, sidebar nav, palette command
```

## Data and disclosure

- **Network:** `GET https://ai-gateway.vercel.sh/v1/credits` (Authorization: Bearer `AI_GATEWAY_API_KEY`) — the only outbound call.
- **Local files:** `plugin-data/vercel-token-pass/samples.json` — rolling `[epoch_s, used_usd]` samples (Token Pass allowance used), appended at most every 10 minutes (last 3000 kept), used for the recent-burn projection.
- **Credentials:** read server-side via `agent.secret_scope.get_secret("AI_GATEWAY_API_KEY")`; the key never reaches the browser.
- No telemetry, no background processes, no shell commands, no other network calls.

## Notes

- Cycle boundary is computed as `resets_at − 1 calendar month`, assuming `total_used` resets with the cycle.
- The projection is a forecast at the current pace, not a guarantee.

## License

MIT — see [LICENSE](LICENSE).
