import crypto from 'node:crypto';

/**
 * The model API key, encrypted at rest.
 *
 * AES-256-GCM with a key derived from `AI_KEY_SECRET`. The stored value is
 * `base64(iv).base64(tag).base64(ciphertext)`, so a dump of the table does not
 * hand over a usable key, and a tampered row fails to decrypt rather than
 * silently producing the wrong key.
 *
 * When `AI_KEY_SECRET` is not set the key cannot be stored or read. That is
 * deliberate: an unencrypted key is worse than no key, so the caller gets a
 * clear error instead.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

export class SecretError extends Error {}

function masterKey(): Buffer {
  const secret = process.env.AI_KEY_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new SecretError(
      'AI_KEY_SECRET must be set to at least 32 characters before an API key can be stored or read'
    );
  }
  // A fixed salt is right here: the secret is high-entropy, and a per-row salt
  // would have to be stored alongside the ciphertext anyway.
  return crypto.scryptSync(secret, 'greenwave-ai-key', 32);
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, masterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join('.');
}

export function decryptSecret(stored: string): string {
  const parts = stored.split('.');
  if (parts.length !== 3) throw new SecretError('stored key is not in the expected format');
  const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64'));
  if (iv.length !== IV_BYTES) throw new SecretError('stored key has an invalid nonce');

  const decipher = crypto.createDecipheriv(ALGORITHM, masterKey(), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretError('stored key could not be decrypted with AI_KEY_SECRET');
  }
}

/** The last four characters, which is all any response ever shows. */
export function keyHint(plain: string): string {
  return plain.slice(-4);
}

export function secretConfigured(): boolean {
  const secret = process.env.AI_KEY_SECRET?.trim();
  return Boolean(secret && secret.length >= 32);
}
