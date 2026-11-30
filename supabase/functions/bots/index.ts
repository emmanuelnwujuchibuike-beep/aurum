// supabase/functions/bots/index.ts
// Aurum Capital — customer actions on their trading bots (reading is direct, via RLS).
//
// POST { action, ... } with the user's access token.
//   create  { name?, strategy, symbols, params, budget, max_trade, daily_trade_limit?,
//             stop_loss_pct?, take_profit_pct?, max_drawdown_pct?, risk_ack: true }
//   update  { bot_id, budget?, max_trade?, daily_trade_limit?, stop_loss_pct?, take_profit_pct?, max_drawdown_pct? }
//   pause   { bot_id }
//   resume  { bot_id }
//   stop    { bot_id, sell: boolean }   — sell: sell everything the bot bought, at the live price
//
// A new or resumed bot is picked up by bot-runner within 15 minutes.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { allow } from "../_shared/redis.ts";
import { ANON, Bot, URL_, cleanConfig, execute, explain, prices, saveBot, settings, svc, syncPositions } from "../_shared/bot.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: { user } } = await createClient(URL_, ANON).auth.getUser(token);
  if (!user) return json({ error: "Please sign in again" }, 401);
  if (!(await allow(`bots:${user.id}`, 20, 60))) return json({ error: "Too many requests. Please wait a moment." }, 429);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid request" }, 400); }

  try {
    const s = await settings();
    const action = String(body.action ?? "");

    if (action === "create") {
      if (!s.bots.enabled) throw new Error("Trading bots are switched off at the moment.");
      if (body.risk_ack !== true) throw new Error("Please read and accept the risk notice first.");
      const { count } = await svc.from("trading_bots").select("id", { count: "exact", head: true }).eq("user_id", user.id).neq("status", "stopped");
      if ((count ?? 0) >= s.bots.max_bots_per_user) throw new Error(`You can run up to ${s.bots.max_bots_per_user} bots at a time.`);
      const cfg = cleanConfig(body, s.trading.min_trade, s.bots.min_budget);
      const { data, error } = await svc.from("trading_bots")
        .insert({ ...cfg, user_id: user.id, risk_ack_at: new Date().toISOString() }).select().single();
      if (error) throw new Error(error.message);
      return json({ ok: true, bot: data });
    }

    // Every other action targets one of the caller's own bots
    const id = String(body.bot_id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Bot not found");
    const { data: bot } = await svc.from("trading_bots").select("*").eq("id", id).eq("user_id", user.id).maybeSingle();
    if (!bot) throw new Error("Bot not found");
    const b = bot as Bot;
    if (b.status === "stopped") throw new Error("This bot is stopped. Create a new one to trade again.");

    if (action === "pause") {
      await svc.from("trading_bots").update({ status: "paused", status_reason: "Paused by you", updated_at: new Date().toISOString() }).eq("id", id);
      return json({ ok: true });
    }

    if (action === "resume") {
      if (!s.bots.enabled) throw new Error("Trading bots are switched off at the moment.");
      await svc.from("trading_bots").update({ status: "active", status_reason: null, next_run_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id);
      return json({ ok: true });
    }

    if (action === "update") {
      // Strategy and assets are fixed; limits can change. Re-validate the whole config.
      const merged = { ...b, ...Object.fromEntries(Object.entries(body).filter(([k]) =>
        ["budget", "max_trade", "daily_trade_limit", "stop_loss_pct", "take_profit_pct", "max_drawdown_pct"].includes(k))) };
      const cfg = cleanConfig(merged as unknown as Record<string, unknown>, s.trading.min_trade, s.bots.min_budget);
      const { data, error } = await svc.from("trading_bots").update({
        budget: cfg.budget, max_trade: cfg.max_trade, daily_trade_limit: cfg.daily_trade_limit,
        stop_loss_pct: cfg.stop_loss_pct, take_profit_pct: cfg.take_profit_pct, max_drawdown_pct: cfg.max_drawdown_pct,
        updated_at: new Date().toISOString(),
      }).eq("id", id).select().single();
      if (error) throw new Error(error.message);
      return json({ ok: true, bot: data });
    }

    if (action === "stop") {
      // Stop first, so the scheduled runner can't place another order meanwhile
      await svc.from("trading_bots").update({ status: "stopped", status_reason: "Stopped by you", updated_at: new Date().toISOString() }).eq("id", id);
      const sold: Record<string, unknown>[] = [];
      if (body.sell === true) {
        await syncPositions(b);
        const syms = Object.keys(b.positions);
        if (syms.length) {
          const px = await prices(syms);
          const runKey = `stop-${Date.now()}`;
          for (const sym of syms) {
            if (!px[sym]) throw new Error(`No live price for ${sym} right now. The bot is stopped; sell ${sym} from your portfolio or try again.`);
            const t = await execute(b, { side: "sell", symbol: sym, qty: b.positions[sym].qty, reason: { rule: "manual_stop", price: px[sym] } }, px[sym], runKey, s.trading.spot_fee);
            if (t) sold.push(t);
          }
        }
      }
      await saveBot(b);
      for (const t of sold) await svc.from("bot_trades").update({ explanation: await explain(b, t) }).eq("id", t.id);
      return json({ ok: true, sold: sold.length });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
