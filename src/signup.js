 import { supabase } from './supabaseClient.js';

const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR0d3d0aGZlb3Jkc29qbWNqd3huIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4MDE0OTIsImV4cCI6MjA5NTM3NzQ5Mn0.pMaGWupL4qEJKbQuYPJN2p4Z_reh2IvKgqR8sDie37w';
const EDGE_FUNCTION_URL = 'https://ttwwthfeordsojmcjwxn.supabase.co/functions/v1/new-user-handler';

/* ───────────────────────────────────────────────
   PARSE URL HASH — Supabase always redirects back
   with params in the hash, either for success or
   for errors (expired OTP, etc.).
─────────────────────────────────────────────── */
const hashParams        = new URLSearchParams(window.location.hash.slice(1));
const isConfirmOk       = hashParams.get('type') === 'signup'    && !!hashParams.get('access_token');
const isRecovery        = hashParams.get('type') === 'recovery'  && !!hashParams.get('access_token');
const isConfirmError    = !!hashParams.get('error');
// Back from Google: tokens in the hash (no "type"), or a ?code= to exchange
const isOAuthReturn     = (!!hashParams.get('access_token') && !hashParams.get('type')) || new URLSearchParams(window.location.search).has('code');
const isConfirmRedirect = isConfirmOk || isConfirmError || isRecovery || isOAuthReturn;

// Clean the hash from the address bar without a page reload
if (isConfirmRedirect) history.replaceState(null, '', window.location.pathname + window.location.search);

/* ───────────────────────────────────────────────
   GO TO THE APP — always location.replace(), so the
   sign-in page never stays in history. (With href,
   an iOS back-swipe returned here and showed the
   login form, which looked like being logged out.)
   ?next= is honoured only for same-site page paths.
─────────────────────────────────────────────── */
function appTarget() {
  const next = new URLSearchParams(window.location.search).get('next') || '';
  return /^[a-z0-9][a-z0-9_-]*\.html(\?[^#\s]*)?$/i.test(next) && !/^signup\.html/i.test(next) ? next : 'dashboard.html';
}
function goApp() { window.location.replace(appTarget()); }

// Continue with Google: Supabase sends the user to Google and back here (?next= kept)
window.googleSignIn = async function () {
  // Until Google is enabled in Supabase Auth, say so instead of sending people to an error page
  const s = await fetch('https://ttwwthfeordsojmcjwxn.supabase.co/auth/v1/settings', { headers: { apikey: SUPABASE_ANON_KEY } }).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  if (!(s.external && s.external.google)) {
    const li = !document.getElementById('liPanel').classList.contains('hidden');
    showErr(li ? 'liErr' : 'suErr', li ? 'liErrMsg' : 'suErrMsg', 'Google sign-in is being set up. Please use your email for now.');
    return;
  }
  const back = window.location.origin + '/signup.html' + (new URLSearchParams(window.location.search).get('next') ? '?next=' + encodeURIComponent(appTarget()) : '');
  // If Supabase returns to the Site URL instead, that page finishes sign-in and continues here
  try { localStorage.setItem('aurum_auth_next', appTarget()); } catch (e) {}
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back } });
  if (error) alert('Google sign-in isn’t available right now. Please use email.');
};

// Already signed in? Skip the form — also when iOS restores this page from its
// back-forward cache. Email links (confirm / reset / error) are left to finish.
function hasStoredSession() {
  try {
    const s = JSON.parse(localStorage.getItem('sb-ttwwthfeordsojmcjwxn-auth-token') || 'null');
    return !!(s && s.refresh_token);
  } catch { return false; }
}
if (!isConfirmRedirect && hasStoredSession()) goApp();
window.addEventListener('pageshow', e => { if (e.persisted && !isConfirmRedirect && hasStoredSession()) goApp(); });

// Handle on DOM ready so panel functions are available
document.addEventListener('DOMContentLoaded', () => {
  if (isRecovery) {
    showPanel('resetPwPanel');
    hideTabRow();
  } else if (isConfirmError) {
    const desc = (hashParams.get('error_description') || 'Email link is invalid or has expired.')
      .replace(/\+/g, ' ');
    const detail = document.getElementById('linkErrDetail');
    if (detail) detail.textContent = desc;
    showPanel('linkErrPanel');
    hideTabRow();
  } else if (isConfirmOk || isOAuthReturn) {
    showPanel('verifyPanel');
    hideTabRow();
  }

});

function hideTabRow() {
  const tabRow = document.querySelector('.tab-row');
  if (tabRow) tabRow.style.display = 'none';
}

// Listen for Supabase processing the confirmation token.
// SIGNED_IN fires once the access_token in the hash is exchanged for a session.
supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_IN' && session && isOAuthReturn && !isConfirmOk) { goApp(); return; }
  if (event === 'SIGNED_IN' && session && isConfirmOk) {
    setTimeout(() => {
      showSuccess();
      setTimeout(() => { goApp(); }, 3200);
    }, 800);
  }
});

/* ───────────────────────────────────────────────
   REQUEST NEW CONFIRMATION LINK
   Shown on the error panel when the OTP expired.
─────────────────────────────────────────────── */
window.requestNewLink = async function() {
  const email = (document.getElementById('resendEmailInp')?.value || '').trim();
  if (!email) {
    document.getElementById('resendEmailInp')?.classList.add('err');
    return;
  }

  const btn = document.getElementById('requestLinkBtn');
  const lbl = document.getElementById('requestLinkLbl');
  const spn = document.getElementById('requestLinkSpin');
  if (btn) btn.disabled = true;
  if (lbl) lbl.classList.add('hidden');
  if (spn) spn.classList.remove('hidden');

  const { error } = await supabase.auth.resend({ type: 'signup', email });

  if (lbl) lbl.classList.remove('hidden');
  if (spn) spn.classList.add('hidden');

  if (error) {
    if (btn) btn.disabled = false;
    // Show error inline
    const detail = document.getElementById('linkErrDetail');
    if (detail) detail.textContent = error.message;
  } else {
    // Success — switch to the "check inbox" panel
    pendingEmail = email;
    showConfirmPanel(email);
    const tabRow = document.querySelector('.tab-row');
    if (tabRow) tabRow.style.display = '';
  }
};

/* ───────────────────────────────────────────────
   SIGN UP
─────────────────────────────────────────────── */
// Store email for resend functionality
let pendingEmail = '';

const signupForm = document.getElementById('signup-form');

if (signupForm) {
  signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors();

    const email    = document.getElementById('email-input').value.trim();
    const password = document.getElementById('password-input').value;

    // ── Validation: email + password only (agreement: "By continuing, you agree…") ──
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showErr('suErr', 'suErrMsg', 'Please enter a valid email address.');
      document.getElementById('email-input').classList.add('err');
      return;
    }
    if (password.length < 8) {
      showErr('suErr', 'suErrMsg', 'Password must be at least 8 characters.');
      document.getElementById('password-input').classList.add('err');
      return;
    }

    setLoad('su', true);

    const redirectTo = window.location.origin + '/signup.html';

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectTo,
      },
    });

    setLoad('su', false);

    if (error) {
      showErr('suErr', 'suErrMsg', error.message);
      return;
    }

    // ── Notify admin/user via Edge Function ─────
    if (data.user) {
      try {
        await fetch(EDGE_FUNCTION_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          },
          // The server looks up the email and name itself; only the id is needed.
          body: JSON.stringify({ id: data.user.id }),
        });
      } catch (err) {
        console.error('Notification failed:', err);
      }
    }

    // ── Email confirmation required (session is null) ──────────
    // Show "check your inbox" panel and wait for the user to confirm.
    // If Supabase has email confirmation disabled, session will be set
    // and we skip straight to the success screen.
    if (!data.session) {
      pendingEmail = email;
      showConfirmPanel(email);
    } else {
      // Email confirmation is disabled — sign in immediately.
      showSuccess();
      setTimeout(() => { goApp(); }, 3200);
    }
  });
}

/* ───────────────────────────────────────────────
   RESEND CONFIRMATION EMAIL
─────────────────────────────────────────────── */
window.resendConf = async function() {
  const btn = document.getElementById('resendBtn');
  if (!pendingEmail) return;

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Sending…';
  }

  const { error } = await supabase.auth.resend({ type: 'signup', email: pendingEmail });

  if (btn) {
    if (error) {
      btn.disabled = false;
      btn.textContent = 'Resend email';
    } else {
      btn.textContent = 'Sent!';
      // Re-enable after 30 s cooldown
      setTimeout(() => {
        btn.disabled = false;
        btn.textContent = 'Resend email';
      }, 30_000);
    }
  }
};

/* ───────────────────────────────────────────────
   SIGN IN
─────────────────────────────────────────────── */
window.doLogin = async function(e) {
  e.preventDefault();
  clearErrors();

  const email    = document.getElementById('li-em').value.trim();
  const password = document.getElementById('li-pw').value;

  if (!email) {
    showErr('liErr', 'liErrMsg', 'Please enter your email address.');
    document.getElementById('li-em').classList.add('err');
    return;
  }
  if (!password) {
    showErr('liErr', 'liErrMsg', 'Please enter your password.');
    document.getElementById('li-pw').classList.add('err');
    return;
  }

  setLoad('li', true);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  setLoad('li', false);

  if (error) {
    // Surface friendly message when email not confirmed yet
    const msg = error.message.toLowerCase().includes('email not confirmed')
      ? 'Please confirm your email before signing in. Check your inbox.'
      : error.message;
    showErr('liErr', 'liErrMsg', msg);
    return;
  }

  goApp();
};

/* ───────────────────────────────────────────────
   FORGOT PASSWORD — send reset email
─────────────────────────────────────────────── */
window.showForgotPanel = function() {
  const liEmail = document.getElementById('li-em');
  const inp = document.getElementById('resetEmailInp');
  if (inp && liEmail && liEmail.value) inp.value = liEmail.value;
  showPanel('forgotPanel');
  hideTabRow();
};

window.sendResetLink = async function() {
  const email = (document.getElementById('resetEmailInp')?.value || '').trim();
  if (!email) {
    const inp = document.getElementById('resetEmailInp');
    if (inp) inp.classList.add('err');
    return;
  }

  const btn = document.getElementById('resetLinkBtn');
  const lbl = document.getElementById('resetLinkLbl');
  const spn = document.getElementById('resetLinkSpin');
  if (btn) btn.disabled = true;
  if (lbl) lbl.classList.add('hidden');
  if (spn) spn.classList.remove('hidden');

  const redirectTo = window.location.origin + '/signup.html';
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });

  if (lbl) lbl.classList.remove('hidden');
  if (spn) spn.classList.add('hidden');
  if (btn) btn.disabled = false;

  if (error) {
    const detail = document.getElementById('resetErrMsg');
    if (detail) { detail.textContent = error.message; detail.style.display = 'block'; }
  } else {
    const form = document.getElementById('resetForm');
    const sent = document.getElementById('resetSentMsg');
    if (form) form.style.display = 'none';
    if (sent) sent.style.display = 'block';
  }
};

/* ───────────────────────────────────────────────
   RESET PASSWORD — set new password after clicking
   the recovery link in email (type=recovery hash)
─────────────────────────────────────────────── */
window.updatePassword = async function() {
  const pw  = (document.getElementById('newPwInp')?.value  || '');
  const pw2 = (document.getElementById('newPw2Inp')?.value || '');
  const err = document.getElementById('resetPwErr');

  if (pw.length < 8) {
    if (err) { err.textContent = 'Password must be at least 8 characters.'; err.style.display = 'block'; }
    return;
  }
  if (pw !== pw2) {
    if (err) { err.textContent = 'Passwords do not match.'; err.style.display = 'block'; }
    return;
  }
  if (err) err.style.display = 'none';

  const btn = document.getElementById('updatePwBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Updating…'; }

  const { error } = await supabase.auth.updateUser({ password: pw });

  if (error) {
    if (err) { err.textContent = error.message; err.style.display = 'block'; }
    if (btn) { btn.disabled = false; btn.textContent = 'Set New Password'; }
  } else {
    const form = document.getElementById('resetPwForm');
    const ok   = document.getElementById('resetPwOk');
    if (form) form.style.display = 'none';
    if (ok)   ok.style.display = 'block';
    setTimeout(() => { goApp(); }, 2500);
  }
};

/* ───────────────────────────────────────────────
   PANEL MANAGEMENT
─────────────────────────────────────────────── */
const PANELS = ['suPanel', 'liPanel', 'confirmPanel', 'verifyPanel', 'linkErrPanel', 'forgotPanel', 'resetPwPanel'];

function showPanel(id) {
  PANELS.forEach(p => {
    const el = document.getElementById(p);
    if (el) el.classList.toggle('hidden', p !== id);
  });
}

function showConfirmPanel(email) {
  const addr = document.getElementById('confirmEmailAddr');
  if (addr) addr.textContent = email;
  pendingEmail = email;
  showPanel('confirmPanel');
}

/* ───────────────────────────────────────────────
   SUCCESS OVERLAY
─────────────────────────────────────────────── */
function showSuccess() {
  const overlay = document.getElementById('successOverlay');
  if (overlay) overlay.classList.add('show');
}

/* ───────────────────────────────────────────────
   TAB SWITCH
─────────────────────────────────────────────── */
window.showTab = function(t) {
  const su = t === 'su';
  const panelId = su ? 'suPanel' : 'liPanel';
  showPanel(panelId);
  document.getElementById('tabSu').classList.toggle('on', su);
  document.getElementById('tabLi').classList.toggle('on', !su);
  const tabRow = document.querySelector('.tab-row');
  if (tabRow) tabRow.style.display = '';
  // Cancel any pending load animations so panel content appears instantly
  const panel = document.getElementById(panelId);
  if (panel) {
    panel.querySelectorAll('.au').forEach(el => {
      el.style.animation = 'none';
      el.style.opacity = '1';
      el.style.transform = 'none';
    });
  }
  clearErrors();
};

/* ───────────────────────────────────────────────
   PASSWORD VISIBILITY
─────────────────────────────────────────────── */
window.togPw = function(id, btn) {
  const inp = document.getElementById(id);
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>' + (show ? '<path d="M3 3l18 18"/>' : '') + '</svg>';
  btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
};

/* ───────────────────────────────────────────────
   CHECKBOX
─────────────────────────────────────────────── */
let termsChecked = false;
window.togChk = function() {
  termsChecked = !termsChecked;
  const box = document.getElementById('chkBox'), inp = document.getElementById('suTerms');
  if (box) box.classList.toggle('on', termsChecked);
  if (inp) inp.checked = termsChecked;
  const wrap = document.getElementById('chkWrap');
  if (wrap) wrap.setAttribute('aria-checked', String(termsChecked));
};

document.addEventListener('aurumTermsAccepted', () => {
  if (!termsChecked) window.togChk();
});

/* ───────────────────────────────────────────────
   PASSWORD STRENGTH
─────────────────────────────────────────────── */
window.chkStr = function(pw) {
  let s = 0;
  if (pw.length >= 8) s++;
  if (/[A-Z]/.test(pw)) s++;
  if (/[0-9]/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  const cols = ['#ef4444','#f59e0b','#3b82f6','#22c55e'];
  const lbls = ['Weak','Fair','Good','Strong'];
  for (let i = 1; i <= 4; i++) {
    const b = document.getElementById('sb' + i);
    if (b) {
      b.style.width = i <= s ? '100%' : '0%';
      b.style.background = i <= s ? cols[s - 1] : 'transparent';
    }
  }
  const l = document.getElementById('strLbl');
  if (l) {
    l.textContent = pw ? (lbls[s - 1] || 'Very Weak') : '';
    l.style.color  = pw && cols[s - 1] ? cols[s - 1] : '#5a6880';
  }
};

/* ───────────────────────────────────────────────
   HELPERS
─────────────────────────────────────────────── */
function clearErrors() {
  ['suErr', 'liErr'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  document.querySelectorAll('.inp').forEach(i => i.classList.remove('err'));
}

function showErr(wrapperId, msgId, msg) {
  const w = document.getElementById(wrapperId);
  const m = document.getElementById(msgId);
  if (w && m) { m.textContent = msg; w.classList.remove('hidden'); }
}

function setLoad(prefix, on) {
  const btn = document.getElementById(prefix + 'Btn');
  const lbl = document.getElementById(prefix + 'BtnLbl');
  const spn = document.getElementById(prefix + 'Spin');
  if (btn) btn.disabled = on;
  if (lbl) lbl.classList.toggle('hidden', on);
  if (spn) spn.classList.toggle('hidden', !on);
}

window.clearErrors = clearErrors;
window.showErr     = showErr;
window.setLoad     = setLoad;
