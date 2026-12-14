import crypto from "node:crypto";

const KEYLEN = 32;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

function b64(buf: Buffer) {
  return buf.toString("base64");
}

function fromB64(value: string) {
  return Buffer.from(value, "base64");
}

function scryptAsync(
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) {
        reject(err);
      } else {
        resolve(derivedKey);
      }
    });
  });
}

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derivedKey = await scryptAsync(pin, salt, KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P
  });

  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${b64(salt)}$${b64(derivedKey)}`;
}

export async function verifyPin(pin: string, hash: string): Promise<boolean> {
  const parts = hash.split("$");
  if (parts.length !== 6) return false;
  const [algo, nStr, rStr, pStr, saltB64, keyB64] = parts;
  if (algo !== "scrypt" || !nStr || !rStr || !pStr || !saltB64 || !keyB64) return false;

  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || N <= 0 || r <= 0 || p <= 0) {
    return false;
  }

  const salt = fromB64(saltB64);
  const expected = fromB64(keyB64);
  if (salt.length === 0 || expected.length === 0) return false;

  try {
    const actual = await scryptAsync(pin, salt, expected.length, { N, r, p });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
