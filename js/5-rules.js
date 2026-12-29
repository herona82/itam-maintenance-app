// 자산내역, 기준파일, 내역서의 대사와 편입·해지·변경 추천. 정해진 규칙이라 같은 자료면 항상 같은 결과가 나온다.
"use strict";

const SOON_DAYS = 90, EOSL_DAYS = 365, LONG_DAYS = 365;
const REC = {
  ADD: ["편입", "go"], REMOVE: ["해지", "hot"], CHANGE: ["변경", "wait"], CHECK: ["확인 필요", "wait"], LONG: ["장기 미계약", ""], KEEP: ["유지", ""], NONE: ["대상 아님", ""],
};
const REASON = {
  warranty_soon: "무상보증 90일 이내 종료", warranty_recent: "무상보증 종료(1년 이내)", warranty_old: "무상보증 종료(1년 넘음)",
  paid_unlinked: "유상, 번호 없는 계약과 모델 비슷", paid_past: "유상 기간 지남", paid_missing: "유상인데 내역서에 없음", contract_ended: "계약 기간이 끝남", cancelled: "계약에서 해지됨", planned: "계약 시작 예정", retired: "불용", idle: "유휴",
  eosl_past: "EOSL 지남", eosl_soon: "EOSL 1년 이내", life_past: "내용연수 지남",
  conflict: "자산 상태를 알 수 없음", duplicate: "계약이 겹침", double_pay: "무상보증 기간에 계약됨", no_date: "보증 종료일 없음",
  no_service: "보수유지 '없음'으로 적힘", forever: "보증이 100년 가까이 남음", odd_date: "날짜가 이상함", different: "자료끼리 값이 다름", matched: "자료가 서로 일치",
  warranty_live: "무상보증 남음", ended: "이미 해지됨",
};

// 확인 필요의 원인마다 무엇을 하면 풀리는지. [할 일, 고칠 곳]
const FIX = {
  no_date: ["보수유지현황과 보수유지종료일 채우기", "자산내역"],
  odd_date: ["보수유지 시작일과 종료일 고치기", "자산내역"],
  paid_unlinked: ["같은 장비인지 보고 기준파일에 자산번호 적기", "기준파일"],
  paid_past: ["재계약했는지 확인하고 보수유지현황 고치기", "자산내역"],
  paid_missing: ["어느 계약에 들어 있는지 확인", "내역서 또는 자산내역"],
  double_pay: ["무상 기간에 계약한 이유 확인", "계약"],
  duplicate: ["한 계약에만 남기기", "계약"],
  conflict: ["자산상태 고치기", "자산내역"],
};
const causeOf = (r) => r.reasons.find((x) => FIX[x.code])?.code;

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

// alias: 사람이 같은 모델이라고 확인한 이름을 자산내역의 이름으로 바꾼다.
function buildIndex() {
  const aliases = new Map(DB.aliases.map((a) => [a.from, a.to]));
  return { code: new Map(DB.assets.map((a) => [a.code, a])), alias: (key) => aliases.get(key) || key };
}

function differences(asset, rows, index) {
  const found = [], both = (row, key) => compact(asset[key]) && compact(row[key]);
  for (const row of rows) {
    const note = (key, label) => found.push({ key, label, row });
    if (both(row, "serial_number") && compact(asset.serial_number) !== compact(row.serial_number)) note("serial_number", "시리얼번호");
    if (both(row, "model_name")) {
      const a = compact(asset.model_name), b = compact(row.model_name);
      const linked = index.alias(productKey(row.manufacturer, row.model_name)) === productKey(asset.manufacturer, asset.model_name);
      if (!a.includes(b) && !b.includes(a) && !linked) note("model_name", "모델명");
    }
  }
  return found;
}

// 자산내역에는 유상인데 내역서에서 찾지 못한 이유를 나눈다.
function paidReason(asset, { now, unlinked }) {
  const name = compact(asset.model_name), end = asset.maintenance_end;
  const same = name.length >= 6 && unlinked.find((l) => l.name.includes(name) || name.includes(l.name));
  if (same) return ["paid_unlinked", `유상으로 적혀 있고, 자산번호가 없는 계약 항목에 비슷한 모델이 있습니다: ${same.item.contract} ${same.item.number} ${same.item.model_name}`];
  if (end && end < now) return ["paid_past", `유상으로 적혀 있지만 보수유지 기간이 ${end}에 끝났고 내역서에 없습니다.`];
  return ["paid_missing", `유상으로 적혀 있지만 내역서에 없습니다. (보수유지종료일: ${end || "빈 값"})`];
}

// 자산 한 건을 판단한다. 근거를 모두 모은 뒤 하나로 추천한다.
function judge(asset, contracts, context) {
  const { now, hasContracts, index } = context;
  const reasons = [], because = (code, text) => reasons.push({ code, text });
  const own = stateOf(asset.asset_status);
  // 계약 여부는 내역서로만 정한다. 자산내역의 '유상' 표시는 쓰지 않는다.
  const live = contracts.filter((c) => c.state !== "closed"), active = live.filter((c) => c.state === "active"), names = [...new Set(active.map((c) => c.contract))];
  const end = asset.maintenance_end, odd = Boolean(end) && (isOddDate(end) || (asset.maintenance_start && asset.maintenance_start > end));
  const life = usefulLifeOf(asset), eol = context.lifecycle.get(productKey(asset.manufacturer, asset.model_name));
  const eoslPast = Boolean(eol?.eosl_on) && eol.eosl_on < now;
  const diffs = differences(asset, live.filter((r) => r.single), index);
  let result;

  if (own === "unknown") {
    because("conflict", `자산상태 '${asset.asset_status}'가 사용, 유휴, 불용 중 어느 것인지 알 수 없습니다.`);
    result = "CHECK";
  } else if (live.length) {
    if (own === "retired") because("retired", `불용 자산인데 계약에 들어 있습니다.${asset.disposed_on ? ` (불용일 ${asset.disposed_on})` : ""}`);
    else if (own === "idle") because("idle", "쓰지 않는 유휴 자산인데 계약에 들어 있습니다.");
    if (eoslPast) because("eosl_past", `제조사 기술지원이 ${eol.eosl_on}에 끝났습니다. 해지 또는 교체를 검토하세요.`);
    if (reasons.length) result = "REMOVE";
    else if (names.length > 1) { because("duplicate", `여러 계약에 들어 있습니다: ${names.join(", ")}`); result = "CHECK"; }
    else if (active.length && asset.maintenance_status === "무상" && end > now && !odd) { because("double_pay", `무상보증이 ${end}까지 남았는데 계약에 들어 있습니다.`); result = "CHECK"; }
    else if (diffs.length) { because("different", "자료마다 값이 다릅니다."); result = "CHANGE"; }
    else if (!active.length) { because("planned", `${live[0].contract} 계약이 ${live[0].start_on}에 시작합니다.`); result = "KEEP"; }
    else { because("matched", "계약과 자산내역이 서로 맞습니다."); result = "KEEP"; }
  } else {
    const past = contracts.map((c) => c.closed), cancelled = past.find((c) => c.code === "cancelled");
    if (past.length) because(cancelled ? "cancelled" : "contract_ended", (cancelled || past.at(-1)).text);
    if (own !== "running") { because(own === "retired" ? "retired" : "idle", own === "retired" ? "불용 자산입니다." : "유휴 자산입니다."); result = "NONE"; }
    else if (asset.maintenance_status === "해지") { because("ended", "보수유지가 이미 해지됐습니다."); result = "NONE"; }
    else if (cancelled) result = "NONE";
    else if (hasContracts && asset.maintenance_status === "유상") { because(...paidReason(asset, context)); result = past.length ? "ADD" : "CHECK"; }
    // '없음'과 100년 가까운 보증은 일부러 적은 값으로 보고 대상에서 뺀다(2026-12-29 ITAM관리자 결정).
    else if (end >= "2101" && !(asset.maintenance_start > end)) { because("forever", `무상보증 종료일이 ${end}로 적혀 있어 평생 보증으로 봅니다.`); result = "NONE"; }
    else if (odd) { because("odd_date", `보수유지 기간(${asset.maintenance_start || "?"} ~ ${end})이 이상해 판단할 수 없습니다.`); result = "CHECK"; }
    else if (!end) {
      if (contracts.length) result = "ADD";
      else if (asset.maintenance_status === "없음") { because("no_service", "보수유지현황이 '없음'이라 보수정비 없이 쓰는 자산으로 봅니다. 계약에도 없습니다."); result = "NONE"; }
      else { because("no_date", `보수유지종료일이 없습니다. (보수유지현황: ${asset.maintenance_status || "빈 값"})`); result = "CHECK"; }
    } else if (end > addDays(now, SOON_DAYS)) { because("warranty_live", `무상보증이 ${end}까지 남았습니다.`); result = "NONE"; }
    else {
      const code = end >= now ? "warranty_soon" : end >= addDays(now, -LONG_DAYS) ? "warranty_recent" : "warranty_old";
      because(code, `사용 중인데 무상보증이 ${end}에 ${end >= now ? "끝납니다" : "끝났습니다"}. 계약에는 없습니다.`);
      // 보증이 끝난 지 오래됐고 계약한 적도 없으면 편입과 섞지 않고 따로 모은다.
      result = code === "warranty_old" && !contracts.length ? "LONG" : "ADD";
    }
    if (eoslPast && result !== "NONE") because("eosl_past", `제조사 기술지원이 ${eol.eosl_on}에 끝났습니다. 편입보다 교체를 먼저 검토하세요.`);
  }
  if (result !== "NONE") {
    if (eol?.eosl_on && !eoslPast && eol.eosl_on <= addDays(now, EOSL_DAYS)) because("eosl_soon", `제조사 기술지원이 ${eol.eosl_on}에 끝납니다.`);
    if (life && life.end < now) because("life_past", `내용연수 ${life.years}년이 ${life.end}에 지났습니다.`);
  }
  const replace = result !== "NONE" && reasons.some((r) => ["eosl_past", "eosl_soon", "life_past"].includes(r.code));
  return { id: asset.code, asset, contracts, recommendation: result, reasons, diffs, replace };
}

function reconcile(now = today()) {
  const index = buildIndex(), contracts = linkContracts(index.code, now);
  const context = { now, index, hasContracts: DB.contract_items.length > 0, lifecycle: new Map(DB.lifecycle.map((l) => [l.product, l])),
    unlinked: contracts.links.filter((l) => l.state !== "closed" && l.external === "자산번호 없음").map((l) => ({ item: l.item, name: compact(l.item.model_name) })).filter((l) => l.name.length >= 6) };
  const results = [];
  for (const asset of DB.assets) {
    const cons = (contracts.byAsset.get(asset.code) || []).map((l) => ({ ...l.item, state: l.state, closed: l.closed, single: l.codes.length === 1 }));
    if (asset.category_middle === "부품" && !cons.length) continue;
    results.push(judge(asset, cons, context));
  }
  return { results, now, hasContracts: context.hasContracts, index, contracts };
}
