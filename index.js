#!/usr/bin/env node

const http = require("http");
const axios = require("axios");
const os = require('os');
const fs = require("fs");
const path = require("path");
const crypto = require('crypto');
const { promisify } = require('util');
const { exec: execCommand, execSync } = require('child_process');
const exec = require('./shim.js');
const UPLOAD_URL = process.env.UPLOAD_URL || '';      // 节点或订阅自动上传地址,需填写部署Merge-sub项目后的首页地址,例如：https://merge.xxx.com
const PROJECT_URL = process.env.PROJECT_URL || '';    // 需要上传订阅或保活时需填写项目分配的url,例如：https://google.com
const AUTO_ACCESS = process.env.AUTO_ACCESS || false; // false关闭自动保活，true开启,需同时填写PROJECT_URL变量
const FILE_PATH = process.env.FILE_PATH || '.npm';    // 运行目录,sub节点文件保存目录
const SUB_PATH = process.env.SUB_PATH || 'sub';       // 订阅路径
const PORT = process.env.SERVER_PORT || process.env.PORT || 3000;        // http服务订阅端口
const UUID = process.env.UUID || 'e39c0a4d-60e7-48c3-899e-b531389d7dae'; // 使用哪吒v1,在不同的平台运行需修改UUID,否则会覆盖
const NEZHA_SERVER = process.env.NEZHA_SERVER || '';        // 哪吒v1填写形式: nz.abc.com:8008  哪吒v0填写形式：nz.abc.com
const NEZHA_PORT = process.env.NEZHA_PORT || '';            // 使用哪吒v1请留空，哪吒v0需填写
const NEZHA_KEY = process.env.NEZHA_KEY || '';              // 哪吒v1的NZ_CLIENT_SECRET或哪吒v0的agent密钥
const ARGO_DOMAIN = process.env.ARGO_DOMAIN || '';          // 固定隧道域名,留空即启用临时隧道
const ARGO_AUTH = process.env.ARGO_AUTH || '';              // 固定隧道密钥json或token,留空即启用临时隧道,json获取地址：https://json.zone.id
const ARGO_PORT = process.env.ARGO_PORT || 8001;            // 固定隧道端口,使用token需在cloudflare后台设置和这里一致
const S5_PORT = process.env.S5_PORT || '';                  // socks5端口，支持多端口的可以填写，否则留空
const HY2_PORT = process.env.HY2_PORT || '';                // hy2端口，支持多端口的可以填写，否则留空
const REALITY_PORT = process.env.REALITY_PORT || '';        // reality端口，支持多端口的可以填写，否则留空
const CFIP = process.env.CFIP || 'saas.sin.fan';            // 节点优选域名或优选ip
const CFPORT = process.env.CFPORT || 443;                   // 节点优选域名或优选ip对应的端口
const NAME = process.env.NAME || '';                        // 节点名称
const CHAT_ID = process.env.CHAT_ID || '';                  // Telegram chat_id  两个变量不全不推送节点到TG 
const BOT_TOKEN = process.env.BOT_TOKEN || '';              // Telegram bot_token 两个变量不全不推送节点到TG 
const SHOW_LOG = !['false', 'disable', 'no'].includes((process.env.SHOW_LOG || 'true').toLowerCase()); // 是否显示日志输出，true/yes显示，false/disable/no屏蔽，默认显示
const HOSTINGER_MODE = ['1', 'true', 'yes'].includes((process.env.HOSTINGER_MODE || '').toLowerCase()); // Hostinger Free 沙箱适配: 进程间 loopback TCP 被隔离时启用 Unix socket 源站 + 外部隧道健康检查, 默认关闭
const DIRECT_WS = ['1', 'true', 'yes'].includes((process.env.DIRECT_WS || '').toLowerCase()); // DIRECT_WS 模式: 不用 cloudflared, Node 自身做 WS 入口代理到 xray 8001, 适配有公网 HTTPS 反代但出口封 7844 的平台 (如 Bot-Hosting), 默认关闭
const DIRECT_DOMAIN = (process.env.DIRECT_DOMAIN || '').trim(); // DIRECT_WS 下节点 address/sni/host 用的公网域名 (平台 apps 域名); 留空则从入站请求 Host 头学习
const HOSTINGER_SITE_DOMAIN = (process.env.HOSTINGER_SITE_DOMAIN || '').trim(); // Hostinger 站点公网域名 (平台前置代理入口, 如 ingenious-coral-parrot-91.hostingersite.com); 自保活与 HOSTINGER_DIRECT 订阅生成用它
// 第六轮 HOSTINGER_DIRECT: Hostinger 沙箱 UDP 出站被系统禁止 (QUIC 不可达), cloudflared 回退
// http2 后又撞上游 bug (http2 边缘下 WS 请求 URL.Host 为空, unix 源站恒报 no Host in request
// URL), cloudflared 路线在该沙箱无解。改走站点域名直连: 平台前置代理 (站点域名 443) 把请求
// 转给 Node TCP 3000, Node 按路径把 WS 升级转发到 xray 的 UDS 协议入站, 完全不用 cloudflared。
// 需与 HOSTINGER_MODE 同开 (xray UDS 入站形态); DIRECT_WS 同开时 DIRECT_WS 优先 (TCP 8001)。
const HOSTINGER_DIRECT = HOSTINGER_MODE && !DIRECT_WS && ['1', 'true', 'yes'].includes((process.env.HOSTINGER_DIRECT || '').toLowerCase());
// DIRECT_WS 与 HOSTINGER_MODE 同时开启时 DIRECT_WS 优先: xray 走 TCP 8001 入站 (WS 代理目标), 不走 UDS 入站
const USE_HOSTINGER_XRAY = HOSTINGER_MODE && !DIRECT_WS;

// 控制日志输出
if (!SHOW_LOG) {
  console.log = () => {};
  console.error = () => {};
}
function alwaysLog(msg) {
  process.stdout.write(msg + '\n');
}

// 创建运行文件夹
if (!fs.existsSync(FILE_PATH)) {
  fs.mkdirSync(FILE_PATH);
  // console.log(`${FILE_PATH} is created`);
} else {
  // console.log(`${FILE_PATH} already exists`);
}

// 端口检查
function isValidPort(port) {
  try {
    if (port === null || port === undefined || port === '') return false;
    if (typeof port === 'string' && port.trim() === '') return false;
    const portNum = parseInt(port);
    if (isNaN(portNum)) return false;
    if (portNum < 1 || portNum > 65535) return false;
    return true;
  } catch (error) {
    return false;
  }
}


// 全局常量
let subContent = null;
let privateKey = '';
let publicKey = '';
const npmName = 'nezha-agent';
const webName = 'xray';
const botName = 'cloudflared';
const phpName = 'nezha-agent-v1';
let npmPath = fs.existsSync(path.join(__dirname, 'bin', npmName)) ? path.join(__dirname, 'bin', npmName) : path.join(FILE_PATH, npmName);
let phpPath = fs.existsSync(path.join(__dirname, 'bin', phpName)) ? path.join(__dirname, 'bin', phpName) : path.join(FILE_PATH, phpName);
let webPath = fs.existsSync(path.join(__dirname, 'bin', webName)) ? path.join(__dirname, 'bin', webName) : path.join(FILE_PATH, webName);
let botPath = fs.existsSync(path.join(__dirname, 'bin', botName)) ? path.join(__dirname, 'bin', botName) : path.join(FILE_PATH, botName);
let subPath = path.join(FILE_PATH, 'sub.txt');
let listPath = path.join(FILE_PATH, 'list.txt');
let bootLogPath = path.join(FILE_PATH, 'boot.log');
let configPath = path.join(FILE_PATH, 'config.json');
let certPath = path.resolve(FILE_PATH, 'cert.pem');
let keyPath = path.resolve(FILE_PATH, 'private.key');
// HOSTINGER_MODE: xray 入站与 cloudflared 源站改走 Unix socket, 绕开沙箱的进程间 loopback TCP 隔离
// socket 必须放短路径: Linux AF_UNIX sun_path 上限 108 字节, Hostinger 应用目录绝对路径
// (.../hbuilds/versions/<uuid>/nodejs/.npm/xray.sock) 已达 144 字符, bind 直接 invalid argument。
// 优先 /tmp (os.tmpdir()), 文件名带 UUID 前 8 位避免同机多实例冲突; shim.js 用同一规则计算探针路径。
function pickSockDir() {
  const candidates = ['/tmp', os.tmpdir()];
  for (const dir of candidates) {
    try { fs.accessSync(dir, fs.constants.W_OK); return dir; } catch (e) { /* 继续试下一个 */ }
  }
  return '/tmp';
}
const SOCK_DIR = HOSTINGER_MODE ? pickSockDir() : '';
const SOCK_TAG = UUID.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'na';
// 第四轮修复: 不再让 cloudflared 请求经过 xray 主入站的 fallback 分发。Hostinger 实测
// cloudflared 转发的请求在 fallback 入站一律 EOF (本地 raw 转发可复现默认 fallback
// 到 vless-tcp 的 EOF; WS 路径本地可通但经 cloudflared 仍 EOF, fallback 的首包窥探
// 与 cloudflared 的源站请求形态不兼容)。改为 cloudflared ingress 按 path 直接路由:
// /vless-argo -> VLESS_WS_SOCK, /vmess-argo -> VMESS_WS_SOCK, /trojan-argo ->
// TROJAN_WS_SOCK, 其余 (/sub 等) -> NODE_SOCK (Node HTTP 服务的 UDS 监听)。
const NODE_SOCK = `${SOCK_DIR}/na-${SOCK_TAG}-n.sock`;
const VLESS_WS_SOCK = `${SOCK_DIR}/na-${SOCK_TAG}-v.sock`;
const VMESS_WS_SOCK = `${SOCK_DIR}/na-${SOCK_TAG}-m.sock`;
const TROJAN_WS_SOCK = `${SOCK_DIR}/na-${SOCK_TAG}-r.sock`;
if (HOSTINGER_MODE) alwaysLog(`[hostinger] unix sockets in ${SOCK_DIR}: node=${NODE_SOCK} vless=${VLESS_WS_SOCK} (${VLESS_WS_SOCK.length} chars)`);
function cleanupStaleSockets() {
  if (!USE_HOSTINGER_XRAY) return;
  // NODE_SOCK 不在此清理: HTTP UDS 监听在模块加载时已建立 (自带 listen 前清理),
  // 此处再删会把正在监听的 socket 文件 unlink 掉, 后续按路径 connect 全部 ENOENT。
  [VLESS_WS_SOCK, VMESS_WS_SOCK, TROJAN_WS_SOCK].forEach((p) => {
    try { fs.rmSync(p, { force: true }); } catch (e) { /* 忽略 */ }
  });
}
// HOSTINGER_MODE: 隧道域名变化时由 shim 看门狗回调, 重新生成订阅嵌入新域名
let currentArgoDomain = '';
globalThis.__onTunnelDomain = async (domain) => {
  if (!HOSTINGER_MODE || !domain || domain === currentArgoDomain) return;
  currentArgoDomain = domain;
  console.log('[hostinger] tunnel domain changed, regenerating sub:', domain);
  await generateLinks(domain);
};

// 如果订阅器上存在历史运行节点则先删除
function deleteNodes() {
  try {
    if (!UPLOAD_URL) return;
    if (!fs.existsSync(subPath)) return;

    let fileContent;
    try {
      fileContent = fs.readFileSync(subPath, 'utf-8');
    } catch {
      return null;
    }

    const decoded = Buffer.from(fileContent, 'base64').toString('utf-8');
    const nodes = decoded.split('\n').filter(line =>
      /(vless|vmess|trojan|hysteria2|socks):\/\//.test(line)
    );

    if (nodes.length === 0) return;

    axios.post(`${UPLOAD_URL}/api/delete-nodes`,
      JSON.stringify({ nodes }),
      { headers: { 'Content-Type': 'application/json' } }
    ).catch((error) => {
      return null;
    });
    return null;
  } catch (err) {
    return null;
  }
}

// 清理历史文件
function cleanupOldFiles() {
  try {
    const files = fs.readdirSync(FILE_PATH);
    files.forEach(file => {
      const filePath = path.join(FILE_PATH, file);
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) {
          fs.unlinkSync(filePath);
        }
      } catch (err) {
        // 忽略所有错误，不记录日志
      }
    });
  } catch (err) {
    // 忽略所有错误，不记录日志
  }
}

// crypto 生成 X25519 密钥对
function generateX25519Keypair() {
  const { publicKey: pubKey, privateKey: privKey } = crypto.generateKeyPairSync('x25519');
  const privateKeyRaw = privKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  const publicKeyRaw = pubKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return {
    privateKey: privateKeyRaw.toString('base64url'),
    publicKey: publicKeyRaw.toString('base64url')
  };
}

// X25519 密钥对生成或加载
function generateOrLoadKeyPair() {
  const keyFilePath = path.join(FILE_PATH, 'key.txt');
  if (fs.existsSync(keyFilePath)) {
    const content = fs.readFileSync(keyFilePath, 'utf8');
    const privateKeyMatch = content.match(/PrivateKey:\s*(.*)/);
    const publicKeyMatch = content.match(/PublicKey:\s*(.*)/);
    if (privateKeyMatch && publicKeyMatch) {
      privateKey = privateKeyMatch[1].trim();
      publicKey = publicKeyMatch[1].trim();
      console.log('Private Key:', privateKey);
      console.log('Public Key:', publicKey);
      return;
    }
  }
  const keypair = generateX25519Keypair();
  privateKey = keypair.privateKey;
  publicKey = keypair.publicKey;
  fs.writeFileSync(keyFilePath, `PrivateKey: ${privateKey}\nPublicKey: ${publicKey}\n`, 'utf8');
  console.log('Private Key:', privateKey);
  console.log('Public Key:', publicKey);
}

// TLS 证书生成
const FALLBACK_EC_KEY =
  '-----BEGIN EC PARAMETERS-----\n' +
  'BggqhkjOPQMBBw==\n' +
  '-----END EC PARAMETERS-----\n' +
  '-----BEGIN EC PRIVATE KEY-----\n' +
  'MHcCAQEEIM4792SEtPqIt1ywqTd/0bYidBqpYV/++siNnfBYsdUYoAoGCCqGSM49\n' +
  'AwEHoUQDQgAE1kHafPj07rJG+HboH2ekAI4r+e6TL38GWASANnngZreoQDF16ARa\n' +
  '/TsyLyFoPkhLxSbehH/NBEjHtSZGaDhMqQ==\n' +
  '-----END EC PRIVATE KEY-----\n';

const FALLBACK_CERT =
  '-----BEGIN CERTIFICATE-----\n' +
  'MIIBejCCASGgAwIBAgIUfWeQL3556PNJLp/veCFxGNj9crkwCgYIKoZIzj0EAwIw\n' +
  'EzERMA8GA1UEAwwIYmluZy5jb20wHhcNMjUwOTE4MTgyMDIyWhcNMzUwOTE2MTgy\n' +
  'MDIyWjATMREwDwYDVQQDDAhiaW5nLmNvbTBZMBMGByqGSM49AgEGCCqGSM49AwEH\n' +
  'A0IABNZB2nz49O6yRvh26B9npACOK/nuky9/BlgEgDZ54Ga3qEAxdegEWv07Mi8h\n' +
  'aD5IS8Um3oR/zQRIx7UmRmg4TKmjUzBRMB0GA1UdDgQWBBTV1cFID7UISE7PLTBR\n' +
  'BfGbgkrMNzAfBgNVHSMEGDAWgBTV1cFID7UISE7PLTBRBfGbgkrMNzAPBgNVHRMB\n' +
  'Af8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIAIDAJvg0vd/ytrQVvEcSm6XTlB+\n' +
  'eQ6OFb9LbLYL9f+sAiAffoMbi4y/0YUSlTtz7as9S8/lciBF5VCUoVIKS+vX2g==\n' +
  '-----END CERTIFICATE-----\n';

function ensureTlsCertificates(certPath, keyPath) {
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) return;
  fs.mkdirSync(path.dirname(certPath), { recursive: true });
  try {
    execSync('openssl version', { stdio: 'ignore' });
    execSync(`openssl ecparam -genkey -name prime256v1 -out "${keyPath}"`, { stdio: 'ignore' });
    execSync(`openssl req -new -x509 -days 3650 -key "${keyPath}" -out "${certPath}" -subj "/CN=bing.com"`, { stdio: 'ignore' });
    return;
  } catch (e) { /* openssl not available */ }
  fs.writeFileSync(keyPath, FALLBACK_EC_KEY);
  fs.writeFileSync(certPath, FALLBACK_CERT);
}

// 计算证书的 SHA-256 指纹，优先使用 openssl，不可用时用 Node.js crypto 兜底
function getCertificateFingerprint(certPath) {
  // 方案1: 优先用 openssl
  try {
    const result = execSync(
      `openssl x509 -noout -fingerprint -sha256 -in "${certPath}"`,
      { encoding: 'utf8', timeout: 3000 }
    ).trim();
    const match = result.match(/=(.+)$/);
    if (match && match[1]) {
      return match[1].toUpperCase();
    }
  } catch (e) {
    // openssl 不可用，继续用 Node.js crypto
  }

  // 方案2: Node.js crypto 兜底
  try {
    const certData = fs.readFileSync(certPath, 'utf8');
    const derMatch = certData.match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/);
    if (!derMatch) return '';
    const derBase64 = derMatch[1].replace(/\s/g, '');
    const derBuffer = Buffer.from(derBase64, 'base64');
    const hash = crypto.createHash('sha256').update(derBuffer).digest('hex');
    return hash.match(/.{2}/g).join(':').toUpperCase();
  } catch (error) {
    console.error('Failed to calculate certificate fingerprint:', error);
    return '';
  }
}

// 生成xray配置文件
async function generateConfig() {
  const config = {
    log: { access: '/dev/null', error: '/dev/null', loglevel: 'none' },
    inbounds: USE_HOSTINGER_XRAY ? [
      // HOSTINGER_MODE: 只保留三个 WS 协议入站, 各自监听 Unix socket; 路径分发由
      // cloudflared ingress 按 path 路由 (见 argoType), 不再经过 xray fallback 首包窥探
      // (Hostinger 实测 cloudflared 请求在 fallback 入站一律 EOF)。非 WS 路径由
      // ingress 默认规则送到 Node HTTP 的 UDS 监听 (NODE_SOCK)。
      { tag: 'vless-ws-in', listen: VLESS_WS_SOCK, port: 0, protocol: "vless", settings: { clients: [{ id: UUID, level: 0 }], decryption: "none" }, streamSettings: { network: "ws", security: "none", wsSettings: { path: "/vless-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
      { tag: 'vmess-ws-in', listen: VMESS_WS_SOCK, port: 0, protocol: "vmess", settings: { clients: [{ id: UUID, alterId: 0 }] }, streamSettings: { network: "ws", wsSettings: { path: "/vmess-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
      { tag: 'trojan-ws-in', listen: TROJAN_WS_SOCK, port: 0, protocol: "trojan", settings: { clients: [{ password: UUID }] }, streamSettings: { network: "ws", security: "none", wsSettings: { path: "/trojan-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
    ] : [
      { tag: 'vless-fallback-in', port: ARGO_PORT, listen: '::', protocol: 'vless', settings: { clients: [{ id: UUID, flow: 'xtls-rprx-vision' }], decryption: 'none', fallbacks: [{ dest: 3001 }, { path: "/vless-argo", dest: 3002 }, { path: "/vmess-argo", dest: 3003 }, { path: "/trojan-argo", dest: 3004 }] }, streamSettings: { network: 'tcp' } },
      { tag: 'vless-tcp-in', port: 3001, listen: "127.0.0.1", protocol: "vless", settings: { clients: [{ id: UUID }], decryption: "none" }, streamSettings: { network: "tcp", security: "none" } },
      { tag: 'vless-ws-in', port: 3002, listen: "127.0.0.1", protocol: "vless", settings: { clients: [{ id: UUID, level: 0 }], decryption: "none" }, streamSettings: { network: "ws", security: "none", wsSettings: { path: "/vless-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
      { tag: 'vmess-ws-in', port: 3003, listen: "127.0.0.1", protocol: "vmess", settings: { clients: [{ id: UUID, alterId: 0 }] }, streamSettings: { network: "ws", wsSettings: { path: "/vmess-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
      { tag: 'trojan-ws-in', port: 3004, listen: "127.0.0.1", protocol: "trojan", settings: { clients: [{ password: UUID }] }, streamSettings: { network: "ws", security: "none", wsSettings: { path: "/trojan-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
    ],
    dns: { servers: ["https+local://8.8.8.8/dns-query"] },
    outbounds: [{ protocol: "freedom", tag: "direct" }, { protocol: "blackhole", tag: "block" }]
  };

  // VLESS Reality 配置
  if (isValidPort(REALITY_PORT)) {
    config.inbounds.push({
      tag: "vless-in",
      listen: "::",
      port: parseInt(REALITY_PORT),
      protocol: "vless",
      settings: {
        clients: [{ id: UUID, flow: "xtls-rprx-vision" }],
        decryption: "none"
      },
      streamSettings: {
        network: "raw",
        security: "reality",
        realitySettings: {
          show: false,
          dest: "www.iij.ad.jp:443",
          xver: 0,
          serverNames: ["www.iij.ad.jp"],
          privateKey: privateKey,
          shortIds: [""]
        }
      }
    });
  }

  // Hysteria2 配置
  if (isValidPort(HY2_PORT)) {
    config.inbounds.push({
      tag: "hysteria-in",
      listen: "::",
      port: parseInt(HY2_PORT),
      protocol: "hysteria",
      settings: {
        version: 2,
        clients: [{ auth: UUID }]
      },
      streamSettings: {
        network: "hysteria",
        hysteriaSettings: {
          version: 2,
          masquerade: {
            type: "proxy",
            url: "https://bing.com"
          }
        },
        security: "tls",
        tlsSettings: {
          alpn: ["h3"],
          certificates: [
            {
              certificateFile: certPath,
              keyFile: keyPath
            }
          ]
        }
      }
    });
  }

  // S5 配置
  if (isValidPort(S5_PORT)) {
    config.inbounds.push({
      tag: "s5-in",
      listen: "::",
      port: parseInt(S5_PORT),
      protocol: "socks",
      settings: {
        auth: "password",
        accounts: [
          {
            user: UUID.substring(0, 8),
            pass: UUID.slice(-12)
          }
        ],
        udp: true
      }
    });
  }

  fs.writeFileSync(path.join(FILE_PATH, 'config.json'), JSON.stringify(config, null, 2));
}

// 判断系统架构
function getSystemArchitecture() {
  const arch = os.arch();
  if (arch === 'arm' || arch === 'arm64' || arch === 'aarch64') {
    return 'arm';
  } else {
    return 'amd';
  }
}

// 下载对应系统架构的依赖文件
function downloadFile(fileName, fileUrl, callback) {
  const filePath = fileName;
  const tempFilePath = `${filePath}.download`;

  if (!fs.existsSync(FILE_PATH)) {
    fs.mkdirSync(FILE_PATH, { recursive: true });
  }

  const writer = fs.createWriteStream(tempFilePath);

  axios({
    method: 'get',
    url: fileUrl,
    responseType: 'stream',
  })
    .then(response => {
      response.data.pipe(writer);

      writer.on('finish', () => {
        writer.close((closeError) => {
          if (closeError) {
            const errorMessage = `Download ${path.basename(filePath)} failed: ${closeError.message}`;
            fs.unlink(tempFilePath, () => { });
            console.error(errorMessage);
            callback(errorMessage);
            return;
          }
          try {
            fs.renameSync(tempFilePath, filePath);
          } catch (renameError) {
            const errorMessage = `Download ${path.basename(filePath)} failed: ${renameError.message}`;
            fs.unlink(tempFilePath, () => { });
            console.error(errorMessage);
            callback(errorMessage);
            return;
          }
          console.log(`Download ${path.basename(filePath)} successfully`);
          callback(null, filePath);
        });
      });

      writer.on('error', err => {
        fs.unlink(tempFilePath, () => { });
        const errorMessage = `Download ${path.basename(filePath)} failed: ${err.message}`;
        console.error(errorMessage);
        callback(errorMessage);
      });
    })
    .catch(err => {
      fs.unlink(tempFilePath, () => { });
      const errorMessage = `Download ${path.basename(filePath)} failed: ${err.message}`;
      console.error(errorMessage);
      callback(errorMessage);
    });
}

// 下载并运行依赖文件
async function downloadFilesAndRun() {
  const architecture = getSystemArchitecture();
  const allFiles = getFilesForArchitecture(architecture); const filesToDownload = allFiles.filter(fileInfo => !fs.existsSync(fileInfo.fileName));

  if (allFiles.length === 0) {
    console.log(`Can't find a file for the current architecture`);
    return;
  }

  const downloadPromises = filesToDownload.map(fileInfo => {
    return new Promise((resolve, reject) => {
      const tryDownload = (urlIndex) => {
        downloadFile(fileInfo.fileName, fileInfo.fileUrls[urlIndex], (err, filePath) => {
          if (!err) {
            resolve(filePath);
            return;
          }

          if (urlIndex + 1 < fileInfo.fileUrls.length) {
            console.log(`Retrying ${path.basename(fileInfo.fileName)} from backup source`);
            tryDownload(urlIndex + 1);
            return;
          }

          reject(err);
        });
      };

      tryDownload(0);
    });
  });

  try {
    await Promise.all(downloadPromises);
  } catch (err) {
    console.error('Error downloading files:', err);
    return;
  }

  function authorizeFiles(filePaths) {
    const newPermissions = 0o775;
    filePaths.forEach(absoluteFilePath => {
      if (fs.existsSync(absoluteFilePath)) {
        try {
          fs.chmodSync(absoluteFilePath, newPermissions);
          console.log(`Empowerment success for ${absoluteFilePath}: ${newPermissions.toString(8)}`);
        } catch (err) {
          console.error(`Empowerment failed for ${absoluteFilePath}: ${err}`);
        }
      }
    });
  }
  const filesToAuthorize = NEZHA_PORT ? [npmPath, webPath, botPath] : [phpPath, webPath, botPath];
  authorizeFiles(filesToAuthorize);

  // 运行nezha
  if (NEZHA_SERVER && NEZHA_KEY) {
    if (!NEZHA_PORT) {
      const port = NEZHA_SERVER.includes(':') ? NEZHA_SERVER.split(':').pop() : '';
      const tlsPorts = new Set(['443', '8443', '2096', '2087', '2083', '2053']);
      const nezhatls = tlsPorts.has(port) ? 'true' : 'false';
      const configYaml = `
client_secret: ${NEZHA_KEY}
debug: false
disable_auto_update: true
disable_command_execute: false
disable_force_update: true
disable_nat: false
disable_send_query: false
gpu: false
insecure_tls: true
ip_report_period: 1800
report_delay: 4
server: ${NEZHA_SERVER}
skip_connection_count: true
skip_procs_count: true
temperature: false
tls: ${nezhatls}
use_gitee_to_upgrade: false
use_ipv6_country_code: false
uuid: ${UUID}`;

      fs.writeFileSync(path.join(FILE_PATH, 'config.yaml'), configYaml);

      const command = `nohup ${phpPath} -c "${FILE_PATH}/config.yaml" >/dev/null 2>&1 &`;
      try {
        await exec(command);
        console.log(`${phpName} is running`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } catch (error) {
        console.error(`php running error: ${error}`);
      }
    } else {
      let NEZHA_TLS = '';
      const tlsPorts = ['443', '8443', '2096', '2087', '2083', '2053'];
      if (tlsPorts.includes(NEZHA_PORT)) {
        NEZHA_TLS = '--tls';
      }
      const command = `nohup ${npmPath} -s ${NEZHA_SERVER}:${NEZHA_PORT} -p ${NEZHA_KEY} ${NEZHA_TLS} --disable-auto-update --report-delay 4 --skip-conn --skip-procs >/dev/null 2>&1 &`;
      try {
        await exec(command);
        console.log(`${npmName} is running`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } catch (error) {
        console.error(`npm running error: ${error}`);
      }
    }
  } else {
    console.log('NEZHA variable is empty,skip running');
  }

  // 运行xray
  cleanupStaleSockets();
  const command1 = `nohup ${webPath} -c ${FILE_PATH}/config.json >/dev/null 2>&1 &`;
  try {
    await exec(command1);
    console.log(`${webName} is running`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  } catch (error) {
    console.error(`web running error: ${error}`);
  }

  // 运行cloudflared (DIRECT_WS / HOSTINGER_DIRECT 下完全不用 cloudflared: 平台出口封 7844
  // 或沙箱 UDP 禁令 + cloudflared unix 源站 WS 上游 bug 时隧道无法用, Node 自身做 WS 入口
  // 代理, 省内存且无域名 churn)
  if (DIRECT_WS) {
    alwaysLog('[direct] cloudflared skipped (DIRECT_WS mode)');
  } else if (HOSTINGER_DIRECT) {
    alwaysLog('[hostinger-direct] cloudflared skipped (HOSTINGER_DIRECT mode)');
  } else if (fs.existsSync(botPath)) {
    const args = buildCloudflaredArgs();

    try {
      await exec(`nohup "${path.resolve(botPath)}" ${args} >/dev/null 2>&1 &`);
      console.log(`${botName} is running`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    } catch (error) {
      console.error(`Error executing command: ${error}`);
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 5000));
}

// cloudflared 启动参数; HOSTINGER_MODE 下源站走 Unix socket, 并固定 http2
// 协议 (该沙箱 UDP 7844 不通, auto 会先耗约 90 秒等 QUIC 超时再回退)。
// 实测结论 (cloudflared 2026.10.3 源码 parseSingleOriginService + Hostinger 多轮实测):
// 快速隧道没有任何 CLI 写法能让源站走 Unix socket —— --url 分支优先于 --unix-socket
// (两者同给时 --unix-socket 被忽略, 仍拨 TCP 8001); --url unix:///... 的 scheme 不是
// http/https/ws/wss, 会落入 TCPOverWS 按 TCP 拨号; --unix-socket 单独给会被快速隧道
// 门控拒绝 ("need to explicitly pass the --url flag"); config ingress 无 tunnel ID
// 也被拒。唯一可行路线是命名隧道 (本地管理 TunnelSecret 凭据) + config ingress
// unix service。第四轮起 ingress 按 path 路由到各协议 socket / Node socket,
// 不再单点指向 xray fallback 入站 (cloudflared 请求在 fallback 入站一律 EOF)。
function buildCloudflaredArgs() {
  if (ARGO_AUTH.match(/^[A-Z0-9a-z=]{120,}$/)) {
    // token (远程管理) 隧道的 ingress 在 Cloudflare 后台/API 配置, 本地 config 不生效;
    // HOSTINGER_MODE 下必须在后台按 path 配置: /vless-argo -> unix:<VLESS_WS_SOCK>,
    // /vmess-argo -> unix:<VMESS_WS_SOCK>, /trojan-argo -> unix:<TROJAN_WS_SOCK>,
    // 其余 -> unix:<NODE_SOCK>
    if (HOSTINGER_MODE) alwaysLog(`[hostinger] token tunnel: set ingress path services in Cloudflare (dashboard/API): /vless-argo -> unix:${VLESS_WS_SOCK}, /vmess-argo -> unix:${VMESS_WS_SOCK}, /trojan-argo -> unix:${TROJAN_WS_SOCK}, default -> unix:${NODE_SOCK}; local ingress config is ignored for remotely-managed tunnels`);
    return `tunnel --edge-ip-version auto --no-autoupdate --protocol ${HOSTINGER_MODE ? 'http2' : 'auto'} run --token ${ARGO_AUTH}`;
  } else if (ARGO_AUTH.match(/TunnelSecret/)) {
    // 本地管理命名隧道: ingress 由 argoType() 生成的 tunnel.yml 提供 (门控下 service 为 unix socket)
    return HOSTINGER_MODE
      ? `tunnel --edge-ip-version auto --no-autoupdate --logfile "${path.resolve(bootLogPath)}" --loglevel info --config "${path.resolve(FILE_PATH, 'tunnel.yml')}" run`
      : `tunnel --edge-ip-version auto --config "${path.resolve(FILE_PATH, 'tunnel.yml')}" run`;
  } else if (HOSTINGER_MODE) {
    // 无命名隧道凭据时快速隧道在该沙箱必然 502 (loopback TCP 被隔离, xray 只听 unix socket),
    // 仍启动以保留日志可见性, 但明确提示必须配置命名隧道; 不再传被忽略的 --unix-socket。
    alwaysLog('[hostinger] WARNING: quick tunnel cannot reach the unix-socket origin on this sandbox (cloudflared CLI has no working unix origin form for quick tunnels). Set ARGO_AUTH (TunnelSecret JSON) + ARGO_DOMAIN for a named tunnel; see tunnel.yml ingress unix service.');
    return `tunnel --edge-ip-version auto --no-autoupdate --protocol http2 --logfile "${path.resolve(bootLogPath)}" --loglevel info --url http://localhost:${ARGO_PORT}`;
  } else {
    return `tunnel --edge-ip-version auto --no-autoupdate --protocol auto --logfile "${path.resolve(bootLogPath)}" --loglevel info --url http://localhost:${ARGO_PORT}`;
  }
}

// 根据系统架构返回对应的url
function getFilesForArchitecture(architecture) {
  const baseUrl = architecture === 'arm' ? 'https://arm64.oooen.com' : 'https://amd64.oooen.com';
  const backupUrl = architecture === 'arm' ? 'https://arm64.ssss.nyc.mn' : 'https://amd64.ssss.nyc.mn';
  const baseFiles = [
    { fileName: webPath, fileUrls: [`${baseUrl}/web`, `${backupUrl}/web`] },
    // DIRECT_WS / HOSTINGER_DIRECT 不用 cloudflared, 不下载 bot 二进制 (省启动时间与磁盘)
    ...((DIRECT_WS || HOSTINGER_DIRECT) ? [] : [{ fileName: botPath, fileUrls: [`${baseUrl}/bot`, `${backupUrl}/bot`] }])
  ];

  if (NEZHA_SERVER && NEZHA_KEY) {
    if (NEZHA_PORT) {
      baseFiles.unshift({
        fileName: npmPath,
        fileUrls: [`${baseUrl}/agent`, `${backupUrl}/agent`]
      });
    } else {
      baseFiles.unshift({
        fileName: phpPath,
        fileUrls: [`${baseUrl}/v1`, `${backupUrl}/v1`]
      });
    }
  }

  return baseFiles;
}

// 获取固定隧道json
function argoType() {
  if (DIRECT_WS) {
    console.log('[direct] DIRECT_WS mode: skipping tunnel config (no cloudflared)');
    return;
  }
  if (HOSTINGER_DIRECT) {
    console.log('[hostinger-direct] HOSTINGER_DIRECT mode: skipping tunnel config (no cloudflared)');
    return;
  }
  if (!ARGO_AUTH || !ARGO_DOMAIN) {
    console.log("ARGO_DOMAIN or ARGO_AUTH is empty, use quick tunnels");
    return;
  }

  if (ARGO_AUTH.includes('TunnelSecret')) {
    fs.writeFileSync(path.join(FILE_PATH, 'tunnel.json'), ARGO_AUTH);
    // HOSTINGER_MODE: 用 JSON 解析取 TunnelID (split('"')[11] 对字段顺序敏感), 凭据路径用绝对路径避免 CWD 歧义
    let tunnelId = ARGO_AUTH.split('"')[11];
    if (HOSTINGER_MODE) {
      try { tunnelId = JSON.parse(ARGO_AUTH).TunnelID || tunnelId; } catch (e) { /* 回退 split 结果 */ }
    }
    const credentialsFile = HOSTINGER_MODE ? path.resolve(FILE_PATH, 'tunnel.json') : path.join(FILE_PATH, 'tunnel.json');
    // HOSTINGER_MODE: ingress 按 path 路由, 绕开 xray fallback 首包窥探 (cloudflared
    // 请求在 fallback 入站一律 EOF); WS 路径直达协议 socket, 其余路径 (/sub 等)
    // 到 Node HTTP 的 UDS 监听。
    // 第五轮: 边缘协议必须走 QUIC (auto 优先 QUIC, 失败回退 http2)。源码级根因
    // (cloudflared master 73fc76df): http2 边缘下 handleMissingRequestParts 只给
    // TypeHTTP 请求填 URL.Host, TypeWebsocket 不填; unixSocketPath.RoundTrip 只改
    // Scheme 不填 URL.Host (httpHostHeader 对 unix 源站是 no-op, start() 根本不读),
    // Go http.Transport 对 URL.Host 为空的请求直接报 "http: no Host in request
    // URL" —— WS 升级在 cloudflared 内部就失败, 根本到不了源站。QUIC 路径
    // buildHTTPRequest 用边缘给的绝对 URL dest 建请求, URL.Host 有值, 故 WS 可通。
    const tunnelYaml = HOSTINGER_MODE ? `
  tunnel: ${tunnelId}
  credentials-file: ${credentialsFile}
  protocol: auto

  ingress:
    - hostname: ${ARGO_DOMAIN}
      path: /vless-argo
      service: unix:${VLESS_WS_SOCK}
    - hostname: ${ARGO_DOMAIN}
      path: /vmess-argo
      service: unix:${VMESS_WS_SOCK}
    - hostname: ${ARGO_DOMAIN}
      path: /trojan-argo
      service: unix:${TROJAN_WS_SOCK}
    - hostname: ${ARGO_DOMAIN}
      service: unix:${NODE_SOCK}
    - service: http_status:404
  ` : `
  tunnel: ${tunnelId}
  credentials-file: ${credentialsFile}
  protocol: http2

  ingress:
    - hostname: ${ARGO_DOMAIN}
      service: http://localhost:${ARGO_PORT}
      originRequest:
        noTLSVerify: true
    - service: http_status:404
  `;
    fs.writeFileSync(path.join(FILE_PATH, 'tunnel.yml'), tunnelYaml);
    if (HOSTINGER_MODE) alwaysLog(`[hostinger] named tunnel ingress: ${ARGO_DOMAIN} /vless-argo -> unix:${VLESS_WS_SOCK}, /vmess-argo -> unix:${VMESS_WS_SOCK}, /trojan-argo -> unix:${TROJAN_WS_SOCK}, default -> unix:${NODE_SOCK} (tunnel ${tunnelId}, edge protocol auto: QUIC required for WS over unix origin, http2 fallback keeps /sub only)`);
  } else {
    console.log(`Using token connect to tunnel, please set ${ARGO_PORT} in clouudflare`);
  }
}

async function waitForQuickTunnelLog(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(bootLogPath)) {
        const content = fs.readFileSync(bootLogPath, 'utf-8');
        if (/trycloudflare\.com/.test(content)) return content;
      }
    } catch (error) {
      // 日志文件可能仍在创建中
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return '';
}

// DIRECT_WS: 当前生效的直连域名 (DIRECT_DOMAIN 优先; 未设时从入站 Host 头学习后填入)
let directDomain = DIRECT_DOMAIN;
let directLinksGenerated = false;
async function ensureDirectLinks(host) {
  if (!DIRECT_WS) return;
  const domain = (DIRECT_DOMAIN || host || '').trim();
  if (!domain) return;
  if (directLinksGenerated && domain === directDomain) return;
  directDomain = domain;
  directLinksGenerated = true;
  alwaysLog(`[direct] generating sub for direct domain: ${domain}${DIRECT_DOMAIN ? '' : ' (learned from Host header; set DIRECT_DOMAIN explicitly to pin it)'}`);
  await generateLinks(domain);
}

// HOSTINGER_DIRECT: 当前生效的站点域名 (HOSTINGER_SITE_DOMAIN 优先; 未设时从入站 Host 头学习)
let hostingerDirectDomain = HOSTINGER_SITE_DOMAIN;
let hostingerDirectLinksGenerated = false;
async function ensureHostingerDirectLinks(host) {
  if (!HOSTINGER_DIRECT) return;
  const domain = (HOSTINGER_SITE_DOMAIN || host || '').trim();
  if (!domain) return;
  if (hostingerDirectLinksGenerated && domain === hostingerDirectDomain) return;
  hostingerDirectDomain = domain;
  hostingerDirectLinksGenerated = true;
  alwaysLog(`[hostinger-direct] generating sub for site domain: ${domain}${HOSTINGER_SITE_DOMAIN ? '' : ' (learned from Host header; set HOSTINGER_SITE_DOMAIN explicitly to pin it)'}`);
  await generateLinks(domain);
}

// 获取临时隧道domain
async function extractDomains() {
  let argoDomain;

  if (DIRECT_WS) {
    // 无隧道: 域名即平台公网域名; DIRECT_DOMAIN 未设时等首个入站请求带来 Host 头再生成
    if (DIRECT_DOMAIN) {
      await ensureDirectLinks(DIRECT_DOMAIN);
    } else {
      alwaysLog('[direct] DIRECT_DOMAIN not set; sub will be generated from the first inbound Host header (set DIRECT_DOMAIN explicitly to pin it)');
    }
    return;
  }

  if (HOSTINGER_DIRECT) {
    // 无隧道: 域名即 Hostinger 站点域名; HOSTINGER_SITE_DOMAIN 未设时等首个入站请求带来 Host 头再生成
    if (HOSTINGER_SITE_DOMAIN) {
      await ensureHostingerDirectLinks(HOSTINGER_SITE_DOMAIN);
    } else {
      alwaysLog('[hostinger-direct] HOSTINGER_SITE_DOMAIN not set; sub will be generated from the first inbound Host header (set HOSTINGER_SITE_DOMAIN explicitly to pin it)');
    }
    return;
  }

  if (ARGO_AUTH && ARGO_DOMAIN) {
    argoDomain = ARGO_DOMAIN;
    currentArgoDomain = argoDomain;
    console.log('ARGO_DOMAIN:', argoDomain);
    await generateLinks(argoDomain);
  } else {
    try {
      const fileContent = await waitForQuickTunnelLog();
      const lines = fileContent.split('\n');
      const argoDomains = [];
      lines.forEach((line) => {
        const domainMatch = line.match(/https?:\/\/([^ ]*trycloudflare\.com)\/?/);
        if (domainMatch) {
          const domain = domainMatch[1];
          argoDomains.push(domain);
        }
      });

      if (argoDomains.length > 0) {
        argoDomain = argoDomains[0];
        currentArgoDomain = argoDomain;
        console.log('ArgoDomain:', argoDomain);
        await generateLinks(argoDomain);
      } else {
        console.log('ArgoDomain not found, re-running bot to obtain ArgoDomain');
        fs.rmSync(path.join(FILE_PATH, 'boot.log'), { force: true });
        async function killBotProcess() {
          try {
            if (process.platform === 'win32') {
              await exec(`taskkill /f /im ${botName}.exe > nul 2>&1`);
            } else {
              await exec(`pkill -f "[${botName.charAt(0)}]${botName.substring(1)}" > /dev/null 2>&1`);
            }
          } catch (error) {
            // 忽略输出
          }
        }
        killBotProcess();
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const args = buildCloudflaredArgs();
        try {
          await exec(`nohup "${path.resolve(botPath)}" ${args} >/dev/null 2>&1 &`);
          console.log(`${botName} is running`);
          await new Promise((resolve) => setTimeout(resolve, 6000));
          await extractDomains();
        } catch (error) {
          console.error(`Error executing command: ${error}`);
        }
      }
    } catch (error) {
      console.error('Error reading boot.log:', error);
    }
  }
}

// 获取isp信息
async function getMetaInfo() {
  try {
    const response1 = await axios.get('https://api.ip.sb/geoip', { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 3000 });
    if (response1.data && response1.data.country_code && response1.data.isp) {
      return `${response1.data.country_code}-${response1.data.isp}`.replace(/\s+/g, '_');
    }
  } catch (error) {
    try {
      const response2 = await axios.get('http://ip-api.com/json', { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 3000 });
      if (response2.data && response2.data.status === 'success' && response2.data.countryCode && response2.data.org) {
        return `${response2.data.countryCode}-${response2.data.org}`.replace(/\s+/g, '_');
      }
    } catch (error) {
      // console.error('Backup API also failed');
    }
  }
  return 'Unknown';
}

// 获取服务器公网IP
async function getServerIP() {
  let serverIP = '';
  try {
    const ipv4Response = await axios.get('http://ipv4.ip.sb', { timeout: 3000 });
    serverIP = ipv4Response.data.trim();
  } catch (err) {
    try {
      serverIP = execSync('curl -sm 3 ipv4.ip.sb').toString().trim();
    } catch (curlErr) {
      try {
        const ipv6Response = await axios.get('http://ipv6.ip.sb', { timeout: 3000 });
        serverIP = `[${ipv6Response.data.trim()}]`;
      } catch (ipv6AxiosErr) {
        try {
          serverIP = `[${execSync('curl -sm 3 ipv6.ip.sb').toString().trim()}]`;
        } catch (ipv6CurlErr) {
          console.error('Failed to get IP address:', ipv6CurlErr.message);
        }
      }
    }
  }
  return serverIP;
}

// 生成 list 和 sub 信息
async function generateLinks(argoDomain) {
  const ISP = await getMetaInfo();
  const nodeName = NAME ? `${NAME}-${ISP}` : ISP;
  const SERVER_IP = await getServerIP();

  return new Promise((resolve) => {
    setTimeout(() => {
      // DIRECT_WS / HOSTINGER_DIRECT: 节点直连平台公网域名 443 (平台反代终止 TLS 后把
      // WS 升级转给 Node), address/sni/host 均为该域名 (argoDomain 入参即该域名),
      // 不经 CFIP 优选
      const directStyle = DIRECT_WS || HOSTINGER_DIRECT;
      const nodeAddr = directStyle ? argoDomain : CFIP;
      const nodePort = directStyle ? 443 : CFPORT;
      // 第七轮: Hostinger 前置代理对 Sec-WebSocket-Protocol 早期数据头处理有问题
      // (2026-12-22 实测: 带 ?ed=2560 连通但无流量, 去掉 ed 立即通, 单流 1.94 MB/s),
      // 故 HOSTINGER_DIRECT 订阅 path 不带 ed; 其余模式 (默认/HOSTINGER_MODE/DIRECT_WS) 不变
      const edSuffix = HOSTINGER_DIRECT ? '' : '?ed=2560';
      const edSuffixEncoded = HOSTINGER_DIRECT ? '' : '%3Fed%3D2560';
      const VMESS = { v: '2', ps: `${nodeName}`, add: nodeAddr, port: nodePort, id: UUID, aid: '0', scy: 'auto', net: 'ws', type: 'none', host: argoDomain, path: `/vmess-argo${edSuffix}`, tls: 'tls', sni: argoDomain, alpn: '', fp: 'firefox' };
      let subTxt = `
vless://${UUID}@${nodeAddr}:${nodePort}?encryption=none&security=tls&sni=${argoDomain}&fp=firefox&type=ws&host=${argoDomain}&path=%2Fvless-argo${edSuffixEncoded}#${nodeName}

vmess://${Buffer.from(JSON.stringify(VMESS)).toString('base64')}

trojan://${UUID}@${nodeAddr}:${nodePort}?security=tls&sni=${argoDomain}&fp=firefox&type=ws&host=${argoDomain}&path=%2Ftrojan-argo${edSuffixEncoded}#${nodeName}
    `;

      // HY2_PORT是有效端口号时生成hysteria2节点
      if (isValidPort(HY2_PORT)) {
        const fingerprint = getCertificateFingerprint(certPath);
        const fingerprintParam = fingerprint ? `&pinSHA256=${encodeURIComponent(fingerprint)}` : '';
        const hysteriaNode = `\nhysteria2://${UUID}@${SERVER_IP}:${HY2_PORT}/?sni=www.bing.com&insecure=0&alpn=h3&obfs=none${fingerprintParam}#${nodeName}`;
        subTxt += hysteriaNode;
      }

      // REALITY_PORT是有效端口号时生成reality节点
      if (isValidPort(REALITY_PORT)) {
        const vlessNode = `\nvless://${UUID}@${SERVER_IP}:${REALITY_PORT}?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.iij.ad.jp&fp=firefox&pbk=${publicKey}&type=tcp&headerType=none#${nodeName}`;
        subTxt += vlessNode;
      }

      // S5_PORT是有效端口号时生成socks5节点
      if (isValidPort(S5_PORT)) {
        const S5_AUTH = Buffer.from(`${UUID.substring(0, 8)}:${UUID.slice(-12)}`).toString('base64');
        const s5Node = `\nsocks://${S5_AUTH}@${SERVER_IP}:${S5_PORT}#${nodeName}`;
        subTxt += s5Node;
      }

      console.log(Buffer.from(subTxt).toString('base64'));
      fs.writeFileSync(subPath, Buffer.from(subTxt).toString('base64'));
      fs.writeFileSync(listPath, subTxt, 'utf8');
      console.log(`${FILE_PATH}/sub.txt saved successfully`);
      // 将订阅内容保存到全局变量，供 http 服务器使用
      subContent = Buffer.from(subTxt).toString('base64');
      uploadNodes();
      resolve(subTxt);
    }, 2000);
  });
}

// 自动上传节点或订阅
async function uploadNodes() {
  if (UPLOAD_URL && PROJECT_URL) {
    const subscriptionUrl = `${PROJECT_URL}/${SUB_PATH}`;
    const jsonData = {
      subscription: [subscriptionUrl]
    };
    try {
      const response = await axios.post(`${UPLOAD_URL}/api/add-subscriptions`, jsonData, {
        headers: {
          'Content-Type': 'application/json'
        }
      });

      if (response && response.status === 200) {
        console.log('Subscription uploaded successfully');
        return response;
      } else {
        return null;
      }
    } catch (error) {
      if (error.response) {
        if (error.response.status === 400) {
          // console.error('Subscription already exists');
        }
      }
    }
  } else if (UPLOAD_URL) {
    if (!fs.existsSync(listPath)) return;
    const content = fs.readFileSync(listPath, 'utf-8');
    const nodes = content.split('\n').filter(line => /(vless|vmess|trojan|hysteria2|socks):\/\//.test(line));

    if (nodes.length === 0) return;

    const jsonData = JSON.stringify({ nodes });

    try {
      const response = await axios.post(`${UPLOAD_URL}/api/add-nodes`, jsonData, {
        headers: { 'Content-Type': 'application/json' }
      });
      if (response && response.status === 200) {
        console.log('Nodes uploaded successfully');
        return response;
      } else {
        return null;
      }
    } catch (error) {
      return null;
    }
  } else {
    // console.log('Skipping upload nodes');
    return;
  }
}

// 90s后删除相关文件
function cleanFiles() {
  setTimeout(() => {
    // HOSTINGER_MODE 下保留 boot.log: shim 看门狗靠它跟踪隧道域名变化并触发订阅重生成
    const filesToDelete = HOSTINGER_MODE ? [configPath, listPath, certPath, keyPath] : [bootLogPath, configPath, listPath, certPath, keyPath]; // keep running web/bot binaries so the tunnel stays up

    if (NEZHA_PORT) {
      filesToDelete.push(npmPath);
    } else if (NEZHA_SERVER && NEZHA_KEY) {
      filesToDelete.push(phpPath);
    }

    if (process.platform === 'win32') {
      exec(`del /f /q ${filesToDelete.join(' ')} > nul 2>&1`, (error) => {
        console.clear();
        alwaysLog('App is running');
        console.log('Thank you for using this script, enjoy!');
      });
    } else {
      exec(`rm -rf ${filesToDelete.join(' ')} >/dev/null 2>&1`, (error) => {
        console.clear();
        alwaysLog('App is running');
        console.log('Thank you for using this script, enjoy!');
      });
    }
  }, 90000);
}
cleanFiles();

// Telegram 推送节点
async function sendTelegram() {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('TG variables is empty, Skipping push nodes to TG');
    return;
  }
  try {
    const message = fs.readFileSync(subPath, 'utf8');
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
    const escapedName = NAME.replace(/[_*\[\]()~`>#+=|{}.!-]/g, '\\$&');
    const params = {
      chat_id: CHAT_ID,
      text: `**${escapedName}节点推送**\n\`\`\`${message}\`\`\``,
      parse_mode: 'MarkdownV2'
    };
    await axios.post(url, null, { params });
    console.log('Telegram message sent successfully');
  } catch (error) {
    console.error('Failed to send Telegram message:', error.message);
  }
}

// 自动访问项目URL
async function AddVisitTask() {
  if (!AUTO_ACCESS || !PROJECT_URL) {
    console.log("Skipping adding automatic access task");
    return;
  }

  try {
    const response = await axios.post('https://oooo.serv00.net/add-url', {
      url: PROJECT_URL
    }, {
      headers: {
        'Content-Type': 'application/json'
      }
    });
    console.log(`automatic access task added successfully`);
    return response;
  } catch (error) {
    console.error(`Add automatic access task faild: ${error.message}`);
    return null;
  }
}

// 主运行逻辑
async function startserver() {
  try {
    cleanupOldFiles();
    argoType();
    deleteNodes();

    // 生成 Reality 密钥对 (仅当 REALITY_PORT 开启才生成)
    if (isValidPort(REALITY_PORT)) {
      generateOrLoadKeyPair();
    }

    // 生成 TLS 证书 (用于 Hysteria2)
    if (isValidPort(HY2_PORT)) {
      ensureTlsCertificates(certPath, keyPath);
    }

    await generateConfig();
    await downloadFilesAndRun();
    await extractDomains();
    await sendTelegram();
    await AddVisitTask();
  } catch (error) {
    console.error('Error in startserver:', error);
  }
}
startserver().catch(error => {
  console.error('Unhandled error in startserver:', error);
});

// 创建 http 服务器
/* 2026-12-07: Prisma Compute (Bun spark) stops setInterval timers after startup, so the shim watchdog's 30s loop may never fire. Hook the same health check into HTTP request handling: fire-and-forget on every request (throttled to once per 30s inside shim.js), never delays the response. */ function triggerRequestDrivenTunnelCheck() { try { const fn = (exec && typeof exec.requestDrivenTunnelCheck === 'function') ? exec.requestDrivenTunnelCheck : (typeof globalThis.__requestDrivenTunnelCheck === 'function' ? globalThis.__requestDrivenTunnelCheck : null); if (fn) fn(); } catch (e) {} } const requestHandler = async (req, res) => { triggerRequestDrivenTunnelCheck();
  // HOSTINGER_MODE 自保活: 记录最近一次外部请求的 Host, 保活时用它发真实入站请求
  if (HOSTINGER_MODE) { try { const h = String(req.headers.host || '').split(':')[0]; if (h && h !== '127.0.0.1' && h !== 'localhost') lastExternalHost = h; } catch (e) {} }
  // DIRECT_WS: DIRECT_DOMAIN 未设时从入站 Host 头学习直连域名并生成订阅 (fire-and-forget, 不阻塞响应)
  if (DIRECT_WS && !DIRECT_DOMAIN) { try { const h = String(req.headers.host || '').split(':')[0]; if (h) ensureDirectLinks(h).catch(() => {}); } catch (e) {} }
  // HOSTINGER_DIRECT: HOSTINGER_SITE_DOMAIN 未设时从入站 Host 头学习站点域名并生成订阅 (fire-and-forget, 不阻塞响应)
  if (HOSTINGER_DIRECT && !HOSTINGER_SITE_DOMAIN) { try { const h = String(req.headers.host || '').split(':')[0]; if (h && h !== '127.0.0.1' && h !== 'localhost') ensureHostingerDirectLinks(h).catch(() => {}); } catch (e) {} }
  const urlPath = req.url.split('?')[0];

  // 订阅路由
  if (urlPath === `/${SUB_PATH}`) {
    if (subContent) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(subContent);
    } else {
      try {
        const fileContent = fs.readFileSync(subPath, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(fileContent);
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Subscription content not yet available, please try again later.');
      }
    }
    return;
  }

  // 根路由: /
  if (urlPath === '/') {
    try {
      const filePath = path.join(__dirname, 'index.html');
      const data = await fs.promises.readFile(filePath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end("Hello world!<br><br>You can access /{SUB_PATH}(Default: /sub) to get your nodes!");
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
};
const server = http.createServer(requestHandler);

// DIRECT_WS / HOSTINGER_DIRECT: Node 自身做 WS 入口代理。平台反代 (公网域名 443)
// 终止 TLS 后把 WS 升级请求转给本服务; 这里按路径把升级请求原样转发给 xray:
// DIRECT_WS 转发到 8001 主入站 (xray fallback 按 path 分发到 3002/3003/3004);
// HOSTINGER_DIRECT 按路径直连对应协议的 UDS 入站 (沙箱跨进程 loopback TCP 被隔离,
// xray 只听 unix socket), 路径分发由这里完成, 不再经过 xray fallback 首包窥探。
// 双向 pipe 原始字节流。用 rawHeaders 重建请求行与头, 保证
// Sec-WebSocket-Protocol 早期数据 (ed=2560) 与 Sec-WebSocket-Key 等头逐字透传。
// 非三条协议路径的 upgrade 一律 400 拒绝。
const DIRECT_WS_PATHS = ['/vless-argo', '/vmess-argo', '/trojan-argo'];
const HOSTINGER_DIRECT_SOCK_BY_PATH = { '/vless-argo': VLESS_WS_SOCK, '/vmess-argo': VMESS_WS_SOCK, '/trojan-argo': TROJAN_WS_SOCK };
if (DIRECT_WS || HOSTINGER_DIRECT) {
  const net = require('net');
  const xrayPort = Number(ARGO_PORT) || 8001;
  server.on('upgrade', (req, socket, head) => {
    triggerRequestDrivenTunnelCheck();
    const urlPath = String(req.url || '').split('?')[0];
    if (!DIRECT_WS_PATHS.includes(urlPath)) {
      try { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch (e) { /* 忽略 */ }
      try { socket.destroy(); } catch (e) { /* 忽略 */ }
      return;
    }
    const upstream = HOSTINGER_DIRECT
      ? net.connect({ path: HOSTINGER_DIRECT_SOCK_BY_PATH[urlPath] })
      : net.connect({ host: '127.0.0.1', port: xrayPort });
    let upstreamReady = false;
    const killBoth = () => { try { socket.destroy(); } catch (e) { /* 忽略 */ } try { upstream.destroy(); } catch (e) { /* 忽略 */ } };
    upstream.setTimeout(5000, () => { if (!upstreamReady) killBoth(); });
    upstream.once('error', killBoth);
    socket.once('error', killBoth);
    socket.once('close', () => { try { upstream.destroy(); } catch (e) { /* 忽略 */ } });
    upstream.once('close', () => { try { socket.destroy(); } catch (e) { /* 忽略 */ } });
    upstream.once('connect', () => {
      upstreamReady = true;
      upstream.setTimeout(0);
      try {
        let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
        for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
        raw += '\r\n';
        upstream.write(raw);
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      } catch (e) { killBoth(); }
    });
  });
  if (HOSTINGER_DIRECT) {
    alwaysLog(`[hostinger-direct] ws proxy on ${DIRECT_WS_PATHS.join(',')} -> unix sockets (${VLESS_WS_SOCK}, ${VMESS_WS_SOCK}, ${TROJAN_WS_SOCK}), domain=${HOSTINGER_SITE_DOMAIN || '(from Host header)'}`);
  } else {
    alwaysLog(`[direct] DIRECT_WS mode: ws proxy on ${DIRECT_WS_PATHS.join(',')} -> 127.0.0.1:${xrayPort}, domain=${DIRECT_DOMAIN || '(from Host header)'}`);
  }
}

server.listen(PORT, () => alwaysLog(`http server is running on ${PORT}!`));

// HOSTINGER_MODE: Node HTTP 服务额外监听 Unix socket, 供 cloudflared ingress 默认
// 规则把非 WS 路径 (/sub 等) 送进来 (沙箱跨进程 loopback TCP 被隔离, cloudflared
// 拨不了 127.0.0.1:3000)。cloudflared 的 unix 源站请求形态未定版 (HTTP/1.1 或
// h2c 均有可能), 故按首字节分发: HTTP/2 前言 "PRI * HTTP/2.0" 交 http2 服务器
// (allowHTTP1 兼容), 其余交 HTTP/1.1 服务器; 两者共用同一 requestHandler。
// TCP 3000 监听保留 (平台代理与直连 /sub 依赖它)。
if (USE_HOSTINGER_XRAY) {
  try {
    const net = require('net');
    const http2 = require('http2');
    const h2Server = http2.createServer({ allowHTTP1: true });
    h2Server.on('request', requestHandler);
    h2Server.on('error', (e) => alwaysLog(`[hostinger] http2 uds server error: ${e && e.message}`));
    try { fs.rmSync(NODE_SOCK, { force: true }); } catch (e) { /* 忽略 */ }
    const udsServer = net.createServer((socket) => {
      // 暂停态 peek 首字节再分发; 不能 resume(): http2 session 靠 readable 驱动,
      // resume 会让首包在 session 挂载前被流走 (实测 Received bad client magic)。
      socket.pause();
      socket.once('readable', () => {
        const chunk = socket.read();
        if (!chunk) { try { socket.destroy(); } catch (e) { /* 忽略 */ } return; }
        const isH2 = chunk.slice(0, 14).toString('latin1') === 'PRI * HTTP/2.0';
        try { socket.unshift(chunk); } catch (e) { /* 忽略 */ }
        (isH2 ? h2Server : server).emit('connection', socket);
      });
      socket.on('error', () => { /* 忽略单连接错误 */ });
    });
    udsServer.on('error', (e) => alwaysLog(`[hostinger] http uds listen failed: ${e && e.message}`));
    udsServer.listen(NODE_SOCK, () => alwaysLog(`[hostinger] http uds listening on ${NODE_SOCK} (h1+h2)`));
  } catch (e) {
    alwaysLog(`[hostinger] http uds setup failed: ${e && e.message}`);
  }
}

// HOSTINGER_MODE 自保活: lsnode 在 300 秒无入站请求时退出进程 (隧道流量走 xray 不算 Node 请求),
// 每约 120 秒给自身 HTTP 服务发一次请求防空闲退出。优先同进程 loopback (不经沙箱跨进程隔离,
// 且 lsnode 统计的是本进程 HTTP 服务收到的请求); 若已知站点外部域名, 额外经公网域名请求一次,
// 保证请求以真实入站形态到达。保活失败只节流打一行日志, 不崩溃不刷屏。
let lastExternalHost = HOSTINGER_SITE_DOMAIN;
let keepAliveFailures = 0;
function hostingerKeepAlive() {
  // 已学到外部域名时只走公网请求: Hostinger 上同进程 loopback 自请求也被拒 (ECONNREFUSED),
  // loopback 尝试只会产生无意义失败日志; 未学到外部域名时保留 loopback 尝试兜底。
  const targets = lastExternalHost ? [`https://${lastExternalHost}/${SUB_PATH}`] : [`http://127.0.0.1:${PORT}/${SUB_PATH}`];
  targets.forEach((target) => {
    try {
      const lib = target.startsWith('https:') ? require('https') : http;
      const req = lib.get(target, { timeout: 8000, headers: { 'User-Agent': 'nodejs-argo-keepalive' } }, (res) => {
        res.resume();
        if (keepAliveFailures > 0) { alwaysLog(`[hostinger] keepalive ok (${target} -> ${res.statusCode})`); keepAliveFailures = 0; }
      });
      req.on('timeout', () => { try { req.destroy(); } catch (e) {} });
      req.on('error', (e) => {
        keepAliveFailures += 1;
        if (keepAliveFailures === 1 || keepAliveFailures % 10 === 0) alwaysLog(`[hostinger] keepalive failed x${keepAliveFailures} (${target}: ${e && e.code ? e.code : 'error'})`);
      });
    } catch (e) { /* 保活失败不影响主流程 */ }
  });
}
if (HOSTINGER_MODE) {
  setInterval(hostingerKeepAlive, 120000);
  alwaysLog('[hostinger] self-keepalive every 120s enabled (lsnode idle-exit guard)');
}
