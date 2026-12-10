# EcoClear Security & Authentication Architecture

This project integrates **website edge security** (inspired by `chaitin/SafeLine` and `caddyserver/caddy`) and **multi-factor authentication & RBAC** (inspired by `yeojz/otplib` and `authelia/authelia`).

## 1. Website & API Security (`security_waf.js`, `Caddyfile`, `vercel.json`)
- **SafeLine-Inspired WAF (`security_waf.js`)**:
  - Inspects URLs, query parameters, headers, and JSON bodies for SQL Injection, XSS, Command/Code Injection, Path Traversal / LFI, SSRF, Prototype Pollution, and automated scanner User-Agents (`sqlmap`, `nikto`, etc.).
  - Automatically skips base64 `data:image/*` and `data:audio/*` media uploads to prevent false positives.
  - Enforces sliding-window per-IP rate limiting (`180 req/min` general, `45 req/min` mutating APIs) and temporary 5-minute cooldown bans after repeated WAF violations.
  - Blocks direct HTTP access to sensitive backend/data files (`data/db.json`, `server.js`, `.env`, `.git`, `Caddyfile`).
- **Caddy Reverse Proxy & Security Headers (`Caddyfile`, `vercel.json`)**:
  - Automatic HTTPS / TLS configuration template (`Caddyfile`) with `zstd`/`gzip` compression, `10MB` body limits, and `/api/health` upstream checks.
  - Injects `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and `Content-Security-Policy` while suppressing `Server` / `X-Powered-By`.

## 2. Authentication, MFA & RBAC (`auth_security.js`, `server.js`)
- **`otplib`-Compatible RFC 6238 TOTP & RFC 4226 HOTP**:
  - Cryptographic Base32 secret generation (`generateSecret`), `otpauth://` provisioning URI builder (`buildOtpAuthUri`), constant-time OTP verification (`verifyTOTP`, `verifyHOTP`) with anti-replay step tracking.
  - Single-use HMAC-hashed recovery backup codes (`generateRecoveryCodes`, `consumeRecoveryCode`).
- **Authelia-Inspired SSO, Passkeys, Lockout & Access Control**:
  - Salted `crypto.scryptSync` password hashing (`hashPassword`, `verifyPassword`).
  - Brute-force login regulation: locks accounts for 5 minutes after 5 failed attempts within 2 minutes (`423 Locked`).
  - Signed `HttpOnly; SameSite=Lax` session cookies + Caddy `forward_auth`-compatible `/api/auth/verify` endpoint (`Remote-User`, `Remote-Email`, `Remote-Groups`, `Remote-AMR`).
  - FIDO2 / WebAuthn Passkey challenge & credential enrollment (`/api/auth/webauthn/*`).
  - Declarative RBAC policy engine (`ACL-01`..`ACL-04`: `bypass`, `one_factor`, `two_factor`, `deny`).

## 3. Running with Caddy
```bash
# Start EcoClear Node server
node server.js

# Or run with Caddy reverse proxy in front:
caddy run --config Caddyfile
```
