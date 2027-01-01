// exam-audit.js — the "🤖 Check this date" bot (seating page → ☰ → Check this date).
//
// READS ONLY. It changes no seating, series, paper, key or print record. For one exam date and EVERY branch it runs the
// room print code itself (compileSingleRoomPackage, counts mode: no PDF is made) for every room and checks, per student:
//   1. a paper is found (normal / optional paper / optional subject), and its file is a paper uploaded for the student's
//      own class + section, of a paper group the HOD mapped to that section on this date
//   2. the series printed = the series saved beside the seating (exam_series_seats), and the paper file of that series is
//      really uploaded (not Series A printed in its place)
//   3. that paper group has the answer key of that series, with every question answered (written papers need none)
// and per paper: joined papers (teacher parts) are ready and joined from the teachers' latest uploads; no two series are
// the same file or the same key; where the PDF has text, the "Set / Series" MP printed on it is the series it is
// uploaded as (Set 1 / A = Series A …).
// Per branch: a student seated twice, students of today's sections without a seat, room prints / the notice board
// made BEFORE a later change (seats moved, series, paper or key changed), answer key chits downloaded before a key change
// or fewer than the students seated.
// The report names students by roll number and seat only.
const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const letterOf = (s) => { const m = String(s || "").toUpperCase().replace(/SERIES|SET/g, "").replace(/[^A-D]/g, ""); return /^[A-D]$/.test(m) ? m : "A"; };
// same fingerprint as admin-seating-plan.html prSeatSig: who sits where (seat id = student id), in seat-id order
function seatSig(alloc, keep) {
    const lines = Object.keys(alloc || {}).filter((k) => alloc[k] && alloc[k].className && (!keep || keep(k)))
        .map((k) => `${k.toUpperCase()}=${alloc[k].id || alloc[k].rollNo || ""}`).sort();
    let h = 0x811c9dc5;
    const s = lines.join("\n");
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return lines.length + ":" + h.toString(16);
}
// prints of a room: which kinds hold which content (the newest print of a content counts)
const CONTENT = { att: ["att", "bundle", "zip"], omr: ["omr", "bundle", "zip"], qp: ["qp", "qpcopy", "qprows", "qpnames", "qpnamesrows", "bundle", "zip"] };
const CONTENT_NAME = { att: "attendance sheet", omr: "OMR sheets", qp: "question papers" };

function createExamAudit({ admin, compile, loadPdfBytes, isWritten }) {
    const fs = () => admin.firestore();
    const prefixOf = (center) => (norm(center) === "DHARAMSHALA" ? "dharamshala_" : "");      // = compileSingleRoomPackage

    // the "Set / Series" printed on a paper (first two pages); null = no text / not clear
    let pdfjs = null;
    // one read of a paper file: the Set label of every page, the words of the paper (to compare series: the same
    // questions in another order give the same words) and the "Exam Name" on its title page. No text is kept or shown.
    async function analyse(bytes) {
        try {
            if (!pdfjs) pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
            const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
            const pages = {}; let first = "", all = "";
            for (let p = 1; p <= doc.numPages; p++) {
                const c = await (await doc.getPage(p)).getTextContent(); const t = c.items.map((i) => i.str).join(" ").toUpperCase();
                if (p === 1) first = t;
                all += " " + t;
                new Set([...t.matchAll(/\b(?:SET|SERIES)\s*[-:–.]?\s*(?:NO\.?\s*)?\(?\s*([A-D])\b/g)].map((m) => m[1])).forEach((L) => (pages[L] = pages[L] || []).push(p));
            }
            await doc.destroy().catch(() => {});
            // words of 3+ letters, without the Set / Series labels
            const list = all.replace(/\b(?:SET|SERIES)\s*[-:–.]?\s*(?:NO\.?\s*)?\(?\s*[A-D1-4]\b/g, " ").match(/[A-Z]{3,}/g) || [];
            const bag = {}; list.forEach((w) => { bag[w] = (bag[w] || 0) + 1; });
            let h = 0x811c9dc5; const js = list.join(" "); for (let k = 0; k < js.length; k++) { h ^= js.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; }
            // our joined title page: "Exam Name: NT/G13N3/0401" (pieces may come with spaces); only a code like ours counts
            const em0 = all.match(/EXAM\s*NAME\s*:?\s*([A-Z0-9/_\- ]{4,80})/), emc = em0 ? em0[1].replace(/\s+/g, "") : "";
            const em = /^[A-Z]{2,6}\/[A-Z0-9]+\/[A-Z0-9/_\-]*?\d{4}/.test(emc) ? [0, emc.match(/^[A-Z]{2,6}\/[A-Z0-9/_\-]*?\d{4}/)[0]] : null;
            let set = null;
            if (Object.keys(pages).length) set = { main: Object.keys(pages).sort((a, b) => pages[b].length - pages[a].length)[0], pages };
            else {
                const d = new Set([...first.matchAll(/\bSET\s*[-:–.]?\s*(?:NO\.?\s*)?\(?\s*([1-4])\b/g)].map((m) => "ABCD"[+m[1] - 1]));
                if (d.size === 1) { const L = [...d][0]; set = { main: L, pages: { [L]: [1] } }; }
            }
            return { set, bag, words: list.length, order: h, exam: em ? em[1] : "" };
        } catch (e) { return null; }
    }
    async function printedSet(bytes) { const a = await analyse(bytes); return a ? a.set : null; }
    // share of the same words (0..1): the same questions shuffled ≈ 1, another paper of the same subjects ≈ 0.5
    const sameWords = (a, b) => { let s = 0, ta = 0, tb = 0; for (const k in a) { ta += a[k]; s += Math.min(a[k], b[k] || 0); } for (const k in b) tb += b[k]; return s / Math.max(1, ta, tb); };
    const pageList = (ps) => { const out = []; ps.forEach((p) => { const r = out[out.length - 1]; if (r && p === r[1] + 1) r[1] = p; else out.push([p, p]); }); return out.map((r) => r[0] === r[1] ? r[0] : r[0] + "–" + r[1]).join(", "); };

    async function run(date, opts = {}) {
        const started = Date.now(), budget = opts.budgetMs || 480000;
        const report = { date, at: started, centers: [], paperChecks: { setRead: 0, setNoText: 0 } };
        const [roomSnap, pgSnap, serSnap, serUse] = await Promise.all([
            fs().collection("exam_seating_rooms").where("date", "==", date).get(),
            fs().collection("admin_paper_groups").where("date", "==", date).get(),
            fs().collection("exam_series_seats").where("date", "==", date).get(),
            fs().collection("exam_settings").doc("series_use").get().catch(() => null)
        ]);
        const pgs = pgSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((g) => !g.superseded);
        const pgById = Object.fromEntries(pgs.map((g) => [g.id, g]));
        const nSer = (() => { const n = serUse && serUse.exists ? parseInt((serUse.data().dates || {})[date], 10) : 0; return n >= 1 && n <= 4 ? n : 4; })();
        report.seriesUsed = "ABCD".slice(0, nSer);

        // every paper group's keys (A–D) and join status, read once for all branches
        const keyIds = []; pgs.forEach((g) => "ABCD".split("").forEach((L) => keyIds.push(L === "A" ? g.id : `${g.id}__S${L}`)));
        const keys = {};
        for (let i = 0; i < keyIds.length; i += 300) {
            const docs = await fs().getAll(...keyIds.slice(i, i + 300).map((id) => fs().collection("exam_answer_keys").doc(id)));
            docs.forEach((d) => { if (d.exists) keys[d.id] = d.data(); });
        }
        const builds = {};
        if (pgs.length) (await fs().getAll(...pgs.map((g) => fs().collection("paper_builds").doc(g.id)))).forEach((d) => { if (d.exists) builds[d.id] = d.data(); });
        const writtenOf = {};
        for (const g of pgs) { try { writtenOf[g.id] = await isWritten(fs(), g); } catch (e) { writtenOf[g.id] = false; } }

        // ---- per paper group: joins, keys, series files (checked once, reported under each branch that uses it)
        const paperIssues = {};          // pgId -> [{ level, text }]
        const say = (pgId, level, text) => { (paperIssues[pgId] = paperIssues[pgId] || []).push({ level, text }); };
        // the same rule as the seating plan's "out of date" warning (admin-seating-plan.html outdatedOf): parts of THIS
        // paper group (paperGroupId, else the id made from the group key), a part is live while it has a file (a
        // re-upload after a delete keeps the old delete time: Jan 2027 the check read those as removed)
        let dayParts = null;
        const pgOfPart = (x) => x.paperGroupId || ("pg_" + date + "_" + x.groupKey).replace(/[^a-zA-Z0-9_]/g, "_").substring(0, 80);
        const fpOf = (x) => `${x.storagePath || ""}@${x.keyEditedAt || 0}`;
        for (const g of pgs) {
            const b = builds[g.id];
            if (!b) continue;
            if (b.status === "waiting") say(g.id, "problem", `Joined paper NOT READY: ${b.reason || "parts missing"}${(b.missing || []).length ? " (" + b.missing.join(", ") + ")" : ""}`);
            if (b.status === "ready" && b.used && !b.buildingAt) {
                if (!dayParts) { dayParts = {}; (await fs().collection("paper_parts").where("date", "==", date).get()).forEach((d) => { dayParts[d.id] = d.data(); }); }
                const out = new Set(), name = (x) => String((x && x.subject) || "?") + (x && x.series && x.series !== "A" ? " (Series " + x.series + ")" : "");
                Object.entries(dayParts).forEach(([id, x]) => {
                    if (pgOfPart(x) !== g.id || !x.storagePath) return;
                    if (b.used[id] === undefined) out.add(name(x) + " added");
                    else if (b.used[id] !== fpOf(x)) out.add(name(x) + " changed");
                    else if (x.copiedFrom && dayParts[x.copiedFrom] && dayParts[x.copiedFrom].storagePath && fpOf(dayParts[x.copiedFrom]) !== fpOf(x)) out.add(name(x) + " (shared paper) changed");
                });
                Object.keys(b.used).forEach((id) => { if (!(dayParts[id] && dayParts[id].storagePath)) out.add(name(dayParts[id] || { subject: id }) + " removed"); });
                if (out.size) say(g.id, "problem", `Joined paper is OLDER than the teachers' uploads (${[...out].join(", ")} after the join): press "Join again" in Manage Uploads, then reprint`);
            }
            // a series (B/C/D) joined with a subject that has no upload of that series: that subject is printed from its
            // Series A file (same questions as the neighbours). parts-build allows it; here it is a problem.
            const serL = ((b.status === "ready" && b.series) || []).map((o) => letterOf(o && o.series)).filter((L) => L !== "A");
            if (serL.length) {
                if (!dayParts) { dayParts = {}; (await fs().collection("paper_parts").where("date", "==", date).get()).forEach((d) => { dayParts[d.id] = d.data(); }); }
                const subs = {};
                Object.values(dayParts).forEach((x) => { if (pgOfPart(x) !== g.id || !x.storagePath) return; const L = letterOf(x.series); (subs[L] = subs[L] || new Set()).add(String(x.subject || "").toUpperCase()); });
                [...new Set(serL)].forEach((L) => {
                    const miss = [...(subs.A || [])].filter((sub) => !(subs[L] && subs[L].has(sub)));
                    if (miss.length) say(g.id, "problem", `Series ${L} has no ${miss.join(", ")} upload: the Series A questions of ${miss.length > 1 ? "these subjects" : "this subject"} are printed in Series ${L}. Ask the teacher to upload ${miss.join(", ")} Series ${L} (or the mistake is meant: then ignore)`);
                });
            }
        }
        const keyOf = (pgId, L) => keys[L === "A" ? pgId : `${pgId}__S${L}`] || null;
        const keyCount = (k) => Object.values((k && k.answers) || {}).filter((v) => v !== "" && v !== null && v !== undefined).length;
        const keyNeed = (pgId, k) => (k && k.omr && +k.omr.total) || (builds[pgId] && +builds[pgId].totalQuestions) || 0;
        const keyProblem = (pgId, L) => {
            if (writtenOf[pgId]) return "";
            const k = keyOf(pgId, L);
            if (!k || !keyCount(k)) return `Series ${L} answer key NOT SAVED`;
            const need = keyNeed(pgId, k), have = keyCount(k);
            if (need && have < need) return `Series ${L} answer key has ${have} of ${need} answers`;
            return "";
        };

        const centers = [...new Set(roomSnap.docs.map((d) => String(d.data().center || "").toUpperCase()).filter(Boolean))].sort();
        const setChecked = {};           // url -> letter result (shared between branches)
        // progress for the screen: each branch an equal share, its rooms 60 % of it, its papers 40 %
        const tell = (ci, part, done, of, text) => { try { if (opts.onProgress) opts.onProgress(Math.min(99, Math.round(100 * (ci + (part === "rooms" ? 0.6 * done / Math.max(1, of) : 0.6 + 0.4 * done / Math.max(1, of))) / Math.max(1, centers.length))), text); } catch (e) { } };
        for (const center of centers) {
            const ci = centers.indexOf(center);
            const C = { center, rooms: 0, seats: 0, problems: [], warnings: [], info: [], ok: [] };
            report.centers.push(C);
            const P = (text, where) => C.problems.push(where ? `${where}: ${text}` : text);
            const W = (text, where) => C.warnings.push(where ? `${where}: ${text}` : text);
            const pre = prefixOf(center);
            const [qpSnap, schedSnap, logDoc] = await Promise.all([
                fs().collection(`${pre}question_papers`).where("date", "==", date).get(),
                fs().collection(`${pre}exam_schedules`).where("date", "==", date).get(),
                fs().collection(`${pre}omr_print_log`).doc(date).get().catch(() => null)
            ]);
            const log = logDoc && logDoc.exists ? logDoc.data() : {};
            const qpByUrl = {};
            qpSnap.forEach((d) => { const x = d.data(); if (x.url) (qpByUrl[x.url] = qpByUrl[x.url] || []).push(x); });
            const groupsOfQp = (x) => {
                const ids = new Set([x.paperGroupId, ...(x.clubPaperGroupIds || [])].filter(Boolean));
                if (x.sharedGroupCode) pgs.filter((g) => norm(g.combinedCode) === norm(x.sharedGroupCode)).forEach((g) => ids.add(g.id));
                return [...ids];
            };
            const secKey = (cls, sec) => `${norm(center)}|${norm(cls)}|${norm(sec)}`;
            const pgsOfSection = {};
            pgs.forEach((g) => (g.sectionKeys || []).forEach((k) => { const p = String(k).split("|"); if (p.length >= 3 && norm(p[0]) === norm(center)) (pgsOfSection[secKey(p[1], p[2])] = pgsOfSection[secKey(p[1], p[2])] || []).push(g); }));
            const saved = {};                // studentId -> letter
            const serAt = {};                // room -> series record updatedAt
            serSnap.forEach((d) => { const x = d.data(); if (String(x.center || "").toUpperCase() !== center) return; Object.assign(saved, x.seats || {}); serAt[String(x.room)] = Math.max(serAt[String(x.room)] || 0, Number(x.updatedAt) || 0); });

            // rooms of this branch (as saved)
            const alloc = {}, rooms = {};
            roomSnap.docs.filter((d) => String(d.data().center || "").toUpperCase() === center).forEach((d) => Object.assign(alloc, d.data().allocations || {}));
            Object.keys(alloc).forEach((k) => { const m = /^(.*)-R\d+-S\d+$/i.exec(k); if (m && alloc[k] && alloc[k].className) (rooms[m[1]] = rooms[m[1]] || {})[k] = alloc[k]; });
            const roomNames = Object.keys(rooms).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            C.rooms = roomNames.length;

            // a student seated twice
            const seen = {};
            Object.keys(alloc).forEach((k) => { const s = alloc[k]; if (!s || !s.className) return; const id = s.id || `${norm(s.className)}|${norm(s.section)}|${s.rollNo}`; (seen[id] = seen[id] || []).push(k); });
            Object.values(seen).filter((l) => l.length > 1).forEach((l) => P(`the same student is seated ${l.length} times (${l.join(", ")})`, `Roll ${alloc[l[0]].rollNo || "?"}`));

            const seated = new Set(Object.values(alloc).filter((s) => s && s.className && s.id).map((s) => String(s.id)));
            const usedPg = {};               // pgId -> { seats, series:Set }
            const roomUse = {};              // room -> { urls:Set, keys:Set }
            const seatTxt = (room, seatId, stu) => { const m = /-R(\d+)-S(\d+)$/i.exec(seatId) || []; return `${room} R${m[1] || "?"}-S${m[2] || "?"} (${stu.className} ${stu.section}, roll ${stu.rollNo || "?"})`; };
            for (const room of roomNames) {
                tell(ci, "rooms", roomNames.indexOf(room), roomNames.length, `${center}: room ${room} (${roomNames.indexOf(room) + 1} of ${roomNames.length})`);
                if (Date.now() - started > budget) { W(`Stopped early (time limit): rooms from ${room} on were not checked. Run the check again.`); break; }
                let res;
                try { res = await compile(center, date, room, rooms[room], "qp", undefined, { mode: "counts", seats: true, audit: true, pre: { qp: qpSnap, pg: pgSnap, sched: schedSnap } }); }
                catch (e) { P(`the room print FAILS: ${e.message}`, `Room ${room}`); continue; }
                if (!res) continue;
                const tasks = (res.audit && res.audit.tasks) || [];
                const ru = roomUse[room] = { urls: new Set(), keys: new Set() };
                (res.notes || []).forEach((n) => W(n, `Room ${room}`));
                for (const s of res.seats || []) {
                    if (!s.className) continue;
                    C.seats++;
                    const stu = rooms[room][s.seatId] || {}, where = seatTxt(room, s.seatId, stu);
                    s.problems.forEach((p) => P(p, where));
                    for (const t of tasks.filter((x) => x.seatId === s.seatId)) {
                        ru.urls.add(t.pdfUrl);
                        const L = letterOf(t.series), docs = qpByUrl[t.pdfUrl] || [];
                        const own = docs.find((x) => norm(x.className) === norm(stu.className) && norm(x.section) === norm(stu.section)) || docs[0];
                        if (!own) { P(`printed paper file not found among this date's uploads`, where); continue; }
                        if (letterOf(own.series) !== L) P(`gets the Series ${letterOf(own.series)} file for Series ${L} (Series ${L} of this paper is not uploaded)`, where);
                        if (t.kind !== "main") continue;          // optional papers / optional subjects: own groups, own checks below
                        const mapped = (pgsOfSection[secKey(stu.className, stu.section)] || []).filter((g) => !g.isOptionalPaper && !g.optionalSubject && !g.isExtra);
                        const mine = groupsOfQp(own).filter((id) => mapped.some((g) => g.id === id));
                        if (!groupsOfQp(own).length) W(`paper "${own.subject || "paper"}" is not linked to a paper group: cannot confirm it is the HOD's paper`, where);
                        else if (!mine.length) P(`gets paper ${groupsOfQp(own).map((id) => (pgById[id] || {}).combinedCode || id).join(" / ")}, which is NOT mapped to ${stu.className} ${stu.section} on this date`, where);
                        // series: the letter saved beside the seating
                        const sv = stu.id ? saved[String(stu.id)] : "";
                        if (t.online) { if (L !== "A") P(`online student printed with Series ${L} (must be A)`, where); }
                        else if (t.multi && !sv) P(`series NOT SAVED beside the seating (open the seating page so the series are worked out)`, where);
                        else if (sv && sv !== L) P(`series saved ${sv}, room print gives ${L}`, where);
                        const pgId = mine[0] || groupsOfQp(own)[0];
                        if (pgId) {
                            const kp = keyProblem(pgId, L);
                            if (kp) P(`${(pgById[pgId] || {}).combinedCode || pgId}: ${kp}`, where);
                            const u = usedPg[pgId] = usedPg[pgId] || { seats: 0, series: new Set(), urls: {} };
                            u.seats++; u.series.add(L); u.urls[L] = t.pdfUrl;
                            ru.keys.add(L === "A" ? pgId : `${pgId}__S${L}`);
                        }
                    }
                }
            }

            // ---- papers used in this branch: join, keys, same file / same key, MP's printed set
            const pgIds = Object.keys(usedPg);
            for (const pgId of pgIds) {
                const g = pgById[pgId] || {}, code = g.combinedCode || pgId, u = usedPg[pgId];
                tell(ci, "papers", pgIds.indexOf(pgId), pgIds.length, `${center}: paper ${code} (${pgIds.indexOf(pgId) + 1} of ${pgIds.length}): reading every page`);
                (paperIssues[pgId] || []).forEach((x) => (x.level === "problem" ? P : W)(x.text, code));
                const ser = [...u.series].sort();
                for (let i = 0; i < ser.length; i++) for (let j = i + 1; j < ser.length; j++) {
                    if (u.urls[ser[i]] === u.urls[ser[j]]) P(`Series ${ser[i]} and ${ser[j]} are the SAME file`, code);
                    const a = keyOf(pgId, ser[i]), b = keyOf(pgId, ser[j]);
                    if (a && b && keyCount(a) && JSON.stringify(a.answers) === JSON.stringify(b.answers)) W(`Series ${ser[i]} and ${ser[j]} have exactly the same answer key: check it is not the same key saved twice`, code);
                }
                for (const L of ser) {
                    const url = u.urls[L];
                    if (Date.now() - started > budget) break;
                    if (!(url in setChecked)) { try { setChecked[url] = await analyse(await loadPdfBytes(url)); } catch (e) { setChecked[url] = null; } }
                    const an = setChecked[url], got = an && an.set;
                    // the title page's Exam Name (joined papers print it) must be this paper's code
                    const N2 = (x) => String(x || "").toUpperCase().replace(/\s+/g, "");
                    // (the paper's code, or the HOD code of one of its subjects when a teacher's own title page comes first)
                    const okNames = new Set([g.combinedCode, ...Object.values(g.subExams || {}).map((x) => x && x.shortCode)].filter(Boolean).map(N2));
                    if (an && an.exam && okNames.size && !okNames.has(N2(an.exam))) W(`Series ${L} file's title page says Exam Name ${an.exam}, but this paper is ${g.combinedCode}: the wrong paper may be linked`, code);
                    if (got === null) report.paperChecks.setNoText++;
                    else {
                        report.paperChecks.setRead++;
                        if (got.main !== L) P(`uploaded as Series ${L}, but the PDF says Set / Series ${got.main} (MP's print). Upload it to the right series.`, code);
                        Object.keys(got.pages).filter((x) => x !== L && x !== got.main).forEach((x) =>
                            P(`Series ${L} paper: page(s) ${pageList(got.pages[x])} say Set ${x}: another series' questions are inside this paper. Upload that subject's Series ${L} file, then reprint.`, code));
                    }
                }
                // every series must have the SAME questions as Series A, only in another order
                const anA = setChecked[u.urls.A];
                if (anA && anA.words >= 300) for (const L of ser.filter((x) => x !== "A")) {
                    const an = setChecked[u.urls[L]];
                    if (!an || an.words < 300 || u.urls[L] === u.urls.A) continue;
                    const sim = sameWords(anA.bag, an.bag);
                    report.paperChecks.seriesCompared = (report.paperChecks.seriesCompared || 0) + 1;
                    if (sim < 0.9) P(`Series ${L} has DIFFERENT questions from Series A (only ${Math.round(sim * 100)} % of the words are the same; the same questions in another order give about 100 %). Check that the right files were uploaded.`, code);
                    else if (an.order === anA.order) W(`Series ${L} has the questions in the SAME order as Series A (not shuffled)`, code);
                }
                // answer key chits (Manage Uploads): downloaded after the last key change, enough copies
                if (!writtenOf[pgId]) {
                    const ch = (log.akChits || {})[pgId];
                    const keyAt = Math.max(0, ...ser.map((L) => Number((keyOf(pgId, L) || {}).updatedAt) || 0));
                    if (!ch) W(`answer key chits not downloaded yet (${u.seats} student(s) seated)`, code);
                    else {
                        if (keyAt > (Number(ch.keyAt) || 0)) P(`answer key changed AFTER the chits were downloaded: download the chits again`, code);
                        if ((Number(ch.copies) || 0) < u.seats) W(`chits downloaded: ${ch.copies}, students seated with this paper: ${u.seats}`, code);
                        const now = ser.join(""), had = String(ch.series || "");
                        if (ser.some((L) => !had.includes(L))) P(`chits have Series ${had || "A"} only, students write Series ${now}: download the chits again`, code);
                    }
                }
            }

            // ---- students of today's sections without a seat (roll numbers only)
            try {
                const bySec = new Set(Object.keys(pgsOfSection).filter((k) => pgsOfSection[k].some((g) => !g.isOptionalPaper && !g.optionalSubject && !g.isExtra)));
                const classes = new Set();          // class names as written on the paper groups (= the student records)
                pgs.forEach((g) => (g.sectionKeys || []).forEach((k) => { const p = String(k).split("|"); if (p.length >= 3 && bySec.has(secKey(p[1], p[2]))) classes.add(p[1]); }));
                const snaps = await Promise.all([...classes].map((c) => fs().collection(`${pre}students`).where("className", "==", c).get().catch(() => null)));
                const missing = [];
                snaps.forEach((sn) => sn && sn.forEach((d) => { const s = d.data();
                    if (s.isActive === false || s.admissionStatus === "PENDING" || !bySec.has(secKey(s.className, s.section))) return;
                    if (!seated.has(d.id)) missing.push(`${s.className} ${s.section} roll ${s.rollNo || "?"}`); }));
                if (missing.length) W(`${missing.length} student(s) of today's sections have NO SEAT: ${missing.slice(0, 20).join("; ")}${missing.length > 20 ? " …" : ""}`);
            } catch (e) { C.info.push("Students without a seat: not checked (" + e.message + ")"); }

            // ---- room prints made before a later change
            const prints = log.roomPrints || {};
            let oldPrints = 0, notPrinted = [];
            for (const room of roomNames) {
                const rp = prints[room] || {};
                if (!Object.keys(rp).length) { notPrinted.push(room); continue; }
                const sigNow = seatSig(rooms[room]);
                const ru = roomUse[room] || { urls: new Set(), keys: new Set() };
                const paperAt = Math.max(0, ...[...ru.urls].flatMap((u) => (qpByUrl[u] || []).map((x) => Number(x.uploadedAt) || 0)));
                const keyAt = Math.max(0, ...[...ru.keys].map((id) => Number((keys[id] || {}).updatedAt) || 0));
                for (const c of Object.keys(CONTENT)) {
                    const last = CONTENT[c].map((k) => rp[k] && { k, ...rp[k] }).filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
                    if (!last) continue;
                    const why = [];
                    if (last.seatSig) { if (last.seatSig !== sigNow) why.push("seats changed"); } else oldPrints++;
                    if ((serAt[room] || 0) > (last.at || 0)) why.push("series changed");      // the attendance sheet shows the series too (Jan 2027)
                    if (c === "qp" && paperAt > (last.at || 0)) why.push("a paper was uploaded again");
                    if (c === "omr" && keyAt > (last.at || 0)) why.push("an answer key changed");
                    if (why.length) P(`${CONTENT_NAME[c]} printed ${new Date((last.at || 0) + 19800000).toISOString().slice(5, 16).replace("T", " ")} are OUT OF DATE (${why.join(", ")}): print them again`, `Room ${room}`);
                }
            }
            if (notPrinted.length) C.info.push(`Not printed yet: ${notPrinted.join(", ")}`);
            if (oldPrints) C.info.push(`${oldPrints} print(s) were made before this check existed: series, paper and key changes are checked for them, a seat moved since then is not.`);
            Object.keys(prints).filter((r) => / combined$/.test(r)).forEach((r) => C.info.push(`${r}: combined-shift print, not checked`));

            // ---- notice board Excel
            const nb = log.noticeBoard || {};
            if (!Object.keys(nb).length) C.info.push("Notice board Excel: no record (not made, or made before this check existed).");
            Object.keys(nb).forEach((tag) => {
                const x = nb[tag] || {}, t = tag === "ALL" ? "" : tag;
                const sigNow = seatSig(alloc, (k) => { const r = k.split("-R")[0]; return t ? r.endsWith(`[${t}]`) : !r.includes("["); });
                if (x.sig && x.sig !== sigNow) P(`Notice board Excel${t ? " (" + t + ")" : ""} made ${new Date((x.at || 0) + 19800000).toISOString().slice(5, 16).replace("T", " ")} is OUT OF DATE (seats changed since): make it again`);
            });
            if (!C.problems.length) C.ok.push(`${C.seats} seat(s) in ${C.rooms} room(s): every student has the right paper, series and key.`);
        }
        report.ms = Date.now() - started;
        return report;
    }
    return { run, seatSig, printedSet };
}
module.exports = { createExamAudit, seatSig, letterOf };
