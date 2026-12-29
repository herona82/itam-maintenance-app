// 엑셀 불러오기: 파일 고르기 → 검사 → 저장 → 저장 확인. 검사에서는 자료를 바꾸지 않는다.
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

// files: [{ name, buffer }]. 읽지 못한 파일은 오류로 남기고 나머지도 끝까지 검사한다.
async function inspectFiles(files, progress = () => {}) {
  const plan = { assets: null, basis: null, contracts: [], files: [] };
  for (const { name, buffer } of files) {
    await progress(name);
    let kind = "";
    try {
      const book = openBook(buffer);
      kind = kindOf(book);
      if (!kind) throw new ExcelError("어떤 자료인지 알 수 없습니다. 제목 줄을 확인하세요. 운영현황은 아래 칸에서 따로 올립니다.");
      if (kind !== "contract" && plan[kind]) throw new ExcelError(`${FILE_KIND[kind]} 파일을 두 개 골랐습니다. 하나만 고르세요.`);
      if (kind === "assets") plan.assets = { name, parsed: readAssets(book) };
      else if (kind === "basis") plan.basis = { name, ...readBasis(book) };
      else {
        const read = readContract(book, name);
        if (plan.contracts.some((c) => c.contract === read.contract)) throw new ExcelError(`${read.contract} 파일을 두 개 골랐습니다. 하나만 고르세요.`);
        plan.contracts.push(read);
      }
      const count = kind === "assets" ? plan.assets.parsed.assets.length : kind === "basis" ? plan.basis.rows.length : plan.contracts.at(-1).items.length;
      plan.files.push({ name, kind, count, title: kind === "contract" ? plan.contracts.at(-1).contract : FILE_KIND[kind] });
    } catch (error) {
      if (!(error instanceof ExcelError)) throw error;
      plan.files.push({ name, kind, error: error.message, title: FILE_KIND[kind] || "알 수 없음" });
    }
  }
  plan.checks = [...fileChecks(plan), ...linkChecks(plan)];
  plan.blocked = plan.checks.some((c) => c.level === "bad");
  return plan;
}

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
  if (plan.blocked) throw new Error("오류를 고친 뒤 저장하세요.");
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
  if (view.plan) return planScreen(view.plan);
  if (view.saved) return savedScreen(view.saved);
  const now = [["IT자산내역", DB.assets.length, "54개 항목이 모두 있어야 합니다."], ["통합보수정비 기준파일", DB.basis.length, "관리번호와 자산번호를 잇습니다. 새로 올리면 전체를 바꿉니다."],
    ["통합보수정비 내역서", DB.contract_items.length, `파일 이름은 '2026년_통신장비.xlsx'처럼 계약년도와 계약명이어야 합니다. 같은 계약만 바꿉니다.${contractNames().length ? ` 지금: ${contractNames().join(", ")}` : ""}`]];
  return h`<h1>엑셀 불러오기</h1><p class="lead">자산내역, 기준파일, 내역서를 <strong>한 번에 모두</strong> 고르세요. 바뀐 파일만 골라도 됩니다.</p>
  <div class="upload"><label><strong>파일 고르기</strong><br><span class="quiet">종류는 앱이 알아서 구분합니다. 검사 결과를 본 뒤 저장하고, 엑셀 원본은 어디에도 올리지 않습니다.</span><br><input type="file" accept=".xls,.xlsx" multiple data-file="all"></label></div>
  ${table(["자료", "저장된 건수", "알아둘 점"], now.map(([title, n, text]) => h`<tr><th scope="row">${title}</th><td class="num">${comma(n)}</td><td>${text}</td></tr>`))}
  <h2>IT자산운영현황</h2><p>양식이 정해져 있지 않아 따로 올리고 제목을 연결합니다. 지금 ${comma(DB.operations.length)}건이 있습니다.</p><div class="upload"><label><strong>운영현황 고르기</strong><br><input type="file" accept=".xls,.xlsx" data-file="operations"></label></div>`;
}

function planScreen({ files, checks, summary, blocked }) {
  const count = (level) => checks.filter((c) => c.level === level).length;
  const order = ["bad", "warn", "ok"].flatMap((level) => checks.filter((c) => c.level === level)); // 볼 것부터 위에 둔다.
  return h`<h1>검사 결과</h1><p class="lead">아직 저장하지 않았습니다. 확인할 것을 보고 저장하세요.</p>
  <dl class="counts">${Object.keys(LEVEL).map((k) => h`<div><dt>${LEVEL[k][0]}</dt><dd>${count(k)}</dd></div>`)}</dl>
  ${blocked && h`<p class="message warning"><strong>오류가 있어 저장할 수 없습니다.</strong> 아래 오류를 고친 뒤 파일을 다시 고르세요.</p>`}
  <div class="actions">${!blocked && h`<button class="button primary" data-do="save-plan">확인했습니다, 저장하기</button>`}<button class="button" data-do="cancel-import">${blocked ? "파일 다시 고르기" : "취소"}</button></div>
  <h2>검사 항목</h2>${table(["결과", "검사", "내용"], order.map((c) => h`<tr><td>${chip(...LEVEL[c.level])}</td><th scope="row">${c.name}</th><td>${c.text}${c.details.length > 0 && h`<details${c.level === "bad" && new Safe(" open")}><summary>자세히 (${comma(c.details.length)})</summary><div><ul>${c.details.slice(0, 200).map((d) => h`<li>${d}</li>`)}</ul>${c.details.length > 200 && "처음 200건만 보입니다."}</div></details>`}</td></tr>`))}
  <h2>파일</h2>${table(["파일", "자료", "건수"], files.map((f) => h`<tr><td>${f.name}</td><td>${f.title}</td><td class="${f.error ? "" : "num"}">${f.error ? chip(...LEVEL.bad) : comma(f.count)}</td></tr>`))}
  ${summary && h`<h2>저장하면 이렇게 됩니다</h2>${summaryTable(summary)}`}`;
}

function savedScreen(rows) {
  const waiting = !isConnected() || rows.some((r) => Session.files[r.name]?.dirty);
  return h`<h1>저장했습니다</h1><p class="lead">저장한 파일을 다시 열어 내용이 같은지 확인했습니다.</p>
  ${waiting ? h`<p class="message warning">아직 GitHub에 올리지 못해 다른 기기에서는 볼 수 없습니다. ${isConnected() ? `${Session.note} 위쪽의 동기화를 누르세요.` : "설정에서 GitHub에 연결하세요."}</p>` : ""}
  ${table(["저장한 자료", "건수", "이 기기", "GitHub"], rows.map(({ name, count }) => h`<tr><th scope="row">${TABLES[name].title}<br><span class="quiet">${tablePath(name)}</span></th><td class="num">${comma(count)}</td><td>${chip("확인함", "go")}</td><td>${isConnected() && !Session.files[name]?.dirty ? chip("올림", "go") : chip("대기", "wait")}</td></tr>`))}
  <div class="actions"><a class="button primary" href="#/contracts">통합보수정비 계약 보기</a><a class="button" href="#/checks">계약 확인 필요 보기</a><button class="button" data-do="cancel-import">더 불러오기</button></div>`;
}
