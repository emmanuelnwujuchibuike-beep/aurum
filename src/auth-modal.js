/* Aurum Capital — sign-in / create-account pop-up.
   Any element with data-auth="signin" | "signup" opens it (optional data-next="page.html";
   default: stay on this page). It opens instantly; the Supabase client loads in the
   background. It uses the same calls as signup.html (signInWithPassword / signUp with the
   new-user notification), so the session lands where every page reads it. */
(function () {
  'use strict';
  if (window.AurumAuth) return;
  var FN_NEW_USER = 'https://ttwwthfeordsojmcjwxn.supabase.co/functions/v1/new-user-handler';
  var ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR0d3d0aGZlb3Jkc29qbWNqd3huIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4MDE0OTIsImV4cCI6MjA5NTM3NzQ5Mn0.pMaGWupL4qEJKbQuYPJN2p4Z_reh2IvKgqR8sDie37w';
  var client = null, next = null, mode = 'signup', lastFocus = null;

  function sb() { return client || (client = import('./supabaseClient.js').then(function (m) { return m.supabase; })); }
  function $(id) { return document.getElementById(id); }

  var CSS = '#authM .sheet{max-height:92dvh;overflow-y:auto;gap:12px}' +
    '#authM .am-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;border-radius:14px;padding:4px}' +
    '#authM .am-tabs button{min-height:42px;border-radius:10px;font-size:14px;font-weight:600;color:var(--muted)}' +
    '#authM .am-tabs button[aria-pressed="true"]{background:var(--chip-on);color:var(--ink);box-shadow:var(--raise-xs)}' +
    '#authM form{display:flex;flex-direction:column;gap:12px}#authM .am-2{display:grid;grid-template-columns:1fr 1fr;gap:10px}' +
    '#authM .am-err{font-size:13px;color:var(--down);min-height:1em}#authM .am-ok{font-size:14px;line-height:1.6;color:var(--ink-2)}' +
    '#authM .am-terms{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.5;color:var(--ink-2)}' +
    '#authM .am-terms input{width:18px;height:18px;margin:2px 0 0;accent-color:var(--gold);flex:none}' +
    '#authM .am-head{display:flex;justify-content:space-between;align-items:center}#authM .am-x{width:40px;height:40px;border-radius:12px;font-size:20px;color:var(--muted)}' +
    '@media (min-width:700px){#authM{justify-content:center;padding:20px}#authM .sheet{border-radius:24px;max-width:440px;width:100%;margin:0 auto;border:1px solid var(--line)}}';

  function build() {
    if ($('authM')) return;
    if (!$('authM-css')) { var st = document.createElement('style'); st.id = 'authM-css'; st.textContent = CSS; document.head.appendChild(st); }
    var el = document.createElement('div');
    el.className = 'overlay'; el.id = 'authM'; el.hidden = true;
    el.innerHTML =
      '<button class="scrim" data-am-close aria-label="Close"></button>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="am-title">' +
        '<span class="grab" aria-hidden="true"></span>' +
        '<div class="am-head"><b id="am-title" style="font-size:19px">Start trading</b><button type="button" class="am-x" data-am-close aria-label="Close">×</button></div>' +
        '<div class="am-tabs inset" role="group" aria-label="Account"><button type="button" data-am-tab="signup">Create account</button><button type="button" data-am-tab="signin">Sign in</button></div>' +
        '<form id="am-in" novalidate hidden>' +
          '<label class="field">Email<input class="input" id="am-in-em" type="email" autocomplete="email" inputmode="email"></label>' +
          '<label class="field">Password<input class="input" id="am-in-pw" type="password" autocomplete="current-password"></label>' +
          '<p class="am-err" id="am-in-err" role="alert"></p>' +
          '<button class="btn gold" type="submit" id="am-in-go">Sign in</button>' +
          '<a class="link" href="signup.html" style="justify-content:center;min-height:36px">Forgot password?</a>' +
        '</form>' +
        '<form id="am-up" novalidate>' +
          '<div class="am-2"><label class="field">First name<input class="input" id="am-fn" autocomplete="given-name"></label><label class="field">Last name<input class="input" id="am-ln" autocomplete="family-name"></label></div>' +
          '<label class="field">Email<input class="input" id="am-up-em" type="email" autocomplete="email" inputmode="email"></label>' +
          '<label class="field">Password <span class="muted" style="font-weight:400">(8+ characters)</span><input class="input" id="am-up-pw" type="password" autocomplete="new-password"></label>' +
          '<label class="am-terms"><input type="checkbox" id="am-terms"><span>I agree to the <a class="link" style="min-height:0;display:inline" href="privacy-policy.html#terms" target="_blank" rel="noopener">Terms of Service</a> and <a class="link" style="min-height:0;display:inline" href="privacy-policy.html" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>' +
          '<p class="am-err" id="am-up-err" role="alert"></p>' +
          '<button class="btn gold" type="submit" id="am-up-go">Create account</button>' +
        '</form>' +
        '<div id="am-done" hidden class="stack g10"><b style="font-size:16px">Check your inbox</b><p class="am-ok" id="am-done-msg"></p><button type="button" class="btn-sm raised-sm" data-am-tab="signin">I’ve confirmed, sign in</button></div>' +
        '<p class="muted" style="font-size:11px;line-height:1.5;text-align:center">Investing involves risk. You can lose money.</p>' +
      '</div>';
    document.body.appendChild(el);
    el.addEventListener('click', function (e) {
      if (e.target.closest('[data-am-close]')) { close(); return; }
      var t = e.target.closest('[data-am-tab]'); if (t) show(t.getAttribute('data-am-tab'));
    });
    $('am-in').addEventListener('submit', signIn);
    $('am-up').addEventListener('submit', signUp);
  }

  function show(m) {
    mode = m;
    $('am-in').hidden = m !== 'signin'; $('am-up').hidden = m !== 'signup'; $('am-done').hidden = true;
    document.querySelectorAll('#authM [data-am-tab]').forEach(function (b) { if (b.closest('.am-tabs')) b.setAttribute('aria-pressed', b.getAttribute('data-am-tab') === m ? 'true' : 'false'); });
    $('am-title').textContent = m === 'signin' ? 'Welcome back' : 'Start trading';
    var f = $(m === 'signin' ? 'am-in-em' : 'am-fn'); if (f) setTimeout(function () { f.focus(); }, 30);
  }
  function open(m, nxt) {
    build(); sb(); // start loading the client now, so submitting is quick
    next = nxt || null; lastFocus = document.activeElement;
    $('authM').hidden = false; document.documentElement.classList.add('menu-open');
    show(m === 'signin' ? 'signin' : 'signup');
  }
  function close() {
    var m = $('authM'); if (!m) return;
    m.hidden = true; document.documentElement.classList.remove('menu-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function done() { location.replace(next || (location.pathname.split('/').pop() || 'index.html') + location.search); }
  function busy(id, on, label) { var b = $(id); b.disabled = on; b.textContent = on ? 'Please wait…' : label; }

  async function signIn(e) {
    e.preventDefault(); $('am-in-err').textContent = '';
    var em = $('am-in-em').value.trim(), pw = $('am-in-pw').value;
    if (!em || !pw) { $('am-in-err').textContent = 'Enter your email and password.'; return; }
    busy('am-in-go', true, 'Sign in');
    try {
      var r = await (await sb()).auth.signInWithPassword({ email: em, password: pw });
      if (r.error) throw r.error;
      done();
    } catch (err) {
      $('am-in-err').textContent = /email not confirmed/i.test(err.message) ? 'Please confirm your email first. Check your inbox.' : err.message;
      busy('am-in-go', false, 'Sign in');
    }
  }
  async function signUp(e) {
    e.preventDefault(); $('am-up-err').textContent = '';
    var fn = $('am-fn').value.trim(), ln = $('am-ln').value.trim(), em = $('am-up-em').value.trim(), pw = $('am-up-pw').value;
    if (!fn || !ln) { $('am-up-err').textContent = 'Enter your first and last name.'; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { $('am-up-err').textContent = 'Enter a valid email address.'; return; }
    if (pw.length < 8) { $('am-up-err').textContent = 'Password must be at least 8 characters.'; return; }
    if (!$('am-terms').checked) { $('am-up-err').textContent = 'Please accept the Terms of Service to continue.'; return; }
    busy('am-up-go', true, 'Create account');
    try {
      var back = location.origin + '/signup.html?next=' + encodeURIComponent(next || location.pathname.split('/').pop() || 'dashboard.html');
      var r = await (await sb()).auth.signUp({ email: em, password: pw, options: { emailRedirectTo: back, data: { first_name: fn, last_name: ln, phone: null } } });
      if (r.error) throw r.error;
      if (r.data && r.data.user) {
        fetch(FN_NEW_USER, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ANON }, body: JSON.stringify({ id: r.data.user.id }) }).catch(function () {});
      }
      if (r.data && r.data.session) { done(); return; }
      $('am-up').hidden = true; $('am-done').hidden = false;
      $('am-done-msg').textContent = 'We sent a confirmation link to ' + em + '. Open it to activate your account, then sign in here.';
      $('am-in-em').value = em;
    } catch (err) {
      $('am-up-err').textContent = err.message;
    }
    busy('am-up-go', false, 'Create account');
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-auth]');
    if (!a) return;
    e.preventDefault();
    open(a.getAttribute('data-auth'), a.getAttribute('data-next'));
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('authM') && !$('authM').hidden) close(); });
  window.AurumAuth = { open: open, close: close };
})();
