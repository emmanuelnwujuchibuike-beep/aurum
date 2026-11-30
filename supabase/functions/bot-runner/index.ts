// supabase/functions/bot-runner/index.ts
// Aurum Capital — runs every active trading bot that is due. Called every 15 minutes by
// pg_cron (see migrations/20261130_trading_bots.sql) with the x-cron-secret header.
// Not callable by customers.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Bot, PauseBot, WaitForFunds, decide, execute, explain, prices, saveBot, settings, svc, syncPositions } from "../_shared/bot.ts";

const SECRET = Deno.env.get("BOT_CRON_SECRET") ?? "";

serve(async (req) => {
  if (!SECRET || req.headers.get("x-cron-secret") !== SECRET) return new Response("Forbidden", { status: 403 });

  const s = await settings();
  if (!s.bots.enabled) return Response.json({ ok: true, skipped: "bots disabled by admin" });

  const { data: due, error } = await svc.rpc("bot_claim_due", { p_limit: 25 });
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const bots = (due ?? []) as Bot[];
  if (!bots.length) return Response.json({ ok: true, ran: 0 });

  // One price request for every symbol the due bots trade
  const all = [...new Set(bots.flatMap((b) => [...b.symbols, ...Object.keys(b.positions ?? {})]))];
  let px: Record<string, number>;
  try { px = await prices(all); } catch (e) {
    // No reliable prices → nobody trades this round; retry on the next tick
    await svc.from("trading_bots").update({ last_error: `Skipped: ${(e as Error).message}` }).in("id", bots.map((b) => b.id));
    return Response.json({ ok: false, error: (e as Error).message }, { status: 503 });
  }

  const runKey = new Date().toISOString().slice(0, 16); // one idempotency bucket per run
  const summary: Array<Record<string, unknown>> = [];

  for (const bot of bots) {
    const made: Record<string, unknown>[] = [];
    const before = { ...bot.state }; // timers before this run, restored if a buy has to wait for funds
    try {
      await syncPositions(bot);
      const d = await decide(bot, px, s.trading.min_trade);
      bot.state = d.state;
      if (d.pause) {
        await saveBot(bot, { status: "paused", status_reason: d.pause, last_error: null });
        summary.push({ bot: bot.id, paused: d.pause });
        continue;
      }

      const since = new Date(Date.now() - 86_400_000).toISOString();
      const { count } = await svc.from("bot_trades").select("id", { count: "exact", head: true }).eq("bot_id", bot.id).gte("created_at", since);
      let left = bot.daily_trade_limit - (count ?? 0);

      for (const o of d.orders) {
        // Stop/take-profit exits always run; new risk respects the daily order limit
        const isExit = o.reason.rule === "stop_loss" || o.reason.rule === "take_profit";
        if (left <= 0 && !isExit) break;
        // The customer may have paused or stopped the bot while this run was in progress
        const { data: cur } = await svc.from("trading_bots").select("status").eq("id", bot.id).single();
        if (cur?.status !== "active") break;
        const t = await execute(bot, o, px[o.symbol], runKey, s.trading.spot_fee);
        if (t) { made.push(t); left -= 1; }
      }
      await saveBot(bot, { last_error: null });
    } catch (e) {
      if (e instanceof WaitForFunds) {
        // Stay active and retry on the next run: keep the schedule (a missed weekly buy is not skipped)
        bot.state = before;
        await saveBot(bot, { last_error: e.message });
      } else if (e instanceof PauseBot) await saveBot(bot, { status: "paused", status_reason: e.message, last_error: null });
      else await saveBot(bot, { last_error: (e as Error).message.slice(0, 300) });
    }

    // Plain-English notes after the orders are done, so a slow note never delays a trade
    if (s.bots.explain_trades) {
      for (const t of made) {
        const note = await explain(bot, t);
        await svc.from("bot_trades").update({ explanation: note }).eq("id", t.id);
      }
    }
    summary.push({ bot: bot.id, trades: made.length });
  }
  return Response.json({ ok: true, ran: bots.length, summary });
});
