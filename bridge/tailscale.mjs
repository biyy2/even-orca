// Tailscale の接続先情報を実行時に取得する(機器固有の値はソースに置かない)。
// tailscale CLI は読み取り専用のコマンド(ip / status / serve status)だけ呼ぶ。serve の設定は変更しない。
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { which, isWin } from './platform.mjs';

export function tailscaleBin() {
  if (process.env.TAILSCALE_BIN) return process.env.TAILSCALE_BIN;
  const extra = isWin
    ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale'), join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Tailscale')]
    : ['/Applications/Tailscale.app/Contents/MacOS', '/usr/local/bin'];
  return which(isWin ? 'tailscale.exe' : 'tailscale', extra) || which('tailscale', extra);
}

function ts(args) {
  const bin = tailscaleBin();
  if (!bin) return null;
  try {
    return execFileSync(bin, args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch {
    return null;
  }
}

const jsonOf = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// 100.64.0.0/10(Tailscale の CGNAT 帯)か
export const isTailscaleV4 = (ip) => {
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(ip || '');
  return !!m && Number(m[1]) === 100 && Number(m[2]) >= 64 && Number(m[2]) <= 127;
};

export function tailscaleIPv4() {
  if (process.env.EHO_TAILSCALE_IP) return process.env.EHO_TAILSCALE_IP;
  const out = ts(['ip', '-4']);
  return out?.split(/\r?\n/).map((s) => s.trim()).find(isTailscaleV4) || null;
}

// MagicDNS 名(末尾のドットなし)
export function magicDnsName() {
  if (process.env.EHO_DNS_NAME) return process.env.EHO_DNS_NAME;
  const st = jsonOf(ts(['status', '--json']) || '');
  return st?.Self?.DNSName?.replace(/\.$/, '') || null;
}

// `tailscale serve` が既にこのブリッジ(ポート)へ転送していれば、その HTTPS URL を返す
export function serveUrlFor(port) {
  if (process.env.EHO_HTTPS_URL) return process.env.EHO_HTTPS_URL.replace(/\/+$/, '');
  const cfg = jsonOf(ts(['serve', 'status', '--json']) || '');
  if (!cfg?.Web) return null;
  for (const [hostPort, site] of Object.entries(cfg.Web)) {
    for (const h of Object.values(site.Handlers || {})) {
      const proxy = String(h.Proxy || '');
      if (new RegExp(`^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]|100\\.\\d+\\.\\d+\\.\\d+):${port}(/|$)`).test(proxy)) {
        const [host, p] = hostPort.split(':');
        return p && p !== '443' ? `https://${host}:${p}` : `https://${host}`;
      }
    }
  }
  return null;
}

// アプリに渡す接続先の一覧(優先順)。bases: 直接(HTTP)と serve(HTTPS)
export function connectionInfo(port) {
  const ip = tailscaleIPv4();
  const dns = magicDnsName();
  const https = serveUrlFor(port);
  const bases = [];
  if (https) bases.push(https);
  if (ip) bases.push(`http://${ip}:${port}`);
  return { ip, dns, https, bases, suggestedServe: dns ? { port: 8443, url: `https://${dns}:8443` } : null };
}
