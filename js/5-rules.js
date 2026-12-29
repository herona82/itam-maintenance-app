// 3종 자료 대사와 편입·해지·변경 추천. 정해진 규칙이라 같은 자료면 항상 같은 결과가 나온다.
"use strict";

const SOON_DAYS = 90, EOSL_DAYS = 365;
const REC = {
  ADD: ["편입", "go"], REMOVE: ["해지", "hot"], CHANGE: ["변경", "wait"], CHECK: ["확인 필요", "wait"], KEEP: ["유지", ""], NONE: ["대상 아님", ""],
};
const REASON = {
  warranty_soon: "무상보증 90일 이내 종료", warranty_recent: "무상보증 종료(1년 이내)", warranty_old: "무상보증 종료(1년 넘음)",
  paid_missing: "자산 엑셀만 유상", contract_ended: "계약 기간이 끝남", cancelled: "계약에서 해지됨", planned: "계약 시작 예정", retired: "불용", idle: "유휴",
  not_operating: "운영현황에 없음", eosl_past: "EOSL 지남", eosl_soon: "EOSL 1년 이내", life_past: "내용연수 지남",
  conflict: "자료끼리 상태가 다름", duplicate: "계약이 겹침", double_pay: "무상보증 기간에 계약됨", no_date: "보증 종료일 없음",
  odd_date: "날짜 확인 필요", different: "자료끼리 값이 다름", unmatched: "자산내역에서 찾지 못함", matched: "세 자료가 일치",
  warranty_live: "무상보증 남음", ended: "이미 해지됨",
};

const compact = (text) => String(text ?? "").normalize("NFKC").toUpperCase().replace(/[\s_\-./(),]/g, "");
// 'CISCO / ISR4321'과 'Cisco / isr 4321'을 같은 모델로 본다. 모델명이 없으면 빈 값이다.
function productKey(maker, model) {
  const name = compact(model).replace(/=+$/, "");
  return name ? compact(maker) + "|" + name : "";
}

function stateOf(text) {
  const word = compact(text);
  if (/불용|폐기|반납|철거|매각|해지/.test(word)) return "retired";
  if (/유휴|미사용|미가동|비가동|중지|정지|예비|보관|미운영/.test(word)) return "idle";
  if (!word || /사용|운영|가동|정상|임대|^Y$/.test(word)) return "running";
  return "unknown";
}

function usefulLifeOf(asset) {
  if (asset.category_middle === "부품" || asset.category_major !== "하드웨어") return null;
  const rule = DB.useful_life.find((r) => (!r.middle || r.middle === asset.category_middle) && (!r.minor || asset.category_minor.includes(r.minor)));
  if (!rule || !asset.acquired_on || isOddDate(asset.acquired_on)) return null;
  return { years: rule.years, end: addYears(asset.acquired_on, Number(rule.years)) };
}

const rowSignature = (row) => [row.code, row.serial_number, row.manufacturer, row.model_name, row.name, row.location, row.department].map(compact).join("|");

// 자산코드 → 시리얼번호 → 사람이 확인한 연결 → 모델+위치 순서로 짝을 찾는다.
function matchRows(kind, index) {
  const matched = new Map(), unmatched = [], links = new Map(DB.links.filter((l) => l.source === kind).map((l) => [l.row, l.code]));
  const put = (code, row, how) => matched.set(code, [...(matched.get(code) || []), { ...row, how }]);
  const later = [];
  for (const row of DB[kind]) {
    const serial = compact(row.serial_number), linked = links.get(rowSignature(row));
    if (index.code.has(row.code)) put(row.code, row, "자산코드");
    else if (serial.length >= 5 && index.serial.get(serial)?.length === 1) put(index.serial.get(serial)[0], row, "시리얼번호");
    else if (linked && index.code.has(linked)) put(linked, row, "사람이 연결");
    else later.push(row);
  }
  // 같은 모델이 같은 위치에 한 대씩만 있을 때만 자동으로 잇는다. 여러 대면 사람이 고른다.
  const place = (row) => {
    const key = index.alias(productKey(row.manufacturer, row.model_name));
    return key && compact(row.location) ? key + "@" + compact(row.location) : "";
  };
  const counts = new Map();
  for (const row of later) counts.set(place(row), (counts.get(place(row)) || 0) + 1);
  for (const row of later) {
    const key = place(row), free = (index.place.get(key) || []).filter((code) => !matched.has(code));
    if (key && !row.code && counts.get(key) === 1 && free.length === 1) put(free[0], row, "모델과 위치");
    else unmatched.push(row);
  }
  return { matched, unmatched };
}

function buildIndex() {
  const aliases = new Map(DB.aliases.map((a) => [a.from, a.to])), alias = (key) => aliases.get(key) || key;
  const index = { code: new Map(), serial: new Map(), place: new Map(), product: new Map(), alias };
  const push = (map, key, code) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(code);
  };
  for (const asset of DB.assets) {
    index.code.set(asset.code, asset);
    push(index.serial, compact(asset.serial_number), asset.code);
    if (stateOf(asset.asset_status) === "retired" || asset.category_middle === "부품") continue;
    const key = productKey(asset.manufacturer, asset.model_name);
    if (!key) continue;
    if (!index.product.has(key)) index.product.set(key, []);
    index.product.get(key).push(asset.code);
    if (compact(asset.location)) push(index.place, key + "@" + compact(asset.location), asset.code);
  }
  return index;
}

function differences(asset, rows, index) {
  const found = [];
  for (const [kind, row] of rows) {
    const note = (key, label) => found.push({ source: SOURCE_TITLE[kind], label, asset: asset[key], other: row[key] });
    const both = (key) => compact(asset[key]) && compact(row[key]);
    if (both("serial_number") && compact(asset.serial_number) !== compact(row.serial_number)) note("serial_number", "시리얼번호");
    if (both("model_name")) {
      const a = compact(asset.model_name), b = compact(row.model_name);
      const linked = index.alias(productKey(row.manufacturer, row.model_name)) === productKey(asset.manufacturer, asset.model_name);
      if (!a.includes(b) && !b.includes(a) && !linked) note("model_name", "모델명");
    }
    if (both("location")) {
      const a = compact(asset.location), b = compact(row.location);
      if (!a.includes(b) && !b.includes(a)) note("location", "위치");
    }
  }
  return found;
}

// 자산 한 건을 판단한다. 근거를 모두 모은 뒤 하나로 추천한다.
function judge(asset, operations, contracts, context) {
  const { now, hasOperations, hasContracts, index } = context;
  const reasons = [], because = (code, text) => reasons.push({ code, text });
  const own = stateOf(asset.asset_status), field = !hasOperations ? null : operations.length ? stateOf(operations[0].status) : "missing";
  // 계약 여부는 내역서로만 정한다. 자산내역의 '유상' 표시는 쓰지 않는다.
  const live = contracts.filter((c) => c.state !== "closed"), active = live.filter((c) => c.state === "active"), names = [...new Set(active.map((c) => c.contract))];
  const end = asset.maintenance_end, odd = Boolean(end) && (isOddDate(end) || (asset.maintenance_start && asset.maintenance_start > end));
  const life = usefulLifeOf(asset), eol = context.lifecycle.get(productKey(asset.manufacturer, asset.model_name));
  const eoslPast = Boolean(eol?.eosl_on) && eol.eosl_on < now;
  const diffs = differences(asset, [...operations.map((r) => ["operations", r]), ...live.filter((r) => r.single).map((r) => ["contracts", r])], index);
  let result;

  const conflict = (own !== "running" && field === "running") || (own === "running" && field === "retired") || field === "unknown" || own === "unknown";
  if (conflict) {
    because("conflict", `자산내역은 '${asset.asset_status || "빈 값"}', 운영현황은 '${operations[0]?.status || "운영 중"}'입니다.`);
    result = "CHECK";
  } else if (live.length) {
    if (own === "retired" || field === "retired") because("retired", `불용 자산인데 계약에 들어 있습니다.${asset.disposed_on ? ` (불용일 ${asset.disposed_on})` : ""}`);
    else if (own === "idle" || field === "idle") because("idle", "쓰지 않는 유휴 자산인데 계약에 들어 있습니다.");
    else if (field === "missing") because("not_operating", "계약에는 있지만 운영현황에서 찾을 수 없습니다.");
    if (eoslPast) because("eosl_past", `제조사 기술지원이 ${eol.eosl_on}에 끝났습니다. 해지 또는 교체를 검토하세요.`);
    if (reasons.length) result = "REMOVE";
    else if (names.length > 1) { because("duplicate", `여러 계약에 들어 있습니다: ${names.join(", ")}`); result = "CHECK"; }
    else if (active.length && asset.maintenance_status === "무상" && end > now && !odd) { because("double_pay", `무상보증이 ${end}까지 남았는데 계약에 들어 있습니다.`); result = "CHECK"; }
    else if (diffs.length) { because("different", "자료마다 값이 다릅니다."); result = "CHANGE"; }
    else if (!active.length) { because("planned", `${live[0].contract} 계약이 ${live[0].start_on}에 시작합니다.`); result = "KEEP"; }
    else { because("matched", hasOperations ? "계약, 운영, 자산내역이 서로 맞습니다." : "계약과 자산내역이 서로 맞습니다."); result = "KEEP"; }
  } else {
    const past = contracts.map((c) => c.closed), cancelled = past.find((c) => c.code === "cancelled");
    if (past.length) because(cancelled ? "cancelled" : "contract_ended", (cancelled || past.at(-1)).text);
    if (own !== "running" || field === "idle") { because(own === "retired" ? "retired" : "idle", own === "retired" ? "불용 자산입니다." : "유휴 자산입니다."); result = "NONE"; }
    else if (asset.maintenance_status === "해지") { because("ended", "보수유지가 이미 해지됐습니다."); result = "NONE"; }
    else if (cancelled) result = "NONE";
    else if (field === "missing") { because("not_operating", "자산내역은 사용 중인데 운영현황에서 찾을 수 없습니다."); result = "CHECK"; }
    else if (hasContracts && asset.maintenance_status === "유상") { because("paid_missing", "자산 엑셀에는 유상으로 적혀 있지만 계약 내역서에 없습니다."); result = past.length ? "ADD" : "CHECK"; }
    else if (odd) { because("odd_date", `보수유지 기간(${asset.maintenance_start || "?"} ~ ${end})이 이상해 판단할 수 없습니다.`); result = "CHECK"; }
    else if (!end) {
      if (contracts.length) result = "ADD";
      else { because("no_date", `보수유지종료일이 없습니다. (보수유지현황: ${asset.maintenance_status || "빈 값"})`); result = "CHECK"; }
    } else if (end > addDays(now, SOON_DAYS)) { because("warranty_live", `무상보증이 ${end}까지 남았습니다.`); result = "NONE"; }
    else {
      const code = end >= now ? "warranty_soon" : end >= addDays(now, -365) ? "warranty_recent" : "warranty_old";
      because(code, `운영 중인데 무상보증이 ${end}에 ${end >= now ? "끝납니다" : "끝났습니다"}. 계약에는 없습니다.`);
      result = "ADD";
    }
    if (eoslPast && result !== "NONE") because("eosl_past", `제조사 기술지원이 ${eol.eosl_on}에 끝났습니다. 편입보다 교체를 먼저 검토하세요.`);
  }
  if (result !== "NONE") {
    if (eol?.eosl_on && !eoslPast && eol.eosl_on <= addDays(now, EOSL_DAYS)) because("eosl_soon", `제조사 기술지원이 ${eol.eosl_on}에 끝납니다.`);
    if (life && life.end < now) because("life_past", `내용연수 ${life.years}년이 ${life.end}에 지났습니다.`);
  }
  const replace = result !== "NONE" && reasons.some((r) => ["eosl_past", "eosl_soon", "life_past"].includes(r.code));
  return { id: asset.code, asset, operations, contracts, recommendation: result, reasons, diffs, replace };
}

function reconcile(now = today()) {
  const index = buildIndex(), operations = matchRows("operations", index), contracts = linkContracts(index.code, now);
  const context = { now, index, hasOperations: DB.operations.length > 0, hasContracts: DB.contract_items.length > 0, lifecycle: new Map(DB.lifecycle.map((l) => [l.product, l])) };
  const results = [];
  for (const asset of DB.assets) {
    const ops = operations.matched.get(asset.code) || [], cons = (contracts.byAsset.get(asset.code) || []).map((l) => ({ ...l.item, state: l.state, closed: l.closed, single: l.codes.length === 1, how: "기준파일" }));
    if (asset.category_middle === "부품" && !cons.length) continue;
    results.push(judge(asset, ops, cons, context));
  }
  for (const [kind, rows] of [["operations", operations.unmatched]]) {
    for (const row of rows) {
      const key = index.alias(productKey(row.manufacturer, row.model_name));
      results.push({
        id: `${kind}:${rowSignature(row)}:${row.line}`, kind, row, recommendation: "CHECK", diffs: [], replace: false, asset: null,
        operations: [row], contracts: [],
        reasons: [{ code: "unmatched", text: `${SOURCE_TITLE[kind]} ${row.line}행을 자산내역에서 찾지 못했습니다.` }],
        candidates: rankCandidates(row, (index.product.get(key) || []).map((code) => index.code.get(code))),
        modelKnown: index.product.has(key),
      });
    }
  }
  return { results, now, hasOperations: context.hasOperations, hasContracts: context.hasContracts, index, contracts };
}

function rankCandidates(row, assets) {
  const score = (a) => (compact(a.location) && compact(a.location) === compact(row.location) ? 2 : 0) + (compact(a.managing_department) && compact(a.managing_department) === compact(row.department) ? 1 : 0) + (compact(a.name) && compact(a.name) === compact(row.name) ? 2 : 0);
  return assets.map((asset) => ({ asset, score: score(asset) })).sort((a, b) => b.score - a.score).slice(0, 8);
}
