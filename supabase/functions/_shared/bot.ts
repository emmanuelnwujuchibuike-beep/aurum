// supabase/functions/_shared/bot.ts
// Aurum Capital — trading-bot engine shared by `bots` (customer actions) and `bot-runner` (schedule).
//
// Rules every bot follows, whatever the strategy:
//   * Orders go through mx_buy / mx_sell — the same server-side functions as a manual trade:
//     live server price, balance check, fees, idempotency keys.
//   * A bot only sells what it bought (its own `positions`), never the customer's other holdings.
//   * Hard limits from the customer: budget (max invested at cost), max per order, orders per
//     24 h, optional stop-loss / take-profit, and a loss limit that pauses the bot.
//   * Reported results are the bot's real executed trades; admin P&L overrides never apply.
//   * Claude writes a short plain-English note after each executed trade. It never decides
//     trades and never predicts prices; the rules below decide everything.

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@^1.14.0";

export const URL_ = Deno.env.get("SUPABASE_URL")!;
export const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
export const svc: SupabaseClient = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// ── types ─────────────────────────────────────────────────────────────────────
export type Strategy = "dca" | "trend" | "rebalance";
export interface Position { qty: number; cost: number }
export interface Bot {
  id: string; user_id: string; name: string; strategy: Strategy; symbols: string[];
  params: Record<string, unknown>; budget: number; max_trade: number; daily_trade_limit: number;
  stop_loss_pct: number | null; take_profit_pct: number | null; max_drawdown_pct: number;
  status: "active" | "paused" | "stopped"; positions: Record<string, Position>; state: Record<string, unknown>;
  realized_pnl: number; fees_paid: number; trades_count: number;
}
export interface Order { side: "buy" | "sell"; symbol: string; usd?: number; qty?: number; reason: Record<string, unknown> }
interface Trading { spot_fee: number; min_trade: number }
export interface BotSettings { enabled: boolean; max_bots_per_user: number; explain_trades: boolean; min_budget: number }

// Assets a bot may trade: liquid markets with a live feed (no property, no CFDs)
export const BOT_ASSETS: Record<string, { name: string; cls: "crypto" | "stocks" | "commodity" }> = {
  BTC: { name: "Bitcoin", cls: "crypto" }, ETH: { name: "Ethereum", cls: "crypto" }, SOL: { name: "Solana", cls: "crypto" },
  BNB: { name: "BNB", cls: "crypto" }, XRP: { name: "XRP", cls: "crypto" }, ADA: { name: "Cardano", cls: "crypto" },
  LTC: { name: "Litecoin", cls: "crypto" },
  AAPL: { name: "Apple", cls: "stocks" }, NVDA: { name: "Nvidia", cls: "stocks" }, MSFT: { name: "Microsoft", cls: "stocks" },
  TSLA: { name: "Tesla", cls: "stocks" }, AMZN: { name: "Amazon", cls: "stocks" }, GOOGL: { name: "Alphabet", cls: "stocks" },
  GOLD: { name: "Gold", cls: "commodity" }, SILVER: { name: "Silver", cls: "commodity" }, OIL: { name: "Crude Oil", cls: "commodity" },
};
const FEED: Record<string, string> = { GOLD: "XAUUSD", SILVER: "XAGUSD", OIL: "USOIL" };
const r2 = (n: number) => Math.round(n * 100) / 100;

// ── settings ──────────────────────────────────────────────────────────────────
let cache: { at: number; trading: Trading; bots: BotSettings } | null = null;
export async function settings() {
  if (cache && Date.now() - cache.at < 60_000) return cache;
  const { data, error } = await svc.from("site_settings").select("key,value").in("key", ["trading", "bots"]);
  if (error) throw new Error("Settings unavailable");
  const m = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
  if (!m.trading) throw new Error("Trading settings missing");
  const b = m.bots ?? {};
  cache = {
    at: Date.now(),
    trading: { spot_fee: Number(m.trading.spot_fee ?? 0.001), min_trade: Number(m.trading.min_trade ?? 10) },
    bots: { enabled: b.enabled !== false, max_bots_per_user: Number(b.max_bots_per_user ?? 3), explain_trades: b.explain_trades !== false,
      // smallest budget a customer may give a bot (admin-editable; default $100)
      min_budget: Math.max(Number(m.trading.min_trade ?? 10), Number(b.min_budget ?? 100)) },
  };
  return cache;
}

// ── market data ───────────────────────────────────────────────────────────────
/** Live prices (≤ 60 s old) for several symbols in one request; missing/delayed ones are left out. */
export async function prices(symbols: string[]): Promise<Record<string, number>> {
  const feed = [...new Set(symbols.map((s) => FEED[s] ?? s))];
  const r = await fetch(`${URL_}/functions/v1/get-market-prices?symbols=${encodeURIComponent(feed.join(","))}&maxAge=60`, {
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}` }, signal: AbortSignal.timeout(12_000),
  });
  if (!r.ok) throw new Error("Price service unavailable");
  const j = await r.json();
  const age = j.updatedAt ? Date.now() - Date.parse(j.updatedAt) : Infinity;
  if (age > 5 * 60_000) throw new Error("Live prices are delayed");
  const out: Record<string, number> = {};
  for (const s of symbols) {
    const row = (j.data ?? []).find((d: { symbol: string }) => d.symbol === (FEED[s] ?? s));
    if (row && row.price > 0) out[s] = Number(row.price);
  }
  return out;
}

/** Closing prices, oldest → newest. */
export async function closes(symbol: string, tf: "4H" | "1D"): Promise<number[]> {
  const r = await fetch(`${URL_}/functions/v1/get-ohlcv?symbol=${encodeURIComponent(symbol)}&tf=${tf}`, {
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}` }, signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`No price history for ${symbol}`);
  const j = await r.json();
  return ((j.values ?? []) as Array<{ close: string }>).map((v) => Number(v.close)).filter((n) => n > 0).reverse();
}

export function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1), out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)));
  return out;
}

// ── validation of customer input (shared by create/update) ───────────────────
export function cleanConfig(body: Record<string, unknown>, minTrade: number, minBudget = minTrade) {
  const strategy = String(body.strategy) as Strategy;
  if (!["dca", "trend", "rebalance"].includes(strategy)) throw new Error("Choose a strategy");
  const symbols = [...new Set((Array.isArray(body.symbols) ? body.symbols : []).map((s) => String(s).toUpperCase()))];
  if (!symbols.length || symbols.length > 4 || symbols.some((s) => !BOT_ASSETS[s])) throw new Error("Choose 1 to 4 supported assets");
  const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const budget = n(body.budget), maxTrade = n(body.max_trade);
  if (!budget || budget < minBudget) throw new Error(`The minimum budget for a bot is $${minBudget}`);
  if (!maxTrade || maxTrade < minTrade) throw new Error(`Max per order must be at least $${minTrade}`);
  if (maxTrade > budget) throw new Error("Max per order can't be more than the budget");
  const sl = n(body.stop_loss_pct), tp = n(body.take_profit_pct), dd = n(body.max_drawdown_pct) ?? 25, daily = n(body.daily_trade_limit) ?? 6;
  if (sl !== null && !(sl > 0 && sl < 100)) throw new Error("Stop-loss must be between 0 and 100%");
  if (tp !== null && !(tp > 0 && tp <= 1000)) throw new Error("Take-profit must be above 0%");
  if (!(dd > 0 && dd <= 100)) throw new Error("Loss limit must be between 0 and 100%");
  if (!(Number.isInteger(daily) && daily >= 1 && daily <= 50)) throw new Error("Orders per day must be 1 to 50");

  const p = (body.params ?? {}) as Record<string, unknown>;
  let params: Record<string, unknown>;
  if (strategy === "dca") {
    const amount = Number(p.amount), every = p.every === "week" ? "week" : "day";
    if (!(amount >= minTrade)) throw new Error(`Each buy must be at least $${minTrade}`);
    if (amount > maxTrade) throw new Error("Each buy can't be more than max per order");
    params = { amount: r2(amount), every };
  } else if (strategy === "trend") {
    const timeframe = p.timeframe === "1D" ? "1D" : "4H";
    const fast = Number(p.fast ?? 9), slow = Number(p.slow ?? 21);
    if (!(Number.isInteger(fast) && Number.isInteger(slow) && fast >= 3 && slow > fast && slow <= 100)) throw new Error("Moving averages: fast must be shorter than slow (3–100)");
    params = { timeframe, fast, slow };
  } else {
    const w = (p.weights ?? {}) as Record<string, unknown>;
    const weights: Record<string, number> = {};
    for (const s of symbols) weights[s] = Number(w[s]);
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    if (Object.values(weights).some((x) => !(x > 0)) || Math.abs(total - 100) > 0.01) throw new Error("Target weights must be above 0 and add up to 100%");
    const threshold = Number(p.threshold ?? 5);
    if (!(threshold >= 1 && threshold <= 50)) throw new Error("Rebalance threshold must be 1–50%");
    params = { weights, threshold };
  }
  const name = String(body.name ?? "").trim().slice(0, 40) || ({ dca: "DCA bot", trend: "Trend bot", rebalance: "Rebalance bot" })[strategy];
  return { name, strategy, symbols, params, budget: r2(budget), max_trade: r2(maxTrade), daily_trade_limit: daily,
    stop_loss_pct: sl, take_profit_pct: tp, max_drawdown_pct: dd };
}

// ── strategy: decide what to do on this run ──────────────────────────────────
const DAY = 86_400_000;
export interface Decision { orders: Order[]; state: Record<string, unknown>; pause?: string }

export async function decide(bot: Bot, px: Record<string, number>, minTrade: number): Promise<Decision> {
  const orders: Order[] = [];
  const state = { ...bot.state };
  const pos = (s: string) => bot.positions[s] ?? { qty: 0, cost: 0 };
  const invested = Object.values(bot.positions).reduce((a, p) => a + p.cost, 0);
  const value = Object.entries(bot.positions).reduce((a, [s, p]) => a + p.qty * (px[s] ?? p.cost / Math.max(p.qty, 1e-12)), 0);

  // 1. Loss limit: total result (realised + open) below -X% of budget → pause, don't trade
  const total = bot.realized_pnl + (value - invested);
  if (total <= -(bot.max_drawdown_pct / 100) * bot.budget) {
    return { orders: [], state, pause: `Loss limit reached (${bot.max_drawdown_pct}% of budget). Review the bot before resuming.` };
  }

  // 2. Stop-loss / take-profit on each open position (every strategy)
  const exiting = new Set<string>();
  for (const s of bot.symbols) {
    const p = pos(s), price = px[s];
    if (!(p.qty > 0) || !price) continue;
    const avg = p.cost / p.qty, change = (price / avg - 1) * 100;
    if (bot.stop_loss_pct && change <= -bot.stop_loss_pct) {
      orders.push({ side: "sell", symbol: s, qty: p.qty, reason: { rule: "stop_loss", avg_cost: r2(avg), price, change_pct: r2(change), limit_pct: -bot.stop_loss_pct } });
      exiting.add(s);
    } else if (bot.take_profit_pct && change >= bot.take_profit_pct) {
      orders.push({ side: "sell", symbol: s, qty: p.qty, reason: { rule: "take_profit", avg_cost: r2(avg), price, change_pct: r2(change), limit_pct: bot.take_profit_pct } });
      exiting.add(s);
    }
  }

  const room = () => bot.budget - invested; // budget left at cost
  const now = Date.now();

  if (bot.strategy === "dca") {
    const amount = Number(bot.params.amount), every = bot.params.every === "week" ? 7 * DAY : DAY;
    const due = !state.next_buy || Date.parse(String(state.next_buy)) <= now;
    if (due) {
      let left = room();
      for (const s of bot.symbols) {
        if (exiting.has(s) || !px[s]) continue;
        const usd = Math.min(amount, bot.max_trade, left);
        if (usd >= minTrade) { orders.push({ side: "buy", symbol: s, usd: r2(usd), reason: { rule: "dca", amount, every: bot.params.every, price: px[s] } }); left -= usd; }
      }
      state.next_buy = new Date(now + every).toISOString();
      if (left < minTrade && !orders.some((o) => o.side === "buy")) state.budget_used = true;
    }
  }

  if (bot.strategy === "trend") {
    const tf = bot.params.timeframe === "1D" ? "1D" : "4H", fast = Number(bot.params.fast), slow = Number(bot.params.slow);
    const per = bot.budget / bot.symbols.length;
    for (const s of bot.symbols) {
      if (exiting.has(s) || !px[s]) continue;
      let c: number[];
      try { c = await closes(s, tf); } catch { continue; }
      if (c.length < slow + 2) continue;
      c[c.length - 1] = px[s]; // latest bar closes at the live price
      const f = ema(c, fast).at(-1)!, sl = ema(c, slow).at(-1)!;
      const up = f > sl && px[s] > sl, down = f < sl;
      const facts = { rule: "trend", timeframe: tf, price: px[s], ema_fast: r2(f), ema_slow: r2(sl), fast, slow };
      const p = pos(s);
      if (up && p.cost < per - minTrade) {
        const usd = Math.min(per - p.cost, bot.max_trade, room());
        if (usd >= minTrade) orders.push({ side: "buy", symbol: s, usd: r2(usd), reason: { ...facts, signal: "uptrend" } });
      } else if (down && p.qty > 0) {
        orders.push({ side: "sell", symbol: s, qty: p.qty, reason: { ...facts, signal: "downtrend" } });
      }
    }
  }

  if (bot.strategy === "rebalance") {
    const due = !state.next_check || Date.parse(String(state.next_check)) <= now;
    const weights = bot.params.weights as Record<string, number>, threshold = Number(bot.params.threshold);
    if (due && bot.symbols.every((s) => px[s])) {
      const vals: Record<string, number> = {};
      for (const s of bot.symbols) vals[s] = exiting.has(s) ? 0 : pos(s).qty * px[s];
      const held = Object.values(vals).reduce((a, b) => a + b, 0);
      // Fund the portfolio up to the budget first, then keep it at the target weights
      const base = Math.max(held, Math.min(bot.budget, held + room()));
      for (const s of bot.symbols) {
        if (exiting.has(s)) continue;
        const target = base * weights[s] / 100, drift = base > 0 ? (vals[s] - target) / base * 100 : -weights[s];
        if (Math.abs(drift) < threshold && held > 0) continue;
        const facts = { rule: "rebalance", target_pct: weights[s], actual_pct: r2(held > 0 ? vals[s] / held * 100 : 0), drift_pct: r2(drift), threshold, price: px[s] };
        if (drift > 0) {
          const usd = Math.min(vals[s] - target, bot.max_trade);
          if (usd >= minTrade) orders.push({ side: "sell", symbol: s, qty: Math.min(pos(s).qty, usd / px[s]), reason: facts });
        } else {
          const usd = Math.min(target - vals[s], bot.max_trade, room());
          if (usd >= minTrade) orders.push({ side: "buy", symbol: s, usd: r2(usd), reason: facts });
        }
      }
      // Re-check daily once funded; sooner while still building the initial portfolio
      const funded = room() < minTrade || held >= bot.budget * 0.97;
      state.next_check = new Date(now + (funded ? DAY : 60 * 60_000)).toISOString();
    }
  }

  // Sells first, so their proceeds are in cash before any buy
  orders.sort((a, b) => (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1));
  return { orders, state };
}

// ── execution ─────────────────────────────────────────────────────────────────
export class PauseBot extends Error {}
/** Not enough cash for a buy. The bot stays active and simply waits: it buys on the first run after
 *  the customer adds funds, so a bot can be set up with a $0 balance. */
export class WaitForFunds extends Error {}
export const WAITING_FOR_FUNDS = "Waiting for funds: add cash to your account and the bot will start buying.";

/** Execute one order through mx_buy / mx_sell and record it. Returns the bot_trades row, or null if skipped. */
export async function execute(bot: Bot, o: Order, price: number, runKey: string, feeRate: number) {
  const key = `bot:${bot.id}:${runKey}:${o.side}:${o.symbol}`;
  const name = BOT_ASSETS[o.symbol]?.name ?? o.symbol;
  const p = bot.positions[o.symbol] ?? { qty: 0, cost: 0 };
  let res: Record<string, number | string>, row: Record<string, unknown>;

  if (o.side === "buy") {
    const { data, error } = await svc.rpc("mx_buy", {
      p_user: bot.user_id, p_key: key, p_symbol: o.symbol, p_name: name, p_icon: null, p_color: null,
      p_usd: o.usd, p_price: price, p_fee_rate: feeRate, p_slip_rate: 0, p_lock_days: null, p_lock_label: null,
    });
    if (error) {
      if (/insufficient balance/i.test(error.message)) throw new WaitForFunds(WAITING_FOR_FUNDS);
      throw new Error(error.message);
    }
    res = data;
    bot.positions[o.symbol] = { qty: p.qty + Number(res.qty), cost: r2(p.cost + Number(res.total)) };
    bot.fees_paid = r2(bot.fees_paid + Number(res.fee));
    row = { side: "buy", qty: res.qty, price: res.price, usd: res.total, fee: res.fee, pnl: null };
  } else {
    // Never sell more than the bot bought, nor more than the customer still holds
    const { data: h } = await svc.from("holdings").select("quantity").eq("user_id", bot.user_id).eq("symbol", o.symbol).maybeSingle();
    const qty = Math.min(o.qty ?? p.qty, p.qty, Number(h?.quantity ?? 0));
    if (!(qty > 0)) { delete bot.positions[o.symbol]; return null; }
    const { data, error } = await svc.rpc("mx_sell", { p_user: bot.user_id, p_key: key, p_symbol: o.symbol, p_qty: qty, p_price: price, p_fee_rate: feeRate });
    if (error) throw new Error(error.message);
    res = data;
    const sold = Number(res.qty), costPart = p.cost * (sold / p.qty), pnl = r2(Number(res.net) - costPart);
    const left = p.qty - sold;
    if (left <= 1e-9) delete bot.positions[o.symbol];
    else bot.positions[o.symbol] = { qty: left, cost: r2(p.cost - costPart) };
    bot.realized_pnl = r2(bot.realized_pnl + pnl);
    bot.fees_paid = r2(bot.fees_paid + Number(res.fee));
    row = { side: "sell", qty: sold, price: res.price, usd: res.net, fee: res.fee, pnl };
  }
  bot.trades_count += 1;

  // Label the ledger entry so history and the admin see it came from a bot
  if (res.tx_id) {
    const { data: tx } = await svc.from("transactions").select("note").eq("id", res.tx_id).maybeSingle();
    await svc.from("transactions").update({ note: `Bot · ${bot.name} | ${tx?.note ?? ""}`.slice(0, 500) }).eq("id", res.tx_id);
  }
  const { data: saved } = await svc.from("bot_trades").insert({
    bot_id: bot.id, user_id: bot.user_id, symbol: o.symbol, tx_id: res.tx_id ?? null, reason: o.reason, ...row,
  }).select().single();
  return saved as Record<string, unknown> | null;
}

/** Persist the bot's state after a run (positions, P&L, timers, status). */
export async function saveBot(bot: Bot, extra: Record<string, unknown> = {}) {
  await svc.from("trading_bots").update({
    positions: bot.positions, state: bot.state, realized_pnl: bot.realized_pnl, fees_paid: bot.fees_paid,
    trades_count: bot.trades_count, updated_at: new Date().toISOString(), ...extra,
  }).eq("id", bot.id);
}

/** Keep the bot's book in line with reality: if the customer sold some of the asset manually,
 *  the bot can only own what is still there. */
export async function syncPositions(bot: Bot) {
  const syms = Object.keys(bot.positions);
  if (!syms.length) return;
  const { data } = await svc.from("holdings").select("symbol,quantity").eq("user_id", bot.user_id).in("symbol", syms);
  const held: Record<string, number> = Object.fromEntries((data ?? []).map((h) => [h.symbol, Number(h.quantity)]));
  for (const s of syms) {
    const p = bot.positions[s], have = held[s] ?? 0;
    if (have <= 1e-9) delete bot.positions[s];
    else if (have < p.qty) bot.positions[s] = { qty: have, cost: r2(p.cost * have / p.qty) };
  }
}

// ── AI trade note (Claude) ───────────────────────────────────────────────────
const anthropic = Deno.env.get("ANTHROPIC_API_KEY") ? new Anthropic() : null;

const NOTE_SYSTEM = `You write the short trade note shown to an investor under each order their automated trading bot placed.
The bot follows fixed rules the investor chose; you did not make the decision and you are only explaining it.
Write 2 to 3 plain-English sentences: what the bot did, which of the investor's rules triggered it, and the key numbers from the facts given.
Use only the facts provided. Do not predict prices, give advice, recommend actions, or describe the outcome as good or bad.
No greetings, headings, emojis or markdown.`;

export function templateNote(o: { side: string; symbol: string; reason: Record<string, unknown> }) {
  const r = o.reason, act = o.side === "buy" ? "bought" : "sold", s = o.symbol;
  switch (r.rule) {
    case "stop_loss": return `The bot sold ${s} because its price was ${r.change_pct}% from the bot's average cost, past your stop-loss of ${r.limit_pct}%.`;
    case "take_profit": return `The bot sold ${s} because its price was ${r.change_pct}% above the bot's average cost, reaching your take-profit of ${r.limit_pct}%.`;
    case "dca": return `Scheduled buy: the bot ${act} $${r.amount} of ${s} as part of your ${r.every === "week" ? "weekly" : "daily"} plan.`;
    case "trend": return `The bot ${act} ${s} because its ${r.fast}-period average (${r.ema_fast}) was ${r.signal === "uptrend" ? "above" : "below"} its ${r.slow}-period average (${r.ema_slow}) on the ${r.timeframe} chart.`;
    case "rebalance": return `The bot ${act} ${s} to bring it back towards your ${r.target_pct}% target; it was ${r.actual_pct}% of the bot's portfolio.`;
    case "manual_stop": return `You stopped the bot and chose to sell what it held, so it sold its ${s} at the live price of $${r.price}.`;
    default: return `The bot ${act} ${s}.`;
  }
}

/** Plain-English note for a trade. Falls back to a fixed template if Claude is unavailable. */
export async function explain(bot: Bot, trade: Record<string, unknown>): Promise<string> {
  const base = templateNote({ side: String(trade.side), symbol: String(trade.symbol), reason: trade.reason as Record<string, unknown> });
  if (!anthropic) return base;
  try {
    const facts = {
      bot: bot.name, strategy: bot.strategy, side: trade.side, asset: `${BOT_ASSETS[String(trade.symbol)]?.name ?? trade.symbol} (${trade.symbol})`,
      quantity: trade.qty, price_usd: trade.price, amount_usd: trade.usd, fee_usd: trade.fee, realised_pnl_usd: trade.pnl,
      rule_facts: trade.reason, investor_limits: { stop_loss_pct: bot.stop_loss_pct, take_profit_pct: bot.take_profit_pct, max_per_order_usd: bot.max_trade },
    };
    const msg = await anthropic.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 2000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: NOTE_SYSTEM,
      messages: [{ role: "user", content: `Trade facts (JSON):\n${JSON.stringify(facts)}` }],
    });
    if (msg.stop_reason === "refusal") return base;
    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ").trim();
    return text ? text.slice(0, 600) : base;
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) console.warn("[bot] Claude rate-limited; using template note");
    else if (e instanceof Anthropic.APIError) console.warn(`[bot] Claude API error ${e.status}; using template note`);
    else console.warn("[bot] note failed:", (e as Error).message);
    return base;
  }
}
