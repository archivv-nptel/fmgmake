const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new Error("Invalid hexadecimal input");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return toHex(new Uint8Array(digest));
}

export async function derivePurposeKeyHex(
  masterKey: string,
  purpose: "hmac-signing" | "aes-encryption" | "token-hash"
): Promise<string> {
  return sha256Hex(`fmgmake:v2:${purpose}:${masterKey}`);
}

export async function signHmacSha256(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return toHex(new Uint8Array(sig));
}

export async function verifyHmacSha256(
  secret: string,
  message: string,
  expectedHex: string
): Promise<boolean> {
  const computed = await signHmacSha256(secret, message);
  if (computed.length !== expectedHex.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < computed.length; i += 1) {
    diff |= computed.charCodeAt(i) ^ expectedHex.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const rawKey = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptAes256Gcm(
  secret: string,
  plaintext: string
): Promise<{ readonly cipherHex: string; readonly ivHex: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(secret);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    encoder.encode(plaintext)
  );
  return {
    cipherHex: toHex(new Uint8Array(cipher)),
    ivHex: toHex(iv),
  };
}

export function packAesGcmBase64(encrypted: { readonly cipherHex: string; readonly ivHex: string }): string {
  return Buffer.from(`${encrypted.ivHex}:${encrypted.cipherHex}`, "utf8").toString("base64");
}

export function unpackAesGcmBase64(packedB64: string): {
  readonly ivHex: string;
  readonly cipherHex: string;
} {
  const decoded = Buffer.from(packedB64, "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep <= 0) {
    throw new Error("Invalid packed AES-256-GCM payload");
  }
  return {
    ivHex: decoded.slice(0, sep),
    cipherHex: decoded.slice(sep + 1),
  };
}

export async function decryptAes256Gcm(secret: string, cipherHex: string, ivHex: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(fromHex(ivHex)) },
    key,
    toArrayBuffer(fromHex(cipherHex))
  );
  return decoder.decode(plain);
}
