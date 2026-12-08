import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function keyFrom(secret: string, purpose: string) {
  return createHash("sha256").update(`${purpose}\0${secret}`).digest();
}

/** AES-256-GCM with a key derived per purpose from APP_SECRET; output is iv.tag.ciphertext (base64url). */
export function encrypt(secret: string, purpose: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(secret, purpose), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(secret: string, purpose: string, token: string): string | null {
  const [iv, tag, data] = token.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !data || iv.length !== 12 || tag.length !== 16) return null;
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret, purpose), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    // Authentication failure: tampered or encrypted with another APP_SECRET.
    return null;
  }
}
