// =====================================================================================
// ONLINE EXAM (our own exam screen, online-exam.html). Used only on a date where Exam Manager → Exam security
// says "Students write on: our own exam screen" (exam_security/{date}.onlineScreen === "own").
//
//   prep   (student, signed in, exam day) -> the paper of the student's section, LOCKED (AES-256-GCM): the questions
//                                            list (types, marks, sections: written by Exam security when saved) + every
//                                            cropped picture. The key is not sent. Downloaded before the start.
//   start  (from the start time, until the last start = start + late entry) -> the key, the student's own question
//                                            order (shuffled within the same subject + section, the same on every
//                                            device), the own end time (own start + duration, at most the close time,
//                                            + the invigilator's extra minutes) and the answers the server already has.
//   save   {ver, st, submit} -> keeps the answers only when ver is newer than the server's. Answers "{n: value}" by the
//                                            number in the paper (the answer key's numbers). Replies with the version it
//                                            holds: the screen says "on server" only for that version.
//   submit (save with submit: true) -> also the submit time and the check code (made from the answers; the student's
//                                            answer sheet shows the same code when the server has the same answers).
//
// Records (branch + session prefix; written only here): online_attempts/{date}_{sid}
// =====================================================================================
const crypto = require("crypto");

const N = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const secKey = (cls, sec) => `${N(cls)}|${N(sec)}`;
const validColl = (c) => /^[a-z0-9_]{0,40}students$/.test(c || "");
const branchOfPrefix = (p) => p ? p.replace(/_+$/, "").split("_")[0].toUpperCase() : "GHUMARWIN";
const IST = 5.5 * 3600e3;
const todayIST = (now) => new Date(now + IST).toISOString().slice(0, 10);
const istMs = (date, hhmm) => {
    const m = String(hhmm || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 0;
    return Date.parse(`${date}T${m[1].padStart(2, "0")}:${m[2]}:00+05:30`);
};
const LATE_GRACE = 2 * 60000;          // a save this long after the end time is kept but marked late

// the check code of a set of answers: the same on the student's screen (online-exam.html checkCode)
function checkCode(ans) {
    const s = Object.keys(ans || {}).filter((n) => ans[n] != null && ans[n] !== "").map(Number).sort((a, b) => a - b).map((n) => `${n}=${ans[n]}`).join(";");
    const h = crypto.createHash("sha256").update(s).digest("hex").slice(0, 8).toUpperCase();
    return h.slice(0, 4) + "-" + h.slice(4);
}
// the student's own order: shuffled within each section (same subject + section), seeded by the paper key + student
function orderFor(questions, keyHex, sid) {
    const seed = crypto.createHmac("sha256", keyHex).update("order:" + sid).digest();
    let a = seed.readUInt32LE(0) || 1;
    const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const groups = [];
    questions.forEach((q) => { let g = groups[groups.length - 1]; if (!g || g.sec !== q.sec) groups.push(g = { sec: q.sec, ns: [] }); g.ns.push(q.n); });
    const out = [];
    groups.forEach((g) => { const x = g.ns.slice(); for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } out.push(...x); });
    return out;
}

// A question picture's width on the printed page, in points (for one text size on every question of the exam screen).
// New crops store img.ppt (picture pixels per printed point). Older crops: drawn at 3 px per point (an A4 page), and
// pictures wider than 1600 px were shrunk to 1600: then the widest piece (a share of the page width) × 595 points.
// (the same rule as online-exam-plan.js ptWidth)
function ptWidth(e) {
    const im = e && e.img; if (!im || !im.w) return 0;
    if (im.ppt > 0) return Math.round(im.w / im.ppt);
    if (im.w < 1599) return Math.round(im.w / 3);
    const pm = Math.max(0, ...((e.pieces || []).map((p) => +p.w || 0)));
    return Math.round(pm ? pm * 595 : im.w / 3);
}

function createOnlineExam({ admin, now = () => Date.now() }) {
    const db = admin.firestore();
    const bundles = new Map();       // pg -> { sig, iv, data }  (built once per instance and paper version)
    // records that do not change during an exam are kept in memory for a short time (fewer database reads per save)
    const memo = new Map();
    function cached(key, ms, load) {
        const t = now(), hit = memo.get(key);
        if (hit && t - hit.at < ms) return hit.p;
        const p = Promise.resolve().then(load);
        memo.set(key, { at: t, p });
        p.catch(() => memo.delete(key));
        if (memo.size > 5000) { for (const [k, v] of memo) if (t - v.at > 600000) memo.delete(k); }
        return p;
    }

    async function who(idToken) {
        let claims;
        try { claims = await admin.auth().verifyIdToken(String(idToken || "")); }
        catch (e) { return { err: { status: 401, json: { ok: false, message: "Please log in again." } } }; }
        const coll = claims.coll, sid = claims.sid;
        if (claims.student !== true || !validColl(coll) || !sid) return { err: { status: 403, json: { ok: false, message: "Students only." } } };
        return { coll, sid, prefix: coll.slice(0, -"students".length) };
    }

    // everything the actions need: the student, the date's security, the section timing, the paper
    async function context(idToken, body) {
        if (body.test && body.seat) return testContextOf(null, String(body.test), body.seat);
        const w = await who(idToken); if (w.err) return w;
        if (body.test) return testContextOf(w, String(body.test));
        return contextOf(w, String(body.date || ""), false);
    }
    // 🧪 TEST RUN (admin-exam → Exam security → Test run): any cropped paper, chosen students, any time. Nothing of the
    // real exam is used or written: no timetable, staging, Exam security or results. test_online_papers/{id} and its
    // attempts are blocked for students by the rules (like online_papers); the result is shown at once after submit.
    async function testContextOf(w, id, seat) {
        if (!/^[A-Za-z0-9_-]{4,60}$/.test(id)) return { err: { status: 400, json: { ok: false, message: "Bad request." } } };
        const t = now();
        const tRef = db.collection("test_online_papers").doc(id);
        const test = await cached("test:" + id, 15000, async () => { const d = await tRef.get(); return d.exists ? d.data() : null; });
        if (!test || !test.active) return { err: { status: 404, json: { ok: false, message: "This test run has ended or was removed." } } };
        // 🎲 demo seats: a made-up roll number + PIN from the admin's seat cards; no student account at all
        if (seat) {
            const roll = String(seat.roll || "").trim(), pin = String(seat.pin || "").trim(), seats = test.seats || {};
            if (!/^\d{3,8}$/.test(roll) || !seats[roll] || String(seats[roll]) !== pin) return { err: { status: 403, json: { ok: false, code: "seat", message: "Wrong roll number or PIN for this test run." } } };
            w = { coll: "seats", sid: "seat_" + roll, prefix: "", seatStu: { rollNo: roll, name: "Seat " + roll, className: "TEST", section: "" } };
        } else if (!(test.who || []).includes(w.coll + "/" + w.sid)) return { err: { status: 403, json: { ok: false, message: "You are not in this test run." } } };
        const stu = w.seatStu || await cached("stu:" + w.coll + "/" + w.sid, 600000, async () => { const d = await db.collection(w.coll).doc(w.sid).get(); return d.exists ? d.data() : null; });
        if (!stu) return { err: { status: 404, json: { ok: false, message: "Student record not found." } } };
        const opRef = db.collection("online_papers").doc(test.pg);
        const op = await cached("op:" + test.pg, 60000, async () => { const d = await opRef.get(); return d.exists ? d.data() : null; });
        const meta = op ? op.meta : null;
        if (!meta || !Array.isArray(meta.questions) || !meta.questions.length) return { err: { status: 409, json: { ok: false, message: "The paper of this test run is not ready." } } };
        const durMs = (+test.durationMin || 60) * 60000, startMs = +test.startMs || t, lastStartMs = +test.lastStartMs || startMs;
        const closeMs = +test.closeMs || (lastStartMs + durMs);
        return { ...w, test: id, testDoc: test, date: test.date || todayIST(t), t, stu, roll: String(stu.rollNo || "").trim(), branch: branchOfPrefix(w.prefix),
            sec: {}, timing: { minSubmitMin: +test.minSubmitMin || 0 }, startMs, endMs: closeMs, durMs, lastStartMs, closeMs,
            pg: { id: test.pg, g: {} }, opRef, op, meta: { ...meta, title: "🧪 " + (test.title || meta.title || "Test run") },
            attRef: tRef.collection("attempts").doc(w.sid), openRef: null, sheetRef: null };
    }
    // marks of a test-run attempt against the paper's answer key (the same marks rules as the Evaluator)
    async function testResult(c, ans, time) {
        require("./shared/exam-score.js"); require("./shared/omr-qreport.js");
        // a demo copy of a paper (✂️ crop practice) is marked with the real paper's key
        const k = await db.collection("exam_answer_keys").doc(String(c.testDoc.keyPg || c.op.demoOf || c.pg.id)).get();
        const key = k.exists ? k.data() : null;
        if (!key || !key.structure || !key.structure.length || !key.answers || !Object.keys(key.answers).length) return { noKey: true };
        const sc = globalThis.MinervaQ.score(key, ans || {}, {});
        const r2 = (x) => +Number(x || 0).toFixed(2), subjects = {};
        Object.keys(sc.subjects).forEach((x) => { const v = sc.subjects[x]; subjects[x] = { obt: r2(v.obt), max: v.max, a: v.attempted, c: v.correct, w: v.wrong }; });
        return { tot: r2(sc.obt), max: sc.max, subjects,
            rows: sc.rows.map((x) => ({ q: x.q, s: x.subject, r: x.resp === undefined ? "" : String(x.resp), k: x.key == null ? "" : String(x.key), st: x.status, m: r2(x.marks), t: Math.round((+(time || {})[x.q] || 0) / 1000) })) };
    }
    // the seat cards' link carries a short code that stays the same when the admin presses "Run again": the newest active run
    async function resolveCode(body) {
        const code = String(body.code || "").toUpperCase();
        if (!/^[A-Z0-9]{4,10}$/.test(code)) return { status: 400, json: { ok: false, message: "Bad link." } };
        const snap = await db.collection("test_online_papers").where("code", "==", code).where("active", "==", true).get();
        let best = null;
        snap.forEach((d) => { const x = d.data(); if (!best || (x.createdAt || 0) > best.createdAt) best = { id: d.id, createdAt: x.createdAt || 0, title: x.title || "" }; });
        if (!best) return { status: 404, json: { ok: false, message: "This test run has ended. Ask the admin for a new one." } };
        return { status: 200, json: { ok: true, id: best.id, title: best.title } };
    }
    // the test runs of this student (the student portal shows a 🧪 button)
    async function myTests(idToken) {
        const w = await who(idToken); if (w.err) return w.err;
        const t = now(), me = w.coll + "/" + w.sid;
        const snap = await db.collection("test_online_papers").where("active", "==", true).get();
        const tests = [];
        snap.forEach((d) => { const x = d.data(); if ((x.who || []).includes(me) && (+x.closeMs || 0) > t - 6 * 3600e3)
            tests.push({ id: d.id, title: x.title || "", startMs: x.startMs, lastStartMs: x.lastStartMs, durationMin: x.durationMin, closeMs: x.closeMs }); });
        return { status: 200, json: { ok: true, tests, now: t } };
    }
    async function contextOf(w, date, anyDay) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { err: { status: 400, json: { ok: false, message: "Bad request." } } };
        const t = now();
        const stu = await cached("stu:" + w.coll + "/" + w.sid, 600000, async () => { const d = await db.collection(w.coll).doc(w.sid).get(); return d.exists ? d.data() : null; });
        if (!stu) return { err: { status: 404, json: { ok: false, message: "Student record not found." } } };
        const roll = String(stu.rollNo || "").trim();
        if (date !== todayIST(t) && !anyDay) return { err: { status: 403, json: { ok: false, message: "This exam is not today." } } };
        const sec = await cached("sec:" + w.prefix + date, 30000, async () => { const d = await db.collection(w.prefix + "exam_security").doc(date).get(); return d.exists ? d.data() : null; });
        if (!sec || sec.onlineScreen !== "own") return { err: { status: 409, json: { ok: false, code: "other", message: "This exam is not on this screen." } } };
        const timing = (sec.sections || {})[secKey(stu.className, stu.section)];
        if (!timing || !timing.start || !timing.end) return { err: { status: 403, json: { ok: false, message: "Your section has no exam time set. Tell your invigilator." } } };
        const startMs = istMs(date, timing.start), endMs = istMs(date, timing.end);
        const durMs = (+timing.durationMin || Math.round((endMs - startMs) / 60000)) * 60000;
        const lastStartMs = timing.lastStart ? istMs(date, timing.lastStart) : startMs;
        const closeMs = timing.closeAt ? istMs(date, timing.closeAt) : endMs;
        // the paper of the student's section (the same paper group rule as the seating plan)
        const branch = branchOfPrefix(w.prefix), want = `${N(branch)}|${N(stu.className)}|${N(stu.section)}`;
        const gs = await cached("pg:" + date, 60000, async () => { const q = await db.collection("admin_paper_groups").where("date", "==", date).get(); const out = []; q.forEach((d) => out.push({ id: d.id, g: d.data() })); return out; });
        let pg = null;
        gs.forEach((d) => { const g = d.g; if (pg || g.superseded || g.isExtra || g.isOptionalPaper || g.optionalSubject) return;
            if ((g.sectionKeys || []).some((k) => { const [b, c, s] = String(k).split("|"); return `${N(b)}|${N(c)}|${N(s)}` === want; })) pg = { id: d.id, g }; });
        if (!pg) return { err: { status: 404, json: { ok: false, message: "No online paper for your section today. Tell your invigilator." } } };
        const opRef = db.collection("online_papers").doc(pg.id);
        const op = await cached("op:" + pg.id, 60000, async () => { const d = await opRef.get(); return d.exists ? d.data() : null; });
        const meta = op ? op.meta : null;
        if (!meta || !Array.isArray(meta.questions) || !meta.questions.length) return { err: { status: 409, json: { ok: false, message: "The online paper is not ready yet. Tell your invigilator." } } };
        const attRef = db.collection(w.prefix + "online_attempts").doc(`${date}_${w.sid}`);
        const openRef = db.collection("online_open").doc(`${w.prefix}${date}_${w.sid}`);
        const sheetRef = db.collection("omr_submissions").doc(`${pg.id}_${roll.toUpperCase()}`);
        return { ...w, date, t, stu, roll, branch, sec, timing, startMs, endMs, durMs, lastStartMs, closeMs, pg, opRef, op, meta, attRef, openRef, sheetRef };
    }

    async function paperKey(c) {
        if (c.op.bundleKey && /^[a-f0-9]{64}$/.test(c.op.bundleKey)) return c.op.bundleKey;
        return db.runTransaction(async (tx) => {
            const d = (await tx.get(c.opRef)).data() || {};
            if (d.bundleKey && /^[a-f0-9]{64}$/.test(d.bundleKey)) return d.bundleKey;
            const k = crypto.randomBytes(32).toString("hex");
            tx.update(c.opRef, { bundleKey: k });
            return k;
        }).then((k) => { c.op.bundleKey = k; return k; });
    }
    // the locked paper: { imgs: { n: "data:image/webp;base64,..." } }, AES-256-GCM (tag at the end, as WebCrypto reads it)
    async function bundleOf(c, keyHex) {
        const qs = c.op.questions || {};
        const sig = c.meta.questions.map((q) => (qs[q.n] && qs[q.n].img && qs[q.n].img.path) || "").join("|") + "|" + keyHex.slice(0, 8);
        const hit = bundles.get(c.pg.id);
        if (hit && hit.raw === sig) return hit;
        const bucket = admin.storage().bucket(), imgs = {};
        await Promise.all(c.meta.questions.map(async (q) => {
            const p = qs[q.n] && qs[q.n].img && qs[q.n].img.path;
            if (!p || !/^online_papers\//.test(p)) return;
            const [buf] = await bucket.file(p).download();
            const mime = /\.jpe?g$/i.test(p) ? "image/jpeg" : /\.png$/i.test(p) ? "image/png" : "image/webp";
            imgs[q.n] = `data:${mime};base64,` + buf.toString("base64");
        }));
        const iv = crypto.randomBytes(12), ci = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
        const enc = Buffer.concat([ci.update(JSON.stringify({ imgs }), "utf8"), ci.final(), ci.getAuthTag()]);
        const out = { sig: crypto.createHash("sha256").update(sig).digest("hex").slice(0, 16), iv: iv.toString("base64"), data: enc.toString("base64"), missing: c.meta.questions.filter((q) => !imgs[q.n]).length };
        bundles.set(c.pg.id, { ...out, raw: sig });
        return out;
    }
    const extraMin = (c) => cached("x:" + c.prefix + c.date + c.sid, 30000, async () => { try { const p = await db.collection(c.prefix + "exam_presence").doc(`${c.date}_${c.sid}`).get(); return Math.max(0, +((p.exists && p.data().extraMin) || 0)); } catch (e) { return 0; } });
    const ownEnd = (c, startedAt, extra) => Math.min(startedAt + c.durMs, Math.max(c.closeMs, c.endMs)) + extra * 60000;

    async function prep(idToken, body) {
        const c = await context(idToken, body); if (c.err) return c.err;
        const key = await paperKey(c);
        const b = await bundleOf(c, key);
        const att = (await c.attRef.get()).data() || null;
        // the admin's attempts screen shows who has the paper on their device (once per student)
        if (!att) await c.attRef.set({ date: c.date, sid: c.sid, pg: c.pg.id, rollNo: c.roll, name: c.stu.name || "", className: c.stu.className || "", section: c.stu.section || "", preparedAt: c.t }, { merge: true });
        return { status: 200, json: { ok: true, pg: c.pg.id, title: c.meta.title || c.pg.g.combinedCode || "", sub: c.meta.sub || "", instructions: c.meta.instructions || "",
            name: c.stu.name || "", rollNo: c.roll, className: c.stu.className || "", section: c.stu.section || "",
            startMs: c.startMs, lastStartMs: c.lastStartMs, durationMin: Math.round(c.durMs / 60000),
            minSubmitMin: +c.timing.minSubmitMin || 0, now: c.t, questions: c.meta.questions.map((q) => ({ ...q, pw: ptWidth((c.op.questions || {})[q.n]) })), bundle: { sig: b.sig, iv: b.iv, data: b.data, missing: b.missing },
            started: !!(att && att.startedAt), submitted: !!(att && att.submittedAt),
            // the invigilator PIN as a protected hash (as the exam devices get it): opens the answers saved on the device
            pin: c.sec.pinHash ? { salt: c.sec.pinSalt, hash: c.sec.pinHash, iter: c.sec.pinIter || 150000 } : null } };
    }

    async function start(idToken, body) {
        const c = await context(idToken, body); if (c.err) return c.err;
        let att = (await c.attRef.get()).data() || null;
        if (!att || !att.startedAt) {
            if (c.t < c.startMs) return { status: 403, json: { ok: false, code: "early", startMs: c.startMs, now: c.t, message: "The exam has not started yet." } };
            if (c.t > c.lastStartMs) return { status: 403, json: { ok: false, code: "late", message: "The time to start this exam is over. Tell your invigilator." } };
            att = { date: c.date, sid: c.sid, pg: c.pg.id, rollNo: c.roll, name: c.stu.name || "", className: c.stu.className || "", section: c.stu.section || "",
                startedAt: c.t, ver: 0, ans: {}, mark: {}, time: {}, saves: 0, ua: String(body.ua || "").slice(0, 160) };
            await c.attRef.set(att, { merge: true });
            // started and not submitted yet: the server finishes it at the end time if the device never submits
            if (c.openRef) await c.openRef.set({ prefix: c.prefix, coll: c.coll, sid: c.sid, date: c.date, endAt: ownEnd(c, att.startedAt, 0) });
        }
        const key = await paperKey(c), extra = await extraMin(c);
        return { status: 200, json: { ok: true, key, order: orderFor(c.meta.questions, key, c.sid), startedAt: att.startedAt, endMs: ownEnd(c, att.startedAt, extra),
            minSubmitAt: att.startedAt + (+c.timing.minSubmitMin || 0) * 60000, now: c.t,
            server: { ver: att.ver || 0, ans: att.ans || {}, mark: att.mark || {}, submittedAt: att.submittedAt || 0, code: att.code || "", ...(c.test && att.result ? { result: att.result } : {}) } } };
    }

    // answers from the device: only known question numbers, short values of answer characters
    function clean(c, st) {
        const ok = new Set(c.meta.questions.map((q) => String(q.n))), ans = {}, mark = {}, time = {};
        const a = (st && st.ans) || {}, m = (st && st.mark) || {}, tm = (st && st.time) || {};
        Object.keys(a).forEach((n) => { const v = String(a[n] == null ? "" : a[n]).toUpperCase(); if (ok.has(n) && v && v.length <= 40 && /^[A-H0-9:.,\-]+$/.test(v)) ans[n] = v; });
        Object.keys(m).forEach((n) => { if (ok.has(n) && m[n]) mark[n] = true; });
        Object.keys(tm).forEach((n) => { const v = Math.round(+tm[n] || 0); if (ok.has(n) && v > 0) time[n] = Math.min(v, 24 * 3600e3); });
        return { ans, mark, time };
    }

    // the answer sheet of a submitted attempt, in the same place as the OMR results (omr_submissions): the Evaluator,
    // Results Hub, key corrections and the students' results use it as they use a checked OMR sheet
    function sheetOf(c, att, upd, by) {
        const a = { ...att, ...upd };
        return {
            groupId: c.pg.id, rollNo: c.roll.toUpperCase(), responses: a.ans || {}, source: "online", series: "", answerKeyId: c.pg.id,
            studentId: c.sid, studentName: c.stu.name || "", className: c.stu.className || "", section: c.stu.section || "",
            center: c.branch, examDate: c.date, checkedBy: "Online exam", updatedAt: c.t,
            online: { startedAt: a.startedAt || 0, submittedAt: a.submittedAt || 0, by, timeUp: !!a.timeUp, late: !!a.submitLate, lateSaves: a.lateSaves || 0,
                code: a.code || "", time: a.time || {}, marked: Object.keys(a.mark || {}).length, saves: a.saves || 0,
                // when the students see the result: the end of the exam for everyone in the section
                resultAt: Math.max(c.closeMs, c.endMs) } };
    }
    // a sheet saved by OMR checking or typed by a teacher, or answers an admin recovered from the device, are never
    // replaced by a later submit
    const sheetFree = (snap) => !snap.exists || (snap.data().source === "online" && !(snap.data().online || {}).recovered);

    async function save(idToken, body) {
        const c = await context(idToken, body); if (c.err) return c.err;
        const ver = Math.floor(+body.ver || 0), submit = body.submit === true;
        const extra = await extraMin(c);
        const out = await db.runTransaction(async (tx) => {
            const snap = await tx.get(c.attRef), att = snap.exists ? snap.data() : null;
            const sheet = submit && att && !att.submittedAt && c.sheetRef ? await tx.get(c.sheetRef) : null;
            if (!att || !att.startedAt) return { status: 409, json: { ok: false, code: "notstarted", message: "Start the exam first." } };
            const endMs = ownEnd(c, att.startedAt, extra), minSubmitAt = att.startedAt + (+c.timing.minSubmitMin || 0) * 60000;
            const base = { ok: true, endMs, minSubmitAt, now: c.t };
            if (att.submittedAt && !submit) return { status: 200, json: { ...base, ver: att.ver || 0, submittedAt: att.submittedAt, code: att.code || "" } };
            if (submit && !att.submittedAt && c.t < minSubmitAt && !body.timeUp) return { status: 403, json: { ...base, ok: false, code: "early", ver: att.ver || 0, message: "Submit is not allowed yet." } };
            const upd = { lastSeenAt: c.t };
            let have = att.ver || 0;
            if (ver > have && !att.submittedAt) {
                const x = clean(c, body.st);
                Object.assign(upd, { ans: x.ans, mark: x.mark, time: x.time, ver, lastSaveAt: c.t, saves: (att.saves || 0) + 1 });
                if (c.t > endMs + LATE_GRACE) { upd.lateSaves = (att.lateSaves || 0) + 1; upd.lastLateAt = c.t; }
                have = ver;
            }
            let code = att.code || "", submittedAt = att.submittedAt || 0;
            if (submit && !att.submittedAt && have === ver) {
                submittedAt = c.t; code = checkCode(upd.ans || att.ans || {});
                Object.assign(upd, { submittedAt, code, timeUp: !!body.timeUp, submitLate: c.t > endMs + LATE_GRACE, deviceSubmitAt: Math.round(+body.deviceAt || 0) || null, by: "student" });
                if (c.test) { /* a test run: no answer sheet, no results (marks below) */ }
                else if (sheet && sheetFree(sheet)) tx.set(c.sheetRef, sheetOf(c, att, upd, "student")); else upd.sheetKept = true;
                if (c.openRef) tx.delete(c.openRef);
            }
            if (Object.keys(upd).length > 1 || c.t - (att.lastSeenAt || 0) > 60000) tx.update(c.attRef, upd);
            return { status: 200, json: { ...base, ver: have, ...(submittedAt ? { submittedAt, code } : {}) }, ans: upd.ans || att.ans || {}, time: upd.time || att.time || {}, result: att.result || null };
        });
        // test run: the marks at once after submit (worked out once, kept on the attempt)
        if (c.test && out.json && out.json.submittedAt) {
            let result = out.result;
            if (!result) { result = await testResult(c, out.ans, out.time); await c.attRef.update({ result }); }
            out.json.result = result;
        }
        delete out.ans; delete out.time; delete out.result;
        return out;
    }

    // every few minutes: attempts whose own end time (+ extra minutes + 3 minutes) has passed without a submit are
    // submitted by the server with the answers it has (the device died, the battery ran out, the page was closed)
    async function finishOpen() {
        const t = now(), done = [];
        const snap = await db.collection("online_open").where("endAt", "<=", t - LATE_GRACE - 60000).limit(300).get();
        for (const d of snap.docs) {
            const o = d.data();
            try {
                if (!validColl(o.coll) || !o.sid) { await d.ref.delete(); continue; }
                const c = await contextOf({ coll: o.coll, sid: o.sid, prefix: o.coll.slice(0, -"students".length) }, o.date, true);
                if (c.err) { await d.ref.delete(); continue; }
                const extra = await extraMin(c);
                const r = await db.runTransaction(async (tx) => {
                    const a = await tx.get(c.attRef), att = a.exists ? a.data() : null;
                    if (!att || !att.startedAt || att.submittedAt) { tx.delete(c.openRef); return "gone"; }
                    const endMs = ownEnd(c, att.startedAt, extra);
                    if (c.t < endMs + LATE_GRACE + 60000) { tx.update(c.openRef, { endAt: endMs }); return "later"; }     // extra minutes given
                    const sheet = await tx.get(c.sheetRef);
                    const upd = { submittedAt: c.t, code: checkCode(att.ans || {}), timeUp: true, by: "server", submitLate: false };
                    if (sheetFree(sheet)) tx.set(c.sheetRef, sheetOf(c, att, upd, "server")); else upd.sheetKept = true;
                    tx.update(c.attRef, upd);
                    tx.delete(c.openRef);
                    return "done";
                });
                if (r === "done") done.push(d.id);
            } catch (e) { console.error("[online-exam] finish", d.id, e.message); }
        }
        return done;
    }

    async function handle(idToken, body) {
        body = body || {};
        try {
            if (body.action === "prep") return await prep(idToken, body);
            if (body.action === "start") return await start(idToken, body);
            if (body.action === "save") return await save(idToken, body);
            if (body.action === "tests") return await myTests(idToken);
            if (body.action === "resolve") return await resolveCode(body);
            return { status: 400, json: { ok: false, message: "Unknown action." } };
        } catch (e) {
            console.error("[online-exam]", body.action, e);
            return { status: 500, json: { ok: false, message: "Exam server problem. Your answers stay on this device." } };
        }
    }
    handle.finishOpen = finishOpen;
    return handle;
}

module.exports = { createOnlineExam, checkCode, orderFor, ptWidth };
