// 저장소. 이 기기(IndexedDB)와 GitHub에 암호화한 표를 저장하고 맞춘다.
"use strict";

const DB = {}; // 화면이 쓰는 표. DB.assets 는 자산 목록이다.
const Session = { role: null, keys: null, keyFile: null, config: null, token: "", files: {}, note: "" };
const DB_FOLDER = "db/", KEY_FILE = "db/keys.json", BRANCH = "main";

class GitHubError extends Error {}
class Conflict extends Error {
  constructor(tables) {
    super("다른 기기에서 먼저 바꾼 자료가 있습니다.");
    this.tables = tables;
  }
}

// ── 이 기기의 저장 공간 ──
function local(mode, work) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("itam-portal", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", mode), request = work(tx.objectStore("kv"));
      tx.oncomplete = () => { open.result.close(); resolve(request?.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  });
}
const localGet = (key) => local("readonly", (s) => s.get(key));
const localSet = (key, value) => local("readwrite", (s) => s.put(value, key));
const localClear = () => local("readwrite", (s) => s.clear());

// ── GitHub ──
async function github(path, { method = "GET", body, raw } = {}, connection = { repo: Session.config.repo, token: Session.token }) {
  let response;
  try {
    response = await fetch(`https://api.github.com/repos/${connection.repo}${path && "/" + path}`, {
      method, cache: "no-store", body: body && JSON.stringify(body),
      headers: {
        Authorization: "Bearer " + connection.token, "X-GitHub-Api-Version": "2022-11-28",
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      },
    });
  } catch {
    throw Object.assign(new GitHubError("GitHub에 연결하지 못했습니다. 인터넷 연결을 확인하세요."), { offline: true });
  }
  if (response.ok) return raw ? new Uint8Array(await response.arrayBuffer()) : response.json();
  const text = {
    401: "GitHub 토큰이 올바르지 않거나 만료됐습니다.",
    403: "GitHub가 요청을 거절했습니다. 토큰에 Contents 읽기·쓰기 권한이 있는지 확인하세요.",
    404: "저장소를 찾을 수 없습니다. 저장소 이름과 토큰의 저장소 선택을 확인하세요.",
  }[response.status] || `GitHub 오류(${response.status})입니다. 잠시 뒤 다시 시도하세요.`;
  throw Object.assign(new GitHubError(text), { status: response.status });
}

async function remoteFiles(connection) {
  const head = (await github(`git/ref/heads/${BRANCH}`, {}, connection)).object.sha;
  const commit = await github(`git/commits/${head}`, {}, connection);
  const listing = await github(`git/trees/${commit.tree.sha}?recursive=1`, {}, connection);
  if (listing.truncated) throw new GitHubError("저장소에 파일이 너무 많아 목록을 읽지 못했습니다.");
  const files = {};
  for (const item of listing.tree) if (item.path.startsWith(DB_FOLDER)) files[item.path] = item.sha;
  return { head, tree: commit.tree.sha, files };
}

async function remoteKeyFile(connection) {
  const { files } = await remoteFiles(connection);
  if (!files[KEY_FILE]) return null;
  return JSON.parse(new TextDecoder().decode(await github(`git/blobs/${files[KEY_FILE]}`, { raw: true }, connection)));
}

// 여러 파일을 커밋 하나로 올린다. 도중에 실패하면 아무것도 바뀌지 않는다.
async function commitFiles(remote, contents, message) {
  const tree = [];
  for (const [path, bytes] of Object.entries(contents)) {
    const blob = await github("git/blobs", { method: "POST", body: { content: toBase64(bytes), encoding: "base64" } });
    tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = await github("git/trees", { method: "POST", body: { base_tree: remote.tree, tree } });
  const commit = await github("git/commits", { method: "POST", body: { message, tree: newTree.sha, parents: [remote.head] } });
  try {
    await github(`git/refs/heads/${BRANCH}`, { method: "PATCH", body: { sha: commit.sha, force: false } });
  } catch (error) {
    if (error.status === 422 || error.status === 409) throw new Conflict(["동시에 저장"]);
    throw error;
  }
  return Object.fromEntries(tree.map((item) => [item.path, item.sha]));
}

// ── 표 읽고 쓰기 ──
// 두 기기에서 함께 바꿔도 묻지 않고 줄 단위로 합치는 표.
const MERGE = {
  history(remote, mine) {
    const seen = new Set(remote.map((r) => r.at + r.action));
    return [...remote, ...mine.filter((r) => !seen.has(r.at + r.action))].sort((a, b) => a.at.localeCompare(b.at));
  },
  // 같은 등록이면 나중에 바꾼 것을 남긴다. 승인은 자산을 이미 만들었으므로 다른 변경보다 앞선다.
  requests(remote, mine) {
    const rows = new Map(remote.map((r) => [r.id, r])), rank = (r) => (r.status === "approved" ? "1" : "0") + r.updated_at;
    for (const r of mine) if (!rows.has(r.id) || rank(r) > rank(rows.get(r.id))) rows.set(r.id, r);
    return [...rows.values()];
  },
};

const tablePath = (name) => `${DB_FOLDER}${name}.enc`;
const readableTables = () => Object.keys(TABLES).filter((name) => Session.keys[TABLES[name].key]);

function emptyTables() {
  for (const name of Object.keys(TABLES)) DB[name] = [];
  DB.useful_life = DEFAULT_USEFUL_LIFE.map((row) => ({ ...row }));
}

async function loadLocalTables() {
  emptyTables();
  Session.files = {};
  for (const name of readableTables()) {
    const saved = await localGet("table:" + name);
    if (!saved) continue;
    DB[name] = await unpackTable(name, saved.bytes, Session.keys);
    Session.files[name] = { sha: saved.sha, dirty: saved.dirty };
  }
}

// 바뀐 표를 이 기기에 저장하고, GitHub에 연결돼 있으면 바로 올린다.
async function saveTables(names, action) {
  DB.history.push({ at: new Date().toISOString(), role: Session.role, action });
  for (const name of new Set([...names, "history"])) {
    const bytes = await packTable(name, DB[name], Session.keys);
    const record = { sha: Session.files[name]?.sha ?? null, dirty: true };
    await localSet("table:" + name, { ...record, bytes });
    Session.files[name] = record;
  }
  await syncQuietly();
}

const dirtyTables = () => Object.keys(Session.files).filter((name) => Session.files[name].dirty);
const isConnected = () => Boolean(Session.config?.repo && Session.token);

// prefer: 양쪽이 모두 바뀌었을 때 "remote"(GitHub 자료) 또는 "local"(이 기기 자료)을 고른다.
async function sync(prefer) {
  if (!isConnected()) return { pulled: [], pushed: [] };
  const remote = await remoteFiles();
  if (remote.files[KEY_FILE]) {
    if (remote.files[KEY_FILE] !== Session.config.keySha) {
      const keyFile = await remoteKeyFile();
      if (keyFile.id !== Session.keyFile.id) throw new GitHubError("GitHub의 자료가 다른 비밀번호로 새로 만들어졌습니다. 설정에서 이 기기의 자료를 지우고 다시 연결하세요.");
      Session.keyFile = keyFile;
      await localSet("keys", keyFile);
      await updateConfig({ keySha: remote.files[KEY_FILE] });
    }
  }
  const changed = readableTables().filter((n) => remote.files[tablePath(n)] && remote.files[tablePath(n)] !== Session.files[n]?.sha);
  const clash = changed.filter((n) => !MERGE[n] && Session.files[n]?.dirty);
  if (clash.length && !prefer) throw new Conflict(clash);
  const pulled = [];
  for (const name of changed) {
    const sha = remote.files[tablePath(name)], dirty = Session.files[name]?.dirty;
    if (dirty && !MERGE[name] && prefer === "local") {
      Session.files[name].sha = sha;
      continue;
    }
    let bytes = await github(`git/blobs/${sha}`, { raw: true });
    let rows = await unpackTable(name, bytes, Session.keys);
    const merge = Boolean(dirty && MERGE[name]);
    if (merge) {
      rows = MERGE[name](rows, DB[name]);
      bytes = await packTable(name, rows, Session.keys);
    }
    DB[name] = rows;
    Session.files[name] = { sha, dirty: merge };
    await localSet("table:" + name, { sha, dirty: merge, bytes });
    if (!merge) pulled.push(name);
  }
  const pushed = dirtyTables(), contents = {};
  if (!remote.files[KEY_FILE]) contents[KEY_FILE] = utf8.encode(JSON.stringify(Session.keyFile, null, 1));
  for (const name of pushed) contents[tablePath(name)] = (await localGet("table:" + name)).bytes;
  if (Object.keys(contents).length) {
    const shas = await commitFiles(remote, contents, "포탈 자료 업데이트: " + (pushed.map((n) => TABLES[n].title).join(", ") || "처음 연결"));
    for (const name of pushed) {
      Session.files[name] = { sha: shas[tablePath(name)], dirty: false };
      await localSet("table:" + name, { ...Session.files[name], bytes: contents[tablePath(name)] });
    }
    if (shas[KEY_FILE]) await updateConfig({ keySha: shas[KEY_FILE] });
  }
  Session.note = "";
  Session.syncedAt = new Date();
  return { pulled, pushed };
}

async function syncQuietly() {
  try {
    await sync();
  } catch (error) {
    if (!(error instanceof GitHubError || error instanceof Conflict)) throw error;
    Session.note = error.message;
  }
}

// ── 시작과 연결 ──
async function updateConfig(values) {
  Session.config = { ...Session.config, ...values };
  await localSet("config", Session.config);
}

// 화면에는 자료를 새로 만드는 단추가 없다. 시험할 때와, 자료를 처음부터 다시 만들어야 할 때만 쓴다.
async function createStore(itamPassword, bizPassword) {
  const keyFile = await createKeyFile(itamPassword, bizPassword);
  await localClear();
  await localSet("keys", keyFile);
  await localSet("config", {});
  navigator.storage?.persist?.();
  await unlock(itamPassword);
  await saveTables(["useful_life"], "자료를 새로 만듦");
}

async function unlock(password) {
  const keyFile = await localGet("keys");
  const { role, keys } = await openKeyFile(keyFile, password);
  Object.assign(Session, { role, keys, keyFile, note: "", token: "", config: (await localGet("config")) || {} });
  if (Session.config.token) {
    Session.token = new TextDecoder().decode(await decrypt(keys.common, Session.config.token, "token"));
  }
  await loadLocalTables();
  await syncQuietly();
}

// 연결돼 있으면 GitHub에 먼저 올린다. 올리지 못하면 이 기기의 비밀번호도 바꾸지 않아 서로 어긋나지 않는다.
async function changePassword(itamPassword, role, newPassword) {
  if (Session.role !== "itam") throw new Error("비밀번호는 ITAM관리자만 바꿀 수 있습니다.");
  await sync();
  const keyFile = await replacePassword(Session.keyFile, itamPassword, role, newPassword);
  let keySha;
  if (isConnected()) {
    const shas = await commitFiles(await remoteFiles(), { [KEY_FILE]: utf8.encode(JSON.stringify(keyFile, null, 1)) }, "포탈 열쇠 파일 업데이트");
    keySha = shas[KEY_FILE];
  }
  Session.keyFile = keyFile;
  await localSet("keys", keyFile);
  if (keySha) await updateConfig({ keySha });
  await saveTables([], `${role === "itam" ? "ITAM관리자" : "현업자산관리자"} 비밀번호 변경`);
}

// 다른 기기에서 만든 자료를 이 기기로 가져온다.
async function joinStore(repo, token, password) {
  const keyFile = await remoteKeyFile({ repo, token });
  if (!keyFile) throw new GitHubError("이 저장소에는 아직 자료가 없습니다. 자료가 있는 PC 앱의 설정에서 GitHub에 먼저 연결하세요.");
  const { role, keys } = await openKeyFile(keyFile, password);
  await localClear();
  await localSet("keys", keyFile);
  Object.assign(Session, { role, keys, keyFile, token, config: {} });
  navigator.storage?.persist?.();
  await updateConfig({ repo, token: await encrypt(keys.common, utf8.encode(token), "token") });
  await loadLocalTables();
  await sync();
}

async function connectGitHub(repo, token) {
  const keyFile = await remoteKeyFile({ repo, token });
  if (keyFile && keyFile.id !== Session.keyFile.id) {
    throw new GitHubError("이 저장소에는 다른 포탈 자료가 이미 있습니다. 로그아웃한 뒤 '이미 있는 자료 연결'을 쓰세요.");
  }
  Session.token = token;
  await updateConfig({ repo, token: await encrypt(Session.keys.common, utf8.encode(token), "token") });
  return sync();
}
