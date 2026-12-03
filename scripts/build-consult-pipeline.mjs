#!/usr/bin/env node
/**
 * build-consult-pipeline.mjs
 * ---------------------------------------------------------------
 * Transforms the "ปรึกษา 2026" sheet (src/data/m365Raw.json, refreshed daily
 * by scripts/fetch-m365-data.mjs) into src/data/consultPipeline.json — the
 * quoted "Online price" value of leads that have consulted but NOT yet put
 * down a deposit (still pure pipeline, not a realized sale).
 *
 * Per user request: "ยอดขายรวม (Facebook)" on the Overview page should equal
 * Online Price (from this sheet, consult-only rows) + Total Price (from
 * มัดจำ 2026 / RAW_TX, already-deposited rows) — NOT both sheets summed
 * unconditionally, because "ปรึกษา 2026" also contains rows for cases that
 * already progressed to deposit (status "มัดจำ", "ปรึกษา / Consult มัดจำ",
 * etc.) — those already have a matching RAW_TX row counted via Total Price,
 * so summing their Online Price too would double-count the same case.
 *
 * A row only qualifies as still-pipeline if its "ปรึกษา / มัดจำ" status
 * column is EXACTLY "ปรึกษา" or "ปรึกษาออนไลน์" (checked: every such row has
 * a blank Deposit column too, confirming no deposit has landed yet) — any
 * status mentioning "มัดจำ" is excluded.
 *
 * Uses "Date ปิด" (the date the consultation itself was closed/concluded) as
 * the entry date — populated on every qualifying row, unlike "Date ทักเข้า"
 * (initial contact date) which is sometimes blank.
 *
 * Run manually:
 *   node scripts/build-consult-pipeline.mjs
 *
 * Run automatically: see .github/workflows/update-m365-data.yml
 * ---------------------------------------------------------------
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const PIPELINE_STATUSES = new Set(["ปรึกษา", "ปรึกษาออนไลน์"]);

// เดียวกับ build-raw-tx.mjs/build-or-sales.mjs/build-consult-tx.mjs — นิยามหัตถการเขียนใหม่ตามที่ผู้ใช้ยืนยัน
// 2026-11-04 (ดูคอมเมนต์ยาวที่ SURGERY_MAP ของ build-raw-tx.mjs สำหรับเหตุผลแต่ละรายการ) หัตถการที่ไม่เข้าเกณฑ์
// 4 กลุ่มนี้ตกเป็น "other" แทนการดร็อปทิ้ง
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
  "ตกแต่งปากริมฝีปากบน": "nose_semi",
  "ยกมุมปาก": "nose_semi",
  "ปาก": "nose_semi",

  "brow lift": "brow_hairline",
  "ยกคิ้ว": "brow_hairline",
  "ดึงหน้า": "brow_hairline",
  "facelift": "brow_hairline",
  "เสริมหน้าผาก": "brow_hairline",
  "forehead": "brow_hairline",
  "ดูดไขมันใบหน้า": "brow_hairline",
  "eye": "brow_hairline",
  "ตัดถุงใต้ตา": "brow_hairline",
  "เก็บหางตา": "brow_hairline",
  "ถุงใต้ตาแผลใน": "brow_hairline",
  "จัดเรียงไขมันใต้ตา": "brow_hairline",
  "เลื่อนไรผม": "brow_hairline",
  "subbrow lift": "brow_hairline",
  "ดึงขมับ": "brow_hairline",
  // ขยายกลุ่มยกคิ้วเพิ่มตามนิยามใหม่ 2026-11-13 (ดูคอมเมนต์เต็มที่ SURGERY_MAP ของ build-raw-tx.mjs — "เติมไขมัน"
  // เฉยๆ ไม่ระบุตำแหน่ง เคยไม่ชัดว่าใช่ "เติมไขมันหน้า" หรือไม่ แต่ผู้ใช้ยืนยัน 2026-12-03 ว่านับเป็นยกคิ้วด้วย)
  "เติมไขมัน": "brow_hairline",
  "เสริมขมับ": "brow_hairline",
  "เสริมร่องแก้ม": "brow_hairline",
  "เสริมร่องแก้มซิลิโคน": "brow_hairline",
  "ถุงใต้ตาแผลด้านนอก": "brow_hairline",
  "ตัดถุงใต้ตาแผลนอก": "brow_hairline", // แก้บั๊ก 2026-12-03 — สะกดอีกแบบของ "ถุงใต้ตาแผลด้านนอก"
  "ร้อยไหมดึงหน้า": "brow_hairline", // แก้บั๊ก 2026-12-03 — กลุ่มเดียวกับ "ดึงหน้า"
  "กรอโหนกคิ้ว": "brow_hairline", // แก้บั๊ก 2026-12-03 — กลุ่มเดียวกับ "ยกคิ้ว"
  "ดึงร่องแก้ม": "brow_hairline", // แก้บั๊ก 2026-12-03 — คนละคำกับ "เสริมร่องแก้ม" กลุ่มเดียวกับ "ดึงหน้า"
  "ตัดเหนียง": "brow_hairline", // แก้บั๊ก 2026-12-03 — ผู้ใช้ยืนยันให้นับเป็นยกคิ้วด้วย
  "ตัดตกแต่งเหนียง": "brow_hairline", // สะกดอีกแบบของ "ตัดเหนียง"
  "ดูดไขมันเหนียง": "brow_hairline", // สะกดอีกแบบของ "ดูดเหนียง"
  "ดูดเหนียง": "brow_hairline",
  "ร้อยไหม": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03
  "ขูดสารเหลวหน้าผาก": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03
  "ตกแต่งหูขวา": "brow_hairline", // แก้บั๊ก 2026-12-03 (เผื่ออนาคต — พบตรงในชีต "ยอดORจริง+Forecast (พี่เปา)")
  "ดูดไขมันกรอบหน้า": "brow_hairline", // แก้บั๊ก 2026-12-03 (เผื่ออนาคต — เดียวกับ "ดูดไขมันใบหน้า" คนละสะกด)
  "full face": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03
  "ฉีดไขมัน": "brow_hairline", // ผู้ใช้ยืนยัน 2026-12-03
  "ฉีดไขมันทั่วหน้า": "brow_hairline",

  "breast": "breast_lipo",
  "ตัดหนังหน้าท้อง": "breast_lipo",
  "ดูดไขมัน": "breast_lipo",
  "ดูดไขมันหน้าท้อง": "breast_lipo",
  "full tummy": "breast_lipo",
};
function mapSurgery(raw) {
  return SURGERY_MAP[String(raw || "").trim().toLowerCase()] || "other";
}

function excelDate(s) {
  if (typeof s !== "number") return null;
  const dt = new Date(Math.round((s - 25569) * 86400 * 1000));
  return dt.toISOString().slice(0, 10);
}

function findCol(header, test) {
  return header.findIndex((h) => typeof h === "string" && test(h.trim()));
}

function main() {
  const m365Path = path.resolve("src/data/m365Raw.json");
  const m365 = JSON.parse(readFileSync(m365Path, "utf8"));
  const sheets = m365.workbooks?.data_s45_clinic;
  if (!sheets) {
    console.error('Could not find "data_s45_clinic" workbook in src/data/m365Raw.json.');
    process.exit(1);
  }
  const sheet = sheets["ปรึกษา 2026"];
  if (!sheet) {
    console.error('Sheet "ปรึกษา 2026" not found in src/data/m365Raw.json.');
    process.exit(1);
  }

  const header = sheet[0];
  const statusCol = findCol(header, (h) => h === "ปรึกษา / มัดจำ");
  const platformCol = findCol(header, (h) => h.toLowerCase().startsWith("platform"));
  const closeDateCol = findCol(header, (h) => h === "Date ปิด");
  const onlinePriceCol = findCol(header, (h) => h === "Online price");
  const depositCol = findCol(header, (h) => h === "Deposit");
  const surgeryCol = findCol(header, (h) => h.toLowerCase().startsWith("surgery"));

  const entries = [];
  let skippedNoDate = 0;
  for (const r of sheet.slice(1)) {
    if (!r.some((c) => c !== "" && c != null)) continue;
    const status = r[statusCol];
    if (!PIPELINE_STATUSES.has(status)) continue; // มัดจำแล้ว/สถานะอื่น — มีแถวคู่ใน RAW_TX นับ Total Price อยู่แล้ว
    if (r[depositCol] !== "" && r[depositCol] != null) continue; // กันเผื่อ: ถ้ามี Deposit จริงๆ ไม่ใช่ pipeline ล้วน
    const price = r[onlinePriceCol];
    if (typeof price !== "number" || price <= 0) continue;
    const d = excelDate(r[closeDateCol]);
    if (!d) {
      skippedNoDate++;
      continue;
    }
    entries.push({ d, platform: r[platformCol] || null, proc: mapSurgery(r[surgeryCol]), amount: price });
  }

  entries.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));

  const outPath = path.resolve("src/data/consultPipeline.json");
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source:
          'Generated by scripts/build-consult-pipeline.mjs from the "ปรึกษา 2026" sheet in ' +
          '"Data S45 Clinic (5).xlsx" — Online Price of leads still at pure-consult status ' +
          '("ปรึกษา"/"ปรึกษาออนไลน์"), excluding anything that already progressed to a deposit ' +
          "(those are already counted via RAW_TX's Total Price).",
        entries,
      },
      null,
      2
    )
  );
  console.log(`Wrote ${outPath} (${entries.length} entries, ${skippedNoDate} skipped for no close date)`);
}

main();
