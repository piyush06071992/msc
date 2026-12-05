// parts-build.js — joins the subject parts teachers uploaded (paper_parts) into one paper per paper group.
//
//   trigger: any write to paper_parts/{id}  →  rebuild that paper group (date + groupKey)
//   needs:   admin_paper_groups/{pg_date_groupKey} (combinedCode, sections) and the admin's pattern
//            (paper_patterns: subject order, questions per subject, marks, duration)
//   writes:  paper_builds/{pgId}            status for the admin (ready / waiting: which subjects are missing)
//            question_papers (+ branch prefix), one doc per section, source 'parts'  → room printing uses it
//            exam_answer_keys/{pgId}         the joined key (only while it was made by this builder)
//
//   The joined paper: parts in the admin's order, answer key pages removed, the first part's title page gets the
//   whole paper's Marks / Duration / Total Ques (Exam Name is the combined code the teacher typed), pages numbered
//   1..N. A first part without title gets a header on top (page shrunk to make room).
//   Layout: 1–2 pages → A4 standard, 3 or more → A3 booklet (imposed here, like paper-layout.js).
const { PDFDocument, StandardFonts, rgb, degrees } = require("pdf-lib");

const up = (x) => String(x || "").trim().toUpperCase();
const keyPart = (s) => up(s).replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
const patternKey = (className, subjects) => (keyPart(className) || "ANY") + "__" + [...new Set((subjects || []).map(keyPart).filter(Boolean))].sort().join("_");
const pgIdOf = (date, groupKey) => ("pg_" + date + "_" + groupKey).replace(/[^a-zA-Z0-9_]/g, "_").substring(0, 80);
const prefixOf = (branch) => (up(branch) === "GHUMARWIN" || !branch ? "" : String(branch).toLowerCase() + "_");

// positions on the website's A4 template (measured on its PDFs) when a part was uploaded without them
const DEFAULT_BOXES = {
    marks: { x0: 82.9, x1: 102.8, y: 717.4, size: 12 },
    duration: { x0: 293.1, x1: 343.6, y: 717.4, size: 12 },
    total: { x0: 544, x1: 557.2, y: 717.4, size: 12 },
    subject: { x0: 484.2, x1: 557.2, y: 744.4, size: 12 }
};
const DEFAULT_FOOTER = { x0: 280.1, x1: 315.2, y: 3.4, size: 6.7 };

function withStarts(order, counts) {
    let n = 1;
    return (order || []).map((s) => { const count = Math.max(0, parseInt((counts || {})[s], 10) || 0); const r = { subject: s, count, start: n, end: n + count - 1 }; n += count; return r; });
}

// ---------- the joined PDF ----------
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
    let pageNo = 0;
    for (let k = 0; k < parts.length; k++) {
        const { bytes, info } = parts[k];
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const nq = Math.max(1, Math.min(info.questionPages || src.getPageCount() - 1, src.getPageCount()));
        const footer = info.footer || DEFAULT_FOOTER;
        for (let i = 0; i < nq; i++) {
            pageNo++;
            let pg;
            if (k === 0 && i === 0 && !info.titled) {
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
                if (k === 0 && i === 0) {                       // the title page: totals of the whole paper
                    const b = { ...DEFAULT_BOXES, ...(info.titleBoxes || {}) };
                    put(pg, header.marks, { ...b.marks, maxW: 120 }, reg);
                    put(pg, header.duration + " mins", { ...b.duration, maxW: 110 }, reg);
                    put(pg, header.total, { ...b.total, maxW: pg.getWidth() - b.total.x0 - 20 }, reg);
                    if (header.subjects) put(pg, header.subjects, { ...b.subject, maxW: pg.getWidth() - b.subject.x0 - 20 }, reg);
                }
            }
            // footer: one page number series through the whole paper
            const fw = pg.getWidth();
            pg.drawRectangle({ x: fw / 2 - 45, y: Math.max(0, (footer.y || 3) - 2), width: 90, height: (footer.size || 6.5) + 5, color: white });
            const ft = "Page No: " + pageNo, fs = footer.size || 6.5;
            pg.drawText(ft, { x: fw / 2 - bold.widthOfTextAtSize(ft, fs) / 2, y: footer.y || 3, size: fs, font: bold, color: ink });
        }
    }
    return { bytes: await out.save(), pages: pageNo };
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
    pair("Duration:", h.duration + " mins", W / 2 - 60, rowY(2.2), 150);
    pair("Total Ques:", h.total, right - 110, rowY(2.2), 102);
}

// ---------- print layout (same imposition as paper-layout.js) ----------
async function impose(bytes, layout) {
    const pdfDoc = await PDFDocument.load(bytes);
    let sw = 595.28, sh = 841.89;
    pdfDoc.getPages().forEach((p) => { p.setRotation(degrees(0)); const s = p.getSize(); sw = s.width; sh = s.height; });
    const blank = () => { const b = pdfDoc.addPage([sw, sh]); b.drawRectangle({ x: 0, y: 0, width: 1, height: 1, color: rgb(1, 1, 1) }); };
    if (layout !== "A3_BOOKLET") { if (pdfDoc.getPageCount() % 2) blank(); return pdfDoc.save(); }
    const rem = pdfDoc.getPageCount() % 4; if (rem) for (let p = 0; p < 4 - rem; p++) blank();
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
function joinedKey(rows, parts, pattern) {
    const answers = {}, structure = [];
    const c = Number(pattern.marksPerQ) || 4, w = -Math.abs(Number(pattern.negPerQ) || 0), wn = -Math.abs(Number(pattern.negNumPerQ) || 0);
    rows.forEach((r, i) => {
        const a = parts[i].info.answers || {};
        const vals = Object.values(a).map(up);
        const digitsOnly = vals.length && vals.every((v) => /^[1-4]$/.test(v));          // key downloaded as 1 2 3 4
        for (let q = r.start; q <= r.end; q++) {
            let v = up(a[q]);
            if (digitsOnly) v = "ABCD"[+v - 1];
            answers[q] = /^\d+$/.test(v) ? String(parseInt(v, 10)) : v;
        }
    });
    const numLen = Math.max(4, ...Object.values(answers).filter((v) => !/^[A-D]$/.test(v)).map((v) => v.replace(/[^0-9]/g, "").length));
    rows.forEach((r) => {
        for (let q = r.start; q <= r.end; q++) {
            const t = /^[A-D]$/.test(answers[q]) ? "MCQ" : "Numeric";
            const mk = t === "MCQ" ? { correctMarks: c, wrongMarks: w, unattemptedMarks: 0 } : { correctMarks: c, wrongMarks: wn, unattemptedMarks: 0 };
            const last = structure[structure.length - 1];
            if (last && last.end === q - 1 && last.type === t && last.subject === r.subject) last.end = q;
            else structure.push({ subject: r.subject, start: q, end: q, type: t, ...mk, ...(t === "Numeric" ? { digits: numLen } : { options: 4, labels: "A,B,C,D" }) });
        }
    });
    return { answers, structure };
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
    const parts = {}; partsSnap.forEach((d) => { if (d.data().storagePath) parts[up(d.data().subject)] = { id: d.id, ...d.data() }; });   // an "unlock only" record has no file yet
    if (!pg || !pg.combinedCode) return status({ status: "waiting", reason: "Paper group has no combined code yet", uploaded: Object.keys(parts) });

    const pd = await fs.collection("paper_patterns").doc(patternKey(pg.className, pg.subjects)).get();
    if (!pd.exists) return status({ status: "waiting", combinedCode: pg.combinedCode, reason: "Admin has not set the subject order", uploaded: Object.keys(parts) });
    const pattern = pd.data();
    const rows = withStarts(pattern.order, pattern.counts);
    const missing = [], outdated = [];
    rows.forEach((r, i) => {
        const p = parts[r.subject];
        if (!p) missing.push(r.subject);
        else if (p.start !== r.start || p.count !== r.count || !!p.title !== (i === 0)) outdated.push(r.subject);
    });
    const sig = rows.map((r) => `${r.subject}:${parts[r.subject] ? parts[r.subject].version + "@" + parts[r.subject].storagePath : "-"}`).join("|") + `#${pattern.updatedAt || 0}#${pg.combinedCode}`;
    const unpublish = async () => {
        for (const b of new Set((pg.sectionKeys || []).map((k) => String(k).split("|")[0]))) {
            const old = await fs.collection(prefixOf(b) + "question_papers").where("paperGroupId", "==", pgId).where("source", "==", "parts").get();
            const batch = fs.batch();
            old.forEach((d) => {
                batch.delete(d.ref);
                const kid = Buffer.from(encodeURIComponent((d.data().storagePath || "NO_QP") + "|||NO_OMR")).toString("base64").replace(/=/g, "");
                batch.delete(fs.collection(prefixOf(b) + "answer_keys").doc(kid));   // its key copy goes with it
            });
            if (!old.empty) await batch.commit();
        }
    };
    const base = { patternKey: patternKey(pg.className, pg.subjects), combinedCode: pg.combinedCode, className: pg.className || "", order: rows.map((r) => ({ subject: r.subject, start: r.start, end: r.end, uploaded: !!parts[r.subject], by: parts[r.subject] ? parts[r.subject].uploadedBy || "" : "", version: parts[r.subject] ? parts[r.subject].version || 1 : 0 })) };
    if (missing.length || outdated.length) {
        await unpublish();
        return status({ ...base, status: "waiting", missing, outdated, reason: missing.length ? "Parts missing" : "Parts must be uploaded again (question numbers or title changed)" });
    }
    const prev = await buildRef.get();
    if (prev.exists && prev.data().sig === sig && prev.data().status === "ready") return null;   // nothing changed

    // a paper uploaded by hand (coordinator / admin) for this group wins: do not publish a second paper
    const branches = [...new Set((pg.sectionKeys || []).map((k) => String(k).split("|")[0]))];
    for (const b of branches) {
        const manual = await fs.collection(prefixOf(b) + "question_papers").where("paperGroupId", "==", pgId).get();
        if (manual.docs.some((d) => d.data().source !== "parts")) {
            await unpublish();
            return status({ ...base, status: "manual", sig, reason: "A full paper was uploaded by hand for this group; the parts are not published" });
        }
    }

    const ordered = rows.map((r) => parts[r.subject]);
    const loaded = [];
    for (const p of ordered) { const [bytes] = await bucket.file(p.storagePath).download(); loaded.push({ bytes, info: p }); }
    const total = rows.reduce((a, r) => a + r.count, 0);
    const header = { code: pg.combinedCode, subjects: rows.map((r) => r.subject.charAt(0) + r.subject.slice(1).toLowerCase()).join(", "), marks: total * (Number(pattern.marksPerQ) || 4), duration: pattern.duration || "", total };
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

    // publish: one question paper record per section (room printing reads these)
    await unpublish();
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

    // answer key for the evaluator, unless someone edited it by hand
    const key = joinedKey(rows, loaded, pattern);
    const keyRef = fs.collection("exam_answer_keys").doc(pgId), old = await keyRef.get();
    const keyState = !old.exists || old.data().source === "parts" ? "saved" : "kept (edited by hand)";
    if (keyState === "saved") await keyRef.set({ groupKey, combinedCode: pg.combinedCode, date, structure: key.structure, answers: key.answers, bonusConfig: {}, choiceRules: [], omrVersion: 2, source: "parts", answerKeyId: pgId, updatedAt: stamp, updatedBy: "Parts (auto-joined)" });

    // the same key on the uploaded paper (answer_keys of each branch, id from the paper file like every upload):
    // coordinator status and Manage Uploads show "answer key ✓" and can open it
    const fileKeyId = (path) => Buffer.from(encodeURIComponent((path || "NO_QP") + "|||NO_OMR")).toString("base64").replace(/=/g, "");
    const nums = Object.keys(key.answers).filter((q) => !/^[A-D]$/.test(key.answers[q])).map(Number);
    const numDigits = (key.structure.find((x) => x.type === "Numeric") || {}).digits || 4;
    for (const b of branches) {
        const kc = fs.collection(prefixOf(b) + "answer_keys");
        if (prev.exists && prev.data().printPath) await kc.doc(fileKeyId(prev.data().printPath)).delete().catch(() => {});
        await kc.doc(fileKeyId(print.path)).set({ groupKey: fileKeyId(print.path), date, answers: key.answers, structure: key.structure, bonusConfig: {}, choiceRules: [],
            omr: { version: 2, total, mcqLabels: "ABCD", numericDigits: numDigits, numericQuestions: nums }, paperGroupIds: [pgId], source: "parts", updatedAt: stamp, updatedBy: "Parts (auto-joined)" });
    }

    // old built files are not needed any more
    if (prev.exists) for (const p of [prev.data().joinedPath, prev.data().printPath]) if (p) await bucket.file(p).delete().catch(() => {});
    return status({ ...base, status: "ready", sig, pages: joined.pages, layout, joinedUrl: plain.url, joinedPath: plain.path, printUrl: print.url, printPath: print.path, totalQuestions: total, keyState, builtAt: stamp });
}

module.exports = { buildGroup, joinParts, impose, joinedKey, withStarts, patternKey, pgIdOf };
