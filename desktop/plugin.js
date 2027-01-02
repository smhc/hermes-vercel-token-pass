/**
 * Vercel Token Pass — desktop half (unified plugin).
 *
 * Chip: "VTP 6.6% → 35%" — monthly allowance used, then the projected
 * end-of-cycle percentage at the current pace. Click opens the page.
 * Page: numbers, projection chart, 5-hour window.
 *
 * Data comes from the plugin's Python half (`/api/plugins/vercel-token-pass/usage`),
 * which reads AI_GATEWAY_API_KEY through the profile secret scope and calls
 * https://ai-gateway.vercel.sh/v1/credits.
 */
import {
  cn, haptic, host, queryClient, Tip, useQuery,
  ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, Skeleton,
} from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'vercel-token-pass'
let _ctx = null
let _refetchTimer = null

const num1 = v => (typeof v === 'number' && isFinite(v) ? v.toFixed(1) : '—')
const num0 = v => (typeof v === 'number' && isFinite(v) ? Math.round(v) : '—')
const money = (v, d = 2) => (typeof v === 'number' && isFinite(v) ? `$${v.toFixed(d)}` : '—')

function onTurnComplete() {
  clearTimeout(_refetchTimer)
  _refetchTimer = setTimeout(() => {
    queryClient.invalidateQueries({ queryKey: ['vtp-usage'] })
  }, 4000)
}

async function fetchUsage() {
  const res = await _ctx.rest('/usage', { timeoutMs: 20000 })
  if (!res) throw new Error('no-data')
  if (res.ok === false) throw Object.assign(new Error(res.error || 'unknown'), { detail: res.detail })
  if (typeof res.used_pct !== 'number') throw Object.assign(new Error('no-data'), { detail: 'unexpected response shape' })
  return res
}

function useUsage() {
  return useQuery({
    queryKey: ['vtp-usage'],
    queryFn: fetchUsage,
    refetchInterval: 5 * 60 * 1000,
    retry: 1,
    staleTime: 60 * 1000,
  })
}

function describe(err) {
  const m = String((err && err.message) || '')
  if (m === 'no-key') return { label: 'VTP: no key', tip: "No AI_GATEWAY_API_KEY in this profile's .env" }
  if (m === 'bad-key') return { label: 'VTP: bad key', tip: 'Vercel rejected the API key (401/403)' }
  if (m === 'no-token-pass') return { label: 'VTP: no pass', tip: (err && err.detail) || 'This team has no active Token Pass' }
  if (m === 'offline' || m === 'Failed to fetch' || m === 'NetworkError when attempting to fetch resource.')
    return { label: 'VTP: offline', tip: 'Could not reach the gateway — will retry in 5 min', offline: true }
  if (m === 'no-data') return { label: 'VTP: —', tip: `No usage data: ${(err && err.detail) || 'unexpected response shape'}` }
  if (m.startsWith('http-')) return { label: 'VTP: error', tip: `AI Gateway API returned ${m.slice(5)}` }
  return { label: 'VTP: error', tip: m || 'unknown error' }
}

function usageTip(d) {
  const bits = [`${num1(d.used_pct)}% used (${money(d.used_usd, 3)} of ${money(d.granted_usd, 0)})`]
  if (typeof d.projected_pct === 'number') bits.push(`${num1(d.projected_pct)}% projected at reset`)
  if (typeof d.elapsed_pct === 'number') bits.push(`${num1(d.elapsed_pct)}% of cycle elapsed`)
  if (d.window) bits.push(`5h window ${num1(d.window.used_pct)}%`)
  return `Vercel Token Pass · ${bits.join(' · ')}`
}

// The Vercel Token Pass tab truncates its percentages (20.9% renders as
// "20% used"), so floor the chip's used figure to match it.
const pctFloor = v => (typeof v === 'number' && isFinite(v) ? Math.floor(v) : '—')

function chipLabel(d) {
  if (typeof d.projected_pct === 'number') return `VTP ${pctFloor(d.used_pct)}% → ${num0(d.projected_pct)}%`
  return `VTP ${pctFloor(d.used_pct)}%`
}

function Chip() {
  const q = useUsage()
  let d = { label: 'VTP …', tip: 'Vercel Token Pass — click to open the page', cls: 'text-(--ui-text-tertiary)' }
  if (q.isError) {
    d = { ...describe(q.error), cls: 'text-(--ui-danger, var(--ui-accent))', tip: describe(q.error).tip }
  } else if (q.data && q.data.ok) {
    const u = q.data.used_pct
    let cls = 'text-(--ui-text-tertiary)'
    if (u >= 80) cls = 'text-(--ui-accent)'
    d = { label: chipLabel(q.data), tip: usageTip(q.data), cls }
  }
  return jsx(Tip, {
    label: d.tip,
    children: jsx('button', {
      className: cn(
        'inline-flex h-full items-center gap-1 px-1.5 text-[0.6875rem] transition-colors',
        'hover:bg-(--chrome-action-hover) hover:text-foreground',
        d.cls
      ),
      type: 'button',
      onClick: () => {
        haptic('tap')
        host.navigate('/vercel-token-pass')
      },
      children: d.label
    })
  })
}

function Stat({ label, value, sub }) {
  return jsxs('div', {
    className: 'rounded-md border border-(--ui-stroke-secondary) p-3',
    children: [
      jsx('div', { className: 'text-[0.6875rem] uppercase tracking-wide text-(--ui-text-tertiary)', children: label }),
      jsx('div', { className: 'text-xl font-semibold', children: value }),
      sub ? jsx('div', { className: 'text-xs text-(--ui-text-tertiary)', children: sub }) : null,
    ],
  })
}

function ProjectionChart({ d }) {
  const samples = Array.isArray(d.samples) ? d.samples : []
  if (samples.length < 2 || !d.cycle_start || !d.resets_at) {
    return jsx('p', {
      className: 'text-xs text-(--ui-text-tertiary)',
      children: 'Collecting samples — the projection line appears after a second sample (10 min apart).',
    })
  }
  const start = Date.parse(d.cycle_start)
  const end = Date.parse(d.resets_at)
  const span = Math.max(1, end - start)
  const proj = typeof d.projected_pct === 'number' ? d.projected_pct : d.used_pct
  const yMax = Math.max(5, Math.min(100, Math.ceil(Math.max(d.used_pct, proj) * 1.15)))
  const W = 640, H = 210, L = 44, R = 12, T = 12, B = 28
  const X = t => L + ((t - start) / span) * (W - L - R)
  const Y = p => T + (1 - Math.min(p, yMax) / yMax) * (H - T - B)
  const pts = samples
    .map(([ts, used]) => [X(ts * 1000), Y((used / d.granted_usd) * 100)])
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
  if (pts.length < 2) {
    return jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'Collecting samples…' })
  }
  const linePath = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const last = pts[pts.length - 1]
  const projX = X(end)
  const projY = Y(proj)
  const elapsedX = typeof d.elapsed_pct === 'number' ? X(start + (span * d.elapsed_pct) / 100) : null
  const stroke = 'var(--ui-stroke-secondary)'
  const accent = 'var(--ui-accent)'
  const muted = 'var(--ui-text-tertiary)'
  const fmtDay = ms => new Date(ms).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })

  return jsxs('svg', {
    viewBox: `0 0 ${W} ${H}`,
    className: 'w-full max-w-[640px]',
    role: 'img',
    'aria-label': 'Vercel Token Pass monthly usage and projected end-of-cycle usage',
    children: [
      jsx('line', { x1: L, y1: Y(0), x2: W - R, y2: Y(0), stroke, strokeWidth: 1 }),
      jsx('line', { x1: L, y1: Y(yMax), x2: W - R, y2: Y(yMax), stroke, strokeWidth: 1, strokeDasharray: '2 4' }),
      jsx('text', { x: L - 6, y: Y(yMax) + 4, textAnchor: 'end', fontSize: 10, fill: muted, children: `${yMax}%` }),
      jsx('text', { x: L - 6, y: Y(0) + 4, textAnchor: 'end', fontSize: 10, fill: muted, children: '0%' }),
      jsx('text', { x: L, y: H - 8, fontSize: 10, fill: muted, children: fmtDay(start) }),
      jsx('text', { x: W - R, y: H - 8, textAnchor: 'end', fontSize: 10, fill: muted, children: fmtDay(end) }),
      elapsedX !== null
        ? jsx('line', { x1: elapsedX, y1: T, x2: elapsedX, y2: H - B, stroke, strokeWidth: 1, strokeDasharray: '3 3' })
        : null,
      jsx('path', { d: linePath, fill: 'none', stroke: accent, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      jsx('line', {
        x1: last[0], y1: last[1], x2: projX, y2: projY,
        stroke: accent, strokeWidth: 2, strokeDasharray: '5 4', opacity: 0.7,
      }),
      jsx('circle', { cx: last[0], cy: last[1], r: 3, fill: accent }),
      jsx('circle', { cx: projX, cy: projY, r: 3, fill: 'none', stroke: accent, strokeWidth: 1.5 }),
    ],
  })
}

function Page() {
  const q = useUsage()
  if (q.isPending) {
    return jsxs('main', { className: 'h-full overflow-auto p-5 space-y-4 text-sm', children: [
      jsx('h1', { className: 'text-xl font-semibold', children: 'Vercel Token Pass' }),
      jsx(Skeleton, { className: 'h-24 w-full' }),
    ] })
  }
  if (q.isError) {
    const e = describe(q.error)
    return jsxs('main', { className: 'h-full overflow-auto p-5 space-y-3 text-sm', children: [
      jsx('h1', { className: 'text-xl font-semibold', children: 'Vercel Token Pass' }),
      jsx('p', { className: 'text-(--ui-text-secondary)', children: e.tip }),
      jsx('button', { type: 'button', className: 'underline', onClick: () => q.refetch(), children: 'Retry' }),
    ] })
  }
  const d = q.data
  const w = d.window
  return jsxs('main', { className: 'h-full overflow-auto p-5 space-y-5 text-sm text-(--ui-text-primary)', children: [
    jsxs('div', { className: 'space-y-1', children: [
      jsx('h1', { className: 'text-xl font-semibold', children: 'Vercel Token Pass' }),
      jsx('p', { className: 'text-(--ui-text-secondary)', children: `Monthly allowance used and projected to the reset on ${d.resets_at ? new Date(d.resets_at).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}.` }),
    ] }),
    jsxs('div', { className: 'grid gap-3 grid-cols-2 lg:grid-cols-4', children: [
      jsx(Stat, { label: 'Used this cycle', value: `${num1(d.used_pct)}%`, sub: `${money(d.used_usd, 3)} of ${money(d.granted_usd, 0)}` }),
      jsx(Stat, { label: 'Projected at reset', value: d.projected_pct === undefined ? '—' : `${num1(d.projected_pct)}%`, sub: d.projected_hit ? `hits 100% ~${new Date(d.projected_hit).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}` : 'at the cycle-average pace' }),
      jsx(Stat, { label: 'Cycle elapsed', value: `${num1(d.elapsed_pct)}%`, sub: `${num1(d.days_left)} days left` }),
      jsx(Stat, { label: '5-hour window', value: w ? `${num1(w.used_pct)}%` : '—', sub: w ? `${money(w.used_usd, 3)} of ${money(w.limit_usd, 0)} · resets ${w.resets_at ? new Date(w.resets_at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : '—'}` : 'no window active' }),
    ] }),
    jsxs('section', { className: 'space-y-2', children: [
      jsx('h2', { className: 'text-sm font-medium', children: 'Cycle usage → projection' }),
      jsx(ProjectionChart, { d }),
      jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'Solid: measured % of the monthly grant (used = total_used minus AI Gateway Credits spend, over granted — the figure Vercel’s Token Pass tab shows). Dashed: straight-line projection from the cycle start to the reset. Dotted vertical: now.' }),
    ] }),
    d.recent
      ? jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: `Recent pace: ${money(d.recent.daily_used_usd, 3)}/day over ${num1(d.recent.hours)} h → ${num1(d.recent.projected_pct)}% projected at reset.` })
      : null,
    jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'Cycle = reset date minus one calendar month (22 Dec 08:00 UTC → 22 Jan 08:00 UTC).' }),
  ] })
}

export default {
  id: ID,
  name: 'Vercel Token Pass',
  register(ctx) {
    _ctx = ctx
    ctx.onEvent('message.complete', onTurnComplete)
    ctx.registerMany([
      { id: 'chip', area: 'statusBar.right', order: 124, render: () => jsx(Chip, {}) },
      { id: 'page', area: ROUTES_AREA, data: { path: '/vercel-token-pass' }, render: () => jsx(Page, {}) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: '/vercel-token-pass', label: 'Vercel Token Pass', codicon: 'credit-card' } },
      { id: 'open', area: PALETTE_AREA, data: { id: 'vercel-token-pass.open', label: 'Open Vercel Token Pass', keywords: ['vercel', 'token pass', 'usage', 'projection'], run: () => host.navigate('/vercel-token-pass') } },
    ])
  },
}
