/* Aurum Capital — sign-in / create-account pop-up, on every page.
   • Continue with Google (shown once Google is enabled in Supabase Auth), or email + password.
   • Opens instantly for: any element with data-auth="signin"|"signup" (optional data-next), and —
     for visitors who aren't signed in — any link to an account page or to signup.html.
   • Same Supabase calls as signup.html, so the session is stored where every page reads it.
   • Email sign-ups confirm by email; the link comes back through signup.html. */
(function () {
  'use strict';
  if (window.AurumAuth) return;
  var REF = 'ttwwthfeordsojmcjwxn';
  var API = 'https://' + REF + '.supabase.co';
  var ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR0d3d0aGZlb3Jkc29qbWNqd3huIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4MDE0OTIsImV4cCI6MjA5NTM3NzQ5Mn0.pMaGWupL4qEJKbQuYPJN2p4Z_reh2IvKgqR8sDie37w';
  var PRIVATE = /^(dashboard|invest|trade|profile|portfolio|transactions|deposit|withdraw|admin)\.html$/i;
  var client = null, google = null, next = null, mode = 'signup', lastFocus = null;

  function sb() { return client || (client = import('./supabaseClient.js').then(function (m) { return m.supabase; })); }
  function $(id) { return document.getElementById(id); }
  function signedIn() { try { var t = JSON.parse(localStorage.getItem('sb-' + REF + '-auth-token') || 'null'); return !!(t && t.refresh_token); } catch (e) { return false; } }
  // Is "Continue with Google" switched on in Supabase Auth? (public settings endpoint, cached)
  function googleOn() {
    return google || (google = fetch(API + '/auth/v1/settings', { headers: { apikey: ANON } })
      .then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) { return !!(j.external && j.external.google); })
      .catch(function () { return false; }));
  }

  /* ── Finish a sign-in that came back to this page ─────────────────────────────
     Google (and email links) return with tokens in the address: #access_token=… or ?code=….
     Supabase sends them to the Site URL (usually the landing page) whenever the requested
     return address isn't on its Redirect URLs list, so every page completes the sign-in
     itself: store the session, then continue to where the user was going. */
  var NEXT_KEY = 'aurum_auth_next';
  (function finishReturn() {
    var page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    if (page === 'signup.html') return; // the sign-in page handles its own returns
    var hash = new URLSearchParams(location.hash.slice(1)), query = new URLSearchParams(location.search);
    if (hash.get('type') === 'recovery') { location.replace('signup.html' + location.hash); return; } // password reset UI lives there
    var tokens = !!hash.get('access_token'), code = query.has('code') && !!query.get('code'), failed = hash.get('error') || query.get('error');
    if (!tokens && !code && !failed) return;
    var wanted = null; try { wanted = localStorage.getItem(NEXT_KEY); localStorage.removeItem(NEXT_KEY); } catch (e) {}
    if (!wanted || !/^[a-z0-9_-]+\.html(\?[^#\s]*)?$/i.test(wanted) || /^signup\.html/i.test(wanted)) wanted = 'dashboard.html';
    var clean = location.pathname + (function () { query.delete('code'); query.delete('error'); query.delete('error_description'); var q = query.toString(); return q ? '?' + q : ''; })();
    if (failed) { history.replaceState(null, '', clean); return; }
    // Cover the page while the session is stored, so nothing flashes
    var cover = document.createElement('div');
    cover.setAttribute('role', 'status');
    cover.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:14px;background:var(--page,#EFE9E0);color:var(--ink,#1C1914);font:600 15px/1.4 Outfit,system-ui,sans-serif';
    cover.innerHTML = '<img src="image/favicon.svg" width="56" height="56" alt="" style="border-radius:50%">Signing you in…';
    (document.body || document.documentElement).appendChild(cover);
    sb().then(function (c) {
      // createClient reads the tokens / exchanges the code from the URL on load; wait for it
      return c.auth.getSession().then(function (r) {
        if (r.data && r.data.session) return true;
        return new Promise(function (res) {
          var sub = c.auth.onAuthStateChange(function (ev, s) { if (s) { sub.data.subscription.unsubscribe(); res(true); } });
          setTimeout(function () { res(false); }, 8000);
        });
      });
    }).then(function (ok) {
      history.replaceState(null, '', clean);
      if (ok && signedIn()) location.replace(wanted);
      else cover.remove();
    }).catch(function () { history.replaceState(null, '', clean); cover.remove(); });
  })();

  var G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
  var EYE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';

  var CSS = '#authM{max-width:none}#authM .sheet{max-width:480px;width:100%;margin:0 auto;max-height:94dvh;overflow-y:auto;gap:14px;padding-top:12px}' +
    '#authM .am-brand{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;padding:2px 0 4px}' +
    '#authM .am-brand img{width:48px;height:48px;border-radius:50%}' +
    '#authM .am-brand b{font:600 21px/1.2 var(--sans);letter-spacing:-.02em}#authM .am-brand span{font-size:13px;color:var(--muted)}' +
    '#authM .am-x{position:absolute;top:12px;right:14px;width:40px;height:40px;border-radius:12px;font-size:22px;color:var(--muted)}' +
    '#authM .am-g{min-height:52px;border-radius:14px;display:flex;align-items:center;justify-content:center;gap:10px;font-size:15px;font-weight:600;width:100%;background:#fff;color:#1f1f1f;border:1px solid rgba(0,0,0,.14);box-shadow:0 1px 2px rgba(0,0,0,.06)}' +
    '#authM .am-g:active{background:#f2f2f2}' +
    '#authM .am-or{display:flex;align-items:center;gap:12px;font-size:12px;color:var(--muted)}#authM .am-or::before,#authM .am-or::after{content:"";flex:1;height:1px;background:var(--line)}' +
    '#authM .am-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;border-radius:14px;padding:4px}' +
    '#authM .am-tabs button{min-height:40px;border-radius:10px;font-size:13.5px;font-weight:600;color:var(--muted)}' +
    '#authM .am-tabs button[aria-pressed="true"]{background:var(--chip-on);color:var(--ink);box-shadow:var(--raise-xs)}' +
    '#authM form{display:flex;flex-direction:column;gap:12px}' +
    '#authM .am-pw{position:relative}#authM .am-pw .input{padding-right:52px}#authM .am-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:42px;height:42px;border-radius:10px;color:var(--muted);display:flex;align-items:center;justify-content:center}' +
    '#authM .am-row{display:flex;justify-content:space-between;align-items:center}#authM .am-row .link{min-height:32px;font-size:12.5px}' +
    '#authM .am-err{font-size:13px;color:var(--down);min-height:1em;margin:-2px 0}#authM .am-msg{font-size:14px;line-height:1.6;color:var(--ink-2);text-align:center}' +
    '#authM .am-legal{font-size:11.5px;line-height:1.55;color:var(--muted);text-align:center}#authM .am-legal a{color:var(--ink);font-weight:600}' +
    '@media (min-width:700px){#authM{justify-content:center;padding:20px}#authM .sheet{border-radius:24px;max-width:420px;width:100%;margin:0 auto;border:1px solid var(--line)}#authM .grab{display:none}}';

  function build() {
    if ($('authM')) return;
    if (!$('authM-css')) { var st = document.createElement('style'); st.id = 'authM-css'; st.textContent = CSS; document.head.appendChild(st); }
    var el = document.createElement('div');
    el.className = 'overlay'; el.id = 'authM'; el.hidden = true;
    el.innerHTML =
      '<button class="scrim" data-am-close aria-label="Close"></button>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="am-title">' +
        '<span class="grab" aria-hidden="true"></span>' +
        '<button type="button" class="am-x" data-am-close aria-label="Close">×</button>' +
        '<div class="am-brand"><img src="image/favicon.svg" width="48" height="48" alt=""><b id="am-title">Welcome to Aurum Capital</b><span id="am-sub">Sign in or create your account</span></div>' +
        '<div id="am-main" class="stack g14">' +
          '<button type="button" class="am-g" id="am-google">' + G + 'Continue with Google</button>' +
          '<div class="am-or" id="am-or">or continue with email</div>' +
          '<div class="am-tabs inset" role="group" aria-label="Account"><button type="button" data-am-tab="signup">Create account</button><button type="button" data-am-tab="signin">Sign in</button></div>' +
          '<form id="am-form" novalidate>' +
            '<label class="field">Email<input class="input" id="am-em" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com"></label>' +
            '<div class="field"><span class="am-row"><label for="am-pw">Password</label><button type="button" class="link" id="am-forgot" hidden>Forgot password?</button></span>' +
              '<div class="am-pw"><input class="input" id="am-pw" type="password" autocomplete="new-password" placeholder="At least 8 characters"><button type="button" class="am-eye" id="am-eye" aria-label="Show password">' + EYE + '</button></div></div>' +
            '<p class="am-err" id="am-err" role="alert"></p>' +
            '<button class="btn gold" type="submit" id="am-go">Create account</button>' +
          '</form>' +
        '</div>' +
        '<div id="am-reset" class="stack g12" hidden>' +
          '<label class="field">Email<input class="input" id="am-rem" type="email" autocomplete="email" inputmode="email"></label>' +
          '<p class="am-err" id="am-rerr" role="alert"></p>' +
          '<button type="button" class="btn gold" id="am-rgo">Send reset link</button>' +
          '<button type="button" class="link" data-am-tab="signin" style="justify-content:center">← Back to sign in</button>' +
        '</div>' +
        '<div id="am-done" class="stack g12" hidden><p class="am-msg" id="am-done-msg"></p>' +
          '<button type="button" class="btn-sm raised-sm" id="am-resend">Resend email</button>' +
          '<button type="button" class="link" data-am-tab="signin" style="justify-content:center">I’ve confirmed, sign in</button></div>' +
        '<p class="am-legal">By continuing, you agree to our <a href="privacy-policy.html#terms" target="_blank" rel="noopener">Terms of Service</a> and <a href="privacy-policy.html" target="_blank" rel="noopener">Privacy Policy</a>, and confirm you understand that investing involves risk.</p>' +
      '</div>';
    document.body.appendChild(el);
    el.addEventListener('click', function (e) {
      if (e.target.closest('[data-am-close]')) { close(); return; }
      var t = e.target.closest('[data-am-tab]'); if (t) show(t.getAttribute('data-am-tab'));
    });
    $('am-form').addEventListener('submit', submit);
    $('am-google').addEventListener('click', withGoogle);
    $('am-forgot').addEventListener('click', function () { $('am-rem').value = $('am-em').value.trim(); view('reset'); $('am-title').textContent = 'Reset your password'; $('am-sub').textContent = 'We’ll email you a link to choose a new one.'; });
    $('am-rgo').addEventListener('click', resetPw);
    $('am-resend').addEventListener('click', resend);
    $('am-eye').addEventListener('click', function () { var i = $('am-pw'), s = i.type === 'password'; i.type = s ? 'text' : 'password'; this.setAttribute('aria-label', s ? 'Hide password' : 'Show password'); });
  }

  function view(v) { $('am-main').hidden = v !== 'main'; $('am-reset').hidden = v !== 'reset'; $('am-done').hidden = v !== 'done'; }
  function show(m) {
    mode = m === 'signin' ? 'signin' : 'signup'; view('main'); $('am-err').textContent = '';
    document.querySelectorAll('#authM .am-tabs [data-am-tab]').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-am-tab') === mode ? 'true' : 'false'); });
    $('am-title').textContent = mode === 'signin' ? 'Welcome back' : 'Create your account';
    $('am-sub').textContent = mode === 'signin' ? 'Sign in to continue' : 'Just your email and a password';
    $('am-go').textContent = mode === 'signin' ? 'Sign in' : 'Create account';
    $('am-pw').autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
    $('am-pw').placeholder = mode === 'signin' ? 'Your password' : 'At least 8 characters';
    $('am-forgot').hidden = mode !== 'signin';
    setTimeout(function () { var f = $('am-em'); if (f && !f.value) f.focus(); }, 40);
  }
  function open(m, nxt) {
    build(); sb();
    googleOn();
    next = nxt || null; lastFocus = document.activeElement;
    $('authM').hidden = false; document.documentElement.classList.add('menu-open');
    show(m);
  }
  function close() {
    var m = $('authM'); if (!m) return;
    m.hidden = true; document.documentElement.classList.remove('menu-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function here() { return (location.pathname.split('/').pop() || 'index.html') + location.search; }
  function target() { return next || here(); }
  function done() { location.replace(target()); }
  function busy(on) { var b = $('am-go'); b.disabled = on; b.textContent = on ? 'Please wait…' : (mode === 'signin' ? 'Sign in' : 'Create account'); }
  function remember() { try { localStorage.setItem(NEXT_KEY, /^signup.html/i.test(target()) ? 'dashboard.html' : target()); } catch (e) {} }
  function backUrl() { return location.origin + '/signup.html?next=' + encodeURIComponent(/^signup\.html/i.test(target()) ? 'dashboard.html' : target().split('?')[0]); }

  async function withGoogle() {
    $('am-err').textContent = '';
    // Until Google is enabled in Supabase Auth, say so instead of sending people to an error page
    if (!(await googleOn())) { google = null; $('am-err').textContent = 'Google sign-in is being set up. Please use your email for now.'; return; }
    remember();
    try {
      var r = await (await sb()).auth.signInWithOAuth({ provider: 'google', options: { redirectTo: backUrl() } });
      if (r.error) throw r.error;
    } catch (err) { $('am-err').textContent = 'Google sign-in isn’t available right now. Please use email.'; }
  }
  async function submit(e) {
    e.preventDefault(); $('am-err').textContent = '';
    var em = $('am-em').value.trim(), pw = $('am-pw').value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { $('am-err').textContent = 'Enter a valid email address.'; return; }
    if (mode === 'signup' && pw.length < 8) { $('am-err').textContent = 'Use at least 8 characters for your password.'; return; }
    if (!pw) { $('am-err').textContent = 'Enter your password.'; return; }
    busy(true);
    try {
      var c = await sb();
      if (mode === 'signin') {
        var r = await c.auth.signInWithPassword({ email: em, password: pw });
        if (r.error) throw r.error;
        done(); return;
      }
      remember();
      var u = await c.auth.signUp({ email: em, password: pw, options: { emailRedirectTo: backUrl() } });
      if (u.error) throw u.error;
      if (u.data && u.data.user) {
        fetch(API + '/functions/v1/new-user-handler', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ANON }, body: JSON.stringify({ id: u.data.user.id }) }).catch(function () {});
      }
      if (u.data && u.data.session) { done(); return; }
      view('done'); $('am-title').textContent = 'Check your inbox'; $('am-sub').textContent = 'One last step';
      $('am-done-msg').textContent = 'We sent a confirmation link to ' + em + '. Open it to activate your account; you’ll come straight back here, signed in.';
    } catch (err) {
      $('am-err').textContent = /email not confirmed/i.test(err.message) ? 'Please confirm your email first. Check your inbox.'
        : /invalid login/i.test(err.message) ? 'Email or password is incorrect.' : err.message;
    }
    busy(false);
  }
  async function resend() {
    var b = $('am-resend'); b.disabled = true;
    try { await (await sb()).auth.resend({ type: 'signup', email: $('am-em').value.trim(), options: { emailRedirectTo: backUrl() } }); b.textContent = 'Sent again'; }
    catch (err) { b.textContent = 'Try again later'; }
  }
  async function resetPw() {
    var em = $('am-rem').value.trim(); $('am-rerr').textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { $('am-rerr').textContent = 'Enter a valid email address.'; return; }
    $('am-rgo').disabled = true;
    try {
      var r = await (await sb()).auth.resetPasswordForEmail(em, { redirectTo: location.origin + '/signup.html' });
      if (r.error) throw r.error;
      view('done'); $('am-resend').hidden = true; $('am-title').textContent = 'Check your inbox';
      $('am-done-msg').textContent = 'If an account exists for ' + em + ', a password reset link is on its way.';
    } catch (err) { $('am-rerr').textContent = err.message; }
    $('am-rgo').disabled = false;
  }

  // Open from buttons, and instead of leaving the page for an account page / the sign-in page.
  // Capture phase, so it runs before the in-app router (which skips clicks already handled).
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    var b = e.target.closest && e.target.closest('[data-auth]');
    if (b) { e.preventDefault(); open(b.getAttribute('data-auth'), b.getAttribute('data-next')); return; }
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.target || a.origin !== location.origin || signedIn() || /^signup\.html$/i.test(here().split('?')[0])) return;
    var page = a.pathname.split('/').pop();
    if (PRIVATE.test(page)) { e.preventDefault(); open('signin', page + a.search); return; }
    if (/^signup\.html$/i.test(page)) {
      e.preventDefault();
      var q = new URLSearchParams(a.search), n = q.get('next');
      open(q.get('tab') === 'signup' || q.get('tab') === 'su' ? 'signup' : (n ? 'signin' : 'signup'), n && /^[a-z0-9_-]+\.html/i.test(n) ? n : 'dashboard.html');
    }
  }, true);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('authM') && !$('authM').hidden) close(); });
  window.AurumAuth = { open: open, close: close };
})();
