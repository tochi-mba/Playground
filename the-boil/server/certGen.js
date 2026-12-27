import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CERT_DIR = path.resolve(__dirname, '../certs');

// ---------------------------------------------------------------------------
// Minimal zero-dependency ASN.1 DER encoder for X.509v3 self-signed LAN certs
// Works on Windows, macOS, and Linux out of the box (no external openssl CLI!).
// ---------------------------------------------------------------------------

function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

const derSeq = (items) => derTag(0x30, items);
const derSet = (items) => derTag(0x31, items);

function derInt(val) {
  let buf;
  if (Buffer.isBuffer(val)) {
    buf = val;
  } else {
    let hex = BigInt(val).toString(16);
    if (hex.length % 2) hex = '0' + hex;
    buf = Buffer.from(hex, 'hex');
  }
  // Strip leading 0x00 bytes except last, prepend 0x00 if MSB is set (unsigned positive int)
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0) i++;
  buf = buf.subarray(i);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
  return derTag(0x02, buf);
}

function derBitString(buf) {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf) {
  return derTag(0x04, buf);
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const stack = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      stack.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...stack);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8(str) {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const s =
    String(date.getUTCFullYear() % 100).padStart(2, '0') +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derTag(0x17, Buffer.from(s, 'ascii'));
}

function derContext(num, content, constructed = true) {
  return derTag((constructed ? 0xa0 : 0x80) | num, content);
}

function ipv4ToBytes(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return Buffer.from(parts);
}

function toPem(label, derBuf) {
  const b64 = derBuf.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

function generateSelfSignedCertPem({ commonName = 'THE BOIL LAN Server', dnsNames = [], ips = [], days = 365 }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + days * 86_400_000);

  // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
  const sigAlg = derSeq([derOid('1.2.840.113549.1.1.11'), derNull()]);
  // CN = commonName (OID 2.5.4.3)
  const name = derSeq([derSet([derSeq([derOid('2.5.4.3'), derUtf8(commonName)])])]);

  // SubjectAltName entries (dNSName = [2], iPAddress = [7])
  const sanEntries = [];
  for (const d of dnsNames) {
    sanEntries.push(derContext(2, Buffer.from(d, 'ascii'), false));
  }
  for (const ip of ips) {
    const b = ipv4ToBytes(ip);
    if (b) sanEntries.push(derContext(7, b, false));
  }

  // Extensions: BasicConstraints (CA:FALSE), KeyUsage (digitalSignature | keyEncipherment),
  // ExtendedKeyUsage (serverAuth), SubjectAltName
  const extensions = derSeq([
    // basicConstraints (2.5.29.19)
    derSeq([derOid('2.5.29.19'), derOctetString(derSeq([]))]),
    // keyUsage (2.5.29.15) -> bit 0 (digitalSignature) + bit 2 (keyEncipherment) = 0xa0, 5 unused bits
    derSeq([derOid('2.5.29.15'), derOctetString(derTag(0x03, Buffer.from([0x05, 0xa0])))]),
    // extKeyUsage (2.5.29.37) -> id-kp-serverAuth (1.3.6.1.5.5.7.3.1)
    derSeq([derOid('2.5.29.37'), derOctetString(derSeq([derOid('1.3.6.1.5.5.7.3.1')]))]),
    // subjectAltName (2.5.29.17)
    derSeq([derOid('2.5.29.17'), derOctetString(derSeq(sanEntries))]),
  ]);

  const tbs = derSeq([
    derContext(0, derInt(2)), // v3 (0-indexed = 2)
    derInt(serial),
    sigAlg,
    name,
    derSeq([derUtcTime(notBefore), derUtcTime(notAfter)]),
    name,
    publicKey, // SPKI DER already wrapped as SEQUENCE
    derContext(3, extensions),
  ]);

  const signature = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq([tbs, sigAlg, derBitString(signature)]);

  return {
    keyPem: privateKey,
    certPem: toPem('CERTIFICATE', certDer),
  };
}

function isCertStillValid(certPem) {
  try {
    const x509 = new crypto.X509Certificate(certPem);
    const expiry = Date.parse(x509.validTo);
    // Require at least 7 days of remaining validity
    return Number.isFinite(expiry) && expiry - Date.now() > 7 * 86_400_000;
  } catch {
    return false;
  }
}

/**
 * Generates or reuses a local self-signed X.509v3 HTTPS certificate covering localhost, 127.0.0.1,
 * and detected LAN IPv4 addresses using built-in Node crypto (zero external openssl dependency!).
 */
export function ensureLanCertificates(lanIps = [], certDir = DEFAULT_CERT_DIR) {
  try {
    fs.mkdirSync(certDir, { recursive: true });
    const certPath = path.join(certDir, 'cert.pem');
    const keyPath = path.join(certDir, 'key.pem');
    const ipMetaPath = path.join(certDir, 'ips.json');

    const uniqueIps = Array.from(new Set(['127.0.0.1', ...lanIps.filter((ip) => ipv4ToBytes(String(ip || '')))]));
    const metaKey = uniqueIps.slice().sort().join(',');

    if (fs.existsSync(certPath) && fs.existsSync(keyPath) && fs.existsSync(ipMetaPath)) {
      const saved = JSON.parse(fs.readFileSync(ipMetaPath, 'utf8'));
      const cachedCert = fs.readFileSync(certPath);
      if (saved.ips === metaKey && isCertStillValid(cachedCert)) {
        return {
          key: fs.readFileSync(keyPath),
          cert: cachedCert,
          certPath,
        };
      }
    }

    const { keyPem, certPem } = generateSelfSignedCertPem({
      commonName: 'THE BOIL LAN Server',
      dnsNames: ['localhost', 'theboil.local'],
      ips: uniqueIps,
      days: 365,
    });

    // Self-verify generated X.509v3 certificate via Node's OpenSSL parser
    const parsed = new crypto.X509Certificate(certPem);
    if (!parsed.subject.includes('THE BOIL')) {
      throw new Error('Generated certificate failed subject verification');
    }

    fs.writeFileSync(keyPath, keyPem, 'utf8');
    fs.writeFileSync(certPath, certPem, 'utf8');
    fs.writeFileSync(ipMetaPath, JSON.stringify({ ips: metaKey, generatedAt: Date.now() }), 'utf8');

    // Remove legacy orphaned openssl.cnf if present
    const legacyCfg = path.join(certDir, 'openssl.cnf');
    if (fs.existsSync(legacyCfg)) {
      try { fs.unlinkSync(legacyCfg); } catch { /* ignore */ }
    }

    return {
      key: Buffer.from(keyPem, 'utf8'),
      cert: Buffer.from(certPem, 'utf8'),
      certPath,
    };
  } catch (err) {
    console.warn('[certGen] Could not generate local HTTPS cert (falling back to HTTP only):', err.message);
    return null;
  }
}
