"""Vercel Token Pass usage — dashboard API half.

Proxies GET https://ai-gateway.vercel.sh/v1/credits (Bearer API key) and
adds the monthly percentage plus a linear projection to the reset date.

The key is AI_GATEWAY_API_KEY (the variable the Hermes ai-gateway provider
uses).

Which number is "used": the Vercel Token Pass tab's monthly allowance % counts
only Token Pass allowance spend. total_used also includes pay-as-you-go AI
Gateway Credits spend, so subtract that wallet spend: used = total_used -
credit_spend. /v1/credits reports only the wallet's remaining `balance`, never
the credits granted to the team, so the plugin keeps a small local ledger
(credit_ledger.json): the first balance seen seeds the grant, later balance
increases are folded in as added credits (manual top-ups or renewals), and a
new token_pass.resets_at starts a fresh ledger. token_pass.remaining is NOT
the monthly meter: it can lag total_used by a ledger offset and disagree with
the dashboard by a wide margin.
The REST API docs do not list `granted`: when it is absent the monthly
grant is derived from token_pass.window.limit (documented as 20% of the
monthly grant → limit * 5).

Projection: used_pct / elapsed fraction of the billing cycle, where the
cycle runs from (resets_at minus one calendar month) to resets_at.

Samples: each fetch appends [epoch_s, used_usd] at most every 10 min to
plugin-data/vercel-token-pass/samples.json. With >= 2 samples at least 6 h
apart, the payload adds a recent-pace projection based on the daily burn.

Routes mount at /api/plugins/vercel-token-pass/*.
"""
from __future__ import annotations

import asyncio
import calendar
import datetime as dt
import json
from pathlib import Path

from fastapi import APIRouter

BASE = "https://ai-gateway.vercel.sh/v1/credits"
PLUGIN_ID = "vercel-token-pass"
SAMPLE_EVERY_S = 600
SAMPLE_KEEP = 3000
CREDIT_LEDGER_FILE = "credit_ledger.json"
router = APIRouter()


KEY_ENV_VAR = "AI_GATEWAY_API_KEY"


def _api_key() -> str | None:
    """The Vercel AI Gateway key from AI_GATEWAY_API_KEY."""
    try:
        from agent.secret_scope import UnscopedSecretError, get_secret
    except ImportError:
        return None
    try:
        value = get_secret(KEY_ENV_VAR)
    except UnscopedSecretError:
        return None
    return value.strip() if isinstance(value, str) and value.strip() else None


def _data_dir() -> Path:
    try:
        from plugins.plugin_storage import plugin_data_dir

        return plugin_data_dir(PLUGIN_ID)
    except Exception:
        from hermes_constants import get_hermes_home

        p = get_hermes_home() / "plugin-data" / PLUGIN_ID
        p.mkdir(parents=True, exist_ok=True)
        return p


def _iso_to_dt(value) -> dt.datetime | None:
    try:
        d = dt.datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)
    except Exception:
        return None


def _minus_one_month(d: dt.datetime) -> dt.datetime:
    year, month = (d.year - 1, 12) if d.month == 1 else (d.year, d.month - 1)
    day = min(d.day, calendar.monthrange(year, month)[1])
    return d.replace(year=year, month=month, day=day)


def _num(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _credit_grant_usd(resets_at, balance: float | None, granted: float | None = None,
                      has_window: bool = False) -> float | None:
    """Track the AI Gateway Credits grant for the current Token Pass cycle.

    /v1/credits exposes only the wallet's remaining `balance`, not how many
    credits the team has been granted or bought. Keep a tiny per-install
    ledger so the wallet spend can be derived without assuming a fixed grant:

    - a fresh ledger seeds from `token_pass.granted` on the $5 Token Pass tier
      (its 5-hour window is present) while `balance` is inside it, otherwise
      from the balance on hand;
    - a later balance increase is added credit (manual top-up or renewed
      grant): raise the grant by the same delta;
    - a balance decrease is spend: the grant stays put;
    - a new token_pass.resets_at starts a fresh ledger.
    """
    if balance is None:
        return None
    path = _data_dir() / CREDIT_LEDGER_FILE
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(state, dict):
            state = {}
    except Exception:
        state = {}

    grant = _num(state.get("grant_usd"))
    last = _num(state.get("balance_usd"))
    if state.get("resets_at") != resets_at or grant is None:
        grant = float(balance)
        if has_window and granted is not None and balance <= granted:
            grant = float(granted)
    elif last is not None and balance > last + 1e-9:
        grant += balance - last
    if balance > grant:
        grant = float(balance)

    try:
        path.write_text(
            json.dumps({
                "resets_at": resets_at,
                "grant_usd": round(grant, 6),
                "balance_usd": round(balance, 6),
            }),
            encoding="utf-8",
        )
    except Exception:
        pass
    return grant


def _samples(now_ts: float, used_usd: float) -> list:
    path = _data_dir() / "samples.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            data = []
    except Exception:
        data = []
    try:
        if not data or now_ts - float(data[-1][0]) >= SAMPLE_EVERY_S:
            data.append([round(now_ts, 1), round(float(used_usd), 6)])
            data = data[-SAMPLE_KEEP:]
            path.write_text(json.dumps(data), encoding="utf-8")
    except Exception:
        pass
    return data


def build_payload(d: dict, now: dt.datetime | None = None, samples: list | None = None,
                  credit_grant: float | None = None) -> dict:
    """Compute the widget payload from a /v1/credits response body."""
    now = now or dt.datetime.now(dt.timezone.utc)
    tp = d.get("token_pass")
    if not isinstance(tp, dict):
        return {"ok": False, "error": "no-token-pass", "detail": "This team has no active Token Pass"}

    win = tp.get("window") if isinstance(tp.get("window"), dict) else {}
    granted = _num(tp.get("granted"))
    if not granted:
        # The REST API docs don't list `granted`; window.limit is documented as 20% of the grant.
        w_limit = _num(win.get("limit"))
        granted = w_limit * 5 if w_limit else None
    used = _num(d.get("total_used"))
    if not granted or used is None:
        return {"ok": False, "error": "no-data", "detail": "unexpected /v1/credits response"}
    total_used = used
    balance = _num(d.get("balance"))
    credit_spend = 0.0
    if credit_grant is not None and balance is not None and credit_grant >= balance:
        credit_spend = max(0.0, credit_grant - balance)
    used = max(0.0, total_used - credit_spend)

    used_pct = max(0.0, min(100.0, used / granted * 100.0))
    out: dict = {
        "ok": True,
        "used_usd": round(used, 4),
        "granted_usd": granted,
        "used_pct": round(used_pct, 2),
        "total_used_usd": round(total_used, 4),
        "credit_spend_usd": round(credit_spend, 4),
        "resets_at": tp.get("resets_at"),
    }
    if credit_grant is not None:
        out["credit_grant_usd"] = round(credit_grant, 4)

    resets = _iso_to_dt(tp.get("resets_at"))
    days_left = None
    if resets is not None:
        start = _minus_one_month(resets)
        span = (resets - start).total_seconds()
        elapsed = (now - start).total_seconds()
        frac = elapsed / span if span > 0 else 0.0
        days_left = max(0.0, (resets - now).total_seconds() / 86400.0)
        out["cycle_start"] = start.isoformat()
        out["elapsed_pct"] = round(max(0.0, min(1.0, frac)) * 100.0, 2)
        out["days_left"] = round(days_left, 1)
        if frac > 0.005 and used_pct > 0:
            proj = used_pct / frac
            out["projected_pct"] = round(proj, 1)
            if proj > 100:
                hit = start + dt.timedelta(seconds=span * 100.0 / used_pct)
                out["projected_hit"] = hit.isoformat()

    if win:
        w_used = _num(win.get("used"))
        w_limit = _num(win.get("limit"))
        if w_used is not None and w_limit:
            out["window"] = {
                "used_usd": round(w_used, 4),
                "limit_usd": w_limit,
                "used_pct": round(w_used / w_limit * 100.0, 1),
                "resets_at": win.get("resets_at"),
            }

    if samples and len(samples) >= 2 and days_left is not None:
        cutoff_old = now.timestamp() - 7 * 86400
        cutoff_new = now.timestamp() - 6 * 3600
        old = next((s for s in samples if cutoff_old <= float(s[0]) <= cutoff_new), None)
        if old:
            hours = (now.timestamp() - float(old[0])) / 3600.0
            if hours > 0:
                delta = max(0.0, used - float(old[1]))
                daily_usd = delta / hours * 24.0
                recent_proj = used_pct + (daily_usd / granted * 100.0) * days_left
                out["recent"] = {
                    "hours": round(hours, 1),
                    "daily_used_usd": round(daily_usd, 4),
                    "projected_pct": round(min(999.0, max(0.0, recent_proj)), 1),
                }

    return out


@router.get("/usage")
async def usage() -> dict:
    """Token Pass state for the profile's Vercel key, with projection."""
    key = _api_key()
    if not key:
        return {"ok": False, "error": "no-key",
                "detail": "No AI_GATEWAY_API_KEY in this profile's .env"}

    def _call() -> dict:
        import httpx

        with httpx.Client(timeout=15.0) as client:
            resp = client.get(BASE, headers={"Authorization": f"Bearer {key}"})
        if resp.status_code in (401, 403):
            return {"ok": False, "error": "bad-key"}
        if resp.status_code != 200:
            return {"ok": False, "error": f"http-{resp.status_code}"}
        return {"ok": True, "raw": resp.json() or {}}

    res = await asyncio.get_running_loop().run_in_executor(None, _call)
    if not res.get("ok"):
        return res

    raw = res.get("raw") or {}
    now = dt.datetime.now(dt.timezone.utc)
    tp = raw.get("token_pass") if isinstance(raw.get("token_pass"), dict) else {}
    win = tp.get("window") if isinstance(tp.get("window"), dict) else {}
    tp_granted = _num(tp.get("granted"))
    if not tp_granted:
        w_limit = _num(win.get("limit"))
        tp_granted = w_limit * 5 if w_limit else None
    try:
        credit_grant = _credit_grant_usd(
            tp.get("resets_at"),
            _num(raw.get("balance")),
            granted=tp_granted,
            has_window=_num(win.get("limit")) is not None,
        )
    except Exception:
        credit_grant = None
    out = build_payload(raw, now, credit_grant=credit_grant)
    if out.get("ok"):
        try:
            out["samples"] = _samples(now.timestamp(), out["used_usd"])
        except Exception:
            out["samples"] = []
        bal = _num(raw.get("balance"))
        if bal is not None:
            out["balance"] = round(bal, 4)
    return out