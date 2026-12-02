#!/usr/bin/env node
/**
 * build-inter.mjs
 * ---------------------------------------------------------------
 * Transforms the "Inter S45 2026 - Sale part" per-month case-ledger sheets
 * (src/data/m365Raw.json, refreshed daily by scripts/fetch-m365-data.mjs)
 * into src/data/interSale.json — one row per Inter (international patient)
 * case/line-item, date-range filterable in App.jsx the same way RAW_TX is.
 *
 * Replaces the old hand-typed INTER_BY_DOCTOR_MONTH, which only ever had
 * two months (jun26/jul26) entered once and never updated — any other
 * month/date-range picked on the dashboard showed "ไม่มีข้อมูล" even
 * though the source workbook has been fetched automatically every night
 * all along (it just wasn't wired into anything). NOTE: there is no
 * "June 06" sheet in the actual workbook (only Jan/Feb/March/April/May/
 * July/August exist) — App.jsx keeps the old jun26 static object as a
 * fallback specifically for June since there's no source to regenerate it
 * from; every other month comes from this script.
 *
 * Sheet layout: header row 0, one row per case/line-item. A patient with
 * multiple procedures (e.g. Nose Open + Breast in the same visit) gets one
 * row per procedure — later rows leave HN/Date/Name-Surname blank
 * (spreadsheet-style "same as row above"), so this script forward-fills
 * both the date AND the name from the last row that had one. Column names
 * vary slightly month to month ("Medical check up\nEtc." / "Medical check
 * up +etc" / "Medical chech up" typo / plain "Medical check up", "Date" vs
 * "Date OR") — resolved by fuzzy header matching (findCol) instead of
 * fixed indices.
 *
 * `name` (added 2026-12, per user direction) — unlike build-bad-lead.mjs,
 * this does NOT redact the patient name: App.jsx's "Inbox & Lead" page
 * shows real names for every other procedure's "ปิด OR" customer list
 * (from RAW_TX), so Inter cases need the same field to appear in that same
 * table when the "Inter" procedure filter is selected (previously showed
 * 0 rows always — INTER_SALE_DATA cases never had a name at all).
 *
 * deposit = Online price + Medical check up/Etc. column (NOT Top up)
 * total = the Total column, as-is — same formula the old hand-typed
 * INTER_BY_DOCTOR_MONTH used (see its comment in App.jsx).
 *
 * Doctor codes (TY/BOY/BIG/PED/PEK/NORN/TERNG/ROSE/CHE/TUNE/BRITE/JIJA/...)
 * are kept as their own opaque buckets — deliberately NOT mapped onto the
 * Thai-named doctor roster used elsewhere in the app (RAW_TX, doctor-hero
 * posts). The original hand-typed INTER_DOCTOR_LABELS already treated e.g.
 * "BOY"/"PEK" as generic "หมอ Boy"/"หมอ Pek" labels rather than the Thai
 * "หมอบอย"/"หมอเป๊ก" spelling used in RAW_TX, so this keeps that existing
 * convention instead of guessing whether they're the same person — App.jsx
 * merges any new code into INTER_DOCTOR_LABELS automatically as "หมอ
 * <CODE>", no per-code mapping needed here.
 *
 * Surgery names map onto INTER_PROC_LABELS' existing categories where
 * there's a clear match (OPEN RHINO -> nose_open, Breast Augmentation ->
 * breast, ...); anything else (Filler/Forehead/Eye/Fat transfer/Lips)
 * buckets into "other" rather than being silently dropped (see the
 * "ตัดถุงใต้ตา" incident in build-raw-tx.mjs's history for why dropping
 * unmapped rows is the wrong default).
 *
 * Run manually:
 *   node scripts/build-inter.mjs
 *
 * Run automatically: see .github/workflows/update-m365-data.yml
 * ---------------------------------------------------------------
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// ชื่อชีตขึ้นต้นด้วยชื่อเดือนภาษาอังกฤษเสมอ แต่รูปแบบที่เหลือไม่คงที่ ("Jan 01"/"Feb02"/"March 03" — เว้นวรรค/
// เลขท้ายไม่ตรงกัน) จึงพาร์สจาก 3 ตัวอักษรแรกของชื่อเดือนแทนการจับคู่ชื่อชีตแบบตายตัว — เดือนใหม่ที่ทีมเพิ่มชีตมา
// (เช่น "September 09") จะถูกดึงเข้ามาเองโดยไม่ต้องแก้โค้ดตรงนี้อีก (เดิม SHEET_MONTH ค้างอยู่แค่ถึงเดือนสิงหาคม)
const ENGLISH_MONTH_PREFIXES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
function sheetNameToInterMonth(sheetName) {
  const m = /^([A-Za-z]+)/.exec(sheetName.trim());
  if (!m) return null;
  const monthNum = ENGLISH_MONTH_PREFIXES[m[1].toLowerCase().slice(0, 3)];
  return monthNum ? `2026-${String(monthNum).padStart(2, "0")}` : null;
}

const SURGERY_MAP = {
  "nose open": "nose_open",
  "open rhino": "nose_open",
  "semi open": "nose_semi",
  breast: "breast",
  "breast augmentation": "breast",
  endotine: "endotine",
  "etc.": "etc",
  etc: "etc",
  "brow lift": "brow_lift",
  "lipo (face)": "lipo_face",
};

function findCol(header, test) {
  return header.findIndex((h) => typeof h === "string" && test(h.trim().toLowerCase()));
}

function excelDate(s) {
  const dt = new Date(Math.round((s - 25569) * 86400 * 1000));
  return dt.toISOString().slice(0, 10);
}

// ดึงเฉพาะ "วันที่ในเดือน" (1-31) จาก Excel serial number หรือสตริง D/M/YYYY (แบบไทย วันขึ้นก่อน) — ไม่สนใจ
// เดือน/ปีที่กรอกในเซลล์เองเลย แล้วประกอบกลับเป็นวันที่ด้วย monthIso ของ "ชีต" เสมอ (เช่น ชีต "Nov 11" = พ.ย. 2569
// เสมอ) ตามที่ผู้ใช้ยืนยัน 2026-12 ว่า "ยอดขายลงในชีตเดือนไหน = เป็นของเดือนนั้น" ไม่ใช่ปี/เดือนในช่อง OR Date เอง
// (ซึ่งใช้แยกสำหรับ Inbox/Lead ที่อื่นในระบบ ไม่ใช่ส่วนนี้) — เดิมเช็คแค่ช่วงปี 2025-2027 กว้างเกินไป จับ Typo ปีแบบ
// "2026 พิมพ์เป็น 2027/2028" ไม่ได้เลย (พบจริงในชีต "Nov 11": 3 แถวรวม ฿1,576,970 ถูกดันไปเป็นปี 2570/2571 แทน
// เพราะกรอกผิด — ทำให้ Dashboard มองไม่เห็นยอดนี้ในเดือน พ.ย. 2569 เลย จนกว่าจะมีคนเลือกดูช่วงปี 2570/2571 ซึ่งไม่มี
// ใครเลือกดู) ฟังก์ชันนี้แก้ปัญหานั้นที่ต้นเหตุ — คงแค่ "วัน" จากที่กรอกไว้ (เชื่อถือได้สูงกว่ามาก เพราะคนละชนิด Typo
// กับปี) แล้วใช้เดือน/ปีจากชื่อชีตแทนเสมอ พร้อม validate ว่าวันที่ประกอบกลับมาเป็นวันจริงของเดือนนั้น (กัน "30 ก.พ."
// ถ้าเผลอพิมพ์วันผิดด้วย) คืน null ถ้าสร้างวันที่ไม่ได้เลย (แถวนั้นไม่มีวันระบุ — ใช้ lastDate forward-fill ต่อไปตามเดิม)
function parseInterDate(raw, monthIso) {
  let day = null;
  if (typeof raw === "number") {
    day = new Date(Math.round((raw - 25569) * 86400 * 1000)).getUTCDate();
  } else if (typeof raw === "string") {
    const m = raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) day = Number(m[1]);
  }
  if (day == null) return null;

  const iso = `${monthIso}-${String(day).padStart(2, "0")}`;
  const [y, mo, d] = iso.split("-").map(Number);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return iso;
}

function main() {
  const m365Path = path.resolve("src/data/m365Raw.json");
  const m365 = JSON.parse(readFileSync(m365Path, "utf8"));
  const wb = m365.workbooks?.inter_sale_part;
  if (!wb) {
    console.error('Could not find "inter_sale_part" workbook in src/data/m365Raw.json.');
    process.exit(1);
  }

  const cases = [];
  const doctorLabels = {};
  const unmappedSurgeries = new Set();
  const skipped = [];

  const sheetEntries = Object.keys(wb)
    .map((sheetName) => {
      const monthIso = sheetNameToInterMonth(sheetName);
      return monthIso ? [sheetName, monthIso] : null;
    })
    .filter(Boolean)
    .sort((a, b) => a[1].localeCompare(b[1]));

  for (const [sheetName, monthIso] of sheetEntries) {
    const sheet = wb[sheetName];
    if (!sheet || sheet.length < 2) continue; // ชีตนี้ไม่มีในไฟล์ตอนนี้ (เช่น June) — ข้ามเงียบๆ

    // หาแถว header จริง — ปกติอยู่แถวแรก (index 0) แต่บางชีต (พบครั้งแรกใน "Oct 10") มีแถวขยะ/เลข serial
    // วันที่ค้างอยู่ก่อนแถว header จริง (เช่น [46296,"","",...]) ทำให้ sheet[0] ไม่ใช่ header เลยหาคอลัมน์ไม่เจอ
    // และทั้งชีตถูกข้ามไปเงียบๆ ทั้งที่มีข้อมูลเคสจริงอยู่ข้างใน — ไล่หาใน 3 แถวแรกแทนที่จะเชื่อว่า index 0 เสมอ
    let headerRowIdx = -1;
    let dateCol = -1, doctorCol = -1, surgeryCol = -1, onlineCol = -1, medicalCol = -1, totalCol = -1, nameCol = -1;
    for (let i = 0; i < Math.min(3, sheet.length); i++) {
      const candidate = sheet[i];
      const dCol = findCol(candidate, (h) => h === "doctor");
      const sCol = findCol(candidate, (h) => h === "surgery");
      const tCol = findCol(candidate, (h) => h === "total");
      if (dCol >= 0 && sCol >= 0 && tCol >= 0) {
        headerRowIdx = i;
        doctorCol = dCol;
        surgeryCol = sCol;
        totalCol = tCol;
        dateCol = findCol(candidate, (h) => h.includes("date"));
        onlineCol = findCol(candidate, (h) => h === "online price");
        medicalCol = findCol(candidate, (h) => h.includes("medical"));
        nameCol = findCol(candidate, (h) => h.includes("name"));
        break;
      }
    }
    if (headerRowIdx < 0) {
      console.warn(`  ! Sheet "${sheetName}": couldn't find Doctor/Surgery/Total columns in the first 3 rows — skipping sheet.`);
      continue;
    }

    let lastDate = `${monthIso}-01`; // fallback ถ้าแถวแรกๆ ของชีตไม่มีวันที่ระบุเลย
    let lastName = null; // ชื่อลูกค้า — forward-fill เหมือน lastDate เพราะแถวต่อของเคสเดียวกัน (หัตถการที่ 2 ขึ้นไป) เว้นชื่อว่างไว้เหมือนวันที่
    for (const r of sheet.slice(headerRowIdx + 1)) {
      if (!r.some((c) => c !== "" && c != null)) continue; // แถวว่างล้วน
      const rawDate = dateCol >= 0 ? r[dateCol] : null;
      const parsedDate = parseInterDate(rawDate, monthIso);
      if (parsedDate) lastDate = parsedDate; // มีวันที่ระบุ -> ใช้และจำไว้ใช้กับแถวถัดไปที่ว่าง (เคสเดียวกัน หลายหัตถการ)
      const rawName = nameCol >= 0 ? r[nameCol] : null;
      if (typeof rawName === "string" && rawName.trim()) lastName = rawName.trim();
      // แจ้งเตือนเฉยๆ (ไม่บล็อก) ถ้าปี/เดือนที่กรอกในเซลล์เองไม่ตรงกับชื่อชีต — parseInterDate แก้ให้เป็นเดือนของ
      // ชีตเสมอแล้ว (ดูคอมเมนต์ฟังก์ชัน) แต่ log ไว้ให้เห็นว่าแก้ไปกี่แถว/แถวไหนบ้าง เผื่อ Typo วันที่ (ไม่ใช่แค่ปี)
      // จะได้ตรวจสอบย้อนหลังได้จาก GitHub Actions log ของ workflow นี้ — ต้องเช็คทั้ง Excel serial number (รูปแบบ
      // ที่เจอจริงในชีตนี้ทุกแถว ไม่ใช่สตริง) และสตริง D/M/YYYY (เผื่อชีตอื่นกรอกเป็นสตริงตรงๆ)
      let enteredYearMonth = null;
      if (typeof rawDate === "number") {
        enteredYearMonth = excelDate(rawDate).slice(0, 7);
      } else if (typeof rawDate === "string") {
        const m = rawDate.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (m) enteredYearMonth = `${m[3]}-${m[2].padStart(2, "0")}`;
      }
      if (enteredYearMonth && enteredYearMonth !== monthIso) {
        console.warn(`  ! Sheet "${sheetName}": date cell (raw: ${JSON.stringify(rawDate)}, entered as ${enteredYearMonth}) doesn't match this sheet's month (${monthIso}) — treated as day ${parsedDate?.slice(-2)} of ${monthIso} instead.`);
      }

      const doctorRaw = r[doctorCol];
      const surgeryRaw = r[surgeryCol];
      const total = r[totalCol];
      // เดิมต้องมี doctorRaw ด้วยถึงจะนับเป็นเคส ทำให้เคสจริงที่มี HN/ชื่อ/วันที่ OR/หัตถการ/ยอดครบ แต่ช่องหมอว่าง
      // (ยังไม่ระบุหมอ) ถูกข้ามไปเงียบๆ — พบครั้งแรกในชีต "Oct 10" 3 แถว รวม ฿779,880 (ยอดรวมในชีตเองคือ
      // ฿2,092,109 แต่ก่อนแก้ไขสคริปต์นี้ดึงมาได้แค่ ฿1,312,229 ตรงกับผลต่าง) — เหมือนทุกเคส unmapped-field ก่อนหน้า
      // ในสคริปต์พี่น้อง (build-raw-tx.mjs) บทเรียนเดียวกัน: field ที่ไม่ครบไม่ควรทำให้ทั้งแถวหายไป ใช้ "รอระบุ"
      // แทนเหมือนที่ build-raw-tx.mjs ทำกับ "Doctor" ว่าง — ยังต้องมี surgeryRaw/total ครบเพราะแถวสรุปท้ายชีต
      // (เช่นแถวรวมยอดทั้งชีต) ก็มีช่อง Doctor ว่างเหมือนกัน แต่ surgeryRaw ว่างด้วยเสมอ จึงยังกรองออกได้ถูกต้อง
      if (!surgeryRaw || typeof total !== "number") continue; // แถวสรุป/ว่าง ไม่ใช่เคสจริง

      const doctorCode = doctorRaw ? String(doctorRaw).trim().toLowerCase() : "รอระบุ";
      if (!doctorLabels[doctorCode]) doctorLabels[doctorCode] = doctorRaw ? String(doctorRaw).trim().toUpperCase() : "รอระบุ";

      const surgeryKey = SURGERY_MAP[String(surgeryRaw).trim().toLowerCase()];
      if (!surgeryKey) unmappedSurgeries.add(String(surgeryRaw).trim());
      const proc = surgeryKey || "other";

      const online = typeof r[onlineCol] === "number" ? r[onlineCol] : 0;
      const medical = medicalCol >= 0 && typeof r[medicalCol] === "number" ? r[medicalCol] : 0;
      const deposit = online + medical;

      cases.push({ d: lastDate, doctor: doctorCode, proc, deposit, total, name: lastName });
    }
  }

  cases.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));

  if (unmappedSurgeries.size > 0) {
    console.warn(`Surgery names bucketed into "other" (not in SURGERY_MAP): ${[...unmappedSurgeries].join(", ")}`);
  }

  const outPath = path.resolve("src/data/interSale.json");
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source:
          'Generated by scripts/build-inter.mjs from the "Inter S45 2026 - Sale part.xlsx" SharePoint workbook ' +
          "(per-case ledger, one sheet per month). No June sheet exists in the source file — App.jsx keeps the " +
          "old hand-verified jun26 static totals for that month specifically.",
        doctorLabels,
        cases,
      },
      null,
      2
    )
  );
  console.log(`Wrote ${outPath} (${cases.length} case rows, ${Object.keys(doctorLabels).length} doctor codes)`);
}

main();
