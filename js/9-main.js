// 화면 전환과 버튼 동작.
"use strict";

const root = document.getElementById("app");
const SCREENS = {
  home: homeScreen, reconcile: reconcileScreen, result: (_, id) => resultScreen(id), assets: assetsScreen, asset: (_, code) => assetScreen(code),
  eos: eosScreen, "eos-edit": (_, key) => eosEditScreen(key), life: lifeScreen, import: importScreen, ai: aiScreen, history: historyScreen, settings: settingsScreen, guide: guideScreen,
  removal: removalScreen, addition: additionScreen, requests: requestsScreen, register: (_, id) => registerScreen(id),
  contracts: contractsScreen, external: externalScreen, checks: checksScreen,
};
const MENU_OF = { result: "reconcile", asset: "assets", "eos-edit": "eos", ai: "", get register() { return isItam() ? "requests" : "addition"; } };

function location_() {
  const [, name = "home", ...rest] = window.location.hash.split("/");
  return { name: SCREENS[name] ? name : "home", param: decodeURIComponent(rest.join("/")) };
}
const viewOf = (name) => (View[name] ||= {});

async function draw(keepScroll) {
  if (!Session.role) {
    root.innerHTML = render(startScreen(Boolean(await localGet("keys"))));
    return;
  }
  const { name, param } = location_();
  root.innerHTML = render(frame(MENU_OF[name] ?? name, SCREENS[name](viewOf(name), param)));
  if (!keepScroll) window.scrollTo(0, 0);
}

function go(path) {
  if (window.location.hash === "#/" + path) draw(); else window.location.hash = "#/" + path;
}

let toastTimer;
function toast(text, bad) {
  const box = document.getElementById("toast"), p = document.createElement("p");
  p.textContent = text;
  if (bad) p.className = "bad";
  box.replaceChildren(p);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.replaceChildren(), bad ? 9000 : 4000);
}

async function change(tables, action, message) {
  await saveTables(tables, action);
  cached = null;
  toast(message);
}

function recordDecision(result, values) {
  let row = DB.decisions.find((d) => d.id === result.id);
  if (!row) DB.decisions.push((row = { id: result.id, recommendation: "", biz: "", itam: "", memo: "", opinion: "", updated_on: "" }));
  // 추천이 바뀌면 예전 추천에 대한 결정은 쓰지 않는다.
  if (row.recommendation !== result.recommendation) Object.assign(row, { biz: "", itam: "", opinion: "", recommendation: result.recommendation });
  Object.assign(row, values, { updated_on: today() });
}

function saveLifecycle(product, values) {
  let row = DB.lifecycle.find((l) => l.product === product.key);
  if (!row) DB.lifecycle.push((row = { product: product.key, manufacturer: product.manufacturer, model_name: product.model_name, eos_on: "", eosl_on: "", evidence: "" }));
  Object.assign(row, values, { confirmed_on: today() });
}

function startAi(task, items, back) {
  if (!items.length) throw new Error("AI에 맡길 항목이 없습니다.");
  View.ai = { task, items, back };
  go("ai");
}

const lifeForm = (form) => [...form.querySelectorAll("tbody tr")].map((tr) => {
  const value = (name) => tr.querySelector(`[name=${name}]`).value.trim();
  return { middle: value("middle"), minor: value("minor"), years: Number(value("years")), note: value("note") };
});

const ACTIONS = {
  lock: () => { window.location.hash = ""; window.location.reload(); },
  async forget() {
    if (!confirm("이 기기에 저장된 자료를 지울까요?")) return;
    await localClear();
    ACTIONS.lock();
  },
  sync: () => runSync(),
  page: ({ step }) => { viewOf(location_().name).page += Number(step); draw(); },
  rec: ({ rec }) => { View.reconcile = { rec }; draw(true); },
  open: ({ to }) => go(to),
  "export-targets": ({ name }) => saveExcel(name === "removal" ? "해지대상" : "추가대상", ["자산코드", "자산명", "제조사", "모델명", "시리얼번호", "관리부서", "관리자", "위치", "취득일", "사유"],
    filteredTargets(name).map(({ asset: a, reasons }) => [a.code, a.name, a.manufacturer, a.model_name, a.serial_number, a.managing_department, a.manager, a.location, a.acquired_on, reasons.map((x) => x.text).join(", ")])),
  async "cancel-request"({ id }) {
    if (!confirm("이 등록을 취소할까요?")) return;
    const { name } = saveRequest(id, { status: "cancelled" });
    await change(["requests"], `신규 자산 등록 취소: ${name}`, "등록을 취소했습니다.");
    go("addition");
  },
  "open-rec": ({ rec }) => { View.reconcile = { rec }; go("reconcile"); },
  "open-result": ({ id }) => go("result/" + encodeURIComponent(id)),
  "export-rec": () => {
    const rows = filteredResults(View.reconcile);
    saveExcel(`대사_${REC[View.reconcile.rec][0]}`, ["추천", "자산코드", "자산명", "제조사", "모델명", "관리부서", "근거", "교체 검토", "다른 값", "현업 의견", "ITAM 결정", "메모", "AI 의견"], rows.map((r) => {
      const s = subject(r), d = decisionOf(r) || {}, name = (role) => DECISIONS[role].find((x) => x[0] === (d[role] || ""))[1];
      return [REC[r.recommendation][0], s.code, s.name, s.manufacturer, s.model_name, s.managing_department, r.reasons.map((x) => x.text).join(" "), r.replace ? "예" : "", r.diffs.map((x) => `${x.source} ${x.label}: ${x.asset} / ${x.other}`).join("; "), name("biz"), name("itam"), d.memo || "", d.opinion || ""];
    }));
  },
  "export-assets": () => {
    const fields = [...ASSET_FIELDS, ...(isItam() ? MONEY_FIELDS : [])], money = new Map(DB.amounts.map((a) => [a.code, a]));
    const contract = (code) => { const live = (analysis().contracts.byAsset.get(code) || []).filter((l) => l.state !== "closed"), state = contractState(code); return [state ? LINK_STATE[state][0] : "계약 없음", [...new Set(live.map((l) => l.item.contract))].join(", ")]; };
    saveExcel("자산현황", [...fields.map((f) => f[1]), "통합보수정비 계약 여부", "통합보수정비 계약"], assetRows(View.assets).map((a) => [...fields.map(([k]) => a[k] ?? money.get(a.code)?.[k] ?? ""), ...contract(a.code)]));
  },
  "ai-review": () => startAi("review", reviewRequest(pageOf(View.reconcile, filteredResults(View.reconcile), 30)), "reconcile"),
  "ai-model": () => startAi("model", modelRequest(analysis().results), "reconcile"),
  "ai-eos": () => {
    const keys = new Set([...root.querySelectorAll("[name=pick]:checked")].map((i) => i.value));
    if (!keys.size) throw new Error("조사할 모델을 고르세요.");
    if (keys.size > AI_TASKS.eos.limit) throw new Error(`한 번에 ${AI_TASKS.eos.limit}개까지 고를 수 있습니다.`);
    startAi("eos", eosRequest(eosProducts().filter((p) => keys.has(p.key))), "eos");
  },
  "copy-prompt": async () => {
    await navigator.clipboard.writeText(root.querySelector("pre.prompt").textContent);
    toast("복사했습니다. AI 채팅에 붙여넣으세요.");
  },
  async link({ id, code }) {
    const r = analysis().byId.get(id);
    DB.links = DB.links.filter((l) => !(l.source === r.kind && l.row === rowSignature(r.row)));
    DB.links.push({ source: r.kind, row: rowSignature(r.row), code, confirmed_on: today() });
    await change(["links"], `${SOURCE_TITLE[r.kind]} 한 행을 자산과 연결`, "연결하고 다시 계산했습니다.");
    go("reconcile");
  },
  "life-add": (_, button) => { DB.useful_life = lifeForm(button.form); DB.useful_life.push({ middle: "", minor: "", years: 6, note: "" }); draw(true); },
  "life-remove": ({ index }, button) => { DB.useful_life = lifeForm(button.form).filter((_, i) => i !== Number(index)); draw(true); },
  "export-links": ({ name }) => {
    const costs = isItam() && new Map(DB.contract_costs.map((c) => [costKey(c), c])), month = monthOf(analysis().now);
    saveExcel(LINK_SCREENS[name].file, ["계약", "관리번호", "상태", "시작일", "종료일", "업무구분", "업무설명", "자산유형", "제조사", "모델명", "시리얼번호", "센터", "수량", "관리부서", "ITAM 자산코드", "ITAM 이외 구분", "확인할 것", "비고", ...(costs ? ["이번 달 금액", "전체 금액"] : [])],
      filteredLinks(name).map(({ item: i, ...l }) => {
        const cost = costs && costs.get(costKey(i));
        return [i.contract, i.number, LINK_STATE[l.state][0], i.start_on, i.end_on, i.service, i.title, i.asset_type, i.manufacturer, i.model_name, i.serial_number, i.center, i.quantity, l.department, [...l.codes, ...l.missing].join("\n"), l.external,
          [...l.checks.map((c) => LINK_CHECK[c]), l.closed?.text].filter(Boolean).join(", "), i.note, ...(costs ? [cost ? costIn(cost, month) : "", cost ? costTotal(cost) : ""] : [])];
      }));
  },
  async "remove-contract"({ name }) {
    if (!isItam() || !confirm(`'${name}' 내역을 앱에서 뺄까요? 다시 넣으려면 내역서를 올리면 됩니다.`)) return;
    for (const t of ["contract_items", "contract_costs"]) DB[t] = DB[t].filter((r) => r.contract !== name);
    await change(["contract_items", "contract_costs"], `통합보수정비 내역서 뺌: ${name}`, "뺐습니다.");
    draw(true);
  },
  async "apply-basis"() {
    DB.basis = View.import.contracts.basis.rows;
    View.import = {};
    await change(["basis"], `통합보수정비 기준파일 반영: ${comma(DB.basis.length)}건`, "기준파일을 반영했습니다.");
    go(DB.contract_items.length ? "contracts" : "import");
  },
  async "apply-contracts"() {
    const { files } = View.import.contracts, next = applyContracts(files);
    DB.contract_items = next.items;
    DB.contract_costs = next.costs;
    View.import = {};
    await change(["contract_items", "contract_costs"], `통합보수정비 내역서 반영: ${files.map((f) => `${f.contract} ${comma(f.items.length)}건`).join(", ")}`, "내역서를 반영했습니다.");
    go("contracts");
  },
  "cancel-import": () => { View.import = {}; draw(); },
  async "apply-assets"() {
    const { parsed, compared } = View.import.assets;
    applyAssets(parsed, compared);
    View.import = {};
    await change(["assets", "amounts"], `IT자산내역 반영: 신규 ${comma(compared.created.length)}, 변경 ${comma(compared.changed.length)}, 엑셀에 없음 ${comma(compared.gone.length)}`, "자산을 반영했습니다.");
    go("home");
  },
};

const FORMS = {
  async unlock(data) {
    try { await unlock(data.password); } catch (error) {
      if (error instanceof WrongPassword) error.message += " 다른 기기에서 비밀번호를 바꿨다면, 이 기기는 이전 비밀번호로 한 번 열어야 합니다.";
      throw error;
    }
    cached = null;
    go("home");
  },
  async password(data) {
    if (data.next !== data.next2) throw new Error("다시 입력한 비밀번호가 다릅니다.");
    try { await changePassword(data.current, data.role, data.next); } catch (error) {
      if (error instanceof Conflict) throw new Error("다른 기기에서 바꾼 자료가 있어 비밀번호를 바꾸지 않았습니다. 동기화한 뒤 다시 하세요.");
      throw error;
    }
    cached = null;
    toast(`${ROLE[data.role]} 비밀번호를 바꿨습니다.`);
    draw();
  },
  async join(data) { await joinStore(data.repo.trim(), data.token.trim(), data.password); cached = null; go("home"); },
  async connect(data) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(data.repo.trim())) throw new Error("저장소를 '계정/저장소' 형식으로 적으세요.");
    const { private: isPrivate } = await github("", {}, { repo: data.repo.trim(), token: data.token.trim() });
    if (!isPrivate) throw new Error("공개 저장소입니다. 비공개 저장소만 연결할 수 있습니다.");
    try { await connectGitHub(data.repo.trim(), data.token.trim()); } catch (error) { if (!(error instanceof Conflict)) throw error; await askConflict(error); }
    cached = null;
    toast("GitHub에 연결했습니다.");
    draw();
  },
  filter(data) { const name = location_().name; View[name] = { ...viewOf(name), ...data, page: 1 }; draw(true); },
  async decision(data, form) {
    const r = analysis().byId.get(form.dataset.id);
    recordDecision(r, { [Session.role]: data.value, memo: data.memo.trim() });
    await change(["decisions"], `검토 결과 저장: ${subject(r).code || "자산코드 없음"} ${REC[r.recommendation][0]}`, "저장했습니다.");
    draw(true);
  },
  async register(data, form) {
    const { name } = saveRequest(form.dataset.id, { ...readRequest(data, form.dataset.id), status: "wait", reason: "" });
    await change(["requests"], `신규 자산 등록: ${name}`, "등록했습니다. ITAM관리자의 승인을 기다립니다.");
    go("addition");
  },
  async approve(data, form) {
    if (!isItam()) throw new Error("ITAM관리자만 승인할 수 있습니다.");
    const row = saveRequest(form.dataset.id, { ...readRequest(data, form.dataset.id, true), status: "approved", reason: "" });
    DB.assets.push(assetFromRequest(row));
    await change(["assets", "requests"], `신규 자산 승인: ${row.name} (${row.code})`, "승인하고 자산 현황에 넣었습니다.");
    go("requests");
  },
  async reject(data, form) {
    if (!isItam()) throw new Error("ITAM관리자만 반려할 수 있습니다.");
    if (!data.reason.trim()) throw new Error("반려 사유를 입력하세요.");
    const { name } = saveRequest(form.dataset.id, { status: "rejected", reason: data.reason.trim() });
    await change(["requests"], `신규 자산 반려: ${name}`, "반려했습니다.");
    go("requests");
  },
  async "eos-edit"(data, form) {
    if (!data.eos_on && !data.eosl_on) throw new Error("EOS와 EOSL 중 하나는 입력하세요.");
    if (!isWebAddress(data.source_url)) throw new Error("출처 주소는 https://로 시작해야 합니다.");
    const product = eosProducts().find((p) => p.key === form.dataset.key);
    saveLifecycle(product, { ...data, method: "직접 입력", evidence: "" });
    await change(["lifecycle"], `EOS/EOSL 직접 입력: ${product.model_name}`, "저장했습니다.");
    go("eos");
  },
  async life(_, form) {
    DB.useful_life = lifeForm(form);
    await change(["useful_life"], "내용연수 기준 수정", "저장하고 다시 계산했습니다.");
    draw(true);
  },
  async source(_, form) {
    const { kind, name, book, headerRow, mapping } = View.import.source, { rows, problems } = readSource(kind, book, headerRow, mapping);
    DB[kind] = rows;
    View.import = {};
    await change([kind], `${SOURCE_TITLE[kind]} 반영: ${comma(rows.length)}건`, `${comma(rows.length)}건을 반영했습니다.${problems.length ? ` 읽지 못한 날짜 ${problems.length}건이 있습니다. (${problems[0]})` : ""}`);
    go("reconcile");
  },
  "ai-answer"(data) { View.ai.rows = readAnswer(View.ai.task, View.ai.items.map((i) => i.send), data.answer); draw(); },
  async "ai-apply"(_, form) {
    const { task, items, rows, back } = View.ai, picks = [...form.querySelectorAll("[name=pick]:checked")].map((i) => Number(i.value));
    if (!picks.length) throw new Error("반영할 항목을 고르세요.");
    for (const i of picks) {
      const row = rows[i], { keep, send } = items[i];
      if (task === "eos") {
        const dates = Object.fromEntries(["eos_on", "eosl_on"].filter((k) => row[k]).map((k) => [k, row[k]])); // 찾지 못한 날짜로 예전 날짜를 지우지 않는다.
        saveLifecycle(keep, { ...dates, source_url: row.source_url, evidence: String(row.evidence || "").slice(0, 500), method: "AI 조사, 사람 확인" });
      } else if (task === "model") {
        const to = keep.near[send.candidates.findIndex((c) => c.id === row.match)];
        DB.aliases = DB.aliases.filter((a) => a.from !== keep.key);
        DB.aliases.push({ from: keep.key, to: to.key, from_name: keep.row.model_name, to_name: to.model_name, confirmed_on: today() });
      } else recordDecision(keep, { opinion: `[${row.priority}] ${row.opinion.slice(0, 500)}` });
    }
    View.ai = {};
    await change([{ eos: "lifecycle", model: "aliases", review: "decisions" }[task]], `AI 제안 반영(${AI_TASKS[task].title}): ${picks.length}건`, `${picks.length}건을 반영했습니다.`);
    go(back);
  },
};

const CHANGES = {
  filter: (input) => input.form.requestSubmit(),
  "header-row": (input) => { const s = View.import.source; s.headerRow = Number(input.value); s.mapping = guessColumns(s.kind, s.book.rows[s.headerRow]); draw(true); },
  mapping: (input) => { const { mapping } = View.import.source; if (input.value === "") delete mapping[input.name]; else mapping[input.name] = Number(input.value); draw(true); },
};

async function readFile(input) {
  const file = input.files[0], kind = input.dataset.file;
  if (!file) return;
  toast("엑셀을 읽는 중입니다…");
  const files = [...input.files], buffer = await file.arrayBuffer();
  await new Promise((r) => setTimeout(r, 50)); // 안내가 먼저 보이게 한다.
  if (kind === "assets") {
    const parsed = readAssets(buffer);
    View.import = { assets: { name: file.name, parsed, compared: compareAssets(parsed) } };
  } else if (kind === "basis") {
    View.import = { contracts: { basis: { ...readBasis(buffer), fileName: file.name } } };
  } else if (kind === "contracts") {
    const read = [];
    for (const f of files) read.push(readContract(await f.arrayBuffer(), f.name));
    if (new Set(read.map((r) => r.contract)).size < read.length) throw new ExcelError("같은 계약의 파일을 두 개 골랐습니다. 하나만 고르세요.");
    View.import = { contracts: { files: read } };
  } else {
    const book = openSheet(buffer), headerRow = findHeaderRow(kind, book.rows);
    if (!book.rows.length) throw new ExcelError("빈 파일입니다.");
    View.import = { source: { kind, name: file.name, book, headerRow, mapping: guessColumns(kind, book.rows[headerRow]) } };
  }
  document.getElementById("toast").replaceChildren();
  draw();
}

async function askConflict(error) {
  const names = error.tables.map((n) => TABLES[n]?.title || n).join(", ");
  const useRemote = confirm(`${names}을(를) 다른 기기에서도 바꿨습니다.\n\n[확인] GitHub의 자료로 바꿉니다. 이 기기에서 바꾼 내용은 버립니다.\n[취소] 이 기기의 자료를 남길지 다시 묻습니다.`);
  if (!useRemote && !confirm("이 기기의 자료로 GitHub를 덮어쓸까요?\n\n[취소]를 누르면 아무것도 바꾸지 않습니다.")) throw error;
  return sync(useRemote ? "remote" : "local");
}

async function runSync() {
  let result;
  try { result = await sync(); } catch (error) { if (!(error instanceof Conflict)) throw error; result = await askConflict(error); }
  cached = null;
  toast(result.pulled.length ? `새 자료를 받았습니다: ${result.pulled.map((n) => TABLES[n].title).join(", ")}` : result.pushed.length ? "이 기기의 변경을 올렸습니다." : "이미 최신입니다.");
  draw(true);
}

// 모든 동작을 한곳에서 실행한다. 오래 걸리는 동안 버튼을 막고, 오류는 글로 보여 준다.
async function run(work, button) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { await work(); } catch (error) {
    console.error(error);
    toast(error.message || "예상하지 못한 오류입니다.", true);
  } finally { if (button?.isConnected) button.disabled = false; }
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-do]");
  if (target) run(() => ACTIONS[target.dataset.do]({ ...target.dataset }, target), target);
});
document.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  run(() => FORMS[form.dataset.form](Object.fromEntries(new FormData(form)), form), form.querySelector("button:not([type=button])"));
});
document.addEventListener("change", (event) => {
  const { change: name, file } = event.target.dataset;
  if (file) run(() => readFile(event.target)); else if (name) run(() => CHANGES[name](event.target));
});
window.addEventListener("hashchange", () => run(draw));
window.addEventListener("beforeunload", (event) => { if (Session.role && isConnected() && dirtyTables().length) event.preventDefault(); });
// 다른 기기에서 바꾼 자료가 있으면 앱으로 돌아왔을 때 받아 온다.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Session.role && isConnected() && location_().name === "home") run(async () => { await syncQuietly(); cached = null; draw(true); });
});
if (window.isSecureContext && window.location.protocol === "https:") navigator.serviceWorker?.register("sw.js");
run(draw);
