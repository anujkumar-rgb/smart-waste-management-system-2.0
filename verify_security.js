/**
 * ============================================================================
 * Automated Verification Suite for SafeLine WAF, Caddy Headers,
 * otplib (TOTP/HOTP/Recovery), and Authelia (Session/Lockout/WebAuthn/RBAC)
 * ============================================================================
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');

const waf = require('./security_waf');
const auth = require('./auth_security');
const handleRequest = require('./server');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}\n     ${err.message}`);
    failed++;
  }
}

function httpRequest(port, method, urlPath, bodyObj = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      res => {
        let data = '';
        res.on('data', chunk => (data += chunk));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch (e) {}
          resolve({ status: res.statusCode, headers: res.headers, body: data, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  console.log('🛡️ Starting EcoClear Security & Authentication Verification...\n');

  const dbPath = path.join(__dirname, 'data', 'db.json');
  const dbBackup = fs.existsSync(dbPath) ? fs.readFileSync(dbPath, 'utf-8') : null;

  // --- 1. Unit Tests: otplib & Authelia Crypto ---
  console.log('🔐 1. Verifying otplib (TOTP/HOTP/URI) & Authelia Crypto...');

  await test('RFC 6238 TOTP: Secret, URI, Verify & Anti-Replay', () => {
    const secret = auth.generateSecret();
    assert(secret.length >= 26, 'Base32 secret too short');
    const uri = auth.buildOtpAuthUri({ label: 'test@ecoclear.org', secret });
    assert(uri.startsWith('otpauth://totp/'), 'Invalid otpauth URI');
    const code = auth.generateTOTP(secret);
    assert(/^\d{6}$/.test(code), 'TOTP must be 6 digits');
    const first = auth.verifyTOTP(code, secret, { userId: 'unit-totp-user' });
    assert(first.valid === true, 'Valid TOTP failed verification');
    const replay = auth.verifyTOTP(code, secret, { userId: 'unit-totp-user' });
    assert(replay.valid === false, 'Replay attack in same window should be rejected');
  });

  await test('RFC 4226 HOTP: Counter generation & look-ahead verification', () => {
    const secret = auth.generateSecret();
    const token = auth.generateHOTP(secret, 7);
    const res = auth.verifyHOTP(token, secret, 5, { window: 3 });
    assert(res.valid === true && res.nextCounter === 8, 'HOTP counter sync failed');
  });

  await test('Password Hashing (scrypt) & Single-Use Recovery Codes', () => {
    const hash = auth.hashPassword('SuperSecret#2026');
    assert(hash.startsWith('scrypt$'), 'Expected scrypt hash prefix');
    assert(auth.verifyPassword('SuperSecret#2026', hash) === true);
    assert(auth.verifyPassword('WrongPass', hash) === false);

    const { plainCodes, hashedCodes } = auth.generateRecoveryCodes('usr-test', 8);
    assert(plainCodes.length === 8 && hashedCodes.length === 8);
    const mockUser = { id: 'usr-test', recoveryCodes: hashedCodes };
    assert(auth.consumeRecoveryCode(mockUser, plainCodes[0]) === true, 'First recovery use failed');
    assert(auth.consumeRecoveryCode(mockUser, plainCodes[0]) === false, 'Reused recovery code must fail');
  });

  await test('Authelia RBAC Policy Evaluator', () => {
    assert(auth.evaluateAccessPolicy('/api/stats', null).allowed === true);
    assert(auth.evaluateAccessPolicy('/api/security/status', null).allowed === false);
    const adminNo2fa = { uid: 'usr-5', role: 'admin', amr: ['pwd'] };
    const adminRecordWith2fa = { id: 'usr-5', mfaEnabled: true };
    assert(auth.evaluateAccessPolicy('/api/security/status', adminNo2fa, adminRecordWith2fa).allowed === false);
    const adminWith2fa = { uid: 'usr-5', role: 'admin', amr: ['pwd', 'totp'] };
    assert(auth.evaluateAccessPolicy('/api/security/status', adminWith2fa, adminRecordWith2fa).allowed === true);
  });

  // --- 2. Unit Tests: SafeLine WAF ---
  console.log('\n🧱 2. Verifying SafeLine WAF Signatures & Payload Guard...');

  await test('SafeLine WAF allows valid Base64 image/audio uploads without false positives', () => {
    const res = waf.inspectJsonBody({ socket: { remoteAddress: '10.0.0.5' } }, '/api/reports', {
      landmark: 'Gate 3, Shivaji Park',
      photo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
    assert(res.blocked === false, 'Valid image upload should not be blocked');
  });

  // --- 3. Live HTTP Integration Tests ---
  console.log('\n🌐 3. Running Live HTTP Integration Tests against Server...');

  const srv = http.createServer(handleRequest);
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  try {
    await test('Caddy Security Headers present on HTML & API responses', async () => {
      const res = await httpRequest(port, 'GET', '/index.html');
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(res.headers['strict-transport-security'], 'Missing HSTS header');
      assert(res.headers['x-content-type-options'] === 'nosniff', 'Missing nosniff header');
      assert(res.headers['x-frame-options'] === 'SAMEORIGIN', 'Missing X-Frame-Options');
      assert(res.headers['content-security-policy'], 'Missing CSP header');
    });

    await test('SafeLine ACL blocks direct access to data/db.json & server.js', async () => {
      const r1 = await httpRequest(port, 'GET', '/data/db.json');
      assert(r1.status === 403, `Expected 403 for /data/db.json, got ${r1.status}`);
      const r2 = await httpRequest(port, 'GET', '/server.js');
      assert(r2.status === 403, `Expected 403 for /server.js, got ${r2.status}`);
    });

    await test('SafeLine WAF blocks SQLi, XSS, and Prototype Pollution over HTTP', async () => {
      const sqli = await httpRequest(port, 'GET', '/api/reports?q=' + encodeURIComponent("1' OR 1=1--"));
      assert(sqli.status === 403 && sqli.json?.code === 'WAF-SQLI-01', `SQLi not blocked cleanly: ${sqli.status}`);

      const xss = await httpRequest(port, 'POST', '/api/reports', { landmark: '<script>alert(1)</script>' });
      assert(xss.status === 403 && xss.json?.code === 'WAF-XSS-01', `XSS not blocked cleanly: ${xss.status}`);

      const proto = await httpRequest(port, 'POST', '/api/reports', JSON.parse('{"__proto__":{"admin":true}}'));
      assert(proto.status === 403 && proto.json?.code === 'WAF-PROTO-01', `Prototype pollution not blocked: ${proto.status}`);
    });

    await test('GET /api/users sanitizes passwords & secrets', async () => {
      const res = await httpRequest(port, 'GET', '/api/users');
      assert(res.status === 200 && Array.isArray(res.json));
      assert(res.json.every(u => u.pass === undefined && u.passHash === undefined && u.mfaSecret === undefined), 'Sensitive fields leaked in /api/users');
    });

    await test('Full 1FA -> TOTP Setup -> Enable -> 2FA Login -> ForwardAuth -> WebAuthn -> Lockout', async () => {
      // Register test user
      const email = `sec-test-${Date.now()}@ecoclear.org`;
      const reg = await httpRequest(port, 'POST', '/api/auth/register', {
        name: 'Security Tester',
        email,
        password: 'TestPassword!2026',
        role: 'admin'
      });
      assert(reg.status === 201 && reg.json?.authenticated === true, 'Registration failed');
      const cookie = reg.headers['set-cookie']?.[0]?.split(';')[0];
      assert(cookie && cookie.startsWith('ecoclear_session='), 'Missing HttpOnly session cookie');

      // Setup & enable TOTP
      const setup = await httpRequest(port, 'POST', '/api/auth/mfa/setup', { email }, { Cookie: cookie });
      assert(setup.status === 200 && setup.json?.secret && setup.json?.otpauthUri, 'MFA setup failed');
      const validOtp = auth.generateTOTP(setup.json.secret);
      const enable = await httpRequest(port, 'POST', '/api/auth/mfa/enable', { email, code: validOtp }, { Cookie: cookie });
      assert(enable.status === 200 && enable.json?.enabled === true && enable.json?.recoveryCodes?.length === 8, 'MFA enable failed');

      // Enroll WebAuthn Passkey
      const waOpt = await httpRequest(port, 'POST', '/api/auth/webauthn/register-options', { email }, { Cookie: cookie });
      assert(waOpt.status === 200 && waOpt.json?.challengeId, 'WebAuthn options failed');
      const waVerify = await httpRequest(port, 'POST', '/api/auth/webauthn/register-verify', {
        challengeId: waOpt.json.challengeId,
        credentialId: 'cred-test-yubikey',
        deviceName: 'Test YubiKey'
      }, { Cookie: cookie });
      assert(waVerify.status === 200 && waVerify.json?.verified === true, 'WebAuthn enroll failed');

      // Login triggers 2FA challenge
      const login1 = await httpRequest(port, 'POST', '/api/auth/login', { email, password: 'TestPassword!2026' });
      assert(login1.status === 200 && login1.json?.requiresMfa === true && login1.json?.challengeId, '2FA challenge not triggered');

      // Verify 2FA with single-use recovery code
      const login2 = await httpRequest(port, 'POST', '/api/auth/mfa/verify', {
        challengeId: login1.json.challengeId,
        method: 'recovery',
        code: enable.json.recoveryCodes[0]
      });
      assert(login2.status === 200 && login2.json?.authenticated === true, '2FA recovery verify failed');
      const mfaCookie = login2.headers['set-cookie']?.[0]?.split(';')[0];

      // ForwardAuth endpoint returns Remote-User & Remote-AMR
      const fwd = await httpRequest(port, 'GET', '/api/auth/verify?uri=/api/security/status', null, { Cookie: mfaCookie });
      assert(fwd.status === 200 && fwd.headers['remote-email'] === email && fwd.headers['remote-groups'] === 'admin', 'ForwardAuth headers missing');

      // Brute-force lockout test (5 failed attempts -> 423 Locked)
      const lockEmail = `lock-test-${Date.now()}@ecoclear.org`;
      for (let i = 0; i < 4; i++) {
        const fail = await httpRequest(port, 'POST', '/api/auth/login', { email: lockEmail, password: 'wrong' }, { 'X-Forwarded-For': '203.0.113.77' });
        assert(fail.status === 401, `Attempt ${i + 1} expected 401, got ${fail.status}`);
      }
      const locked = await httpRequest(port, 'POST', '/api/auth/login', { email: lockEmail, password: 'wrong' }, { 'X-Forwarded-For': '203.0.113.77' });
      assert(locked.status === 423 && locked.json?.locked === true, `Expected 423 Locked on 5th attempt, got ${locked.status}`);

      // Security telemetry endpoint reports live blocked attacks
      const status = await httpRequest(port, 'GET', '/api/security/status');
      assert(status.status === 200 && status.json?.stats?.totalBlockedWaf >= 3, 'WAF telemetry did not count blocked requests');
    });
  } finally {
    srv.close();
    if (dbBackup !== null) {
      fs.writeFileSync(dbPath, dbBackup, 'utf-8');
    }
  }

  console.log(`\n======================================================`);
  console.log(`📊 Security Verification Summary: ${passed} Passed, ${failed} Failed`);
  console.log(`======================================================`);
  if (failed > 0) process.exit(1);
})();
