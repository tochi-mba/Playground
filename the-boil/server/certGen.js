import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CERT_DIR = path.resolve(__dirname, '../certs');
const CERT_PATH = path.join(CERT_DIR, 'cert.pem');
const KEY_PATH = path.join(CERT_DIR, 'key.pem');
const IP_META_PATH = path.join(CERT_DIR, 'ips.json');

/**
 * Generates or reuses a local self-signed HTTPS certificate covering localhost, 127.0.0.1,
 * and detected LAN IPv4 addresses so phones on the same Wi-Fi can unlock getUserMedia()
 * microphone & gyroscope APIs over HTTPS.
 */
export function ensureLanCertificates(lanIps = []) {
  try {
    fs.mkdirSync(CERT_DIR, { recursive: true });
    const uniqueIps = Array.from(new Set(['127.0.0.1', ...lanIps.filter(Boolean)]));
    const metaKey = uniqueIps.slice().sort().join(',');

    if (fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH) && fs.existsSync(IP_META_PATH)) {
      const saved = JSON.parse(fs.readFileSync(IP_META_PATH, 'utf8'));
      if (saved.ips === metaKey) {
        return {
          key: fs.readFileSync(KEY_PATH),
          cert: fs.readFileSync(CERT_PATH),
          certPath: CERT_PATH,
        };
      }
    }

    const sanList = [
      'DNS:localhost',
      'DNS:theboil.local',
      ...uniqueIps.map((ip) => `IP:${ip}`),
    ].join(',');

    const opensslCfg = path.join(CERT_DIR, 'openssl.cnf');
    fs.writeFileSync(
      opensslCfg,
      [
        '[req]',
        'default_bits = 2048',
        'prompt = no',
        'default_md = sha256',
        'distinguished_name = dn',
        'x509_extensions = v3_ext',
        '',
        '[dn]',
        'CN = THE BOIL LAN Server',
        '',
        '[v3_ext]',
        'basicConstraints = CA:FALSE',
        'keyUsage = digitalSignature, keyEncipherment',
        'extendedKeyUsage = serverAuth',
        `subjectAltName = ${sanList}`,
      ].join('\n'),
      'utf8'
    );

    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        KEY_PATH,
        '-out',
        CERT_PATH,
        '-days',
        '365',
        '-config',
        opensslCfg,
      ],
      { stdio: 'pipe' }
    );

    fs.writeFileSync(IP_META_PATH, JSON.stringify({ ips: metaKey, generatedAt: Date.now() }), 'utf8');
    return {
      key: fs.readFileSync(KEY_PATH),
      cert: fs.readFileSync(CERT_PATH),
      certPath: CERT_PATH,
    };
  } catch (err) {
    console.warn('[certGen] Could not generate local HTTPS cert (falling back to HTTP only):', err.message);
    return null;
  }
}
