import {
  SecretError,
  decryptSecret,
  encryptSecret,
  keyHint,
  secretConfigured,
} from '../src/lib/ai/secret';

/**
 * The model key is the one credential the agent holds. It is encrypted at
 * rest, and a dump of the table must not hand over a usable key.
 */

const SECRET = 'a'.repeat(48);
const original = process.env.AI_KEY_SECRET;

afterEach(() => {
  if (original === undefined) delete process.env.AI_KEY_SECRET;
  else process.env.AI_KEY_SECRET = original;
});

describe('encryption at rest', () => {
  beforeEach(() => {
    process.env.AI_KEY_SECRET = SECRET;
  });

  it('round-trips a key', () => {
    expect(decryptSecret(encryptSecret('sk-live-1234567890'))).toBe('sk-live-1234567890');
  });

  it('never stores the plain value', () => {
    const stored = encryptSecret('sk-live-1234567890');
    expect(stored).not.toContain('sk-live');
    expect(stored.split('.')).toHaveLength(3);
  });

  it('uses a fresh nonce, so the same key encrypts differently twice', () => {
    expect(encryptSecret('sk-live-1234567890')).not.toBe(encryptSecret('sk-live-1234567890'));
  });

  it('refuses a tampered ciphertext', () => {
    const [iv, tag, ciphertext] = encryptSecret('sk-live-1234567890').split('.');
    const flipped = Buffer.from(ciphertext, 'base64');
    flipped[0] ^= 0xff;
    expect(() => decryptSecret([iv, tag, flipped.toString('base64')].join('.'))).toThrow(
      SecretError
    );
  });

  it('refuses a tampered authentication tag', () => {
    const [iv, tag, ciphertext] = encryptSecret('sk-live-1234567890').split('.');
    const flipped = Buffer.from(tag, 'base64');
    flipped[0] ^= 0xff;
    expect(() => decryptSecret([iv, flipped.toString('base64'), ciphertext].join('.'))).toThrow(
      SecretError
    );
  });

  it('refuses a value that is not in the expected shape', () => {
    expect(() => decryptSecret('not-a-key')).toThrow(SecretError);
  });

  it('refuses to decrypt under a different secret', () => {
    const stored = encryptSecret('sk-live-1234567890');
    process.env.AI_KEY_SECRET = 'b'.repeat(48);
    expect(() => decryptSecret(stored)).toThrow(SecretError);
  });
});

describe('when no secret is configured', () => {
  it('refuses to encrypt rather than store a key in plain text', () => {
    delete process.env.AI_KEY_SECRET;
    expect(() => encryptSecret('sk-live-1234567890')).toThrow(/AI_KEY_SECRET/);
  });

  it('refuses a secret that is too short to be one', () => {
    process.env.AI_KEY_SECRET = 'short';
    expect(() => encryptSecret('sk-live-1234567890')).toThrow(/at least 32/);
  });

  it('reports that it is not configured', () => {
    delete process.env.AI_KEY_SECRET;
    expect(secretConfigured()).toBe(false);
    process.env.AI_KEY_SECRET = SECRET;
    expect(secretConfigured()).toBe(true);
  });
});

describe('keyHint', () => {
  it('shows only the last four characters', () => {
    expect(keyHint('sk-live-1234567890')).toBe('7890');
  });
});
