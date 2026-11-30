// supabase/functions/login-notify/index.ts
// Aurum Capital — emails the admin every time a user signs in (email & password, Google, …).
// Called by the database trigger on auth.users.last_sign_in_at (see
// migrations/20261130_login_notify.sql) with the x-internal-secret header; not callable by users.
// Only the user id comes from the caller; everything in the email is read from the database.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { tryLock } from "../_shared/redis.ts";
import { adminRecipients, button, esc, layout, p, rows, sendEmail, usd } from "../_shared/email.ts";

const SECRET = Deno.env.get("BOT_CRON_SECRET") ?? ""; // shared internal secret (vault: bot_cron_secret)
const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const METHOD: Record<string, string> = { email: "Email & password", google: "Google" };
const when = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) + " · " +
    d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC" }) + " UTC";
};

serve(async (req) => {
  if (!SECRET || req.headers.get("x-internal-secret") !== SECRET) return new Response("Forbidden", { status: 403 });
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }
  const id = String(body.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ ignored: "bad id" });

  // One email per sign-in, even if the trigger fires twice (two tabs, retries)
  if (!(await tryLock(`signin:${id}`, 60))) return Response.json({ ignored: "duplicate" });

  const { data: { user } } = await svc.auth.admin.getUserById(id);
  if (!user?.email || !user.last_sign_in_at) return Response.json({ ignored: "no user" });

  const { data: profile } = await svc.from("profiles").select("first_name,last_name,cash,is_admin").eq("id", id).maybeSingle();
  const meta = user.user_metadata ?? {};
  const name = [profile?.first_name ?? meta.first_name ?? meta.given_name, profile?.last_name ?? meta.last_name ?? meta.family_name]
    .filter(Boolean).join(" ").trim() || String(meta.full_name ?? meta.name ?? "").trim() || "No name yet";
  const provider = String(user.app_metadata?.provider ?? "email");
  const method = METHOD[provider] ?? provider[0].toUpperCase() + provider.slice(1);

  const html = await layout({
    audience: "admin",
    preheader: `${name} signed in · ${user.email}`,
    eyebrow: "Sign-in",
    title: `${esc(name)} <em>signed in</em>`,
    body:
      p("A user just signed in to Aurum Capital.") +
      rows([
        { label: "Name", value: esc(name) },
        { label: "Email", value: esc(user.email), mono: true },
        { label: "Method", value: esc(method) },
        { label: "Signed in", value: esc(when(user.last_sign_in_at)) },
        { label: "Member since", value: esc(when(user.created_at)) },
        ...(profile?.cash != null ? [{ label: "Cash balance", value: esc(usd(Number(profile.cash))), mono: true }] : []),
        ...(profile?.is_admin ? [{ label: "Role", value: "Admin", tone: "gold" as const }] : []),
        { label: "User ID", value: esc(id), mono: true },
      ]) +
      button("Open the admin dashboard", "https://www.aurumcapitalinvest.com/admin.html#users"),
  });

  const to = await adminRecipients();
  if (!to.length) return Response.json({ ignored: "no admin recipients" });
  try {
    const r = await sendEmail({ to, subject: `Sign-in: ${name} · ${user.email}`, html });
    return Response.json({ ok: true, id: r.id });
  } catch (e) {
    console.error("[login-notify]", (e as Error).message);
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
});
