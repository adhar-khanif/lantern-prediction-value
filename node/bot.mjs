// Lantern Prediction Value — live prediction-market paper bot for predicted.gg.
// One pass per run: list open binary contracts, keep the liquid middle of the
// book (implied probability 0.35-0.65, where a small edge is not swamped by
// binary variance), and spread small equal stakes across up to eight of them.
// gamma=10 scoring punishes variance hard, so each stake stays near 0.5% of
// equity and no contract is ever averaged into. Orders tagged mf1.<commit8>.<n>.
// Usage: CT_API_KEY=... COMMIT8=<submitted commit first 8> node bot.mjs [--live]
import { readFileSync, writeFileSync } from 'node:fs';

const API = process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg';
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.COMMIT8 ?? '00000000';
const LIVE = process.argv.includes('--live');
const STATE = process.env.BOT_STATE ?? new URL('./bot-state.json', import.meta.url).pathname;
const STAKE_WEIGHT = 0.005; // per contract, fraction of equity
const MAX_CONTRACTS = 8;

if (!KEY) { console.error('CT_API_KEY is required'); process.exit(1); }

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

function loadCounter() {
  try { return JSON.parse(readFileSync(STATE, 'utf8')).counter ?? 0; } catch { return 0; }
}

async function place(order, counter) {
  const payload = { ...order, client_order_id: `mf1.${COMMIT8}.${counter}` };
  if (!LIVE) { console.log('[dry-run]', JSON.stringify(payload)); return; }
  const out = await api('/v1/orders', { method: 'POST', body: JSON.stringify(payload) });
  console.log('[live]', payload.client_order_id, JSON.stringify(out).slice(0, 300));
}

const account = await api('/v1/account');
const equity = Number(account.equity ?? account.cash ?? 100000);
const positions = await api('/v1/positions').catch(() => []);
const held = new Set((Array.isArray(positions) ? positions : positions.positions ?? []).map((p) => p.symbol));

const listed = await api('/v1/instruments?asset_class=prediction&resolution_status=open');
const rows = Array.isArray(listed) ? listed : listed.instruments ?? listed.items ?? [];
console.log('open contracts listed:', rows.length);

const candidates = rows
  .map((r) => ({
    symbol: r.symbol,
    price: Number(r.mark_price ?? r.price ?? r.last_price ?? r.mid ?? NaN),
    volume: Number(r.volume_24h ?? r.volume ?? 0),
  }))
  .filter((r) => r.symbol && Number.isFinite(r.price) && r.price >= 0.35 && r.price <= 0.65 && !held.has(r.symbol))
  .sort((a, b) => b.volume - a.volume)
  .slice(0, MAX_CONTRACTS);

let counter = loadCounter();
for (const c of candidates) {
  const qty = Math.max(1, Math.floor((equity * STAKE_WEIGHT) / c.price));
  counter += 1;
  console.log('candidate', c.symbol, 'price', c.price, 'qty', qty);
  await place({
    symbol: c.symbol, asset_class: 'prediction', side: 'buy', qty: String(qty),
    type: 'limit', limit_price: c.price.toFixed(4), time_in_force: 'gtc',
  }, counter);
}
writeFileSync(STATE, JSON.stringify({ counter }));
console.log('done, counter', counter, LIVE ? '(live)' : '(dry-run)');
