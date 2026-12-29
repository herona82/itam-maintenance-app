// 현업자산관리자의 일: 해지 대상, 추가 대상, 신규 자산 등록. ITAM관리자의 일: 신규 자산 승인.
"use strict";

// ── 대상 고르기 ──
const isPart = (asset) => asset.category_middle === "부품";
const isPaid = (r) => r.asset.maintenance_status === "유상" || r.contracts.some((c) => !c.end_on || c.end_on >= analysis().now);

// 유상 보수정비 중이고, EOS가 지났거나 내용연수가 지났거나 90일 안에 끝나는 자산.
// EOS/EOSL 정보가 없는 자산은 내용연수가 지났어도 뺀다. unknown이 true면 그렇게 빠진 자산을 돌려준다.
function removalTargets(unknown = false) {
  const { results, now } = analysis(), limit = addDays(now, SOON_DAYS), lifecycle = new Map(DB.lifecycle.map((l) => [l.product, l])), targets = [];
  for (const r of results) {
    if (!r.asset || isPart(r.asset) || stateOf(r.asset.asset_status) === "retired" || !isPaid(r)) continue;
    const a = r.asset, eol = lifecycle.get(productKey(a.manufacturer, a.model_name)), life = usefulLifeOf(a), reasons = [];
    const eos = eol?.eos_on || (a.eos_on && !isOddDate(a.eos_on) ? a.eos_on : "");
    if (unknown !== !(eos || eol?.eosl_on)) continue;
    if (eos && eos <= now) reasons.push({ code: "eos", on: eos, text: `EOS ${eos} 지남` });
    else if (!eos && eol?.eosl_on && eol.eosl_on <= now) reasons.push({ code: "eos", on: eol.eosl_on, text: `EOSL ${eol.eosl_on} 지남` });
    if (life && life.end < now) reasons.push({ code: "life_past", on: life.end, text: `내용연수 ${life.years}년 ${life.end} 지남` });
    else if (life && life.end <= limit) reasons.push({ code: "life_soon", on: life.end, text: `내용연수 ${life.years}년 ${life.end} 도래` });
    if (reasons.length) targets.push({ asset: a, reasons, on: reasons.map((x) => x.on).sort()[0] });
  }
  return targets.sort((a, b) => a.on.localeCompare(b.on));
}

// 사용 중이고 아직 유상이 아니며, 무상 보수정비가 오늘부터 90일 안에 끝나는 자산.
function additionTargets() {
  const { results, now } = analysis(), limit = addDays(now, SOON_DAYS);
  return results.filter((r) => r.asset && !isPart(r.asset) && stateOf(r.asset.asset_status) === "running" && !isPaid(r) && r.asset.maintenance_status !== "해지"
    && r.asset.maintenance_end >= now && r.asset.maintenance_end <= limit)
    .map((r) => ({ asset: r.asset, on: r.asset.maintenance_end, reasons: [{ code: "warranty", text: `무상 보수정비 ${r.asset.maintenance_end} 종료` }] }))
    .sort((a, b) => a.on.localeCompare(b.on));
}

const REMOVAL_REASON = { eos: "EOS 지남", life_past: "내용연수 지남", life_soon: "내용연수 3개월 이내" };
function filteredTargets(name) {
  const view = View[name] || {}, words = compact(view.q || "");
  return (name === "removal" ? removalTargets() : additionTargets()).filter(({ asset: a, reasons }) => (!view.dept || a.managing_department === view.dept)
    && (!view.reason || reasons.some((x) => x.code === view.reason)) && (!words || compact([a.code, a.name, a.manufacturer, a.model_name].join("|")).includes(words)));
}

// ── 신규 자산 등록과 승인 ──
// [이름, 종류, 필수, 도움말]. pick은 자산현황에 있는 값을 골라 넣을 수 있다.
const REQUEST_FORM = [
  ["name", "text", true], ["category_major", "pick", true], ["category_middle", "pick", true], ["category_minor", "pick", true],
  ["manufacturer", "pick", true], ["model_name", "text", true], ["serial_number", "text", false], ["acquired_on", "date", true, "내용연수를 세는 날입니다."],
  ["maintenance_start", "date", false], ["maintenance_end", "date", true, "무상 보수정비가 끝나는 날입니다."],
  ["managing_department", "pick", true], ["manager", "text", false], ["location", "text", true], ["service", "pick", false],
  ["code", "text", false, "아직 없으면 비워 두세요. ITAM관리자가 승인할 때 넣습니다."], ["note", "text", false],
];
const REQUEST_STATUS = { wait: ["승인 대기", "wait"], approved: ["승인됨", "go"], rejected: ["반려", "hot"], cancelled: ["취소", ""] };
// 승인 기록만 남고 자산이 빠졌으면(다른 기기의 자산현황으로 덮어쓴 경우) 다시 승인하도록 대기로 본다.
const requestStatus = (q) => (q.status === "approved" && !analysis().index.code.has(q.code) ? "wait" : q.status);
const waitingRequests = () => DB.requests.filter((q) => requestStatus(q) === "wait");

function readRequest(data, id, needCode) {
  const values = Object.fromEntries(REQUEST_FORM.map(([key]) => [key, String(data[key] ?? "").trim()]));
  for (const [key, , required] of REQUEST_FORM) if ((required || (needCode && key === "code")) && !values[key]) throw new Error(`${LABEL[key]}을(를) 입력하세요.`);
  for (const key of ["acquired_on", "maintenance_start", "maintenance_end"]) if (values[key] && isOddDate(values[key])) throw new Error(`${LABEL[key]}을(를) 확인하세요.`);
  if (values.maintenance_end < (values.maintenance_start || values.acquired_on)) throw new Error("보수유지종료일이 시작일이나 취득일보다 빠릅니다.");
  const serial = compact(values.serial_number), same = (x) => (values.code && compact(x.code) === compact(values.code)) || (serial.length >= 5 && compact(x.serial_number) === serial);
  const found = DB.assets.find(same) || DB.requests.find((q) => q.id !== id && requestStatus(q) === "wait" && same(q));
  if (found) throw new Error(`자산코드나 시리얼번호가 같은 자산이 이미 있습니다: ${found.name || found.code}`);
  return values;
}

function saveRequest(id, values) {
  let row = DB.requests.find((q) => q.id === id);
  if (!row) DB.requests.push((row = { id: crypto.randomUUID(), created_on: today(), reason: "" }));
  Object.assign(row, values, { updated_at: new Date().toISOString() });
  return row;
}

function assetFromRequest(q) {
  const asset = Object.fromEntries(TABLES.assets.columns.map((key) => [key, ""]));
  for (const [key] of REQUEST_FORM) asset[key] = q[key];
  return { ...asset, asset_type: "S", parent_code: q.code, asset_status: "사용", quantity: 1, registered_on: today(), maintenance_status: "무상" };
}

// ── 화면 ──
function targetScreen(name, view, title, lead, extra) {
  const all = name === "removal" ? removalTargets() : additionTargets(), rows = filteredTargets(name), nav = pager(view, rows.length, 30);
  const depts = [...new Set(all.map((t) => t.asset.managing_department))].filter(Boolean).sort();
  return h`<h1>${title}</h1><p class="lead">${lead}</p>${extra}
  <form class="filters" data-form="filter"><label>검색<input type="search" name="q" value="${view.q || ""}" placeholder="자산코드, 이름, 모델"></label>
  ${name === "removal" && h`<label>사유<select name="reason" data-change="filter">${options([["", "전체"], ...Object.entries(REMOVAL_REASON).map(([k, label]) => [k, `${label} (${comma(all.filter((t) => t.reasons.some((x) => x.code === k)).length)})`])], view.reason || "")}</select></label>`}
  <label>관리부서<select name="dept" data-change="filter">${options([["", "전체"], ...depts.map((d) => [d, d])], view.dept || "")}</select></label>
  <div class="actions"><button class="button">찾기</button></div></form>
  <div class="toolbar"><strong>${comma(rows.length)}건</strong><button class="button" data-do="export-targets" data-name="${name}"${!rows.length && new Safe(" disabled")}>엑셀로 저장</button></div>
  ${rows.length ? table(["자산", "모델", "관리부서", "사유"], pageOf(view, rows, 30).map(({ asset: a, reasons }) => h`<tr><td><a href="#/asset/${encodeURIComponent(a.code)}">${a.name || a.code}</a><br><span class="quiet">${a.code}</span></td><td>${a.model_name || "-"}<br><span class="quiet">${a.manufacturer}</span></td><td>${a.managing_department || "-"}<br><span class="quiet">${a.location}</span></td><td>${reasons.map((x) => h`${x.text}<br>`)}</td></tr>`)) : empty("조건에 맞는 자산이 없습니다.")}${nav}`;
}

function removalScreen(view) {
  const skipped = removalTargets(true).length;
  return targetScreen("removal", view, "해지 대상", "유상 보수정비 자산 중 EOS가 지났거나, 내용연수가 지났거나 3개월(90일) 안에 끝나는 자산입니다. EOS 정보가 없는 자산은 뺍니다.",
    skipped > 0 && h`<p class="message warning">내용연수는 해당하지만 EOS 정보가 없어 뺀 자산이 ${comma(skipped)}건 있습니다. ITAM관리자가 EOS/EOSL을 등록하면 목록에 나옵니다.</p>`);
}

const requestTable = (rows, action) => table(["신규 자산", "모델", "관리부서", "무상 종료", "상태"], rows.map((q) => {
  const status = requestStatus(q), open = action && (status === "wait" || status === "rejected");
  return h`<tr><td>${open ? h`<a href="#/register/${q.id}">${q.name}</a>` : status === "approved" ? h`<a href="#/asset/${encodeURIComponent(q.code)}">${q.name}</a>` : q.name}<br><span class="quiet">${q.code || "자산코드 없음"} · 등록 ${q.created_on}</span></td><td>${q.model_name}<br><span class="quiet">${q.manufacturer}</span></td><td>${q.managing_department}</td><td class="nowrap">${q.maintenance_end}</td><td>${chip(...REQUEST_STATUS[status])}${status === "rejected" && h`<br>${q.reason}`}</td></tr>`;
}));
const newestFirst = (rows) => [...rows].sort((a, b) => b.updated_at.localeCompare(a.updated_at));

const additionScreen = (view) => targetScreen("addition", view, "추가 대상", "무상 보수정비가 3개월(90일) 안에 끝나는 자산입니다. 새로 들어온 자산은 직접 등록해 추가합니다.", h`
  <h2>신규 자산 등록</h2><p>등록한 자산은 ITAM관리자가 승인하면 자산 현황에 들어갑니다.</p>${!isItam() && h`<p><a class="button primary" href="#/register">신규 자산 등록하기</a></p>`}
  ${DB.requests.length > 0 && requestTable(newestFirst(DB.requests), !isItam())}<h2>무상 보수정비 종료 예정</h2>`);

function requestsScreen() {
  const waiting = newestFirst(waitingRequests()), done = newestFirst(DB.requests.filter((q) => requestStatus(q) !== "wait"));
  return h`<h1>신규 자산 승인</h1><p class="lead">현업이 등록한 자산입니다. 승인하면 자산 현황에 들어가고 GitHub에 올라갑니다.</p>
  <h2>승인 대기 ${comma(waiting.length)}건</h2>${waiting.length ? requestTable(waiting, isItam()) : empty("승인을 기다리는 자산이 없습니다.")}
  ${done.length > 0 && h`<h2>처리한 자산</h2>${requestTable(done, false)}`}`;
}

function registerScreen(id) {
  const q = DB.requests.find((x) => x.id === id), status = q && requestStatus(q), back = isItam() ? "requests" : "addition";
  if ((id && !["wait", "rejected"].includes(status)) || (isItam() && status !== "wait")) return h`<h1>등록 내용을 열 수 없습니다</h1><p>이미 처리됐거나 없는 등록입니다.</p><a class="button" href="#/${back}">목록으로</a>`;
  const values = q || { category_major: "하드웨어" };
  const field = ([key, type, required, help]) => {
    const need = required || (isItam() && key === "code");
    return h`<label>${LABEL[key]}${need && " (필수)"}<input name="${key}" type="${type === "date" ? "date" : "text"}" value="${values[key] || ""}"${need && new Safe(" required")}${type === "pick" && h` list="pick-${key}"`} maxlength="200" autocomplete="off">${help && !(isItam() && key === "code") && h`<small>${help}</small>`}</label>
    ${type === "pick" && h`<datalist id="pick-${key}">${[...new Set(DB.assets.map((a) => a[key]))].filter(Boolean).sort().map((v) => h`<option value="${v}"></option>`)}</datalist>`}`;
  };
  return h`<p><a href="#/${back}">← 목록</a></p><h1>${isItam() ? "신규 자산 확인" : q ? "신규 자산 수정" : "신규 자산 등록"}</h1>
  ${status === "rejected" && h`<p class="message warning">반려 사유: ${q.reason}</p>`}<p class="lead">${isItam() ? "내용을 확인하고 자산코드를 넣어 승인하세요. 틀린 값은 고칠 수 있습니다." : "저장하면 ITAM관리자에게 승인 대기로 표시됩니다. 금액은 넣지 마세요."}</p>
  <form class="stack start" data-form="${isItam() ? "approve" : "register"}" data-id="${id}">${REQUEST_FORM.map(field)}<button class="button primary">${isItam() ? "승인하고 자산 현황에 넣기" : q ? "고쳐서 다시 등록" : "등록하기"}</button></form>
  ${isItam() && h`<h2>반려하기</h2><form class="stack start" data-form="reject" data-id="${id}"><label>반려 사유<textarea name="reason" rows="2" required maxlength="500"></textarea></label><button class="button">반려</button></form>`}
  ${!isItam() && status === "wait" && h`<button class="button" data-do="cancel-request" data-id="${id}">등록 취소</button>`}`;
}

// 홈에 보이는 할 일
function todoPart() {
  const waiting = waitingRequests().length;
  if (isItam()) return waiting > 0 && h`<div class="message warning connect"><span><strong>신규 자산 ${comma(waiting)}건</strong>이 승인을 기다립니다.</span><a class="button primary" href="#/requests">확인하기</a></div>`;
  return h`<h2>현업 담당자 업무</h2><div class="tabs">${[["removal", "해지 대상", removalTargets().length], ["addition", "추가 대상", additionTargets().length], ["addition", "신규 자산 승인 대기", waiting]].map(([to, label, count]) => h`<button data-do="open" data-to="${to}"><strong>${comma(count)}</strong>${label}</button>`)}</div><h2>대사 결과</h2>`;
}
