import { assert, assertEquals } from "jsr:@std/assert@1";
import { Bot, cleanConfig, decide, ema, templateNote } from "./bot.ts";

const base = (over: Partial<Bot>): Bot => ({
  id: "b1", user_id: "u1", name: "t", strategy: "dca", symbols: ["BTC"], params: {}, budget: 1000, max_trade: 200,
  daily_trade_limit: 6, stop_loss_pct: null, take_profit_pct: null, max_drawdown_pct: 25, status: "active",
  positions: {}, state: {}, realized_pnl: 0, fees_paid: 0, trades_count: 0, ...over,
});

Deno.test("dca buys per symbol, capped by max_trade and budget, then waits", async () => {
  const b = base({ strategy: "dca", symbols: ["BTC", "ETH"], params: { amount: 150, every: "day" }, max_trade: 100, budget: 180 });
  const d = await decide(b, { BTC: 60000, ETH: 3000 }, 10);
  assertEquals(d.orders.map((o) => [o.side, o.symbol, o.usd]), [["buy", "BTC", 100], ["buy", "ETH", 80]]);
  assert(Date.parse(String(d.state.next_buy)) > Date.now());
  const again = await decide({ ...b, state: d.state }, { BTC: 60000, ETH: 3000 }, 10);
  assertEquals(again.orders.length, 0);
});

Deno.test("dca with budget used up places nothing", async () => {
  const b = base({ strategy: "dca", params: { amount: 50, every: "day" }, positions: { BTC: { qty: 0.0166, cost: 995 } } });
  assertEquals((await decide(b, { BTC: 60000 }, 10)).orders.length, 0);
});

Deno.test("stop-loss sells the whole bot position", async () => {
  const b = base({ strategy: "dca", params: { amount: 50, every: "day" }, state: { next_buy: new Date(Date.now() + 1e7).toISOString() },
    stop_loss_pct: 10, positions: { BTC: { qty: 0.01, cost: 600 } } });
  const d = await decide(b, { BTC: 53000 }, 10); // avg 60000 → -11.7%
  assertEquals(d.orders.length, 1);
  assertEquals([d.orders[0].side, d.orders[0].qty, d.orders[0].reason.rule], ["sell", 0.01, "stop_loss"]);
});

Deno.test("loss limit pauses instead of trading", async () => {
  const b = base({ positions: { BTC: { qty: 0.01, cost: 600 } }, realized_pnl: -100, max_drawdown_pct: 25 }); // -100 + (300-600) = -400 > 25% of 1000
  const d = await decide(b, { BTC: 30000 }, 10);
  assert(d.pause); assertEquals(d.orders.length, 0);
});

Deno.test("rebalance funds to targets, then trims drift beyond threshold", async () => {
  const b = base({ strategy: "rebalance", symbols: ["BTC", "ETH"], params: { weights: { BTC: 60, ETH: 40 }, threshold: 5 }, budget: 1000, max_trade: 1000 });
  const d = await decide(b, { BTC: 50000, ETH: 2500 }, 10);
  assertEquals(d.orders.map((o) => [o.side, o.symbol, o.usd]), [["buy", "BTC", 600], ["buy", "ETH", 400]]);
  // BTC doubled: 1200 vs 400 → BTC 75% (target 60) → sell ~ (1200 - 960); ETH 25% → buy, capped by budget room
  const held = base({ ...b, state: {}, positions: { BTC: { qty: 0.012, cost: 600 }, ETH: { qty: 0.16, cost: 400 } } });
  const d2 = await decide(held, { BTC: 100000, ETH: 2500 }, 10);
  assertEquals(d2.orders[0].side, "sell"); assertEquals(d2.orders[0].symbol, "BTC");
  assert(Math.abs(d2.orders[0].qty! * 100000 - 240) < 0.01);
});

Deno.test("config validation rejects unsafe input", () => {
  const ok = { strategy: "dca", symbols: ["btc"], budget: 500, max_trade: 100, params: { amount: 50, every: "week" } };
  assertEquals(cleanConfig(ok, 10).symbols, ["BTC"]);
  for (const bad of [{ ...ok, symbols: ["DXB"] }, { ...ok, max_trade: 600 }, { ...ok, params: { amount: 5 } }, { ...ok, stop_loss_pct: 150 },
    { strategy: "rebalance", symbols: ["BTC", "ETH"], budget: 500, max_trade: 100, params: { weights: { BTC: 70, ETH: 20 } } }]) {
    let threw = false; try { cleanConfig(bad as Record<string, unknown>, 10); } catch { threw = true; }
    assert(threw, JSON.stringify(bad));
  }
});

Deno.test("ema and template notes", () => {
  assertEquals(ema([1, 1, 1], 3), [1, 1, 1]);
  assert(templateNote({ side: "sell", symbol: "BTC", reason: { rule: "stop_loss", change_pct: -12, limit_pct: -10 } }).includes("stop-loss"));
});

Deno.test("minimum bot budget (admin setting) is enforced", () => {
  const cfg = { strategy: "dca", symbols: ["BTC"], budget: 50, max_trade: 20, params: { amount: 20, every: "week" } };
  let threw = ""; try { cleanConfig(cfg, 10, 100); } catch (e) { threw = (e as Error).message; }
  assert(threw.includes("$100"), threw);
  assertEquals(cleanConfig({ ...cfg, budget: 100 }, 10, 100).budget, 100);
});
