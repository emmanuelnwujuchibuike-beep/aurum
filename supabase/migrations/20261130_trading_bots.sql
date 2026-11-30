-- AI trading bots: rule-based strategies that trade a customer's real balance within
-- limits the customer sets. Every order goes through the same mx_buy / mx_sell functions
-- as a manual trade (server price, balance check, fees, idempotency). A bot only ever
-- sells what it bought itself. Results are the bot's real executed trades at real prices;
-- admin P&L overrides never apply to bots.
--
-- Customers read their own bots and bot trades (RLS). All writes go through the `bots`
-- and `bot-runner` edge functions (service role).

begin;

create table if not exists public.trading_bots (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 40),
  strategy          text not null check (strategy in ('dca', 'trend', 'rebalance')),
  symbols           text[] not null check (cardinality(symbols) between 1 and 4),
  params            jsonb not null default '{}'::jsonb,
  -- limits set by the customer
  budget            numeric not null check (budget >= 10),          -- max USD the bot may have invested (at cost)
  max_trade         numeric not null check (max_trade >= 10),       -- max USD per order
  daily_trade_limit int     not null default 6 check (daily_trade_limit between 1 and 50),
  stop_loss_pct     numeric check (stop_loss_pct is null or (stop_loss_pct > 0 and stop_loss_pct < 100)),
  take_profit_pct   numeric check (take_profit_pct is null or take_profit_pct > 0),
  max_drawdown_pct  numeric not null default 25 check (max_drawdown_pct > 0 and max_drawdown_pct <= 100),
  -- state (server only)
  status            text not null default 'active' check (status in ('active', 'paused', 'stopped')),
  status_reason     text,
  positions         jsonb not null default '{}'::jsonb,  -- { "BTC": { "qty": 0.01, "cost": 600.12 } }
  state             jsonb not null default '{}'::jsonb,  -- strategy timers, e.g. { "next_buy": "...", "next_check": "..." }
  realized_pnl      numeric not null default 0,
  fees_paid         numeric not null default 0,
  trades_count      int not null default 0,
  next_run_at       timestamptz not null default now(),
  last_run_at       timestamptz,
  last_error        text,
  risk_ack_at       timestamptz not null,                -- customer accepted the risk notice
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists trading_bots_user_idx on public.trading_bots (user_id);
create index if not exists trading_bots_due_idx on public.trading_bots (next_run_at) where status = 'active';

create table if not exists public.bot_trades (
  id           uuid primary key default gen_random_uuid(),
  bot_id       uuid not null references public.trading_bots(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  side         text not null check (side in ('buy', 'sell')),
  symbol       text not null,
  qty          numeric not null,
  price        numeric not null,
  usd          numeric not null,          -- buy: total paid incl. fee; sell: net received
  fee          numeric not null default 0,
  pnl          numeric,                   -- realised P&L on sells
  tx_id        uuid,                      -- the row in public.transactions
  reason       jsonb not null,            -- the signal that triggered the order (facts only)
  explanation  text,                      -- plain-English note written by Claude after the trade
  created_at   timestamptz not null default now()
);
create index if not exists bot_trades_bot_idx on public.bot_trades (bot_id, created_at desc);
create index if not exists bot_trades_user_idx on public.bot_trades (user_id, created_at desc);

alter table public.trading_bots enable row level security;
alter table public.bot_trades enable row level security;

drop policy if exists "own bots readable" on public.trading_bots;
create policy "own bots readable" on public.trading_bots for select using (auth.uid() = user_id);
drop policy if exists "own bot trades readable" on public.bot_trades;
create policy "own bot trades readable" on public.bot_trades for select using (auth.uid() = user_id);
-- no insert/update/delete policies: writes only through the edge functions (service role)

-- The runner claims due bots atomically, so two overlapping runs never act on the same bot
create or replace function public.bot_claim_due(p_limit int default 25) returns setof public.trading_bots
language sql security definer set search_path = public as $$
  update public.trading_bots b
     set last_run_at = now(), next_run_at = now() + interval '15 minutes', updated_at = now()
   where b.id in (
     select id from public.trading_bots
      where status = 'active' and next_run_at <= now()
      order by next_run_at
      limit greatest(1, least(p_limit, 100))
      for update skip locked)
  returning b.*;
$$;
revoke all on function public.bot_claim_due(int) from public, anon, authenticated;

-- Admin kill switch + defaults (admin-editable in site_settings)
insert into public.site_settings (key, value) values
  ('bots', '{"enabled": true, "max_bots_per_user": 3, "explain_trades": true}'::jsonb)
on conflict (key) do nothing;

commit;

-- ── Schedule: run due bots every 15 minutes ───────────────────────────────────
-- Needs pg_cron + pg_net (Database → Extensions) and a Vault secret named
-- `bot_cron_secret` holding the same value as the BOT_CRON_SECRET edge-function secret:
--   select vault.create_secret('<long random string>', 'bot_cron_secret');
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('trading-bots') where exists (select 1 from cron.job where jobname = 'trading-bots');
select cron.schedule(
  'trading-bots',
  '*/15 * * * *',
  $$
  select net.http_post(
    url     := 'https://ttwwthfeordsojmcjwxn.supabase.co/functions/v1/bot-runner',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'bot_cron_secret')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $$
);
