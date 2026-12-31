// parts-build.js — joins the subject parts teachers uploaded (paper_parts) into one paper per paper group.
//
//   trigger: any write to paper_parts/{id}  →  rebuild that paper group (date + groupKey)
//   needs:   admin_paper_groups/{pg_date_groupKey} (combinedCode, sections) and the admin's pattern
//            (paper_patterns: subject order only). Teachers number their own questions (Physics Q1–25, Chemistry
//            Q26–50 ...): the parts are joined as they are, nothing is renumbered. Numbers that clash between two
//            subjects (or a later subject numbered before an earlier one) stop the join until a part is uploaded again. Marks per question
//            come from each part (teacher's choice, default +4 / −1), the duration from the first subject's part.
//   writes:  paper_builds/{pgId}            status for the admin (ready / waiting: which subjects are missing)
//            question_papers (+ branch prefix), one doc per section, source 'parts'  → room printing uses it
//            exam_answer_keys/{pgId}         the joined key (only while it was made by this builder)
//
//   The joined paper: parts in the admin's order, answer key pages removed, the first part's title page gets the
//   whole paper's Exam Name (the combined code: the teacher may type anything), Subject (short names), Marks,
//   Duration and Total Ques, written in the website's own fonts on the same lines. Pages numbered 1..N.
//   A first part without title gets a header on top (page shrunk to make room); a later part with a title page
//   (the admin changed the order after uploads) gets its title box whited out. Nobody uploads again for that.
//   A part uploaded for an older clubbing of the same sections is used again by itself (copied to this group).
//   Layout: 1–2 pages → A4 standard, 3 or more → A3 booklet (imposed here, like paper-layout.js).
const { PDFDocument, StandardFonts, rgb, degrees } = require("pdf-lib");
const path = require("path"), fsys = require("fs");
let fontkit = null; try { fontkit = require("@pdf-lib/fontkit"); } catch (e) { }
// the website's title fonts (Latin only, small): values in Noto Sans, labels in Open Sans Bold
async function titleFonts(doc) {
    if (!fontkit) return null;
    try {
        doc.registerFontkit(fontkit);
        return { reg: await doc.embedFont(fsys.readFileSync(path.join(__dirname, "fonts", "NotoSans-Regular.ttf"))),
                 bold: await doc.embedFont(fsys.readFileSync(path.join(__dirname, "fonts", "OpenSans-Bold.ttf"))) };
    } catch (e) { console.warn("title fonts", e.message); return null; }
}
const latin = (t) => String(t == null ? "" : t).replace(/[^\x20-\x7E\u00A0-\u00FF]/g, "");
// short subject names for the title page ("Phy, Chem, Maths")
const SHORT = { PHYSICS: "Phy", CHEMISTRY: "Chem", MATHEMATICS: "Maths", MATHS: "Maths", MATH: "Maths", BIOLOGY: "Bio", BOTANY: "Bot", ZOOLOGY: "Zoo",
    ENGLISH: "Eng", HINDI: "Hindi", SCIENCE: "Sci", "SOCIAL SCIENCE": "SSt", "SOCIAL STUDIES": "SSt", "MENTAL ABILITY": "MAT", "GENERAL KNOWLEDGE": "GK", "COMPUTER SCIENCE": "CS" };
const shortName = (s) => SHORT[up(s)] || (up(s).charAt(0) + up(s).slice(1).toLowerCase());

const up = (x) => String(x || "").trim().toUpperCase();
// SERIES: a part with series B / C / D is the same subject's questions shuffled (paper-parts.js); '' / A = the part itself
const seriesOf = (x) => { const s = up(x).replace(/SERIES|SET|[^A-Z]/g, ""); return /^[B-D]$/.test(s) ? s : "A"; };
const keyPart = (s) => up(s).replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
const patternKey = (className, subjects) => (keyPart(className) || "ANY") + "__" + [...new Set((subjects || []).map(keyPart).filter(Boolean))].sort().join("_");
const pgIdOf = (date, groupKey) => ("pg_" + date + "_" + groupKey).replace(/[^a-zA-Z0-9_]/g, "_").substring(0, 80);
const prefixOf = (branch) => (up(branch) === "GHUMARWIN" || !branch ? "" : String(branch).toLowerCase() + "_");

// positions on the website's A4 template (measured on its PDFs) when a part was uploaded without them
const DEFAULT_BOXES = {
    marks: { x0: 82.9, x1: 102.8, y: 717.4, size: 12 },
    duration: { x0: 293.1, x1: 343.6, y: 717.4, size: 12 },
    total: { x0: 544, x1: 557.2, y: 717.4, size: 12 },
    subject: { x0: 484.2, x1: 557.2, y: 744.4, size: 12, lab: { x0: 432.7, x1: 479.6, size: 12, text: "Subject:" } },
    name: { x0: 116.8, x1: 376.9, y: 744.4, size: 12, lab: { x0: 38.2, x1: 112.1, size: 12, text: "Exam Name:" } }
};
DEFAULT_BOXES.total.lab = { x0: 473.8, x1: 539.4, size: 12, text: "Total Ques:" };
const DEFAULT_FOOTER = { x0: 280.1, x1: 315.2, y: 3.4, size: 6.7 };

// marks per question of a part: the teacher's choice, else the old pattern values, else +4 / −1
function markingOf(part, pattern, subject) {
    const ex = pattern && pattern.exam ? examMarks(pattern.exam, subject || part.subject) : null;
    if (ex) return ex;                                  // the exam's pattern: its marks, not the teacher's
    const m = part.marking || {}, n = (v, d) => (v === undefined || v === null || v === "" || !isFinite(Number(v)) ? d : Math.abs(Number(v)));
    return { correct: n(m.correct, n(pattern.marksPerQ, 4)) || 4, wrong: n(m.wrong, n(pattern.negPerQ, 1)), wrongNum: n(m.wrongNum, n(pattern.negNumPerQ, 1)) };
}
// each subject with the numbers its teacher gave: [{ subject, count, start, end, uploaded }] in the admin's order
function ownRanges(order, parts) {
    return (order || []).map((s) => {
        const p = parts[s];
        if (!p || !p.storagePath) return { subject: s, count: 0, start: 0, end: 0, uploaded: false };
        const count = Number(p.count) || 0, start = Number(p.start) || 1;
        return { subject: s, count, start, end: start + count - 1, uploaded: true };
    });
}
// numbers used by two subjects, or a later subject numbered before an earlier one
function clashes(rows) {
    const up = rows.filter((r) => r.uploaded && r.count), out = [];
    for (let i = 1; i < up.length; i++) {
        const a = up[i - 1], b = up[i];
        if (b.start <= a.end) out.push(`${b.subject} Q${b.start}–${b.end} must start after ${a.subject} Q${a.start}–${a.end} (from Q${a.end + 1})`);
    }
    return out;
}
// question numbers nobody used between two subjects (allowed, shown to the admin)
function gapsOf(rows) {
    const up = rows.filter((r) => r.uploaded && r.count), out = [];
    if (up.length && up[0].start > 1) out.push(`Q1–${up[0].start - 1} before ${up[0].subject}`);
    for (let i = 1; i < up.length; i++) if (up[i].start > up[i - 1].end + 1) out.push(`Q${up[i - 1].end + 1}–${up[i].start - 1} between ${up[i - 1].subject} and ${up[i].subject}`);
    return out;
}
function withStarts(order, counts) {
    let n = 1;
    return (order || []).map((s) => { const count = Math.max(0, parseInt((counts || {})[s], 10) || 0); const r = { subject: s, count, start: n, end: n + count - 1 }; n += count; return r; });
}

// ---------- question numbers: "Q1." of a part becomes "Q46." in the whole paper ----------
// labels: [{ p, n, x0, x1, y, size }] read by the page (pdf.js) when the part was uploaded
// ranges: section headings "(Q1 to 25)" → "(Q26 to 50)", same place and size
async function renumber(src, labels, offset, ranges) {
    if (!offset || (!(labels || []).length && !(ranges || []).length)) return;
    const tf = await titleFonts(src);
    const font = tf ? tf.bold : await src.embedFont(StandardFonts.HelveticaBold), pages = src.getPages();
    for (const r of (ranges || [])) {
        const pg = pages[r.p]; if (!pg) continue;
        // the brackets around it are written again too (the new numbers are wider); the heading is centred: keep its centre
        // it starts where the old one started and grows to the right (the space before the bracket stays)
        const size = r.size || 9.7, ps = r.psize || size * 1.08, pw = font.widthOfTextAtSize("(", ps), txt = latin(`Q${r.a + offset} to ${r.b + offset}`);
        const x0 = r.paren ? r.x0 - pw : r.x0, x1 = r.close ? r.x1 + pw : r.x1;     // the brackets sit right against the text
        const w = font.widthOfTextAtSize(txt, size) + (r.paren ? pw : 0) + (r.close ? pw : 0);
        pg.drawRectangle({ x: x0 - 0.5, y: r.y - ps * 0.3, width: Math.max(x1 - x0, w) + 1.2, height: ps * 1.25, color: rgb(1, 1, 1) });
        let x = x0;
        if (r.paren) { pg.drawText("(", { x, y: r.y, size: ps, font, color: rgb(0, 0, 0) }); x += pw; }
        pg.drawText(txt, { x, y: r.y, size, font, color: rgb(0, 0, 0) }); x += font.widthOfTextAtSize(txt, size);
        if (r.close) pg.drawText(")", { x, y: r.y, size: ps, font, color: rgb(0, 0, 0) });
    }
    for (const l of labels) {
        const pg = pages[l.p]; if (!pg) continue;
        const size = l.size || 10.5, ow = Math.max(4, l.x1 - l.x0);
        let s = Math.min(size * 1.05, size * ow / font.widthOfTextAtSize("Q" + l.n + ".", size));   // same width as the printed label
        const txt = "Q" + (l.n + offset) + ".";
        let w = font.widthOfTextAtSize(txt, s), x = l.x0;
        const room = ow + 1.2, left = Math.min(5, Math.max(0, l.x0 - 14));
        if (w > room) { const ext = Math.min(w - room, left); x = l.x0 - ext; if (w > room + ext) { s *= (room + ext) / w; w = room + ext; } }
        pg.drawRectangle({ x: l.x0 - 0.6, y: l.y - size * 0.28, width: ow + 1.2, height: size * 1.12, color: rgb(1, 1, 1) });
        pg.drawText(txt, { x, y: l.y, size: s, font, color: rgb(0, 0, 0) });
    }
}

// ---------- the joined PDF ----------
// the part has the website's title page: the reader found its boxes ("titled" was not saved with the part before)
// changes whenever the way papers are joined changes: built papers of today and later are joined again once
// KEY_RULE: how the answer keys are worked out from the parts. A new rule refreshes ONLY the keys of a paper (same
// files, nothing to print again): k2 = latest save wins per question (a teacher's correction after the office's wins).
const KEY_RULE = "k2";
const BUILD_TAG = "t6";   // t6: overlapping joins leave one copy of each series; t5: key + OMR in the paper's option style (1 2 3 4 papers stay 1 2 3 4); t4: title page found from saved title boxes, duration kept, rough-work pages
const hasTitle = (info) => !!info && (info.titled === true || !!(info.titleBoxes && (info.titleBoxes.name || info.titleBoxes.marks || info.titleBoxes.total)));
async function joinParts(parts, header) {
    const out = await PDFDocument.create();
    const bold = await out.embedFont(StandardFonts.HelveticaBold), reg = await out.embedFont(StandardFonts.Helvetica);
    const ink = rgb(0.08, 0.08, 0.08), white = rgb(1, 1, 1);
    const fit = (t, f, size, w) => { let s = size; while (s > 5 && f.widthOfTextAtSize(t, s) > w) s -= 0.25; return s; };
    const put = (pg, t, box, f) => {                       // cover the old value, write the new one on the same baseline
        const w = Math.max(box.x1 - box.x0, 20), size = (box.size || 12) * 0.85;
        pg.drawRectangle({ x: box.x0 - 1, y: box.y - size * 0.3, width: (box.maxW || w) + 2, height: size * 1.25, color: white });
        const s = fit(String(t), f, size, box.maxW || w + 30);
        pg.drawText(String(t), { x: box.x0, y: box.y, size: s, font: f, color: ink });
    };
    const tf = await titleFonts(out);
    let pageNo = 0;
    const partPages = [];                                // pages of each part in the joined paper (for its own file)
    for (let k = 0; k < parts.length; k++) {
        const { bytes, info } = parts[k];
        partPages[k] = [];
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        await renumber(src, info.qLabels, parts[k].offset || 0, info.ranges);
        const nq = Math.max(1, Math.min(info.questionPages || src.getPageCount() - 1, src.getPageCount()));
        const footer = info.footer || DEFAULT_FOOTER;
        for (let i = 0; i < nq; i++) {
            pageNo++;
            partPages[k].push(pageNo - 1);
            let pg;
            if (k === 0 && i === 0 && !hasTitle(info)) {
                // no title page: shrink the first page and put a header above it
                const { width: W, height: H } = src.getPage(0).getSize();
                pg = out.addPage([W, H]);
                const s = 0.86, bottom = (footer.y || 3) + (footer.size || 6.5) + 3;
                const emb = await out.embedPage(src.getPage(0), { left: 0, bottom, right: W, top: H });
                pg.drawPage(emb, { x: (W - W * s) / 2, y: bottom * s, width: W * s, height: (H - bottom) * s });
                drawHeader(pg, { W, H, top: H - 14, bottomOfHeader: (H - bottom) * s + bottom * s + 4 }, header, bold, reg, ink, fit);
            } else {
                [pg] = await out.copyPages(src, [i]);
                out.addPage(pg);
                if (k === 0 && i === 0) {                       // the title page: code and totals of the whole paper
                    const b = { ...DEFAULT_BOXES, ...(info.titleBoxes || {}) };
                    if (tf) writeTitle(pg, b, header, tf, ink, white);
                    else {
                        put(pg, header.marks, { ...b.marks, maxW: 120 }, reg);
                        if (header.duration) put(pg, header.duration + " mins", { ...b.duration, maxW: 110 }, reg);
                        put(pg, header.total, { ...b.total, maxW: pg.getWidth() - b.total.x0 - 20 }, reg);
                        if (header.subjects) put(pg, header.subjects, { ...b.subject, maxW: pg.getWidth() - b.subject.x0 - 20 }, reg);
                    }
                } else if (i === 0 && hasTitle(info)) {            // a title page that is not first any more: its box goes
                    const b = { ...DEFAULT_BOXES, ...(info.titleBoxes || {}) };
                    // the website's box (measured): border 22 pt under the Marks line, 74 pt over the Exam Name line,
                    // 28 pt in from the page sides; the page frame outside it stays
                    const w = pg.getWidth(), H = pg.getHeight(), bottom = b.marks.y - 23.5, top = Math.min(H - 13, (b.name || b.subject).y + 74);
                    pg.drawRectangle({ x: 27.5, y: bottom, width: w - 55, height: top - bottom, color: white });
                }
            }
            // footer: one page number series through the whole paper
            const fw = pg.getWidth();
            pg.drawRectangle({ x: fw / 2 - 45, y: Math.max(0, (footer.y || 3) - 2), width: 90, height: (footer.size || 6.5) + 5, color: white });
            const ft = "Page No: " + pageNo, fs = footer.size || 6.5;
            pg.drawText(ft, { x: fw / 2 - bold.widthOfTextAtSize(ft, fs) / 2, y: footer.y || 3, size: fs, font: bold, color: ink });
        }
    }
    // each subject's pages as they are in the paper (numbers of the whole paper): the teacher checks his own part
    const partFiles = [];
    for (let k = 0; k < parts.length; k++) {
        const one = await PDFDocument.create();
        (await one.copyPages(out, partPages[k])).forEach((p) => one.addPage(p));
        partFiles.push(await one.save());
    }
    return { bytes: await out.save(), pages: pageNo, partFiles };
}
// the website's title box: every value covered and written again in the same font, size and line.
// Left values (Exam Name, Marks, Duration) start where they started; right values (Subject, Total Ques) end where
// they ended, and their label moves left only when a longer value needs the room.
function writeTitle(pg, b, h, f, ink, white) {
    const cover = (x0, x1, box) => pg.drawRectangle({ x: x0 - 0.6, y: box.y - box.size * 0.3, width: x1 - x0 + 1.2, height: box.size * 1.2, color: white });
    const left = (box, txt, maxX) => {
        if (!box || !txt) return box ? box.x1 : 0;
        txt = latin(txt); let s = box.size || 12;
        while (s > 7 && box.x0 + f.reg.widthOfTextAtSize(txt, s) > maxX) s -= 0.25;
        cover(box.x0, box.x1, box);
        pg.drawText(txt, { x: box.x0, y: box.y, size: s, font: f.reg, color: ink });
        return box.x0 + f.reg.widthOfTextAtSize(txt, s);
    };
    const right = (box, txt, minX) => {
        if (!box || !txt) return;
        txt = latin(txt);
        const lab = box.lab || { x0: box.x0 - 50, x1: box.x0 - 4.6, size: box.size, text: "" };
        const R = box.x1, gap = Math.max(3, box.x0 - lab.x1), ls = lab.size || box.size, lw = lab.text ? f.bold.widthOfTextAtSize(latin(lab.text), ls) : 0;
        // room on the right: up to the page margin when the value ended there, else only a little (e.g. "Series: A" follows)
        const W = pg.getWidth(), limit = R >= W - 45 ? Math.max(R, W - 36) : R + 8;
        const v0 = f.reg.widthOfTextAtSize(txt, box.size || 12);
        if (box.x0 + v0 <= limit) {                    // fits where the old value started: the label stays as it is
            cover(box.x0, R, box);
            pg.drawText(txt, { x: box.x0, y: box.y, size: box.size || 12, font: f.reg, color: ink });
            return;
        }
        let s = box.size || 12;
        while (s > 7 && limit - f.reg.widthOfTextAtSize(txt, s) - gap - lw < minX) s -= 0.25;
        const vw = f.reg.widthOfTextAtSize(txt, s);
        if (!lab.text) { cover(Math.min(box.x0, limit - vw), R, box); pg.drawText(txt, { x: limit - vw, y: box.y, size: s, font: f.reg, color: ink }); return; }
        // longer value: it ends at the limit and the label moves left next to it
        cover(Math.min(lab.x0, limit - vw - gap - lw), Math.max(R, limit), box);
        pg.drawText(txt, { x: limit - vw, y: box.y, size: s, font: f.reg, color: ink });
        pg.drawText(latin(lab.text), { x: limit - vw - gap - lw, y: box.y, size: ls, font: f.bold, color: ink });
    };
    const subjLab = (b.subject && b.subject.lab ? b.subject.lab.x0 : (b.subject ? b.subject.x0 - 50 : pg.getWidth() - 160));
    const codeEnd = left(b.name, h.code, subjLab - 16);
    const durEnd = b.duration ? b.duration.x1 : 0;      // duration: kept as on the teacher's title page
    left(b.marks, String(h.marks), (b.duration && b.duration.lab ? b.duration.lab.x0 : b.duration ? b.duration.x0 - 60 : pg.getWidth()) - 16);
    right(b.subject, h.subjects, Math.max(codeEnd, b.name ? b.name.x0 : 0) + 16);
    right(b.total, String(h.total), (durEnd || 0) + 20);
}
function drawHeader(pg, g, h, bold, reg, ink, fit) {
    const { W, H } = g, left = 30, right = W - 30, top = H - 16, bot = g.bottomOfHeader;
    pg.drawRectangle({ x: left, y: bot, width: right - left, height: top - bot, borderColor: ink, borderWidth: 0.8 });
    const t1 = h.institute || "Minerva Study Circle";
    pg.drawText(t1, { x: W / 2 - bold.widthOfTextAtSize(t1, 16) / 2, y: top - 22, size: 16, font: bold, color: ink });
    const rowY = (n) => top - 22 - n * 20;
    const pair = (lab, val, x, y, maxW) => { pg.drawText(lab, { x, y, size: 10, font: bold, color: ink }); const lx = x + bold.widthOfTextAtSize(lab, 10) + 4; pg.drawText(String(val), { x: lx, y, size: fit(String(val), reg, 10, maxW - (lx - x)), font: reg, color: ink }); };
    pair("Exam Name:", h.code, left + 8, rowY(1.2), 330);
    pair("Subject:", h.subjects || "", left + 345, rowY(1.2), right - left - 353);
    pair("Marks:", h.marks, left + 8, rowY(2.2), 150);
    pair("Duration:", h.duration ? h.duration + " mins" : "", W / 2 - 60, rowY(2.2), 150);
    pair("Total Ques:", h.total, right - 110, rowY(2.2), 102);
}

// ---------- print layout (same imposition as paper-layout.js) ----------
async function impose(bytes, layout) {
    const pdfDoc = await PDFDocument.load(bytes);
    let sw = 595.28, sh = 841.89;
    pdfDoc.getPages().forEach((p) => { p.setRotation(degrees(0)); const s = p.getSize(); sw = s.width; sh = s.height; });
    // pages added to fill the booklet (a multiple of 4) / the back of an A4 sheet: space for rough work
    let rf = null;
    const blank = async () => {
        const b = pdfDoc.addPage([sw, sh]);
        rf = rf || await pdfDoc.embedFont(StandardFonts.HelveticaBold);
        const t = "SPACE FOR ROUGH WORK", fs = 13, m = 28;
        b.drawRectangle({ x: m, y: m, width: sw - 2 * m, height: sh - 2 * m, borderColor: rgb(0.55, 0.55, 0.55), borderWidth: 0.8 });
        b.drawText(t, { x: (sw - rf.widthOfTextAtSize(t, fs)) / 2, y: sh - m - 22, size: fs, font: rf, color: rgb(0.35, 0.35, 0.35) });
    };
    if (layout !== "A3_BOOKLET") { if (pdfDoc.getPageCount() % 2) await blank(); return pdfDoc.save(); }
    const rem = pdfDoc.getPageCount() % 4; if (rem) for (let p = 0; p < 4 - rem; p++) await blank();
    const n = pdfDoc.getPageCount();
    const out = await PDFDocument.create();
    const emb = await out.embedPdf(await pdfDoc.save(), pdfDoc.getPageIndices());
    const cw = sw * 2, ch = sh, pw = sw, ph = sh, margin = 20;
    const scale = Math.min((pw - 2 * margin) / sw, (ph - 2 * margin) / sh), w = sw * scale, h = sh * scale, ox = (pw - w) / 2, oy = (ph - h) / 2;
    for (let i = 0; i < n / 2; i++) {
        const sheet = out.addPage([cw, ch]), L = n - 1 - i, R = i;
        if (i % 2 === 0) { sheet.drawPage(emb[L], { x: ox, y: oy, width: w, height: h }); sheet.drawPage(emb[R], { x: pw + ox, y: oy, width: w, height: h }); }
        else { sheet.drawPage(emb[L], { x: pw - ox, y: ch - oy, width: w, height: h, rotate: degrees(180) }); sheet.drawPage(emb[R], { x: cw - ox, y: ch - oy, width: w, height: h, rotate: degrees(180) }); }
    }
    return out.save();
}

// ---------- the joined answer key (evaluator format, like answer-key-editor.js) ----------
// options of the whole paper: every part's key written as 1 2 3 4 (NEET style, no numeric questions) → "1234";
// else "ABCD" (JEE style: A–D, numbers are numeric questions; a 1–4 key among A–D parts is read as A–D)
function paperStyle(parts) {
    const digitsOnly = (a) => { const v = Object.values(a || {}).map(up); return v.length > 0 && v.every((x) => /^[1-4]$/.test(x)); };
    return parts.length && parts.every((p) => digitsOnly(p.info.answers)) ? "1234" : "ABCD";
}
// ---------- the exam's pattern (📐 Exam Patterns): found by the paper's exam type, else its code prefix (JM/, NT/ …) ----------
// it decides the subject order, the options (1 2 3 4 / A B C D), the marks, the duration and OMR / written.
// OT / UT and exam types without a pattern: null (the class's saved order and the teachers' marks, as before)
async function examPatternFor(fs, pg) {
    try {
        const d = await fs.collection("exam_settings").doc("exam_patterns").get();
        const list = Object.values((d.exists && d.data().patterns) || {}).filter((x) => x && !x.archived && x.name);
        const t = up(pg.examType), pre = up(String(pg.combinedCode || "").split("/")[0]);
        return list.find((y) => t && up(y.name) === t) || list.find((y) => pre && y.code && up(y.code) === pre) || null;
    } catch (e) { return null; }
}
// a paper subject in the pattern: the same name, or the same first 4 letters (Maths / Mathematics)
const sameSubject = (a, b) => { a = up(a); b = up(b); return a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4)); };
const examSubject = (ex, subject) => (ex && ex.subjectMode !== "STAGING" ? (ex.subjects || []).find((s) => sameSubject(s.name, subject)) : ex && (ex.subjects || [])[0]) || null;
// the paper's subjects in the pattern's order (subjects the pattern does not list follow, as staged); null: none listed
function examOrder(ex, subjects) {
    if (!ex || ex.subjectMode === "STAGING") return null;
    const left = (subjects || []).map(up), out = [];
    (ex.subjects || []).forEach((s) => { const k = left.findIndex((x) => sameSubject(x, s.name)); if (k >= 0) out.push(left.splice(k, 1)[0]); });
    return out.length ? out.concat(left) : null;
}
// marks of one subject in the pattern: option questions (Single) and numerical ones (Integer / Decimal)
function examMarks(ex, subject) {
    const s = examSubject(ex, subject); if (!s) return null;
    const n = (v, d) => (isFinite(Number(v)) && v !== "" && v !== null ? Math.abs(Number(v)) : d);
    const one = (types) => { const x = (s.sections || []).find((y) => types.includes(y.type)); return x ? { correct: n((x.marks || {}).correct, 4), wrong: n((x.marks || {}).wrong, 0) } : null; };
    const mcq = one(["SINGLE"]), num = one(["INTEGER", "DECIMAL"]);
    if (!mcq && !num) return null;
    const m = mcq || num, k = num || mcq;
    return { correct: m.correct, wrong: m.wrong, numCorrect: k.correct, wrongNum: k.wrong };
}
function joinedKey(rows, parts, pattern) {
    const style = (pattern && pattern.optStyle) || paperStyle(parts), MCQ = style === "1234" ? /^[1-4]$/ : /^[A-D]$/;
    const answers = {}, structure = [];
    rows.forEach((r, i) => {
        const a = parts[i].info.answers || {}, off = r.start - (Number(parts[i].info.start) || r.start);    // 0: own numbers
        const vals = Object.values(a).map(up);
        const digitsOnly = vals.length && vals.every((v) => /^[1-4]$/.test(v));          // key downloaded as 1 2 3 4
        for (let q = r.start; q <= r.end; q++) {
            let v = up(a[q - off]);
            if (digitsOnly && style === "ABCD") v = "ABCD"[+v - 1];       // the answers are kept as the teacher's paper shows them
            else if (style === "1234" && /^[A-D]$/.test(v)) v = String("ABCD".indexOf(v) + 1);   // the exam is 1 2 3 4: an A–D key written that way
            answers[q] = /^\d+$/.test(v) ? String(parseInt(v, 10)) : v;
        }
    });
    const numLen = Math.max(4, ...Object.values(answers).filter((v) => !MCQ.test(v)).map((v) => v.replace(/[^0-9]/g, "").length));
    rows.forEach((r, i) => {
        const mk0 = markingOf(parts[i].info, pattern, r.subject);
        for (let q = r.start; q <= r.end; q++) {
            const t = MCQ.test(answers[q]) ? "MCQ" : "Numeric";
            const mk = { correctMarks: t === "MCQ" ? mk0.correct : (mk0.numCorrect != null ? mk0.numCorrect : mk0.correct), wrongMarks: -(t === "MCQ" ? mk0.wrong : mk0.wrongNum), unattemptedMarks: 0 };
            const last = structure[structure.length - 1];
            if (last && last.end === q - 1 && last.type === t && last.subject === r.subject && last.correctMarks === mk.correctMarks && last.wrongMarks === mk.wrongMarks) last.end = q;
            else structure.push({ subject: r.subject, start: q, end: q, type: t, ...mk, ...(t === "Numeric" ? { digits: numLen } : { options: 4, labels: style === "1234" ? "1,2,3,4" : "A,B,C,D" }) });
        }
    });
    return { answers, structure, style };
}
// the office's corrections were saved in the other style (paper joined before as A–D): written the paper's way
function inStyle(answers, style) {
    const out = {};
    Object.keys(answers || {}).forEach((q) => {
        const v = answers[q];
        out[q] = typeof v === "string" && style === "1234" && /^[A-D]$/.test(v.trim().toUpperCase()) ? String("ABCD".indexOf(v.trim().toUpperCase()) + 1) : v;
    });
    return out;
}
const styled = (old, style) => (old && old.answerOverrides ? { ...old, answerOverrides: inStyle(old.answerOverrides, style) } : old);
const omrOfKey = (key, total) => {
    const MCQ = key.style === "1234" ? /^[1-4]$/ : /^[A-D]$/;
    return { version: 2, total, mcqLabels: key.style || "ABCD", numericDigits: (key.structure.find((x) => x.type === "Numeric") || {}).digits || 4,
        numericQuestions: Object.keys(key.answers).filter((q) => !MCQ.test(key.answers[q])).map(Number) };
};

// the joined key + what the exam office set on the paper's key: bonus / drop / choice questions are kept as they are;
// an answer the office corrected (answerOverrides) wins over the teacher's file. A key saved by hand before
// overrides existed: every answer that differs from the parts is taken as a correction (nothing it says is lost).
// LATEST SAVE WINS (Dec 2026): a correction is kept only while it is newer than the teacher's part of that question.
// A teacher who uploads the part again (or corrects its key) after the office's correction replaces it: the results
// follow at once (the evaluator always works the marks out from the current key). timeOf(q) = when the part holding
// question q was last uploaded / key-edited.
const partTime = (info) => Math.max(Number(info && info.uploadedAt) || 0, Number(info && info.keyEditedAt) || 0);
// when the teacher last corrected THIS question in the 🔑 key window (the part's history: "Q5: 2→3", its own numbers)
const qEditTime = (info, r, q) => {
    let t = 0; const own = q - (Number(r.start) - (Number(info && info.start) || Number(r.start)));
    ((info && info.history) || []).forEach((h) => { if (h && h.keyEdited && new RegExp("(^|[ ,])Q" + own + ":").test(h.keyEdited)) t = Math.max(t, Number(h.at) || 0); });
    return t;
};
const timesOf = (rows, infoOf) => {
    const f = (q) => { const r = rows.find((x) => q >= x.start && q <= x.end); return r ? partTime(infoOf(r)) : 0; };
    f.edit = (q) => { const r = rows.find((x) => q >= x.start && q <= x.end); return r ? qEditTime(infoOf(r), r, q) : 0; };
    return f;
};
function keepAdmin(key, old, timeOf) {
    const flat = (a) => { const out = {}; a = a || {}; const f = Object.keys(a)[0];
        if (f !== undefined && isNaN(parseInt(f, 10))) Object.values(a).forEach((m) => Object.keys(m || {}).forEach((q) => { out[parseInt(q, 10)] = up(m[q]); }));
        else Object.keys(a).forEach((q) => { out[parseInt(q, 10)] = up(a[q]); }); return out; };
    let over = {};
    if (old && old.answerOverrides) over = { ...old.answerOverrides };
    else if (old && old.source !== "parts" && old.answers) { const o = flat(old.answers); Object.keys(o).forEach((q) => { if (key.answers[q] !== undefined && o[q] && o[q] !== key.answers[q]) over[q] = o[q]; }); }
    Object.keys(over).forEach((q) => { if (key.answers[q] === undefined || over[q] === key.answers[q]) delete over[q]; });     // gone from the paper / now the same
    // when each correction was made (older keys: the time the key was last saved)
    // Older keys have no per-question times. If the exam office saved the key last, that save is the time. If a join or a
    // teacher's key edit wrote it last, the office's time is unknown: then only a teacher's correction of THAT question
    // (key window history) replaces it: the teacher tried to replace it then, the join used to put it back.
    const atOld = (old && old.answerOverridesAt) || {}, at = {};
    const officeLast = /exam office/i.test(String((old && old.updatedBy) || ""));
    const legacy = Number(old && old.overridesAt) || (officeLast ? Number(old && old.updatedAt) || 0 : 0);
    let replaced = 0;
    Object.keys(over).forEach((q) => {
        const n = parseInt(q, 10), t = Number(atOld[q]) || legacy;
        const teacher = !timeOf ? 0 : t ? timeOf(n) : (timeOf.edit ? timeOf.edit(n) : 0);
        if (teacher && teacher > t) { delete over[q]; replaced++; return; }       // the teacher's newer key wins
        at[q] = t || Number(old && old.updatedAt) || Date.now();                   // from now on its time is known
    });
    const answers = { ...key.answers, ...over };
    const bonusConfig = (old && old.bonusConfig) || {}, choiceRules = (old && old.choiceRules) || [];
    const n = Object.keys(over).length, b = Object.keys(bonusConfig).length;
    return { answers, answerOverrides: over, answerOverridesAt: at, replaced, bonusConfig, choiceRules, kept: [n ? `${n} answer correction(s)` : "", b ? `${b} bonus / dropped question(s)` : "", choiceRules.length ? "choice rules" : ""].filter(Boolean).join(", ") + (n || b || choiceRules.length ? " kept" : "") };
}

const partIdOf = (date, groupKey, subject) => ("pp_" + date + "_" + groupKey + "_" + up(subject)).replace(/[^a-zA-Z0-9_]/g, "_").substring(0, 140);
// the newest part of this subject on this date whose old paper group (no longer live) shared a section with this one
async function donorPart(fs, date, groupKey, subject, pg, series) {
    const mine = new Set((pg.sectionKeys || []).map(up)), L = seriesOf(series);
    if (!mine.size) return null;
    const snap = await fs.collection("paper_parts").where("date", "==", date).where("subject", "==", up(subject)).get();
    let best = null;
    for (const d of snap.docs) {
        const x = d.data();
        if (!x.storagePath || x.groupKey === groupKey || seriesOf(x.series) !== L) continue;    // the same series (A, or B / C / D)
        const og = await fs.collection("admin_paper_groups").doc(pgIdOf(date, x.groupKey)).get();
        if (!og.exists || !og.data().superseded) continue;              // a live paper keeps its own part
        if (!(og.data().sectionKeys || []).some((k) => mine.has(up(k)))) continue;
        if (!best || (x.uploadedAt || 0) > (best.uploadedAt || 0)) best = { id: d.id, ...x };
    }
    return best;
}

// ONE UPLOAD PER HOD CLUBBING: the HOD's code of a subject (subExams[subject].shortCode) can be in several live
// papers (another subject clubbed a section differently, so the sections end up in two papers). The teacher uploads
// once; every other live paper with the same code uses that upload (a copy that follows it: new version, delete).
const codeOf = (pg, subject) => String((((pg && pg.subExams) || {})[up(subject)] || {}).shortCode || "").trim();
async function sharedDonor(fs, date, groupKey, subject, pg, series) {
    const code = codeOf(pg, subject), L = seriesOf(series);
    if (!code) return null;
    const snap = await fs.collection("paper_parts").where("date", "==", date).where("subject", "==", up(subject)).get();
    let best = null;
    for (const d of snap.docs) {
        const x = d.data();
        if (!x.storagePath || x.copiedFrom || x.groupKey === groupKey || seriesOf(x.series) !== L) continue;      // only a teacher's own upload (of the same series) is a source
        const og = await fs.collection("admin_paper_groups").doc(pgIdOf(date, x.groupKey)).get();
        if (!og.exists || og.data().superseded || codeOf(og.data(), subject) !== code) continue;
        if (!best || (x.uploadedAt || 0) > (best.uploadedAt || 0)) best = { id: d.id, ...x };
    }
    return best;
}
// the other live papers of this date that use the same HOD code for this subject (they share the upload)
async function siblingGroups(admin, date, groupKey, subject) {
    const fs = admin.firestore();
    const me = await fs.collection("admin_paper_groups").doc(pgIdOf(date, groupKey)).get();
    const code = me.exists ? codeOf(me.data(), subject) : "";
    if (!code) return [];
    const snap = await fs.collection("admin_paper_groups").where("date", "==", date).get();
    return snap.docs.map((d) => d.data()).filter((g) => !g.superseded && g.groupKey && g.groupKey !== groupKey && codeOf(g, subject) === code).map((g) => g.groupKey);
}

// OMR or written (same rule as paper-type.js on the pages): the paper's own setting, else the admin's default for its
// exam type (exam_settings/paper_types.byType), else OMR. A written paper is never joined from parts.
async function isWritten(fs, pg) {
    // NEET / JEE Mains / Subjective Test …: the exam's pattern decides (Objective / Mixed → OMR, Subjective → written),
    // optional papers too; not a per-paper switch
    const ex = await examPatternFor(fs, pg);
    if (ex) return up(ex.style) === "SUBJECTIVE";
    const own = up(pg.paperType);
    if (own === "SUBJECTIVE" || own === "OBJECTIVE") return own === "SUBJECTIVE";
    try {
        const d = await fs.collection("exam_settings").doc("paper_types").get();
        const by = (d.exists && d.data().byType) || {};
        const hit = Object.keys(by).find((k) => up(k) === up(pg.examType));
        return hit ? up(by[hit]) === "SUBJECTIVE" : false;
    } catch (e) { return false; }
}
// ---------- one paper group ----------
async function buildGroup(admin, date, groupKey) {
    const fs = admin.firestore(), bucket = admin.storage().bucket();
    const pgId = pgIdOf(date, groupKey);
    const buildRef = fs.collection("paper_builds").doc(pgId);
    const status = (s) => buildRef.set({ date, groupKey, paperGroupId: pgId, updatedAt: Date.now(), ...s }, { merge: false });

    const pgDoc = await fs.collection("admin_paper_groups").doc(pgId).get();
    const pg = pgDoc.exists ? pgDoc.data() : null;
    const partsSnap = await fs.collection("paper_parts").where("date", "==", date).where("groupKey", "==", groupKey).get();
    if (partsSnap.docs.some((d) => d.data().filesDeletedAt)) return null;     // an old exam cleaned up after 30 days: the built paper stays as it is
    const parts = {}, serParts = {};    // serParts: { B: { SUBJECT: part } } (Series B / C / D uploads)
    partsSnap.forEach((d) => { const x = d.data(); if (!x.storagePath) return;    // an "unlock only" / deleted record has no file
        const L = seriesOf(x.series); if (L === "A") parts[up(x.subject)] = { id: d.id, ...x }; else (serParts[L] = serParts[L] || {})[up(x.subject)] = { id: d.id, ...x }; });
    // OVERLAPPING JOINS (31 Dec 2026: uploads seconds apart left only Series D of a paper): a run removes only papers
    // published BEFORE `before` (its own start, or its own publish time), never the papers of a run that published
    // after it; the newest-run check at the end then keeps exactly one set.
    const runAt = Date.now();
    const unpublish = async (before) => {
        if (!pg) return;
        const cut = Number(before) || runAt;
        for (const b of new Set((pg.sectionKeys || []).map((k) => String(k).split("|")[0]))) {
            const old = await fs.collection(prefixOf(b) + "question_papers").where("paperGroupId", "==", pgId).where("source", "==", "parts").get();
            const batch = fs.batch();
            let n = 0;
            old.forEach((d) => {
                if ((Number(d.data().uploadedAt) || 0) >= cut) return;      // a newer run's paper: stays
                n++;
                batch.delete(d.ref);
                const kid = Buffer.from(encodeURIComponent((d.data().storagePath || "NO_QP") + "|||NO_OMR")).toString("base64").replace(/=/g, "");
                batch.delete(fs.collection(prefixOf(b) + "answer_keys").doc(kid));   // its key copy goes with it
            });
            if (n) await batch.commit();
        }
    };
    // a paper that uses no parts (subjective, practical, IT, PE, a paper uploaded whole) needs no joining: no build status for it
    const drop = async () => { await unpublish(); await buildRef.delete(); return null; };
    const hasOwn = () => Object.keys(parts).length > 0 || Object.keys(serParts).length > 0;
    if (pg && await isWritten(fs, pg)) return drop();
    if (!pg || !pg.combinedCode) return hasOwn() ? status({ status: "waiting", reason: "Paper group has no combined code yet", uploaded: Object.keys(parts) }) : drop();

    // order: the exam's pattern (NEET, JEE Mains …); else the newest one saved for one of this paper's sections;
    // else the class's; else another class's
    const ex = await examPatternFor(fs, pg), exOrder = examOrder(ex, pg.subjects);
    let pk = patternKey(pg.className, pg.subjects);
    const secs = [...new Set((pg.sectionKeys || []).map((k) => String(k).split("|")).filter((p) => p.length >= 3 && up(p[1]) === up(pg.className)).map((p) => up(p[2])))];
    const secIds = secs.map((sec) => (keyPart(pg.className) || "ANY") + "@" + keyPart(sec) + "__" + pk.split("__")[1]);
    const secDocs = !exOrder && secIds.length ? await Promise.all(secIds.map((id) => fs.collection("paper_patterns").doc(id).get())) : [];
    const ownSec = secDocs.filter((d) => d.exists).sort((a, b) => (b.data().updatedAt || 0) - (a.data().updatedAt || 0))[0];
    const pd = exOrder ? null : await fs.collection("paper_patterns").doc(pk).get();
    let pattern = exOrder ? { order: exOrder, updatedAt: 0 } : ownSec ? ownSec.data() : pd.exists ? pd.data() : null;
    if (ownSec) pk = ownSec.id;
    if (!pattern && !exOrder) {                         // no order for this class: the same subjects of another class
        const same = await fs.collection("paper_patterns").where("subjectsKey", "==", pk.split("__")[1]).get();
        pattern = same.docs.map((d) => d.data()).filter((d) => !d.section).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
    }
    if (!pattern) return hasOwn() ? status({ status: "waiting", combinedCode: pg.combinedCode, reason: "Admin has not set the subject order", uploaded: Object.keys(parts) }) : drop();
    // the exam's options, marks and duration win; updatedAt: a changed pattern joins the paper again at the next upload
    pattern = { ...pattern, exam: ex || null, optStyle: ex && (ex.optStyle === "1234" || ex.optStyle === "ABCD") ? ex.optStyle : "",
        updatedAt: Math.max(Number(pattern.updatedAt) || 0, Number(ex && ex.updatedAt) || 0), ...(ex && +ex.duration ? { duration: +ex.duration } : {}) };
    // a subject without the teacher's own upload here uses: the same HOD paper's upload in another live paper,
    // else the part uploaded for an older clubbing of these sections. A copy follows its source (new version / delete).
    const order = (pattern.order || []).map(up);
    for (const sub of order) {
        const own = parts[sub];
        if (own && !own.copiedFrom) continue;                       // the teacher uploaded for this paper itself
        const d = (await sharedDonor(fs, date, groupKey, sub, pg)) || (await donorPart(fs, date, groupKey, sub, pg));
        const cid = partIdOf(date, groupKey, sub);
        if (!d) {
            if (own) {                                              // its source was deleted: this paper waits again
                await fs.collection("paper_parts").doc(cid).set({ storagePath: "", url: "", answers: {}, count: 0, copiedAt: Date.now(), deletedAt: Date.now() }, { merge: true });
                delete parts[sub];
            }
            continue;
        }
        if (own && own.copiedFrom === d.id && own.storagePath === d.storagePath && (own.version || 0) === (d.version || 0) && (own.keyEditedAt || 0) === (d.keyEditedAt || 0)) continue;   // up to date
        const { id: did, history, ...rest } = d;
        const copy = { ...rest, groupKey, paperGroupId: pgId, combinedCode: pg.combinedCode, className: pg.className || rest.className || "", subjects: pg.subjects || rest.subjects || [],
            copiedFrom: did, copiedAt: Date.now(), unlockedUntil: 0, deletedAt: 0 };
        await fs.collection("paper_parts").doc(cid).set(copy);
        parts[sub] = { id: cid, ...copy };
    }
    // the same for Series B / C / D: the HOD paper's series upload in another live paper is copied here too
    // (only for a subject this paper has a Series A part of; a teacher's own series upload here always wins)
    for (const L of ["B", "C", "D"]) {
        for (const sub of order) {
            const own = (serParts[L] || {})[sub];
            if (own && !own.copiedFrom) continue;
            // re-clubbed by the HOD: Series B / C / D uploaded for the older clubbing follow too (like Series A)
            const d = parts[sub] ? ((await sharedDonor(fs, date, groupKey, sub, pg, L)) || (await donorPart(fs, date, groupKey, sub, pg, L))) : null;
            const cid = partIdOf(date, groupKey, sub) + "__S" + L;
            if (!d) {
                if (own) {                                          // its source was deleted: this series uses Series A again
                    await fs.collection("paper_parts").doc(cid).set({ storagePath: "", url: "", answers: {}, count: 0, copiedAt: Date.now(), deletedAt: Date.now() }, { merge: true });
                    delete serParts[L][sub];
                }
                continue;
            }
            if (own && own.copiedFrom === d.id && own.storagePath === d.storagePath && (own.version || 0) === (d.version || 0) && (own.keyEditedAt || 0) === (d.keyEditedAt || 0)) continue;   // up to date
            const { id: did, history, ...rest } = d;
            const copy = { ...rest, groupKey, paperGroupId: pgId, combinedCode: pg.combinedCode, className: pg.className || rest.className || "", subjects: pg.subjects || rest.subjects || [],
                copiedFrom: did, copiedAt: Date.now(), unlockedUntil: 0, deletedAt: 0 };
            await fs.collection("paper_parts").doc(cid).set(copy);
            (serParts[L] = serParts[L] || {})[sub] = { id: cid, ...copy };
        }
    }
    if (!hasOwn()) return drop();                       // no part uploaded here or in a shared paper: nothing to join
    // question numbers: each part keeps the numbers the teacher gave it
    const rows = ownRanges(order, parts);
    const missing = rows.filter((r) => !r.uploaded).map((r) => r.subject);
    const clash = clashes(rows), gaps = gapsOf(rows);
    const sig = rows.map((r) => `${r.subject}:${parts[r.subject] ? parts[r.subject].version + "@" + parts[r.subject].storagePath + (parts[r.subject].keyEditedAt ? "@k" + parts[r.subject].keyEditedAt : "") : "-"}`).join("|") + `#${pattern.updatedAt || 0}#${pg.combinedCode}#${BUILD_TAG}`
        + Object.keys(serParts).sort().map((L) => `#S${L}:` + Object.keys(serParts[L]).sort().map((k) => `${k}:${serParts[L][k].version}@${serParts[L][k].storagePath}`).join(",")).join("");
    const base = { patternKey: patternKey(pg.className, pg.subjects), combinedCode: pg.combinedCode, className: pg.className || "", gaps, order: rows.map((r) => ({ subject: r.subject, start: r.start, end: r.end, uploaded: r.uploaded, by: parts[r.subject] ? parts[r.subject].uploadedBy || "" : "", version: parts[r.subject] ? parts[r.subject].version || 1 : 0 })) };
    // a paper uploaded by hand (coordinator / admin) for this group wins: do not publish a second paper
    const branches = [...new Set((pg.sectionKeys || []).map((k) => String(k).split("|")[0]))];
    // (also an admin upload that has no paper group on it: same date + section, FULL PAPER or one of the group's subjects)
    const N = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const pgSubs = new Set((pg.subjects || []).map(N));
    for (const b of branches) {
        const secs = new Set((pg.sectionKeys || []).filter((k) => String(k).split("|")[0] === b).map((k) => { const p = String(k).split("|"); return `${N(p[1])}|${N(p[2])}`; }));
        const day = await fs.collection(prefixOf(b) + "question_papers").where("date", "==", date).get();
        const byHand = day.docs.map((d) => d.data()).filter((x) => x.source !== "parts" && (x.storagePath || x.url) && !x.isOptionalPaper)
            .filter((x) => x.paperGroupId === pgId || (x.sharedGroupCode && N(x.sharedGroupCode) === N(pg.combinedCode))
                || (!x.paperGroupId && !x.sharedGroupCode && secs.has(`${N(x.className)}|${N(x.section)}`) && (N(x.subject) === "FULLPAPER" || pgSubs.has(N(x.subject)))));
        if (byHand.length) {
            await unpublish();
            return status({ ...base, status: "manual", sig, reason: "A full paper was uploaded by hand for this group; the parts are not published" });
        }
    }

    if (missing.length || clash.length) {
        await unpublish();
        return status({ ...base, status: "waiting", missing, clash, reason: clash.length ? "Question numbers clash: " + clash.join("; ") : "Parts missing" });
    }
    const prev = await buildRef.get();
    // answer-key edits of the series uploads (their files are in the sig, their key edits are not)
    const serKeySig = KEY_RULE + "#" + Object.keys(serParts).sort().map((L) => `${L}:` + Object.keys(serParts[L]).sort().map((k) => `${k}@${serParts[L][k].keyEditedAt || 0}`).join(",")).join("|");
    const P = prev.exists ? prev.data() : null;
    // which teacher files (and key edits) this paper was joined from: the print screen compares this with the uploads
    // as they are now, so a part changed after the join is caught before printing (Dec 2026: paper_builds.outdated
    // was shown but never written)
    const used = {};
    const fp = (x) => `${x.storagePath || ""}@${x.keyEditedAt || 0}`;
    Object.values(parts).forEach((x) => { if (x && x.id && x.storagePath) used[x.id] = fp(x); });
    Object.values(serParts).forEach((m) => Object.values(m || {}).forEach((x) => { if (x && x.id && x.storagePath) used[x.id] = fp(x); }));
    // SELF-HEAL (31 Dec 2026): a joined paper whose published records went missing (overlapping joins removed them) is
    // joined again in full, even when no part changed: every section needs its Series A and each joined series.
    let broken = false;
    if (P && P.status === "ready") {
        const have = {};
        for (const b of branches) {
            const sn = await fs.collection(prefixOf(b) + "question_papers").where("paperGroupId", "==", pgId).where("source", "==", "parts").get();
            sn.forEach((d) => { const x = d.data(); if (x.storagePath) { const L = seriesOf(x.series); have[L] = (have[L] || 0) + 1; } });
        }
        const need = (pg.sectionKeys || []).length;
        broken = ["A", ...(P.series || []).map((o) => o.series)].some((L) => (have[L] || 0) < need);
        if (broken) console.warn(`[parts] ${pgId}: published papers missing (${JSON.stringify(have)}, ${need} sections): joining again`);
    }
    // nothing changed (a paper whose keys were worked out by an older key rule gets its keys again: key-only path below)
    if (!broken && P && P.sig === sig && P.status === "ready" && String(P.serKeySig || "").startsWith(KEY_RULE + "#") && P.serKeySig === serKeySig) {
        const srt = (o) => JSON.stringify(Object.keys(o || {}).sort().map((k) => [k, o[k]]));
        if (!P.used || srt(P.used) !== srt(used)) await buildRef.set({ used }, { merge: true });   // joined before this record was kept
        return null;
    }
    // ONLY AN ANSWER KEY WAS EDITED (Dec 2026): the papers stay exactly as they are — same files, same ids, so OMR
    // sheets and answer-key chits already printed keep pointing at them. Only the keys are written again, in place.
    // (Making new files gave the paper a new id and deleted the old key: printed OMR sheets found no answer key.)
    const noK = (x) => String(x || "").replace(/@k\d+/g, "");
    if (!broken && P && P.status === "ready" && P.printPath && noK(P.sig) === noK(sig)) {
        const stamp = Date.now(), total = Math.max(...rows.map((r) => r.end));
        const fileKeyId = (path) => Buffer.from(encodeURIComponent((path || "NO_QP") + "|||NO_OMR")).toString("base64").replace(/=/g, "");
        const writeKey = async (L, k, printPath) => {
            const id = L === "A" ? pgId : `${pgId}__S${L}`, ref = fs.collection("exam_answer_keys").doc(id), old = await ref.get();
            const mk = keepAdmin(k, styled(old.exists ? old.data() : null, k.style), timesOf(rows, (r) => (L === "A" ? parts[r.subject] : ((serParts[L] || {})[r.subject] || parts[r.subject]))));
            const omr = omrOfKey(k, total);
            await ref.set({ groupKey, combinedCode: pg.combinedCode, date, ...(L === "A" ? {} : { series: L, paperGroupId: pgId }), structure: k.structure, omr, answers: mk.answers, answerOverrides: mk.answerOverrides, answerOverridesAt: mk.answerOverridesAt, bonusConfig: mk.bonusConfig, choiceRules: mk.choiceRules, omrVersion: 2, source: "parts", answerKeyId: id, updatedAt: stamp, updatedBy: "Parts (answer key edited)" });
            for (const b of branches) {
                await fs.collection(prefixOf(b) + "answer_keys").doc(fileKeyId(printPath)).set({ groupKey: fileKeyId(printPath), date, answers: mk.answers, structure: k.structure, bonusConfig: mk.bonusConfig, choiceRules: mk.choiceRules, ...(L === "A" ? {} : { series: L }),
                    omr, paperGroupIds: [pgId], source: "parts", updatedAt: stamp, updatedBy: "Parts (answer key edited)" });
            }
            return mk.kept ? `saved · ${mk.kept}` : "saved";
        };
        const keyState = await writeKey("A", joinedKey(rows, rows.map((r) => ({ info: parts[r.subject] })), pattern), P.printPath);
        const series = [];
        for (const o of (P.series || [])) {
            const sp = serParts[o.series] || {};
            const st = o.printPath ? await writeKey(o.series, joinedKey(rows, rows.map((r) => ({ info: sp[r.subject] || parts[r.subject] })), pattern), o.printPath) : o.keyState;
            series.push({ ...o, keyState: st });
        }
        await buildRef.set({ sig, serKeySig, keyState, series, used, keyUpdatedAt: stamp, updatedAt: stamp }, { merge: true });
        return null;
    }

    const ordered = rows.map((r) => parts[r.subject]);
    const loaded = [];
    for (let i = 0; i < ordered.length; i++) { const p = ordered[i]; const [bytes] = await bucket.file(p.storagePath).download(); loaded.push({ bytes, info: p, offset: 0 }); }     // no renumbering: the teacher's numbers stay
    const count = rows.reduce((a, r) => a + r.count, 0);
    const total = Math.max(...rows.map((r) => r.end));         // the OMR sheet runs to the last question number
    // maximum marks: with the exam's pattern each question by its kind (option / numerical), else the teacher's marks
    const marks = pattern.exam ? joinedKey(rows, ordered.map((p) => ({ info: p })), pattern).structure.reduce((a, x) => a + (x.end - x.start + 1) * x.correctMarks, 0)
        : rows.reduce((a, r, i) => a + r.count * markingOf(ordered[i], pattern).correct, 0);
    const hasSeries = Object.keys(serParts).length > 0;
    const header = { code: pg.combinedCode + (hasSeries ? "  SERIES A" : ""), subjects: rows.map((r) => shortName(r.subject)).join(", "), marks, duration: (pattern.exam && pattern.duration) || ((ordered.find((p) => p && p.title && p.duration) || ordered[0] || {}).duration) || pattern.duration || "", total: count };
    const joined = await joinParts(loaded, header);
    const layout = joined.pages <= 2 ? "A4_STANDARD" : "A3_BOOKLET";
    const printBytes = await impose(joined.bytes, layout);

    const stamp = Date.now(), dir = `question_papers/PARTS_BUILT/${date}/${groupKey}`;
    const save = async (name, data) => {
        const token = require("crypto").randomUUID();
        const path = `${dir}/${name}_${stamp}.pdf`;
        await bucket.file(path).save(Buffer.from(data), { contentType: "application/pdf", metadata: { metadata: { firebaseStorageDownloadTokens: token } } });
        return { path, url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}` };
    };
    const plain = await save("joined", joined.bytes), print = await save("print_" + layout, printBytes);
    const partSaved = [];
    for (let i = 0; i < rows.length; i++) partSaved.push(joined.partFiles && joined.partFiles[i] ? await save("part_" + keyPart(rows[i].subject), joined.partFiles[i]) : null);

    // publish: one question paper record per section (room printing reads these)
    await unpublish(stamp);
    const batch = fs.batch();
    (pg.sectionKeys || []).forEach((k) => {
        const [branch, className, section] = String(k).split("|");
        batch.set(fs.collection(prefixOf(branch) + "question_papers").doc(), {
            center: branch, date, className, section, subject: "FULL PAPER", series: "SERIES A",
            fileName: `${pg.combinedCode}.pdf`, url: print.url, storagePath: print.path, layout,
            uploadedAt: stamp, expiresAt: stamp + 30 * 24 * 3600 * 1000, uploadedBy: "Parts (auto-joined)",
            paperGroupId: pgId, sharedGroupCode: pg.combinedCode, source: "parts", partsSig: sig
        });
    });
    await batch.commit();

    // answer key for the evaluator (the exam office's bonus / drop / corrections kept: keepAdmin)
    const key = joinedKey(rows, loaded, pattern);
    const keyRef = fs.collection("exam_answer_keys").doc(pgId), old = await keyRef.get();
    // the admin's bonus / drop / choice questions and answer corrections stay on every new join; a NEW paper group made
    // from an old one (subject added / removed: admin_paper_groups.replaces) takes them from the old paper's key
    const fromOld = async (suf) => { if (!pg.replaces) return null; try { const d = await fs.collection("exam_answer_keys").doc(pg.replaces + suf).get(); return d.exists ? d.data() : null; } catch (e) { return null; } };
    const mk = keepAdmin(key, styled(old.exists ? old.data() : await fromOld(""), key.style), timesOf(rows, (r) => parts[r.subject]));
    const omrA = omrOfKey(key, total);
    const keyState = mk.kept ? `saved · ${mk.kept}` : "saved";
    await keyRef.set({ groupKey, combinedCode: pg.combinedCode, date, structure: key.structure, omr: omrA, answers: mk.answers, answerOverrides: mk.answerOverrides, answerOverridesAt: mk.answerOverridesAt, bonusConfig: mk.bonusConfig, choiceRules: mk.choiceRules, omrVersion: 2, source: "parts", answerKeyId: pgId, updatedAt: stamp, updatedBy: "Parts (auto-joined)" });

    // the same key on the uploaded paper (answer_keys of each branch, id from the paper file like every upload):
    // coordinator status and Manage Uploads show "answer key ✓" and can open it
    const fileKeyId = (path) => Buffer.from(encodeURIComponent((path || "NO_QP") + "|||NO_OMR")).toString("base64").replace(/=/g, "");
    for (const b of branches) {
        const kc = fs.collection(prefixOf(b) + "answer_keys");
        if (prev.exists && prev.data().printPath) await kc.doc(fileKeyId(prev.data().printPath)).delete().catch(() => {});
        const copy = { groupKey: fileKeyId(print.path), date, answers: mk.answers, structure: key.structure, bonusConfig: mk.bonusConfig, choiceRules: mk.choiceRules,
            omr: omrA, paperGroupIds: [pgId], source: "parts", updatedAt: stamp, updatedBy: "Parts (auto-joined)" };
        await kc.doc(fileKeyId(print.path)).set(copy);
    }

    // ---------- SERIES B / C / D ----------
    // the same subjects in the same order; each subject uses its own series upload, else its Series A part.
    // A series upload must have the same question numbers as that subject's Series A (the questions are only shuffled).
    const seriesOut = [], seriesWarnings = [];
    const flatKey = (a) => JSON.stringify(Object.keys(a || {}).sort((x, y) => x - y).map((q) => [q, up(a[q])]));
    for (const L of Object.keys(serParts).sort()) {
        const sp = serParts[L];
        const bad = rows.filter((r) => sp[r.subject] && (Number(sp[r.subject].count) !== Number(parts[r.subject].count) || Number(sp[r.subject].start) !== Number(parts[r.subject].start)));
        if (bad.length) { seriesWarnings.push(`Series ${L} not made: ${bad.map((r) => r.subject).join(", ")} has other question numbers than Series A`); continue; }
        const loadedL = [];
        // a subject with no upload of this series is printed from its Series A file (Jan 2027: a NEET paper's Series C/D
        // had one subject's Series A questions; the marks were right but the neighbours had the same questions): say so
        const fromA = rows.filter((r) => !sp[r.subject]).map((r) => r.subject);
        if (fromA.length) seriesWarnings.push(`Series ${L} uses the Series A questions of ${fromA.join(", ")} (no Series ${L} upload for ${fromA.length > 1 ? "these subjects" : "this subject"})`);
        for (const r of rows) { const p = sp[r.subject] || parts[r.subject]; const [bytes] = await bucket.file(p.storagePath).download(); loadedL.push({ bytes, info: p, offset: 0 }); }
        const joinedL = await joinParts(loadedL, { ...header, code: `${pg.combinedCode}  SERIES ${L}` });
        const layoutL = joinedL.pages <= 2 ? "A4_STANDARD" : "A3_BOOKLET";
        const plainL = await save(`joined_S${L}`, joinedL.bytes), printL = await save(`print_S${L}_` + layoutL, await impose(joinedL.bytes, layoutL));
        const bL = fs.batch();
        (pg.sectionKeys || []).forEach((k) => {
            const [branch, className, section] = String(k).split("|");
            bL.set(fs.collection(prefixOf(branch) + "question_papers").doc(), {
                center: branch, date, className, section, subject: "FULL PAPER", series: `SERIES ${L}`,
                fileName: `${pg.combinedCode} Series ${L}.pdf`, url: printL.url, storagePath: printL.path, layout: layoutL,
                uploadedAt: stamp, expiresAt: stamp + 30 * 24 * 3600 * 1000, uploadedBy: "Parts (auto-joined)",
                paperGroupId: pgId, sharedGroupCode: pg.combinedCode, source: "parts", partsSig: sig
            });
        });
        await bL.commit();
        const keyL = joinedKey(rows, loadedL, pattern);
        if (flatKey(keyL.answers) === flatKey(key.answers)) seriesWarnings.push(`Series ${L} has exactly the same answers as Series A — check the uploads`);
        const mRef = fs.collection("exam_answer_keys").doc(`${pgId}__S${L}`), mOld = await mRef.get();
        const mkL = keepAdmin(keyL, styled(mOld.exists ? mOld.data() : await fromOld(`__S${L}`), keyL.style), timesOf(rows, (r) => sp[r.subject] || parts[r.subject]));
        const omrL = omrOfKey(keyL, total);
        const stL = mkL.kept ? `saved · ${mkL.kept}` : "saved";
        await mRef.set({ groupKey, combinedCode: pg.combinedCode, date, series: L, paperGroupId: pgId, structure: keyL.structure, omr: omrL, answers: mkL.answers, answerOverrides: mkL.answerOverrides, answerOverridesAt: mkL.answerOverridesAt, bonusConfig: mkL.bonusConfig, choiceRules: mkL.choiceRules, omrVersion: 2, source: "parts", answerKeyId: `${pgId}__S${L}`, updatedAt: stamp, updatedBy: "Parts (auto-joined)" });
        for (const b of branches) {
            const copy = { groupKey: fileKeyId(printL.path), date, answers: mkL.answers, structure: keyL.structure, bonusConfig: mkL.bonusConfig, choiceRules: mkL.choiceRules, series: L,
                omr: omrL, paperGroupIds: [pgId], source: "parts", updatedAt: stamp, updatedBy: "Parts (auto-joined)" };
            await fs.collection(prefixOf(b) + "answer_keys").doc(fileKeyId(printL.path)).set(copy);
        }
        seriesOut.push({ series: L, subjects: rows.filter((r) => sp[r.subject]).map((r) => r.subject), pages: joinedL.pages, layout: layoutL, joinedUrl: plainL.url, joinedPath: plainL.path, printUrl: printL.url, printPath: printL.path, keyState: stL });
    }
    // a series no longer uploaded: its joined key goes (OMR checking then sees only the series that exist)
    for (const L of ["B", "C", "D"].filter((x) => !seriesOut.some((o) => o.series === x))) {
        const r = fs.collection("exam_answer_keys").doc(`${pgId}__S${L}`), d = await r.get();
        if (d.exists && d.data().source === "parts") await r.delete().catch(() => {});
    }

    // SEVERAL JOINS AT ONCE (uploads seconds apart start one run each): each run clears the old papers only at its
    // start, so an overlapping run's Series B/C/D could stay twice (Dec 2026). Now, at the end: only the NEWEST run's
    // papers stay; a run that finds a newer one removes its own papers and files and leaves the status to it.
    {
        const all = [];
        for (const b of branches) {
            const sn = await fs.collection(prefixOf(b) + "question_papers").where("paperGroupId", "==", pgId).where("source", "==", "parts").get();
            sn.forEach((d) => all.push({ b, ref: d.ref, x: d.data() }));
        }
        const newest = Math.max(stamp, ...all.map((o) => Number(o.x.uploadedAt) || 0));
        const old = all.filter((o) => (Number(o.x.uploadedAt) || 0) < newest);
        for (let i = 0; i < old.length; i += 200) {
            const bt = fs.batch();
            // the old paper's key copy STAYS: OMR sheets and chits already printed point to it (its answers always come from
            // the paper group's key, laid over it); only the old upload record goes
            old.slice(i, i + 200).forEach((o) => { bt.delete(o.ref); });
            await bt.commit();
        }
        if (newest > stamp) {
            const mine = [plain.path, print.path, ...partSaved.filter(Boolean).map((f) => f.path), ...seriesOut.flatMap((o) => [o.joinedPath, o.printPath])];
            for (const p of mine) if (p) await bucket.file(p).delete().catch(() => {});
            return null;
        }
    }

    // old built files are not needed any more
    if (prev.exists) for (const o of (prev.data().series || [])) {
        // (the old series papers' key copies stay: printed sheets point to them)
        for (const p of [o.joinedPath, o.printPath]) if (p) await bucket.file(p).delete().catch(() => {});
    }
    if (prev.exists) for (const p of [prev.data().joinedPath, prev.data().printPath, ...(prev.data().order || []).map((o) => o.partPath)]) if (p) await bucket.file(p).delete().catch(() => {});
    base.order = base.order.map((o, i) => (partSaved[i] ? { ...o, partUrl: partSaved[i].url, partPath: partSaved[i].path } : o));
    return status({ ...base, status: "ready", sig, serKeySig, pages: joined.pages, layout, joinedUrl: plain.url, joinedPath: plain.path, printUrl: print.url, printPath: print.path, totalQuestions: count, keyState, used, builtAt: stamp,
        series: seriesOut, seriesWarnings });
}

module.exports = { isWritten, KEY_RULE, BUILD_TAG, keepAdmin, seriesOf, buildGroup, siblingGroups, codeOf, joinParts, impose, joinedKey, withStarts, ownRanges, clashes, gapsOf, patternKey, pgIdOf, renumber, markingOf };
