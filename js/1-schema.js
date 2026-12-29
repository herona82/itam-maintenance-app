// 표(테이블)의 구조. DB 대신 이 파일이 "어떤 표에 어떤 항목이 있는지"를 정한다.
"use strict";

// 자산내역의 54개 항목: [이름, 엑셀 제목, 종류(t 글자, d 날짜, n 숫자), 묶음]
const ASSET_FIELDS = [
  ["asset_type", "S", "t", "기본"],
  ["registered_on", "등록일", "d", "기본"],
  ["acquired_on", "취득일", "d", "기본"],
  ["code", "자산코드", "t", "기본"],
  ["parent_code", "주자산코드", "t", "기본"],
  ["name", "자산명", "t", "기본"],
  ["category_major", "대분류", "t", "기본"],
  ["category_middle", "중분류", "t", "기본"],
  ["category_minor", "소분류", "t", "기본"],
  ["asset_status", "자산상태", "t", "기본"],
  ["usage_type", "사용범주", "t", "기본"],
  ["quantity", "수량", "n", "기본"],
  ["service", "서비스구분", "t", "업무"],
  ["business_unit", "단위업무", "t", "업무"],
  ["business_detail", "세부업무", "t", "업무"],
  ["function", "기능", "t", "업무"],
  ["region", "지역", "t", "위치와 담당"],
  ["location", "위치", "t", "위치와 담당"],
  ["managing_division", "관리본부", "t", "위치와 담당"],
  ["managing_department", "관리부서", "t", "위치와 담당"],
  ["managing_team", "관리팀", "t", "위치와 담당"],
  ["manager", "관리자", "t", "위치와 담당"],
  ["using_division", "사용본부", "t", "위치와 담당"],
  ["using_department", "사용부서", "t", "위치와 담당"],
  ["using_team", "사용팀", "t", "위치와 담당"],
  ["user_name", "사용자", "t", "위치와 담당"],
  ["owner_company", "소유회사", "t", "위치와 담당"],
  ["manufacturer", "제조사", "t", "제품"],
  ["model_name", "모델명", "t", "제품"],
  ["version", "버전", "t", "제품"],
  ["serial_number", "시리얼번호", "t", "제품"],
  ["domestic", "국산여부", "t", "제품"],
  ["item_code", "품목코드", "t", "제품"],
  ["barcode", "바코드", "t", "제품"],
  ["asset_id", "자산ID", "t", "제품"],
  ["supplier", "공급회사", "t", "제품"],
  ["received_on", "입고일", "d", "제품"],
  ["maintenance_status", "보수유지현황", "t", "보수정비"],
  ["maintenance_years", "보수유지 년수", "t", "보수정비"],
  ["maintenance_start", "보수유지시작일", "d", "보수정비"],
  ["maintenance_end", "보수유지종료일", "d", "보수정비"],
  ["maintenance_contract", "보수유지계약명", "t", "보수정비"],
  ["eos_on", "EOS일", "d", "보수정비"],
  ["replace_on", "교체예정일", "d", "보수정비"],
  ["disposed_on", "불용일", "d", "보수정비"],
  ["contract_number", "계약번호", "t", "계약과 금액"],
  ["contract_name", "계약명", "t", "계약과 금액"],
  ["inventory_result", "재물조사결과", "t", "기타"],
  ["note", "비고", "t", "기타"],
];
// 금액은 다른 파일에 따로 암호화한다. ITAM관리자 비밀번호로만 열린다.
const MONEY_FIELDS = [
  ["acquisition_amount", "도입금액", "n", "금액"],
  ["maintenance_unit_price", "보수유지단가", "n", "금액"],
  ["target_amount", "대상금액", "n", "금액"],
  ["maintenance_rate", "요율", "n", "금액"],
  ["maintenance_amount", "보수유지금액", "n", "금액"],
];
const LABEL = Object.fromEntries([...ASSET_FIELDS, ...MONEY_FIELDS].map(([key, label]) => [key, label]));

// 운영현황과 계약목록에서 쓰는 항목: [이름, 화면 이름, 종류, 엑셀 제목으로 볼 만한 말]
const SOURCE_FIELDS = {
  operations: [
    ["code", "자산코드", "t", ["자산코드", "자산번호", "관리번호"]],
    ["serial_number", "시리얼번호", "t", ["시리얼번호", "시리얼", "s/n", "sn", "serial", "제조번호"]],
    ["manufacturer", "제조사", "t", ["제조사", "제조업체", "벤더"]],
    ["model_name", "모델명", "t", ["모델명", "모델", "장비모델"]],
    ["name", "장비명", "t", ["장비명", "자산명", "호스트명", "hostname"]],
    ["location", "위치", "t", ["위치", "설치위치", "설치장소", "상면"]],
    ["department", "관리부서", "t", ["관리부서", "운영부서", "담당부서", "부서"]],
    ["status", "운영상태", "t", ["운영상태", "상태", "사용여부", "가동여부", "운영여부"]],
  ],
  contracts: [
    ["code", "자산코드", "t", ["자산코드", "자산번호", "관리번호"]],
    ["serial_number", "시리얼번호", "t", ["시리얼번호", "시리얼", "s/n", "sn", "serial", "제조번호"]],
    ["manufacturer", "제조사", "t", ["제조사", "제조업체", "벤더"]],
    ["model_name", "모델명", "t", ["모델명", "모델", "장비모델", "규격"]],
    ["name", "장비명", "t", ["장비명", "자산명", "품명", "품목명", "품목"]],
    ["location", "위치", "t", ["위치", "설치위치", "설치장소"]],
    ["department", "관리부서", "t", ["관리부서", "운영부서", "담당부서", "부서"]],
    ["contract_name", "계약명", "t", ["계약명", "계약건명", "사업명"]],
    ["start_on", "계약시작일", "d", ["계약시작일", "시작일", "유지보수시작일"]],
    ["end_on", "계약종료일", "d", ["계약종료일", "종료일", "만료일", "유지보수종료일"]],
  ],
};
const SOURCE_TITLE = { operations: "IT자산운영현황", contracts: "통합보수정비계약목록" };

// 표 하나가 암호화 파일 하나다. key: common(두 역할), money(ITAM관리자)
const TABLES = {
  assets: { title: "IT자산내역", key: "common", columns: [...ASSET_FIELDS.map((f) => f[0]), "issues", "missing"] },
  amounts: { title: "금액", key: "money", columns: ["code", ...MONEY_FIELDS.map((f) => f[0])] },
  operations: { title: SOURCE_TITLE.operations, key: "common", columns: ["line", ...SOURCE_FIELDS.operations.map((f) => f[0])] },
  contracts: { title: SOURCE_TITLE.contracts, key: "common", columns: ["line", ...SOURCE_FIELDS.contracts.map((f) => f[0])] },
  useful_life: { title: "내용연수", key: "common", columns: ["middle", "minor", "years", "note"] },
  lifecycle: { title: "EOS/EOSL", key: "common", columns: ["product", "manufacturer", "model_name", "eos_on", "eosl_on", "source_url", "evidence", "method", "confirmed_on"] },
  aliases: { title: "모델명 연결", key: "common", columns: ["from", "to", "from_name", "to_name", "confirmed_on"] },
  links: { title: "자산 연결", key: "common", columns: ["source", "row", "code", "confirmed_on"] },
  decisions: { title: "검토 결과", key: "common", columns: ["id", "recommendation", "biz", "itam", "memo", "opinion", "updated_on"] },
  requests: { title: "신규 자산 등록", key: "common", columns: ["id", "status", "reason", "created_on", "updated_at", "code", "name", "category_major", "category_middle", "category_minor", "manufacturer", "model_name", "serial_number", "acquired_on", "maintenance_start", "maintenance_end", "managing_department", "manager", "location", "service", "note"] },
  history: { title: "작업 이력", key: "common", columns: ["at", "role", "action"] },
};

// 처음 넣어 두는 내용연수. 앱에서 고칠 수 있다. 위에서부터 처음 맞는 줄을 쓴다. 소분류가 비면 중분류 전체다.
const DEFAULT_USEFUL_LIFE = [
  ["", "SAN스위치", 6, "각종 SAN 스위치"],
  ["통신장비", "라우터", 8, "네트워크장비(라우터)"],
  ["통신장비", "스위치", 6, "네트워크장비(스위치)"],
  ["보안장비", "", 5, "방화벽, VPN, DDoS 등"],
  ["서버", "", 6, "Unix, x86, 메인프레임 등"],
  ["저장장치", "", 6, "스토리지"],
  ["백업장비", "", 6, "PTL, VTL 등"],
  ["", "플래시메모리", 7, "보안USB 등"],
  ["", "시각동기화", 9, "NTP서버 등"],
].map(([middle, minor, years, note]) => ({ middle, minor, years, note }));
