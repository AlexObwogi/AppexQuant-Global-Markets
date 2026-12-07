import crypto from 'crypto';

let ephemeralSigningSecret: string | null = null;

function getSecretKey(envVar: string): string {
  const configured = process.env[envVar];
  if (configured && configured.trim().length >= 32) {
    return configured.trim();
  }
  const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  if (isProduction) {
    throw new Error(
      `[QUANTIS Crypto] Fatal configuration error: ${envVar} must be set and at least 32 characters in production.`
    );
  }
  if (!ephemeralSigningSecret) {
    const seed = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET || process.env.JWT_SECRET;
    if (seed && seed.trim().length >= 16) {
      ephemeralSigningSecret = crypto.createHash('sha256').update(seed.trim()).digest('hex');
    } else {
      ephemeralSigningSecret = crypto.randomBytes(32).toString('hex');
    }
  }
  return ephemeralSigningSecret;
}

export function deriveKey(context: string, length = 32): Buffer {
  const masterSecret = getSecretKey('SESSION_SECRET');
  const salt = Buffer.from('quantis-hkdf-salt-v1');
  const info = Buffer.from(context);
  try {
    return Buffer.from(crypto.hkdfSync('sha256', masterSecret, salt, info, length));
  } catch {
    return crypto.createHash('sha256').update(`${masterSecret}:${context}`).digest();
  }
}

function deriveKeyFromConfiguredTokenKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function getEncryptionKey(): Buffer {
  const explicitTokenKey = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (explicitTokenKey && explicitTokenKey.length >= 32) {
    return deriveKeyFromConfiguredTokenKey(explicitTokenKey);
  }
  return deriveKey('quantis:token-encryption:v1', 32);
}

export function getLegacyEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(getSecretKey('SESSION_SECRET')).digest();
}

export function getHmacKey(): Buffer {
  return deriveKey('quantis:token-hmac:v1', 32);
}

export function encryptSensitive(plaintext: string): string {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `q2:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSensitive(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'q2') {
    throw new Error('Invalid encrypted payload format');
  }
  const iv = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const data = Buffer.from(parts[3], 'hex');

  const candidateKeys: Buffer[] = [getEncryptionKey()];
  const explicitTokenKey = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (explicitTokenKey && explicitTokenKey.length >= 32) {
    try {
      candidateKeys.push(deriveKey('quantis:token-encryption:v1', 32));
    } catch {
      // ignore if SESSION_SECRET unset in unit tests
    }
  }
  try {
    candidateKeys.push(getLegacyEncryptionKey());
  } catch {
    // ignore if SESSION_SECRET unset in unit tests
  }

  let lastErr: unknown;
  for (const key of candidateKeys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Unable to decrypt sensitive payload');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}
