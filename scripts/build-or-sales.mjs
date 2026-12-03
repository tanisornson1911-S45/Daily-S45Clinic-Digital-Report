#!/usr/bin/env node
/**
 * build-or-sales.mjs
 * ---------------------------------------------------------------
 * Transforms the "ยอดORจริง+Forecast (พี่เปา)" sheet (src/data/m365Raw.json,
 * refreshed daily by scripts/fetch-m365-data.mjs) into src/data/orSales.json —
 * a daily "real OR closed" sales figure per doctor/procedure.
 *
 * This is the authoritative real-OR ledger the sales team ("พี่เปา") maintains
 * separately from "มัดจำ 2026" (RAW_TX's source) — one row per month+doctor+
 * procedure, with the case's value spread across day-of-month columns (1-31)
 * for the day(s) it actually closed. Comparing the two sources for July 2026
 * found this sheet totals ฿24,171,111 vs RAW_TX's ฿16,445,290 for the same
 * month — RAW_TX (มัดจำ 2026 sheet) is missing a large share of real closed-OR
 * sales, confirming the user's report that "ยอดขายรวมทุกช่องทาง" undercounts.
 * src/App.jsx now sums this file (via computeOrSalesForRange) instead of
 * RAW_TX's `tot` field for that metric, everywhere it's computed live
 * (non-July date ranges — July itself still uses the separately-validated
 * GRAND_TOTAL/CATEGORIES official figures, unchanged by this script).
 *
 * Row shape: [' ', เป้า, Forecast, ต้องทำเพิ่ม, เดือน, แพทย์, หัตถการ, จำนวนเคส,
 * "รวม (บาท)", <day 1>, <day 2>, ..., <day 31>] — "รวม (บาท)" was checked to
 * exactly equal the sum of the day columns for every row in the sheet (0
 * mismatches out of 256), so exploding the day columns loses no data.
 *
 * Inbox & Bad Lead's "จำนวนเคสที่ปิด OR" card counts entries (one per
 * non-empty day-column = one case's amount landing on that day) in the
 * selected date range, per the user's explicit direction to filter by the
 * day-columns (1-31) directly rather than trying to use the sheet's own
 * "จำนวนเคส" column (whole-month, not filterable by day — checked once
 * against a count of non-empty day-columns per row and found a small
 * mismatch on 8/246 rows, since a case can occasionally split its amount
 * across a different number of day cells than 1; day-filtering trades that
 * ~3% imprecision for being filterable by date range like every other card).
 *
 * Doctor names get the same "หมอจิจ๊ะ" -> "หมอจิ๊จ๊ะ" normalization as
 * build-raw-tx.mjs (same typo appears in this sheet too). Surgery names map
 * onto the app's 4 known procedure categories (nose_open/nose_semi/
 * breast_lipo/brow_hairline) using the same SURGERY_MAP definition as
 * build-raw-tx.mjs (redefined 2026-11-04, extended 2026-11-13 — see its
 * comments for why each name lands where it does); anything else
 * (Ultera/Filler/Skin/etc.) buckets into "other" so it's still counted in
 * the all-procedures total,
 * matching the "don't silently drop rows" lesson from build-raw-tx.mjs's
 * ตัดถุงใต้ตา incident. A handful of rows have
 * a stray Excel date serial in the "แพทย์" column instead of a name (visible
 * spreadsheet data-entry artifacts) — those fall back to "รอระบุ" like
 * build-raw-tx.mjs does for a blank doctor cell.
 *
 * Run manually:
 *   node scripts/build-or-sales.mjs
 *
 * Run automatically: see .github/workflows/update-m365-data.yml
 * ---------------------------------------------------------------
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const YEAR = 2026;
const THAI_MONTHS = {
  "มกราคม": 1, "กุมภาพันธ์": 2, "มีนาคม": 3, "เมษายน": 4, "พฤษภาคม": 5, "มิถุนายน": 6,
  "กรกฎาคม": 7, "สิงหาคม": 8, "กันยายน": 9, "ตุลาคม": 10, "พฤศจิกายน": 11, "ธันวาคม": 12,
};

// เดียวกับ DOCTOR_NAME_ALIASES ใน build-raw-tx.mjs — ชื่อหมอสะกดต่างกันในชีตนี้เช่นกัน
const DOCTOR_NAME_ALIASES = { "หมอจิจ๊ะ": "หมอจิ๊จ๊ะ" };
function normalizeDoctorName(name) {
  return DOCTOR_NAME_ALIASES[name] || name;
}

// นิยามหัตถการเหมือนกับ build-raw-tx.mjs ทุกประการ — เขียนใหม่ตามที่ผู้ใช้ยืนยัน 2026-11-04 (ดูคอมเมนต์ยาวที่
// SURGERY_MAP ของ build-raw-tx.mjs สำหรับเหตุผลแต่ละรายการ) หัตถการที่ไม่เข้าเกณฑ์ 4 กลุ่มนี้ไม่ต้องใส่ใน map เลย —
// ตกไปเป็น "other" โดยอัตโนมัติ (mapSurgery คืนค่า "other" เมื่อไม่เจอ key) ซึ่งยังนับรวมอยู่ใน "other" bucket ที่
// สคริปต์นี้ใช้อยู่แล้ว (ไม่ใช่ถูกดร็อปทิ้ง)
const SURGERY_MAP = {
  "nose open": "nose_open",
  "nose open (batten graft)": "nose_open",
  "เสริมจมูกโอเพ่น": "nose_open",
  "เสริมจมูกซี่โครง": "nose_open",
  "หัตถการ จี้rf": "nose_open", // ผู้ใช้ยืนยัน 2026-12-03

  "semi open": "nose_semi",
  "เสริมคาง": "nose_semi",
  "ตัดตกแต่งคาง": "nose_semi",
  "genioplasty": "nose_semi",
  "หัตถการปาก": "nose_semi",
  "ตกแต่งริมฝีปากบน": "nose_semi",
  "ตกแต่งปากริมฝีปากบน": "nose_semi", // สะกดอีกแบบของ "ตกแต่งริมฝีปากบน" พบในชีต "ยอดORจริง+Forecast (พี่เปา)"
  "ยกมุมปาก": "nose_semi", // เดิมอยู่ยกคิ้ว — ย้ายมากลุ่มปาก (Nose Semi Open) ตามนิยามใหม่ 2026-11-04
  "ปาก": "nose_semi",

  "brow lift": "brow_hairline",
  "ยกคิ้ว": "brow_hairline",
  "ดึงหน้า": "brow_hairline",
  "facelift": "brow_hairline",
  "เสริมหน้าผาก": "brow_hairline",
  "forehead": "brow_hairline",
  "ดูดไขมันใบหน้า": "brow_hairline",
  // กลุ่มหัตถการตาทั้งหมด (Eye/ตัดถุงใต้ตา/เก็บหางตา/ถุงใต้ตาแผลใน/จัดเรียงไขมันใต้ตา) ย้ายมากลุ่มยกคิ้วตามนิยามใหม่
  // 2026-11-04 (ก่อนหน้านี้ 2026-10-30 เคยอยู่กลุ่ม Nose Semi Open มาก่อนหนึ่งรอบ)
  "eye": "brow_hairline",
  "ตัดถุงใต้ตา": "brow_hairline",
  "เก็บหางตา": "brow_hairline",
  "ถุงใต้ตาแผลใน": "brow_hairline",
  "จัดเรียงไขมันใต้ตา": "brow_hairline",
  "เลื่อนไรผม": "brow_hairline",
  "subbrow lift": "brow_hairline",
  "ดึงขมับ": "brow_hairline",
  // ขยายกลุ่มยกคิ้วเพิ่มตามนิยามใหม่ 2026-11-13 (ดูคอมเมนต์เต็มที่ SURGERY_MAP ของ build-raw-tx.mjs)
  "เสริมขมับ": "brow_hairline",
  // ตรวจจากข้อมูลจริงในชีตนี้ 2026-11-13 — มี "เติมไขมันจมูก"/"เติมไขมันแก้ม" (ตำแหน่งเฉพาะ ไม่ใช่หน้า) และ
  // "ฉีดไขมันทั่วหน้า" (ตรงกับ "เติมไขมันหน้า" ที่ผู้ใช้ขอ — ผู้ใช้ยืนยันเอาเฉพาะตัวนี้) กับ "เสริมร่องแก้ม" (ไม่มี
  // "ซิลิโคน" ต่อท้ายแบบที่ผู้ใช้พิมพ์มา) — ใส่ทั้งสองสะกดของร่องแก้มไว้กันตกหล่น
  "ฉีดไขมันทั่วหน้า": "brow_hairline",
  "เสริมร่องแก้ม": "brow_hairline",
  "เสริมร่องแก้มซิลิโคน": "brow_hairline",
  "ถุงใต้ตาแผลด้านนอก": "brow_hairline",
  "ตัดถุงใต้ตาแผลนอก": "brow_hairline", // แก้บั๊ก 2026-12-03 — สะกดอีกแบบของ "ถุงใต้ตาแผลด้านนอก" พบเฉพาะในชีตนี้ หลุดจาก map มาตลอด
  "ร้อยไหมดึงหน้า": "brow_hairline", // แก้บั๊ก 2026-12-03 — หลุดจาก map มาตลอด (กลุ่มเดียวกับ "ดึงหน้า" ที่ผู้ใช้ย้ำ)
  "กรอโหนกคิ้ว": "brow_hairline", // แก้บั๊ก 2026-12-03 — หลุดจาก map มาตลอด (กลุ่มเดียวกับ "ยกคิ้ว" ที่ผู้ใช้ย้ำ)
  "ดึงร่องแก้ม": "brow_hairline", // แก้บั๊ก 2026-12-03 — คนละคำกับ "เสริมร่องแก้ม" (ดึง vs เสริม) กลุ่มเดียวกับ "ดึงหน้า"
  "ตัดเหนียง": "brow_hairline", // แก้บั๊ก 2026-12-03 — ผู้ใช้ยืนยันให้นับเป็นยกคิ้วด้วย แม้คนละตำแหน่งร่างกาย (คาง/คอ)
  "ตัดตกแต่งเหนียง": "brow_hairline", // สะกดอีกแบบของ "ตัดเหนียง"
  "full face": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03 — เดิมตกเป็น "other"
  "ฉีดไขมัน": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03 — เดิมตกเป็น "other"
  "เติมไขมัน": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03 ว่านับเป็นยกคิ้วด้วย (bare ไม่ระบุตำแหน่ง — คนละตัวกับ
  // "เติมไขมันจมูก"/"เติมไขมันแก้ม" ที่ระบุตำแหน่งชัดเจนแล้วว่าไม่ใช่หน้า/คิ้ว จึงยังไม่แตะ 2 ตัวนั้น)
  "ขูดสารเหลวหน้าผาก": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03 (เผื่ออนาคต — ไม่พบคำนี้ตรงๆ ในชีตนี้)
  "ดูดเหนียง": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03 (เผื่ออนาคต)
  "ร้อยไหม": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03 (เผื่ออนาคต — คนละตัวกับ "ร้อยไหมดึงหน้า" ที่มีอยู่แล้ว)
  "ตกแต่งหูขวา": "brow_hairline", // แก้บั๊ก 2026-12-03 — พบในชีตนี้ตรงๆ หลุดจาก map มาตลอด (ยืนยันจากยอดจริง พ.ย. 2569)
  "ดูดไขมันกรอบหน้า": "brow_hairline", // แก้บั๊ก 2026-12-03 — พบในชีตนี้ตรงๆ เดียวกับ "ดูดไขมันใบหน้า" คนละสะกด

  "breast": "breast_lipo",
  "ตัดหนังหน้าท้อง": "breast_lipo",
  "ดูดไขมัน": "breast_lipo",
  "ดูดไขมันหน้าท้อง": "breast_lipo",
  "full tummy": "breast_lipo",
  // หมายเหตุ: "ฉีดไขมัน"/"เติมไขมัน" ไม่อยู่ในกลุ่ม Breast อีกต่อไปตามนิยามใหม่ 2026-11-04 (Breast มีแค่
  // Breast/ตัดหนังหน้าท้อง/ดูดไขมัน ตามที่ผู้ใช้ย้ำ) ตกเป็น "other" แทน
};

function findCol(header, test) {
  return header.findIndex((h) => typeof h === "string" && test(h.trim().toLowerCase()));
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function main() {
  const m365Path = path.resolve("src/data/m365Raw.json");
  const m365 = JSON.parse(readFileSync(m365Path, "utf8"));
  const sheets = m365.workbooks?.data_s45_clinic;
  if (!sheets) {
    console.error('Could not find "data_s45_clinic" workbook in src/data/m365Raw.json.');
    process.exit(1);
  }
  const sheet = sheets["ยอดORจริง+Forecast (พี่เปา)"];
  if (!sheet) {
    console.error('Sheet "ยอดORจริง+Forecast (พี่เปา)" not found in src/data/m365Raw.json.');
    process.exit(1);
  }

  const header = sheet[0];
  const monthCol = findCol(header, (h) => h === "เดือน");
  const doctorCol = findCol(header, (h) => h === "แพทย์");
  const surgeryCol = findCol(header, (h) => h === "หัตถการ");
  const casesCol = findCol(header, (h) => h.includes("จำนวนเคส"));
  const totalCol = findCol(header, (h) => h.includes("รวม"));
  const firstDayCol = totalCol + 1; // คอลัมน์ถัดจาก "รวม (บาท)" คือวันที่ 1

  const entries = [];
  // นับเคสแม่นยำระดับทั้งเดือน (ไม่ใช่ day-column ที่คลาดเคลื่อน ~3% ตามคอมเมนต์ computeOrCasesForRange ใน
  // App.jsx) — รวมคอลัมน์ "จำนวนเคส" ของชีตเองตาม (เดือน, หัตถการ) ตรงๆ ใช้ได้เฉพาะตอนเลือกช่วงวันที่ตรงกับเต็ม
  // เดือนปฏิทินพอดี (ผู้ใช้ยืนยัน 2026-12-03 ว่าจำนวนเคส OR ไม่ตรงหลายหัตถการ ไม่ใช่แค่ที่รายงานมา)
  const casesByMonth = {}; // { "2026-11": { nose_open: 29, ... } }
  const unmappedSurgeries = new Set();
  let mismatchCount = 0;
  let skippedRows = 0;

  for (const r of sheet.slice(1)) {
    if (!r.some((c) => c !== "" && c != null)) continue;
    const monthName = r[monthCol];
    const month = THAI_MONTHS[monthName];
    const surgeryRaw = r[surgeryCol];
    if (!month || !surgeryRaw || surgeryRaw === "รวม") {
      skippedRows++;
      continue; // แถว "อัพเดท"/"รวม" หรือแถวว่าง ไม่ใช่ข้อมูลเคสจริง
    }
    const doctorRaw = r[doctorCol];
    const doctor = typeof doctorRaw === "string" && doctorRaw.trim() ? normalizeDoctorName(doctorRaw.trim()) : "รอระบุ";

    const surgeryKey = SURGERY_MAP[String(surgeryRaw).trim().toLowerCase()];
    if (!surgeryKey) unmappedSurgeries.add(String(surgeryRaw).trim());
    const proc = surgeryKey || "other";

    const monthKey = `${YEAR}-${String(month).padStart(2, "0")}`;
    const cases = r[casesCol];
    if (typeof cases === "number") {
      casesByMonth[monthKey] = casesByMonth[monthKey] || {};
      casesByMonth[monthKey][proc] = (casesByMonth[monthKey][proc] || 0) + cases;
    }

    const totalDays = daysInMonth(YEAR, month);
    let daySum = 0;
    for (let day = 1; day <= 31; day++) {
      const val = r[firstDayCol + day - 1];
      if (typeof val !== "number" || val === 0) continue;
      if (day > totalDays) continue; // วันที่เป็นไปไม่ได้สำหรับเดือนนั้น (เช่น 30 ก.พ.) ข้ามอย่างปลอดภัย
      daySum += val;
      const d = `${YEAR}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      entries.push({ d, doctor, proc, amount: val });
    }
    const total = r[totalCol];
    if (typeof total === "number" && Math.abs(daySum - total) > 1) mismatchCount++;
  }

  entries.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));

  if (unmappedSurgeries.size > 0) {
    console.warn(`Surgery names bucketed into "other" (not in SURGERY_MAP): ${[...unmappedSurgeries].join(", ")}`);
  }
  if (mismatchCount > 0) {
    console.warn(`${mismatchCount} row(s) where the day-column sum didn't match the sheet's own "รวม (บาท)" total.`);
  }

  const outPath = path.resolve("src/data/orSales.json");
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source:
          'Generated by scripts/build-or-sales.mjs from the "ยอดORจริง+Forecast (พี่เปา)" sheet in ' +
          '"Data S45 Clinic (5).xlsx" — the sales team\'s real-OR-closed ledger, exploded from ' +
          "monthly per-doctor/procedure rows into daily entries via their day-of-month columns. " +
          'casesByMonth holds the sheet\'s own "จำนวนเคส" column summed per (YYYY-MM, proc) — the exact ' +
          "case count for a full-calendar-month selection, unlike counting day-column entries (~3% off, see " +
          "computeOrCasesForRange in App.jsx).",
        entries,
        casesByMonth,
      },
      null,
      2
    )
  );
  console.log(`Wrote ${outPath} (${entries.length} daily entries, ${skippedRows} rows skipped)`);
}

main();
