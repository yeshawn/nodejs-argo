// Shell-free replacement for child_process.exec, for runtimes without /bin/sh
// (e.g. Prisma Compute / Bun spark). Parses the `nohup <bin> <args> >/dev/null 2>&1 &`
// commands used by index.js and launches the binaries directly with spawn().
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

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

module.exports = function exec(command, callback) {
  const cb = typeof callback === 'function' ? callback : null;
  const p = (async () => {
    const cmd = String(command).trim();
    if (/^(rm|del)\b/.test(cmd)) {
      const parts = tokenize(cmd).slice(1).filter((f) => !f.startsWith('-') && f !== '/dev/null' && f !== 'nul' && f !== '2>&1' && f !== '>');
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
    if (isTunnel) { globalThis.__botChild = child; watchBootLog(); }
    child.on('error', (e) => { console.log('[shim] spawn error for ' + parts[0] + ': ' + e.message); });
    if (child.stdout) child.stdout.on('data', (d) => { try { process.stdout.write('[child-out] ' + d.toString()); } catch (e) {} });
    if (child.stderr) child.stderr.on('data', (d) => { try { process.stderr.write('[child-err] ' + d.toString()); } catch (e) {} });
    child.unref();
    return { stdout: '', stderr: '' };
  })();
  if (cb) p.then((r) => cb(null, r.stdout, r.stderr)).catch((e) => cb(e));
  return p;
};
