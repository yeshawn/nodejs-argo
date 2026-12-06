// Shell-free replacement for child_process.exec, for runtimes without /bin/sh
// (e.g. Prisma Compute / Bun spark). Parses the `nohup <bin> <args> >/dev/null 2>&1 &`
// commands used by index.js and launches the binaries directly with spawn().
const { spawn } = require('child_process');
const fs = require('fs');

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
    const child = spawn(parts[0], parts.slice(1), { detached: true, stdio: 'ignore' });
    if (parts.includes('tunnel')) globalThis.__botChild = child;
    child.on('error', () => {});
    child.unref();
    return { stdout: '', stderr: '' };
  })();
  if (cb) p.then((r) => cb(null, r.stdout, r.stderr)).catch((e) => cb(e));
  return p;
};
