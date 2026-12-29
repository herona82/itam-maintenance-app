// 엑셀을 읽어 표에 넣을 값으로 바꾼다.
"use strict";

class ExcelError extends Error {}

const cleanHeader = (text) => String(text ?? "").replace("(*)", "").replace(/\s+/g, "");
const pad = (n) => String(n).padStart(2, "0");
const isoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const today = () => isoDate(new Date());
const addDays = (iso, days) => {
  const date = new Date(iso + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const addYears = (iso, years) => {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${pad(m)}-${pad(Math.min(d, last))}`;
};
const isDate = (text) => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);
const isOddDate = (text) => text < "1980" || text >= "2101";

function toText(raw) {
  if (raw == null) return "";
  return String(raw).replaceAll("\u0000", "").trim();
}

// [값, 문제]. 읽을 수 없는 값은 비우고 원래 값을 문제로 남긴다.
function toDate(raw, date1904) {
  if (typeof raw === "number" && raw > 20000 && raw < 80000) raw = addDays(date1904 ? "1904-01-01" : "1899-12-30", Math.floor(raw));
  const text = toText(raw);
  if (!text) return ["", null];
  const m = /^(\d{4})\D?(\d{1,2})\D?(\d{1,2})\D?$/.exec(text);
  const value = m && `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if (!value || !isDate(value)) return ["", `날짜로 읽을 수 없는 값 '${text.slice(0, 30)}'`];
  return [value, isOddDate(value) ? `날짜 확인 필요 (${value})` : null];
}

function toNumber(raw) {
  const text = toText(raw).replaceAll(",", "");
  if (!text) return ["", null];
  const value = Number(text);
  return Number.isFinite(value) ? [value, null] : ["", `숫자로 읽을 수 없는 값 '${text.slice(0, 30)}'`];
}

function openBook(buffer) {
  let book;
  try {
    book = XLSX.read(buffer, { dense: true, cellFormula: false, cellHTML: false, cellText: false });
  } catch {
    throw new ExcelError("엑셀 파일을 열 수 없습니다. 암호가 걸려 있거나 손상된 파일인지 확인하세요.");
  }
  return { book, date1904: Boolean(book.Workbook?.WBProps?.date1904), get sheets() { return book.SheetNames.map((name) => ({ name, rows: sheetRows(book, name) })); } };
}
const sheetRows = (book, name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true, defval: null, blankrows: true });
function openSheet(buffer) {
  const { book, date1904 } = openBook(buffer), sheet = book.SheetNames[0];
  return { rows: sheetRows(book, sheet), sheet, sheets: book.SheetNames.length, date1904 };
}

// ── IT자산내역: 정해진 54개 항목 ──
function readAssets(buffer) {
  const { rows, date1904 } = openSheet(buffer);
  const header = (rows[0] || []).map(cleanHeader), fields = [...ASSET_FIELDS, ...MONEY_FIELDS];
  const missing = fields.filter(([, label]) => !header.includes(cleanHeader(label)));
  if (missing.length) throw new ExcelError("첫 행에서 다음 항목을 찾지 못했습니다: " + missing.map((f) => f[1]).join(", "));
  const columns = fields.map(([key, label, type]) => [header.indexOf(cleanHeader(label)), key, label, type]);
  const codeColumn = header.indexOf("자산코드"), money = new Set(MONEY_FIELDS.map((f) => f[0]));
  const assets = [], amounts = [], errors = [], lines = new Map(), repeated = new Set();
  rows.forEach((cells, index) => {
    if (index === 0) return;
    const code = toText(cells[codeColumn]);
    if (!code) {
      // 제목 아래의 합계 행과 빈 행은 자산이 아니다.
      if (cells.some((v) => typeof v === "string" && v.trim())) errors.push(`${index + 1}행: 자산코드가 없습니다.`);
      return;
    }
    if (lines.has(code)) {
      errors.push(`${index + 1}행: 자산코드 ${code}가 ${lines.get(code)}행과 중복됩니다. 두 행 모두 반영하지 않습니다.`);
      repeated.add(code);
      return;
    }
    lines.set(code, index + 1);
    const asset = { missing: "" }, amount = { code }, issues = [];
    for (const [column, key, label, type] of columns) {
      const [value, problem] = type === "d" ? toDate(cells[column], date1904) : type === "n" ? toNumber(cells[column]) : [toText(cells[column]), null];
      (money.has(key) ? amount : asset)[key] = value;
      if (problem) (money.has(key) ? errors : issues).push(money.has(key) ? `${index + 1}행: ${label} ${problem}` : `${label}: ${problem}`);
    }
    if (asset.maintenance_start && asset.maintenance_end && asset.maintenance_start > asset.maintenance_end) issues.push("보수유지종료일이 시작일보다 빠름");
    asset.issues = issues.join("\n");
    assets.push(asset);
    amounts.push(amount);
  });
  if (!assets.length) throw new ExcelError("자산이 한 건도 없는 파일입니다.");
  const keep = (row) => !repeated.has(row.code);
  return { assets: assets.filter(keep), amounts: amounts.filter(keep), errors, repeated };
}

// 지금 자산과 비교한다. 엑셀에 없는 자산은 지우지 않고 표시만 한다.
function compareAssets(parsed) {
  const now = new Map(DB.assets.map((a) => [a.code, a])), keys = ASSET_FIELDS.map((f) => f[0]);
  const result = { created: [], changed: [], same: 0, gone: [] };
  for (const asset of parsed.assets) {
    const old = now.get(asset.code);
    now.delete(asset.code);
    if (!old) { result.created.push(asset); continue; }
    const diff = keys.filter((k) => String(old[k]) !== String(asset[k])).map((k) => [LABEL[k], old[k], asset[k]]);
    if (diff.length) result.changed.push([asset, diff]); else result.same += 1;
  }
  result.gone = [...now.values()].filter((a) => !parsed.repeated.has(a.code));
  // 중복으로 반영하지 않는 자산은 예전 값을 그대로 둔다.
  result.untouched = [...now.values()].filter((a) => parsed.repeated.has(a.code));
  return result;
}

function applyAssets(parsed, compared) {
  const kept = new Set([...compared.gone, ...compared.untouched].map((a) => a.code));
  DB.assets = [...parsed.assets, ...compared.untouched, ...compared.gone.map((a) => ({ ...a, missing: "Y" }))];
  DB.amounts = [...parsed.amounts, ...DB.amounts.filter((a) => kept.has(a.code))];
}

// ── 운영현황: 양식이 달라도 제목을 연결해 읽는다 ──
function guessColumns(kind, header) {
  const names = header.map((h) => cleanHeader(h).toLowerCase()), used = new Set(), mapping = {};
  for (const exact of [true, false]) {
    for (const [key, , , words] of SOURCE_FIELDS[kind]) {
      if (mapping[key] !== undefined) continue;
      for (const word of words.map((w) => w.toLowerCase())) {
        const index = names.findIndex((n, i) => n && !used.has(i) && (exact ? n === word : word.length > 1 && n.includes(word)));
        if (index >= 0) { mapping[key] = index; used.add(index); break; }
      }
    }
  }
  return mapping;
}

function findHeaderRow(kind, rows) {
  let best = 0, score = -1;
  rows.slice(0, 15).forEach((row, index) => {
    const found = Object.keys(guessColumns(kind, row)).length;
    if (found > score) { score = found; best = index; }
  });
  return best;
}

function readSource(kind, book, headerRow, mapping) {
  const result = [], problems = [];
  book.rows.forEach((cells, index) => {
    if (index <= headerRow) return;
    const row = { line: index + 1 };
    for (const [key, label, type] of SOURCE_FIELDS[kind]) {
      const raw = mapping[key] === undefined ? "" : cells[mapping[key]];
      if (type === "d") {
        const [value, problem] = toDate(raw, book.date1904);
        row[key] = value;
        if (problem) problems.push(`${index + 1}행 ${label}: ${problem}`);
      } else row[key] = toText(raw);
    }
    if (row.code || row.serial_number || row.model_name) result.push(row);
  });
  if (!result.length) throw new ExcelError("읽을 수 있는 행이 없습니다. 제목 행과 항목 연결을 확인하세요.");
  return { rows: result, problems };
}

function saveExcel(name, header, rows) {
  const sheet = XLSX.utils.aoa_to_sheet([header, ...rows]);
  sheet["!cols"] = header.map((h) => ({ wch: Math.max(12, h.length * 2) }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "목록");
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  saveFile(`${name}_${today()}.xlsx`, new Blob([XLSX.write(book, { type: "array", bookType: "xlsx" })], { type }));
}

function saveFile(name, blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
