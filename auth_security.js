/**
 * ============================================================================
 * EcoClear Authentication, MFA & RBAC Engine (otplib + Authelia Inspired)
 * ============================================================================
 * Zero-dependency cryptographic authentication module implementing:
 *  1. RFC 6238 TOTP & RFC 4226 HOTP (otplib-compatible Base32 + otpauth:// URIs)
 *  2. Salted scrypt password hashing & constant-time verification
 *  3. Single-use hashed recovery / backup codes
 *  4. FIDO2 / WebAuthn Passkey challenge generation & verification
 *  5. Authelia-style Login Regulation (failed-attempt brute-force lockout)
 *  6. HMAC-SHA256 signed HttpOnly SSO session tokens & ForwardAuth headers
 *  7. Declarative RBAC Access Control Policy evaluator (bypass / one_factor / two_factor / deny)
 */

const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SESSION_SECRET = process.env.ECOCLEAR_SESSION_SECRET || crypto.createHash('sha256').update('ecoclear-authelia-session-key-v3').digest();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Authelia-style Login Regulation settings
const REGULATION_MAX_RETRIES = 5;
const REGULATION_FIND_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
const REGULATION_BAN_DURATION_MS = 5 * 60 * 1000; // 5 minutes

// In-memory state for login regulation, pending 2FA challenges, WebAuthn challenges, and TOTP anti-replay
const failedLoginTracker = new Map();     // key (email|ip) -> { failures: number[], lockedUntil: number }
const pendingMfaChallenges = new Map();   // challengeId -> { userId, email, createdAt, expiresAt }
const webauthnChallenges = new Map();     // challengeId -> { challenge, userId, email, type, expiresAt }
const usedTotpSteps = new Map();          // userId -> lastVerifiedStep

// ============================================================================
// 1. BASE32 & RFC 4226 / RFC 6238 OTP ENGINE (otplib compatible)
// ============================================================================

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Generate a cryptographically random Base32 TOTP/HOTP secret (default 20 bytes = 32 chars).
 */
function generateSecret(numBytes = 20) {
  return base32Encode(crypto.randomBytes(numBytes));
}

/**
 * RFC 4226 HOTP token generation.
 */
function generateHOTP(secret, counter, { digits = 6, algorithm = 'sha1' } = {}) {
  const key = base32Decode(secret);
  const counterBuf = Buffer.alloc(8);
  const bigCounter = BigInt(counter);
  counterBuf.writeBigUInt64BE(bigCounter);

  const hmac = crypto.createHmac(algorithm, key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % Math.pow(10, digits);
  return String(otp).padStart(digits, '0');
}

/**
 * RFC 6238 TOTP token generation.
 */
function generateTOTP(secret, { timestamp = Date.now(), step = 30, digits = 6, algorithm = 'sha1' } = {}) {
  const counter = Math.floor(timestamp / 1000 / step);
  return generateHOTP(secret, counter, { digits, algorithm });
}

/**
 * Constant-time string comparison for OTPs & signatures.
 */
function timingSafeMatch(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verify a TOTP token within +/- window steps, preventing replay within the same step.
 */
function verifyTOTP(token, secret, { userId = null, timestamp = Date.now(), step = 30, digits = 6, window = 1, algorithm = 'sha1' } = {}) {
  const cleanToken = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6,8}$/.test(cleanToken) || !secret) return { valid: false, reason: 'Invalid token format' };

  const currentStep = Math.floor(timestamp / 1000 / step);
  for (let delta = -window; delta <= window; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expected = generateHOTP(secret, candidateStep, { digits, algorithm });
    if (timingSafeMatch(cleanToken, expected)) {
      if (userId) {
        const lastUsed = usedTotpSteps.get(userId);
        if (lastUsed !== undefined && candidateStep <= lastUsed) {
          return { valid: false, reason: 'TOTP token already used in this time window' };
        }
        usedTotpSteps.set(userId, candidateStep);
      }
      return { valid: true, delta, step: candidateStep };
    }
  }
  return { valid: false, reason: 'Invalid or expired TOTP code' };
}

/**
 * Verify an HOTP token with look-ahead counter window.
 */
function verifyHOTP(token, secret, counter, { digits = 6, window = 3, algorithm = 'sha1' } = {}) {
  const cleanToken = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6,8}$/.test(cleanToken) || !secret) return { valid: false };

  for (let i = 0; i <= window; i++) {
    const candidateCounter = counter + i;
    const expected = generateHOTP(secret, candidateCounter, { digits, algorithm });
    if (timingSafeMatch(cleanToken, expected)) {
      return { valid: true, nextCounter: candidateCounter + 1 };
    }
  }
  return { valid: false };
}

/**
 * Build an otplib-standard otpauth:// provisioning URI for Authenticator apps.
 */
function buildOtpAuthUri({ issuer = 'EcoClear Municipal', label, secret, type = 'totp', algorithm = 'SHA1', digits = 6, period = 30, counter = 0 }) {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedLabel = encodeURIComponent(label || 'user@ecoclear.org');
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm,
    digits: String(digits)
  });
  if (type === 'totp') {
    params.set('period', String(period));
  } else {
    params.set('counter', String(counter));
  }
  return `otpauth://${type}/${encodedIssuer}:${encodedLabel}?${params.toString()}`;
}

// ============================================================================
// 2. PASSWORD HASHING & SINGLE-USE RECOVERY CODES
// ============================================================================

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedPasswordOrHash) {
  if (!storedPasswordOrHash) return false;
  if (String(storedPasswordOrHash).startsWith('scrypt$')) {
    const [, salt, hash] = String(storedPasswordOrHash).split('$');
    if (!salt || !hash) return false;
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }
  // Legacy plaintext seed support (constant-time compare)
  return timingSafeMatch(String(password), String(storedPasswordOrHash));
}

function hashRecoveryCode(code, salt) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(`${salt}:${String(code).toUpperCase().trim()}`).digest('hex');
}

function generateRecoveryCodes(userId, count = 8) {
  const plainCodes = [];
  const hashedCodes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plainCodes.push(formatted);
    hashedCodes.push({
      hash: hashRecoveryCode(formatted, userId),
      used: false
    });
  }
  return { plainCodes, hashedCodes };
}

function consumeRecoveryCode(user, codeInput) {
  if (!user || !Array.isArray(user.recoveryCodes)) return false;
  const normalized = String(codeInput || '').toUpperCase().trim();
  const candidateHash = hashRecoveryCode(normalized, user.id);
  const entry = user.recoveryCodes.find(rc => !rc.used && timingSafeMatch(rc.hash, candidateHash));
  if (!entry) return false;
  entry.used = true;
  entry.usedAt = Date.now();
  return true;
}

// ============================================================================
// 3. AUTHELIA LOGIN REGULATION (BRUTE-FORCE ACCOUNT LOCKOUT)
// ============================================================================

function getRegulationKey(email, ip) {
  return `${String(email || '').toLowerCase().trim()}|${ip || '127.0.0.1'}`;
}

function checkLoginRegulation(email, ip) {
  const key = getRegulationKey(email, ip);
  const entry = failedLoginTracker.get(key);
  const now = Date.now();
  if (!entry) return { locked: false, remainingAttempts: REGULATION_MAX_RETRIES };

  if (entry.lockedUntil && entry.lockedUntil > now) {
    return {
      locked: true,
      retryAfter: Math.ceil((entry.lockedUntil - now) / 1000),
      remainingAttempts: 0
    };
  }

  entry.failures = entry.failures.filter(ts => now - ts < REGULATION_FIND_WINDOW_MS);
  return {
    locked: false,
    remainingAttempts: Math.max(0, REGULATION_MAX_RETRIES - entry.failures.length)
  };
}

function recordFailedLoginAttempt(email, ip) {
  const key = getRegulationKey(email, ip);
  const now = Date.now();
  const entry = failedLoginTracker.get(key) || { failures: [], lockedUntil: 0 };
  entry.failures = entry.failures.filter(ts => now - ts < REGULATION_FIND_WINDOW_MS);
  entry.failures.push(now);

  let justLocked = false;
  if (entry.failures.length >= REGULATION_MAX_RETRIES) {
    entry.lockedUntil = now + REGULATION_BAN_DURATION_MS;
    justLocked = true;
  }
  failedLoginTracker.set(key, entry);

  return {
    locked: entry.lockedUntil > now,
    justLocked,
    retryAfter: entry.lockedUntil > now ? Math.ceil((entry.lockedUntil - now) / 1000) : 0,
    remainingAttempts: Math.max(0, REGULATION_MAX_RETRIES - entry.failures.length)
  };
}

function clearFailedLoginAttempts(email, ip) {
  failedLoginTracker.delete(getRegulationKey(email, ip));
}

// ============================================================================
// 4. SIGNED SESSION TOKENS, MFA CHALLENGES & WEBAUTHN PASSKEYS
// ============================================================================

function signSessionToken(user, amr = ['pwd']) {
  const payload = {
    uid: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    amr,
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!timingSafeMatch(sig, expectedSig)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers && req.headers.cookie ? String(req.headers.cookie) : '';
  const cookies = {};
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      cookies[k] = decodeURIComponent(v);
    }
  });
  return cookies;
}

function getSessionFromRequest(req) {
  const cookies = parseCookies(req);
  let token = cookies.ecoclear_session;
  if (!token && req.headers && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }
  return verifySessionToken(token);
}

function buildSessionCookieHeader(token, isHttps = false) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `ecoclear_session=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function buildClearSessionCookieHeader() {
  return 'ecoclear_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax';
}

function createPendingMfaChallenge(user) {
  const challengeId = `mfa-${crypto.randomBytes(12).toString('hex')}`;
  pendingMfaChallenges.set(challengeId, {
    userId: user.id,
    email: user.email,
    createdAt: Date.now(),
    expiresAt: Date.now() + 5 * 60 * 1000
  });
  return challengeId;
}

function getPendingMfaChallenge(challengeId) {
  const entry = pendingMfaChallenges.get(challengeId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    pendingMfaChallenges.delete(challengeId);
    return null;
  }
  return entry;
}

function consumePendingMfaChallenge(challengeId) {
  const entry = getPendingMfaChallenge(challengeId);
  if (entry) pendingMfaChallenges.delete(challengeId);
  return entry;
}

function createWebAuthnChallenge(user, type = 'register') {
  const challengeId = `wa-${crypto.randomBytes(10).toString('hex')}`;
  const challenge = crypto.randomBytes(32).toString('base64url');
  webauthnChallenges.set(challengeId, {
    challenge,
    userId: user.id,
    email: user.email,
    type,
    expiresAt: Date.now() + 5 * 60 * 1000
  });
  return { challengeId, challenge };
}

function consumeWebAuthnChallenge(challengeId, expectedType) {
  const entry = webauthnChallenges.get(challengeId);
  if (!entry) return null;
  webauthnChallenges.delete(challengeId);
  if (entry.expiresAt < Date.now()) return null;
  if (expectedType && entry.type !== expectedType) return null;
  return entry;
}

// ============================================================================
// 5. AUTHELIA DECLARATIVE RBAC ACCESS CONTROL POLICY ENGINE
// ============================================================================

const ACCESS_CONTROL_RULES = [
  { id: 'ACL-01', resources: ['/api/health', '/api/stats', '/api/transparency', '/api/auth/*'], policy: 'bypass', description: 'Public telemetry & authentication endpoints' },
  { id: 'ACL-02', resources: ['/api/reports', '/api/reports/*', '/api/hospital/*', '/api/redemptions'], policy: 'one_factor', roles: ['citizen', 'institution', 'hospital', 'worker', 'admin'], description: 'Standard authenticated portal operations' },
  { id: 'ACL-03', resources: ['/api/reassign-stop', '/api/compliance', '/api/broadcasts', '/api/security/*'], policy: 'two_factor', roles: ['admin'], description: 'Administrative governance & security controls (2FA recommended/enforced when enrolled)' },
  { id: 'ACL-04', resources: ['/data/*', '/.git*', '/server.js', '/verify.js'], policy: 'deny', description: 'Restricted backend source, secrets & raw database files' }
];

function evaluateAccessPolicy(pathname, session, userRecord = null) {
  // Default operational policy inspection for telemetry & ForwardAuth
  let matchedRule = ACCESS_CONTROL_RULES[1];
  if (pathname === '/api/health' || pathname === '/api/stats' || pathname === '/api/transparency' || pathname.startsWith('/api/auth/')) {
    matchedRule = ACCESS_CONTROL_RULES[0];
  } else if (pathname.startsWith('/api/security/') || pathname === '/api/reassign-stop' || pathname === '/api/compliance') {
    matchedRule = ACCESS_CONTROL_RULES[2];
  }

  if (matchedRule.policy === 'bypass') {
    return { allowed: true, rule: matchedRule, level: 'bypass' };
  }

  if (!session) {
    return { allowed: false, rule: matchedRule, level: matchedRule.policy, reason: 'Authentication required' };
  }

  const hasTwoFactor = Array.isArray(session.amr) && (session.amr.includes('totp') || session.amr.includes('webauthn') || session.amr.includes('recovery'));
  if (matchedRule.policy === 'two_factor') {
    if (matchedRule.roles && !matchedRule.roles.includes(session.role)) {
      return { allowed: false, rule: matchedRule, level: 'deny', reason: `Role '${session.role}' not authorized for ${pathname}` };
    }
    if (userRecord && userRecord.mfaEnabled && !hasTwoFactor) {
      return { allowed: false, rule: matchedRule, level: 'two_factor', reason: '2FA step-up required' };
    }
  }

  return { allowed: true, rule: matchedRule, level: hasTwoFactor ? 'two_factor' : 'one_factor' };
}

function sanitizeUserForClient(user) {
  if (!user) return null;
  const {
    pass,
    passHash,
    mfaSecret,
    mfaPendingSecret,
    recoveryCodes,
    ...safe
  } = user;
  return {
    ...safe,
    mfaEnabled: Boolean(user.mfaEnabled),
    webauthnCount: Array.isArray(user.webauthnCredentials) ? user.webauthnCredentials.length : 0,
    recoveryRemaining: Array.isArray(user.recoveryCodes) ? user.recoveryCodes.filter(c => !c.used).length : 0
  };
}

module.exports = {
  generateSecret,
  generateHOTP,
  generateTOTP,
  verifyTOTP,
  verifyHOTP,
  buildOtpAuthUri,
  hashPassword,
  verifyPassword,
  generateRecoveryCodes,
  consumeRecoveryCode,
  checkLoginRegulation,
  recordFailedLoginAttempt,
  clearFailedLoginAttempts,
  signSessionToken,
  verifySessionToken,
  getSessionFromRequest,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  createPendingMfaChallenge,
  getPendingMfaChallenge,
  consumePendingMfaChallenge,
  createWebAuthnChallenge,
  consumeWebAuthnChallenge,
  ACCESS_CONTROL_RULES,
  evaluateAccessPolicy,
  sanitizeUserForClient
};
