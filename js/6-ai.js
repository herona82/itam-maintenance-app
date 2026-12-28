// AI 작업. 앱이 요청문을 만들고, 사람이 AI 채팅에서 받은 답을 앱이 검사한다. 별도 API 요금이 없다.
"use strict";

class AnswerError extends Error {}

const AI_TASKS = {
  eos: {
    title: "EOS/EOSL 조사", kind: "AI Agent", sends: "제조사, 모델명", limit: 10,
    guide: "AI가 웹을 스스로 검색해야 하므로 웹 검색이 켜진 채팅에서 실행하세요.",
    prompt: (items) => `당신은 IT 장비의 지원 종료일을 조사하는 담당자입니다. 아래 모델마다 웹을 검색해 제조사 공식 자료에서 EOS(판매 종료일)와 EOSL(기술지원 최종 종료일)을 찾으세요.

규칙
- 제조사 공식 페이지를 직접 열어 확인한 날짜만 쓰세요. 기억이나 추측으로 채우지 마세요.
- 모델이 정확히 일치하지 않거나 자료가 없으면 날짜를 null로 두고 note에 이유를 쓰세요.
- EOSL은 하드웨어 기술지원이 완전히 끝나는 날(Last Date of Support 등)입니다. 소프트웨어 유지보수 종료일과 구분하세요.
- 날짜는 YYYY-MM-DD, evidence는 날짜가 적힌 원문 한 문장, source_url은 실제로 연 페이지 주소입니다.

조사 대상
${JSON.stringify(items, null, 1)}

마지막에 아래 형식의 JSON 배열만 코드 블록 하나로 답하세요. 모든 id를 포함하세요.
[{"id":"M1","eos_on":"YYYY-MM-DD 또는 null","eosl_on":"YYYY-MM-DD 또는 null","source_url":"https://...","evidence":"원문 문장","official":true,"note":"한국어 설명"}]`,
    check(row) {
      for (const key of ["eos_on", "eosl_on"]) if (row[key] != null && !isDate(row[key])) throw new AnswerError(`${row.id}의 ${key} 날짜 형식이 올바르지 않습니다.`);
      if ((row.eos_on || row.eosl_on) && !isWebAddress(row.source_url)) throw new AnswerError(`${row.id}에 출처 주소가 없습니다.`);
    },
  },
  model: {
    title: "모델명 짝 찾기", kind: "LLM", sends: "제조사, 모델명", limit: 30,
    guide: "표기가 다른 같은 모델을 찾는 작업입니다. 웹 검색은 없어도 됩니다.",
    prompt: (items) => `당신은 IT 장비 모델명을 정리하는 담당자입니다. 각 항목의 이름이 candidates 중 어느 것과 같은 장비 모델인지 고르세요.

규칙
- 대소문자, 띄어쓰기, 한글·영문 표기, 시리즈 이름의 생략 차이는 같은 모델로 봅니다.
- 포트 수, 용량, 세대처럼 다른 제품임을 뜻하는 차이가 있으면 다른 모델입니다.
- 확실하지 않으면 match를 null로 두세요.

항목
${JSON.stringify(items, null, 1)}

아래 형식의 JSON 배열만 코드 블록 하나로 답하세요. 모든 id를 포함하세요.
[{"id":"M1","match":"C1 또는 null","reason":"한국어로 짧은 이유"}]`,
    check(row, item) {
      if (row.match != null && !item.candidates.some((c) => c.id === row.match)) throw new AnswerError(`${row.id}의 답이 후보에 없습니다.`);
    },
  },
  review: {
    title: "추천 검토 의견", kind: "LLM", sends: "제조사, 모델명, 추천 종류, 판단 사유, 보증·EOSL·내용연수 날짜", limit: 20,
    guide: "규칙으로 나온 추천을 AI가 한 번 더 검토해 의견을 씁니다. 추천 자체는 바뀌지 않습니다.",
    prompt: (items) => `당신은 IT자산 통합보수정비 계약을 검토하는 담당자입니다. 규칙으로 계산한 추천을 보고, 결정하는 사람에게 도움이 되는 의견을 쓰세요.

규칙
- 아래에 적힌 사실만 쓰고, 없는 날짜나 금액을 만들지 마세요.
- opinion은 두 문장 이내의 한국어로, 무엇을 먼저 확인하거나 결정할지 쓰세요.
- priority는 "높음", "보통", "낮음" 중 하나입니다.

대상 (기준일 ${today()})
${JSON.stringify(items, null, 1)}

아래 형식의 JSON 배열만 코드 블록 하나로 답하세요. 모든 id를 포함하세요.
[{"id":"M1","priority":"높음","opinion":"의견"}]`,
    check(row) {
      if (!["높음", "보통", "낮음"].includes(row.priority) || typeof row.opinion !== "string") throw new AnswerError(`${row.id}의 의견 형식이 올바르지 않습니다.`);
    },
  },
};

const isWebAddress = (text) => typeof text === "string" && /^https?:\/\/[^\s]+$/i.test(text);

// 채팅 답변에서 JSON 배열을 찾아 요청한 항목과 하나씩 맞춰 본다.
function readAnswer(task, items, text) {
  const start = text.indexOf("["), blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).reverse();
  let rows = null;
  for (const block of [...blocks, start >= 0 ? text.slice(start, text.lastIndexOf("]") + 1) : ""]) {
    try { rows = JSON.parse(block); } catch { continue; }
    if (Array.isArray(rows)) break;
    rows = null;
  }
  if (!rows) throw new AnswerError("답변에서 JSON을 찾지 못했습니다. AI의 답변 전체를 복사해 붙여넣으세요.");
  const wanted = new Map(items.map((item) => [item.id, item])), found = new Map();
  for (const row of rows) {
    if (!row || !wanted.has(row.id)) throw new AnswerError(`요청하지 않은 항목(${String(row?.id).slice(0, 20)})이 있습니다. 다른 요청의 답변이 아닌지 확인하세요.`);
    if (found.has(row.id)) throw new AnswerError(`${row.id}가 두 번 있습니다.`);
    AI_TASKS[task].check(row, wanted.get(row.id));
    found.set(row.id, row);
  }
  const left = items.filter((item) => !found.has(item.id));
  if (left.length) throw new AnswerError(`답변에 ${left.map((i) => i.id).join(", ")}가 빠졌습니다.`);
  return items.map((item) => found.get(item.id));
}

// ── 요청 만들기 ── send는 AI에 보내는 값, keep은 이 기기에만 두는 값이다.
function eosProducts() {
  const products = new Map();
  for (const a of DB.assets) {
    if (stateOf(a.asset_status) !== "running" || a.category_major !== "하드웨어" || a.category_middle === "부품") continue;
    const key = productKey(a.manufacturer, a.model_name);
    if (!key) continue;
    if (!products.has(key)) products.set(key, { key, manufacturer: a.manufacturer, model_name: a.model_name, count: 0 });
    products.get(key).count += 1;
  }
  return [...products.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

const eosRequest = (products) => products.map((p, i) => ({ send: { id: `M${i + 1}`, 제조사: p.manufacturer, 모델명: p.model_name }, keep: p }));

function similarity(a, b) {
  const pairs = (t) => new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)));
  const x = pairs(a), y = pairs(b);
  if (!x.size || !y.size) return 0;
  return (2 * [...x].filter((p) => y.has(p)).length) / (x.size + y.size);
}

function modelRequest(results) {
  const names = new Map();
  for (const r of results) {
    if (!r.kind || r.modelKnown) continue;
    const key = productKey(r.row.manufacturer, r.row.model_name);
    if (key) names.set(key, r.row);
  }
  const known = eosProducts();
  return [...names].slice(0, AI_TASKS.model.limit).map(([key, row], i) => {
    const near = known.map((p) => ({ p, s: Math.max(similarity(key, p.key), similarity(compact(row.model_name), compact(p.model_name))) }))
      .filter((c) => c.s > 0.15).sort((a, b) => b.s - a.s).slice(0, 8).map((c) => c.p);
    return {
      send: { id: `M${i + 1}`, 제조사: row.manufacturer, 모델명: row.model_name, candidates: near.map((p, n) => ({ id: `C${n + 1}`, 제조사: p.manufacturer, 모델명: p.model_name })) },
      keep: { key, row, near },
    };
  }).filter((item) => item.send.candidates.length);
}

// 계약명, 위치, 시리얼번호, 부서, 이름, 금액은 넣지 않는다.
function reviewRequest(results) {
  const lifecycle = new Map(DB.lifecycle.map((l) => [l.product, l]));
  return results.filter((r) => r.asset).slice(0, AI_TASKS.review.limit).map((r, i) => ({
    send: {
      id: `M${i + 1}`, 제조사: r.asset.manufacturer, 모델명: r.asset.model_name, 추천: REC[r.recommendation][0], 사유: r.reasons.map((x) => REASON[x.code]),
      무상보증종료일: r.asset.maintenance_end || null, EOSL: lifecycle.get(productKey(r.asset.manufacturer, r.asset.model_name))?.eosl_on || null, 내용연수종료일: usefulLifeOf(r.asset)?.end || null,
    },
    keep: r,
  }));
}
