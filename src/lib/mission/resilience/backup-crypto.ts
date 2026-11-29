import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";

/** File layout: "MCBK1" | salt(16) | iv(12) | tag(16) | ciphertext. AES-256-GCM with an scrypt-derived key. */
const magic = Buffer.from("MCBK1");
export const minPassphrase = 12;
export class CryptoError extends Error {}

const derive = (passphrase: string, salt: Buffer) => scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
export const sha256Hex = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const isEncrypted = (bytes: Buffer) => bytes.length > magic.length && bytes.subarray(0, magic.length).equals(magic);

export function encryptBackup(plain: Buffer, passphrase: string): Buffer {
  if (passphrase.length < minPassphrase || passphrase.length > 200) throw new CryptoError("passphrase_length");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([magic, salt, iv, cipher.getAuthTag(), body]);
}
/** Throws CryptoError for a wrong passphrase, tampering or truncation. The two are not distinguished. */
export function decryptBackup(blob: Buffer, passphrase: string): Buffer {
  if (!isEncrypted(blob) || blob.length < magic.length + 16 + 12 + 16) throw new CryptoError("not_encrypted_backup");
  const o = magic.length;
  const salt = blob.subarray(o, o + 16);
  const iv = blob.subarray(o + 16, o + 28);
  const tag = blob.subarray(o + 28, o + 44);
  try {
    const d = createDecipheriv("aes-256-gcm", derive(passphrase, salt), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(blob.subarray(o + 44)), d.final()]);
  } catch {
    throw new CryptoError("decrypt_failed");
  }
}
