// 엑셀 불러오기: 파일 고르기(여러 번 나눠도 됨) → 검사 → 버튼을 누르면 저장하고 GitHub에 올림 → 저장 확인. 버튼을 누르기 전에는 자료를 바꾸지 않는다.
"use strict";

const LEVEL = { ok: ["정상", "go"], warn: ["확인", "wait"], bad: ["오류", "hot"] };
const FILE_KIND = { assets: "IT자산내역", basis: "통합보수정비 기준파일", contract: "통합보수정비 내역서" };
// details: 화면에 펼쳐 보여 줄 줄
const check = (level, name, text, details = []) => ({ level, name, text, details });

// 파일 이름이 아니라 제목 줄을 보고 어떤 자료인지 정한다.
function kindOf(book) {
  const headers = book.sheets.flatMap(({ rows }) => rows.slice(0, 20).map((r) => new Set(r.map(cleanHeader))));
  const has = (...titles) => headers.some((h) => titles.every((t) => h.has(t)));
  if (ASSET_FIELDS.filter(([, label]) => headers[0]?.has(cleanHeader(label))).length >= 20) return "assets";
  // 기준파일에는 여러 계약이 함께 있어 낙찰업체 항목이 있다. 계약별 내역서에는 없다.
  if (has("관리번호", "자산번호", "보수정비구분", "낙찰업체")) return "basis";
  if (has("관리번호", "보수정비시작일자", "보수정비종료일자")) return "contract";
  return has("관리번호", "자산번호", "보수정비구분") ? "basis" : "";
}

// 파일 하나를 읽는다. key가 같으면 같은 자료다. 읽지 못하면 오류를 적어 둔다.
function readOne(name, buffer) {
  let kind = "";
  try {
    const book = openBook(buffer);
    kind = kindOf(book);
    if (!kind) throw new ExcelError("어떤 자료인지 알 수 없습니다. 제목 줄을 확인하세요. 운영현황은 아래 칸에서 따로 올립니다.");
    if (kind === "assets") { const parsed = readAssets(book); return { name, kind, key: kind, title: FILE_KIND[kind], count: parsed.assets.length, data: { name, parsed } }; }
    if (kind === "basis") { const read = readBasis(book); return { name, kind, key: kind, title: FILE_KIND[kind], count: read.rows.length, data: { name, ...read } }; }
    const read = readContract(book, name);
    return { name, kind, key: read.contract, title: read.contract, count: read.items.length, data: read };
  } catch (error) {
    if (!(error instanceof ExcelError)) throw error;
    return { name, kind, key: "", title: FILE_KIND[kind] || "알 수 없음", error: error.message };
  }
}

// 새로 고른 파일을 이미 고른 파일에 더한다. 같은 자료나 같은 이름은 새 파일로 바꾼다.
// 한 번에 같은 자료를 두 개 고르면 어느 쪽이 맞는지 모르므로 오류로 둔다.
async function addFiles(old, picked, progress = () => {}) {
  const added = [];
  for (const { name, buffer } of picked) {
    await progress(name);
    const file = readOne(name, buffer);
    if (file.key && added.some((f) => f.key === file.key)) added.push({ ...file, key: "", error: `${file.title} 파일을 두 개 골랐습니다. 하나만 남기세요.` });
    else added.push(file);
  }
  return makePlan([...old.filter((f) => !added.some((a) => a.name === f.name || (a.key && a.key === f.key))), ...added]);
}
const inspectFiles = (picked, progress) => addFiles([], picked, progress);

function makePlan(files) {
  const good = (kind) => files.filter((f) => !f.error && f.kind === kind).map((f) => f.data);
  const plan = { files, assets: good("assets")[0] || null, basis: good("basis")[0] || null, contracts: good("contract") };
  plan.checks = files.length ? [...fileChecks(plan), ...linkChecks(plan)] : [];
  plan.blocked = plan.checks.some((c) => c.level === "bad");
  return plan;
}

// 세 자료가 모두 있어야 올린다. 예전에 저장한 자료가 있으면 준비된 것으로 본다.
const partsOf = (plan) => [
  { kind: "assets", title: FILE_KIND.assets, files: plan?.assets ? 1 : 0, count: plan?.assets?.parsed.assets.length, saved: DB.assets.length },
  { kind: "basis", title: FILE_KIND.basis, files: plan?.basis ? 1 : 0, count: plan?.basis?.rows.length, saved: DB.basis.length },
  { kind: "contract", title: FILE_KIND.contract, files: plan?.contracts.length || 0, count: plan?.contracts.reduce((n, c) => n + c.items.length, 0), saved: DB.contract_items.length },
];
const missingParts = (plan) => partsOf(plan).filter((p) => !p.files && !p.saved).map((p) => p.title);

const wonText = (n) => `${Math.round(n).toLocaleString("ko-KR")}원`;

function fileChecks({ files, assets, basis, contracts }) {
  const checks = [], broken = files.filter((f) => f.error);
  checks.push(broken.length ? check("bad", "파일 읽기", `${files.length}개 중 ${broken.length}개를 읽지 못했습니다. 고치거나 빼고 다시 고르세요.`, broken.map((f) => `${f.name}: ${f.error}`)) : check("ok", "파일 읽기", `${files.length}개를 모두 읽었습니다.`));
  if (assets) {
    const { parsed } = assets, compared = compareAssets(parsed), issues = parsed.assets.filter((a) => a.issues);
    assets.compared = compared;
    checks.push(check(parsed.errors.length ? "warn" : "ok", "자산: 줄 오류", parsed.errors.length ? `${comma(parsed.errors.length)}건은 자산코드가 없거나 겹치거나 금액을 읽을 수 없습니다.` : `${comma(parsed.assets.length)}건의 자산코드가 모두 있고 겹치지 않습니다.`, parsed.errors));
    checks.push(check(issues.length ? "warn" : "ok", "자산: 날짜와 숫자", issues.length ? `${comma(issues.length)}건은 값이 이상합니다. 저장하고 자산 현황에 확인 필요로 표시합니다.` : "이상한 값이 없습니다.", issues.map((a) => `${a.code}: ${a.issues.replaceAll("\n", ", ")}`)));
    if (DB.assets.length) {
      const gone = compared.gone.length, many = gone > DB.assets.length * 0.1;
      checks.push(check(gone ? "warn" : "ok", "자산: 저장된 자료와 비교", `신규 ${comma(compared.created.length)}, 변경 ${comma(compared.changed.length)}, 같음 ${comma(compared.same)}, 엑셀에 없음 ${comma(gone)}.${many ? " 없어진 자산이 10%를 넘습니다. 전체 자산 파일이 맞는지 확인하세요." : gone ? " 없어진 자산은 지우지 않고 표시만 합니다." : ""}`,
        [...compared.changed.slice(0, 50).map(([a, diff]) => `변경 ${a.code}: ${diff.map(([label, x, y]) => `${label} ${x || "(빈 값)"} → ${y || "(빈 값)"}`).join(", ")}`), ...compared.gone.slice(0, 50).map((a) => `엑셀에 없음 ${a.code} ${a.name}`)]));
    }
  }
  if (basis) {
    const seen = new Set(), twice = basis.rows.filter((r) => seen.has(r.number) || !seen.add(r.number)).map((r) => r.number);
    checks.push(check(twice.length ? "warn" : "ok", "기준파일: 관리번호", twice.length ? `${comma(twice.length)}개가 두 번 있습니다. 종료가 아닌 줄을 씁니다.` : `${comma(basis.rows.length)}건이 겹치지 않습니다.`, twice));
  }
  if (contracts.length) {
    const problems = contracts.flatMap((c) => c.problems.map((p) => `${c.contract} ${p}`));
    checks.push(check(problems.length ? "warn" : "ok", "내역서: 줄 오류", problems.length ? `${comma(problems.length)}건을 살펴보세요.` : "모든 줄에 관리번호, 기간, 금액이 있습니다.", problems));
    const wrong = contracts.flatMap(({ contract, items }) => items.filter((i) => i.start_on && i.end_on && i.start_on > i.end_on).map((i) => `${contract} ${i.line}행: ${i.start_on} ~ ${i.end_on}`));
    if (wrong.length) checks.push(check("warn", "내역서: 기간", `${comma(wrong.length)}건은 종료일이 시작일보다 빠릅니다.`, wrong));
    const sums = contracts.map(({ contract, costs, totals }) => {
      const mine = costs.reduce((n, c) => n + costTotal(c), 0), sheet = totals && totals.reduce((n, v) => n + v, 0);
      const off = totals ? totals.map((v, i) => v - costs.reduce((n, c) => n + c.months[i], 0)).some((d) => Math.abs(d) >= 1) : false;
      return { off, none: !totals, text: `${contract}: 읽은 금액 ${wonText(mine)}, ${totals ? `내역서 합계 ${wonText(sheet)}${off ? " → 다름" : ""}` : "내역서에 합계 줄이 없음"}` };
    });
    const off = sums.filter((s) => s.off).length, none = sums.filter((s) => s.none).length;
    checks.push(check(off || none ? "warn" : "ok", "내역서: 금액 합계", off ? `${off}개 계약의 월별 합계가 내역서의 합계 줄과 다릅니다.` : none ? `${none}개 계약은 합계 줄이 없어 대조하지 못했습니다.` : `${sums.length}개 계약 모두 월별 합계가 내역서와 같습니다.`, sums.map((s) => s.text)));
  }
  return checks;
}

// 저장한 뒤의 모습을 미리 계산해 세 자료가 이어지는지 본다.
function linkChecks(plan) {
  const { assets, basis, contracts } = plan, items = applyContracts(contracts).items, rows = basis?.rows || DB.basis;
  if (!items.length || plan.files.every((f) => f.error)) return [];
  const list = assets ? [...assets.parsed.assets, ...assets.compared.gone, ...assets.compared.untouched] : DB.assets, known = new Map(list.map((a) => [a.code, a]));
  const { links, byAsset } = linkContracts(known, today(), items, rows), live = links.filter((l) => l.state !== "closed"), checks = [];
  plan.summary = [...new Set(items.map((i) => i.contract))].sort().map((name) => [name, summarize(links.filter((l) => l.item.contract === name)), DB.contract_items.filter((i) => i.contract === name).length]);
  const lacking = [!list.length && FILE_KIND.assets, !rows.length && FILE_KIND.basis].filter(Boolean);
  if (lacking.length) return [check("warn", "연결", `${lacking.join("과 ")}이 없어 자산과 잇지 못합니다. 함께 고르면 연결까지 검사합니다.`)];
  const where = (l) => `${l.item.contract} ${l.item.number} ${l.item.model_name}`, by = (key) => live.filter((l) => l.checks.includes(key));
  const report = (name, bad, good, wrong) => checks.push(check(bad.length ? "warn" : "ok", name, bad.length ? wrong : good, bad));
  const noBasis = by("no_basis").map(where), missing = [...by("not_in_itam"), ...by("unreadable")].map((l) => `${where(l)}: ${l.missing.join(", ") || "번호를 읽을 수 없음"}`), ended = by("ended").map(where);
  report("연결: 내역서 → 기준파일", noBasis, `계약 중인 ${comma(live.length)}건의 관리번호가 모두 기준파일에 있습니다.`, `관리번호 ${comma(noBasis.length)}건이 기준파일에 없습니다.`);
  report("연결: 기준파일 → 자산내역", missing, "기준파일의 자산번호가 모두 자산내역에 있습니다.", `${comma(missing.length)}건의 자산번호를 자산내역에서 찾지 못했습니다.`);
  const linked = live.filter((l) => l.codes.length), outside = new Map();
  for (const l of live) if (l.external) outside.set(l.external, (outside.get(l.external) || 0) + 1);
  checks.push(check(linked.length ? "ok" : "bad", "연결: 결과", linked.length ? `${comma(linked.length)}건이 ITAM 자산 ${comma(new Set(linked.flatMap((l) => l.codes)).size)}개와 이어지고, ${comma([...outside.values()].reduce((a, b) => a + b, 0))}건은 ITAM 이외 자산입니다.` : "자산과 이어지는 항목이 하나도 없습니다. 파일이 서로 맞는지 확인하세요.", [...outside].map(([k, n]) => `${k} ${comma(n)}건`)));
  report("상태: 기준파일과 내역서", ended, "종료 표시가 서로 맞습니다.", `${comma(ended.length)}건은 기준파일만 종료입니다. 계약 중으로 저장하고 계약 확인 필요에 표시합니다.`);
  const idle = [], twice = [];
  for (const [code, all] of byAsset) {
    const now = all.filter((l) => l.state !== "closed"), names = new Set(now.filter((l) => l.state === "active").map((l) => l.item.contract)), a = known.get(code);
    if (now.length && ["retired", "idle"].includes(stateOf(a.asset_status))) idle.push(`${code} ${a.name}: ${a.asset_status}`);
    if (names.size > 1) twice.push(`${code} ${a.name}: ${[...names].join(", ")}`);
  }
  report("상태: 계약 중인 자산", idle, "불용이나 유휴 자산이 계약에 들어 있지 않습니다.", `불용·유휴 자산 ${comma(idle.length)}개가 계약에 들어 있습니다. 해지를 검토하세요.`);
  report("상태: 계약 겹침", twice, "두 계약에 함께 든 자산이 없습니다.", `자산 ${comma(twice.length)}개가 여러 계약에 들어 있습니다.`);
  const numbers = new Set(items.map((i) => i.number)), only = [...new Set(rows.filter((r) => r.status !== "종료" && !numbers.has(r.number)).map((r) => `${r.number} (${r.status || "구분 없음"})`))];
  report("누락: 기준파일 → 내역서", only, "기준파일의 항목이 모두 내역서에 있습니다.", `기준파일에만 있는 관리번호가 ${comma(only.length)}건입니다. 내역서가 빠졌거나 아직 계약하지 않은 항목입니다.`);
  return checks;
}

// ── 저장 ──
async function savePlan(plan) {
  if (!isItam()) throw new Error("ITAM관리자만 저장할 수 있습니다.");
  if (plan.blocked) throw new Error("오류를 고친 뒤 올리세요.");
  if (missingParts(plan).length) throw new Error(`${missingParts(plan).join(", ")}을(를) 더 고르세요.`);
  await syncQuietly(); // 다른 기기에서 바꾼 자료를 먼저 받아 그 위에 저장한다.
  const names = [], before = {}, keep = (...tables) => { for (const t of tables) { before[t] = DB[t]; names.push(t); } };
  const done = [];
  if (plan.assets) {
    keep("assets", "amounts");
    const compared = compareAssets(plan.assets.parsed);
    applyAssets(plan.assets.parsed, compared);
    done.push(`IT자산내역(신규 ${comma(compared.created.length)}, 변경 ${comma(compared.changed.length)}, 엑셀에 없음 ${comma(compared.gone.length)})`);
  }
  if (plan.basis) { keep("basis"); DB.basis = plan.basis.rows; done.push(`기준파일 ${comma(DB.basis.length)}건`); }
  if (plan.contracts.length) {
    keep("contract_items", "contract_costs");
    const next = applyContracts(plan.contracts);
    DB.contract_items = next.items;
    DB.contract_costs = next.costs;
    done.push(`내역서 ${plan.contracts.map((c) => `${c.contract} ${comma(c.items.length)}건`).join(", ")}`);
  }
  cached = null;
  try { await saveTables(names, `엑셀 반영: ${done.join(" / ")}`); } catch (error) {
    Object.assign(DB, before); // 저장하지 못했으면 화면의 자료도 되돌린다.
    throw error;
  }
  return verifySaved(names);
}

// 저장한 암호화 파일을 다시 풀어 화면의 자료와 한 줄씩 같은지 본다.
async function verifySaved(names) {
  const rows = [];
  for (const name of names) {
    const { bytes } = await localGet("table:" + name), saved = await unpackTable(name, bytes, Session.keys), { columns } = TABLES[name];
    const same = saved.length === DB[name].length && saved.every((row, i) => columns.every((c) => JSON.stringify(row[c]) === JSON.stringify(DB[name][i][c] ?? "")));
    if (!same) throw new Error(`${TABLES[name].title}을(를) 저장했지만 다시 읽은 내용이 다릅니다. 다시 불러오세요.`);
    rows.push({ name, count: saved.length });
  }
  return rows;
}

// ── 화면 ──
function importScreen(view) {
  if (!isItam()) return empty("ITAM관리자만 쓸 수 있습니다.");
  if (view.source) return sourcePreview(view.source);
  if (view.saved) return savedScreen(view.saved);
  const { plan } = view, missing = missingParts(plan);
  const note = { assets: "54개 항목이 모두 있어야 합니다.", basis: "관리번호와 자산번호를 잇습니다. 새로 올리면 전체를 바꿉니다.", contract: `파일 이름은 '2026년_통신장비.xlsx'처럼 계약년도와 계약명이어야 합니다. 같은 계약만 바꿉니다.${contractNames().length ? ` 저장된 계약: ${contractNames().join(", ")}` : ""}` };
  const state = (p) => (p.files ? h`${chip("준비됨", "go")} ${p.kind === "contract" && `파일 ${p.files}개, `}${comma(p.count)}건` : p.saved ? h`${chip("저장된 자료 사용")} ${comma(p.saved)}건` : chip("파일 필요", "wait"));
  return h`<h1>엑셀 불러오기</h1><p class="lead">파일을 고르면 검사만 합니다. 세 자료가 준비된 뒤 아래 버튼을 눌러야 ${isConnected() ? "GitHub에 올립니다" : "저장합니다"}.</p>
  <h2>1. 파일 고르기</h2>
  <div class="upload"><label><strong>${plan ? "파일 더 고르기" : "파일 고르기"}</strong><br><span class="quiet">한 번에 골라도 되고 나눠서 골라도 됩니다. 종류는 앱이 구분합니다. 엑셀 원본은 올리지 않습니다.</span><br><input type="file" accept=".xls,.xlsx" multiple data-file="all"></label></div>
  ${table(["자료", "상태", "알아둘 점"], partsOf(plan).map((p) => h`<tr><th scope="row">${p.title}</th><td>${state(p)}</td><td>${note[p.kind]}</td></tr>`))}
  <h2>2. ${isConnected() ? "GitHub에 올리기" : "저장하기"}</h2>${uploadBox(plan, missing)}
  ${plan && planDetails(plan)}
  <h2>IT자산운영현황</h2><p>양식이 정해져 있지 않아 따로 올리고 제목을 연결합니다. 지금 ${comma(DB.operations.length)}건이 있습니다.</p><div class="upload"><label><strong>운영현황 고르기</strong><br><input type="file" accept=".xls,.xlsx" data-file="operations"></label></div>`;
}

function uploadBox(plan, missing) {
  const warn = plan?.checks.filter((c) => c.level === "warn").length, ready = plan && !plan.blocked && !missing.length;
  const text = !plan ? "파일을 먼저 고르세요." : plan.blocked ? "오류가 있어 올릴 수 없습니다. 아래에서 오류가 난 파일을 빼거나 고쳐서 다시 고르세요." : missing.length ? `더 골라야 할 자료: ${missing.join(", ")}` : warn ? `올릴 수 있습니다. 먼저 아래의 확인 항목 ${warn}개를 살펴보세요.` : "검사를 모두 통과했습니다.";
  return h`<p>${text}</p>${!isConnected() && h`<p class="message warning">GitHub에 연결하지 않아 이 기기에만 저장합니다. <a href="#/settings">GitHub에 연결하기</a></p>`}
  <div class="actions"><button class="button primary" data-do="save-plan"${!ready && new Safe(" disabled")}>${isConnected() ? "GitHub에 올리기" : "이 기기에 저장하기"}</button>${plan && h`<button class="button" data-do="cancel-import">고른 파일 모두 빼기</button>`}</div>`;
}

function planDetails({ files, checks, summary }) {
  const order = ["bad", "warn", "ok"].flatMap((level) => checks.filter((c) => c.level === level)); // 볼 것부터 위에 둔다.
  return h`<h2>고른 파일</h2>${table(["파일", "자료", "건수", ""], files.map((f, i) => h`<tr><td>${f.name}</td><td>${f.title}</td><td class="${f.error ? "" : "num"}">${f.error ? chip(...LEVEL.bad) : comma(f.count)}</td><td><button class="button" data-do="drop-file" data-n="${i}" aria-label="${f.name} 빼기">빼기</button></td></tr>`))}
  <h2>검사 결과</h2><p>${Object.keys(LEVEL).map((k) => h`${LEVEL[k][0]} <strong>${checks.filter((c) => c.level === k).length}</strong>&emsp;`)}</p>
  ${table(["결과", "검사", "내용"], order.map((c) => h`<tr><td>${chip(...LEVEL[c.level])}</td><th scope="row">${c.name}</th><td>${c.text}${c.details.length > 0 && h`<details${c.level === "bad" && new Safe(" open")}><summary>자세히 (${comma(c.details.length)})</summary><div><ul>${c.details.slice(0, 200).map((d) => h`<li>${d}</li>`)}</ul>${c.details.length > 200 && "처음 200건만 보입니다."}</div></details>`}</td></tr>`))}
  ${summary && h`<h2>올리면 이렇게 됩니다</h2>${summaryTable(summary)}`}`;
}

function savedScreen(rows) {
  const waiting = !isConnected() || rows.some((r) => Session.files[r.name]?.dirty);
  return h`<h1>${waiting ? "이 기기에 저장했습니다" : "GitHub에 올렸습니다"}</h1><p class="lead">저장한 파일을 다시 열어 내용이 같은지 확인했습니다.</p>
  ${waiting ? h`<p class="message warning">아직 GitHub에 올리지 못해 다른 기기에서는 볼 수 없습니다. ${isConnected() ? `${Session.note || ""} 위쪽의 동기화를 누르세요.` : "설정에서 GitHub에 연결하세요."}</p>` : ""}
  ${table(["저장한 자료", "건수", "이 기기", "GitHub"], rows.map(({ name, count }) => h`<tr><th scope="row">${TABLES[name].title}<br><span class="quiet">${tablePath(name)}</span></th><td class="num">${comma(count)}</td><td>${chip("확인함", "go")}</td><td>${isConnected() && !Session.files[name]?.dirty ? chip("올림", "go") : chip("대기", "wait")}</td></tr>`))}
  <div class="actions"><a class="button primary" href="#/contracts">통합보수정비 계약 보기</a><a class="button" href="#/checks">계약 확인 필요 보기</a><button class="button" data-do="cancel-import">더 불러오기</button></div>`;
}
