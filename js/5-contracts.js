// 통합보수정비 계약. 내역서의 관리번호 → 기준파일의 자산번호 → 자산내역의 자산코드로 잇는다.
"use strict";

const monthOf = (iso) => iso.slice(0, 7);
const LINK_STATE = { active: ["계약 중", "go"], planned: ["시작 예정", "wait"], closed: ["해지·종료", ""] };
const LINK_CHECK = {
  not_in_itam: "자산내역에 없는 자산번호", unreadable: "자산번호를 읽을 수 없음", no_basis: "기준파일에 없는 관리번호", ended: "기준파일만 종료",
};
// 자산번호 칸에 번호 대신 '고객 자산', '임대장비'처럼 적었으면 그 말을, 비어 있으면 '자산번호 없음'을 ITAM 이외 자산의 구분으로 쓴다.
function externalOf(text) {
  if (!text) return "자산번호 없음";
  const word = text.replace(/\s/g, "").replace(/^고객사/, "고객");
  return /(자산|장비|임대)$/.test(word) ? word : "";
}

// 파일 이름 '2026년_통신장비.xlsx' → '2026년 통신장비'. Mac은 한글을 풀어서 적으므로 먼저 합친다.
function contractOf(fileName) {
  const m = /(20\d\d)\s*년[\s_-]*(.+?)(?:\s*\(\d+\))?\.xlsx?$/i.exec(fileName.normalize("NFC"));
  const name = m && m[2].replace(/[\s_]+/g, " ").trim();
  if (!name) throw new ExcelError(`'${fileName}'에서 계약년도와 계약명을 찾지 못했습니다. 파일 이름을 '2026년_통신장비.xlsx'처럼 바꾸세요.`);
  return `${m[1]}년 ${name}`;
}

// 자산번호 칸에는 여러 번호, '처음~끝' 범위, 메모가 섞여 있다.
function assetCodes(text, known) {
  const found = text.match(/[A-Z]{4}\d{16}|\d{20}/g) || [];
  if (!found.length) return text.split(/[\s,;]+/).filter((word) => word && known.has(word));
  if (text.includes("~") && found.length === 2 && found[0].slice(0, 10) === found[1].slice(0, 10)) {
    const from = Number(found[0].slice(10)), to = Number(found[1].slice(10));
    if (to > from && to - from < 500) return Array.from({ length: to - from + 1 }, (_, i) => found[0].slice(0, 10) + String(from + i).padStart(10, "0"));
  }
  return [...new Set(found)];
}

// 비고에 해지라고 적었으면 해지일. 날짜가 없으면 "0"(이미 해지)으로 본다.
function cancelledOn(note) {
  if (!note.includes("해지")) return "";
  const m = /(\d{2}|\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})/.exec(note);
  return m ? `${m[1].length === 2 ? "20" + m[1] : m[1]}-${pad(m[2])}-${pad(m[3])}` : "0";
}

function closedReason(item, status, now) {
  if (item.end_on && item.end_on < now) return { code: "expired", text: `계약이 ${item.end_on}에 끝났습니다.` };
  const on = cancelledOn(item.note);
  if (on && on <= now) return { code: "cancelled", text: on === "0" ? "내역서 비고에 해지로 적혀 있습니다." : `${on}에 해지했습니다.` };
  if (status === "종료" && item.below) return { code: "cancelled", text: "내역서의 해지·조정 목록에 있습니다." };
  if (status === "종료" && item.billed_until < monthOf(now)) return { code: "cancelled", text: "기준파일이 종료이고 이번 달부터 금액이 없습니다." };
  return null;
}

function linkContracts(known, now, items = DB.contract_items, basis = DB.basis) {
  const byNumber = new Map(), byAsset = new Map();
  // 같은 관리번호가 종료와 신규추가로 두 번 있으면 종료가 아닌 줄을 쓴다.
  for (const row of basis) if (!byNumber.has(row.number) || byNumber.get(row.number).status === "종료") byNumber.set(row.number, row);
  const links = items.map((item) => {
    const row = byNumber.get(item.number), text = row?.asset_no || "", all = assetCodes(text, known), codes = all.filter((c) => known.has(c));
    const closed = closedReason(item, row?.status, now), checks = [];
    const external = !row || all.length ? "" : externalOf(text);
    if (!row) checks.push("no_basis");
    else if (!all.length && !external) checks.push("unreadable");
    if (codes.length < all.length) checks.push("not_in_itam");
    if (row?.status === "종료") checks.push("ended");
    const link = {
      item, codes, external, missing: all.filter((c) => !known.has(c)), department: row?.department || "",
      state: closed ? "closed" : item.start_on > now ? "planned" : "active", closed, checks: closed ? [] : checks,
    };
    for (const code of codes) byAsset.set(code, [...(byAsset.get(code) || []), link]);
    return link;
  });
  return { links, byAsset };
}

const contractNames = () => [...new Set(DB.contract_items.map((i) => i.contract))].sort();
// 자산 한 건의 계약 상태: active, planned, closed, ""(계약 없음)
const contractState = (code) => ["active", "planned", "closed"].find((s) => (analysis().contracts.byAsset.get(code) || []).some((l) => l.state === s)) || "";
const inContract = (code) => ["active", "planned"].includes(contractState(code));

function summarize(links) {
  const live = links.filter((l) => l.state !== "closed"), dates = (key) => links.map((l) => l.item[key]).filter(Boolean).sort();
  return {
    rows: links.length, active: live.filter((l) => l.state === "active").length, planned: live.filter((l) => l.state === "planned").length, closed: links.length - live.length,
    linked: live.filter((l) => l.codes.length).length, assets: new Set(live.flatMap((l) => l.codes)).size, external: live.filter((l) => l.external).length,
    checks: live.filter((l) => l.checks.length).length, from: dates("start_on")[0] || "?", to: dates("end_on").at(-1) || "?",
  };
}

// ── 엑셀 읽기 ──
const NUMBER = /^\D{0,6}\d{2}-\d+/;
const monthHeader = (text) => { const m = /^(\d{2})년(\d{1,2})월$/.exec(text); return m ? `20${m[1]}-${pad(m[2])}` : ""; };

// 제목이 있는 시트를 찾아 [제목, 줄]로 돌려준다. 표지나 낙찰내역서처럼 제목이 없는 시트는 건너뛴다.
function sheetsWith(buffer, required) {
  const { sheets, date1904 } = openBook(buffer), found = [];
  for (const { name, rows } of sheets) {
    const at = rows.slice(0, 20).findIndex((r) => { const h = r.map(cleanHeader); return required.every((t) => h.includes(t)); });
    if (at >= 0) found.push({ name, header: rows[at].map(cleanHeader), rows: rows.slice(at + 1), first: at + 2, date1904 });
  }
  if (!found.length) throw new ExcelError(`한 줄에 ${required.map((t) => `'${t}'`).join(", ")} 제목이 있는 시트를 찾지 못했습니다.`);
  return found;
}
const cellOf = (header, cells) => (title) => { const i = header.indexOf(title); return i < 0 ? "" : toText(cells[i]); };

function readBasis(buffer) {
  const rows = [], sheets = sheetsWith(buffer, ["관리번호", "자산번호", "보수정비구분"]);
  for (const { header, rows: lines } of sheets) {
    for (const cells of lines) {
      const cell = cellOf(header, cells), number = cell("관리번호").replace(/\s/g, "");
      if (NUMBER.test(number)) rows.push({ number, status: cell("보수정비구분"), asset_no: cell("자산번호").replace(/^'/, ""), department: cell("관리부서") });
    }
  }
  if (!rows.length) throw new ExcelError("관리번호가 있는 줄이 없습니다.");
  return { rows, sheets: sheets.map((s) => s.name) };
}

function readContract(buffer, fileName) {
  const contract = contractOf(fileName), sheets = sheetsWith(buffer, ["관리번호", "보수정비시작일자", "보수정비종료일자"]);
  if (sheets.length > 1) throw new ExcelError(`'${fileName}'에 내역 시트가 여러 개 있습니다: ${sheets.map((s) => s.name).join(", ")}. 하나만 남기세요.`);
  const { header, rows, first, date1904, name: sheet } = sheets[0], items = [], costs = [], problems = [], below = new Set();
  const months = header.map((t, i) => [monthHeader(t), i]).filter(([m]) => m).sort((a, b) => a[0].localeCompare(b[0]));
  if (!months.length) throw new ExcelError(`'${fileName}'에서 월별 금액(예: 26년 05월) 제목을 찾지 못했습니다.`);
  const noteAt = header.findIndex((t) => t.startsWith("비고"));
  let total = false;
  rows.forEach((cells, index) => {
    const line = first + index, cell = cellOf(header, cells), number = cell("관리번호").replace(/\s/g, "");
    if (number.startsWith("합계")) total = true;
    const amounts = months.map(([month, i]) => {
      const [value, problem] = toNumber(cells[i]);
      if (problem && !total) problems.push(`${line}행: ${month} 금액 ${problem}`);
      return Number(value) || 0;
    });
    const cost = { contract, line, first_month: months[0][0], months: amounts, acquisition_amount: toNumber(cell("도입금액"))[0] };
    if (!NUMBER.test(number)) {
      // 할인처럼 기간과 금액은 있는데 관리번호가 없는 줄은 계약 합계에만 넣어 내역서 합계와 맞춘다. 기간도 없으면 합계 줄이다.
      const has = amounts.some((v) => v !== 0);
      if (has && !cell("보수정비시작일자")) total = true;
      if (!total && has) costs.push(cost);
      if (!total && (number || has || cell("모델명"))) problems.push(`${line}행: 관리번호가 없어 목록에서 뺐습니다. (${number.slice(0, 20) || "빈 값"})${has ? ` 금액 ${costTotal(cost).toLocaleString("ko-KR")}원은 계약 합계에만 넣었습니다.` : ""}`);
      return;
    }
    // 합계 아래에는 해지하거나 조정한 항목을 다시 적는다. 계약 내역에는 넣지 않고 표시만 한다.
    if (total) { below.add(number); return; }
    const date = (title) => {
      const [value, problem] = toDate(cells[header.indexOf(title)], date1904);
      if (problem || !value) problems.push(`${line}행: ${title} ${problem || "비어 있음"}`);
      return value;
    };
    const last = amounts.findLastIndex((v) => v !== 0);
    items.push({
      contract, line, number, start_on: date("보수정비시작일자"), end_on: date("보수정비종료일자"),
      service: [1, 2, 3].map((n) => cell(`업무구분_${n}`)).filter((t, i, all) => t && all.indexOf(t) === i).join(" > "), title: cell("업무설명"), asset_type: cell("자산유형"),
      manufacturer: cell("제조사"), model_name: cell("모델명"), serial_number: cell("시리얼번호"), center: cell("센터구분"), quantity: cell("도입수량"),
      note: noteAt < 0 ? "" : toText(cells[noteAt]), below: "", billed_until: last < 0 ? "" : months[last][0],
    });
    costs.push(cost);
  });
  if (!items.length) throw new ExcelError(`'${fileName}'에 관리번호가 있는 줄이 없습니다.`);
  // 달이 빠져 있으면 금액이 다른 달로 밀리므로 받지 않는다.
  months.forEach(([m], i) => { if (m !== monthAfter(months[0][0], i)) throw new ExcelError(`'${fileName}'의 월별 금액 제목이 ${m} 앞에서 빠졌거나 겹칩니다.`); });
  for (const item of items) if (below.has(item.number)) item.below = "Y";
  const seen = new Set();
  for (const { number, line } of items) { if (seen.has(number)) problems.push(`${line}행: 관리번호 ${number}가 두 번 있습니다.`); seen.add(number); }
  return { contract, fileName, sheet, items, costs, problems };
}

const monthAfter = (month, n) => { const [y, m] = month.split("-").map(Number), at = y * 12 + m - 1 + n; return `${Math.floor(at / 12)}-${pad((at % 12) + 1)}`; };
const costKey = (row) => row.contract + "|" + row.line;
const costIn = (cost, month) => cost.months.reduce((sum, v, i) => (monthAfter(cost.first_month, i) === month ? sum + v : sum), 0);
const costTotal = (cost) => cost.months.reduce((sum, v) => sum + v, 0);

function applyContracts(files) {
  const names = new Set(files.map((f) => f.contract)), others = (rows) => rows.filter((r) => !names.has(r.contract));
  return { items: [...others(DB.contract_items), ...files.flatMap((f) => f.items)], costs: [...others(DB.contract_costs), ...files.flatMap((f) => f.costs)] };
}

// ── 화면 ──
const contractChips = (links) => links.map((l) => h`${chip(...LINK_STATE[l.state])} ${l.item.contract}<br>`);
const contractCell = (code) => {
  const links = analysis().contracts.byAsset.get(code) || [], one = new Map(links.map((l) => [l.state + l.item.contract, l]));
  const live = [...one.values()].filter((l) => l.state !== "closed");
  return links.length ? contractChips(live.length ? live : [...one.values()]) : h`<span class="quiet">계약 없음</span>`;
};

const LINK_SCREENS = {
  contracts: { title: "통합보수정비 계약", file: "통합보수정비계약", all: () => true, kind: null },
  external: { title: "ITAM 이외 자산현황", file: "ITAM이외자산", all: (l) => Boolean(l.external) && l.state !== "closed", kind: ["구분", null, (l) => [l.external]] },
  checks: { title: "계약 확인 필요", file: "계약확인필요", all: (l) => l.checks.length > 0, kind: ["사유", Object.entries(LINK_CHECK), (l) => l.checks] },
};
function filteredLinks(name) {
  const view = View[name] || {}, { all, kind } = LINK_SCREENS[name], words = compact(view.q || "");
  return analysis().contracts.links.filter((l) => all(l) && (!view.contract || l.item.contract === view.contract) && (!view.state || l.state === view.state)
    && (!view.kind || kind[2](l).includes(view.kind)) && (!words || compact([l.item.number, l.item.title, l.item.manufacturer, l.item.model_name, l.item.serial_number, l.item.note, ...l.codes].join("|")).includes(words)));
}

const needFiles = () => (!DB.basis.length || !DB.contract_items.length) && h`<p class="message warning">${[!DB.basis.length && "기준파일", !DB.contract_items.length && "내역서"].filter(Boolean).join("과 ")}이 없어 계약 여부를 알 수 없습니다. ${isItam() ? h`<a href="#/import">엑셀 불러오기</a>에서 올리세요.` : "ITAM관리자가 올리면 보입니다."}</p>`;

function linkScreen(name, view, lead, top) {
  const { title, all, kind } = LINK_SCREENS[name], rows = filteredLinks(name), nav = pager(view, rows.length, 30);
  const base = analysis().contracts.links.filter(all), costs = isItam() && new Map(DB.contract_costs.map((c) => [costKey(c), c])), month = monthOf(analysis().now);
  return h`<h1>${title}</h1><p class="lead">${lead}</p>${needFiles()}${top}
  <form class="filters" data-form="filter"><label>검색<input type="search" name="q" value="${view.q || ""}" placeholder="관리번호, 업무, 모델, 비고"></label>
  ${kind && h`<label>${kind[0]}<select name="kind" data-change="filter">${options([["", "전체"], ...(kind[1] || [...new Set(base.map((l) => l.external))].sort().map((k) => [k, k])).map(([k, label]) => [k, `${label} (${comma(base.filter((l) => kind[2](l).includes(k)).length)})`])], view.kind || "")}</select></label>`}
  <label>계약<select name="contract" data-change="filter">${options([["", "전체"], ...contractNames().map((c) => [c, c])], view.contract || "")}</select></label>
  <label>상태<select name="state" data-change="filter">${options([["", "전체"], ...Object.entries(LINK_STATE).filter(([k]) => !kind || k !== "closed").map(([k, [label]]) => [k, label])], view.state || "")}</select></label>
  <div class="actions"><button class="button">찾기</button></div></form>
  <div class="toolbar"><strong>${comma(rows.length)}건</strong><button class="button" data-do="export-links" data-name="${name}"${!rows.length && new Safe(" disabled")}>엑셀로 저장</button></div>
  ${rows.length ? table(["관리번호", "모델", "자산", "상태", "비고", ...(costs ? ["이번 달 금액"] : [])], pageOf(view, rows, 30).map((l) => h`<tr><td class="nowrap">${l.item.number}<br><span class="quiet">${l.item.contract}</span></td>
    <td>${l.item.model_name || "-"}<br><span class="quiet">${[l.item.manufacturer, l.item.asset_type].filter(Boolean).join(" · ")}</span></td><td>${linkTarget(l)}<span class="quiet">${[l.item.title, l.department].filter(Boolean).join(" · ")}</span></td>
    <td class="nowrap">${chip(...LINK_STATE[l.state])}<br><span class="quiet">${l.item.start_on} ~<br>${l.item.end_on}</span></td><td>${l.checks.map((c) => h`${chip(LINK_CHECK[c], "wait")}<br>`)}${l.closed && h`${l.closed.text}<br>`}${l.item.note}</td>
    ${costs && h`<td class="num">${costs.has(costKey(l.item)) ? comma(Math.round(costIn(costs.get(costKey(l.item)), month))) : "-"}</td>`}</tr>`)) : empty("조건에 맞는 내역이 없습니다.")}${nav}`;
}

function linkTarget(l) {
  if (l.external) return h`${chip(l.external)}<br>`;
  const shown = l.codes.slice(0, 3).map((code) => h`<a href="#/asset/${encodeURIComponent(code)}">${analysis().index.code.get(code).name || code}</a><br>`);
  return h`${shown}${l.codes.length > 3 && h`외 ${l.codes.length - 3}건<br>`}${l.missing.length > 0 && h`<span class="quiet">없는 번호: ${l.missing.slice(0, 3).join(", ")}</span><br>`}${!l.codes.length && !l.missing.length && h`-<br>`}`;
}

function contractsScreen(view) {
  const { links } = analysis().contracts, month = monthOf(analysis().now), costs = isItam();
  const sum = (name, of) => comma(Math.round(DB.contract_costs.filter((c) => c.contract === name).reduce((n, c) => n + of(c), 0)));
  const heads = ["계약", "계약 중", "시작 예정", "해지·종료", "ITAM 자산", "ITAM 이외", "확인 필요", ...(costs ? ["이번 달 금액", "전체 금액", ""] : [])];
  const top = links.length > 0 && h`${table(heads, contractNames().map((name) => {
    const s = summarize(links.filter((l) => l.item.contract === name));
    return h`<tr><th scope="row">${name}<br><span class="quiet nowrap">${s.from} ~ ${s.to}</span></th>${[s.active, s.planned, s.closed, s.assets, s.external, s.checks].map((n) => h`<td class="num">${comma(n)}</td>`)}
    ${costs && h`<td class="num">${sum(name, (c) => costIn(c, month))}</td><td class="num">${sum(name, costTotal)}</td><td><button class="button" data-do="remove-contract" data-name="${name}">빼기</button></td>`}</tr>`;
  }))}<p class="quiet">ITAM 자산은 자산 수, 나머지는 내역서의 줄 수입니다.${costs && " 금액은 내역서의 월별 금액을 더한 값입니다."}</p><h2>계약 내역</h2>`;
  return linkScreen("contracts", view, "내역서의 관리번호를 기준파일로 자산과 이었습니다. 자산 엑셀의 '유상' 표시는 쓰지 않습니다.", top);
}
const externalScreen = (view) => linkScreen("external", view, "내역서에는 있지만 ITAM 자산이 아닌 항목입니다. 고객·임대 자산과 기준파일에 자산번호가 없는 항목입니다.");
const checksScreen = (view) => linkScreen("checks", view, "계약에는 들어 있지만 자산번호를 찾을 수 없거나 두 파일의 내용이 다른 항목입니다. 기준파일을 고쳐 다시 올리면 사라집니다.");

function assetContracts(code) {
  const links = analysis().contracts.byAsset.get(code) || [], month = monthOf(analysis().now), costs = isItam() && new Map(DB.contract_costs.map((c) => [costKey(c), c]));
  return h`<h2>통합보수정비 계약</h2>${links.length ? table(["계약", "기간", "상태", "비고", ...(costs ? ["이번 달 금액", "전체 금액"] : [])], links.map((l) => {
    const cost = costs && costs.get(costKey(l.item));
    return h`<tr><td>${l.item.contract}<br><span class="quiet">${l.item.number}${l.codes.length > 1 && ` · 자산 ${l.codes.length}개 묶음`}</span></td><td class="nowrap">${l.item.start_on} ~ ${l.item.end_on}</td><td>${chip(...LINK_STATE[l.state])}${l.closed && h`<br>${l.closed.text}`}${l.checks.map((c) => h`<br>${LINK_CHECK[c]}`)}</td><td>${l.item.note || "-"}</td>
    ${costs && h`<td class="num">${cost ? comma(Math.round(costIn(cost, month))) : "-"}</td><td class="num">${cost ? comma(Math.round(costTotal(cost))) : "-"}</td>`}</tr>`;
  })) : h`<p>계약 내역서에 없는 자산입니다.</p>`}`;
}

const summaryTable = (rows) => table(["계약", "내역", "계약 중", "시작 예정", "해지·종료", "ITAM 자산 연결", "ITAM 이외", "확인 필요"], rows.map(([name, s, was]) => h`<tr><th scope="row">${name}${was != null && h`<br><span class="quiet">지금 ${comma(was)}건</span>`}</th>${[s.rows, s.active, s.planned, s.closed, s.linked, s.external, s.checks].map((n) => h`<td class="num">${comma(n)}</td>`)}</tr>`));

function contractPreview({ files, basis }) {
  const next = files ? applyContracts(files).items : DB.contract_items, { index, now } = analysis(), { links } = linkContracts(index.code, now, next, basis?.rows || DB.basis);
  const names = [...new Set((files || next).map((x) => x.contract))].sort(), problems = files ? files.flatMap((f) => f.problems.map((p) => `${f.contract} ${p}`)) : [];
  return h`<h1>반영할 내용 확인</h1><p class="lead">${files ? files.map((f) => `${f.fileName} (시트 '${f.sheet}')`).join(", ") : `${basis.fileName} · 시트 ${basis.sheets.join(", ")} · 관리번호 ${comma(basis.rows.length)}건`}</p>
  ${names.length ? summaryTable(names.map((name) => [name, summarize(links.filter((l) => l.item.contract === name)), files && DB.contract_items.filter((i) => i.contract === name).length])) : h`<p>내역서를 올리면 이 기준파일로 자산과 잇습니다.</p>`}
  ${files && !DB.basis.length && h`<p class="message warning">기준파일이 없어 아직 자산과 잇지 못합니다. 기준파일도 올리세요.</p>`}
  ${files && h`<p>같은 이름의 계약은 새 파일로 바꾸고, 다른 계약은 그대로 둡니다. 금액은 ITAM관리자만 볼 수 있게 따로 저장합니다.</p>`}
  <div class="actions"><button class="button primary" data-do="${files ? "apply-contracts" : "apply-basis"}">확인했습니다, 반영하기</button><button class="button" data-do="cancel-import">취소</button></div>
  ${problems.length > 0 && h`<h2>살펴볼 줄 ${comma(problems.length)}건</h2><ul>${problems.slice(0, 100).map((p) => h`<li>${p}</li>`)}</ul>`}`;
}
