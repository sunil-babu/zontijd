// Decrypts a page sealed by live.py the same way web/live.html does (used by test_live.py).
import { readFileSync } from "node:fs";
const [, , dataPath, password] = process.argv;
const d = JSON.parse(readFileSync(dataPath, "utf8"));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(d.salt), iterations: d.iter }, base, 256));
const key = await crypto.subtle.importKey("raw", raw, "AES-CBC", false, ["decrypt"]);
try {
  const gz = await crypto.subtle.decrypt({ name: "AES-CBC", iv: unb64(d.iv) }, key, unb64(d.ct));
  const text = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  console.log(JSON.stringify({ ok: true, text }));
} catch (e) {
  console.log(JSON.stringify({ ok: false }));
}
