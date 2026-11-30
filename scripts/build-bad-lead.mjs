#!/usr/bin/env node
/**
 * build-bad-lead.mjs
 * ---------------------------------------------------------------
 * Transforms the "Lead Plus Connect.xlsx" workbook (src/data/m365Raw.json,
 * refreshed daily by scripts/fetch-m365-data.mjs — WORKBOOKS.lead_plus_connect,
 * sheets: "auto") into src/data/badLead.json, which src/App.jsx imports for
 * the Inbox & Bad Lead page's Bad Lead/Lead-tag cards.
 *
 * SOURCE FILE HISTORY:
 * - Originally "Bad Lead [Plus Connect].xlsx" — replaced 2026-09-02 (per user
 *   direction) after it turned out to be a filtered/stale export missing real
 *   leads (a same-day manual CSV export had 160 Bad Lead rows vs its 158).
 * - Then "[Lead] Plus Connect.csv" — Plus Connect's full "Contacts" export as
 *   one flat CSV, every contact on the page (6,546 as of 2026-09-02).
 * - Then (2026-09-16, per user direction) the team switched to an Excel
 *   workbook with one sheet per month ("สิงหาคม", "กันยายน", ... — a new sheet
 *   added every month going forward) instead of one flat CSV. IMPORTANT: the
 *   first sheet, "สิงหาคม", turned out to hold the FULL cumulative history
 *   (6,546 rows, dating back to 2025-12-17) rather than just August's leads —
 *   so this script can't assume "one sheet = that month's leads only" is
 *   guaranteed going forward either. To be correct regardless of which sheet
 *   holds the freshest snapshot of a given contact, it reads every sheet and
 *   de-duplicates by the source "id" column (Plus Connect's own contact id),
 *   keeping whichever row has the LATEST "updated_at" timestamp for that id
 *   (not whichever sheet is iterated last — see the 2026-10-01 incident
 *   below for why that distinction matters).
 *
 * - 2026-10-01 incident: this script originally let a later-iterated sheet's
 *   row win a same-id conflict unconditionally (sheet order, not recency).
 *   That was a safe proxy for "most recently updated" ONLY as long as the
 *   team kept refreshing sheets in a consistent chronological name order.
 *   On this date the team refreshed "สิงหาคม" (now a full export through
 *   2026-09-30) while "กันยายน" stayed a stale snapshot frozen at 2026-09-16
 *   — but "กันยายน" still iterates after "สิงหาคม" (object key order), so the
 *   old sheet-order rule would have silently reverted every lead that exists
 *   in both sheets back to its 2026-09-16 state (wrong tags/assignee for any
 *   lead touched between 09-16 and 09-30), even though the newer data was
 *   sitting right there in "สิงหาคม". Comparing "updated_at" directly fixes
 *   this and is correct under any future sheet-naming/refresh pattern.
 *
 * Per user direction (2026-09-02, second round): keep EVERY contact here,
 * not just ones tagged "คุณสมบัติไม่ครบ" — the Tag/"no tag" breakdown in
 * App.jsx must be computed against every incoming lead, not a pre-filtered
 * Bad Lead subset. "คุณสมบัติไม่ครบ" (how the Digital team marks a Bad Lead —
 * see App.jsx's "แผนการดำเนินงานของ Digital ต่อการลดจำนวน Bad Lead" section,
 * step 1) is kept as an ordinary tag in each lead's `tags` array instead of
 * being stripped out or used as a row filter — App.jsx's Tag dropdown lets
 * a viewer select it to see the Bad-Lead-specific subset on demand, same as
 * any other tag.
 *
 * Replaces the old hand-curated BAD_LEAD_TOTAL = 159 (hardcoded, July-only)
 * and the 6 hardcoded sample chat screenshots with real per-lead rows —
 * date-range filterable in App.jsx the same way RAW_TX is.
 *
 * PRIVACY: the source file also has name/first_name/last_name/phone_number/
 * profile_pic/account_name/social_name/email/psid/line_user_id — none of
 * that is carried into badLead.json. Only non-identifying fields (date,
 * platform, channel, tags, assignee, blocked) are kept.
 *
 * The "tags" column mixes real categories (e.g. "ขยะ" for junk/spam,
 * "คุณสมบัติไม่ครบ" for Bad Lead, procedure/campaign hints like "Facelift" or
 * a doctor's name) with auto-added calendar-component tags (a bare year
 * "2026", an English month abbreviation, a bare day-of-month number) that
 * aren't real categories — CALENDAR_TAG_RE below filters only those out
 * before writing meaningfulTags. A lead can end up with zero meaningful
 * tags (never manually tagged with anything beyond the auto calendar tags)
 * — App.jsx's tag Dropdown filter has a "ไม่มี Tag" option for exactly that.
 *
 * - 2026-11-30/12-01 (per user direction): ทีมเลิกใช้ Plus Connect แล้วเปลี่ยนมาใช้
 *   Meta Lead Center แทน (ไฟล์/ตำแหน่งเดิม "Lead Plus Connect.xlsx" แต่ชีตใหม่ตั้งแต่
 *   "พฤศจิกายน" เป็นต้นไปใช้โครงสร้างคอลัมน์ใหม่ทั้งหมด: Created, Name, Email, Source
 *   (Paid/Organic), Form, Channel (Messenger/Instagram), Stage, Owner, Labels, Phone,
 *   Secondary phone number, WhatsApp number — ไม่มีคอลัมน์ "id"/"updated_at"/"blocked"
 *   เลย) ชีตเก่า (สิงหาคม/กันยายน/ตุลาคม) ยังเป็นโครงสร้าง Plus Connect เดิม — ตรวจแยก
 *   ชีตไหนเป็นแบบไหนจาก header row เอง (ดู LEAD_CENTER_HEADER_MARKERS/isLeadCenterSheet
 *   ด้านล่าง) แล้วประมวลผลคนละทางแต่รวมผลลัพธ์เป็น leads[] ชุดเดียวกัน — การตัดสินใจ map
 *   ฟิลด์ (ยืนยันกับผู้ใช้ 2026-11-30/12-01):
 *     - ไม่ dedupe ชีต Lead Center เลย (ต่างจากชีต Plus Connect เดิมที่ dedupe ด้วย id) —
 *       แต่ละแถวคือ Log เหตุการณ์เกิด Lead แยกกันจริง ไม่ใช่ "สถานะล่าสุดของ contact" แบบเดิม
 *     - platform = คอลัมน์ "Channel" (Messenger/Instagram) — ใกล้เคียงความหมายเดิมของ
 *       platform มากที่สุด
 *     - "channel" (เดิมคือชื่อเพจ/แคมเปญเต็มจาก channel_name) ไม่มีข้อมูลเทียบเท่าใน Lead
 *       Center เลย — ปล่อยเป็น null สำหรับ Lead จากชีตนี้ (คอลัมน์ "Source" Paid/Organic
 *       เป็นคนละมิติ ไม่ใช่ตัวแทนที่ถูกต้องของ "channel" เดิม จึงไม่ใช้)
 *     - blocked = false เสมอ (ไม่มีคอลัมน์นี้ใน Lead Center)
 *     - junk = true เฉพาะแถวที่ Stage ตรงกับ "Not Qualified"/"Lead Not Qualified" (ไม่สนตัว
 *       พิมพ์เล็ก-ใหญ่) ตามที่ผู้ใช้ยืนยัน — แทนแท็ก "ขยะ" เดิมที่ไม่มีคอลัมน์เทียบเท่าแล้ว
 *     - tags = แยกคอลัมน์ "Labels" ด้วย comma เหมือน tags เดิม แต่ต้องกรอง noise เพิ่มที่
 *       Plus Connect ไม่เคยมี: token "ad_id.<ตัวเลข>" (ซ้ำแทบทุกแถว คนละค่ากันแทบทุกครั้ง —
 *       ถ้าไม่กรองออก Tag dropdown ใน App.jsx จะถูกถล่มด้วย tag นับพันแบบไม่มีประโยชน์) และ
 *       boilerplate คงที่ "messenger_ads"/"Ad response" (ระบบใส่ให้อัตโนมัติทุกแถว ไม่ใช่
 *       หมวดหมู่จริง) — ดู LEAD_CENTER_NOISE_TAG_RE ด้านล่าง ส่วน CALENDAR_TAG_RE/MONTH_ABBR
 *       เดิมยังใช้กรองร่วมด้วยเหมือนชีต Plus Connect
 *
 * Run manually:
 *   node scripts/build-bad-lead.mjs
 *
 * Run automatically: see .github/workflows/update-m365-data.yml
 * ---------------------------------------------------------------
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "June", "July"];
const CALENDAR_TAG_RE = /^(\d{4}|\d{1,2})$/; // bare year or bare day-of-month

// เฉพาะชีตแบบ Lead Center ใหม่ — กรอง tag ที่เป็น noise ของระบบเอง ไม่ใช่หมวดหมู่จริง (ดูคอมเมนต์หัวไฟล์)
const LEAD_CENTER_NOISE_TAG_RE = /^(ad_id\.\d+|messenger_ads|ad response)$/i;
const NOT_QUALIFIED_STAGE_RE = /not\s*qualified/i;

// Header ของชีตแบบ Lead Center ใหม่ไม่มีคอลัมน์ "id" เลย (ต่างจาก Plus Connect เดิมที่มี id เป็น
// คอลัมน์แรกเสมอ) — ใช้ตรวจว่าชีตนี้เป็นแบบไหนก่อนเลือกวิธีประมวลผล
function isLeadCenterSheet(header) {
  return header.includes("Created") && header.includes("Stage") && !header.includes("id");
}

// แปลง "11/30/2026 8:58am" (M/D/YYYY h:mmam|pm ตามที่ Lead Center export จริง) เป็นวันที่ ISO —
// new Date(...) ของ Node parse รูปแบบนี้ไม่ได้ตรงๆ (ทดลองแล้ว return Invalid Date) จึงต้อง parse เอง
function parseLeadCenterDateTime(value) {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)$/i);
  if (!m) return null;
  const [, mo, da, yr, hhRaw, , ap] = m;
  let hh = Number(hhRaw);
  if (ap.toLowerCase() === "pm" && hh !== 12) hh += 12;
  if (ap.toLowerCase() === "am" && hh === 12) hh = 0;
  return `${yr}-${String(Number(mo)).padStart(2, "0")}-${String(Number(da)).padStart(2, "0")}`;
}

function excelDate(s) {
  if (typeof s !== "number") return null;
  const dt = new Date(Math.round((s - 25569) * 86400 * 1000));
  return dt.toISOString().slice(0, 10);
}

function excelDateTime(s) {
  if (typeof s !== "number") return null;
  const dt = new Date(Math.round((s - 25569) * 86400 * 1000));
  return dt.toISOString();
}

// created_at came back as an ISO datetime string when explored via the document reader, but the
// raw Graph API usedRange(valuesOnly=true) call this script actually uses can return a date cell
// as either a serial number or a string depending on the cell's format — handle both.
function parseAnyDateToIso(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return excelDate(value);
  if (typeof value === "string") {
    const iso = value.length >= 10 ? value.slice(0, 10) : null;
    if (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  }
  return null;
}

// เหมือน parseAnyDateToIso แต่คงเวลาไว้เต็ม (ไม่ตัดเหลือแค่วันที่) — ใช้กับ "updated_at" ที่ต้องเทียบความใหม่
// ระดับวินาทีระหว่างแถวของ id เดียวกันที่มาจากคนละชีต (อัปเดตวันเดียวกันหลายครั้งได้ ตัดเหลือวันที่เดียวจะเทียบไม่ออก)
function parseAnyDateTimeToIso(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return excelDateTime(value);
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

function main() {
  const m365Path = path.resolve("src/data/m365Raw.json");
  const m365 = JSON.parse(readFileSync(m365Path, "utf8"));

  const sheets = m365.workbooks?.lead_plus_connect;
  const sheetNames = sheets ? Object.keys(sheets) : [];
  if (!sheets || sheetNames.length === 0) {
    console.error('Could not find any sheets in the "lead_plus_connect" workbook in src/data/m365Raw.json.');
    process.exit(1);
  }

  // รวมทุกชีตแบบ Plus Connect เดิมแล้ว dedupe ด้วย "id" — เทียบ "updated_at" ของแต่ละแถว ใครใหม่กว่าคนนั้นชนะ
  // (ไม่ใช่ชีตไหนมาทีหลังในลำดับ object key — ดูคอมเมนต์หัวไฟล์ เหตุการณ์ 2026-10-01 ว่าทำไมใช้ลำดับชีตเฉยๆ ไม่พอ)
  // ชีตแบบ Lead Center ใหม่ (isLeadCenterSheet) ไม่ dedupe เลย — เก็บลง leadCenterLeads ตรงๆ (ดูคอมเมนต์หัวไฟล์)
  const leadsById = new Map(); // id -> { updatedAt, lead }
  const leadCenterLeads = [];
  const skipped = [];
  let totalRows = 0;
  let leadCenterSheetCount = 0;
  for (const sheetName of sheetNames) {
    const sheet = sheets[sheetName];
    if (!sheet || sheet.length === 0) {
      console.warn(`  ! Sheet "${sheetName}" is empty — skipping.`);
      continue;
    }
    const header = sheet[0];
    const col = Object.fromEntries(header.map((h, i) => [h, i]));
    const rows = sheet.slice(1).filter((r) => r.some((c) => c !== "" && c != null));
    totalRows += rows.length;

    if (isLeadCenterSheet(header)) {
      leadCenterSheetCount++;
      for (const r of rows) {
        const d = parseLeadCenterDateTime(r[col.Created]);
        if (!d) {
          skipped.push(r);
          continue;
        }
        const rawTags = typeof r[col.Labels] === "string" ? r[col.Labels].split(",").map((t) => t.trim()).filter(Boolean) : [];
        const meaningfulTags = rawTags.filter(
          (t) => !CALENDAR_TAG_RE.test(t) && !MONTH_ABBR.includes(t) && !LEAD_CENTER_NOISE_TAG_RE.test(t)
        );
        leadCenterLeads.push({
          d,
          platform: r[col.Channel] || null,
          channel: null, // ไม่มีข้อมูลเทียบเท่า "ชื่อเพจ/แคมเปญ" เดิมใน Lead Center — ดูคอมเมนต์หัวไฟล์
          assignee: r[col.Owner] || null,
          blocked: false, // ไม่มีคอลัมน์นี้ใน Lead Center
          junk: NOT_QUALIFIED_STAGE_RE.test(String(r[col.Stage] || "")),
          tags: meaningfulTags,
        });
      }
      continue;
    }

    for (const r of rows) {
      const d = parseAnyDateToIso(r[col.created_at]);
      if (!d) {
        skipped.push(r);
        continue;
      }
      const rawTags = typeof r[col.tags] === "string" ? r[col.tags].split(",").map((t) => t.trim()).filter(Boolean) : [];
      const meaningfulTags = rawTags.filter((t) => !CALENDAR_TAG_RE.test(t) && !MONTH_ABBR.includes(t));
      // fallback key ถ้าแถวไหนไม่มีคอลัมน์ "id" จริงๆ (ไม่ควรเกิดกับไฟล์จริง) กันไม่ให้ id ที่เป็น undefined
      // ทุกแถวถูกมองว่าเป็นคนเดียวกันแล้วทับกันหมด
      const id = r[col.id] ?? `${sheetName}:${totalRows}:${leadsById.size}`;
      // updated_at ว่าง/parse ไม่ได้ (ไม่ควรเกิด) ถือว่าเก่าที่สุด (empty string < ISO string ใดๆ) แทนที่จะ throw ทิ้งแถวไป
      const updatedAt = parseAnyDateTimeToIso(r[col.updated_at]) ?? "";
      const existing = leadsById.get(id);
      if (existing && existing.updatedAt > updatedAt) continue; // แถวที่มีอยู่ใหม่กว่าแถวนี้ — ข้าม ไม่ทับ
      leadsById.set(id, {
        updatedAt,
        lead: {
          d,
          platform: r[col.platform] || null,
          channel: r[col.channel_name] || null,
          assignee: r[col.assignees] || null,
          blocked: String(r[col.blocked]).toUpperCase() === "TRUE",
          junk: rawTags.includes("ขยะ"),
          tags: meaningfulTags,
        },
      });
    }
  }
  const leads = [...[...leadsById.values()].map((v) => v.lead), ...leadCenterLeads];
  leads.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));

  console.log(
    `Parsed ${totalRows} rows across ${sheetNames.length} sheet(s) (${sheetNames.join(", ")}; ${leadCenterSheetCount} Lead Center-format) into ${leads.length} leads (${leadsById.size} deduped Plus Connect + ${leadCenterLeads.length} Lead Center, no dedup).`
  );
  if (skipped.length > 0) {
    console.warn(`Skipped ${skipped.length} row(s) with no parseable created_at/Created:`);
    for (const r of skipped) console.warn("  ", JSON.stringify(r));
  }

  const outPath = path.resolve("src/data/badLead.json");
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source:
          'Generated by scripts/build-bad-lead.mjs from the "Lead Plus Connect.xlsx" SharePoint workbook ' +
          `(sheets: ${sheetNames.join(", ")} — one per month, auto-discovered). Older sheets are the ` +
          'full Plus Connect "Contacts" export, de-duplicated by contact id keeping whichever row has the ' +
          'latest "updated_at" timestamp per id. From 2026-11 onward the team switched to Meta Lead Center ' +
          "(same file, new column layout, no id/updated_at/blocked columns) — those rows are kept as-is, " +
          "one per log row, with no cross-row de-duplication. Every contact is kept, not just ones tagged " +
          '"คุณสมบัติไม่ครบ" (Plus Connect) or staged "Not Qualified" (Lead Center); that status is kept in ' +
          "each lead's own tags/junk field so it can be filtered on in App.jsx like any other tag. PII " +
          "columns (name/phone/email/profile picture/social links) are intentionally excluded.",
        leads,
      },
      null,
      2
    )
  );
  console.log(`Wrote ${outPath} (${leads.length} leads, ${skipped.length} skipped)`);
}

main();
