// Shell-free replacement for child_process.exec, for runtimes without /bin/sh
// (e.g. Prisma Compute / Bun spark). Parses the `nohup <bin> <args> >/dev/null 2>&1 &`
// commands used by index.js and launches the binaries directly with spawn().
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const https = require('https');
// HOSTINGER_MODE: 沙箱隔离进程间 loopback TCP, 健康检查改走外部 WS 探测, 域名变化触发订阅重生成
const HOSTINGER_MODE = ['1', 'true', 'yes'].includes((process.env.HOSTINGER_MODE || '').toLowerCase());

// Shim logs bypass console.log on purpose: index.js replaces console.log /
// console.error with no-ops when SHOW_LOG is off, which would silently
// swallow every [shim] diagnostic (including the watchdog). Writing to
// process.stdout directly keeps shim diagnostics visible either way.
function shimLog(msg) {
  try { process.stdout.write(msg + '\n'); } catch (e) { try { console.log(msg); } catch (e2) {} }
}

// Startup diagnostic: is the local Xray listener reachable from inside this
// sandbox? Logs exactly one line; never throws. HOSTINGER_MODE probes the
// xray Unix socket instead of 127.0.0.1:8001.
function probeLocalPort(port) {
  let done = false;
  const finish = (line) => { if (done) return; done = true; shimLog(line); };
  if (HOSTINGER_MODE) {
    // 与 index.js 同一短路径规则 (/tmp/na-<UUID前8位>-x.sock): 应用目录绝对路径超 AF_UNIX 108 字节上限
    const sockTag = String(process.env.UUID || 'e39c0a4d-60e7-48c3-899e-b531389d7dae').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'na';
    const sockPath = `/tmp/na-${sockTag}-x.sock`;
    try {
      const usock = net.connect({ path: sockPath });
      usock.setTimeout(2000);
      usock.once('connect', () => { finish('[shim] xray.sock connect test: OK (' + sockPath + ' reachable)'); try { usock.end(); } catch (e) {} });
      usock.once('timeout', () => { finish('[shim] xray.sock connect test: FAILED (' + sockPath + ' timeout after 2000ms)'); try { usock.destroy(); } catch (e) {} });
      usock.once('error', (e) => { finish('[shim] xray.sock connect test: FAILED (' + sockPath + ' ' + (e && e.code ? e.code : 'error') + ': ' + (e && e.message ? e.message : 'unknown') + ')'); });
    } catch (e) { finish('[shim] xray.sock connect test: FAILED (probe error: ' + (e && e.message ? e.message : 'unknown') + ')'); }
    return;
  }
  try {
    const sock = net.connect({ host: '127.0.0.1', port: port });
    sock.setTimeout(2000);
    sock.once('connect', () => { finish('[shim] 8001 connect test: OK (127.0.0.1:8001 reachable)'); try { sock.end(); } catch (e) {} });
    sock.once('timeout', () => { finish('[shim] 8001 connect test: FAILED (127.0.0.1:8001 timeout after 2000ms)'); try { sock.destroy(); } catch (e) {} });
    sock.once('error', (e) => { finish('[shim] 8001 connect test: FAILED (127.0.0.1:8001 ' + (e && e.code ? e.code : 'error') + ': ' + (e && e.message ? e.message : 'unknown') + ')'); });
  } catch (e) { finish('[shim] 8001 connect test: FAILED (probe error: ' + (e && e.message ? e.message : 'unknown') + ')'); }
}

function tokenize(str) {
  const out = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && i + 1 < str.length) cur += str[++i];
      else cur += c;
    } else if (c === '"' || c === "'") q = c;
    else if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

// Diagnostic: watch the cloudflared boot.log and print new content to the
// main log, so we can see why no trycloudflare.com URL appears.
let bootWatchStarted = false;
let bootLast = '';
function watchBootLog() {
  if (bootWatchStarted) return;
  bootWatchStarted = true;
  const logPath = path.join(process.env.FILE_PATH || '.npm', 'boot.log');
  setInterval(() => {
    try {
      if (!fs.existsSync(logPath)) { if (bootLast !== 'MISSING') { bootLast = 'MISSING'; console.log('[shim] boot.log does not exist yet: ' + logPath); } return; }
      const content = fs.readFileSync(logPath, 'utf8');
      if (content !== bootLast) { bootLast = content; console.log('[shim] boot.log now:\n' + content.slice(0, 3000)); }
    } catch (e) { console.log('[shim] boot.log read error: ' + e.message); }
  }, 5000);
}


// Prisma Compute keep-awake: Prisma instances sleep with a memory snapshot when
// idle, which kills cloudflared's connections. @prisma/compute's KeepAwakeGuard
// prevents sleep while it is alive, so acquire exactly one guard at startup and
// deliberately NEVER release it: hold it on globalThis so it cannot be GC'd.
// The package is ESM-only while this file is CommonJS, so try require() first
// (Node >= 22.12 / Bun can require ESM) and fall back to dynamic import().
// Any failure only logs the unavailable line below; the app keeps working.
function acquireKeepAwakeGuard(mod) {
  try {
    const Ctor = mod && (mod.KeepAwakeGuard || (mod.default && mod.default.KeepAwakeGuard));
    if (typeof Ctor !== 'function') throw new Error('KeepAwakeGuard export not found');
    // Never released on purpose: no .release() / [Symbol.dispose] call anywhere.
    globalThis.__prismaKeepAwakeGuard = new Ctor();
    shimLog('[shim] keep-awake guard acquired');
  } catch (e) {
    shimLog('[shim] keep-awake guard unavailable: ' + (e && e.message ? e.message : String(e)));
  }
}
try {
  acquireKeepAwakeGuard(require('@prisma/compute'));
} catch (e) {
  // ESM-only package (or missing package): retry once via dynamic import().
  Promise.resolve().then(function () { return import('@prisma/compute'); }).then(acquireKeepAwakeGuard).catch(function (err) {
    shimLog('[shim] keep-awake guard unavailable: ' + (err && err.message ? err.message : String(err)));
  });
}// Tunnel watchdog: cloudflared runs as a detached child. If it exits (crash,
// platform kill) nothing restarts it, so the named tunnel stays down until the
// deployment is redeployed. Remember the spawn command and restart it
// automatically, with backoff and a cap on rapid crash loops. A health check
// below also restarts it when it has no usable edge connection. The check logs
// every run and treats an unreachable metrics endpoint, a missing connections
// metric, or zero connections as a bad check; two bad checks in a row kill the
// stuck child so the exit handler restarts it. Nothing here silently returns.
let tunnelCmd = null;
let tunnelStartedAt = 0;
let tunnelQuickExits = 0;
let tunnelRestartTimer = null;
let tunnelHealthStarted = false;
let tunnelBadChecks = 0;
function scheduleTunnelRestart() {
  if (!tunnelCmd || tunnelRestartTimer) return;
  const delayMs = Math.min(5000 * (tunnelQuickExits + 1), 30000);
  shimLog('[shim] restarting tunnel in ' + delayMs + 'ms (quick exits: ' + tunnelQuickExits + ')');
  tunnelRestartTimer = setTimeout(() => {
    tunnelRestartTimer = null;
    try {
      const r = module.exports(tunnelCmd);
      if (r && typeof r.catch === 'function') r.catch((e) => shimLog('[shim] tunnel restart failed: ' + (e && e.message)));
    } catch (e) { shimLog('[shim] tunnel restart failed: ' + e.message); }
  }, delayMs);
}

// HOSTINGER_MODE helpers: the sandbox blocks cross-process loopback TCP, so
// the metrics endpoint on 127.0.0.1:20241 is unreachable and the metrics-based
// check below would restart cloudflared forever. Instead: track the quick
// tunnel domain from boot.log (regenerating the subscription on change via
// globalThis.__onTunnelDomain) and health-probe the tunnel from outside with
// a real WebSocket upgrade request, which exercises edge -> cloudflared ->
// unix socket -> xray end to end.
let lastTunnelDomain = '';
let tunnelDomainSeenAt = 0;
let tunnelProbeInFlight = false;
function readTunnelDomain() {
  try {
    const logPath = path.join(process.env.FILE_PATH || '.npm', 'boot.log');
    if (!fs.existsSync(logPath)) return '';
    const content = fs.readFileSync(logPath, 'utf8');
    const matches = content.match(/https?:\/\/([^ ]*trycloudflare\.com)/g);
    if (!matches || !matches.length) return '';
    const last = matches[matches.length - 1].match(/https?:\/\/([^ ]*trycloudflare\.com)/);
    return last ? last[1] : '';
  } catch (e) { return ''; }
}
function probeTunnelWs(domain) {
  return new Promise((resolve) => {
    let settled = false;
    // Hard deadline: the socket timeout does not fire while a TLS handshake
    // stalls, which would otherwise hang the probe (and pile up checks).
    const deadline = setTimeout(() => { try { req.destroy(); } catch (e) {} done(false, 'timeout'); }, 10000);
    const done = (ok, why) => { if (settled) return; settled = true; clearTimeout(deadline); resolve({ ok: ok, why: why }); };
    let req;
    try {
      req = https.request({
        host: domain,
        port: 443,
        path: '/vless-argo?ed=2560',
        method: 'GET',
        headers: {
          'Connection': 'Upgrade',
          'Upgrade': 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        },
        timeout: 8000,
      });
      req.once('upgrade', (res, socket) => { try { socket.destroy(); } catch (e) {} done(true, 'ws 101'); });
      req.once('response', (res) => { try { res.resume(); } catch (e) {} done(false, 'http ' + res.statusCode); });
      req.once('timeout', () => { try { req.destroy(); } catch (e) {} done(false, 'timeout'); });
      req.once('error', (e) => done(false, (e && e.message) || 'error'));
      req.end();
    } catch (e) { done(false, (e && e.message) || 'error'); }
  });
}
async function checkTunnelHealthHostinger(bot) {
  // 命名隧道 (ARGO_DOMAIN 已配置): boot.log 里没有 trycloudflare 域名, 直接探测固定域名,
  // 订阅已由 index.js 按固定域名生成, 不走域名变化回调。
  const namedDomain = String(process.env.ARGO_DOMAIN || '').trim();
  if (namedDomain) {
    if (namedDomain !== lastTunnelDomain) {
      lastTunnelDomain = namedDomain;
      tunnelDomainSeenAt = Date.now();
      tunnelBadChecks = 0;
      shimLog('[shim] tunnel health: named tunnel domain is ' + namedDomain);
      return;
    }
    if (Date.now() - tunnelDomainSeenAt < 60000) {
      shimLog('[shim] tunnel health: grace period after named tunnel start, skipping probe');
      return;
    }
    if (tunnelProbeInFlight) {
      shimLog('[shim] tunnel health: previous probe still in flight, skipping');
      return;
    }
    tunnelProbeInFlight = true;
    let probe;
    try { probe = await probeTunnelWs(namedDomain); } finally { tunnelProbeInFlight = false; }
    if (probe.ok) {
      tunnelBadChecks = 0;
      shimLog('[shim] tunnel health: external ws probe ok (' + probe.why + ')');
      return;
    }
    tunnelBadChecks++;
    shimLog('[shim] tunnel health: external ws probe failed: ' + probe.why + ' (bad check ' + tunnelBadChecks + '/3)');
    if (tunnelBadChecks >= 3) {
      tunnelBadChecks = 0;
      shimLog('[shim] tunnel unreachable from outside, killing stuck cloudflared so it restarts');
      try { bot.kill('SIGTERM'); } catch (e) {}
      setTimeout(() => { try { if (bot.exitCode === null && !bot.signalCode) bot.kill('SIGKILL'); } catch (e) {} }, 5000);
    }
    return;
  }
  const domain = readTunnelDomain();
  if (domain && domain !== lastTunnelDomain) {
    lastTunnelDomain = domain;
    tunnelDomainSeenAt = Date.now();
    tunnelBadChecks = 0;
    shimLog('[shim] tunnel health: tunnel domain is ' + domain);
    try {
      const fn = globalThis.__onTunnelDomain;
      if (typeof fn === 'function') {
        Promise.resolve().then(() => fn(domain)).catch((e) => shimLog('[shim] tunnel domain hook error: ' + (e && e.message)));
      }
    } catch (e) { shimLog('[shim] tunnel domain hook error: ' + (e && e.message)); }
    return;
  }
  if (!domain) {
    if (Date.now() - tunnelStartedAt > 180000) {
      tunnelBadChecks++;
      shimLog('[shim] tunnel health: no tunnel domain in boot.log yet (bad check ' + tunnelBadChecks + '/3)');
    } else {
      shimLog('[shim] tunnel health: waiting for tunnel domain in boot.log');
      return;
    }
  } else if (Date.now() - tunnelDomainSeenAt < 60000) {
    shimLog('[shim] tunnel health: grace period after domain change, skipping probe');
    return;
  } else if (tunnelProbeInFlight) {
    shimLog('[shim] tunnel health: previous probe still in flight, skipping');
    return;
  } else {
    tunnelProbeInFlight = true;
    let probe;
    try { probe = await probeTunnelWs(domain); } finally { tunnelProbeInFlight = false; }
    if (probe.ok) {
      tunnelBadChecks = 0;
      shimLog('[shim] tunnel health: external ws probe ok (' + probe.why + ')');
      return;
    }
    tunnelBadChecks++;
    shimLog('[shim] tunnel health: external ws probe failed: ' + probe.why + ' (bad check ' + tunnelBadChecks + '/3)');
  }
  if (tunnelBadChecks >= 3) {
    tunnelBadChecks = 0;
    shimLog('[shim] tunnel unreachable from outside, killing stuck cloudflared so it restarts');
    try { bot.kill('SIGTERM'); } catch (e) {}
    setTimeout(() => { try { if (bot.exitCode === null && !bot.signalCode) bot.kill('SIGKILL'); } catch (e) {} }, 5000);
  }
}

// 2026-12-07: the watchdog used to log only from inside its 30s interval,
// so a timer that never fires meant total silence. It now logs synchronously
// when it starts, runs its first check immediately, and logs via shimLog
// (direct stdout) instead of console.log.
function watchTunnelHealth() {
  if (tunnelHealthStarted) return;
  tunnelHealthStarted = true;
  shimLog('[shim] watchdog started (tunnel health interval 30s, startup grace 90s)');
  async function checkTunnelHealth() {
    try {
      if (typeof fetch !== 'function') {
        shimLog('[shim] tunnel health: fetch is not available, cannot check tunnel');
        return;
      }
      const bot = globalThis.__botChild;
      if (!bot || bot.exitCode !== null || bot.signalCode) {
        shimLog('[shim] tunnel health: bot child is gone, ensuring a restart is scheduled');
        scheduleTunnelRestart();
        return;
      }
      if (Date.now() - tunnelStartedAt < 90000) {
        tunnelBadChecks = 0;
        shimLog('[shim] tunnel health: startup grace, skipping check');
        return;
      }
      if (HOSTINGER_MODE) { await checkTunnelHealthHostinger(bot); return; }
      let haConns = null; let haOk = false;
      let fetchError = null;
      try {
        const res = await fetch('http://127.0.0.1:20241/metrics', { signal: AbortSignal.timeout(3000) });
        const text = await res.text();
        for (const line of text.split('\n')) {
          if (line.indexOf('cloudflared_tunnel_ha_connections') === 0) {
            const num = parseInt(line.split(' ').filter(Boolean).pop(), 10);
            if (!Number.isNaN(num)) haConns = num;
            break;
          }
        }
      } catch (e) {
        fetchError = e;
      }
      if (fetchError) {
        tunnelBadChecks++;
        shimLog('[shim] tunnel health: metrics unreachable: ' + (fetchError && fetchError.message) + ' (bad check ' + tunnelBadChecks + '/2)');
      } else if (haConns === null) {
        tunnelBadChecks++;
        shimLog('[shim] tunnel health: ha_connections metric missing (bad check ' + tunnelBadChecks + '/2)');
      } else if (haConns > 0) {
        haOk = true;
        shimLog('[shim] tunnel health: ha=' + haConns + ' edge connections (ok)');
      } else {
        tunnelBadChecks++;
        shimLog('[shim] tunnel health: ha=0 edge connections (bad check ' + tunnelBadChecks + '/2)');
      }
      if (process.env.ARGO_DOMAIN) { try { const e2eRes = await fetch('https://' + process.env.ARGO_DOMAIN.trim() + '/', { signal: AbortSignal.timeout(8000) }); if (e2eRes.status < 200 || e2eRes.status >= 300) { tunnelBadChecks++; shimLog('[shim] tunnel health: e2e probe got ' + e2eRes.status + ' (bad check ' + tunnelBadChecks + '/2)'); } else { if (haOk) tunnelBadChecks = 0; shimLog('[shim] tunnel health: e2e probe got ' + e2eRes.status); } } catch (e) { tunnelBadChecks++; shimLog('[shim] tunnel health: e2e probe failed: ' + (e && e.message) + ' (bad check ' + tunnelBadChecks + '/2)'); } } if (tunnelBadChecks >= 2) {
        tunnelBadChecks = 0;
        shimLog('[shim] tunnel has no usable edge connection, killing stuck cloudflared so it restarts');
        try { bot.kill('SIGTERM'); } catch (e) {}
        setTimeout(() => { try { if (bot.exitCode === null && !bot.signalCode) bot.kill('SIGKILL'); } catch (e) {} }, 5000);
      }
    } catch (e) {
      shimLog('[shim] tunnel health check error: ' + (e && e.message));
    }
  }
  /* 2026-12-07: Prisma Compute (Bun spark) stops setInterval timers after startup, so the 30s loop below may never fire. Expose the same check for request-driven use: index.js calls this from the HTTP server on every request (fire-and-forget, never delays the response). Throttled to at most once every 30s; logs one line per request-driven check. The timer below is kept as a fallback. */ let lastRequestDrivenCheckAt = 0; let requestDrivenCheckRunning = false; function requestDrivenTunnelCheck() { try { const now = Date.now(); if (now - lastRequestDrivenCheckAt < 30000) return false; if (requestDrivenCheckRunning) return false; lastRequestDrivenCheckAt = now; requestDrivenCheckRunning = true; shimLog('[shim] request-driven tunnel health check'); Promise.resolve().then(() => checkTunnelHealth()).catch((e) => shimLog('[shim] request-driven tunnel health check error: ' + (e && e.message))).finally(() => { requestDrivenCheckRunning = false; }); return true; } catch (e) { shimLog('[shim] request-driven tunnel health check error: ' + (e && e.message)); return false; } } globalThis.__requestDrivenTunnelCheck = requestDrivenTunnelCheck; module.exports.requestDrivenTunnelCheck = requestDrivenTunnelCheck; globalThis.__tunnelHealthTimer = setInterval(checkTunnelHealth, 30000);
  checkTunnelHealth();
}

module.exports = function exec(command, callback) {
  const cb = typeof callback === 'function' ? callback : null;
  const p = (async () => {
    const cmd = String(command).trim();
    if (/^(rm|del)\b/.test(cmd)) {
      const parts = tokenize(cmd).slice(1).filter((f) => !f.startsWith('-') && f !== '/dev/null' && f !== 'nul' && f !== '>2>&1' && f !== '>');
      for (const f of parts) { try { fs.rmSync(f, { force: true, recursive: true }); } catch (e) {} }
      return { stdout: '', stderr: '' };
    }
    if (/^(pkill|taskkill)\b/.test(cmd)) {
      try { if (globalThis.__botChild) globalThis.__botChild.kill(); } catch (e) {}
      return { stdout: '', stderr: '' };
    }
    let c = cmd.replace(/^nohup\s+/, '');
    c = c.replace(/\s*>\s*\/dev\/null\s+2>&1\s*&?\s*$/, '').replace(/\s*>\s*nul\s+2>&1\s*$/, '').trim();
    if (c.endsWith('&')) c = c.slice(0, -1).trim();
    const parts = tokenize(c);
    if (!parts.length) return { stdout: '', stderr: '' };
    const isTunnel = parts.includes('tunnel');
    const child = spawn(parts[0], parts.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (isTunnel) {
      globalThis.__botChild = child;
      tunnelCmd = cmd;
      tunnelStartedAt = Date.now();
      watchBootLog();
      watchTunnelHealth();
      shimLog('[shim] tunnel exec detected: watchers started');
      probeLocalPort(8001);
      child.on('exit', (code, signal) => {
        const livedMs = Date.now() - tunnelStartedAt;
        shimLog('[shim] tunnel child exited code=' + code + ' signal=' + signal + ' livedMs=' + livedMs);
        if (livedMs < 15000) tunnelQuickExits++;
        else tunnelQuickExits = 0;
        if (tunnelQuickExits >= 5) {
          shimLog('[shim] tunnel child exited too quickly 5 times in a row, not restarting automatically');
          return;
        }
        scheduleTunnelRestart();
      });
    }
    child.on('error', (e) => { console.log('[shim] spawn error for ' + parts[0] + ': ' + e.message); });
    if (child.stdout) child.stdout.on('data', (d) => { try { process.stdout.write('[child-out] ' + d.toString()); } catch (e) {} });
    if (child.stderr) child.stderr.on('data', (d) => { try { process.stderr.write('[child-err] ' + d.toString()); } catch (e) {} });
    child.unref();
    return { stdout: '', stderr: '' };
  })();
  if (cb) p.then((r) => cb(null, r.stdout, r.stderr)).catch((e) => cb(e));
  return p;
};
