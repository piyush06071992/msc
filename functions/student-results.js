// =====================================================================================
// STUDENT RESULTS: worked out on the server, only when a student taps
//
// The student app never gets answer keys or other students' answer sheets. The server reads them,
// uses the same marks rules as the Evaluator (shared/exam-score.js + shared/omr-qreport.js, copied
// from the site files at every deploy), and sends back only:
//   list   -> my exams: my marks, subject marks, my section rank and (clubbed papers) whole-paper rank
//   board  -> leaderboard of my section, or of the whole paper (all sections / branches), on tap
//   detail -> my own question-wise report + my own OMR picture, on tap
//
// Saved copy: one paper is worked out once and kept in results_cache/{paper} (server only: students
// cannot read it). Any change to its answer sheets or key deletes the copy (triggers in index.js),
// so the next tap works it out again: always live, no admin step. Only exams before today are shown, and an online
// exam (our own exam screen) from the end of the exam for everyone (its answer sheets carry online.resultAt).
// =====================================================================================
require("./shared/exam-score.js");
require("./shared/omr-qreport.js");
const ExamScore = globalThis.ExamScore, MinervaQ = globalThis.MinervaQ;

const VERSION = 2;                       // bump to rebuild every saved copy after a rules change here
const U = (x) => String(x === undefined || x === null ? "" : x).trim().toUpperCase();
const todayIST = (now) => new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
const branchOfPrefix = (p) => p ? p.replace(/_+$/, "").split("_")[0].toUpperCase() : "GHUMARWIN";
const validColl = (c) => /^[a-z0-9_]{0,40}students$/.test(c || "");
const chunks = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
const r2 = (x) => +Number(x || 0).toFixed(2);

// question rows of one range (same as the Evaluator's evRange)
function range(sc, st) {
    const o = { obt: 0, max: 0, attempted: 0, correct: 0, wrong: 0 };
    (sc && sc.rows || []).forEach(r => {
        if (r.q < +st.start || r.q > +st.end) return;
        o.obt += r.marks; o.max += r.max;
        if (r.at && r.status !== "drop") { o.attempted++; if (r.ok) o.correct++; else o.wrong++; }
    });
    return o;
}
function directStat(sub, subject) {
    const m = (sub && sub.directStats) || {}, u = U(subject);
    const e = Object.entries(m).find(([k]) => U(k) === u);
    return m[subject] || m[u] || (e ? e[1] : null);
}
// the student's key: series key over the paper's key (same as the Evaluator)
function keyOf(keyData, sk, sub) {
    const s = ExamScore.keyFor(sk || {}, sub.groupId, sub);
    return s ? { ...keyData, answers: s.answers || keyData.answers, structure: (s.structure && s.structure.length) ? s.structure : keyData.structure,
        bonusConfig: s.bonusConfig || keyData.bonusConfig, choiceRules: s.choiceRules || keyData.choiceRules } : keyData;
}
// marks of one student: a copy of the Evaluator's results screen calculation
function scoreStudent(sub, keyData, sk, structure, optSubs, stuOpt) {
    const directMaxMarks = keyData.directMaxMarks || {};
    const s = {}, m = {}, bd = {};
    let tot = 0, max = 0;
    if (sub.isDirectImport === true) {
        const directScores = sub.directScores || {}, seen = new Set();
        const maxOf = (subj) => {
            const dm = directMaxMarks[subj] !== undefined ? directMaxMarks[subj] : directMaxMarks[U(subj)];
            if (dm !== undefined && dm !== "" && !isNaN(Number(dm))) return Number(dm);
            return structure.filter(x => x.subject === subj).reduce((t, x) => t + Number(x.isDirect ? x.maxMarks : ((x.correctMarks !== undefined ? x.correctMarks : 4) * (x.end - x.start + 1))) || 0, 0);
        };
        structure.forEach(sec => {
            if (seen.has(sec.subject)) return; seen.add(sec.subject);
            if (optSubs.includes(U(sec.subject)) && stuOpt !== U(sec.subject)) { s[sec.subject] = "—"; return; }
            const raw = directScores[sec.subject];
            const exempt = (raw && typeof raw === "object" && raw.value === "N/A") || U(raw) === "N/A";
            if (exempt) { s[sec.subject] = `N/A (${(raw && typeof raw === "object" && raw.reason) || "Exempt"})`; return; }
            const mx = maxOf(sec.subject); max += mx; m[sec.subject] = Number(mx || 0);
            const v = raw !== undefined && raw !== "ABSENT" ? Number(raw) || 0 : 0;
            s[sec.subject] = r2(v); tot += v;
            const ds = directStat(sub, sec.subject);
            if (ds) bd[sec.subject] = { attempted: ds.attempted !== undefined ? ds.attempted : "—", correct: ds.correct !== undefined ? ds.correct : "—", incorrect: ds.wrong !== undefined ? ds.wrong : "—" };
        });
    } else {
        const sc = MinervaQ.score(keyOf(keyData, sk, sub), sub.responses || {}, sub.marksOverride || {});
        bd.__rows = sc.rows;                  // taken out again by the caller (never saved)
        structure.forEach(sec => {
            if (optSubs.includes(U(sec.subject || "UNKNOWN")) && stuOpt !== U(sec.subject || "UNKNOWN")) { s[sec.subject] = "—"; return; }
            const r = range(sc, sec);
            tot += r.obt; max += r.max;
            m[sec.subject] = (m[sec.subject] || 0) + r.max;
            s[sec.subject] = r2((typeof s[sec.subject] === "number" ? s[sec.subject] : 0) + r.obt);
            const p = bd[sec.subject] || { attempted: 0, correct: 0, incorrect: 0 };
            bd[sec.subject] = { attempted: p.attempted + r.attempted, correct: p.correct + r.correct, incorrect: p.incorrect + r.wrong };
        });
    }
    return { s, m, bd, tot: r2(tot), max: r2(max) };
}
// whole-paper figures of each question: how many attempted / got it right, and the online students' time on it
//   qStats[q] = { n: students, a: attempted, c: correct, t: total ms (online), tn: online students with a time }
function addQ(qs, rows, time) {
    (rows || []).forEach(r => {
        if (r.status === "drop") return;
        const x = qs[r.q] || (qs[r.q] = { n: 0, a: 0, c: 0, t: 0, tn: 0 });
        x.n++; if (r.at) { x.a++; if (r.ok) x.c++; }
        const ms = time && +time[r.q];
        if (time) { x.t += ms > 0 ? ms : 0; x.tn++; }
    });
}
// results of a paper are shown from the day after the exam; an online exam's from the end of the exam for everyone
function visible(c, t) {
    if (!c || !c.date || c.superseded) return false;
    const today = todayIST(t);
    return c.date < today || (c.date === today && c.openAt > 0 && t >= c.openAt);
}
function denseRank(rows, score, set) {
    const list = rows.filter(r => !r.can).sort((a, b) => score(b) - score(a));
    let rank = 0, prev = null;
    list.forEach(r => { const t = score(r); if (prev === null || t < prev) rank++; prev = t; set(r, rank); });
    return list.length;
}

function createStudentResults({ admin, now = () => Date.now() }) {
    const db = admin.firestore();
    const inflight = new Map();          // one paper worked out once even when many students tap together
    const prefixOf = (b, own) => (own && own.b === b) ? own.p : (b === "GHUMARWIN" ? "" : b.toLowerCase() + "_");

    // ---------- which paper a saved result belongs to ----------
    async function resolve(gid, own, memo) {
        if (memo.unit[gid] !== undefined) return memo.unit[gid];
        let unit = null;
        const pg = await db.collection("admin_paper_groups").doc(gid).get();
        if (pg.exists) unit = { id: gid, pg: { id: gid, ...pg.data() } };
        else {
            const sch = await db.collection(own.p + "exam_schedules").doc(gid).get();
            if (sch.exists) {
                const d = sch.data(), key = `${own.b}|${U(d.className)}|${U(d.section)}`;
                if (!memo.pgs[d.date]) memo.pgs[d.date] = (await db.collection("admin_paper_groups").where("date", "==", d.date).get()).docs.map(x => ({ id: x.id, ...x.data() }));
                const main = memo.pgs[d.date].find(p => !p.superseded && !p.isExtra && !p.optionalSubject && (p.sectionKeys || []).some(k => U(k) === key));
                unit = main ? { id: main.id, pg: main } : { id: gid, sch: { id: gid, ...d, branch: own.b } };
            }
        }
        memo.unit[gid] = unit;
        return unit;
    }

    // ---------- work out one whole paper (all its students) ----------
    async function build(unit, own) {
        const pg = unit.pg, sch = unit.sch;
        const date = pg ? pg.date : sch.date;
        const keys = pg ? (pg.sectionKeys || []).map(U) : [`${sch.branch}|${U(sch.className)}|${U(sch.section)}`];
        const branches = [...new Set(keys.map(k => k.split("|")[0]).filter(Boolean))];
        let groupIds = [unit.id];
        if (pg && !pg.isExtra && !pg.optionalSubject) {
            const snaps = await Promise.all(branches.map(b => db.collection(prefixOf(b, own) + "exam_schedules").where("date", "==", date).get().catch(() => null)));
            snaps.forEach((sn, i) => sn && sn.forEach(d => { const x = d.data(); if (keys.includes(`${branches[i]}|${U(x.className)}|${U(x.section)}`)) groupIds.push(d.id); }));
        }
        groupIds = [...new Set(groupIds)];
        const [kDocs, subSnaps] = await Promise.all([
            Promise.all(groupIds.map(g => db.collection("exam_answer_keys").doc(g).get())),
            Promise.all(chunks(groupIds, 10).map(c => db.collection("omr_submissions").where("groupId", "in", c).get()))
        ]);
        const kd = { answers: {}, structure: [], bonusConfig: {}, directMaxMarks: {} };
        kDocs.forEach(k => {
            if (!k.exists) return; const x = k.data();
            if (x.answers && Object.keys(x.answers).length) kd.answers = x.answers;
            if (x.structure && x.structure.length) kd.structure = x.structure;
            if (x.directMaxMarks && Object.keys(x.directMaxMarks).length) kd.directMaxMarks = { ...kd.directMaxMarks, ...x.directMaxMarks };
            if (x.bonusConfig && Object.keys(x.bonusConfig).length) kd.bonusConfig = { ...kd.bonusConfig, ...x.bonusConfig };
            if (Array.isArray(x.choiceRules) && x.choiceRules.length) kd.choiceRules = x.choiceRules;
        });
        const subsBC = {}, subsR = {};
        const allSubs = [];
        subSnaps.forEach(sn => sn.forEach(d => { const x = { ...d.data(), __id: d.id }, r = U(x.rollNo); allSubs.push(x); subsR[r] = x; if (x.center) subsBC[U(x.center) + "|" + r] = x; }));
        const sk = {}; await ExamScore.loadSeriesKeys(db, allSubs, sk);
        const subFor = (b, roll) => subsBC[`${b}|${roll}`] || ((x) => x && (!x.center || U(x.center) === b) ? x : undefined)(subsR[roll]);
        let structure = kd.structure || [];
        if (!structure.length && Object.keys(kd.directMaxMarks).length) structure = Object.keys(kd.directMaxMarks).map(s => ({ subject: s, isDirect: true, maxMarks: kd.directMaxMarks[s] }));

        // students of the paper's sections + their optional subjects
        const byBC = {};
        keys.forEach(k => { const [b, c, s] = k.split("|"); (byBC[b + "|" + c] = byBC[b + "|" + c] || new Set()).add(s); });
        const rows = [], qStats = {};
        let openAt = 0;
        await Promise.all(Object.entries(byBC).map(async ([bc, secs]) => {
            const [b, cls] = bc.split("|"), p = prefixOf(b, own);
            const variants = [...new Set([cls, cls.toLowerCase()])];
            const [stuSnaps, stSnap] = await Promise.all([
                Promise.all(variants.map(v => db.collection(p + "students").where("className", "==", v).get().catch(() => null))),
                db.collection(p + "institute_structure").get().catch(() => null)
            ]);
            const optBySec = {};
            if (stSnap) stSnap.forEach(d => { const x = d.data(); if (U(x.className) === cls) optBySec[U(x.sectionName || x.section)] = (x.optionalSubjects || []).map(U); });
            const seen = new Set();
            stuSnaps.forEach(sn => sn && sn.forEach(d => {
                if (seen.has(d.id)) return; seen.add(d.id);
                const st = d.data(), sec = U(st.section), roll = U(st.rollNo);
                if (st.admissionStatus === "PENDING" || !secs.has(sec) || !roll) return;
                const sub = subFor(b, roll);
                if (!sub) return;                                   // no saved result: not in the results
                if (pg && pg.isExtra && !(pg.onlyStudentIds || []).includes(d.id)) return;
                if (st.isActive === false && (!st.statusChangeDate || date >= st.statusChangeDate)) return;
                const row = { b, coll: p + "students", sid: d.id, roll, name: String(st.name || ""), cls: String(st.className || ""), sec: String(st.section || ""),
                    sub: sub.__id, dir: sub.isDirectImport === true, can: sub.isCancelled === true, why: sub.isCancelled ? String(sub.cancelReason || "Cancelled by Administration") : "" };
                if (row.can) Object.assign(row, { s: {}, m: {}, bd: {}, tot: 0, max: 0 });
                else {
                    Object.assign(row, scoreStudent(sub, kd, sk, structure, optBySec[sec] || [], U(st.optionalSubject)));
                    addQ(qStats, row.bd.__rows, sub.online && sub.online.time); delete row.bd.__rows;
                }
                if (sub.online) { row.on = 1; openAt = Math.max(openAt, +sub.online.resultAt || 0); }
                row.pct = row.max > 0 ? +((row.tot / row.max) * 100).toFixed(1) : 0;
                rows.push(row);
            }));
        }));
        const allN = denseRank(rows, r => r.tot, (r, k) => { r.r = k; });
        const secs = {};
        rows.forEach(r => (secs[`${r.b}|${U(r.cls)}|${U(r.sec)}`] = secs[`${r.b}|${U(r.cls)}|${U(r.sec)}`] || []).push(r));
        const secN = {};
        Object.entries(secs).forEach(([k, list]) => { secN[k] = denseRank(list, r => r.tot, (r, n) => { r.sr = n; }); });
        const subjects = [...new Set(structure.map(s => s.subject))];
        return {
            v: VERSION, unitId: unit.id, groupIds, date, superseded: !!(pg && pg.superseded),
            examType: String((pg && pg.examType) || (sch && sch.type) || "EXAM"),
            title: (pg && pg.combinedCode ? pg.combinedCode + " · " : "") + subjects.join(" + "),
            subjects, clubbed: keys.length > 1, allN, secN, rows, builtAt: now(),
            openAt, qStats
        };
    }
    async function cacheFor(unit, own, have) {
        if (have && have.v === VERSION) return have;
        if (inflight.has(unit.id)) return inflight.get(unit.id);
        const p = (async () => {
            const c = await build(unit, own);
            await db.collection("results_cache").doc(unit.id).set(c);
            return c;
        })();
        inflight.set(unit.id, p);
        try { return await p; } finally { inflight.delete(unit.id); }
    }
    // a saved copy -> unit (to rebuild it after a change)
    async function unitOfCache(id, own, memo) { return resolve(id, own, memo); }

    async function me(coll, sid) {
        const d = await db.collection(coll).doc(sid).get();
        if (!d.exists) return null;
        const st = d.data(), p = coll.slice(0, -"students".length);
        return { st, p, b: branchOfPrefix(p), roll: U(st.rollNo) };
    }
    const mine = (c, coll, sid) => (c.rows || []).find(r => r.coll === coll && r.sid === sid);
    const scopeOf = (r) => `${r.b}|${U(r.cls)}|${U(r.sec)}`;

    // ---------- actions ----------
    async function list(coll, sid) {
        const who = await me(coll, sid);
        if (!who || !who.roll) return [];
        const own = { b: who.b, p: who.p }, today = todayIST(now());
        const rollVals = [...new Set([who.roll, who.st.rollNo, /^\d+$/.test(who.roll) ? Number(who.roll) : null].filter(v => v !== null && v !== undefined && v !== ""))].slice(0, 10);
        const subs = (await db.collection("omr_submissions").where("rollNo", "in", rollVals).get()).docs.map(d => d.data())
            .filter(x => !x.center || U(x.center) === who.b);
        const gids = [...new Set(subs.map(x => x.groupId).filter(Boolean))];
        const caches = {};               // unitId -> saved copy
        const gidUnit = {};
        for (const c of chunks(gids, 10)) {
            const sn = await db.collection("results_cache").where("groupIds", "array-contains-any", c).get();
            sn.forEach(d => { const x = d.data(); caches[d.id] = x; (x.groupIds || []).forEach(g => { gidUnit[g] = d.id; }); });
        }
        const memo = { unit: {}, pgs: {} };
        const out = [];
        const units = {};
        for (const g of gids) {
            if (gidUnit[g] && caches[gidUnit[g]] && caches[gidUnit[g]].v === VERSION) { units[gidUnit[g]] = true; continue; }
            const u = await resolve(g, own, memo);
            if (!u) continue;
            const date = u.pg ? u.pg.date : u.sch.date;
            if (!date || date > today || (u.pg && u.pg.superseded)) continue;      // today's: only an online exam that has ended (below)
            if (!caches[u.id] || caches[u.id].v !== VERSION) caches[u.id] = await cacheFor(u, own, null);
            units[u.id] = true;
        }
        Object.keys(units).forEach(id => {
            const c = caches[id];
            if (!visible(c, now())) return;
            const r = mine(c, coll, sid);
            if (!r) return;
            const ranks = {};
            if (!r.can && r.sr) ranks.SEC = { rank: r.sr, outOf: (c.secN || {})[scopeOf(r)] || 0, label: `Section ${r.cls} ${r.sec}`, scope: "SEC" };
            if (!r.can && c.clubbed && r.r) ranks.ALL = { rank: r.r, outOf: c.allN || 0, label: "Whole paper (all sections and branches)", scope: "ALL" };
            out.push({ id, date: c.date, examType: c.examType, title: c.title, subjects: c.subjects, clubbed: !!c.clubbed,
                rollNo: r.roll, name: r.name, className: r.cls, section: r.sec,
                isCancelled: r.can, cancelReason: r.why, isDirect: r.dir,
                subjectScores: r.s, subjectMax: r.m, subjectBreakdown: r.bd, total: r.tot, max: r.max, pct: r.pct,
                ranks, hasDetails: !r.dir && !r.can });
        });
        return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    }
    async function cacheById(id, coll, sid) {
        const who = await me(coll, sid);
        if (!who) return {};
        const own = { b: who.b, p: who.p };
        const d = await db.collection("results_cache").doc(id).get();
        let c = d.exists ? d.data() : null;
        if (!c || c.v !== VERSION) {
            const u = await unitOfCache(id, own, { unit: {}, pgs: {} });
            if (!u) return {};
            c = await cacheFor(u, own, null);
        }
        if (!visible(c, now())) return {};
        return { c, r: mine(c, coll, sid), own };
    }
    async function board(id, scope, coll, sid) {
        const { c, r } = await cacheById(id, coll, sid);
        if (!c || !r) return null;               // only a student of that paper sees its leaderboard
        const whole = scope === "ALL" && c.clubbed;
        const list = (c.rows || []).filter(x => !x.can && (whole || scopeOf(x) === scopeOf(r)));
        list.sort((a, b) => (whole ? a.r - b.r : a.sr - b.sr) || a.name.localeCompare(b.name));
        return {
            examType: c.examType, title: c.title, date: c.date, subjects: c.subjects, scope: whole ? "ALL" : "SEC",
            label: whole ? "Whole paper (all sections and branches)" : `Section ${r.cls} ${r.sec}`, clubbed: !!c.clubbed,
            rows: list.map(x => ({ rank: whole ? x.r : x.sr, name: x.name, rollNo: x.roll, className: x.cls, section: x.sec, center: x.b,
                total: x.tot, max: x.max, pct: x.pct, subjectScores: x.s, me: x.coll === coll && x.sid === sid }))
        };
    }
    async function detail(id, coll, sid) {
        const { c, r } = await cacheById(id, coll, sid);
        if (!c || !r || r.dir || r.can || !r.sub) return null;
        const sd = await db.collection("omr_submissions").doc(r.sub).get();
        if (!sd.exists) return null;
        const sub = sd.data();
        const kDocs = await Promise.all((c.groupIds || []).map(g => db.collection("exam_answer_keys").doc(g).get()));
        const kd = { answers: {}, structure: [], bonusConfig: {}, directMaxMarks: {} };
        kDocs.forEach(k => {
            if (!k.exists) return; const x = k.data();
            if (x.answers && Object.keys(x.answers).length) kd.answers = x.answers;
            if (x.structure && x.structure.length) kd.structure = x.structure;
            if (x.bonusConfig && Object.keys(x.bonusConfig).length) kd.bonusConfig = { ...kd.bonusConfig, ...x.bonusConfig };
            if (Array.isArray(x.choiceRules) && x.choiceRules.length) kd.choiceRules = x.choiceRules;
        });
        const sk = {}; await ExamScore.loadSeriesKeys(db, [sub], sk);
        const sc = MinervaQ.score(keyOf(kd, sk, sub), sub.responses || {}, sub.marksOverride || {});
        const tm = (sub.online && sub.online.time) || null, qs = c.qStats || {};
        const rows = sc.rows.map(x => {
            const o = { q: x.q, s: x.subject, r: x.resp === undefined ? "" : String(x.resp), k: x.key === undefined || x.key === null ? "" : String(x.key), st: x.status, m: r2(x.marks) };
            if (tm) o.t = Math.round((+tm[x.q] || 0) / 1000);                                        // my seconds on it
            const g = qs[x.q];
            if (g && g.n) { o.cp = Math.round(g.c / g.n * 100); if (g.tn) o.ct = Math.round(g.t / g.tn / 1000); }   // % of the paper right, their average seconds
            return o;
        });
        let scanUrl = "";
        if (sub.scanPath) {
            try {        // a download link of MY picture only (same kind of link the Evaluator opens)
                const bucket = admin.storage().bucket(), f = bucket.file(sub.scanPath);
                const [meta] = await f.getMetadata();
                let tok = ((meta.metadata || {}).firebaseStorageDownloadTokens || "").split(",")[0];
                if (!tok) { tok = require("crypto").randomUUID(); await f.setMetadata({ metadata: { firebaseStorageDownloadTokens: tok } }); }
                scanUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(sub.scanPath)}?alt=media&token=${tok}`;
            } catch (e) { scanUrl = ""; }          // pictures are kept 7 days
        }
        return { rows, scanUrl, online: !!sub.online };
    }

    // ---------- the web request ----------
    return async function handle(idToken, body) {
        let claims;
        try { claims = await admin.auth().verifyIdToken(String(idToken || "")); }
        catch (e) { return { status: 401, json: { ok: false, message: "Please log in again." } }; }
        const coll = claims.coll, sid = claims.sid;
        if (claims.student !== true || !validColl(coll) || !sid) return { status: 403, json: { ok: false, message: "Students only." } };
        const action = String((body || {}).action || "list"), id = String((body || {}).id || "").slice(0, 200);
        try {
            if (action === "list") return { status: 200, json: { ok: true, exams: await list(coll, String(sid)) } };
            if (!id || id.includes("/")) return { status: 400, json: { ok: false, message: "Missing exam." } };
            if (action === "board") { const b = await board(id, String((body || {}).scope || "SEC"), coll, String(sid)); return b ? { status: 200, json: { ok: true, board: b } } : { status: 404, json: { ok: false, message: "Not available." } }; }
            if (action === "detail") { const d = await detail(id, coll, String(sid)); return d ? { status: 200, json: { ok: true, detail: d } } : { status: 404, json: { ok: false, message: "Not available." } }; }
            return { status: 400, json: { ok: false, message: "Unknown action." } };
        } catch (e) {
            console.error("studentResults", action, e);
            return { status: 500, json: { ok: false, message: "Could not load results. Please try again." } };
        }
    };
}

// a change to answer sheets / a key / a paper group: its saved copies are deleted (worked out again on the next tap)
async function forgetGroup(admin, gid) {
    if (!gid) return 0;
    const db = admin.firestore();
    const sn = await db.collection("results_cache").where("groupIds", "array-contains", String(gid)).get();
    const own = await db.collection("results_cache").doc(String(gid)).get();
    const refs = new Map(); sn.forEach(d => refs.set(d.id, d.ref)); if (own.exists) refs.set(own.id, own.ref);
    if (!refs.size) return 0;
    const b = db.batch(); refs.forEach(r => b.delete(r)); await b.commit();
    return refs.size;
}

module.exports = { createStudentResults, forgetGroup, scoreStudent, VERSION };
