// 자료 암호화. GitHub에는 암호화한 파일만 올라가므로 저장소만 봐서는 내용을 알 수 없다.
"use strict";

const PBKDF2_ROUNDS = 600000;
const utf8 = new TextEncoder();

class WrongPassword extends Error {}

const toBase64 = (bytes) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const randomBytes = (size) => crypto.getRandomValues(new Uint8Array(size));

async function encrypt(key, bytes, label) {
  const iv = randomBytes(12);
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(label) }, key, bytes);
  const out = new Uint8Array(12 + body.byteLength);
  out.set(iv);
  out.set(new Uint8Array(body), 12);
  return out;
}

async function decrypt(key, bytes, label) {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: utf8.encode(label) }, key, bytes.subarray(12)));
}

const importKey = (raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

async function passwordKey(password, salt, rounds) {
  const base = await crypto.subtle.importKey("raw", utf8.encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function makeSlot(role, password, secrets) {
  const salt = randomBytes(16);
  const key = await passwordKey(password, salt, PBKDF2_ROUNDS);
  const box = await encrypt(key, utf8.encode(JSON.stringify(secrets)), "slot:" + role);
  return { role, rounds: PBKDF2_ROUNDS, salt: toBase64(salt), box: toBase64(box) };
}

// 자료를 잠그는 열쇠 두 개를 만들고, 역할별 비밀번호로 감싼다. 현업 비밀번호에는 금액 열쇠가 없다.
async function createKeyFile(itamPassword, bizPassword) {
  const common = toBase64(randomBytes(32)), money = toBase64(randomBytes(32));
  const slots = [await makeSlot("itam", itamPassword, { common, money }), await makeSlot("biz", bizPassword, { common })];
  return { version: 1, id: toBase64(randomBytes(9)), slots };
}

async function openKeyFile(keyFile, password) {
  for (const slot of keyFile.slots) {
    if (slot.rounds > 5000000) continue;
    try {
      const key = await passwordKey(password, fromBase64(slot.salt), slot.rounds);
      const secrets = JSON.parse(new TextDecoder().decode(await decrypt(key, fromBase64(slot.box), "slot:" + slot.role)));
      const keys = {};
      for (const [name, value] of Object.entries(secrets)) keys[name] = await importKey(fromBase64(value));
      return { role: slot.role, keys };
    } catch (error) {
      if (error.name !== "OperationError") throw error;
    }
  }
  throw new WrongPassword("비밀번호가 맞지 않습니다.");
}

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

// 표 → {columns, rows} JSON → 압축 → 암호화
async function packTable(name, rows, keys) {
  const { columns, key } = TABLES[name];
  const json = JSON.stringify({ version: 1, table: name, columns, rows: rows.map((row) => columns.map((c) => row[c] ?? "")) });
  return encrypt(keys[key], await pipe(utf8.encode(json), new CompressionStream("gzip")), "table:" + name);
}

async function unpackTable(name, bytes, keys) {
  const plain = await pipe(await decrypt(keys[TABLES[name].key], bytes, "table:" + name), new DecompressionStream("gzip"));
  const { columns, rows } = JSON.parse(new TextDecoder().decode(plain));
  // 항목 이름으로 읽으므로 나중에 항목을 더해도 예전 파일을 그대로 연다.
  return rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
}
