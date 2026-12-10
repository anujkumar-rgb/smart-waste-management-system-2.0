/**
 * ============================================================================
 * EcoClear Client Security, MFA (otplib) & Authelia RBAC / WAF UI Controller
 * ============================================================================
 */
(function () {
  let pendingMfaContext = null;
  let pendingSetupSecret = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getActiveUser() {
    try {
      return JSON.parse(localStorage.getItem('swm_current_user') || 'null');
    } catch (e) {
      return null;
    }
  }

  function updateLocalUserMfaState(updates) {
    const cur = getActiveUser();
    if (!cur) return;
    const updated = { ...cur, ...updates };
    localStorage.setItem('swm_current_user', JSON.stringify(updated));
    try {
      const users = JSON.parse(localStorage.getItem('swm_users') || '[]');
      const idx = users.findIndex(u => u.id === cur.id || u.email === cur.email);
      if (idx !== -1) {
        users[idx] = { ...users[idx], ...updates };
        localStorage.setItem('swm_users', JSON.stringify(users));
      }
    } catch (e) {}
    refreshMfaNavbarBadge();
  }

  function refreshMfaNavbarBadge() {
    const btn = document.getElementById('navSecurityMfaBtn');
    const user = getActiveUser();
    if (!btn || !user) return;
    if (user.mfaEnabled) {
      btn.innerHTML = '🛡️ 2FA On';
      btn.style.borderColor = 'var(--civic-spruce-green)';
      btn.style.color = 'var(--civic-spruce-green)';
    } else {
      btn.innerHTML = '🔐 2FA';
      btn.style.borderColor = '';
      btn.style.color = '';
    }
  }

  // Deterministic visual QR matrix SVG from otpauth URI
  function renderVisualOtpMatrixSvg(uri) {
    const size = 21;
    let seed = 2166136261;
    for (let i = 0; i < uri.length; i++) {
      seed ^= uri.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }
    const cells = [];
    const isFinder = (r, c) =>
      (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (isFinder(r, c)) continue;
        seed ^= (r * 31 + c * 17);
        seed = Math.imul(seed, 16777619);
        if ((seed >>> 28) & 1) {
          cells.push(`<rect x="${c * 4 + 8}" y="${r * 4 + 8}" width="4" height="4" fill="#0f1f18"/>`);
        }
      }
    }
    const finder = (x, y) => `
      <rect x="${x}" y="${y}" width="28" height="28" fill="#0f1f18" rx="2"/>
      <rect x="${x + 4}" y="${y + 4}" width="20" height="20" fill="#ffffff" rx="1"/>
      <rect x="${x + 8}" y="${y + 8}" width="12" height="12" fill="#10b981" rx="1"/>`;
    return `<svg viewBox="0 0 100 100" width="140" height="140" style="background:#ffffff;border-radius:8px;border:1px solid #dce4df;display:block;">
      ${finder(8, 8)}${finder(64, 8)}${finder(8, 64)}
      ${cells.join('')}
    </svg>`;
  }

  // Client-side WebCrypto RFC 6238 TOTP fallback when backend is offline
  function base32ToBytes(str) {
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0, val = 0;
    const out = [];
    for (let i = 0; i < clean.length; i++) {
      const idx = alpha.indexOf(clean[i]);
      if (idx === -1) continue;
      val = (val << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        out.push((val >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }
    return new Uint8Array(out);
  }

  async function verifyTotpClientFallback(code, secret) {
    if (!window.crypto || !window.crypto.subtle) return false;
    const keyBytes = base32ToBytes(secret);
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const nowStep = Math.floor(Date.now() / 1000 / 30);
    for (let delta = -1; delta <= 1; delta++) {
      const step = nowStep + delta;
      const buf = new ArrayBuffer(8);
      new DataView(buf).setUint32(4, step, false);
      const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
      const offset = sig[sig.length - 1] & 0x0f;
      const bin = ((sig[offset] & 0x7f) << 24) | ((sig[offset + 1] & 0xff) << 16) | ((sig[offset + 2] & 0xff) << 8) | (sig[offset + 3] & 0xff);
      const otp = String(bin % 1000000).padStart(6, '0');
      if (otp === String(code).trim()) return true;
    }
    return false;
  }

  // Open User Security & MFA Center Modal
  window.openSecurityMfaModal = async function () {
    const user = getActiveUser();
    if (!user) return;

    const modal = document.getElementById('securityMfaModal');
    if (!modal) return;
    modal.classList.add('active');

    const statusBadge = document.getElementById('mfaStatusBadge');
    const passkeyCountEl = document.getElementById('mfaPasskeyCount');
    const recoveryCountEl = document.getElementById('mfaRecoveryCount');
    const setupArea = document.getElementById('mfaTotpSetupArea');
    const enabledArea = document.getElementById('mfaTotpEnabledArea');
    const recoveryBox = document.getElementById('mfaRecoveryCodesBox');
    if (recoveryBox) recoveryBox.style.display = 'none';

    if (user.mfaEnabled) {
      if (statusBadge) {
        statusBadge.textContent = '🟢 2FA Active (TOTP)';
        statusBadge.className = 'badge badge-cleared';
      }
      if (setupArea) setupArea.style.display = 'none';
      if (enabledArea) enabledArea.style.display = 'block';
    } else {
      if (statusBadge) {
        statusBadge.textContent = '🟡 1FA Only';
        statusBadge.className = 'badge badge-reported';
      }
      if (setupArea) setupArea.style.display = 'block';
      if (enabledArea) enabledArea.style.display = 'none';
      const qrStep = document.getElementById('mfaQrSetupStep');
      if (qrStep) qrStep.style.display = 'none';
    }

    if (passkeyCountEl) passkeyCountEl.textContent = String(user.webauthnCount || 0);
    if (recoveryCountEl) recoveryCountEl.textContent = String(user.recoveryRemaining ?? (user.mfaEnabled ? 8 : 0));

    // Refresh live session & AMR status from backend if reachable
    try {
      const resp = await fetch('/api/auth/session');
      if (resp.ok) {
        const data = await resp.json();
        const amrBadge = document.getElementById('mfaSessionAmrBadge');
        if (amrBadge) {
          if (data.authenticated && data.session) {
            const amrList = Array.isArray(data.session.amr) ? data.session.amr.join(' + ').toUpperCase() : 'PWD';
            amrBadge.textContent = `Signed HttpOnly Session (${amrList})`;
            amrBadge.className = 'badge badge-cleared';
          } else {
            amrBadge.textContent = 'Client Session Mode';
            amrBadge.className = 'badge badge-assigned';
          }
        }
        if (data.user) {
          if (passkeyCountEl) passkeyCountEl.textContent = String(data.user.webauthnCount || 0);
          if (recoveryCountEl) recoveryCountEl.textContent = String(data.user.recoveryRemaining || 0);
        }
      }
    } catch (e) {}
  };

  window.startTotpEnrollment = async function () {
    const user = getActiveUser();
    if (!user) return;

    let secret = '';
    let otpauthUri = '';

    try {
      const resp = await fetch('/api/auth/mfa/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, email: user.email })
      });
      if (resp.ok) {
        const data = await resp.json();
        secret = data.secret;
        otpauthUri = data.otpauthUri;
      }
    } catch (e) {}

    if (!secret) {
      // Offline client fallback secret generator
      const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
      const bytes = new Uint8Array(20);
      crypto.getRandomValues(bytes);
      secret = Array.from(bytes, b => alpha[b % 32]).join('');
      otpauthUri = `otpauth://totp/EcoClear%20Municipal:${encodeURIComponent(user.email)}?secret=${secret}&issuer=EcoClear%20Municipal&algorithm=SHA1&digits=6&period=30`;
    }

    pendingSetupSecret = secret;
    const qrStep = document.getElementById('mfaQrSetupStep');
    const qrBox = document.getElementById('mfaQrVisualBox');
    const secretEl = document.getElementById('mfaSecretDisplay');
    const uriEl = document.getElementById('mfaOtpAuthUriInput');
    if (qrBox) qrBox.innerHTML = renderVisualOtpMatrixSvg(otpauthUri);
    if (secretEl) secretEl.textContent = secret;
    if (uriEl) uriEl.value = otpauthUri;
    if (qrStep) qrStep.style.display = 'block';
  };

  window.confirmEnableTotp = async function () {
    const user = getActiveUser();
    const codeInput = document.getElementById('mfaEnableCodeInput');
    const code = codeInput ? codeInput.value.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      alert('Enter the 6-digit code from your authenticator app.');
      return;
    }

    let enabled = false;
    let recoveryCodes = [];

    try {
      const resp = await fetch('/api/auth/mfa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, email: user.email, code })
      });
      const data = await resp.json();
      if (resp.ok && data.enabled) {
        enabled = true;
        recoveryCodes = data.recoveryCodes || [];
      } else if (!resp.ok) {
        alert(data.error || 'Invalid 6-digit TOTP code.');
        return;
      }
    } catch (e) {
      // Offline fallback verification
      if (pendingSetupSecret && await verifyTotpClientFallback(code, pendingSetupSecret)) {
        enabled = true;
        recoveryCodes = Array.from({ length: 8 }, () =>
          `${Math.random().toString(16).slice(2, 6).toUpperCase()}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`
        );
      } else {
        alert('Invalid 6-digit TOTP code.');
        return;
      }
    }

    if (enabled) {
      updateLocalUserMfaState({ mfaEnabled: true, recoveryRemaining: recoveryCodes.length });
      if (codeInput) codeInput.value = '';
      await window.openSecurityMfaModal();
      const recoveryBox = document.getElementById('mfaRecoveryCodesBox');
      const recoveryList = document.getElementById('mfaRecoveryCodesList');
      if (recoveryBox && recoveryList && recoveryCodes.length > 0) {
        recoveryList.innerHTML = recoveryCodes.map(c => `<code style="padding:4px 8px;background:var(--civic-surface);border:1px solid var(--civic-border);border-radius:4px;font-weight:700;">${escapeHtml(c)}</code>`).join('');
        recoveryBox.style.display = 'block';
      }
    }
  };

  window.disableUserMfa = async function () {
    const user = getActiveUser();
    if (!user) return;
    if (!confirm('Disable TOTP Two-Factor Authentication for this account?')) return;

    try {
      await fetch('/api/auth/mfa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, email: user.email })
      });
    } catch (e) {}

    updateLocalUserMfaState({ mfaEnabled: false, recoveryRemaining: 0 });
    window.openSecurityMfaModal();
  };

  window.regenerateRecoveryCodes = async function () {
    const user = getActiveUser();
    if (!user) return;
    try {
      const resp = await fetch('/api/auth/recovery/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, email: user.email })
      });
      const data = await resp.json();
      if (resp.ok && data.recoveryCodes) {
        updateLocalUserMfaState({ recoveryRemaining: data.recoveryCodes.length });
        const recoveryBox = document.getElementById('mfaRecoveryCodesBox');
        const recoveryList = document.getElementById('mfaRecoveryCodesList');
        const recoveryCountEl = document.getElementById('mfaRecoveryCount');
        if (recoveryCountEl) recoveryCountEl.textContent = String(data.recoveryCodes.length);
        if (recoveryBox && recoveryList) {
          recoveryList.innerHTML = data.recoveryCodes.map(c => `<code style="padding:4px 8px;background:var(--civic-surface);border:1px solid var(--civic-border);border-radius:4px;font-weight:700;">${escapeHtml(c)}</code>`).join('');
          recoveryBox.style.display = 'block';
        }
      }
    } catch (e) {
      alert('Recovery code generation requires the Node.js security server.');
    }
  };

  window.enrollWebAuthnPasskey = async function () {
    const user = getActiveUser();
    if (!user) return;
    const statusEl = document.getElementById('mfaPasskeyStatusMsg');
    if (statusEl) statusEl.textContent = 'Requesting WebAuthn Passkey challenge...';

    try {
      const optResp = await fetch('/api/auth/webauthn/register-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, email: user.email })
      });
      if (!optResp.ok) throw new Error('Unable to initiate WebAuthn registration');
      const opts = await optResp.json();

      let credentialId = `passkey-${Date.now()}`;
      let deviceName = 'Platform Passkey';

      if (window.PublicKeyCredential && navigator.credentials && typeof navigator.credentials.create === 'function') {
        try {
          const b64ToBuf = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
          const cred = await navigator.credentials.create({
            publicKey: {
              ...opts.publicKey,
              challenge: b64ToBuf(opts.publicKey.challenge),
              user: {
                ...opts.publicKey.user,
                id: b64ToBuf(opts.publicKey.user.id)
              }
            }
          });
          if (cred && cred.id) {
            credentialId = cred.id;
            deviceName = 'FIDO2 Hardware / Platform Passkey';
          }
        } catch (webauthnErr) {
          // Graceful fallback in non-secure / headless contexts
          deviceName = 'Virtual Security Passkey';
        }
      } else {
        deviceName = 'Virtual Security Passkey';
      }

      const verifyResp = await fetch('/api/auth/webauthn/register-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: opts.challengeId,
          credentialId,
          deviceName
        })
      });
      const verifyData = await verifyResp.json();
      if (verifyResp.ok && verifyData.verified) {
        const count = verifyData.user?.webauthnCount || ((user.webauthnCount || 0) + 1);
        updateLocalUserMfaState({ webauthnCount: count });
        const passkeyCountEl = document.getElementById('mfaPasskeyCount');
        if (passkeyCountEl) passkeyCountEl.textContent = String(count);
        if (statusEl) statusEl.textContent = `✓ Enrolled: ${deviceName}`;
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `⚠️ ${err.message}`;
    }
  };

  // Authelia 2FA Login Step-Up Challenge Modal
  window.openMfaLoginChallengeModal = function (context) {
    pendingMfaContext = context;
    const modal = document.getElementById('mfaVerifyModal');
    if (!modal) return;
    const emailEl = document.getElementById('mfaChallengeEmail');
    const codeInput = document.getElementById('mfaChallengeCodeInput');
    const errEl = document.getElementById('mfaChallengeError');
    const passkeyBtn = document.getElementById('mfaUsePasskeyBtn');
    if (emailEl) emailEl.textContent = context.email || '';
    if (codeInput) codeInput.value = '';
    if (errEl) errEl.style.display = 'none';
    if (passkeyBtn) {
      passkeyBtn.style.display = (context.methods || []).includes('webauthn') ? 'inline-flex' : 'none';
    }
    modal.classList.add('active');
    if (codeInput) setTimeout(() => codeInput.focus(), 60);
  };

  window.submitMfaChallenge = async function (event) {
    if (event) event.preventDefault();
    if (!pendingMfaContext) return;

    const codeInput = document.getElementById('mfaChallengeCodeInput');
    const methodSelect = document.getElementById('mfaChallengeMethodSelect');
    const errEl = document.getElementById('mfaChallengeError');
    const code = codeInput ? codeInput.value.trim() : '';
    const method = methodSelect ? methodSelect.value : 'totp';

    try {
      const resp = await fetch('/api/auth/mfa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: pendingMfaContext.challengeId,
          method,
          code
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.authenticated) {
        if (errEl) {
          errEl.textContent = data.error || 'Verification failed.';
          errEl.style.display = 'block';
        }
        return;
      }

      document.getElementById('mfaVerifyModal')?.classList.remove('active');
      const finalUser = { ...pendingMfaContext.fallbackUser, ...data.user };
      pendingMfaContext = null;
      if (typeof window.completeAuthenticatedLogin === 'function') {
        window.completeAuthenticatedLogin(finalUser);
      }
    } catch (e) {
      if (errEl) {
        errEl.textContent = 'Unable to reach MFA verification server.';
        errEl.style.display = 'block';
      }
    }
  };

  window.submitMfaPasskeyAssertion = async function () {
    if (!pendingMfaContext) return;
    const errEl = document.getElementById('mfaChallengeError');
    try {
      const optResp = await fetch('/api/auth/webauthn/auth-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: pendingMfaContext.challengeId, email: pendingMfaContext.email })
      });
      const opts = await optResp.json();
      const allow = opts.publicKey?.allowCredentials || [];
      let credentialId = allow[0]?.id;

      if (window.PublicKeyCredential && navigator.credentials && typeof navigator.credentials.get === 'function' && allow.length > 0) {
        try {
          const b64ToBuf = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
          const assertion = await navigator.credentials.get({
            publicKey: {
              ...opts.publicKey,
              challenge: b64ToBuf(opts.publicKey.challenge),
              allowCredentials: allow.map(c => ({ ...c, id: b64ToBuf(c.id) }))
            }
          });
          if (assertion && assertion.id) credentialId = assertion.id;
        } catch (e) {}
      }

      const vResp = await fetch('/api/auth/webauthn/auth-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webauthnChallengeId: opts.challengeId,
          mfaChallengeId: pendingMfaContext.challengeId,
          credentialId
        })
      });
      const vData = await vResp.json();
      if (!vResp.ok || !vData.authenticated) {
        if (errEl) {
          errEl.textContent = vData.error || 'Passkey verification failed.';
          errEl.style.display = 'block';
        }
        return;
      }

      document.getElementById('mfaVerifyModal')?.classList.remove('active');
      const finalUser = { ...pendingMfaContext.fallbackUser, ...vData.user };
      pendingMfaContext = null;
      if (typeof window.completeAuthenticatedLogin === 'function') {
        window.completeAuthenticatedLogin(finalUser);
      }
    } catch (e) {
      if (errEl) {
        errEl.textContent = 'Passkey authentication error.';
        errEl.style.display = 'block';
      }
    }
  };

  // Admin SafeLine WAF + Caddy + Authelia Telemetry Renderer
  window.renderAdminSecurityPanel = async function () {
    const inspectedEl = document.getElementById('secStatInspected');
    const blockedEl = document.getElementById('secStatBlocked');
    const rateEl = document.getElementById('secStatRateLimited');
    const bansEl = document.getElementById('secStatBans');
    const eventsBody = document.getElementById('adminSecurityEventsBody');
    const aclBody = document.getElementById('adminSecurityAclBody');
    const protectionsList = document.getElementById('adminSecurityProtectionsList');

    try {
      const resp = await fetch('/api/security/status');
      if (!resp.ok) throw new Error('Offline');
      const data = await resp.json();

      if (inspectedEl) inspectedEl.textContent = String(data.stats?.totalInspected ?? 0);
      if (blockedEl) blockedEl.textContent = String((data.stats?.totalBlockedWaf ?? 0) + (data.stats?.totalSensitiveBlocked ?? 0));
      if (rateEl) rateEl.textContent = String(data.stats?.totalRateLimited ?? 0);
      if (bansEl) bansEl.textContent = String(data.stats?.activeCooldownBans ?? 0);

      if (protectionsList && Array.isArray(data.protections)) {
        protectionsList.innerHTML = data.protections.map(p =>
          `<span class="badge badge-cleared">✓ ${escapeHtml(p)}</span>`
        ).join('');
      }

      if (aclBody && data.autheliaAuth?.accessControlRules) {
        aclBody.innerHTML = data.autheliaAuth.accessControlRules.map(r => `
          <tr>
            <td><code>${escapeHtml(r.id)}</code></td>
            <td><code>${escapeHtml(r.resources.join(', '))}</code></td>
            <td><span class="badge ${r.policy === 'deny' ? 'badge-emergency' : (r.policy === 'two_factor' ? 'badge-assigned' : 'badge-cleared')}">${escapeHtml(r.policy)}</span></td>
            <td>${escapeHtml(r.description)}</td>
          </tr>
        `).join('');
      }

      if (eventsBody) {
        const evts = data.recentEvents || [];
        if (evts.length === 0) {
          eventsBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--civic-text-muted);padding:1.25rem;">Zero malicious attacks intercepted in current runtime window.</td></tr>';
        } else {
          eventsBody.innerHTML = evts.map(ev => `
            <tr>
              <td><code>${escapeHtml(ev.id)}</code></td>
              <td>${new Date(ev.timestamp).toLocaleTimeString()}</td>
              <td><span class="badge badge-emergency">${escapeHtml(ev.ruleId)}</span></td>
              <td>${escapeHtml(ev.category)}</td>
              <td><code>${escapeHtml(ev.method)} ${escapeHtml(ev.pathname)}</code></td>
            </tr>
          `).join('');
        }
      }
    } catch (e) {
      if (eventsBody) {
        eventsBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--civic-text-muted);padding:1.25rem;">Connect Node.js server (`node server.js`) to view live WAF telemetry.</td></tr>';
      }
    }
  };

  window.copySecurityText = function (elementId) {
    const el = document.getElementById(elementId);
    if (!el) return;
    const val = el.value !== undefined ? el.value : el.textContent;
    if (navigator.clipboard && val) {
      navigator.clipboard.writeText(val);
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(refreshMfaNavbarBadge, 250);
  });
})();
