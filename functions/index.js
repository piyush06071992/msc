const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const { PDFDocument, rgb, StandardFonts } = require("pdf-lib");
const crypto = require("crypto");

if (!admin.apps.length) {
    admin.initializeApp();
}
// temporary server read counter (until 10 Jan 2027): admin-read-audit.html shows the reads of every function
try { require("./read-audit").install(admin); } catch (e) { console.warn("[read audit] off", e.message); }

exports.sendInstantPushAlerts = onDocumentCreated({
    document: "instant_alerts/{docId}",
    region: "asia-south1",
    memory: "256MB"
}, async (event) => {
    const data = event.data.data();
    const teachers = data.teachers || [];
    if (teachers.length === 0) return null;

    let tokens = [];
    for (let t of teachers) {
        if (!t.name && !t.email) continue;
        let staffSnap;
        if (t.email) {
             staffSnap = await admin.firestore().collection("staff_applications").where("email", "==", t.email).get();
        } else if (t.name) {
             staffSnap = await admin.firestore().collection("staff_applications").get();
        }

        if (!staffSnap || staffSnap.empty) continue;

        staffSnap.forEach(doc => {
            const staffData = doc.data();
            const nameKey = Object.keys(staffData.details || {}).find(k => k.toLowerCase().includes('name'));
            const staffFullName = nameKey ? staffData.details[nameKey] : (staffData.name || "");
            
            if (
                (t.email && staffData.email === t.email) ||
                (t.name && staffFullName.toLowerCase() === t.name.toLowerCase())
            ) {
                (Array.isArray(staffData.fcmTokens) ? staffData.fcmTokens : []).concat(staffData.fcmToken ? [staffData.fcmToken] : [])
                    .forEach(token => { if (token && !tokens.includes(token)) tokens.push(token); });
            }
        });
    }

    if (tokens.length === 0) return null;

    const message = {
        notification: {
            title: "🚨 Timetable Updated!",
            body: "The Admin has modified your upcoming schedule. Please tap to view your updated duties."
        },
        webpush: {
            headers: { Urgency: "high" },
            notification: { requireInteraction: true, vibrate: [300, 100, 300, 100, 300, 100, 500] },
            fcmOptions: { link: "https://minervaacademy.web.app/teacher-portal.html" }
        },
        tokens: tokens
    };

    try {
        await admin.messaging().sendEachForMulticast(message);
    } catch (error) {
        console.error("[Instant Alerts] Error sending multicast:", error);
    }
    return null;
});

// =======================================================
// --- PDF & HTML GENERATOR UTILITIES ---
// =======================================================
async function loadPdfBytes(pdfUrl) {
    if (pdfUrl.includes("firebasestorage.googleapis.com")) {
        try {
            const match = pdfUrl.match(/\/o\/(.*?)\?/);
            if (match && match[1]) {
                const filePath = decodeURIComponent(match[1]);
                const [buffer] = await admin.storage().bucket().file(filePath).download();
                return buffer;
            }
        } catch (e) {
            console.warn("[PDF Engine] Admin SDK direct download failed:", e.message);
        }
    }

    for (let i = 0; i < 3; i++) {
        try {
            const res = await fetch(pdfUrl);
            if (res.ok) {
                const arrayBuf = await res.arrayBuffer();
                return Buffer.from(arrayBuf);
            }
        } catch (e) {
            if (i === 2) throw e;
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
    }
    throw new Error(`Failed to download PDF from URL: ${pdfUrl}`);
}

// part: undefined (everything: normal papers + optional papers), 'normal' (only the section's normal
// papers) or 'optional' (only the optional papers). Optional paper = another paper of the same subject
// for the students listed on an admin_paper_groups doc with isOptionalPaper (admin-exam → Optional paper).
// Returns { bytes, optionalSeats, missingOptional[] } (bytes null when nothing to print).
// opts.mode (question papers only):
//   'copies'    (default) every student's copy, stamped CLASS · SEC · COPY n/N (copy number inside the room for that
//               class + section + paper) and the room. NO name, roll number or seat on a question paper.
//               opts.order 'group': copies grouped class by class, section by section; else seat order (row-wise files).
//   'photocopy' ONE clean copy of every different paper of the room, each after a cover page with the exact number
//               of copies to make (per class + section, and the total)
//   'counts'    no PDF: { plan } = the same papers and counts as 'copies' would print (Manage Uploads counter)
//               + opts.seats: { seats[] } one line per seat (seat, roll, name, class, paper, series, problem) = the
//               check list shown before printing papers with names
// opts.names (with 'copies'): every copy carries SEAT · ROLL, the student's NAME, CLASS · SEC · ROOM and the paper,
//               always in seat order (whole room or one row at a time), so each copy is put on its own desk
// RANDOM FIRST SERIES: from this exam date on, the first desk of a room does not always get Series A. Each room of each
// date starts at a hidden series (A, B, C or D), so a student who sees the seating plan cannot work out who gets which
// series. Worked out from a secret kept only on the server (it_security_secret/series_salt: no app or page can read it),
// so every print and every recount gives the same answer. Dates before this keep the old start (A), so papers already
// printed stay right.
const SERIES_RANDOM_FROM = "2026-12-25";
let seriesSaltP = null;
function seriesSalt() {
    if (!seriesSaltP) seriesSaltP = (async () => {
        const ref = admin.firestore().collection("it_security_secret").doc("series_salt");
        let d = await ref.get();
        if (!d.exists) {
            try { await ref.create({ salt: require("crypto").randomBytes(24).toString("hex"), createdAt: Date.now() }); } catch (e) { /* made by another run at the same moment */ }
            d = await ref.get();
        }
        const s = d.exists ? String(d.data().salt || "") : "";
        if (!s) throw new Error("no series salt");
        return s;
    })().catch(e => { seriesSaltP = null; throw e; });
    return seriesSaltP;
}
// 0–3: how far the room's first series is moved on (0 = Series A first, as before)
async function seriesStartShift(center, date, roomName) {
    if (!(String(date) >= SERIES_RANDOM_FROM)) return 0;
    const room = String(roomName || "").split(" [")[0].toUpperCase().replace(/[^A-Z0-9]/g, "");
    const h = require("crypto").createHash("sha256").update(`${await seriesSalt()}|${String(center).toUpperCase()}|${date}|${room}`).digest();
    return h.readUInt32BE(0) % 12;      // 12: the same even spread for 2, 3 or 4 series
}
// how many series a date uses (1–4), from exam_settings/series_use; 4 when not set
async function seriesUseOf(date) {
    try {
        const d = await admin.firestore().collection('exam_settings').doc('series_use').get();
        const n = d.exists ? parseInt((d.data().dates || {})[date], 10) : 0;
        return n >= 1 && n <= 4 ? n : 4;
    } catch (e) { console.warn('series use not read', e.message); return 4; }
}
async function compileSingleRoomPackage(center, date, roomName, allocations, docType = 'qp', part, opts = {}) {
    // SERIES COME FROM THE SEATING PLAN (series-seating.js): exam_series_seats holds every student's series, worked out
    // from the seat order and saved beside the seating (frozen at the lock). Printing only READS it and saves nothing, so
    // every print (reprint, single seat) gives the same series and OMR checking (blank series box) finds it.
    // opts.fresh: ignore the saved series (series-seating.js working them out again); opts.seriesOnly: return them, no PDF.
    const fixedSeries = {};
    if (docType === 'qp' && !opts.fresh) {
        try {
            const fs = await admin.firestore().collection('exam_series_seats').where('date', '==', date).get();
            fs.forEach(d => { const x = d.data(); if (String(x.center || '').toUpperCase() === String(center).toUpperCase()) Object.assign(fixedSeries, x.seats || {}); });
        } catch (e) { console.warn('fixed series not read', e.message); }
    }
    const mode = docType === 'omr' ? 'seat' : (opts.mode || 'copies');
    if (!allocations || Object.keys(allocations).length === 0) return false;
    // series used on this date (exam_settings/series_use { dates: { date: 3 } }, set on the seating page): A–C = Series D
    // is never given, even when its PDFs are uploaded. Not set = every uploaded series.
    const serMax = await seriesUseOf(date);
    const serOk = (s) => 'ABCD'.indexOf(String(s).slice(-1)) < serMax;

    const norm = (str) => String(str || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

    let roomOccupants = [];
    const prefixes = (opts.roomNames && opts.roomNames.length ? opts.roomNames : [roomName]).map(n => `${n}-`.toUpperCase());
    Object.keys(allocations).forEach(seatId => {
        if (prefixes.some(p => seatId.toUpperCase().startsWith(p))) {
            roomOccupants.push({ seatId, student: allocations[seatId] });
        }
    });

    if (roomOccupants.length === 0) return false;
    if (opts.roomNames && opts.roomNames.length) {        // combined shifts: seat order across the shifts (row, then seat)
        const rs = (id) => { const m = /-R(\d+)-S(\d+)$/i.exec(id); return m ? [+m[1], +m[2]] : [9999, 9999]; };
        roomOccupants.sort((a, b) => { const x = rs(a.seatId), y = rs(b.seatId); return x[0] - y[0] || x[1] - y[1] || a.seatId.localeCompare(b.seatId); });
    } else roomOccupants.sort((a, b) => a.seatId.localeCompare(b.seatId, undefined, { numeric: true }));

    const prefix = center === "DHARAMSHALA" ? "dharamshala_" : "";
    
    let permanentOmrs = {};
    if (docType === 'omr') {
        const omrSnap = await admin.firestore().collection(`${prefix}section_omr_templates`).get();
        omrSnap.forEach(doc => {
            const data = doc.data();
            if (data.className && data.section && data.url) {
                const secKey = `${norm(data.className)}${norm(data.section)}`;
                permanentOmrs[secKey] = data.url;
            }
        });
    }

   const [qpSnap, pgSnap] = opts.pre ? [opts.pre.qp, opts.pre.pg] : await Promise.all([
        admin.firestore().collection(`${prefix}question_papers`).where("date", "==", date).get(),
        admin.firestore().collection("admin_paper_groups").where("date", "==", date).get().catch(() => ({ docs: [] }))
    ]);

    // optional papers of this date: who writes them, and their own uploads (never mixed with the normal paper)
    const digitsOnly = (x) => String(x || "").replace(/[^0-9]/g, "");
    const optGroups = pgSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(g => !g.superseded).filter(g => g.isOptionalPaper);
    const optByCode = {};
    optGroups.forEach(g => { optByCode[norm(g.combinedCode)] = g; g._papers = {}; g._layout = null; });
    const optionalFor = (stu) => optGroups.find(g =>
        (g.sectionKeys || []).some(k => { const p = String(k).split('|'); return norm(p[0]) === norm(center) && norm(p[1]) === norm(stu.className) && norm(p[2]) === norm(stu.section); }) &&
        ((stu.id && (g.onlyStudentIds || []).includes(stu.id)) || (g.onlyRolls || []).map(r => String(r).toUpperCase()).includes(`${String(center).toUpperCase()}|${digitsOnly(stu.rollNo)}`)));
    let optionalSeats = 0;
    const missingOptional = new Set();

    // ONLINE papers (paper group mode / subject mode "Online", same rule as the seating page): those students write on a
    // computer. Their series is always Series A and is left out of the neighbour rotation (no paper on that desk); a
    // backup copy printed for one of them carries no series letter. Room prints leave them out (the page sends skipSeatIds).
    const onlineSub = {};          // 'CLASS|SEC' -> { SUBJECT: true/false }
    pgSnap.docs.forEach(d => {
        const g = d.data() || {};
        if (g.superseded || g.optionalSubject || g.isExtra || g.isOptionalPaper) return;
        (g.sectionKeys || []).forEach(k => {
            const p = String(k).split('|'); if (p.length < 3 || norm(p[0]) !== norm(center)) return;
            const m = onlineSub[norm(p[1]) + '|' + norm(p[2])] || (onlineSub[norm(p[1]) + '|' + norm(p[2])] = {});
            (g.subjects || []).forEach(s => { m[norm(s)] = ((g.subExams && g.subExams[s] && g.subExams[s].mode) || g.mode || 'Offline') === 'Online'; });
        });
    });
    // the exam staging (Exam Manager) decides Online / Offline for a staged section (same as the seating page)
    const stagedOnline = {};       // 'CLASS|SEC' -> true / false (main paper)
    try {
        const sched = opts.pre && opts.pre.sched ? opts.pre.sched : await admin.firestore().collection(`${prefix}exam_schedules`).where("date", "==", date).get();
        sched.docs.forEach(d => {
            const x = d.data() || {}; if (x.isLegacyImport) return;
            const on = /^online$/i.test(String(x.mode || '').trim());
            const add = (c, s) => { if (norm(c) && norm(s)) stagedOnline[norm(c) + '|' + norm(s)] = on; };
            if (x.targets && x.targets.length) x.targets.forEach(t => (t.sections || []).forEach(s => add(t.className, typeof s === 'object' ? s.section : s)));
            else add(x.className, x.section);
        });
    } catch (e) { console.warn('[room print] staging modes', e.message); }
    const isOnlineSeat = (stu, subKey) => {
        const st = stagedOnline[norm(stu.className) + '|' + norm(stu.section)];
        if (st !== undefined) return st;
        const m = onlineSub[norm(stu.className) + '|' + norm(stu.section)]; if (!m) return false;
        const v = Object.values(m); if (!v.length) return false;
        const s = m[norm(subKey)];
        return s !== undefined ? s : v.every(Boolean);
    };

    // optional-subject papers (IT / P.ED ...): only students with that optional subject write them, on top of the common paper
    const osGroups = pgSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(g => !g.superseded).filter(g => g.optionalSubject && !g.isExtra);
    const osByCode = {}, osById = {};
    osGroups.forEach(g => { if (g.combinedCode) osByCode[norm(g.combinedCode)] = g; osById[g.id] = g; g._papers = {}; g._layout = null; });
    const optSubMatch = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
    const optSubjectFor = (stu) => osGroups.find(g =>
        (g.sectionKeys || []).some(k => { const p = String(k).split('|'); return norm(p[0]) === norm(center) && norm(p[1]) === norm(stu.className) && norm(p[2]) === norm(stu.section); }) &&
        optSubMatch(g.optionalSubject, stu.optionalSubject));
    let optSubTasks = [];
    // a full optional paper (e.g. PCM + P.ED): the main paper of a section skips that optional subject -> the
    // optional-subject paper REPLACES the main paper there. OPTIONAL PAPER is not OPTIONAL SUBJECT: only students
    // ticked in Students Manager (students.optionalPaper === true) with that optional subject write it; everyone
    // else (whatever their optional subject) writes the NORMAL main paper. Same rule as optional-paper-rule.js
    // (browser pages) — change both together.
    const mainGroups = pgSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(g => !g.superseded)
        .filter(g => !g.optionalSubject && !g.isExtra && !g.isOptionalPaper && ((g.skipOptional || []).length || Object.keys(g.skipBySection || {}).length));
    const keyN = (k) => String(k || "").split("|").map(norm).join("|");
    // skips per section (skipBySection); old records: skipOptional for all their sections
    const skipsAt = (m, k) => {
        const by = m.skipBySection || {};
        if (!Object.keys(by).length) return m.skipOptional || [];
        const hit = Object.keys(by).find(x => keyN(x) === keyN(k));
        return hit ? (by[hit] || []) : [];
    };
    osGroups.forEach(g => {
        // a FULL optional paper (subjects besides its optional subject, e.g. PCB + P.ED) replaces the main paper in all
        // its sections even when the main paper has no skip set (optional-paper-rule.js isFull: keep the two the same)
        const full = (g.subjects || []).some(s => !optSubMatch(s, g.optionalSubject));
        g._replacesKeys = new Set((g.sectionKeys || []).filter(k => full || mainGroups.some(m => (m.sectionKeys || []).some(mk => keyN(mk) === keyN(k) && skipsAt(m, mk).some(o => optSubMatch(o, g.optionalSubject))))).map(keyN));
        g._replaces = g._replacesKeys.size > 0;
    });
    const seatSecKey = (stu) => `${norm(center)}|${norm(stu.className)}|${norm(stu.section)}`;
    const replacesFor = (g, stu) => !!g && !!g._replacesKeys && g._replacesKeys.has(seatSecKey(stu));
    // Students Manager tick, read live ONLY for seats whose optional subject has a replacing paper here
    // (seat allocations do not carry it reliably). Not readable -> the NORMAL paper + a note (counts only).
    const tickById = {};
    let tickUnread = 0;
    if (docType === 'qp' && part !== 'optional') {
        const need = [...new Set(roomOccupants.map(o => o.student)
            .filter(st => st && st.className && st.section && st.id && !optionalFor(st))
            .filter(st => replacesFor(optSubjectFor(st), st)).map(st => String(st.id)))];
        if (need.length) {
            try {
                const col = admin.firestore().collection(`${prefix}students`);
                const docs = await admin.firestore().getAll(...need.map(id => col.doc(id)));
                docs.forEach(d => { if (d.exists) tickById[d.id] = tickedOn(d.data() || {}, date); });     // the tick in force on this date
            } catch (e) {
                console.warn(`[optional paper] Students Manager tick not read for ${need.length} seat(s): ${e.message}`);
            }
        }
    }
    // the tick has a w.e.f. date: same rule as optional-paper-rule.js tickedOn (keep the two the same)
    function tickedOn(stu, d) {
        const day = (x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));
        const ist = (ms) => new Date(Number(ms) + 5.5 * 3600000).toISOString().slice(0, 10);
        let log = Array.isArray(stu.optionalPaperLog) ? stu.optionalPaperLog.filter(e => e && day(e.from)) : [];
        if (!log.length && stu.optionalPaper === true) log = [{ from: stu.optionalPaperAt ? ist(stu.optionalPaperAt) : '2000-01-01', on: true, at: 0 }];
        const past = log.filter(e => e.from <= d).sort((a, b) => a.from.localeCompare(b.from) || ((a.at || 0) - (b.at || 0)));
        return past.length ? past[past.length - 1].on === true : false;
    }
    const writesFullOptional = (stu) => {
        if (stu.id && tickById[String(stu.id)] !== undefined) return tickById[String(stu.id)];
        tickUnread++;
        return false;
    };

    let papersBySection = {}; 
    const subjectNameOf = {};                       // normalised subject key -> the subject as written (for the stamps)
    let layoutBySection = {};

    // two uploads for the same paper + series: the NEWEST is printed (Dec 2026: before, whichever doc was read last
    // won, while the seating page showed the newest; the screen and the print could disagree)
    const newer = (prev, qp) => !prev || (Number(qp.uploadedAt) || 0) >= (prev.at || 0);
    qpSnap.forEach(doc => {
        const qp = doc.data();
        if (!qp.className || !qp.section) return;
        if (!qp.url && !qp.omrUrl) return;        // a deleted / file-less upload is never printed
        const og = qp.sharedGroupCode && optByCode[norm(qp.sharedGroupCode)];
        if (og) {                                   // an optional paper's own upload
            const series = seriesKeyOf(qp.series);
            if (!newer(og._papers[series], qp)) return;
            og._papers[series] = { qp: qp.url, at: Number(qp.uploadedAt) || 0 };
            if (qp.layout) og._layout = qp.layout;
            return;
        }
        const os = osById[qp.paperGroupId] || (qp.sharedGroupCode && osByCode[norm(qp.sharedGroupCode)]);
        if (os) {                                   // an optional subject's own upload: never replaces the common paper
            const series = seriesKeyOf(qp.series);
            if (!newer(os._papers[series], qp)) return;
            os._papers[series] = { qp: qp.url, at: Number(qp.uploadedAt) || 0 };
            if (qp.layout) os._layout = qp.layout;
            return;
        }

        const secKey = `${norm(qp.className)}${norm(qp.section)}`;
        const subKey = norm(qp.subject || "FULL PAPER");
        subjectNameOf[subKey] = String(qp.subject || "FULL PAPER").toUpperCase().trim();

        if (!papersBySection[secKey]) papersBySection[secKey] = {};
        if (!papersBySection[secKey][subKey]) papersBySection[secKey][subKey] = {};
        
        const series = seriesKeyOf(qp.series);
        if (!newer(papersBySection[secKey][subKey][series], qp)) return;   // an older upload of the same paper
        if (qp.layout) {
            if (!layoutBySection[secKey]) layoutBySection[secKey] = {};
            layoutBySection[secKey][subKey] = qp.layout;
        }
        papersBySection[secKey][subKey][series] = {
            qp: qp.url,
            omr: permanentOmrs[secKey] || qp.omrUrl,
            at: Number(qp.uploadedAt) || 0
        };
    });

    if (docType === 'omr') {
        Object.keys(permanentOmrs).forEach(secKey => {
            if (!papersBySection[secKey]) papersBySection[secKey] = { "FULL PAPER": {} };
            Object.keys(papersBySection[secKey]).forEach(subKey => {
                if (!papersBySection[secKey][subKey]["SERIES A"]) {
                    papersBySection[secKey][subKey]["SERIES A"] = { omr: permanentOmrs[secKey] };
                }
            });
        });
    }

    const mergedPdf = await PDFDocument.create();
    const pageMap = [];
    const font = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
    const availableSeries = ["SERIES A", "SERIES B", "SERIES C", "SERIES D"];

    let pdfBytesCache = {};

    // Each paper is put into the room PDF ONCE and every student's copy points to it
    // (instead of a full copy of the paper per student), so a 48-student room is about the
    // size of one paper and prints/spools fast. Unusual papers (rotated or offset pages)
    // fall back to the old full copy.
    const paperCache = {};
    // every student's paper must start on a NEW sheet when printed on both sides: a paper with an odd
    // page count (old uploads) gets one blank page at the end. OMR sheets are printed one-sided: not padded.
    async function addPaperCopy(pdfUrl) {
        const pages = await addPaperCopyRaw(pdfUrl);
        if (docType !== 'omr' && pages.length % 2) {
            const last = pages[pages.length - 1], { width, height } = last.getSize();
            const blank = mergedPdf.addPage([width, height]);
            blank.drawRectangle({ x: 0, y: 0, width: 1, height: 1, color: rgb(1, 1, 1) });   // keeps the page valid for later merging
            if (last.getRotation().angle) blank.setRotation(last.getRotation());
            pages.push(blank);
        }
        return pages;
    }
    async function addPaperCopyRaw(pdfUrl) {
        if (!paperCache[pdfUrl]) {
            if (!pdfBytesCache[pdfUrl]) pdfBytesCache[pdfUrl] = await loadPdfBytes(pdfUrl);
            const src = await PDFDocument.load(pdfBytesCache[pdfUrl]);
            const pages = src.getPages();
            const plain = pages.every(pg => { const mb = pg.getMediaBox(), cb = pg.getCropBox(); return mb.x === 0 && mb.y === 0 && cb.x === mb.x && cb.y === mb.y && cb.width === mb.width && cb.height === mb.height; });
            let embedded = null;
            if (plain) { try { embedded = await mergedPdf.embedPdf(src, src.getPageIndices()); } catch (e) { embedded = null; } }
            paperCache[pdfUrl] = { src, embedded, sizes: pages.map(pg => pg.getSize()), rot: pages.map(pg => pg.getRotation().angle || 0) };
        }
        const P = paperCache[pdfUrl];
        if (!P.embedded) return (await mergedPdf.copyPages(P.src, P.src.getPageIndices())).map(pg => mergedPdf.addPage(pg));
        return P.embedded.map((emb, i) => {
            const pg = mergedPdf.addPage([P.sizes[i].width, P.sizes[i].height]);
            pg.drawPage(emb, { x: 0, y: 0, width: P.sizes[i].width, height: P.sizes[i].height });
            if (P.rot[i]) pg.setRotation(require("pdf-lib").degrees(P.rot[i]));
            return pg;
        });
    }

    let seatSpecificTasks = [];
    let bulkSplitCounts = {};
    let curSeat = null; const halfSeat = {}, halfUrl = {};
    const bulkAdd = (k, stu) => { const b = bulkSplitCounts[k]; b.count++; if (curSeat) { halfSeat[curSeat] = b.matchedSubKey; halfUrl[curSeat] = k; } const sk = `${stu.className}|${stu.section}`; b.bySec = b.bySec || {}; b.bySec[sk] = (b.bySec[sk] || 0) + 1; };
    let subjectCounters = {};
    // random first series of this room (from 2027): the same for every print of the room
    let startShift = 0;
    try { startShift = await seriesStartShift(center, date, roomName); }
    catch (e) { console.error("[series] random start not read", e.message); throw new Error("Could not work out the series of this room. Try again in a minute."); }
    let missingOmrSections = new Set();
    // Series per seat (Dec 2026): never the same series as a student of the SAME paper (tk) sitting right in
    // front (row-1, same seat no.) or right on the left (same row, seat-1). Seats are walked row by row, so the
    // student behind / on the right checks against this one in turn. The A, B, C… rotation is kept where it
    // already differs; otherwise the next series in the rotation that differs is taken.
    const seatSer = {};
    const posOf = (id) => { const m = /-R(\d+)-S(\d+)$/i.exec(id || ''); return m ? [+m[1], +m[2]] : null; };
    const pickSeries = (tk, list, seatId, fixed) => {
        if (subjectCounters[tk] === undefined) subjectCounters[tk] = startShift;
        const n = list.length, pos = posOf(seatId);
        let ser;
        if (fixed && list.includes(fixed)) ser = fixed;
        else {
            const near = pos ? [seatSer[`${tk}|${pos[0] - 1}|${pos[1]}`], seatSer[`${tk}|${pos[0]}|${pos[1] - 1}`]] : [];
            const start = subjectCounters[tk] % n;
            ser = list[start];
            for (let k = 0; k < n; k++) { const c = list[(start + k) % n]; if (!near.includes(c)) { ser = c; subjectCounters[tk] = start + k; break; } }
        }
        subjectCounters[tk]++;
        if (pos) seatSer[`${tk}|${pos[0]}|${pos[1]}`] = ser;
        return ser;
    };

    // PASS 1: Map Subjects, Validate OMR Availability, and Build Processing Tasks
    for (let i = 0; i < roomOccupants.length; i++) {
        const { seatId, student } = roomOccupants[i];
        curSeat = seatId;
        if (!student || !student.className || !student.section) continue;

        const secKey = `${norm(student.className)}${norm(student.section)}`;
        const studentOpt = norm(student.optionalSubject || "");

        // OPTIONAL PAPER: this student writes another paper of the same subject today
        const og = optionalFor(student);
        if (og) {
            optionalSeats++;
            if (docType === 'omr' || part === 'normal') continue;          // OMR sheets come from the answer key (seating page); 'normal' part leaves them out
            const optPapers = og._papers;
            const optSeries = Object.keys(optPapers).sort();
            if (!optSeries.length) { missingOptional.add(`${student.name || ''} (${student.rollNo || seatId}) — ${(og.subjects || []).join(', ')} optional paper not uploaded`); continue; }
            const optLayout = og._layout || 'A4_STANDARD';
            const trackerKey = 'OPT|' + og.id;
            const assignedSeries = pickSeries(trackerKey, optSeries, seatId);
            const subLabel = `${(og.subjects || [])[0] || ''} · OPTIONAL PAPER`;
            if (optLayout === 'A4_HALF_SPLIT') {
                const bufferKey = optPapers[assignedSeries].qp;
                if (!bulkSplitCounts[bufferKey]) bulkSplitCounts[bufferKey] = { pdfUrl: bufferKey, layout: optLayout, count: 0, matchedSubKey: subLabel };
                bulkAdd(bufferKey, student);
            } else {
                seatSpecificTasks.push({ seatId, student, assignedSeries, pdfUrl: optPapers[assignedSeries].qp, layout: optLayout, matchedSubKey: subLabel });
            }
            continue;
        }
        if (part === 'optional') continue;                                  // 'optional' part: only the optional papers

        // the student's optional-subject paper (printed right after their common paper)
        let osg = docType === 'qp' ? optSubjectFor(student) : null;
        if (osg && replacesFor(osg, student) && !writesFullOptional(student)) osg = null;   // not ticked: the NORMAL main paper only
        if (osg && replacesFor(osg, student)) {      // ticked + optional subject: writes only the full optional paper
            const osSeries = Object.keys(osg._papers).sort();
            if (!osSeries.length) { missingOptional.add(`${student.name || ''} (${student.rollNo || seatId}) — ${osg.optionalSubject} students' optional paper not uploaded`); continue; }
            const osLayout = osg._layout || 'A4_STANDARD';
            const tk = 'OPTSUB|' + osg.id;
            const ser = pickSeries(tk, osSeries, seatId);
            const lbl = String(osg.optionalSubject || '').toUpperCase() + ' · OPTIONAL PAPER';
            if (osLayout === 'A4_HALF_SPLIT') {
                const bk = osg._papers[ser].qp;
                if (!bulkSplitCounts[bk]) bulkSplitCounts[bk] = { pdfUrl: bk, layout: osLayout, count: 0, matchedSubKey: lbl };
                bulkAdd(bk, student);
            } else seatSpecificTasks.push({ seatId, student, assignedSeries: ser, pdfUrl: osg._papers[ser].qp, layout: osLayout, matchedSubKey: lbl });
            continue;
        }
        if (osg) {
            const osSeries = Object.keys(osg._papers).sort();
            if (osSeries.length) {
                const osLayout = osg._layout || 'A4_STANDARD';
                const tk = 'OPTSUB|' + osg.id;
                const ser = pickSeries(tk, osSeries, seatId);
                const lbl = String(osg.optionalSubject || '').toUpperCase();
                if (osLayout === 'A4_HALF_SPLIT') {
                    const bk = osg._papers[ser].qp;
                    if (!bulkSplitCounts[bk]) bulkSplitCounts[bk] = { pdfUrl: bk, layout: osLayout, count: 0, matchedSubKey: lbl };
                    bulkAdd(bk, student);
                } else optSubTasks.push({ seatId, student, assignedSeries: ser, pdfUrl: osg._papers[ser].qp, layout: osLayout, matchedSubKey: lbl });
            }
        }

        const availableSubjects = papersBySection[secKey] ? Object.keys(papersBySection[secKey]) : [];
        let matchedSubKey = null;

        // Pure Database-Driven Optional Subject Matching
        if (availableSubjects.length === 1) {
            matchedSubKey = availableSubjects[0];
        } else if (availableSubjects.length > 1) {
            if (studentOpt) {
                matchedSubKey = availableSubjects.find(sub => {
                    const subNorm = String(sub).toUpperCase().trim();
                    return subNorm === studentOpt || subNorm.includes(studentOpt) || studentOpt.includes(subNorm);
                });
            }
            if (!matchedSubKey) {
                matchedSubKey = availableSubjects.find(sub => sub === "FULL PAPER" || sub === "UNMAPPED EXAM") || availableSubjects[0];
            }
        }

        const sectionPapers = matchedSubKey ? papersBySection[secKey][matchedSubKey] : {};
        let roomSeriesList = (Object.keys(sectionPapers).length > 0 ? Object.keys(sectionPapers).sort() : availableSeries).filter(serOk);
        if (!roomSeriesList.length) roomSeriesList = ["SERIES A"];
        
        // FIX: Force OMRs to always remain standard A4, regardless of the Question Paper layout
        const layout = docType === 'omr' ? 'A4_STANDARD' : ((layoutBySection[secKey] && layoutBySection[secKey][matchedSubKey]) ? layoutBySection[secKey][matchedSubKey] : 'A4_STANDARD');
        
        const basePaperLinks = sectionPapers["SERIES A"] || Object.values(sectionPapers)[0] || {};
        const basePdfUrl = docType === 'omr' ? basePaperLinks.omr : basePaperLinks.qp;

        if (docType === 'omr' && !basePdfUrl) {
            const subLabel = matchedSubKey ? ` (${matchedSubKey})` : "";
            missingOmrSections.add(`Class ${student.className} - Sec ${student.section}${subLabel}`);
            continue;
        }
        if (!basePdfUrl) continue; 

        if (layout === 'A4_HALF_SPLIT' && docType !== 'omr') {
            // BULK COUNTING MODE FOR SPLIT PDFS (No personalized seats)
            const bufferKey = basePdfUrl;
            if (!bulkSplitCounts[bufferKey]) {
                bulkSplitCounts[bufferKey] = { pdfUrl: basePdfUrl, layout, count: 0, matchedSubKey };
            }
            bulkAdd(bufferKey, student);

        } else {
            // SEAT SPECIFIC MODE (Standard, Booklet, and all OMRs)
            // Track by basePdfUrl so combined sections sharing the same paper alternate series correctly
            const trackerKey = basePdfUrl;
            const fixed = student.id && fixedSeries[student.id] ? "SERIES " + fixedSeries[student.id] : "";
            const online = isOnlineSeat(student, matchedSubKey);
            const assignedSeries = online ? (roomSeriesList.includes("SERIES A") ? "SERIES A" : roomSeriesList[0]) : pickSeries(trackerKey, roomSeriesList, seatId, fixed);
            
            const paperLinks = sectionPapers[assignedSeries] || sectionPapers["SERIES A"] || Object.values(sectionPapers)[0] || {};
            const pdfUrl = docType === 'omr' ? paperLinks.omr : paperLinks.qp;

            if (docType === 'omr' && !pdfUrl) {
                const subLabel = matchedSubKey ? ` (${matchedSubKey})` : ` (${assignedSeries})`;
                missingOmrSections.add(`Class ${student.className} - Sec ${student.section}${subLabel}`);
                continue;
            }
            if (!pdfUrl) continue; 
            
            seatSpecificTasks.push({ seatId, student, assignedSeries, pdfUrl, layout, matchedSubKey, main: true, multi: !online && roomSeriesList.length > 1, ...(online ? { online: true } : {}) });
        }
    }

    if (opts.seriesOnly) {                       // series-seating.js: every student's main-paper series, nothing printed
        const out = {};
        seatSpecificTasks.filter(t => t.main && t.student && t.student.id).forEach(t => { const m = String(t.assignedSeries || '').toUpperCase().match(/^(?:SERIES|SET)?\s*([A-D])$/); out[t.student.id] = m ? m[1] : 'A'; });
        return { series: out };
    }
    if (optSubTasks.length) {                    // each seat: common paper, then its optional-subject paper
        const merged = [];
        seatSpecificTasks.forEach(t => {
            merged.push(t);
            optSubTasks.filter(o => o.seatId === t.seatId && !o._done).forEach(o => { o._done = true; merged.push(o); });
        });
        optSubTasks.filter(o => !o._done).forEach(o => merged.push(o));
        seatSpecificTasks = merged;
    }

    // the copy plan: every different paper of the room, how many copies per class + section (exact, no spares)
    const cleanLabel = (l) => { const t = subjectNameOf[l] || String(l || ""); return (t && !["FULL PAPER", "FULLPAPER", "UNMAPPED EXAM", "UNMAPPEDEXAM"].includes(t)) ? t : ""; };
    const sortSec = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
    const planMap = new Map();
    seatSpecificTasks.forEach(t => {
        const k = t.pdfUrl;
        if (!planMap.has(k)) planMap.set(k, { pdfUrl: k, label: cleanLabel(t.matchedSubKey), series: t.assignedSeries || "", layout: t.layout, half: false, bySec: {}, students: 0, copies: 0 });
        const e = planMap.get(k), sk = `${t.student.className}|${t.student.section}`;
        e.bySec[sk] = (e.bySec[sk] || 0) + 1; e.students++; e.copies++;
    });
    Object.values(bulkSplitCounts).forEach(b => {
        // one printed copy = two half sheets = two students
        planMap.set(b.pdfUrl, { pdfUrl: b.pdfUrl, label: cleanLabel(b.matchedSubKey), series: "", layout: b.layout, half: true, bySec: { ...(b.bySec || {}) }, students: b.count, copies: Math.ceil(b.count / 2) });
    });
    const plan = [...planMap.values()];
    plan.forEach(e => { e.sections = Object.keys(e.bySec).sort(sortSec).map(k => { const [c, sc] = k.split("|"); return { className: c, section: sc, students: e.bySec[k] }; }); delete e.bySec; });
    const firstSec = (e) => e.sections[0] ? `${e.sections[0].className}|${e.sections[0].section}` : "";
    plan.sort((a, b) => sortSec(firstSec(a), firstSec(b)) || a.label.localeCompare(b.label) || a.series.localeCompare(b.series));
    const notesOut = () => { const n = []; if (tickUnread) n.push(`${tickUnread} student(s) with a full optional paper subject: the Students Manager "Optional paper" tick could not be read, so they got the NORMAL paper. Check them.`); return n; };
    let seatsOut;
    if (opts.seats || opts.names) {              // check list before printing with names: one line per seat
        const sm = (x) => { const m = /-R(\d+)-S(\d+)$/i.exec(x || ''); return m ? { row: +m[1], seat: +m[2] } : { row: 0, seat: 0 }; };
        seatsOut = roomOccupants.map(({ seatId, student }) => {
            const st = student || {}, pos = sm(seatId);
            const mine = seatSpecificTasks.filter(t => t.seatId === seatId);
            const papers = mine.map(t => [cleanLabel(t.matchedSubKey), t.assignedSeries && (t.multi || t.assignedSeries !== 'SERIES A') ? t.assignedSeries : ''].filter(Boolean).join(' · ') || 'Paper');
            const problems = [], warnings = [];       // problems stop the print with names; warnings do not
            if (!st.className || !st.section) problems.push('No class / section on this seat');
            else if (!mine.length && !(seatId in halfSeat)) problems.push('NO PAPER uploaded for this student');
            if (seatId in halfSeat) { papers.push((cleanLabel(halfSeat[seatId]) || 'Paper') + ' (half sheet)'); warnings.push('Half-sheet paper: shared copy, the name is not printed'); }
            const nm = String(st.name || '');
            [...missingOptional].forEach(m => { if (nm && m.startsWith(nm + ' (')) problems.push('Optional paper not uploaded'); });
            return { seatId, row: pos.row, seat: pos.seat, name: nm, rollNo: st.rollNo || '', className: st.className || '', section: st.section || '', papers, problems, warnings };
        });
        // papers with names: never print a room where any student has a paper missing
        const missing = seatsOut.filter(x => x.problems.length);
        if (opts.names && mode === 'copies' && missing.length) throw new Error(`Cannot print papers with names: ${missing.length} student(s) in this room have a paper missing (${missing.slice(0, 5).map(x => `${x.seatId.split('-').slice(-2).join(' ')} ${x.name}: ${x.problems.join(', ')}`).join('; ')}${missing.length > 5 ? ' …' : ''}). Upload the missing paper(s) first.`);
    }
    // opts.audit (exam-audit.js, the "Check this date" bot): which file and series every seat gets, nothing printed
    const auditOut = opts.audit ? { tasks: seatSpecificTasks.map(t => ({ seatId: t.seatId, studentId: (t.student && t.student.id) || '', series: t.assignedSeries || '', pdfUrl: t.pdfUrl,
        label: t.matchedSubKey || '', kind: t.main ? 'main' : (/OPTIONAL PAPER$/.test(String(t.matchedSubKey || '')) ? 'optional' : 'optsub'), online: !!t.online, multi: !!t.multi }))
        .concat(Object.keys(halfUrl).map(id => ({ seatId: id, studentId: '', series: '', pdfUrl: halfUrl[id], label: halfSeat[id] || '', kind: 'half', online: false, multi: false }))) } : undefined;
    if (mode === 'counts') return { bytes: null, plan, optionalSeats, missingOptional: Array.from(missingOptional), notes: notesOut(), seats: seatsOut, audit: auditOut };

    if (docType === 'omr' && missingOmrSections.size > 0) {
        const missingList = Array.from(missingOmrSections).join(", ");
        throw new Error(`OMR not available for section(s): ${missingList}`);
    }

    if (mode === 'photocopy') {
        const reg = await mergedPdf.embedFont(StandardFonts.Helvetica);
        const ink = rgb(0, 0, 0), grey = rgb(0.4, 0.4, 0.4);
        for (const e of plan) {
            if (!pdfBytesCache[e.pdfUrl]) pdfBytesCache[e.pdfUrl] = await loadPdfBytes(e.pdfUrl);
            const first = (await PDFDocument.load(pdfBytesCache[e.pdfUrl])).getPages()[0];
            const { width, height } = first ? first.getSize() : { width: 595.28, height: 841.89 };
            const w = width > height ? width / 2 : width;          // A3 booklet sheet: write on its left half
            const fromPage = mergedPdf.getPageCount();
            const cover = mergedPdf.addPage([width, height]);
            let y = height - 70;
            const line = (t, size, f, c) => { cover.drawText(String(t), { x: 50, y, size, font: f || font, color: c || ink }); y -= size + 12; };
            line('PAPER FOR PHOTOCOPY', 11, font, grey);
            line(`ROOM: ${roomName}`, 22);
            if (e.label || e.series) line([e.label, e.series].filter(Boolean).join(' · '), 14);
            y -= 8;
            e.sections.forEach(sc => line(`CLASS ${sc.className} · SEC ${sc.section}:  ${e.half ? sc.students + ' student(s)' : sc.students + ' cop' + (sc.students === 1 ? 'y' : 'ies')}`, 14, reg));
            y -= 8;
            cover.drawRectangle({ x: 44, y: y - 12, width: w - 88, height: 40, borderColor: ink, borderWidth: 1.5 });
            y += 2; line(`MAKE ${e.copies} COP${e.copies === 1 ? 'Y' : 'IES'}`, 22);
            y -= 10;
            if (e.half) line('Half-sheet paper: one copy = two students (cut in half).', 10, reg, grey);
            line('The pages after this sheet are the paper. Do not copy this sheet.', 10, reg, grey);
            const back = mergedPdf.addPage([width, height]);          // the paper starts on a new sheet when printed both sides
            back.drawRectangle({ x: 0, y: 0, width: 1, height: 1, color: rgb(1, 1, 1) });
            const pages = await addPaperCopy(e.pdfUrl);
            pageMap.push({ seatId: null, from: fromPage, count: pages.length + 2 });
        }
        bulkSplitCounts = {}; seatSpecificTasks = [];              // nothing else goes in this file
    }

    // copy number of every seat task: counted inside the room per class + section + paper, in seat order
    const copyTotals = {}, copyKey = (t) => `${t.student.className}|${t.student.section}|${t.pdfUrl}`;
    seatSpecificTasks.forEach(t => { const k = copyKey(t); copyTotals[k] = (copyTotals[k] || 0) + 1; t._copy = copyTotals[k]; });
    if (mode === 'copies' && opts.order === 'group' && !opts.names) {
        const ord = (t) => `${t.student.className}|${t.student.section}`;
        seatSpecificTasks = seatSpecificTasks.map((t, i) => ({ t, i })).sort((a, b) => sortSec(ord(a.t), ord(b.t)) || cleanLabel(a.t.matchedSubKey).localeCompare(cleanLabel(b.t.matchedSubKey)) || String(a.t.assignedSeries).localeCompare(String(b.t.assignedSeries)) || a.i - b.i).map(x => x.t);
    }

 // PASS 2: Render Bulk Split Tasks First
    for (const key in bulkSplitCounts) {
        const bulkData = bulkSplitCounts[key];
        const copiesNeeded = Math.ceil(bulkData.count / 2); // 1 copy = 2 halves = 2 students
        
        try {
            for (let c = 0; c < copiesNeeded; c++) {
                const fromPage = mergedPdf.getPageCount();
                const copiedPages = await addPaperCopy(bulkData.pdfUrl);
                pageMap.push({ seatId: null, from: fromPage, count: copiedPages.length });   // shared copies (A4 half split): no seat
                
                copiedPages.forEach(page => {
                    const { width, height } = page.getSize();
                    const size = 9;
                    const color = rgb(0.2, 0.2, 0.2);
                    const opacity = 0.9;
                    
                    const subLabel = (bulkData.matchedSubKey && bulkData.matchedSubKey !== "FULL PAPER" && bulkData.matchedSubKey !== "UNMAPPED EXAM") ? `[${bulkData.matchedSubKey}] ` : "";
                    const leftText = `ROOM: ${roomName}`;
                    const rightText = `${subLabel}COPY ${c+1}/${copiesNeeded}`;
                    
             const topY = height - 25;
                    const bottomY = 12; 

                    // Shifted Y to 12 for the footer to print strictly below the black OMR corner dots
                    page.drawText(leftText, { x: 45, y: topY, size, font, color, opacity });
                    page.drawText(rightText, { x: width - font.widthOfTextAtSize(rightText, size) - 45, y: topY, size, font, color, opacity });
                    
                    page.drawText(leftText, { x: 45, y: bottomY, size, font, color, opacity });
                    page.drawText(rightText, { x: width - font.widthOfTextAtSize(rightText, size) - 45, y: bottomY, size, font, color, opacity });
                });
            }
        } catch (err) {
            console.error(`[PDF Engine] Error processing bulk task for ${bulkData.pdfUrl}:`, err);
        }
    }

// PASS 3: Render Seat Specific Tasks
    for (const task of seatSpecificTasks) {
        try {
            const fromPage = mergedPdf.getPageCount();
            const copiedPages = await addPaperCopy(task.pdfUrl);
            pageMap.push({ seatId: task.seatId, from: fromPage, count: copiedPages.length });   // which pages belong to which seat
            
            copiedPages.forEach((page, pageIdx) => {
                
                const { width, height } = page.getSize();
                const size = 9;
                const color = rgb(0.2, 0.2, 0.2);
                const opacity = 0.9;
                const { degrees } = require("pdf-lib");

                const stu = task.student;
                
                // Formatted exactly to your new requirements
                let topLeftText, topRightText, bottomLeftText, bottomRightText;
                if (mode === 'seat') {                        // OMR sheets (old cloud path) keep the student's details
                    topLeftText = `SEAT: ${task.seatId}`;
                    topRightText = `ROLL: ${stu.rollNo || "-"}`;
                    bottomLeftText = `${String(stu.name || "").toUpperCase()}`;
                    bottomRightText = `CLASS ${stu.className} - SEC ${stu.section}`;
                } else if (opts.names) {                      // papers with names: put each copy on its own desk
                    const sm = /-R(\d+)-S(\d+)$/i.exec(task.seatId || '');
                    topLeftText = `${sm ? `ROW ${+sm[1]} SEAT ${+sm[2]}` : `SEAT ${task.seatId}`} · ROLL ${stu.rollNo || '-'}`;
                    topRightText = String(stu.name || '').toUpperCase().replace(/[^\x20-\x7E]/g, '?').substring(0, 34);   // the stamp font has Latin letters only
                    bottomLeftText = `CLASS ${stu.className} · SEC ${stu.section} · ROOM ${roomName}` + (opts.draft && task.multi ? ' · DRAFT' : '');
                    bottomRightText = task.assignedSeries && (task.multi || task.assignedSeries !== 'SERIES A') ? task.assignedSeries : '';     // the series only: no subject name (Dec 2026)
                } else {                                      // question papers: never the name, roll number or seat
                    const total = copyTotals[copyKey(task)] || 1;
                    topLeftText = `CLASS ${stu.className} · SEC ${stu.section}`;
                    topRightText = opts.single ? '' : `COPY ${task._copy}/${total}`;
                    bottomLeftText = `ROOM: ${roomName}` + (opts.draft && task.multi ? ' · DRAFT: SERIES NOT FINAL' : '');
                    bottomRightText = task.assignedSeries && (task.multi || task.assignedSeries !== 'SERIES A') ? task.assignedSeries : '';     // the series only: no subject name (Dec 2026)
                }
                
            // Shifted Y to 12 for the footer to print strictly below the black OMR corner dots
                const topY = height - 25;
                const bottomY = 12; 

                if (task.layout === 'A3_BOOKLET' || task.layout === 'A5_BOOKLET') {
                    const halfWidth = width / 2;
                    
                    if (pageIdx % 2 === 0) {
                        // FRONT PAGE (Upright)
                        // -- LEFT PAGE STAMPS --
                        page.drawText(topLeftText, { x: 45, y: topY, size, font, color, opacity });
                        page.drawText(topRightText, { x: halfWidth - font.widthOfTextAtSize(topRightText, size) - 45, y: topY, size, font, color, opacity });
                        
                        page.drawText(bottomLeftText, { x: 45, y: bottomY, size, font, color, opacity });
                        page.drawText(bottomRightText, { x: halfWidth - font.widthOfTextAtSize(bottomRightText, size) - 45, y: bottomY, size, font, color, opacity });

                        // -- RIGHT PAGE STAMPS --
                        page.drawText(topLeftText, { x: halfWidth + 45, y: topY, size, font, color, opacity });
                        page.drawText(topRightText, { x: width - font.widthOfTextAtSize(topRightText, size) - 45, y: topY, size, font, color, opacity });
                        
                        page.drawText(bottomLeftText, { x: halfWidth + 45, y: bottomY, size, font, color, opacity });
                        page.drawText(bottomRightText, { x: width - font.widthOfTextAtSize(bottomRightText, size) - 45, y: bottomY, size, font, color, opacity });
                } else {
                        // BACK PAGE (Inverted / Rotated 180 degrees)
                        const invTopY = 25; 
                        const invBottomY = height - 12;
                        
                        // -- LEFT PAGE STAMPS (Physical left half) --
                        page.drawText(topLeftText, { x: halfWidth - 45, y: invTopY, size, font, color, opacity, rotate: degrees(180) });
                        page.drawText(topRightText, { x: 45 + font.widthOfTextAtSize(topRightText, size), y: invTopY, size, font, color, opacity, rotate: degrees(180) });
                        
                        page.drawText(bottomLeftText, { x: halfWidth - 45, y: invBottomY, size, font, color, opacity, rotate: degrees(180) });
                        page.drawText(bottomRightText, { x: 45 + font.widthOfTextAtSize(bottomRightText, size), y: invBottomY, size, font, color, opacity, rotate: degrees(180) });

                        // -- RIGHT PAGE STAMPS (Physical right half) --
                        page.drawText(topLeftText, { x: width - 45, y: invTopY, size, font, color, opacity, rotate: degrees(180) });
                        page.drawText(topRightText, { x: halfWidth + 45 + font.widthOfTextAtSize(topRightText, size), y: invTopY, size, font, color, opacity, rotate: degrees(180) });
                        
                        page.drawText(bottomLeftText, { x: width - 45, y: invBottomY, size, font, color, opacity, rotate: degrees(180) });
                        page.drawText(bottomRightText, { x: halfWidth + 45 + font.widthOfTextAtSize(bottomRightText, size), y: invBottomY, size, font, color, opacity, rotate: degrees(180) });
                    }
                } else {
                    // Standard Portrait Layouts
                    page.drawText(topLeftText, { x: 45, y: topY, size, font, color, opacity });
                    page.drawText(topRightText, { x: width - font.widthOfTextAtSize(topRightText, size) - 45, y: topY, size, font, color, opacity });
                    
                    page.drawText(bottomLeftText, { x: 45, y: bottomY, size, font, color, opacity });
                    page.drawText(bottomRightText, { x: width - font.widthOfTextAtSize(bottomRightText, size) - 45, y: bottomY, size, font, color, opacity });
                }
            });
        } catch (err) {
            console.error(`[PDF Engine] Error processing specific task for ${task.pdfUrl}:`, err);
        }
    }

    // printer settings stored IN the PDF (Adobe Reader fills its print window with them):
    // question papers both sides / flip on long edge (A4 and the A3 booklets alike), tray chosen by page size,
    // actual size; OMR sheets one side. paperSizes tells the page which print instructions to show.
    const paperSizes = { a3: 0, a4: 0, other: 0 };
    mergedPdf.getPages().forEach(pg => {
        const { width, height } = pg.getSize(), big = Math.max(width, height);
        if (Math.abs(big - 1190.55) < 40) paperSizes.a3++; else if (Math.abs(big - 841.89) < 40) paperSizes.a4++; else paperSizes.other++;
    });
    try {
        const { PrintScaling, Duplex } = require("pdf-lib");
        const vp = mergedPdf.catalog.getOrCreateViewerPreferences();
        vp.setPrintScaling(PrintScaling.None);
        vp.setDuplex(docType === 'omr' ? Duplex.Simplex : Duplex.DuplexFlipLongEdge);
        vp.setPickTrayByPDFSize(true);
    } catch (e) { console.warn('print settings', e.message); }
    const notes = notesOut();
    const extra = { optionalSeats, missingOptional: Array.from(missingOptional), notes, paperSizes, pageMap, plan };
    if (mergedPdf.getPageCount() > 0) {
        const mergedPdfBytes = await mergedPdf.save();
        return { bytes: mergedPdfBytes, ...extra };
    }
    return { bytes: null, ...extra };
}

// the saved seats of one (shifted) room: its own document, else a name match, else the old one-document plan
// "A" / "Series A" / "SET A" / "DEFAULT" / blank -> "SERIES A" (same rule as paper-publish.js seriesOf), so typed
// variants of one series never split into two series when seats are given A / B / C / D
function seriesKeyOf(x) {
    const s = String(x == null ? "" : x).toUpperCase().replace(/SERIES|SET|[^A-Z]/g, "");
    return "SERIES " + (/^[B-D]$/.test(s) ? s : "A");
}
async function loadRoomAllocations(center, date, roomName) {
        const safeRoomName = roomName.replace(/[^a-zA-Z0-9]/g, '_');
        const docId = `${center}_${date}_${safeRoomName}`;

        let allocDoc = await admin.firestore().collection(`exam_seating_rooms`).doc(docId).get();
        let allocations = {};
        
      if (allocDoc.exists) {
                    allocations = allocDoc.data().allocations || {};
                } else {
                    // Case-Insensitive & Base Name Fallback Lookup
                    const snap = await admin.firestore().collection(`exam_seating_rooms`)
                        .where("date", "==", date)
                        .where("center", "==", center)
                        .get();
                    
                    const baseRoomName = roomName.split(' [')[0].toUpperCase();
                    
                    const normRoom = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
                    const reqNorm = normRoom(roomName);

                    const match = snap.docs.find(d => {
                        const dbNorm = normRoom(d.data().roomName);
                        return dbNorm === reqNorm;
                    });
                    
                    if (match) {
                        const dbAllocations = match.data().allocations || {};
                        const dbRoom = match.data().roomName || "";
                        
                        // Auto-migrate keys if matched on base name (un-shifted legacy format)
                        if (dbRoom.toUpperCase() !== roomName.toUpperCase() && roomName.includes('[')) {
                            Object.keys(dbAllocations).forEach(k => {
                                if (k.includes('-R')) {
                                    const rest = k.substring(k.indexOf('-R'));
                                    allocations[`${roomName}${rest}`] = dbAllocations[k];
                                }
                            });
                        } else {
                            allocations = dbAllocations;
                        }
                    } else {
                        // Legacy Monolithic Fallback
                        const oldDocId = `${center}_${date}`;
                        const oldDoc = await admin.firestore().collection(`exam_seating_allocations`).doc(oldDocId).get();
                        
                        if (oldDoc.exists) {
                            const data = oldDoc.data();
                            const allAllocations = (typeof data.allocations === 'string') ? JSON.parse(data.allocations) : (data.allocations || {});
                            
                            Object.keys(allAllocations).forEach(key => {
                                if (key.toUpperCase().startsWith(`${roomName}-`.toUpperCase())) {
                                    allocations[key] = allAllocations[key];
                                } else if (roomName.includes('[') && key.toUpperCase().startsWith(`${baseRoomName}-`.toUpperCase())) {
                                    if (key.includes('-R')) {
                                        const rest = key.substring(key.indexOf('-R'));
                                        allocations[`${roomName}${rest}`] = allAllocations[key];
                                    }
                                }
                            });
                        }
                    }
                }

        return { allocations, docId };
}

const printAccess = require("./print-access");
const { createSeriesSeating } = require("./series-seating");
const seriesSeating = createSeriesSeating({ admin, compile: (...a) => compileSingleRoomPackage(...a) });
// 🤖 "Check this date" (seating page): every branch, every room, every student, read only (exam-audit.js)
const { createExamAudit } = require("./exam-audit");
const examAuditBot = createExamAudit({ admin, compile: (...a) => compileSingleRoomPackage(...a), loadPdfBytes: (u) => loadPdfBytes(u), isWritten: require("./parts-build").isWritten });
exports.examAudit = onRequest({ region: "asia-south1", memory: "4GiB", timeoutSeconds: 540, cors: true }, async (req, res) => {
    const who = await printAccess.printCaller(admin, req);
    if (!who) { res.status(401).send({ error: "Please log in again: the check is only for admin and exam staff logins." }); return; }
    const date = String((req.body && req.body.date) || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { res.status(400).send({ error: "Choose an exam date first." }); return; }
    // streamed: one JSON line per progress step ({p, t}), the last line {success, report} or {error}
    res.status(200).set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    const line = (o) => { try { res.write(JSON.stringify(o) + "\n"); } catch (e) { } };
    let lastAt = 0;
    line({ p: 0, t: "Starting…" });
    try {
        const report = await examAuditBot.run(date, { onProgress: (p, t) => { if (Date.now() - lastAt > 700) { lastAt = Date.now(); line({ p, t }); } } });
        line({ success: true, report });
    } catch (err) { console.error("[exam audit]", err); line({ error: err.message }); }
    res.end();
});
exports.compileSingleRoomOnDemand = onRequest({
    region: "asia-south1",
    memory: "4GiB", // ⬆️ Increased to handle massive rooms like LH 13 without crashing
    timeoutSeconds: 300,
    cors: true
}, async (req, res) => {
    // only owner / sub admin / staff logins (see print-access.js): the packages hold the question papers
    const printWho = await printAccess.printCaller(admin, req);
    if (!printWho) { res.status(401).send({ error: "Please log in again: room printing is only for admin and exam staff logins." }); return; }
    printAccess.cleanOldPrintPackages(admin).catch(e => console.warn("[print cleanup]", e.message));
    const { center, date, type, seatId, skipSeatIds, part, mode, order, names, seats, roomNames } = req.body;
    // combined room: the printed room name is the label ("ROOM 101 (9-12 + 9-10)"); seats come from every shift in roomNames
    const roomName = Array.isArray(roomNames) && roomNames.length > 1 && req.body.roomLabel ? String(req.body.roomLabel) : req.body.roomName;
    const qpMode = ['copies', 'photocopy', 'counts'].includes(mode) ? mode : 'copies';
    if (center && date && req.body.action === 'series') {
        // seating page: work the date's series out now (same rules as the automatic run) and say the lock
        try { res.status(200).send({ success: true, ...(await seriesSeating.recompute(center, date, 'seating page')) }); }
        catch (err) { console.error('[series]', err); res.status(500).send({ error: err.message }); }
        return;
    }
    if (center && date && !roomName && mode === 'counts') {
        // Manage Uploads counter: every room of the date, the same papers and counts the room print makes
        try {
            const all = {};
            const snap = await admin.firestore().collection("exam_seating_rooms").where("date", "==", date).where("center", "==", center).get();
            snap.docs.forEach(d => Object.assign(all, d.data().allocations || {}));
            if (!Object.keys(all).length) {
                const oldDoc = await admin.firestore().collection("exam_seating_allocations").doc(`${center}_${date}`).get();
                if (oldDoc.exists) { const a = oldDoc.data().allocations; Object.assign(all, typeof a === 'string' ? JSON.parse(a) : (a || {})); }
            }
            const byRoom = {};
            Object.keys(all).forEach(k => { const m = /^(.*)-R\d+-S\d+$/i.exec(k); if (!m || !all[k] || !all[k].className) return; (byRoom[m[1]] = byRoom[m[1]] || {})[k] = all[k]; });
            const rooms = [];
            for (const room of Object.keys(byRoom).sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))) {
                const pkg = await compileSingleRoomPackage(center, date, room, byRoom[room], 'qp', undefined, { mode: 'counts' });
                if (pkg) rooms.push({ room, plan: pkg.plan || [], notes: pkg.notes || [], missingOptional: pkg.missingOptional || [] });
            }
            res.status(200).send({ success: true, rooms });
        } catch (err) {
            console.error('[counts]', err);
            res.status(500).send({ error: err.message });
        }
        return;
    }
    if (!center || !date || !roomName) {
        res.status(400).send({ error: "Missing required parameters: center, date, roomName" });
        return;
    }

  try {
        // 🔗 combined shifts (e.g. 9-10 inside 9-12): roomNames lists every shift copy of the room; read only, merged here
        const combo = Array.isArray(roomNames) && roomNames.length > 1 ? roomNames.map(String) : null;
        let allocations = {}, docId = '';
        for (const nm of (combo || [roomName])) {
            const got = await loadRoomAllocations(center, date, nm);
            Object.assign(allocations, got.allocations); docId = docId || got.docId;
        }
        if (combo) {     // a seat given in two shifts that sit together: no combined print until it is fixed
            const seen = {}, clash = [];
            Object.keys(allocations).forEach(k => {
                if (!combo.some(nm => k.toUpperCase().startsWith(`${nm}-`.toUpperCase())) || !allocations[k] || !allocations[k].className) return;
                const m = /-R(\d+)-S(\d+)$/i.exec(k); if (!m) return;
                const pos = `R${+m[1]}-S${m[2]}`; if (seen[pos]) clash.push(pos); seen[pos] = 1;
            });
            if (clash.length) { res.status(409).send({ error: `Seat clash in the combined room: ${clash.join(', ')} is given in two shifts. Fix the seating first.` }); return; }
        }

   if (Object.keys(allocations).length === 0) {
            console.warn(`[404 Lookup Miss] center=${center}, date=${date}, requestedRoom=${roomName}, triedDocId=${docId}`);
            res.status(404).send({ error: `Seating allocations not found for room: ${roomName} on ${date}.` });
            return;
        }
        let filteredAllocations = allocations;
        if (seatId && allocations[seatId]) {
            filteredAllocations = { [seatId]: allocations[seatId] };
        } else if (skipSeatIds && Array.isArray(skipSeatIds) && skipSeatIds.length > 0) {
            filteredAllocations = {};
            Object.keys(allocations).forEach(k => {
                // Ignore the seats belonging to students taking Online exams
                if (!skipSeatIds.includes(k)) {
                    filteredAllocations[k] = allocations[k];
                }
            });
        }

        const docType = type === 'omr' ? 'omr' : 'qp';
        // before the lock the series can still change (uploads, seating): the copies say DRAFT
        let draft = false;
        if (docType === 'qp') { try { draft = !(await seriesSeating.lockState(date, String(center).toUpperCase())).pastLock; } catch (e) { } }
        
        const pkg = await compileSingleRoomPackage(center, date, roomName, filteredAllocations, docType, part === 'normal' || part === 'optional' ? part : undefined, { roomNames: combo, mode: qpMode, order: order === 'group' && !names ? 'group' : 'seat', single: !!(seatId && allocations[seatId]), names: !!names && qpMode === 'copies', seats: !!seats && qpMode === 'counts', draft });
        if (qpMode === 'counts' && docType === 'qp') { res.status(200).send({ success: true, combined: !!combo, plan: (pkg && pkg.plan) || [], notes: (pkg && pkg.notes) || [], missingOptional: (pkg && pkg.missingOptional) || [], seats: (pkg && pkg.seats) || [] }); return; }
        const mergedPdfBytes = pkg && pkg.bytes;
        const pkgInfo = { combined: !!combo, optionalSeats: (pkg && pkg.optionalSeats) || 0, missingOptional: (pkg && pkg.missingOptional) || [], notes: (pkg && pkg.notes) || [], paperSizes: (pkg && pkg.paperSizes) || null, pageMap: (pkg && pkg.pageMap) || [], plan: (pkg && pkg.plan) || [], docType };

        if (!mergedPdfBytes) {
            if (pkgInfo.optionalSeats && part === 'optional') { res.status(200).send({ success: true, url: null, ...pkgInfo }); return; }   // optional paper(s) not uploaded: listed, nothing to print
            res.status(400).send({ error: `Room has no students allocated, or the requested PDF (${docType.toUpperCase()}) was not uploaded for these sections.` });
            return;
        }

        const filePrefix = (seatId ? seatId : roomName) + (part === 'optional' ? '_optional' : '') + (qpMode === 'photocopy' && docType === 'qp' ? '_photocopy' : '') + (names && qpMode === 'copies' && docType === 'qp' ? '_names' : '');
        const timestamp = Date.now(); // FORCES FRESH GENERATION EVERY TIME
        const suffix = docType === 'omr' ? `_omr_package_${timestamp}.pdf` : `_print_package_${timestamp}.pdf`;
        const storagePath = `print_packages/${center}/${date}/${filePrefix}${suffix}`;
        
        // Clean up older PDFs for this specific room
        try {
            const bucket = admin.storage().bucket();
            const [files] = await bucket.getFiles({ prefix: `print_packages/${center}/${date}/` });
            const filesToDelete = files.filter(f => 
                f.name.includes(`/${filePrefix}_print_package`) || 
                f.name.includes(`/${filePrefix}_omr_package`)
            );
            await Promise.all(filesToDelete.map(f => f.delete()));
        } catch(e) {
            console.error("Cleanup error:", e);
        }

        const fileRef = admin.storage().bucket().file(storagePath);
        await fileRef.save(Buffer.from(mergedPdfBytes), {
            metadata: { contentType: "application/pdf" },
        });

        const downloadToken = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);
        await fileRef.setMetadata({
            metadata: {
                firebaseStorageDownloadTokens: downloadToken
            }
        });

        const bucketName = admin.storage().bucket().name;
        const url = `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(storagePath)}?alt=media&token=${downloadToken}`;

        res.status(200).send({ success: true, url, ...pkgInfo });
    } catch (err) {
        console.error(`[On-Demand Error] ${roomName || seatId}:`, err);
        res.status(500).send({ error: err.message });
    }
});

// ============================================================================
// SLIM TIMETABLE HISTORY MIRROR
// Whenever a timetable_history document is created, changed or deleted (from ANY page:
// admin-timetable, sandbox-timetable, HOD mapping, ...), write/delete its slim mirror
// in `<collection>_slim`. Each run handles exactly ONE document (Firestore caps a
// document at 1 MB), so it finishes in about a second and cannot time out midway.
// Pages that read the slim mirror fall back to the full history automatically if the
// mirror is not marked ready (see functions/tools/backfill-slim-history.js).
// ============================================================================
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { HISTORY_COLLECTIONS, slimCollectionName, toSlim } = require("./slim-history");

async function mirrorHistoryDocument(collectionName, docId) {
    const db = admin.firestore();
    // Always read the CURRENT version (not the event payload), so that if two saves
    // happen within a second the mirror still ends up matching the latest one.
    const sourceSnap = await db.collection(collectionName).doc(docId).get();
    const slimRef = db.collection(slimCollectionName(collectionName)).doc(docId);
    const slim = sourceSnap.exists ? toSlim(sourceSnap.data(), docId) : null;
    if (slim) {
        await slimRef.set(slim);
    } else {
        await slimRef.delete(); // deleted, or a type the pages never use
    }
}

HISTORY_COLLECTIONS.forEach(collectionName => {
    const exportName = "mirrorSlimHistory_" + collectionName.replace(/[^a-zA-Z0-9]/g, "_");
    exports[exportName] = onDocumentWritten({
        document: `${collectionName}/{docId}`,
        region: "asia-south1",
        memory: "512MiB",
        timeoutSeconds: 60,
        retry: true // Firebase re-runs it automatically if it ever fails
    }, async (event) => {
        try {
            await mirrorHistoryDocument(collectionName, event.params.docId);
        } catch (err) {
            console.error(`Slim mirror failed for ${collectionName}/${event.params.docId}:`, err);
            throw err; // rethrow so the retry happens
        }
    });
});

// ============================================================================
// SHARED STAFF LIST MARKER (staff-cache.js)
// Pages keep a copy of the approved staff list in the browser tab and re-read it only when
// system_metadata/staff_version changes. This trigger changes that marker whenever an approved
// staff record is created, changed or deleted, or a record becomes / stops being approved.
// Logins (currentSessionId) and password changes alone do not count: pages never use them.
// ============================================================================
const { staffChangeMatters } = require("./staff-version");
exports.staffListVersion = onDocumentWritten({
    document: "staff_applications/{docId}",
    region: "asia-south1",
    memory: "256MiB",
    timeoutSeconds: 30,
    retry: true
}, async (event) => {
    const before = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null;
    const after = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
    if (!staffChangeMatters(before, after)) return;
    await admin.firestore().collection("system_metadata").doc("staff_version")
        .set({ v: Date.now() + "_" + event.params.docId, at: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
});

// ============================================================================
// APPLICANT STATUS PORTAL (application-status.html) — login, reset codes, offer answers.
// All checks run here so applicants only receive their own safe information.
// ============================================================================
const { createPortal, sendEmailViaBot } = require("./applicant-portal");
exports.applicantPortal = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    maxInstances: 5,
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const m = String(req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    const portal = createPortal({ db: admin.firestore(), FieldValue: admin.firestore.FieldValue, sendEmail: sendEmailViaBot,
        auth: admin.auth(), isAdmin: (uid) => require("./admin-access").isActiveAdmin(admin, uid) });
    const r = await portal(req.body || {}, m ? m[1] : null);
    res.status(r.status).send(r.json);
});

// ============================================================================
// OMR CHECKING: delete sheet pictures older than 7 days (see omr-cleanup.js).
// Triggered by OMR Checking room saves (both branches), at most every 6 hours.
// ============================================================================
const { cleanOldScans } = require("./omr-cleanup");
const omrCleanupOpts = (doc) => ({ document: doc, region: "asia-south1", memory: "256MiB", timeoutSeconds: 120, retry: false });
exports.omrScanCleanup = onDocumentWritten(omrCleanupOpts("omr_checkers/{date}"), async () => { await cleanOldScans(admin); });
exports.omrScanCleanupDharamshala = onDocumentWritten(omrCleanupOpts("dharamshala_omr_checkers/{date}"), async () => { await cleanOldScans(admin); });

// ============================================================================
// STAFF LOGINS through Firebase Authentication (see staff-auth.js): login, one-time
// passwords from admin, and the admin's one-time move of existing passwords.
// ============================================================================
const { createStaffAuth } = require("./staff-auth");
exports.staffAuth = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    timeoutSeconds: 540,
    maxInstances: 10,
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const m = String(req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    const handle = createStaffAuth({ admin, sendEmail: sendEmailViaBot });
    const r = await handle(req.body || {}, m ? m[1] : null, Date.now() + 480000);
    res.status(r.status).send(r.json);
});

// ============================================================================
// CONSULTANT PORTAL (consultant.html, admin-consultants.html, job form in consultant mode):
// consultancies send candidates and see only their own candidates' stage (see consultant-portal.js)
// ============================================================================
const { createConsultantPortal } = require("./consultant-portal");
exports.consultantPortal = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    maxInstances: 5,
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const m = String(req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    const handle = createConsultantPortal({ db: admin.firestore(), FieldValue: admin.firestore.FieldValue, auth: admin.auth(),
        isAdmin: (uid) => require("./admin-access").isActiveAdmin(admin, uid), sendEmail: sendEmailViaBot, stageOf: require("./applicant-portal").stageOf });
    const r = await handle(req.body || {}, m ? m[1] : null);
    res.status(r.status).send(r.json);
});

// ============================================================================
// STUDENT LOGINS on the server (see student-auth.js): roll + password checked on the
// server, password stored as a salted scrypt hash, mobile numbers verified on the server.
// ============================================================================
const { createStudentAuth } = require("./student-auth");
exports.studentAuth = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 60,            // one login per machine at a time: 500 students logging in for an exam within minutes
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const r = await createStudentAuth({ admin })(req.body || {});
    res.status(r.status).send(r.json);
});

// ============================================================================
// ADMIN ACCESS (see admin-access.js): owner + sub admins. Only the owner (owners/{uid},
// added in the Firebase console) can create, change or revoke sub admins.
// ============================================================================
const { createAdminAccess } = require("./admin-access");
exports.adminAccess = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 10,
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const m = String(req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    const r = await createAdminAccess({ admin })(req.body || {}, m ? m[1] : null);
    res.status(r.status).send(r.json);
});

// ============================================================================
// PAPER PARTS: each subject teacher uploads his part; the parts of a paper group are joined here
// (see parts-build.js). Rebuilt when a part, the admin's pattern or the paper group changes.
// ============================================================================
const partsBuild = require("./parts-build");
// concurrency 1: every join gets its own machine (2 GiB each). Many uploads at once (deadline day) then start more
// machines instead of sharing one machine's memory, which could run out and stop all its joins together.
const partsOpts = (doc) => ({ document: doc, region: "asia-south1", memory: "2GiB", timeoutSeconds: 540, retry: false, concurrency: 1, maxInstances: 40 });
// ONE PAPER GROUP PER RUN, NEVER LEFT HALF-DONE:
//   the build marks paper_builds.buildingAt first (the pages show "⏳ Joining…"); a run killed by a timeout or a crash
//   never clears it, so the watchdog below (every 5 minutes) asks for the build again, up to BUILD_TRIES times.
//   An error is retried the same way. Other papers that share an upload get their own run (paper_build_requests).
const BUILD_TRIES = 3, BUILD_STALE = 9 * 60 * 1000;
// the teachers' own uploads of a paper (not the builder's copies): changes while a join runs are seen by comparing this
const partsPrint = async (date, groupKey) => {
    const snap = await admin.firestore().collection("paper_parts").where("date", "==", date).where("groupKey", "==", groupKey).get();
    // copies (a shared teacher upload copied into this paper) count too: Jan 2027 an overlapping run copied a shared
    // Biology / Chemistry Series B-C-D into a paper, but the older run published last without them, and this check
    // skipped copies, so the paper was never joined again (Series C/D printed Series A questions for those subjects)
    return snap.docs.map((d) => { const x = d.data(); return `${d.id}:${x.version || 0}@${x.storagePath || ""}@${x.keyEditedAt || 0}@${x.deletedAt || 0}`; }).sort().join("|");
};
const rebuildParts = async (date, groupKey, retry) => {
    if (!date || !groupKey) return;
    const ref = admin.firestore().collection("paper_builds").doc(partsBuild.pgIdOf(date, groupKey));
    const stamp = Date.now();
    let before = null;
    try { before = await partsPrint(date, groupKey); } catch (e) { console.error("parts print", e); }
    await ref.set({ date, groupKey, buildingAt: stamp, buildTries: retry ? admin.firestore.FieldValue.increment(1) : 0 }, { merge: true });
    try {
        await partsBuild.buildGroup(admin, date, groupKey);
        // two teachers of one paper uploading in the same minute: a join that started before the second upload can
        // finish after the join made for it and publish the older paper. A part that changed during this run → join again.
        if (before !== null && (await partsPrint(date, groupKey)) !== before) await requestBuild(date, groupKey, "a part changed while joining");
        else await rejoinIfOutdated(date, groupKey);
    }
    catch (e) {
        console.error("parts build", date, groupKey, e);
        await ref.set({ status: "error", reason: String(e.message || e), date, groupKey, updatedAt: Date.now(), errorAt: Date.now(), errorTag: partsBuild.BUILD_TAG }, { merge: true });
    } finally {
        // a finished build (any outcome) takes its mark off; a newer run's mark stays
        try { await admin.firestore().runTransaction(async (t) => { const d = await t.get(ref); if (d.exists && d.data().buildingAt === stamp) t.update(ref, { buildingAt: admin.firestore.FieldValue.delete(), ...(d.data().status === "error" ? {} : { buildTries: 0 }) }); }); }
        catch (e) { console.error("build mark", e); }
    }
};
// after a run: the published paper must be joined from the parts as they are now (the seating plan's "out of date"
// rule). If not (another run published an older set), join again, once per state of the parts (no loop).
async function rejoinIfOutdated(date, groupKey) {
    try {
        const fs = admin.firestore(), ref = fs.collection("paper_builds").doc(partsBuild.pgIdOf(date, groupKey));
        const b = (await ref.get()).data() || {};
        if (b.status !== "ready" || !b.used || b.buildingAt) return;
        const live = {};
        (await fs.collection("paper_parts").where("date", "==", date).where("groupKey", "==", groupKey).get())
            .forEach((d) => { const x = d.data(); if (x.storagePath) live[d.id] = `${x.storagePath}@${x.keyEditedAt || 0}`; });
        const off = Object.keys(live).filter((id) => b.used[id] !== live[id]).concat(Object.keys(b.used).filter((id) => !live[id]));
        if (!off.length) return;
        const state = Object.keys(live).sort().map((id) => id + "=" + live[id]).join("|");
        // the last request remembers the parts' state it was made for (paper_builds is rewritten by every run)
        const req = await fs.collection("paper_build_requests").doc(partsBuild.pgIdOf(date, groupKey)).get();
        if (req.exists && req.data().rejoinState === state) { console.warn(`[parts] ${groupKey}: still out of date after a re-join (${off.join(", ")})`); return; }
        await requestBuild(date, groupKey, "published paper older than the parts: " + off.length + " part(s)", false, { rejoinState: state });
    } catch (e) { console.error("rejoin check", e); }
}
// a build asked for by the watchdog or by a shared upload: its own run
const requestBuild = (date, groupKey, why, retry, extra) => admin.firestore().collection("paper_build_requests").doc(partsBuild.pgIdOf(date, groupKey)).set({ date, groupKey, why, retry: !!retry, at: Date.now(), ...(extra || {}) });
exports.paperBuildRequest = onDocumentWritten(partsOpts("paper_build_requests/{id}"), async (event) => {
    const x = event.data.after.exists ? event.data.after.data() : null;
    if (x) await rebuildParts(x.date, x.groupKey, x.retry);
});
const partsCleanup = require("./parts-cleanup");
// only the history / cleanup marks changed (written by the cleanup itself): nothing to build
const onlyHousekeeping = (a, b) => {
    const skip = new Set(["history", "prunedAt", "filesDeletedAt", "url"]);
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    return [...keys].every((k) => skip.has(k) || JSON.stringify((a || {})[k]) === JSON.stringify((b || {})[k]));
};
exports.paperPartsBuild = onDocumentWritten(partsOpts("paper_parts/{id}"), async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null, after = event.data.after.exists ? event.data.after.data() : null;
    if (after && after.copiedFrom && (!before || before.copiedAt !== after.copiedAt)) return;   // written by the builder itself (a shared / reused part)
    if (before && after && onlyHousekeeping(before, after)) return;
    if (after && after.filesDeletedAt) return;                 // an old exam whose files were cleaned up: never rebuilt
    if (after) await rebuildParts(after.date, after.groupKey);
    if (before && (!after || before.date !== after.date || before.groupKey !== after.groupKey)) await rebuildParts(before.date, before.groupKey);
    // the same HOD paper in other live papers (sections split by another subject's clubbing): one upload serves all
    const src = after || before;
    if (src && src.date && src.groupKey && src.subject) {
        try { for (const gk of await partsBuild.siblingGroups(admin, src.date, src.groupKey, src.subject)) await requestBuild(src.date, gk, "shared upload " + src.subject); }
        catch (e) { console.error("parts siblings", e); }
    }
    // storage: keep the latest two versions of this part; once in a while remove files of exams over 30 days old
    try {
        if (after && after.version && (!before || before.version !== after.version)) await partsCleanup.prunePart(admin, event.params.id, after);
        await partsCleanup.cleanOldParts(admin);
    } catch (e) { console.error("parts cleanup", e); }
});
exports.paperPartsPatternChanged = onDocumentWritten(partsOpts("paper_patterns/{id}"), async (event) => {
    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const snap = await admin.firestore().collection("paper_builds").where("patternKey", "==", event.params.id).get();
    for (const d of snap.docs) if ((d.data().date || "") >= today) await rebuildParts(d.data().date, d.data().groupKey);
});
exports.paperPartsGroupChanged = onDocumentWritten(partsOpts("admin_paper_groups/{id}"), async (event) => {
    const g = event.data.after.exists ? event.data.after.data() : null;
    if (!g || !g.date || !g.groupKey || g.superseded) return;
    // parts of this group, or of that day (an older clubbing of these sections whose parts are used again)
    const has = await admin.firestore().collection("paper_parts").where("date", "==", g.date).limit(1).get();
    if (!has.empty) await rebuildParts(g.date, g.groupKey);
});

// the watchdog: a build whose run died (mark older than BUILD_STALE) or that failed is asked for again,
// for today's and later exams, at most BUILD_TRIES times; then it stays "⚠️ Joining failed" with the reason
exports.paperBuildWatchdog = require("firebase-functions/v2/scheduler").onSchedule({ schedule: "every 5 minutes", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "256MiB", timeoutSeconds: 120, retryCount: 0 }, async () => {
    const fs = admin.firestore(), now = Date.now();
    const today = new Date(now + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const [stale, failed] = await Promise.all([
        fs.collection("paper_builds").where("buildingAt", "<", now - BUILD_STALE).get(),
        fs.collection("paper_builds").where("status", "==", "error").get()
    ]);
    const seen = new Set();
    // papers joined by an older version of the joiner: joined again once (LATER exams only: never on the exam day,
    // when the papers are already printed; 24 Dec 2026 a deploy re-joined every paper of the day)
    try {
        const upcoming = await fs.collection("paper_builds").where("date", ">", today).get();
        for (const d of upcoming.docs) {
            const b = d.data();
            if (b.status !== "ready" || b.buildingAt || !b.groupKey || String(b.sig || "").includes("#" + partsBuild.BUILD_TAG)) continue;
            seen.add(d.id);
            await requestBuild(b.date, b.groupKey, "joined again with the new joiner");
        }
    } catch (e) { console.error("rejoin check", e); }
    // a new KEY RULE (latest save wins, Dec 2026): the papers of the last 10 days and later get their ANSWER KEYS worked
    // out again, once. Key-only: the same files, nothing to print again; results follow the new keys at once.
    try {
        const from = new Date(now + 5.5 * 3600 * 1000 - 10 * 86400e3).toISOString().slice(0, 10);
        const recent = await fs.collection("paper_builds").where("date", ">=", from).get();
        for (const d of recent.docs) {
            const b = d.data();
            if (seen.has(d.id) || b.status !== "ready" || b.buildingAt || !b.groupKey || String(b.serKeySig || "").startsWith(partsBuild.KEY_RULE + "#")) continue;
            seen.add(d.id);
            await requestBuild(b.date, b.groupKey, "answer keys worked out again (new key rule)");
        }
    } catch (e) { console.error("key rule check", e); }
    for (const d of [...stale.docs, ...failed.docs]) {
        const b = d.data();
        if (seen.has(d.id) || !b.date || !b.groupKey || b.date < today) continue;
        seen.add(d.id);
        if (b.buildingAt && b.buildingAt >= now - BUILD_STALE) continue;          // running now
        // failed under an older joiner (e.g. a bug since fixed): one fresh try with the new joiner, the count starts again
        if (b.status === "error" && !b.buildingAt && b.errorTag !== partsBuild.BUILD_TAG) {
            await d.ref.set({ errorTag: partsBuild.BUILD_TAG }, { merge: true });
            await requestBuild(b.date, b.groupKey, "failed with an older joiner: " + (b.reason || ""));
            continue;
        }
        if ((b.buildTries || 0) >= BUILD_TRIES) {
            if (b.buildingAt) await d.ref.set({ buildingAt: admin.firestore.FieldValue.delete(), status: "error", reason: `Joining did not finish after ${BUILD_TRIES} tries${b.reason ? " (" + b.reason + ")" : ""}. Press Rebuild`, updatedAt: now }, { merge: true });
            continue;
        }
        await requestBuild(b.date, b.groupKey, b.buildingAt ? "run did not finish" : "failed: " + (b.reason || ""), true);
    }
});

// ============================================================================
// NOTICE BOARD (admin-meetings.html, see notices.js): urgent notices → phone alert;
// a week after expiry the notice and its files are deleted (meeting minutes are kept as text).
// The cleanup runs on notice / "seen" saves, at most every 6 hours.
// ============================================================================
const noticesSrv = require("./notices");
const noticeOpts = (doc) => ({ document: doc, region: "asia-south1", memory: "512MiB", timeoutSeconds: 300, retry: false });
exports.noticeWritten = onDocumentWritten(noticeOpts("notices/{id}"), async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null, after = event.data.after.exists ? event.data.after.data() : null;
    try {
        if (after && after.priority === "URGENT" && !after.archived && (!before || before.priority !== "URGENT")) await noticesSrv.pushUrgent(admin, event.params.id, after);
    } catch (e) { console.error("notice push", e); }
    try { await noticesSrv.cleanNotices(admin); } catch (e) { console.error("notices cleanup", e); }
});
exports.noticeAckWritten = onDocumentWritten(noticeOpts("notices/{id}/acks/{who}"), async () => {
    try { await noticesSrv.cleanNotices(admin); } catch (e) { console.error("notices cleanup", e); }
});

// ============================================================================
// PHONE ALERTS FOR ERP EVENTS (see push.js): a page saves one small doc in "push_outbox"
// (leave, substitution, duty, exam, syllabus, holiday, results ...); it is sent and deleted.
// pushTopics: a phone joins its groups (class / section / branch), so a whole class costs no reads.
// ============================================================================
const pushSrv = require("./push");
exports.pushOutbox = onDocumentCreated({ document: "push_outbox/{id}", region: "asia-south1", memory: "256MiB", timeoutSeconds: 120, retry: false }, async (event) => {
    const snap = event.data; if (!snap) return;
    try { const r = await pushSrv.sendOutbox(admin, snap.data() || {}); console.log("[push]", snap.data().kind || "", JSON.stringify(r)); }
    catch (e) { console.error("[push] outbox", e); }
    await snap.ref.delete().catch(() => { });
});
// notification history older than 3 days is deleted (see push.js cleanLog)
exports.pushLogCleanup = require("firebase-functions/v2/scheduler").onSchedule({ schedule: "every 6 hours", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "256MiB", timeoutSeconds: 120, retryCount: 0 }, async () => {
    try { const n = await pushSrv.cleanLog(admin); if (n) console.log("[push-log] deleted", n); } catch (e) { console.error("[push-log]", e); }
});
exports.pushTopics = onRequest({ region: "asia-south1", memory: "256MiB", timeoutSeconds: 60, maxInstances: 5, cors: true }, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false }); return; }
    const r = await pushSrv.setTopics(admin, req.body || {});
    res.status(r.status).send(r.json);
});
// "📱 Setup check" test alert to the phone that asks (push.js sendTest)
exports.pushTest = onRequest({ region: "asia-south1", memory: "256MiB", timeoutSeconds: 30, maxInstances: 5, concurrency: 40, cors: true }, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false }); return; }
    let body = req.body || {};
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const r = await pushSrv.sendTest(admin, String(req.get("Authorization") || "").replace(/^Bearer\s+/i, ""), body);
    res.status(r.status).send(r.json);
});

// ============================================================================
// MEETING REMINDER (see meeting-reminder.js): every 5 minutes, meetings starting in the next
// 20 minutes get ONE phone alert to their audience and are marked reminderSent (never repeated).
// Needs Cloud Scheduler (enabled by the deploy on the Blaze plan).
// ============================================================================
const { onSchedule } = require("firebase-functions/v2/scheduler");
const meetingReminder = require("./meeting-reminder");
exports.meetingReminder = onSchedule({ schedule: "every 5 minutes", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "256MiB", timeoutSeconds: 120, retryCount: 0 }, async () => {
    try { const r = await meetingReminder.remindMeetings(admin, pushSrv.sendOutbox); if (r.reminded.length) console.log("[meeting-reminder]", JSON.stringify(r)); }
    catch (e) { console.error("[meeting-reminder]", e); }
});

// ============================================================================
// STUDENT RESULTS (see student-results.js): marks, ranks, leaderboard and the own
// question-wise report are worked out here when a student taps. Keys and other
// students' answer sheets never reach the student app. Saved copies are dropped
// whenever their answer sheets, key or paper group change (always live).
// ============================================================================
const studentResultsSrv = require("./student-results");
let studentResultsHandle = null;
exports.studentResults = onRequest({
    region: "asia-south1",
    memory: "512MiB",
    timeoutSeconds: 60,
    maxInstances: 10,
    concurrency: 80,
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    if (!studentResultsHandle) studentResultsHandle = studentResultsSrv.createStudentResults({ admin });
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const r = await studentResultsHandle(tok, req.body || {});
    res.status(r.status).send(r.json);
});
// online exam: check-in + device signals for the invigilator screen (functions/exam-live.js)
const examLiveSrv = require("./exam-live");
let examLiveHandle = null;
exports.examLive = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 20,
    concurrency: 80,
    cors: true
}, async (req, res) => {
    if (!examLiveHandle) examLiveHandle = examLiveSrv.createExamLive({ admin, sendPush: (d) => pushSrv.sendOutbox(admin, d) });
    // Safe Exam Browser downloads the exam settings for a one-time pass (sebs://…/examLive?seb=1&c=…)
    if (req.method === "GET" && req.query && req.query.seb) {
        const r = await examLiveHandle.sebFile(req.query);
        res.set("Cache-Control", "no-store");
        if (r.seb) { res.set("Content-Type", "application/seb"); res.set("Content-Disposition", 'attachment; filename="minerva-exam.seb"'); res.status(200).send(r.seb); }
        else res.status(r.status).type("text/plain").send(r.text);
        return;
    }
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    let body = req.body || {};
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const r = await examLiveHandle(tok, body);
    res.status(r.status).send(r.json);
});
// our own online exam screen: locked paper, start key + own order, answers with versions (functions/online-exam.js)
const onlineExamSrv = require("./online-exam");
let onlineExamHandle = null;
exports.onlineExam = onRequest({
    region: "asia-south1",
    memory: "1GiB",
    timeoutSeconds: 60,
    maxInstances: 50,            // up to about 2000 students at the same moment
    concurrency: 40,
    cors: true
}, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    if (!onlineExamHandle) onlineExamHandle = onlineExamSrv.createOnlineExam({ admin });
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    let body = req.body || {};
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const r = await onlineExamHandle(tok, body);
    res.status(r.status).send(r.json);
});
// online exam: attempts not submitted by their end time (+ extra minutes) are submitted by the server with the
// answers it has, so their answer sheet and result appear like everyone else's
exports.onlineExamFinish = onSchedule({ schedule: "every 5 minutes", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 240 }, async () => {
    if (!onlineExamHandle) onlineExamHandle = onlineExamSrv.createOnlineExam({ admin });
    const done = await onlineExamHandle.finishOpen();
    if (done.length) console.log("[online-exam] finished by the server:", done.length);
});
// IT Security: study-hours lock for the institute PCs (functions/it-security.js)
//   POST + login: the admin page / delegated staff;  GET ?b=BRANCH&k=KEY[&seb=1]: the PCs
const itSecuritySrv = require("./it-security");
let itSecurityHandle = null;
exports.itSecurity = onRequest({
    region: "asia-south1",
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 20,
    concurrency: 80,
    cors: true
}, async (req, res) => {
    if (!itSecurityHandle) itSecurityHandle = itSecuritySrv.createItSecurity({ admin });
    try {
        if (req.method === "GET") {
            const r = await itSecurityHandle.get(req.query || {});
            res.set("Cache-Control", "no-store");
            if (r.seb) {
                res.set("Content-Type", "application/seb");
                res.set("Content-Disposition", 'attachment; filename="minerva-study.seb"');
                res.set("X-Seb-Version", String(r.version));
                res.status(200).send(r.seb);
            } else res.status(r.status).send(r.json);
            return;
        }
        if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
        const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        let body = req.body || {};
        if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
        const r = await itSecurityHandle.post(tok, body);
        res.status(r.status).send(r.json);
    } catch (e) {
        console.error("[it-security]", e);
        res.status(500).send({ ok: false, message: "Server error, please try again." });
    }
});
const resultsForgetOpts = (doc) => ({ document: doc, region: "asia-south1", memory: "256MiB", timeoutSeconds: 60, retry: false });
const resultsForget = async (ids) => {
    for (const g of [...new Set(ids.filter(Boolean))]) {
        try { await studentResultsSrv.forgetGroup(admin, g); } catch (e) { console.warn("[results-cache]", g, e.message); }
    }
};
exports.resultsCacheSheet = onDocumentWritten(resultsForgetOpts("omr_submissions/{id}"), async (event) => {
    const b = event.data.before.exists ? event.data.before.data() : {}, a = event.data.after.exists ? event.data.after.data() : {};
    await resultsForget([b.groupId, a.groupId]);
});
exports.resultsCacheKey = onDocumentWritten(resultsForgetOpts("exam_answer_keys/{id}"), async (event) => {
    await resultsForget([String(event.params.id).replace(/__S[A-Z]$/, "")]);
});
exports.resultsCachePaperGroup = onDocumentWritten(resultsForgetOpts("admin_paper_groups/{id}"), async (event) => {
    await resultsForget([event.params.id]);
});

// ---------- SERIES FROM THE SEATING PLAN (series-seating.js) ----------
// a seating room, a question paper or a paper group of a date changed: work that date's series out again (until the lock)
const seriesOpts = (doc) => ({ document: doc, region: "asia-south1", memory: "512MiB", timeoutSeconds: 300, retry: false });
const seriesDateOf = (event) => { const a = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null; const b = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null; return (a || b || {}); };
exports.seriesOnSeating = onDocumentWritten(seriesOpts("exam_seating_rooms/{id}"), async (event) => {
    const d = seriesDateOf(event);
    if (!d.date || !d.center) return;
    await seriesSeating.debounced(d.center, d.date, "seating changed");
});
const seriesOnPapers = (onlyDharamshala) => async (event) => {
    const d = seriesDateOf(event);
    if (!d.date) return;
    for (const c of await seriesSeating.centresOf(d.date, onlyDharamshala)) await seriesSeating.debounced(c, d.date, "papers changed");
};
exports.seriesOnPapers = onDocumentWritten(seriesOpts("question_papers/{id}"), seriesOnPapers(false));
exports.seriesOnPapersDharamshala = onDocumentWritten(seriesOpts("dharamshala_question_papers/{id}"), seriesOnPapers(true));
exports.seriesOnPaperGroups = onDocumentWritten(seriesOpts("admin_paper_groups/{id}"), seriesOnPapers(undefined));
// series used per date changed (exam_settings/series_use, e.g. 21 Dec: A–C only): every branch of that date again
exports.seriesUseOnWrite = onDocumentWritten(seriesOpts("exam_settings/series_use"), async (event) => {
    const b = (event.data.before.exists && event.data.before.data().dates) || {}, a = (event.data.after.exists && event.data.after.data().dates) || {};
    const dates = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((d) => String(a[d] || "") !== String(b[d] || "") && /^\d{4}-\d{2}-\d{2}$/.test(d));
    for (const d of dates) for (const c of await seriesSeating.centresOf(d)) await seriesSeating.recompute(c, d, "series used changed");
});

// ---------- SCHOOL DUTIES / AUTHORISED LEAVES: ONE SUMMARY PER MONTH (special-leave-months.js) ----------
// The attendance page read every leave of the session (~730 documents per visit). Each change is copied into
// <prefix>special_leaves_months/<YYYY-MM>; the page reads those few documents once __status says ready.
const splMonths = require("./special-leave-months");
splMonths.PREFIXES.forEach((prefix) => {
    exports["splMonths_" + (prefix.replace(/[^a-zA-Z0-9]/g, "") || "main")] = onDocumentWritten({
        document: `${prefix}special_leaves/{id}`, region: "asia-south1", memory: "256MiB", timeoutSeconds: 60, retry: true
    }, async (event) => {
        const b = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null;
        const a = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
        await splMonths.onWrite(admin.firestore(), prefix, event.params.id, b && b.date, a && a.date);
    });
});
// hourly: builds the summaries when there is no complete copy yet (first run after deploy), and again once a day
exports.splMonthsEnsure = onSchedule({ schedule: "every 60 minutes", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 300, retryCount: 0 }, async () => {
    for (const p of splMonths.PREFIXES) {
        try { const r = await splMonths.ensure(admin.firestore(), p, Date.now()); if (r) console.log("[splMonths] built", p || "(main)", JSON.stringify(r)); }
        catch (e) { console.error("[splMonths] build failed", p || "(main)", e); }
    }
});

// staff geo attendance: check in / out with location + face check (functions/staff-geo.js, staff-checkin.html,
// admin-staff-leaves.html → 📍 Geo attendance)
const staffGeoSrv = require("./staff-geo");
let staffGeoHandle = null;
const staffGeoMake = () => staffGeoHandle || (staffGeoHandle = staffGeoSrv.createStaffGeo({
    db: admin.firestore(),
    verifyIdToken: (t) => admin.auth().verifyIdToken(t, true),
    serverTs: () => admin.firestore.FieldValue.serverTimestamp()
}));
exports.staffGeo = onRequest({ region: "asia-south1", memory: "256MiB", timeoutSeconds: 30, maxInstances: 10, concurrency: 40, cors: true }, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send({ ok: false, message: "Use POST" }); return; }
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    let body = req.body || {};
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const r = await staffGeoMake().handle(tok, body);
    res.set("Cache-Control", "no-store");
    res.status(r.status).send(r.json);
});
// punch selfies are kept 90 days
exports.staffGeoCleanup = require("firebase-functions/v2/scheduler").onSchedule({ schedule: "every day 03:10", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "256MiB", timeoutSeconds: 300, retryCount: 0 }, async () => {
    const n = await staffGeoMake().cleanup();
    if (n) console.log(`[staff-geo] ${n} old selfies deleted`);
});

// ============================================================================
// ROSTER CACHE (Firebase cost fix — see roster-cache.js). Keeps a small sharded copy of
// each branch's student roster so the heavy pages can read ~8 docs instead of ~2,800.
// Only reads students and writes roster_cache; never writes students. Pages are switched
// to read it in a later change, so this is safe to deploy on its own.
// ============================================================================
const { createRosterCache } = require("./roster-cache");
const rosterCache = createRosterCache({ admin });
const rosterCacheOpts = { region: "asia-south1", memory: "256MiB", timeoutSeconds: 60, retry: false };
exports.rosterCacheGhumarwin = onDocumentWritten({ document: "students/{id}", ...rosterCacheOpts }, (event) => rosterCache.onWrite("", event));
exports.rosterCacheDharamshala = onDocumentWritten({ document: "dharamshala_students/{id}", ...rosterCacheOpts }, (event) => rosterCache.onWrite("dharamshala_", event));
// on-demand fill / self-heal, owner only (rarely needed — the nightly job below does it automatically)
exports.rosterCacheRebuild = onRequest({ region: "asia-south1", memory: "512MiB", timeoutSeconds: 180, cors: true }, async (req, res) => {
    const m = String(req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
    const r = await rosterCache.rebuild(m ? m[1] : null);
    res.set("Cache-Control", "no-store");
    res.status(r.status).send(r.json);
});
// nightly: fill the cache the first time and self-heal any drift, with no manual step
exports.rosterCacheNightly = require("firebase-functions/v2/scheduler").onSchedule(
    { schedule: "every day 02:40", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 300, retryCount: 0 },
    async () => { const c = await rosterCache.rebuildAll(); console.log("[roster-cache] nightly rebuild", JSON.stringify(c)); }
);
