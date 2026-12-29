// 화면. 자료를 HTML로 그린다. h`...` 안의 값은 모두 자동으로 안전하게 바뀐다(HTML 이스케이프).
"use strict";

class Safe { constructor(text) { this.text = text; } }
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const render = (v) => (v == null || v === false ? "" : v instanceof Safe ? v.text : Array.isArray(v) ? v.map(render).join("") : escapeHtml(v));
const h = (parts, ...values) => new Safe(parts.reduce((out, part, i) => out + render(values[i - 1]) + part));

const View = {}; // 화면마다 고른 조건. 다른 화면에 갔다 와도 남는다.
const comma = (n) => Number(n || 0).toLocaleString("ko-KR");
const isItam = () => Session.role === "itam";
const ROLE = { itam: "ITAM관리자", biz: "현업자산관리자" };
const chip = (text, tone = "") => h`<span class="chip ${tone}">${text}</span>`;
const options = (list, chosen) => list.map(([value, label]) => h`<option value="${value}"${value === chosen && new Safe(" selected")}>${label}</option>`);
const table = (heads, rows) => h`<div class="table-wrap"><table><thead><tr>${heads.map((t) => h`<th scope="col">${t}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>`;
const empty = (text) => h`<p class="notice">${text}</p>`;

// 역할마다 보이는 메뉴와 순서. 여기 없는 화면은 주소를 직접 넣어도 홈이 열린다.
const COMMON_MENU = ["관리", [["history", "작업 이력"], ["settings", "설정"], ["guide", "사용 안내"]]];
const MENU = {
  biz: [["업무", [["home", "홈"], ["assets", "자산 현황"], ["removal", "해지 대상"], ["addition", "추가 대상"], ["reconcile", "대사·추천"]]], COMMON_MENU],
  itam: [
    ["업무", [["home", "홈"], ["assets", "자산 현황"], ["external", "ITAM 이외 자산현황"], ["reconcile", "대사·추천"], ["contracts", "통합보수정비 현황"], ["checks", "계약 확인 필요"], ["requests", "신규 자산 승인"]]],
    ["기준 자료", [["eos", "EOS/EOSL"], ["life", "내용연수"], ["import", "엑셀 불러오기"]]],
    COMMON_MENU,
  ],
};
const menuKeys = (role) => new Set(MENU[role].flatMap(([, items]) => items.map(([key]) => key)));

// 자산 목록은 모두 이 일곱 칸으로 시작한다. 나머지 칸은 화면마다 뒤에 붙인다.
const ASSET_HEADS = [["취득일", "acquired_on"], ["자산명", "label"], ["대분류", "category_major"], ["중분류", "category_middle"], ["소분류", "category_minor"], ["단위업무", "business_unit"], ["사용부서", "using_department"]];
// 자산명은 대부분 '업무_가동_소분류'라 다른 칸과 겹친다. 목록에서는 모델명을 쓰고, 모델명이 없으면 자산명에서 겹치는 말을 뺀다.
const assetLabel = (a) => a.model_name || String(a.name || "").split("_").map((x) => x.trim())
  .filter((x) => x && !["가동", "미사용", a.category_major, a.category_middle, a.category_minor, a.business_unit].includes(x)).join(" ") || "모델명 없음";
const assetLink = (a) => h`<a href="#/asset/${encodeURIComponent(a.code)}">${assetLabel(a)}</a>`;
const assetCells = (a, title = assetLink(a)) => h`<td class="nowrap">${a.acquired_on || "-"}</td><td>${title}${a.manufacturer && h`<br><span class="quiet">${a.manufacturer}</span>`}</td>
  <td>${a.category_major || "-"}</td><td>${a.category_middle || "-"}</td><td>${a.category_minor || "-"}</td><td>${a.business_unit || "-"}</td><td>${a.using_department || "-"}${a.managing_department && a.managing_department !== a.using_department && h`<br><span class="quiet">관리 ${a.managing_department}</span>`}</td>`;
const assetTable = (view, heads, rows) => h`<div class="asset-table table-wrap"><table><thead><tr>${[...ASSET_HEADS, ...heads].map(([label, key]) => {
  if (!key) return h`<th scope="col">${label}</th>`;
  const now = view.sort === key && (view.down ? "descending" : "ascending");
  return h`<th scope="col" aria-sort="${now || "none"}"><button class="sort" data-do="sort" data-key="${key}">${label}<span aria-hidden="true">${now ? (view.down ? "▼" : "▲") : "↕"}</span></button></th>`;
})}</tr></thead><tbody>${rows}</tbody></table></div>`;

// 고른 칸으로 정렬한다. 빈칸은 어느 방향이든 뒤에 둔다. 화면, 엑셀, AI 검토가 같은 순서를 쓴다.
const collator = new Intl.Collator("ko", { numeric: true });
function sortAssets(view, rows, assetOf = (row) => row) {
  if (!view.sort) return rows;
  const value = { label: assetLabel, contract: (a) => LINK_STATE[contractState(a.code)]?.[0] || "계약 없음" }[view.sort] || ((a) => a[view.sort]);
  return rows.map((row) => [String(value(assetOf(row)) ?? ""), row])
    .sort(([a], [b]) => (!a || !b ? (a ? -1 : b ? 1 : 0) : collator.compare(a, b) * (view.down ? -1 : 1))).map(([, row]) => row);
}

function pager(view, total, size) {
  const pages = Math.max(1, Math.ceil(total / size));
  view.page = Math.min(Math.max(1, view.page || 1), pages);
  if (pages === 1) return "";
  return h`<nav class="pager" aria-label="페이지"><button class="button" data-do="page" data-step="-1"${view.page === 1 && new Safe(" disabled")}>이전</button><span>${comma(view.page)} / ${comma(pages)}쪽</span><button class="button" data-do="page" data-step="1"${view.page === pages && new Safe(" disabled")}>다음</button></nav>`;
}
const pageOf = (view, rows, size) => rows.slice((view.page - 1) * size, view.page * size);

// ── 시작 ──
const fold = (title, body, open) => h`<details${open && new Safe(" open")}><summary>${title}</summary><div>${body}</div></details>`;
const link = (url, text) => h`<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const tokenHelp = (open) => fold("토큰 만드는 방법", h`<ol><li>${link("https://github.com/settings/personal-access-tokens/new", "GitHub의 토큰 만들기 화면")}을 엽니다.</li><li>Token name에 기기 이름(예: PC, 아이패드)을 적고, Expiration은 90일 이내로 정합니다.</li><li>Repository access에서 <strong>Only select repositories</strong>를 고르고 자료가 있는 비공개 저장소만 선택합니다.</li><li>Permissions에 <strong>Contents</strong>를 추가하고 <strong>Read and write</strong>로 바꿉니다.</li><li>Generate token을 누르고, 나온 토큰 옆의 복사 단추를 눌러 앱의 토큰 칸에 붙여넣습니다.</li></ol><p>토큰은 만들 때 한 번만 보입니다. 잃어버렸거나 만료됐으면 ${link("https://github.com/settings/personal-access-tokens", "토큰 목록")}에서 이름을 누르고 <strong>Regenerate token</strong>으로 새 값을 받습니다. 이전 값을 쓰던 기기에는 새 값을 다시 넣습니다.</p>`, open);

function startScreen(hasKeys) {
  const connect = h`<form class="stack" data-form="join">
    <label>GitHub 저장소<input name="repo" required placeholder="계정/저장소" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
    <label>GitHub 토큰<input name="token" type="password" required autocomplete="off"><small>이 저장소의 Contents 읽기·쓰기 권한만 준 토큰</small></label>
    <label>포탈 비밀번호<input name="password" type="password" required autocomplete="current-password"></label>
    <button class="button primary">연결하기</button></form>`;
  if (hasKeys) {
    return h`<div class="start"><h1>IT자산 통합보수정비</h1><p class="lead">비밀번호에 따라 역할이 정해집니다.</p>
      <form class="stack" data-form="unlock"><label>비밀번호<input name="password" type="password" required autofocus autocomplete="current-password"></label><button class="button primary">열기</button></form>
      <details><summary>비밀번호를 잊었거나 다른 자료에 연결할 때</summary><div><p>현업자산관리자 비밀번호를 잊었으면 ITAM관리자가 설정에서 새로 정합니다. 그다음 아래 단추로 이 기기를 비우고 새 비밀번호로 다시 연결하세요. ITAM관리자 비밀번호는 되살릴 수 없습니다.</p><p>이 기기에 저장된 자료를 지우고 처음 화면으로 돌아갑니다. GitHub의 자료는 지워지지 않습니다.</p><button class="button" data-do="forget">이 기기의 자료 지우기</button></div></details></div>`;
  }
  return h`<div class="start"><h1>IT자산 통합보수정비</h1><p class="lead">GitHub의 자료에 연결합니다. 이 기기에서 한 번만 하면 됩니다.</p>${connect}${tokenHelp()}</div>`;
}

function frame(route, body) {
  const dirty = dirtyTables().length;
  const state = !isConnected() ? "GitHub 연결 필요" : dirty ? "GitHub에 올리지 않은 변경 있음" : Session.note ? "GitHub 연결 안 됨" : "GitHub와 같음";
  return h`<header class="top"><a class="brand" href="#/home">IT자산 통합보수정비</a><div class="who"><span class="state">${state}</span>${isConnected() && h`<button class="button" data-do="sync">동기화</button>`}<span>${ROLE[Session.role]}</span><button class="button" data-do="lock">로그아웃</button></div></header>
  <div class="body"><nav class="menu" aria-label="주 메뉴">${MENU[Session.role].map(([group, items]) => h`<p class="group">${group}</p>${items.map(([key, title]) => h`<a href="#/${key}"${key === route && new Safe(' aria-current="page"')}>${title}${key === "requests" && waitingRequests().length > 0 && h` <span class="badge" aria-label="승인 대기">${waitingRequests().length}</span>`}</a>`)}`)}</nav>
  <main>${!isConnected() && route !== "settings" && h`<div class="message warning connect"><span><strong>자료가 이 기기에만 있습니다.</strong> GitHub에 연결해야 다른 PC와 아이패드에서 볼 수 있습니다.</span><a class="button primary" href="#/settings">GitHub에 연결하기</a></div>`}${Session.note && h`<p class="message warning">${Session.note} 이 기기에는 저장돼 있습니다.</p>`}${body}</main></div>`;
}

// ── 홈 ──
function homeScreen() {
  if (!DB.assets.length) {
    return h`<h1>자산 엑셀을 먼저 불러오세요</h1><p class="lead">불러오면 조회와 추천을 바로 쓸 수 있습니다.</p>${isItam() ? h`<a class="button primary" href="#/import">엑셀 불러오기</a>` : empty("ITAM관리자가 엑셀을 불러오면 보입니다.")}`;
  }
  const { counts } = analysis();
  const done = eosProducts(), known = new Set(DB.lifecycle.map((l) => l.product)), covered = done.filter((p) => known.has(p.key)).length;
  const work = [
    ["자료 대사와 추천", "규칙 + LLM", "자산내역, 기준파일, 내역서를 비교해 편입·해지·변경을 근거와 함께 추천", "추천을 확인하고 결정", "reconcile"],
    ["EOS/EOSL 조사", "AI Agent", "제조사 자료를 스스로 검색해 날짜, 근거 문장, 출처를 제안", "출처를 열어 확인하고 반영", "eos"],
    ["모델명 짝 찾기", "LLM", "내역서와 자산내역에 다르게 적힌 같은 모델을 찾아 제안", "맞는 짝만 승인", "reconcile"],
    ["추천 검토 의견", "LLM", "추천의 근거를 다시 읽고 우선순위와 의견을 작성", "의견을 참고해 결정", "reconcile"],
  ];
  return h`<h1>무엇을 결정할까요?</h1><p class="lead">사용 중 자산과 계약을 비교한 결과입니다. 기준일 ${analysis().now}</p>
  ${todoPart()}<div class="tabs">${["ADD", "REMOVE", "CHANGE", "CHECK"].map((k) => h`<button data-do="open-rec" data-rec="${k}"><strong>${comma(counts[k])}</strong>${REC[k][0]}</button>`)}</div>
  ${needFiles()}
  <h2>AI가 돕는 업무</h2><p class="quiet">AI가 찾고 정리해 제안하면, 사람이 확인하고 결정합니다.</p>
  ${table(["기능", "AI가 하는 일", "사람이 하는 일"], work.filter((w) => isItam() || w[4] === "reconcile").map((w) => h`<tr><th scope="row"><a href="#/${w[4]}">${w[0]}</a> ${chip(w[1], "ai")}</th><td>${w[2]}</td><td>${w[3]}</td></tr>`))}
  <h2>자료 현황</h2>
  <dl class="counts"><div><dt>IT자산내역</dt><dd>${comma(DB.assets.length)}</dd></div><div><dt>기준파일</dt><dd>${comma(DB.basis.length)}</dd></div><div><dt>계약 내역서</dt><dd>${comma(contractNames().length)}개 · ${comma(DB.contract_items.length)}건</dd></div><div><dt>EOS/EOSL 확인한 모델</dt><dd>${comma(covered)} / ${comma(done.length)}</dd></div></dl>`;
}

// ── 대사·추천 ──
let cached = null;
function analysis() {
  if (cached) return cached;
  cached = reconcile();
  cached.counts = { ADD: 0, REMOVE: 0, CHANGE: 0, CHECK: 0, LONG: 0, KEEP: 0, NONE: 0 };
  for (const r of cached.results) cached.counts[r.recommendation] += 1;
  cached.byId = new Map(cached.results.map((r) => [r.id, r]));
  return cached;
}

function filteredResults(view) {
  const words = compact(view.q || "");
  return sortAssets(view, analysis().results.filter((r) => {
    if (r.recommendation !== view.rec) return false;
    if (view.reason && !r.reasons.some((x) => x.code === view.reason)) return false;
    const s = r.asset;
    if (view.dept && s.managing_department !== view.dept) return false;
    return !words || compact([s.code, s.name, s.manufacturer, s.model_name].join("")).includes(words);
  }), (r) => r.asset);
}

// 확인 필요를 원인별, 부서별로 센다. 표의 이름을 누르면 아래 목록이 걸러진다.
function countCauses(rows) {
  const causes = new Map(), depts = new Map();
  for (const r of rows) {
    const cause = causeOf(r), dept = r.asset.managing_department || "부서 없음";
    causes.set(cause, (causes.get(cause) || 0) + 1);
    if (!depts.has(dept)) depts.set(dept, new Map());
    depts.get(dept).set(cause, (depts.get(dept).get(cause) || 0) + 1);
  }
  const most = (map) => [...map].sort((a, b) => b[1] - a[1]);
  return { causes: most(causes), depts: [...depts].map(([name, map]) => ({ name, map, total: [...map.values()].reduce((a, b) => a + b, 0), top: most(map)[0] })).sort((a, b) => b.total - a.total) };
}

function checkPart(view, rows) {
  const { causes } = countCauses(view.dept ? rows.filter((r) => r.asset.managing_department === view.dept) : rows), { depts } = countCauses(rows);
  const pick = (key, value, text) => h`<button class="link" data-do="pick" data-key="${key}" data-value="${value}">${text}</button>`;
  return h`<h2>무엇을 하면 풀리나${view.dept && `: ${view.dept}`}</h2>
  ${table(["원인", "건수", "할 일", "고칠 곳"], causes.map(([code, n]) => h`<tr><td>${pick("reason", code, REASON[code])}</td><td>${comma(n)}</td><td>${FIX[code][0]}</td><td class="nowrap">${FIX[code][1]}</td></tr>`))}
  ${fold(`부서별 건수 (${depts.length}개 부서)`, table(["관리부서", "건수", "가장 많은 원인"], depts.map((d) => h`<tr><td>${d.name === "부서 없음" ? d.name : pick("dept", d.name, d.name)}</td><td>${comma(d.total)}</td><td>${REASON[d.top[0]]} (${comma(d.top[1])})</td></tr>`)))}
  <h2>자산 목록</h2>`;
}

const DECISIONS = { biz: [["", "의견 없음"], ["agree", "동의"], ["hold", "보류"]], itam: [["", "미정"], ["confirm", "확정"], ["reject", "제외"]] };
const decisionOf = (r) => DB.decisions.find((d) => d.id === r.id && d.recommendation === r.recommendation);

function reconcileScreen(view) {
  view.rec ||= "ADD";
  const { counts, results, now } = analysis(), inRec = results.filter((r) => r.recommendation === view.rec);
  const reasons = new Map(), depts = new Set();
  for (const r of inRec) { for (const x of r.reasons) reasons.set(x.code, (reasons.get(x.code) || 0) + 1); depts.add(r.asset.managing_department); }
  const rows = filteredResults(view), nav = pager(view, rows.length, 30), unmatched = isItam() ? modelRequest(results).length : 0;
  return h`<h1>대사·추천 ${chip("규칙 + LLM", "ai")}</h1><p class="lead">판정은 정해진 규칙으로 계산합니다. 기준일 ${now}</p>${needFiles()}
  <div class="tabs">${Object.keys(REC).map((k) => h`<button data-do="rec" data-rec="${k}" aria-pressed="${k === view.rec}"><strong>${comma(counts[k])}</strong>${REC[k][0]}</button>`)}</div>
  ${view.rec === "LONG" && h`<p class="message">사용 중이지만 무상보증이 끝난 지 1년이 넘었고 이번 내역서에 없는 자산입니다. 편입할 자산이 있으면 자산을 눌러 검토 결과에 남기세요.</p>`}${view.rec === "CHECK" && inRec.length > 0 && checkPart(view, inRec)}
  <form class="filters" data-form="filter"><label>검색<input type="search" name="q" value="${view.q || ""}" placeholder="자산코드, 이름, 모델"></label>
  <label>사유<select name="reason" data-change="filter">${options([["", "전체"], ...[...reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, `${REASON[k]} (${comma(n)})`])], view.reason || "")}</select></label>
  <label>관리부서<select name="dept" data-change="filter">${options([["", "전체"], ...[...depts].filter(Boolean).sort().map((d) => [d, d])], view.dept || "")}</select></label>
  <div class="actions"><button class="button">찾기</button></div></form>
  <div class="toolbar"><strong>${comma(rows.length)}건</strong><button class="button" data-do="export-rec"${!rows.length && new Safe(" disabled")}>${view.rec === "CHECK" ? "확인 요청 엑셀로 저장" : "엑셀로 저장"}</button>
  ${isItam() && h`<button class="button" data-do="ai-review"${!rows.length && new Safe(" disabled")}>이 쪽을 AI로 검토</button>`}${unmatched > 0 && h`<button class="button" data-do="ai-model">AI로 모델명 짝 찾기 (${unmatched})</button>`}</div>
  ${rows.length ? assetTable(view, [["추천 근거"], ["검토"]], pageOf(view, rows, 30).map((r) => {
    const s = r.asset, d = decisionOf(r);
    return h`<tr>${assetCells(s, h`<button class="link" data-do="open-result" data-id="${r.id}">${assetLabel(s)}</button>`)}
    <td class="reason">${r.reasons.map((x) => h`${x.text}<br>`)}${r.replace && chip("교체 검토", "hot")}</td>
    <td class="nowrap">${d?.itam ? chip(DECISIONS.itam.find((x) => x[0] === d.itam)[1], d.itam === "confirm" ? "go" : "") : d?.biz ? h`현업 ${DECISIONS.biz.find((x) => x[0] === d.biz)[1]}` : h`<span class="quiet">미정</span>`}</td></tr>`;
  })) : empty("조건에 맞는 자산이 없습니다.")}${nav}`;
}

function resultScreen(id) {
  const r = analysis().byId.get(id);
  if (!r) return h`<h1>결과를 찾을 수 없습니다</h1><p>자료가 바뀌어 다시 계산됐습니다.</p><a class="button" href="#/reconcile">목록으로</a>`;
  const s = r.asset, d = decisionOf(r) || {}, [label, tone] = REC[r.recommendation], con = r.diffs[0]?.row || r.contracts.find((c) => c.state !== "closed") || r.contracts[0], base = con && DB.basis.find((b) => b.number === con.number);
  const life = usefulLifeOf(s), eol = DB.lifecycle.find((l) => l.product === productKey(s.manufacturer, s.model_name));
  const compareRow = (title, a, b, c) => h`<tr><th scope="row">${title}</th><td>${a || "-"}</td><td>${b || "-"}</td><td>${c || "-"}</td></tr>`;
  return h`<p><a href="#/reconcile">← 대사·추천 목록</a></p><h1>${s.name || s.model_name || "이름 없음"} ${chip(label, tone)} ${r.replace && chip("교체 검토", "hot")}</h1><p class="lead">${s.code || "자산코드 없음"} · ${s.manufacturer} ${s.model_name}</p>
  <h2>추천 근거</h2><ul>${r.reasons.map((x) => h`<li>${x.text}</li>`)}</ul>
  ${d.opinion && h`<h2>AI 검토 의견 ${chip("LLM", "ai")}</h2><blockquote>${d.opinion}</blockquote>`}
  <h2>세 자료 비교</h2>${table(["항목", "IT자산내역", "기준파일", "통합보수정비 내역서"], [
    compareRow("상태", s.asset_status, base?.status, con && `${con.contract} · ${LINK_STATE[con.state][0]} (${con.start_on || "?"} ~ ${con.end_on || "?"})`),
    compareRow("관리번호", "", base?.number, con?.number), compareRow("시리얼번호", s.serial_number, "", con?.serial_number), compareRow("모델명", s.model_name, "", con?.model_name),
    compareRow("관리부서", s.managing_department, base?.department, ""), compareRow("위치", s.location, "", con?.center)])}
  ${r.diffs.length > 0 && h`<p class="message warning"><strong>다른 값</strong><br>${r.diffs.map((x) => h`${x.row.number} ${x.label}: 자산내역 ${s[x.key]} / 내역서 ${x.row[x.key]}<br>`)}</p>`}
  <h2>수명 단계</h2><dl class="values"><div><dt>보수유지</dt><dd>${s.maintenance_status || "-"} · 종료 ${s.maintenance_end || "-"}</dd></div><div><dt>EOS / EOSL</dt><dd>${eol?.eos_on || "-"} / ${eol?.eosl_on || "-"}</dd></div><div><dt>내용연수</dt><dd>${life ? `${life.years}년 · ${life.end}까지` : "기준 없음"}</dd></div><div><dt>취득일</dt><dd>${s.acquired_on || "-"}</dd></div></dl><p><a href="#/asset/${encodeURIComponent(s.code)}">자산 전체 정보 보기</a></p>
  <h2>검토 결과</h2><form class="stack" data-form="decision" data-id="${r.id}"><label>${isItam() ? "ITAM관리자 결정" : "현업 의견"}<select name="value">${options(DECISIONS[Session.role], d[Session.role] || "")}</select></label>
  ${isItam() && d.biz && h`<p>현업 의견: ${DECISIONS.biz.find((x) => x[0] === d.biz)[1]}</p>`}<label>메모<textarea name="memo" rows="2">${d.memo || ""}</textarea></label><button class="button primary">저장</button></form>`;
}

// ── 자산 현황 ──
const ASSET_FILTERS = ["asset_status", "category_major", "category_middle", "managing_department", "manufacturer"];
const CONTRACT_FILTER = [["live", "계약 있음(시작 예정 포함)"], ["planned", "시작 예정"], ["closed", "해지·종료"], ["none", "계약 없음"]];
function hasContractFilter(code, want) {
  if (!want) return true;
  const state = contractState(code);
  if (want === "live") return inContract(code);
  if (want === "none") return !state;
  return CONTRACT_FILTER.some(([k]) => k === want) ? state === want : analysis().contracts.byAsset.get(code)?.some((l) => l.state !== "closed" && l.item.contract === want);
}
function assetRows(view) {
  const words = compact(view.q || "");
  return sortAssets(view, DB.assets.filter((a) => ASSET_FILTERS.every((k) => !view[k] || a[k] === view[k])
    && (!view.from || a.acquired_on >= view.from) && (!view.to || (a.acquired_on && a.acquired_on <= view.to))
    && hasContractFilter(a.code, view.contract) && (view.check !== "issues" || a.issues) && (view.check !== "missing" || a.missing)
    && (!words || compact([a.code, a.name, a.manufacturer, a.model_name, a.serial_number, a.contract_name].join("|")).includes(words))));
}

function assetsScreen(view) {
  view.asset_status ??= "사용";
  if (view.from && view.to && view.from > view.to) [view.from, view.to] = [view.to, view.from];
  const rows = assetRows(view), nav = pager(view, rows.length, 50);
  return h`<h1>자산 현황</h1><p class="lead">전체 ${comma(DB.assets.length)}건 중 ${comma(rows.length)}건</p>${needFiles()}
  <form class="filters" data-form="filter">${ASSET_FILTERS.map((k) => h`<label>${LABEL[k]}<select name="${k}" data-change="filter">${options([["", "전체"], ...[...new Set(DB.assets.map((a) => a[k]))].filter(Boolean).sort().map((v) => [v, v])], view[k] || "")}</select></label>`)}
  <label>통합보수정비 계약<select name="contract" data-change="filter">${options([["", "전체"], ...CONTRACT_FILTER, ...contractNames().map((c) => [c, c])], view.contract || "")}</select></label>
  <label>확인<select name="check" data-change="filter">${options([["", "전체"], ["issues", "확인 필요"], ["missing", "최근 엑셀에 없음"]], view.check || "")}</select></label>
  <label>취득일 시작<input type="date" name="from" value="${view.from || ""}" max="9999-12-31"></label><label>취득일 끝<input type="date" name="to" value="${view.to || ""}" max="9999-12-31"></label>
  <label>검색<input type="search" name="q" value="${view.q || ""}" placeholder="모델, 코드, 계약명"></label>
  <div class="actions"><button class="button primary">찾기</button><button class="button" type="button" data-do="export-assets">엑셀로 저장</button></div></form>
  ${rows.length ? assetTable(view, [["상태", "asset_status"], ["통합보수정비 계약", "contract"]], pageOf(view, rows, 50).map((a) => h`<tr>${assetCells(a)}<td class="nowrap">${a.asset_status}${a.issues && h`<br>${chip("확인 필요", "wait")}`}</td><td class="nowrap">${contractCell(a.code)}</td></tr>`)) : empty("조건에 맞는 자산이 없습니다.")}${nav}`;
}

function assetScreen(code) {
  const a = DB.assets.find((x) => x.code === code);
  if (!a) return h`<h1>자산을 찾을 수 없습니다</h1><a class="button" href="#/assets">목록으로</a>`;
  const groups = Map.groupBy ? Map.groupBy(ASSET_FIELDS, (f) => f[3]) : ASSET_FIELDS.reduce((m, f) => m.set(f[3], [...(m.get(f[3]) || []), f]), new Map());
  const money = DB.amounts.find((x) => x.code === code), result = analysis().byId.get(code);
  const list = (fields, row, format = (v) => v) => h`<dl class="values">${fields.map(([k, label]) => h`<div><dt>${label}</dt><dd>${row[k] === "" || row[k] == null ? "-" : format(row[k])}</dd></div>`)}</dl>`;
  return h`<p><a href="#/assets">← 자산 현황</a></p><h1>${a.name || a.code}</h1><p class="lead">${a.code} · ${a.manufacturer} ${a.model_name}</p>
  ${a.missing && h`<p class="message warning">최근에 불러온 엑셀에는 없는 자산입니다.</p>`}${a.issues && h`<div class="message warning"><strong>확인 필요</strong><ul>${a.issues.split("\n").map((i) => h`<li>${i}</li>`)}</ul></div>`}
  ${assetContracts(code)}
  ${result && h`<h2>대사 결과</h2><p>${chip(...REC[result.recommendation])} ${result.reasons.map((x) => x.text).join(" ")} <button class="link" data-do="open-result" data-id="${code}">자세히</button></p>`}
  ${[...groups].map(([title, fields]) => h`<h2>${title}</h2>${list(fields, a)}`)}${money && h`<h2>금액</h2>${list(MONEY_FIELDS, money, (v) => comma(v))}`}`;
}

// ── EOS/EOSL ──
function eosRows(view) {
  const known = new Map(DB.lifecycle.map((l) => [l.product, l])), words = compact(view.q || "");
  return eosProducts().map((p) => ({ ...p, eol: known.get(p.key) })).filter((p) => (!words || compact(p.manufacturer + p.model_name).includes(words))
    && (!view.state || (view.state === "none" ? !p.eol : view.state === "past" ? p.eol?.eosl_on && p.eol.eosl_on < today() : Boolean(p.eol))));
}

function eosScreen(view) {
  const rows = eosRows(view), nav = pager(view, rows.length, 30);
  return h`<h1>EOS/EOSL ${chip("AI Agent", "ai")}</h1><p class="lead">사용 중인 하드웨어 모델의 판매 종료일과 기술지원 종료일입니다. 부품은 뺐습니다.</p>
  <form class="filters" data-form="filter"><label>검색<input type="search" name="q" value="${view.q || ""}" placeholder="제조사, 모델명"></label><label>상태<select name="state" data-change="filter">${options([["", "전체"], ["none", "날짜 없음"], ["known", "확인함"], ["past", "EOSL 지남"]], view.state || "")}</select></label><div class="actions"><button class="button">찾기</button></div></form>
  ${isItam() && h`<div class="toolbar"><button class="button primary" data-do="ai-eos">고른 모델을 AI Agent로 조사</button><span class="quiet">한 번에 ${AI_TASKS.eos.limit}개까지. AI에는 제조사와 모델명만 보냅니다.</span></div>`}
  ${rows.length ? table([isItam() ? h`<span class="sr">선택</span>` : "", "모델", "사용 중", "EOS", "EOSL", "출처", ""], pageOf(view, rows, 30).map((p) => h`<tr><td>${isItam() && h`<input type="checkbox" name="pick" value="${p.key}" aria-label="${p.model_name} 선택">`}</td><td>${p.model_name}<br><span class="quiet">${p.manufacturer}</span></td><td class="num">${comma(p.count)}대</td><td class="nowrap">${p.eol?.eos_on || "-"}</td><td class="nowrap">${p.eol?.eosl_on || "-"} ${p.eol?.eosl_on && p.eol.eosl_on < today() && chip("지남", "hot")}</td><td>${isWebAddress(p.eol?.source_url) ? h`<a href="${p.eol.source_url}" target="_blank" rel="noopener noreferrer">열기</a><br><span class="quiet">${p.eol.method}</span>` : "-"}</td><td>${isItam() && h`<a class="button" href="#/eos-edit/${encodeURIComponent(p.key)}">입력</a>`}</td></tr>`)) : empty("조건에 맞는 모델이 없습니다.")}${nav}`;
}

function eosEditScreen(key) {
  const p = eosProducts().find((x) => x.key === key), e = DB.lifecycle.find((l) => l.product === key) || {};
  if (!p || !isItam()) return h`<h1>모델을 찾을 수 없습니다</h1><a class="button" href="#/eos">목록으로</a>`;
  return h`<p><a href="#/eos">← EOS/EOSL</a></p><h1>${p.manufacturer} ${p.model_name}</h1><p class="lead">사용 중 ${comma(p.count)}대에 함께 적용됩니다.</p>
  <form class="stack start" data-form="eos-edit" data-key="${key}"><label>EOS (판매 종료일)<input type="date" name="eos_on" value="${e.eos_on || ""}"></label><label>EOSL (기술지원 종료일)<input type="date" name="eosl_on" value="${e.eosl_on || ""}"></label><label>출처 주소<input type="url" name="source_url" required value="${e.source_url || ""}" placeholder="https://"></label><button class="button primary">저장</button></form>`;
}

// ── 내용연수 ──
function lifeScreen() {
  const uncovered = new Map();
  for (const a of DB.assets) {
    if (a.category_major !== "하드웨어" || a.category_middle === "부품" || stateOf(a.asset_status) !== "running") continue;
    if (!DB.useful_life.some((r) => (!r.middle || r.middle === a.category_middle) && (!r.minor || a.category_minor.includes(r.minor)))) {
      const k = `${a.category_middle} > ${a.category_minor || "(소분류 없음)"}`;
      uncovered.set(k, (uncovered.get(k) || 0) + 1);
    }
  }
  const edit = isItam(), field = (name, value, type = "text") => (edit ? h`<input type="${type}" name="${name}" value="${value}" aria-label="${{ middle: "중분류", minor: "소분류", years: "연수", note: "비고" }[name]}"${type === "number" && new Safe(' min="1" max="30" required')}>` : value || "전체");
  return h`<h1>내용연수</h1><p class="lead">취득일부터 셉니다. 위에서부터 처음 맞는 줄을 적용하고, 소분류를 비우면 중분류 전체입니다.</p>
  <form data-form="life">${table(["중분류", "소분류에 들어 있는 말", "연수", "비고", ""], DB.useful_life.map((r, i) => h`<tr><td>${field("middle", r.middle)}</td><td>${field("minor", r.minor)}</td><td>${field("years", r.years, "number")}</td><td>${field("note", r.note)}</td><td>${edit && h`<button class="button" type="button" data-do="life-remove" data-index="${i}">빼기</button>`}</td></tr>`))}
  ${edit && h`<div class="toolbar"><button class="button primary">저장</button><button class="button" type="button" data-do="life-add">줄 추가</button></div>`}</form>
  ${uncovered.size > 0 && h`<h2>기준이 없는 분류</h2><p>사용 중이지만 연수가 없어 판단하지 못한 자산입니다.</p>${table(["분류", "자산"], [...uncovered].sort((a, b) => b[1] - a[1]).map(([k, n]) => h`<tr><td>${k}</td><td>${comma(n)}건</td></tr>`))}`}`;
}

// ── AI 작업 ──
function aiScreen(view) {
  const { task, items, back, rows } = view, t = AI_TASKS[task];
  if (!t || !isItam()) return h`<h1>진행 중인 AI 작업이 없습니다</h1><a class="button" href="#/home">홈으로</a>`;
  if (rows) return aiReview(view, t);
  return h`<p><a href="#/${back}">← 돌아가기</a></p><h1>${t.title} ${chip(t.kind, "ai")}</h1><p class="lead">${items.length}건을 맡깁니다. 평소 쓰는 AI 채팅을 이용하므로 이 앱에 드는 추가 요금은 없습니다.</p>
  <ol class="steps sheet"><li><strong>보낼 내용을 확인하고 복사합니다.</strong><br><span class="quiet">AI에 보내는 정보: ${t.sends}</span><pre class="prompt">${t.prompt(items.map((i) => i.send))}</pre><button class="button primary" data-do="copy-prompt">요청문 복사</button></li>
  <li><strong>회사에서 허용한 AI 채팅에 붙여넣고 실행합니다.</strong><br><span class="quiet">${t.guide}</span></li>
  <li><form data-form="ai-answer"><label><strong>AI의 답변 전체를 복사해 붙여넣습니다.</strong><textarea name="answer" required></textarea></label><div class="actions"><button class="button primary">답변 검사하기</button></div></form></li></ol>`;
}

function aiReview({ task, items, rows, back }, t) {
  const line = {
    eos: (row, { keep }) => [h`${keep.model_name}<br><span class="quiet">${keep.manufacturer} · ${comma(keep.count)}대</span>`,
      h`EOS <strong>${row.eos_on || "찾지 못함"}</strong><br>EOSL <strong>${row.eosl_on || "찾지 못함"}</strong>`,
      h`${row.evidence && h`<q>${row.evidence}</q><br>`}${row.note}<br>${isWebAddress(row.source_url) && h`<a href="${row.source_url}" target="_blank" rel="noopener noreferrer">${row.source_url}</a>`} ${row.official === true || !row.source_url ? "" : chip("공식 자료 아님", "wait")}`, Boolean(row.eos_on || row.eosl_on)],
    model: (row, { keep, send }) => { const c = keep.near[send.candidates.findIndex((x) => x.id === row.match)]; return [h`${keep.row.model_name}<br><span class="quiet">${keep.row.manufacturer}</span>`, c ? h`<strong>${c.model_name}</strong><br><span class="quiet">${c.manufacturer}</span>` : "짝 없음", row.reason, Boolean(c)]; },
    review: (row, { keep }) => [h`${keep.asset.name}<br><span class="quiet">${REC[keep.recommendation][0]}</span>`, chip(row.priority, row.priority === "높음" ? "hot" : ""), row.opinion, true],
  }[task];
  const heads = { eos: ["", "모델", "AI 제안", "근거와 출처"], model: ["", "내역서의 이름", "자산내역의 모델", "이유"], review: ["", "자산", "우선순위", "의견"] }[task];
  const note = { eos: "출처를 열어 날짜와 모델이 맞는지 확인한 것만 고르세요. AI는 틀릴 수 있습니다.", model: "같은 모델이 맞는 것만 고르세요. 고르면 다음 대사부터 자동으로 이어집니다.", review: "참고 의견입니다. 추천과 결정은 바뀌지 않습니다." }[task];
  return h`<h1>${t.title}: AI 답변 확인</h1><p class="message warning">${note}</p><form data-form="ai-apply">${table(heads, rows.map((row, i) => { const [a, b, c, usable] = line(row, items[i]); return h`<tr><td><input type="checkbox" name="pick" value="${i}" aria-label="${row.id} 반영"${!usable && new Safe(" disabled")}${task === "review" && new Safe(" checked")}></td><td>${a}</td><td class="nowrap">${b}</td><td>${c}</td></tr>`; }))}
  <div class="toolbar"><button class="button primary">고른 것만 반영</button><a class="button" href="#/${back}">반영하지 않고 닫기</a></div></form>`;
}

// ── 이력, 설정 ──
const historyScreen = () => h`<h1>작업 이력</h1><p class="lead">누가 어떤 역할로 무엇을 바꿨는지 남깁니다.</p>${DB.history.length ? table(["일시", "역할", "작업"], DB.history.slice(-200).reverse().map((r) => h`<tr><td class="nowrap">${new Date(r.at).toLocaleString("ko-KR")}</td><td>${ROLE[r.role]}</td><td>${r.action}</td></tr>`)) : empty("아직 기록이 없습니다.")}`;

const passwordForm = () => h`<h2>비밀번호 변경</h2>${isItam() ? h`<p>잊은 현업자산관리자 비밀번호도 여기서 새로 정합니다. ITAM관리자 비밀번호를 잊으면 되살릴 수 없으니, 바꾸기 전에 안전한 곳에 먼저 적어 두세요.</p>
  <form class="stack start" data-form="password"><label>바꿀 비밀번호<select name="role">${options([["biz", ROLE.biz], ["itam", ROLE.itam]], "biz")}</select></label>
  <label>지금 쓰는 ITAM관리자 비밀번호<input name="current" type="password" required autocomplete="current-password"></label>
  <label>새 비밀번호<input name="next" type="password" required minlength="12" autocomplete="new-password"><small>12자 이상</small></label>
  <label>새 비밀번호 한 번 더<input name="next2" type="password" required autocomplete="new-password"></label><button class="button primary">비밀번호 바꾸기</button></form>
  <p class="quiet">다른 기기는 이전 비밀번호로 한 번 열어 새 자료를 받은 뒤부터 새 비밀번호를 씁니다. GitHub에 남은 예전 기록은 이전 비밀번호로도 열릴 수 있습니다.</p>` : h`<p>비밀번호는 ITAM관리자가 바꿉니다.</p>`}`;

const APP_URL = "https://herona82.github.io/itam-maintenance-app/";
const UPDATES = [
  ["취득일 기간 조회", "자산 현황에서 취득일 시작과 끝을 정해 찾습니다. 한쪽만 정해도 됩니다."],
  ["목록 정렬", "자산 목록의 컬럼 제목을 누르면 오름차순, 내림차순, 원래 순서로 바뀝니다."],
  ["자산 목록을 간결하게", "자산명 칸에는 모델명과 제조사만 보입니다. 원래 자산명과 자산코드는 눌러서 여는 상세 화면에 있습니다."],
  ["역할별 메뉴와 자산 목록", "현업자산관리자에게는 필요한 메뉴만 보입니다. 자산 목록은 취득일, 자산명, 대·중·소분류, 단위업무, 사용부서부터 보여 줍니다."],
  ["대상 아님 기준 추가", "보수유지가 '없음'이거나 보증이 100년 가까이 남은 자산은 대상 아님으로 봅니다. 사유를 골라 따로 볼 수 있습니다."],
  ["확인 필요 정리", "확인 필요를 원인과 부서별로 나누고 할 일을 보여 줍니다. 부서에 보낼 확인 요청 엑셀을 저장합니다."],
  ["장기 미계약 분리", "무상보증이 끝난 지 1년이 넘었고 계약에 없는 자산을 편입 추천에서 빼고 따로 모읍니다."],
  ["운영현황을 기준파일로 통합", "운영현황 파일을 따로 올리지 않습니다. 대사는 자산내역, 기준파일, 내역서로 합니다."],
  ["엑셀을 모두 고른 뒤 GitHub에 올리기", "자산내역, 기준파일, 내역서를 나눠서 골라도 됩니다. 연결과 금액 합계를 검사하고, 세 자료가 준비된 뒤 버튼을 눌러야 올립니다."],
  ["통합보수정비 현황", "기준파일과 계약별 내역서로 자산의 계약 여부를 확인하고, ITAM 이외 자산과 확인할 항목을 따로 보여 줍니다."],
  ["비밀번호 변경", "ITAM관리자가 설정에서 두 역할의 비밀번호를 바꿉니다."],
  ["해지 대상, 추가 대상", "현업이 EOS와 내용연수, 무상 종료일로 대상을 보고 엑셀로 저장합니다."],
  ["신규 자산 등록과 승인", "현업이 등록하고 ITAM관리자가 승인하면 자산 현황에 들어갑니다."],
  ["첫 화면", "PC와 아이패드 모두 GitHub의 자료에 바로 연결합니다."],
  ["사용 안내", "PC, 아이패드, 토큰, 비밀번호 안내를 앱에서 봅니다."],
  ["GitHub 연결 안내", "연결하지 않았으면 모든 화면 위에 알립니다."],
  ["아이패드", "앱 주소로 열고, 홈 화면에 추가해 앱처럼 씁니다."],
  ["AI가 돕는 업무", "EOS/EOSL 조사, 모델명 짝 찾기, 추천 검토 의견을 추가 요금 없이 씁니다."],
  ["대사·추천", "자산내역, 기준파일, 내역서를 비교해 편입, 해지, 변경을 추천합니다."],
];
const guideScreen = () => h`<h1>사용 안내</h1><p class="lead">필요한 항목을 눌러 펼치세요.</p>
  ${fold("PC에서 쓰기", h`<ol><li>저장소 폴더에서 <strong>git pull</strong>을 실행해 새 버전을 받습니다.</li><li>app 폴더의 index.html을 Chrome이나 Edge로 엽니다. 이미 열려 있으면 새로고침합니다.</li><li>포탈 비밀번호를 넣습니다. 위쪽에 <strong>GitHub와 같음</strong>이 보이면 최신 자료입니다.</li></ol><p>PC에서도 ${link(APP_URL, "앱 주소")}로 열 수 있고, 그때는 git pull이 필요 없습니다. 저장 공간이 달라서 처음 한 번은 저장소와 토큰을 넣어 다시 연결합니다.</p>`, true)}
  ${fold("아이패드에서 쓰기", h`<ol><li>PC 앱 위쪽에 <strong>GitHub와 같음</strong>이 보이는지 확인합니다.</li><li>아이패드의 Safari에서 ${link(APP_URL, APP_URL)}을 엽니다.</li><li><strong>공유 → 홈 화면에 추가</strong>를 누르고, 그다음부터는 홈 화면의 아이콘으로 엽니다.</li><li>자료가 있는 비공개 저장소${Session.config?.repo && h`(<strong>${Session.config.repo}</strong>)`}, 아이패드용 토큰, 포탈 비밀번호를 넣습니다. 한 번만 하면 됩니다.</li></ol><p>연결한 뒤에는 PC를 켜 두지 않아도 됩니다. 인터넷이 없으면 마지막으로 받은 자료를 봅니다.</p>`)}
  ${tokenHelp()}
  ${fold("비밀번호", h`<ul><li><strong>바꾸기:</strong> ITAM관리자로 열고 설정의 비밀번호 변경을 씁니다.</li><li><strong>바꾼 뒤 다른 기기:</strong> 이전 비밀번호로 한 번 열면 새 자료를 받고, 그다음부터 새 비밀번호를 씁니다.</li><li><strong>현업자산관리자 비밀번호를 잊었을 때:</strong> ITAM관리자가 새로 정합니다. 현업 기기는 이 기기의 자료를 지우고 새 비밀번호로 다시 연결합니다.</li><li><strong>ITAM관리자 비밀번호를 잊었을 때:</strong> 되살릴 수 없습니다. 자료를 처음부터 다시 만들어야 합니다.</li></ul>`)}
  <h2>지금까지 만든 기능</h2>${table(["기능", "내용"], UPDATES.map(([name, text]) => h`<tr><td class="nowrap"><strong>${name}</strong></td><td>${text}</td></tr>`))}`;

function settingsScreen() {
  return h`<h1>설정</h1><h2>GitHub 연결</h2>${isConnected() ? h`<p>${Session.config.repo}에 연결됐습니다.${Session.syncedAt && ` 마지막 동기화 ${Session.syncedAt.toLocaleTimeString("ko-KR")}`}</p>` : h`<p>연결하면 다른 PC와 아이패드에서 같은 자료를 봅니다. 자료는 이 기기에서 암호화한 뒤 올립니다.</p>`}
  <form class="stack start" data-form="connect"><label>비공개 저장소<input name="repo" required value="${Session.config.repo || ""}" placeholder="계정/저장소" autocapitalize="off" autocorrect="off" spellcheck="false"></label><label>토큰<input name="token" type="password" required autocomplete="off"><small>기기마다 하나씩 만듭니다. 만드는 방법은 아래에 있습니다.</small></label><button class="button primary">${isConnected() ? "다시 연결" : "연결하고 올리기"}</button></form>
  ${tokenHelp(!isConnected())}
  ${passwordForm()}
  <h2>이 기기</h2><p>이 기기에 저장한 자료와 토큰을 지웁니다. GitHub의 자료는 남습니다.${!isConnected() && " 아직 GitHub에 연결하지 않아 지우면 되살릴 수 없습니다."}</p><button class="button" data-do="forget">이 기기의 자료 지우기</button>`;
}
