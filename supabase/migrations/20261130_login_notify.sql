-- Email the admin on every user sign-in (email & password, Google, magic link…).
-- GoTrue sets auth.users.last_sign_in_at on each real sign-in (not on token refresh),
-- so a trigger on that column catches every login, whatever page or device it came from.
-- The very first sign-in is the sign-up itself, already announced by new-user-handler.
-- The call is asynchronous (pg_net) and errors are swallowed: it can never block a sign-in.
-- Uses the same internal secret as the bot scheduler (vault: bot_cron_secret = BOT_CRON_SECRET).

create or replace function public.notify_admin_sign_in() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.last_sign_in_at is null then return new; end if;
  perform net.http_post(
    url     := 'https://ttwwthfeordsojmcjwxn.supabase.co/functions/v1/login-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-internal-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'bot_cron_secret')
    ),
    body    := jsonb_build_object('id', new.id),
    timeout_milliseconds := 10000
  );
  return new;
exception when others then
  return new;
end $$;
revoke all on function public.notify_admin_sign_in() from public, anon, authenticated;

drop trigger if exists on_auth_user_signed_in on auth.users;
create trigger on_auth_user_signed_in
  after update of last_sign_in_at on auth.users
  for each row
  when (new.last_sign_in_at is distinct from old.last_sign_in_at)
  execute function public.notify_admin_sign_in();
