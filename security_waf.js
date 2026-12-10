/**
 * ============================================================================
 * EcoClear Edge Security & WAF Middleware (SafeLine + Caddy Inspired)
 * ============================================================================
 * Zero-dependency Node.js security engine providing:
 *  1. SafeLine-style multi-vector HTTP inspection (SQLi, XSS, RCE, Path Traversal,
 *     SSRF, Prototype Pollution, Malicious Scanner detection)
 *  2. Sliding-window per-IP rate limiting & automatic temporary cooldown bans
 *  3. Caddy-grade HTTP security headers (HSTS, CSP, X-Frame-Options, nosniff,
 *     Referrer-Policy, Permissions-Policy, Server header suppression)
 *  4. Sensitive file & directory access protection for static serving
 *  5. Live security telemetry & audit trail reporting
 */

const crypto = require('crypto');

// --- Configuration Constants ---
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute sliding window
const RATE_LIMIT_MAX_GENERAL = 180;     // Max general requests per IP per minute
const RATE_LIMIT_MAX_WRITE = 45;        // Max mutating API requests per IP per minute
const AUTO_BAN_STRIKE_THRESHOLD = 5;    // WAF violations before temporary IP block
const AUTO_BAN_DURATION_MS = 5 * 60 * 1000; // 5 minute cooldown

// Static files & paths that must NEVER be served publicly
const BLOCKED_STATIC_PATTERNS = [
  /^\/?data(\/|$)/i,
  /^\/?supabase(\/|$)/i,
  /^\/?\.git(\/|$)/i,
  /^\/?\.env/i,
  /^\/?server\.js$/i,
  /^\/?serve\.js$/i,
  /^\/?security_waf\.js$/i,
  /^\/?verify\.js$/i,
  /^\/?package(-lock)?\.json$/i,
  /^\/?caddyfile$/i,
  /^\/?docker-compose/i,
  /^\/?build_.*\.js$/i,
  /^\/?deploy_.*\.js$/i,
  /^\/?fix_.*\.js$/i
];

// Malicious automated scanner / exploit tool user-agent signatures
const BAD_USER_AGENTS = [
  /\bsqlmap\b/i,
  /\bnikto\b/i,
  /\bacunetix\b/i,
  /\bnessus\b/i,
  /\bmasscan\b/i,
  /\bzgrab\b/i,
  /\bdirbuster\b/i,
  /\bgobuster\b/i,
  /\bwpscan\b/i,
  /\bnmap\b/i
];

// SafeLine-inspired semantic & structural attack signatures
const THREAT_RULES = [
  {
    id: 'WAF-SQLI-01',
    category: 'SQL Injection',
    severity: 'critical',
    patterns: [
      /(\bunion\b\s+(all\s+)?\bselect\b)/i,
      /(\bselect\b\s+.*\bfrom\b\s+\b(users|information_schema|pg_catalog|mysql)\b)/i,
      /(['"`]\s*(or|and)\s+['"`]?\d+['"`]?\s*=\s*['"`]?\d+)/i,
      /(;\s*(drop|delete|truncate|alter|exec|execute)\s+(table|database|schema))/i,
      /(\b(sleep|benchmark|pg_sleep|waitfor\s+delay)\s*\()/i
    ]
  },
  {
    id: 'WAF-XSS-01',
    category: 'Cross-Site Scripting (XSS)',
    severity: 'high',
    patterns: [
      /<\s*script\b[^>]*>/i,
      /<\s*\/\s*script\s*>/i,
      /\bjavascript\s*:/i,
      /\bvbscript\s*:/i,
      /\bon(error|load|mouseover|focus|click|submit)\s*=\s*['"]?[^'">\s]+/i,
      /<\s*(iframe|object|embed|svg)\b[^>]*\bon\w+\s*=/i,
      /\bdocument\.(cookie|domain|write)\b/i
    ]
  },
  {
    id: 'WAF-RCE-01',
    category: 'Command / Code Injection',
    severity: 'critical',
    patterns: [
      /(;\s*|\|\|\s*|&&\s*)\b(cat|ls|id|whoami|uname|wget|curl|nc|bash|sh|powershell|cmd\.exe)\b/i,
      /\$\(\s*(cat|ls|id|whoami|curl|wget|bash|sh)\b/i,
      /\brequire\s*\(\s*['"](child_process|fs|net|http|os)['"]\s*\)/i,
      /\bprocess\.(env|exit|mainModule)\b/i
    ]
  },
  {
    id: 'WAF-LFI-01',
    category: 'Path Traversal / LFI',
    severity: 'high',
    patterns: [
      /(\.\.[/\\]){2,}/,
      /(%2e%2e[%2f%5c]){2,}/i,
      /\/etc\/(passwd|shadow|hosts)\b/i,
      /\\windows\\system32\\/i,
      /\/\.git\/(config|HEAD)\b/i,
      /\/\.env(\.|$)/i
    ]
  },
  {
    id: 'WAF-SSRF-01',
    category: 'SSRF / Metadata Probe',
    severity: 'high',
    patterns: [
      /169\.254\.169\.254/,
      /metadata\.google\.internal/i,
      /\b(gopher|dict|file):\/\//i
    ]
  },
  {
    id: 'WAF-PROTO-01',
    category: 'Prototype Pollution',
    severity: 'critical',
    patterns: [
      /__proto__/i,
      /\bconstructor\s*\[\s*['"]prototype['"]\s*\]/i,
      /\bObject\.prototype\b/i
    ]
  }
];

// --- In-Memory Security State ---
const rateStore = new Map();       // ip -> { timestamps: number[], writeTimestamps: number[] }
const strikeStore = new Map();     // ip -> { count: number, bannedUntil: number }
const securityEvents = [];         // Circular buffer of recent blocked events (max 100)
const securityStats = {
  startedAt: Date.now(),
  totalInspected: 0,
  totalAllowed: 0,
  totalBlockedWaf: 0,
  totalRateLimited: 0,
  totalSensitiveBlocked: 0,
  categoriesBlocked: {}
};

/**
 * Extract normalized client IP address, respecting Caddy / SafeLine proxy headers.
 */
function getClientIp(req) {
  const headers = req.headers || {};
  const forwarded = headers['x-forwarded-for'] || headers['x-real-ip'] || headers['cf-connecting-ip'];
  let ip = forwarded ? String(forwarded).split(',')[0].trim() : (req.socket && req.socket.remoteAddress) || '127.0.0.1';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

/**
 * Generate Caddy-grade HTTP security headers for every response.
 */
function getSecurityHeaders(isHtml = false) {
  const headers = {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self)',
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'X-WAF-Engine': 'EcoClear-SafeLine-Guard/1.0',
    'X-Proxy-Security': 'Caddy-Hardened'
  };

  if (isHtml) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net https://accounts.google.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com https://accounts.google.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://unpkg.com https://*.basemaps.cartocdn.com https://lh3.googleusercontent.com",
      "media-src 'self' data: blob:",
      "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://nominatim.openstreetmap.org https://router.project-osrm.org https://accounts.google.com https://unpkg.com https://cdn.jsdelivr.net",
      "frame-src 'self' https://accounts.google.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ');
  }

  return headers;
}

/**
 * Record a blocked security event and optionally escalate IP strikes.
 */
function recordSecurityEvent({ ip, method, pathname, ruleId, category, severity, detail, isRateLimit = false }) {
  const eventId = `SEC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const evt = {
    id: eventId,
    timestamp: Date.now(),
    ip,
    method,
    pathname,
    ruleId,
    category,
    severity,
    detail: String(detail || '').slice(0, 140)
  };

  securityEvents.unshift(evt);
  if (securityEvents.length > 100) securityEvents.pop();

  if (isRateLimit) {
    securityStats.totalRateLimited++;
  } else {
    securityStats.totalBlockedWaf++;
  }
  securityStats.categoriesBlocked[category] = (securityStats.categoriesBlocked[category] || 0) + 1;

  // Escalate strike count for non-rate-limit attacks
  if (!isRateLimit && ip !== '127.0.0.1' && ip !== 'localhost') {
    const entry = strikeStore.get(ip) || { count: 0, bannedUntil: 0 };
    entry.count += 1;
    if (entry.count >= AUTO_BAN_STRIKE_THRESHOLD) {
      entry.bannedUntil = Date.now() + AUTO_BAN_DURATION_MS;
    }
    strikeStore.set(ip, entry);
  }

  return evt;
}

/**
 * Sliding-window per-IP rate limiter (skipping localhost health/test loops only if desired;
 * enforced uniformly across external clients).
 */
function checkRateLimit(req, pathname) {
  const ip = getClientIp(req);
  const now = Date.now();
  const method = (req.method || 'GET').toUpperCase();

  // Check active temporary IP ban
  const strikes = strikeStore.get(ip);
  if (strikes && strikes.bannedUntil > now) {
    const retryAfter = Math.ceil((strikes.bannedUntil - now) / 1000);
    return {
      allowed: false,
      statusCode: 429,
      retryAfter,
      remaining: 0,
      event: recordSecurityEvent({
        ip,
        method,
        pathname,
        ruleId: 'WAF-BAN-01',
        category: 'Auto-Banned IP Cooldown',
        severity: 'high',
        detail: `Repeated security violations; retry in ${retryAfter}s`,
        isRateLimit: true
      })
    };
  }

  let record = rateStore.get(ip);
  if (!record) {
    record = { timestamps: [], writeTimestamps: [] };
    rateStore.set(ip, record);
  }

  record.timestamps = record.timestamps.filter(ts => now - ts < RATE_LIMIT_WINDOW_MS);
  record.writeTimestamps = record.writeTimestamps.filter(ts => now - ts < RATE_LIMIT_WINDOW_MS);

  const isMutatingApi = pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const maxGeneral = RATE_LIMIT_MAX_GENERAL;
  const maxWrite = RATE_LIMIT_MAX_WRITE;

  if (record.timestamps.length >= maxGeneral) {
    return {
      allowed: false,
      statusCode: 429,
      retryAfter: 60,
      remaining: 0,
      event: recordSecurityEvent({
        ip,
        method,
        pathname,
        ruleId: 'WAF-RL-01',
        category: 'HTTP Flood Rate Limit',
        severity: 'medium',
        detail: `Exceeded ${maxGeneral} req/min`,
        isRateLimit: true
      })
    };
  }

  if (isMutatingApi && record.writeTimestamps.length >= maxWrite) {
    return {
      allowed: false,
      statusCode: 429,
      retryAfter: 60,
      remaining: 0,
      event: recordSecurityEvent({
        ip,
        method,
        pathname,
        ruleId: 'WAF-RL-02',
        category: 'API Write Flood Limit',
        severity: 'high',
        detail: `Exceeded ${maxWrite} mutating API req/min`,
        isRateLimit: true
      })
    };
  }

  record.timestamps.push(now);
  if (isMutatingApi) record.writeTimestamps.push(now);

  // Periodic cleanup if map grows large
  if (rateStore.size > 2000) {
    for (const [k, v] of rateStore.entries()) {
      if (v.timestamps.length === 0 || now - v.timestamps[v.timestamps.length - 1] > RATE_LIMIT_WINDOW_MS) {
        rateStore.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxGeneral - record.timestamps.length),
    limit: maxGeneral
  };
}

/**
 * Inspect string values against SafeLine-style threat rules.
 */
function scanStringForThreats(value) {
  if (!value || typeof value !== 'string') return null;
  // Skip large base64 data URIs (e.g., uploaded bin photos or audio notes)
  if (/^data:(image|audio)\/[a-zA-Z0-9.+-]+;base64,/.test(value)) {
    return null;
  }

  for (const rule of THREAT_RULES) {
    for (const regex of rule.patterns) {
      if (regex.test(value)) {
        return { ruleId: rule.id, category: rule.category, severity: rule.severity };
      }
    }
  }
  return null;
}

/**
 * Recursively scan parsed JSON payloads for threats without tripping on binary data URIs.
 */
function scanPayloadForThreats(obj, depth = 0) {
  if (depth > 8 || obj == null) return null;
  if (typeof obj === 'string') return scanStringForThreats(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = scanPayloadForThreats(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof obj === 'object') {
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return { ruleId: 'WAF-PROTO-01', category: 'Prototype Pollution', severity: 'critical' };
      }
      const keyHit = scanStringForThreats(key);
      if (keyHit) return keyHit;
      const valHit = scanPayloadForThreats(obj[key], depth + 1);
      if (valHit) return valHit;
    }
  }
  return null;
}

/**
 * Strip dangerous prototype-pollution keys from parsed JSON objects.
 */
function sanitizeObject(obj, depth = 0) {
  if (depth > 8 || obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(item => sanitizeObject(item, depth + 1));

  const clean = {};
  for (const [key, val] of Object.entries(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    clean[key] = sanitizeObject(val, depth + 1);
  }
  return clean;
}

/**
 * Check if a static file path targets sensitive server/database/config files.
 */
function isBlockedStaticPath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (e) {
    return true; // Malformed URI encoding
  }
  const normalized = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  return BLOCKED_STATIC_PATTERNS.some(pattern => pattern.test(normalized));
}

/**
 * Inspect incoming HTTP request metadata (URL, query string, User-Agent, sensitive static files).
 */
function inspectIncomingRequest(req, parsedUrl) {
  securityStats.totalInspected++;
  const ip = getClientIp(req);
  const method = (req.method || 'GET').toUpperCase();
  const pathname = parsedUrl.pathname || '/';
  const rawUrl = req.url || pathname;

  // 1. Check Rate Limit & Auto-Ban
  const rl = checkRateLimit(req, pathname);
  if (!rl.allowed) {
    return { blocked: true, statusCode: rl.statusCode, retryAfter: rl.retryAfter, event: rl.event };
  }

  // 2. Check Malicious Scanner User-Agents
  const ua = req.headers && req.headers['user-agent'] ? String(req.headers['user-agent']) : '';
  for (const uaRegex of BAD_USER_AGENTS) {
    if (uaRegex.test(ua)) {
      const event = recordSecurityEvent({
        ip,
        method,
        pathname,
        ruleId: 'WAF-BOT-01',
        category: 'Malicious Scanner Blocked',
        severity: 'high',
        detail: `Scanner signature detected in User-Agent`
      });
      return { blocked: true, statusCode: 403, event };
    }
  }

  // 3. Check Raw URL & Decoded Query Params against Threat Rules
  let decodedUrl = rawUrl;
  try {
    decodedUrl = decodeURIComponent(rawUrl);
  } catch (e) {
    const event = recordSecurityEvent({
      ip,
      method,
      pathname,
      ruleId: 'WAF-URI-01',
      category: 'Malformed URI Encoding',
      severity: 'medium',
      detail: 'Invalid percent-encoding in request URL'
    });
    return { blocked: true, statusCode: 400, event };
  }

  const urlThreat = scanStringForThreats(decodedUrl) || scanStringForThreats(rawUrl);
  if (urlThreat) {
    const event = recordSecurityEvent({
      ip,
      method,
      pathname,
      ruleId: urlThreat.ruleId,
      category: urlThreat.category,
      severity: urlThreat.severity,
      detail: `Blocked malicious request URL pattern`
    });
    return { blocked: true, statusCode: 403, event };
  }

  // 4. Protect sensitive static files (database, server code, configs)
  if (!pathname.startsWith('/api/') && isBlockedStaticPath(pathname)) {
    securityStats.totalSensitiveBlocked++;
    const event = recordSecurityEvent({
      ip,
      method,
      pathname,
      ruleId: 'WAF-ACL-01',
      category: 'Restricted File Access',
      severity: 'high',
      detail: `Blocked direct access to protected resource: ${pathname}`
    });
    return { blocked: true, statusCode: 403, event };
  }

  securityStats.totalAllowed++;
  return { blocked: false, rateLimit: rl };
}

/**
 * Inspect parsed JSON body for WAF threats and sanitize prototype pollution keys.
 */
function inspectJsonBody(req, pathname, bodyObj) {
  const threat = scanPayloadForThreats(bodyObj);
  if (threat) {
    const ip = getClientIp(req);
    const method = (req.method || 'POST').toUpperCase();
    const event = recordSecurityEvent({
      ip,
      method,
      pathname,
      ruleId: threat.ruleId,
      category: threat.category,
      severity: threat.severity,
      detail: `Blocked malicious payload in ${method} ${pathname}`
    });
    return { blocked: true, statusCode: 403, event };
  }
  return { blocked: false, sanitizedBody: sanitizeObject(bodyObj) };
}

/**
 * Send standardized SafeLine-style WAF block response (JSON for API, branded HTML for browser).
 */
function sendWafBlockResponse(res, statusCode, event, isApi = true, retryAfter = null) {
  if (res.headersSent) return;
  const headers = {
    ...getSecurityHeaders(!isApi),
    'Cache-Control': 'no-store'
  };
  if (retryAfter) {
    headers['Retry-After'] = String(retryAfter);
  }

  if (isApi) {
    const payload = JSON.stringify({
      error: statusCode === 429 ? 'Rate Limit Exceeded' : 'Request Blocked by EcoClear WAF',
      code: event.ruleId,
      category: event.category,
      eventId: event.id,
      timestamp: event.timestamp
    });
    headers['Content-Type'] = 'application/json; charset=UTF-8';
    headers['Content-Length'] = Buffer.byteLength(payload);
    res.writeHead(statusCode, headers);
    res.end(payload);
    return;
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${statusCode} — Protected by EcoClear WAF</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #090d0b; color: #eef4f0; display: grid; place-items: center; min-height: 100vh; padding: 1.5rem; }
    .shield-card { max-width: 520px; width: 100%; background: #101714; border: 1px solid #24382f; border-top: 4px solid #ef4444; border-radius: 14px; padding: 2rem; box-shadow: 0 20px 48px rgba(0,0,0,0.55); }
    .tag { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: rgba(239,68,68,0.16); color: #fca5a5; margin-bottom: 12px; }
    h1 { margin: 0 0 8px 0; font-size: 1.4rem; }
    p { color: #9eb3a8; font-size: 0.92rem; line-height: 1.5; margin: 0 0 16px 0; }
    .meta { background: #16201b; border: 1px solid #1f3028; border-radius: 8px; padding: 12px; font-family: ui-monospace, monospace; font-size: 12px; color: #cbd5e1; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="shield-card">
    <div class="tag">EcoClear SafeLine WAF &bull; HTTP ${statusCode}</div>
    <h1>Request Intercepted for Security</h1>
    <p>This request triggered an automated protection rule (${event.category}) and was blocked before reaching the application.</p>
    <div class="meta">
      Event ID: ${event.id}<br>
      Rule ID: ${event.ruleId}<br>
      Path: ${String(event.pathname).replace(/[<>&"']/g, '')}
    </div>
  </div>
</body>
</html>`;

  headers['Content-Type'] = 'text/html; charset=UTF-8';
  headers['Content-Length'] = Buffer.byteLength(html);
  res.writeHead(statusCode, headers);
  res.end(html);
}

/**
 * Return current WAF telemetry summary (zero PII).
 */
function getSecurityTelemetry() {
  const activeBans = [];
  const now = Date.now();
  for (const [, info] of strikeStore.entries()) {
    if (info.bannedUntil > now) {
      activeBans.push({ expiresInSeconds: Math.ceil((info.bannedUntil - now) / 1000) });
    }
  }

  return {
    engine: 'EcoClear SafeLine-Guard + Caddy Hardened Headers',
    status: 'active',
    uptimeSeconds: Math.floor((now - securityStats.startedAt) / 1000),
    stats: {
      totalInspected: securityStats.totalInspected,
      totalAllowed: securityStats.totalAllowed,
      totalBlockedWaf: securityStats.totalBlockedWaf,
      totalRateLimited: securityStats.totalRateLimited,
      totalSensitiveBlocked: securityStats.totalSensitiveBlocked,
      activeCooldownBans: activeBans.length,
      categoriesBlocked: { ...securityStats.categoriesBlocked }
    },
    protections: [
      'SQL Injection Semantic/Pattern Shield',
      'XSS & Script Injection Filter',
      'OS Command & RCE Guard',
      'Path Traversal & Sensitive File ACL',
      'SSRF & Prototype Pollution Protection',
      'Per-IP Sliding-Window Rate Limiter',
      'Caddy-Grade HSTS / CSP / Frame / MIME Headers'
    ],
    recentEvents: securityEvents.slice(0, 15).map(e => ({
      id: e.id,
      timestamp: e.timestamp,
      method: e.method,
      pathname: e.pathname,
      ruleId: e.ruleId,
      category: e.category,
      severity: e.severity
    }))
  };
}

module.exports = {
  getClientIp,
  getSecurityHeaders,
  inspectIncomingRequest,
  inspectJsonBody,
  sendWafBlockResponse,
  getSecurityTelemetry,
  isBlockedStaticPath,
  sanitizeObject
};
