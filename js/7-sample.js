// 체험용 가상 자료. 회사, 사람, 모델은 모두 지어낸 것이다.
"use strict";

function fillSample() {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647, pick = (list) => list[Math.floor(random() * list.length)];
  const products = [
    ["통신장비", "L3스위치", "노바넷", "NX-3400"], ["통신장비", "라우터", "노바넷", "RX-920"], ["서버", "x86", "그린시스템", "GS-R740"],
    ["보안장비", "방화벽", "실드원", "SF-2100"], ["저장장치", "스토리지장치", "코어스택", "CS-500"],
  ];
  const now = today();
  for (let n = 1; n <= 240; n += 1) {
    const [middle, minor, manufacturer, model_name] = pick(products), code = "SAMPLE" + String(n).padStart(4, "0");
    const acquired = addDays(now, -Math.floor(200 + random() * 3400)), status = pick(["사용", "사용", "사용", "사용", "사용", "사용", "유휴", "불용"]);
    const inContract = random() < 0.35, end = addDays(acquired, 365 * pick([3, 5, 10]));
    const asset = Object.fromEntries(ASSET_FIELDS.map(([key]) => [key, ""]));
    Object.assign(asset, {
      asset_type: "S", code, parent_code: code, name: `가상 ${minor} ${n}`, category_major: "하드웨어", category_middle: middle, category_minor: minor, asset_status: status,
      usage_type: "가동", quantity: 1, registered_on: acquired, acquired_on: acquired, region: "서울", location: `전산실 ${1 + Math.floor(random() * 9)}열 ${1 + Math.floor(random() * 20)}번`,
      managing_department: pick(["가상네트워크부", "가상시스템부", "가상보안부"]), manager: pick(["김가상", "이가상", "박가상"]), manufacturer, model_name,
      serial_number: random() < 0.4 ? `SN${10000000 + n * 7919}` : "", maintenance_status: inContract ? "유상" : "무상", maintenance_start: acquired, maintenance_end: inContract ? "" : end,
      disposed_on: status === "불용" ? addDays(now, -60) : "", issues: "", missing: "",
    });
    DB.assets.push(asset);
    DB.amounts.push({ code, acquisition_amount: 1000000 * (5 + Math.floor(random() * 90)), maintenance_unit_price: "", target_amount: "", maintenance_rate: inContract ? 9 : "", maintenance_amount: "" });
    const common = { serial_number: asset.serial_number, manufacturer, model_name, name: asset.name, location: asset.location, department: asset.managing_department };
    if (status !== "불용" && random() < 0.95) {
      DB.operations.push({ line: DB.operations.length + 2, ...common, code: random() < 0.85 ? code : "", status: status === "유휴" ? "유휴" : "운영" });
    }
    if (inContract) {
      const moved = random() < 0.1;
      DB.contracts.push({ line: DB.contracts.length + 2, ...common, code: random() < 0.8 ? code : "", location: moved ? "제2센터 1열 1번" : asset.location, contract_name: "가상 통합보수정비", start_on: addDays(now, -200), end_on: addDays(now, 165) });
    }
  }
  // 같은 모델을 다르게 적은 계약 행. 'AI 모델명 짝 찾기'를 시험할 때 쓴다.
  for (const [maker, model] of [["NovaNet", "NX3400 스위치"], ["그린 시스템", "GSR-740 Server"], ["Shield One", "SF2100 방화벽"]]) {
    DB.contracts.push({ line: DB.contracts.length + 2, code: "", serial_number: "", manufacturer: maker, model_name: model, name: "", location: "", department: "가상시스템부", contract_name: "가상 통합보수정비", start_on: addDays(now, -200), end_on: addDays(now, 165) });
  }
  DB.lifecycle.push(
    { product: productKey("노바넷", "RX-920"), manufacturer: "노바넷", model_name: "RX-920", eos_on: addDays(now, -2000), eosl_on: addDays(now, -120), source_url: "https://example.com/rx-920", evidence: "가상 자료", method: "직접 입력", confirmed_on: now },
    { product: productKey("실드원", "SF-2100"), manufacturer: "실드원", model_name: "SF-2100", eos_on: addDays(now, -900), eosl_on: addDays(now, 200), source_url: "https://example.com/sf-2100", evidence: "가상 자료", method: "직접 입력", confirmed_on: now },
  );
}
