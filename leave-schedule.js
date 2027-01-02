// ============================================================================
// MINERVA — LEAVE PAGES: LOAD ONLY THE DATES NEEDED
// ----------------------------------------------------------------------------
// Used by: teacher-leave.html, admin-staff-leaves.html
//
// Before, both leave pages downloaded the WHOLE live timetable and the WHOLE
// timetable history (every saved copy of the school timetable, 100+ MB) on every
// open. A leave only needs the timetable of the dates in that leave, so this
// loads, per date:
//   - that date's override / exam day (if any)               -> 1-2 small reads
//   - otherwise a FUTURE master that starts by then (rare)    -> few small reads
//   - otherwise the live timetable rows for that weekday      -> rows of 1 weekday
//   - for past dates: the master that applied on that date
//   - exam duty charts of that date, lunch duty chart of that week
//
// Which timetable applies (same as the old leave page):
//   1. An override / exam day saved for that exact date (not cancelled)
//   2. Today or later: the latest FUTURE master starting after today and by that date,
//      else the live timetable
//   3. Before today: the latest master copy dated on or before that date, else live
//
// Usage:
//   const sched = MinervaLeaveSchedule.create({ db, prefix });
//   await sched.ensureDates(["2026-11-27", ...]);   // throws if loading fails
//   sched.dayRows("2026-11-27")                     // copy of that day's rows
//   sched.dutyRosters(["2026-11-27"])               // roster docs { id, ...data }
// ============================================================================
(function (global) {
    "use strict";

    const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const MASTER_TYPES = ["FUTURE_MASTER", "LIVE_MASTER_UPDATE", "APPLIED_MASTER"];
    const OVERRIDE_TYPES = ["DAILY_OVERRIDE", "EXAM_OVERRIDE"];
    // Order of fields in the slim history copies (functions/slim-history.js, format 2)
    const SLIM_SLOT_FIELDS = ["day", "className", "section", "subject", "start24", "end24",
                              "duration", "remark", "teacher", "teacherName", "timeRange", "id", "teacherEmail"];

    function localIso(d) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    function parseIso(iso) {
        const [y, m, d] = iso.split("-").map(Number);
        return new Date(y, m - 1, d);
    }
    function dayNameOf(iso) { return DAYS[parseIso(iso).getDay()]; }
    function addDays(iso, n) { const d = parseIso(iso); d.setDate(d.getDate() + n); return localIso(d); }
    function mondayOf(iso) {
        const day = parseIso(iso).getDay();
        return addDays(iso, day === 0 ? -6 : 1 - day);
    }
    function forDay(schedule, dayName) {
        return (schedule || []).filter(t => (t.day || "").trim() === dayName);
    }

    function expandSlim(s) {
        if (!s) return null;
        let rows = [], values = [];
        try { rows = JSON.parse(s.rows || "[]"); values = JSON.parse(s.values || "[]"); } catch (e) { rows = []; values = []; }
        const schedule = rows.map(r => {
            const slot = {};
            SLIM_SLOT_FIELDS.forEach((f, i) => { const v = values[r[i]]; if (v !== null && v !== undefined) slot[f] = v; });
            return slot;
        });
        const h = { type: s.type, schedule };
        if (s.date !== null && s.date !== undefined) h.date = s.date;
        if (s.sourceLastUpdated) h.lastUpdated = s.sourceLastUpdated;   // same date: newest save wins
        if (s.status !== null && s.status !== undefined) h.status = s.status;
        return h;
    }

    function create(opts) {
        const db = opts.db;
        const prefix = opts.prefix || "";
        const col = (name) => db.collection(prefix + name);
        const docIdField = () => global.firebase.firestore.FieldPath.documentId();

        const dayRowsByDate = new Map();      // dateIso -> rows for that weekday
        const liveRowsByDate = new Map();     // dateIso -> live timetable rows of that weekday (when the date has its own saved timetable)
        const sourceByDate = new Map();       // dateIso -> "OVERRIDE" | "FUTURE_MASTER" | "LIVE" | "PAST_MASTER"
        const datePromises = new Map();       // dateIso -> loading promise
        const liveByDay = new Map();          // dayName -> promise of live rows
        const rosterById = new Map();         // roster doc id -> { id, ...data }
        const rosterPromises = new Map();     // key -> promise
        let sourcePromise = null;
        let futureMastersPromise = null;
        let fullLivePromise = null;

        // History source: the small "slim" copies when they are complete (format 2), else full history
        function historySource() {
            if (!sourcePromise) {
                sourcePromise = col("timetable_history_slim").doc("__status").get()
                    .then(doc => doc.exists && doc.data().ready === true && (doc.data().format || 1) >= 2)
                    .catch(() => false)
                    .then(slim => slim
                        ? { col: col("timetable_history_slim"), toHistory: d => expandSlim(d.data()) }
                        : { col: col("timetable_history"), toHistory: d => d.data() });
            }
            return sourcePromise;
        }

        function fullLive() {
            if (!fullLivePromise) {
                fullLivePromise = col("timetable").get().then(s => s.docs.map(d => d.data()));
                fullLivePromise.catch(() => { fullLivePromise = null; });
            }
            return fullLivePromise;
        }
        function liveRows(dayName) {
            if (!liveByDay.has(dayName)) {
                const p = col("timetable").where("day", "==", dayName).get().then(async snap => {
                    if (!snap.empty) return snap.docs.map(d => d.data());
                    // Nothing stored under the exact name (e.g. "Monday " with a space): check the whole timetable
                    return forDay(await fullLive(), dayName);
                });
                p.catch(() => liveByDay.delete(dayName));
                liveByDay.set(dayName, p);
            }
            return liveByDay.get(dayName);
        }

        function futureMasters() {
            if (!futureMastersPromise) {
                futureMastersPromise = historySource().then(src =>
                    src.col.where("type", "==", "FUTURE_MASTER").get()
                        .then(snap => snap.docs.map(src.toHistory).filter(h => h && h.status !== "CANCELLED" && typeof h.date === "string")));
                futureMastersPromise.catch(() => { futureMastersPromise = null; });
            }
            return futureMastersPromise;
        }

        async function pastMaster(dateIso) {
            const src = await historySource();
            let cursor = null;
            for (let page = 0; page < 30; page++) {
                let q = src.col.where("date", "<=", dateIso).orderBy("date", "desc").limit(10);
                if (cursor) q = q.startAfter(cursor);
                const snap = await q.get();
                if (snap.empty) return null;
                const all = snap.docs.map(src.toHistory).filter(h => h && h.status !== "CANCELLED" && MASTER_TYPES.includes(h.type) && h.schedule);
                // several copies on the same date (e.g. saved twice that day): the newest save wins
                const found = all.filter(h => h.date === (all[0] || {}).date).sort((a, b) => (b.lastUpdated || 0) - (a.lastUpdated || 0))[0];
                if (found) return found;
                cursor = snap.docs[snap.docs.length - 1];
            }
            return null;
        }

        async function loadDate(dateIso) {
            const dayName = dayNameOf(dateIso);
            const todayIso = localIso(new Date());
            const src = await historySource();

            // 1. Override / exam day saved for this exact date
            const sameDay = await src.col.where("date", "==", dateIso).get();
            const override = sameDay.docs.map(src.toHistory)
                .find(h => h && h.status !== "CANCELLED" && OVERRIDE_TYPES.includes(h.type) && h.schedule);
            if (override) {
                const rows = forDay(override.schedule, dayName);
                // a day saved with substitutes written in as the class's teacher ("X (Sub for Susheel)"):
                // mark whose class it really is, from the regular timetable, so the leave still finds it
                if (rows.some(r => SUBFOR.test(r.remark || ""))) { try { recoverBakedSubs(rows, await liveRows(dayName)); } catch (e) { } }
                return { rows, source: "OVERRIDE" };
            }

            if (dateIso >= todayIso) {
                // 2. Future master starting after today and by this date, else the live timetable
                const fm = (await futureMasters())
                    .filter(h => h.date > todayIso && h.date <= dateIso)
                    .sort((a, b) => b.date.localeCompare(a.date) || ((b.lastUpdated || 0) - (a.lastUpdated || 0)))   /* same date: newest save wins */[0];
                if (fm) return { rows: forDay(fm.schedule, dayName), source: "FUTURE_MASTER", fromDate: fm.date };
                return { rows: await liveRows(dayName), source: "LIVE" };
            }
            // 3. Past date: the master that applied then
            const master = await pastMaster(dateIso);
            if (master) return { rows: forDay(master.schedule, dayName), source: "PAST_MASTER" };
            return { rows: await liveRows(dayName), source: "LIVE" };
        }

        function loadRosters(dateIso) {
            const key = "d|" + dateIso;
            if (!rosterPromises.has(key)) {
                const rosters = col("duty_rosters");
                const examStart = "exam_duty_" + dateIso;
                const monday = mondayOf(dateIso);
                const lunchIds = ["lunch_duty_" + monday, "lunch_duty_" + addDays(monday, -1)]; // older saves may be dated the Sunday before
                const p = Promise.all([
                    // every exam duty chart of that date, including shift charts like exam_duty_<date>_9AM
                    rosters.where(docIdField(), ">=", examStart).where(docIdField(), "<", examStart + "").get()
                        .then(s => s.docs.forEach(d => rosterById.set(d.id, { id: d.id, ...d.data() }))),
                    ...lunchIds.map(id => rosters.doc(id).get().then(d => { if (d.exists) rosterById.set(d.id, { id: d.id, ...d.data() }); }))
                ]);
                p.catch(() => rosterPromises.delete(key));
                rosterPromises.set(key, p);
            }
            return rosterPromises.get(key);
        }

        // Loads everything needed for these dates. Safe to call again: loaded dates are skipped.
        async function ensureDates(dates, options) {
            const withRosters = !options || options.rosters !== false;
            const unique = [...new Set((dates || []).filter(Boolean))];
            await Promise.all(unique.map(dateIso => {
                if (!datePromises.has(dateIso)) {
                    // A date with its own saved timetable (daily override / exam day): that day ONLY decides who is busy
                    // (the weekly classes it replaced do not count, e.g. a teacher whose weekly class became an exam is free).
                    // A date that follows a master (future / past) also checks the live timetable of that weekday:
                    // a possible substitute is busy if EITHER gives them a class (subRows).
                    const p = loadDate(dateIso).then(async r => {
                        const live = (r.source === "LIVE" || r.source === "OVERRIDE") ? null : await liveRows(dayNameOf(dateIso));
                        dayRowsByDate.set(dateIso, r.rows); sourceByDate.set(dateIso, r);
                        liveRowsByDate.set(dateIso, live ? forDay(live, dayNameOf(dateIso)) : []);
                    });
                    p.catch(() => datePromises.delete(dateIso)); // allow a retry after a failure
                    datePromises.set(dateIso, p);
                }
                return Promise.all([datePromises.get(dateIso), withRosters ? loadRosters(dateIso) : null]);
            }));
        }

        // Forget what was loaded for these dates, so the next ensureDates reads them again
        // (the day view always shows the current timetable and duty chart)
        function forgetDates(dates) {
            (dates || []).forEach(d => {
                datePromises.delete(d); dayRowsByDate.delete(d); liveRowsByDate.delete(d); sourceByDate.delete(d);
                rosterPromises.delete("d|" + d);
                [...rosterById.keys()].forEach(id => { if (id.startsWith("exam_duty_" + d) || id === "lunch_duty_" + mondayOf(d) || id === "lunch_duty_" + addDays(mondayOf(d), -1)) rosterById.delete(id); });
            });
            liveByDay.clear(); fullLivePromise = null; futureMastersPromise = null;
        }

        function isLoaded(dateIso) { return dayRowsByDate.has(dateIso); }

        // Copy of the rows for that date's weekday (callers may add to it)
        function dayRows(dateIso) {
            const rows = dayRowsByDate.get(dateIso);
            if (!rows) throw new Error("Timetable for " + dateIso + " is not loaded yet.");
            return rows.slice();
        }

        // Rows to check when asking "is this teacher free to substitute?": that date's timetable
        // (saved day / master / live); for a master date PLUS the live timetable of that weekday when they differ
        // (never for a saved day: the saved day alone is that date's plan).
        // Rows from the live timetable carry fromLive: true. Not for the absent teacher's own classes.
        function subRows(dateIso) {
            const rows = dayRows(dateIso);
            (liveRowsByDate.get(dateIso) || []).forEach(r => rows.push(Object.assign({}, r, { fromLive: true })));
            return rows;
        }

        // Duty charts that cover these dates
        function dutyRosters(dates) {
            const want = new Set(dates || []);
            return [...rosterById.values()].filter(r => {
                if (r.id.startsWith("exam_duty_")) return want.has(r.id.substr("exam_duty_".length, 10));
                if (r.id.startsWith("lunch_duty_")) {
                    const week = mondayOf(r.id.substr("lunch_duty_".length, 10));
                    return [...want].some(d => mondayOf(d) === week);
                }
                return false;
            });
        }

        // Date (YYYY-MM-DD) of a duty shift: exam charts are for one date; lunch charts for one week (column = weekday)
        function dutyDateOf(roster, colKey) {
            if (roster.id.startsWith("exam_duty_")) return roster.id.substr("exam_duty_".length, 10);
            if (roster.id.startsWith("lunch_duty_")) {
                const offsets = { Monday: 0, Tuesday: 1, Wednesday: 2, Thursday: 3, Friday: 4, Saturday: 5 };
                if (offsets[colKey] === undefined) return "";
                return addDays(mondayOf(roster.id.substr("lunch_duty_".length, 10)), offsets[colKey]);
            }
            return "";
        }

        // Exam / lunch duties of one staff member on a loaded date (rosters must be loaded):
        //   [{ s, e, cls: 'Exam duty' | 'Lunch duty', sec: room }]   (minutes from midnight)
        // who = { email, names: [name variants] }. Times: rawStart/rawEnd, else the "h:mm AM - h:mm PM" text,
        // else 12:00-12:30 (the lunch break, as the leave form already assumes).
        function dutySpans(dateIso, who) {
            const email = String((who && who.email) || "").trim().toLowerCase();
            const nm = (x) => String(x || "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
            const names = new Set(((who && who.names) || []).map(nm).filter(Boolean));
            const out = [];
            dutyRosters([dateIso]).forEach(roster => {
                const isExam = roster.id.startsWith("exam_duty_"), isLunch = roster.id.startsWith("lunch_duty_");
                if (!isExam && !isLunch) return;
                Object.keys(roster.rosterData || {}).forEach(room => {
                    const cols = (roster.rosterData[room] || {}).columns || {};
                    Object.keys(cols).forEach(colKey => {
                        const sh = cols[colKey];
                        if (!sh || sh.status !== "ASSIGNED" || !sh.staff) return;
                        const se = String(sh.staff.email || "").trim().toLowerCase();
                        // same person: email, else name (older charts saved without an email)
                        if (!(se && email ? se === email : names.has(nm(sh.staff.name)))) return;   // email first: two staff can share a name
                        if (dutyDateOf(roster, colKey) !== dateIso) return;
                        let s = Number.isFinite(sh.rawStart) ? sh.rawStart : NaN, e = Number.isFinite(sh.rawEnd) ? sh.rawEnd : NaN;
                        if (!(s < e)) {
                            const m = String(sh.timing || "").match(/(\d{1,2}):(\d{2})\s*([AP]M)?\s*-\s*(\d{1,2}):(\d{2})\s*([AP]M)?/i);
                            const to = (h, mi, ap) => { h = +h % 12; if (/p/i.test(ap || "")) h += 12; else if (!ap && h < 7) h += 12; return h * 60 + +mi; };
                            if (m) { s = to(m[1], m[2], m[3] || m[6]); e = to(m[4], m[5], m[6] || m[3]); }
                        }
                        if (!(s < e)) { s = 720; e = 750; }
                        out.push({ s, e, cls: isExam ? "Exam duty" : "Lunch duty", sec: room, col: colKey,
                                   forName: sh.leaveSub && sh.leaveSub.from ? (sh.leaveSub.from.name || sh.leaveSub.from.email || "") : "" });
                    });
                });
            });
            return out;
        }

        // Which timetable applies on a loaded date: { source, fromDate? }
        function dayInfo(dateIso) {
            const r = sourceByDate.get(dateIso);
            return r ? { source: r.source, fromDate: r.fromDate } : null;
        }

        return { ensureDates, forgetDates, isLoaded, dayRows, subRows, dayInfo, dutyRosters, dutyDateOf, dutySpans };
    }

    // ------------------------------------------------------------------------
    // SUBSTITUTION ENTRIES (leave_requests.adjustments) — shared rules
    //   assignedBy: "APPLICANT" | "INCHARGE" | "ADMIN"  (+ assignedByName)
    //   Incharge / admin assignments are orders: saved as ACCEPTED.
    //   Assigning again for the same class REPLACES the old entry (kept in adjustmentHistory).
    // ------------------------------------------------------------------------
    const normTxt = (s) => String(s || "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

    // "10 | A", "10 | Sec A" -> { cls: "10", sec: "A" }
    function adjClass(adj) {
        const parts = String((adj && adj.sub) || "").split("|");
        return { cls: (parts[0] || "").trim(), sec: (parts[1] || "").trim().replace(/^sec(tion)?\s*/i, "") };
    }
    // A class substitution (not an exam/lunch duty or an extra responsibility)
    function isClassAdj(adj) {
        if (!adj) return false;
        if (adj.type === "CLASS") return true;
        if (adj.type) return false;
        return String(adj.sub || "").includes("|") && adj.title !== "Extra Duty";
    }
    // Same date, same class + section, overlapping time
    function adjMatchesClass(adj, dateIso, className, section, startMins, endMins) {
        if (!isClassAdj(adj) || adj.date !== dateIso) return false;
        const c = adjClass(adj);
        if (normTxt(c.cls) !== normTxt(className) || normTxt(c.sec) !== normTxt(section)) return false;
        return adj.start < endMins && adj.end > startMins;
    }
    function isWaitingForIncharge(adj) {
        return adj.adjustedTo === "INCHARGE" && adj.substituteResponse !== "ACCEPTED";
    }
    // Does this entry cover the class? Accepted or still waiting for the substitute's answer.
    // A substitute flagged by a timetable change (clash / class changed) does not count until fixed.
    function adjCovers(adj) {
        if (isWaitingForIncharge(adj)) return false;
        if (adj.subFlag === "CLASH" || adj.subFlag === "CLASS_CHANGED") return false;
        const r = adj.substituteResponse;
        return r === "ACCEPTED" || !r || r === "PENDING";
    }
    function adjStatusText(adj) {
        if (adj.subFlag === "CLASH") return "⚠️ Clash – reassign" + (adj.subFlagNote ? ` (${adj.subFlagNote})` : "");
        if (adj.subFlag === "CLASS_CHANGED") return "⚠️ Class changed – check";
        if (isWaitingForIncharge(adj)) return "🚨 Waiting for Incharge";
        const r = adj.substituteResponse;
        if (r === "ACCEPTED") return "✅ Accepted";
        if (r === "DECLINED") return "❌ Declined";
        if (r === "BROKEN_BY_ADMIN") return "⚠️ Needs Re-Assign";
        return "⏳ Pending";
    }
    function assignedByOf(adj) {
        if (adj.assignedBy) return adj.assignedBy;
        const m = String(adj.substituteMessage || "");
        if (/Force Assigned by Leave Incharge/i.test(m)) return "INCHARGE";
        if (/Force Assigned/i.test(m)) return "ADMIN";
        return "APPLICANT";
    }
    function assignedByText(adj) {
        if (isWaitingForIncharge(adj)) return "🙋 Applicant asked Incharge";
        const who = assignedByOf(adj);
        const name = adj.assignedByName ? ` (${adj.assignedByName})` : "";
        if (who === "INCHARGE") return `👤 By Leave Incharge${name}`;
        if (who === "ADMIN") return `🛡️ By Admin${name}`;
        return "🙋 By Applicant";
    }
    // One line for WhatsApp:  Rohit Sharma (Maths) [✅ Accepted | 👤 By Leave Incharge (Name) | 🔁 replaced X]
    function subLine(adj, deptOf) {
        const dept = (adj.adjustedEmail && adj.adjustedEmail !== "ADMIN" && deptOf) ? deptOf(adj.adjustedEmail) : "";
        const name = isWaitingForIncharge(adj) ? "Not assigned yet" : (adj.adjustedTo || "-");
        const parts = [adjStatusText(adj), assignedByText(adj)];
        if (adj.replacedFrom) parts.push(`🔁 replaced ${adj.replacedFrom}`);
        if (adj.movedFrom) parts.push(`🔁 moved from ${adj.movedFrom}`);
        return `${name}${dept ? ` (${dept})` : ""} [${parts.join(" | ")}]`;
    }

    // ------------------------------------------------------------------------
    // WHICH CLASS DOES A SUBSTITUTION BELONG TO?
    // A substitution belongs to the absent teacher's class (class + section + subject) on that date,
    // not to a clock time. If that teacher has the same subject in that section twice that day,
    // substitutions overlapping a period stay with it; the rest are paired in time order.
    //   rows:  timetable rows that apply on that date (any days; filtered to that weekday here)
    //   leave: { teacherName, teacherEmail, adjustments }
    // Returns [{ adj, idx, slot }]  (slot = null when the class is no longer there)
    // ------------------------------------------------------------------------
    function slotMins(t) { const [h, m] = String(t || "").split(":").map(Number); return (h || 0) * 60 + (m || 0); }
    // "(Sub for Susheel)" left in a saved day: the substitute was saved as the class's teacher.
    // The absent teacher is found in the regular timetable (same class, section, subject; same time if
    // possible; first name matches) and kept as origTeacher* on the row (the row itself is not changed).
    const SUBFOR = /^\s*\(\s*sub\s+for\s+([^)\[\]]+?)\s*\)/i;
    function recoverBakedSubs(rows, masterRows) {
        let n = 0;
        (rows || []).forEach(r => {
            const m = SUBFOR.exec(r.remark || ""); if (!m || r.origTeacherName) return;
            const first = normTxt(m[1].split(/\s+/)[0]);
            const cands = (masterRows || []).filter(x => normTxt(x.className) === normTxt(r.className) && normTxt(x.section || x.sectionName) === normTxt(r.section || r.sectionName) &&
                normTxt(x.subject) === normTxt(r.subject) && normTxt(String(x.teacherName || x.teacher || "").split(/\s+/)[0]) === first);
            if (!cands.length) return;
            const t = slotMins(r.start24), hit = cands.find(x => slotMins(x.start24) === t) || cands.find(x => slotMins(x.start24) < slotMins(r.end24) && slotMins(x.end24) > t) || cands[0];
            r.origTeacher = hit.teacher || hit.teacherName; r.origTeacherName = hit.teacherName || hit.teacher; r.origTeacherEmail = hit.teacherEmail || "";
            r.origRemark = hit.remark || ""; r.bakedSub = true; n++;
        });
        return n;
    }

    // Refusals of one substitution entry: [{ name, email, reason, at }]. Entries declined before this list
    // existed have only the last refusal (adjustedTo + substituteMessage).
    function declineList(adj) {
        if (adj && Array.isArray(adj.declines)) return adj.declines;
        if (adj && adj.substituteResponse === "DECLINED" && adj.adjustedTo && adj.adjustedTo !== "INCHARGE")
            return [{ name: adj.adjustedTo, email: String(adj.adjustedEmail || "").trim().toLowerCase(), reason: adj.substituteMessage || "", at: 0 }];
        return [];
    }
    // Did this staff member refuse any of these entries? staff = { email, name }
    function refusedBy(adjs, staff) {
        const em = String((staff && staff.email) || "").trim().toLowerCase(), nm = normTxt(staff && staff.name);
        return (adjs || []).some(a => declineList(a).some(x => x.email ? (em && x.email === em) : (nm && normTxt(x.name) === nm)));
    }

    // More busy times of a possible substitute on one date (minutes from midnight):
    //   - substitutions already asked of them in any pending / approved leave, answered or not
    //     (not declined, not "needs re-assign", not the incharge placeholder)
    //   - outside their shift (Staff Config dutyStartTime / dutyEndTime), marked off: true
    // staff = { email, name, dutyStartTime?, dutyEndTime? }; opts.skipLeaveId = the leave being managed
    function subBusySpans(dateIso, staff, leaves, opts) {
        opts = opts || {};
        const email = String((staff && staff.email) || "").trim().toLowerCase();
        const name = normTxt(staff && staff.name);
        const out = [];
        (leaves || []).forEach(l => {
            if (!l || (l.status !== "PENDING" && l.status !== "APPROVED")) return;
            if (opts.skipLeaveId && l.id === opts.skipLeaveId) return;
            (l.adjustments || []).forEach(a => {
                if (!a || a.date !== dateIso || a.adjustedTo === "INCHARGE") return;
                const r = a.substituteResponse;
                if (r === "DECLINED" || r === "BROKEN_BY_ADMIN") return;
                const ae = String(a.adjustedEmail || "").trim().toLowerCase();
                const mine = ae && ae !== "admin" && email ? ae === email : (!!name && normTxt(a.adjustedTo) === name);
                if (!mine) return;
                const s = Number(a.start), e = Number(a.end);
                if (s < e) out.push({ s, e, cls: r === "ACCEPTED" ? "Substitution" : "Substitution asked", sec: String(a.sub || "").split("|")[1] ? String(a.sub).split("|")[1].trim() : "" });
            });
        });
        const st = staff && staff.dutyStartTime, en = staff && staff.dutyEndTime;
        if (st && en && slotMins(st) < slotMins(en)) {
            if (slotMins(st) > 0) out.push({ s: 0, e: slotMins(st), cls: "Before shift", sec: "", off: true });
            if (slotMins(en) < 1440) out.push({ s: slotMins(en), e: 1440, cls: "After shift", sec: "", off: true });
        }
        return out;
    }

    // ------------------------------------------------------------------------
    // DUTY CHART FOLLOWS THE LEAVE SUBSTITUTE
    // A leave entry for an exam / lunch duty (type "DUTY", sub "Room: <room> | Shift: <column>") that the
    // substitute ACCEPTED (or an incharge assigned) puts the substitute on that shift of the duty chart
    // (duty_rosters). The teacher on leave is kept on the shift as leaveSub.from, so the chart can show
    // "for X (leave)" and put X back when the leave is cancelled / rejected or the substitute removed.
    // A shift someone has since changed by hand on the duty chart is left as it is.
    //   syncDutyChart({ db, prefix, dates, staff, by })   (leaves are read fresh)  -> number of chart documents changed
    // ------------------------------------------------------------------------
    function rosterDutyDate(id, colKey) {
        if (id.startsWith("exam_duty_")) return id.substr("exam_duty_".length, 10);
        if (id.startsWith("lunch_duty_")) {
            const offsets = { Monday: 0, Tuesday: 1, Wednesday: 2, Thursday: 3, Friday: 4, Saturday: 5 };
            if (offsets[colKey] === undefined) return "";
            return addDays(mondayOf(id.substr("lunch_duty_".length, 10)), offsets[colKey]);
        }
        return "";
    }
    function dutyAdjPlace(adj) {
        if (!adj || (adj.type && adj.type !== "DUTY")) return null;
        const m = /^\s*Room:\s*(.*?)\s*\|\s*Shift:\s*(.*?)\s*$/i.exec(String(adj.sub || ""));
        return m ? { room: m[1], col: m[2] } : null;
    }
    const lowEmail = (e) => String(e || "").trim().toLowerCase();
    function samePerson(a, b) {           // { email, name } — email first: two staff can share a name
        const ea = lowEmail(a && a.email), eb = lowEmail(b && b.email);
        if (ea && eb) return ea === eb;
        return !!normTxt(a && a.name) && normTxt(a && a.name) === normTxt(b && b.name);
    }
    // The new shift contents for one chart document (pure; used by syncDutyChart and the tests)
    //   roster = { id, rosterData }; returns { changed, rosterData, notes: [text] }
    function applyDutySubs(roster, leaves, staffList, dates, now) {
        const want = new Set(dates || []);
        const data = JSON.parse(JSON.stringify(roster.rosterData || {}));
        let changed = false; const notes = [];
        const staffBy = (email) => (staffList || []).find(x => lowEmail(x.email) === lowEmail(email));
        Object.keys(data).forEach(room => {
            const cols = (data[room] || {}).columns || {};
            Object.keys(cols).forEach(colKey => {
                const sh = cols[colKey];
                if (!sh || !sh.staff) return;
                const dDate = rosterDutyDate(roster.id, colKey);
                if (!dDate || !want.has(dDate)) return;
                // changed by hand on the duty chart since the substitute was put in: leave it alone
                if (sh.leaveSub && !samePerson(sh.staff, { email: sh.leaveSub.toEmail, name: sh.leaveSub.toName })) {
                    delete sh.leaveSub; changed = true; return;
                }
                const orig = sh.leaveSub ? sh.leaveSub.from : sh.staff;
                const s0 = Number(sh.rawStart), e0 = Number(sh.rawEnd);
                let best = null;
                (leaves || []).forEach(l => {
                    if (!l || (l.status !== "APPROVED" && l.status !== "PENDING")) return;
                    if (!samePerson({ email: l.teacherEmail, name: l.teacherName }, orig)) return;
                    (l.adjustments || []).forEach(a => {
                        if (!a || a.date !== dDate || a.substituteResponse !== "ACCEPTED" || a.subFlag) return;
                        if (!a.adjustedTo || a.adjustedTo === "INCHARGE") return;
                        const pl = dutyAdjPlace(a);
                        if (!pl || normTxt(pl.room) !== normTxt(room) || normTxt(pl.col) !== normTxt(colKey)) return;
                        const ov = (isFinite(s0) && isFinite(e0) && s0 < e0) ? Math.min(e0, a.end) - Math.max(s0, a.start) : 1;
                        if (ov <= 0) return;
                        if (!best || ov > best.ov) best = { ov, a, l };
                    });
                });
                if (best) {
                    const a = best.a, st = staffBy(a.adjustedEmail) || {};
                    const to = { email: a.adjustedEmail || st.email || "", name: a.adjustedTo || st.name || "" };
                    if (sh.leaveSub && sh.leaveSub.adjId === a.id && samePerson(sh.staff, to)) return;   // already there
                    sh.staff = Object.assign({}, orig, { email: to.email, name: to.name, rawDept: String(st.rawDept || st.dept || "General"),
                        id: st.id || "", canManageDutyChart: false, isHOD: false });
                    sh.leaveSub = { from: orig, toEmail: lowEmail(to.email), toName: to.name, leaveId: best.l.id || "", adjId: a.id || "",
                        assignedBy: a.assignedBy || "APPLICANT", at: now || Date.now() };
                    changed = true; notes.push(`${room} ${colKey} (${dDate}): ${to.name} for ${orig.name || orig.email}`);
                } else if (sh.leaveSub) {
                    sh.staff = sh.leaveSub.from; delete sh.leaveSub;
                    changed = true; notes.push(`${room} ${colKey} (${dDate}): back to ${sh.staff.name || sh.staff.email}`);
                }
            });
        });
        return { changed, rosterData: data, notes };
    }
    async function syncDutyChart(o) {
        const db = o.db, prefix = o.prefix || "";
        const today = localIso(new Date());
        const dates = [...new Set((o.dates || []).filter(d => d && d >= today))];
        if (!dates.length) return 0;
        // the leaves are read fresh (a page's own copy can be a moment behind the save that was just made)
        const minDate = dates.slice().sort()[0];
        const leaves = (await db.collection(prefix + "leave_requests").where("endDate", ">=", minDate).get())
            .docs.map(d => Object.assign({ id: d.id }, d.data()));
        const col = db.collection(prefix + "duty_rosters");
        const ids = new Set();
        const docId = global.firebase.firestore.FieldPath.documentId();
        await Promise.all(dates.map(async d => {
            const ex = await col.where(docId, ">=", "exam_duty_" + d).where(docId, "<", "exam_duty_" + d + "\uf8ff").get();
            ex.docs.forEach(x => ids.add(x.id));
            const mon = mondayOf(d);
            ["lunch_duty_" + mon, "lunch_duty_" + addDays(mon, -1)].forEach(x => ids.add(x));
        }));
        let n = 0;
        for (const id of ids) {
            const ref = col.doc(id);
            const notes = await db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                if (!snap.exists) return null;
                const r = applyDutySubs({ id, rosterData: snap.data().rosterData }, leaves, o.staff, dates);
                if (!r.changed) return null;
                tx.update(ref, { rosterData: r.rosterData, leaveSubSyncedAt: Date.now() });
                return r.notes;
            });
            if (notes) {
                n++;
                try {
                    await db.collection(prefix + "duty_roster_history").add({ targetDocId: id, dutyType: id.startsWith("exam_duty_") ? "EXAM" : "LUNCH",
                        date: id.replace(/^(exam|lunch)_duty_/, "").substr(0, 10), savedByEmail: lowEmail(o.by && o.by.email) || "leave-system",
                        savedByName: "Leave substitution" + (o.by && o.by.name ? ` (${o.by.name})` : ""), changes: notes, timestamp: Date.now() });
                } catch (e) { /* the chart is already right; the history line is extra */ }
            }
        }
        return n;
    }
    // Dates (today or later) of the duty entries in these leaves
    function dutyDatesOf(leaves) {
        const out = new Set();
        (leaves || []).forEach(l => (l && l.adjustments || []).forEach(a => { if (dutyAdjPlace(a) && a.date) out.add(a.date); }));
        return [...out];
    }

    // ------------------------------------------------------------------------
    // ONE TEACHER'S WHOLE DAY (the 👁️ day view on the leave pages)
    //   teacherDay(sched, dateIso, who, leaves, opts) -> { items, shift, source }
    //   who   = { email, name, dutyStartTime?, dutyEndTime? }
    //   opts.isOff(slot) -> holiday / event that cancels this class (or null)
    //   items = [{ s, e, kind, title, detail, off?, offWhy? }] in time order. kind:
    //     CLASS (the timetable that applies on that date) | EXAM_DUTY | LUNCH_DUTY |
    //     SUB (accepted) | SUB_ASKED (not answered yet) | LEAVE
    // The date must be loaded with sched.ensureDates (with duty charts).
    // ------------------------------------------------------------------------
    const SOURCE_TEXT = { OVERRIDE: "timetable saved for this date", FUTURE_MASTER: "new timetable", LIVE: "live timetable", PAST_MASTER: "timetable of that time" };
    function teacherDay(sched, dateIso, who, leaves, opts) {
        opts = opts || {};
        const me = { email: lowEmail(who && who.email), name: (who && who.name) || "" };
        const mine = (r) => samePerson({ email: r.teacherEmail, name: r.teacherName || r.teacher }, me);
        const info = sched.dayInfo(dateIso) || {};
        const srcText = SOURCE_TEXT[info.source] || "timetable";
        const items = [];
        const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
        const rowTimes = (r) => {
            const a = r.start24 || r.startTime || (r.timeRange ? String(r.timeRange).split(" - ")[0] : "");
            const b = r.end24 || r.endTime || (r.timeRange ? String(r.timeRange).split(" - ")[1] : "");
            return { s: slotMins(a), e: slotMins(b) };
        };
        const key = (r, t) => `${normTxt(r.className)}|${normTxt(r.section)}|${t.s}|${t.e}`;
        const seen = new Set();
        const addClass = (r, kind) => {
            const t = rowTimes(r); if (!(t.s < t.e)) return;
            const k = key(r, t); if (seen.has(k)) return; seen.add(k);
            const off = opts.isOff ? opts.isOff({ className: r.className, section: r.section, start24: hhmm(t.s), end24: hhmm(t.e) }) : null;
            items.push({ s: t.s, e: t.e, kind, title: `${r.className || ""}${r.section ? " | " + r.section : ""}`.trim() || "Class",
                detail: [r.subject, kind === "CLASS" ? srcText : "live timetable (not in " + srcText + ")"].filter(Boolean).join(" · "),
                off: !!off, offWhy: off ? (off.title || off.type || "holiday / event") : "" });
        };
        sched.dayRows(dateIso).filter(mine).forEach(r => addClass(r, "CLASS"));
        // (the live timetable still counts when deciding who is free, but is not listed here: the day
        //  view shows only the timetable that applies on that date, so incharge / admin are not confused)
        // duty charts (exam / lunch)
        const duties = sched.dutySpans(dateIso, { email: me.email, names: [me.name] });
        duties.forEach(d => items.push({ s: d.s, e: d.e, kind: d.cls === "Exam duty" ? "EXAM_DUTY" : "LUNCH_DUTY", title: `${d.cls} · ${d.sec}`,
            detail: [d.col, d.forName ? `substitute for ${d.forName} (leave)` : ""].filter(Boolean).join(" · ") }));
        // substitutions in leaves (a duty already written into the chart is shown once, from the chart)
        (leaves || []).forEach(l => {
            if (!l || (l.status !== "PENDING" && l.status !== "APPROVED")) return;
            const forWho = l.teacherName || l.teacherEmail || "";
            (l.adjustments || []).forEach(a => {
                if (!a || a.date !== dateIso || a.adjustedTo === "INCHARGE") return;
                const r = a.substituteResponse;
                if (r === "DECLINED" || r === "BROKEN_BY_ADMIN") return;
                if (!samePerson({ email: a.adjustedEmail, name: a.adjustedTo }, me)) return;
                const pl = dutyAdjPlace(a);
                if (pl && r === "ACCEPTED" && duties.some(d => normTxt(d.sec) === normTxt(pl.room) && d.s < a.end && d.e > a.start)) return;
                items.push({ s: a.start, e: a.end, kind: r === "ACCEPTED" ? "SUB" : "SUB_ASKED", title: a.title || (pl ? "Duty" : "Substitution"),
                    detail: [String(a.sub || "").trim(), `for ${forWho}`, r === "ACCEPTED" ? "" : "not answered yet"].filter(Boolean).join(" · ") });
            });
        });
        // own leave that day
        (leaves || []).forEach(l => {
            if (!l || (l.status !== "PENDING" && l.status !== "APPROVED")) return;
            if (!samePerson({ email: l.teacherEmail, name: l.teacherName }, me)) return;
            if (!(dateIso >= l.startDate && dateIso <= (l.endDate || l.startDate))) return;
            let s = 0, e = 1440;
            if (l.type !== "FULL" && l.startTime && l.endTime) { s = slotMins(l.startTime); e = slotMins(l.endTime); }
            items.push({ s, e, kind: "LEAVE", title: l.type === "FULL" ? "On leave (full day)" : "On leave", detail: l.status === "PENDING" ? "leave pending approval" : "leave approved" });
        });
        items.sort((a, b) => a.s - b.s || a.e - b.e);
        const st = who && who.dutyStartTime, en = who && who.dutyEndTime;
        const shift = st && en && slotMins(st) < slotMins(en) ? { s: slotMins(st), e: slotMins(en) } : null;
        return { items, shift, source: srcText };
    }
    // HTML for the day view. hl = { s, e } (the time being assigned), fmt(m) -> "09:00 AM"
    function teacherDayHtml(day, hl, fmt) {
        const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const T = (m) => esc(fmt(m)).replace(/ (AM|PM)/g, "<span class='text-[8px]'> $1</span>");
        const ICON = { CLASS: ["📘", "Class", "sky"], CLASS_LIVE: ["📗", "Class (live)", "emerald"], EXAM_DUTY: ["📝", "Exam duty", "violet"],
            LUNCH_DUTY: ["🍽️", "Lunch duty", "orange"], SUB: ["🔁", "Substitution", "amber"], SUB_ASKED: ["⏳", "Asked", "yellow"], LEAVE: ["🌴", "Leave", "rose"] };
        const busy = day.items.filter(i => !i.off);
        let html = "";
        if (day.shift) html += `<div class="text-[10px] font-black text-slate-500 uppercase tracking-widest bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">🕘 Shift: ${T(day.shift.s)} – ${T(day.shift.e)}</div>`;
        if (hl && hl.s < hl.e) {
            const clash = busy.filter(i => i.s < hl.e && i.e > hl.s);
            const before = busy.filter(i => i.e <= hl.s && hl.s - i.e <= 10).sort((a, b) => b.e - a.e)[0];
            const after = busy.filter(i => i.s >= hl.e && i.s - hl.e <= 10).sort((a, b) => a.s - b.s)[0];
            const offShift = day.shift && (hl.s < day.shift.s || hl.e > day.shift.e);
            const warn = [];
            clash.forEach(i => warn.push(`❌ Busy: ${esc(i.title)} ${T(i.s)} – ${T(i.e)}`));
            if (offShift) warn.push(`❌ Outside shift`);
            if (before) warn.push(`⚠️ Back-to-back: ${esc(i18(before))} ends ${T(before.e)}`);
            if (after) warn.push(`⚠️ Back-to-back: ${esc(i18(after))} starts ${T(after.s)}`);
            html += `<div class="rounded-xl px-3 py-2 border-2 ${clash.length || offShift ? "bg-rose-50 border-rose-300 text-rose-800" : "bg-sky-50 border-sky-300 text-sky-800"} text-[10px] font-black">
                👉 Assigning ${T(hl.s)} – ${T(hl.e)}${clash.length || offShift ? "" : " · ✅ Free"}${warn.length ? "<br>" + warn.join("<br>") : ""}</div>`;
        }
        function i18(i) { return i.title; }
        if (!day.items.length) {
            html += `<div class="p-6 text-center bg-slate-50 rounded-xl border border-slate-100"><p class="text-2xl mb-2">🌴</p><p class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Nothing scheduled this day (${esc(day.source)}, duty chart, substitutions).</p></div>`;
            return html;
        }
        html += day.items.map(i => {
            const [ic, label, col] = ICON[i.kind] || ["•", i.kind, "slate"];
            const hit = hl && !i.off && i.s < hl.e && i.e > hl.s;
            return `<div class="bg-${col}-50 border ${hit ? "border-rose-400 ring-2 ring-rose-200" : "border-" + col + "-200"} p-3 rounded-xl flex justify-between items-center gap-2 shadow-sm ${i.off ? "opacity-50" : ""}">
                <div class="min-w-0">
                    <h4 class="font-black text-slate-800 text-xs uppercase">${ic} ${esc(i.title)} <span class="bg-white text-${col}-700 px-1.5 py-0.5 rounded text-[8px] uppercase tracking-widest font-black ml-1 border border-${col}-200">${esc(label)}</span></h4>
                    <p class="text-[10px] font-bold text-slate-500 mt-0.5">${esc(i.detail)}${i.off ? ` · <span class="text-rose-600">off: ${esc(i.offWhy)}</span>` : ""}</p>
                </div>
                <div class="text-[10px] font-black bg-white px-2 py-1 rounded-lg border border-slate-200 text-slate-600 shadow-sm whitespace-nowrap">${i.kind === "LEAVE" && i.s === 0 && i.e === 1440 ? "All day" : `${T(i.s)} – ${T(i.e)}`}</div>
            </div>`;
        }).join("");
        return html;
    }

    function placeLeaveSubs(rows, dateIso, leave) {
        const day = dayNameOf(dateIso);
        const teacherN = normTxt(leave.teacherName), teacherE = String(leave.teacherEmail || "").toLowerCase();
        // same teacher: by email when both sides have one (two staff can share a name), else by name
        const same = (e, n) => { e = String(e || "").trim().toLowerCase(); return e && teacherE ? e === teacherE.trim() : normTxt(n) === teacherN; };
        const isHers = (r) => same(r.teacherEmail, r.teacherName || r.teacher) ||
                              (r.origTeacherName && same(r.origTeacherEmail, r.origTeacherName));
        const out = [];
        const groups = new Map();
        (leave.adjustments || []).forEach((adj, idx) => {
            if (!isClassAdj(adj) || adj.date !== dateIso) return;
            const c = adjClass(adj);
            const key = `${normTxt(c.cls)}|${normTxt(c.sec)}|${normTxt(adj.title)}`;
            if (!groups.has(key)) groups.set(key, { cls: c.cls, sec: c.sec, subject: adj.title, subs: [] });
            groups.get(key).subs.push({ adj, idx });
        });
        groups.forEach(g => {
            const slots = (rows || []).filter(r => (!r.day || String(r.day).trim() === day) &&
                normTxt(r.className) === normTxt(g.cls) && normTxt(r.section) === normTxt(g.sec) &&
                normTxt(r.subject) === normTxt(g.subject) && isHers(r))
                .sort((a, b) => slotMins(a.start24) - slotMins(b.start24));
            const subs = g.subs.slice().sort((a, b) => (a.adj.start || 0) - (b.adj.start || 0));
            const used = new Set(), placed = new Map();
            // 1) substitutions that still overlap a period stay with it (split covers can share one period)
            subs.forEach(s => {
                const hit = slots.find(sl => slotMins(sl.start24) < s.adj.end && slotMins(sl.end24) > s.adj.start);
                if (hit) { placed.set(s, hit); used.add(hit); }
            });
            // 2) the rest follow the remaining periods in time order
            const free = slots.filter(sl => !used.has(sl));
            subs.filter(s => !placed.has(s)).forEach(s => { const sl = free.shift(); if (sl) placed.set(s, sl); });
            subs.forEach(s => out.push({ adj: s.adj, idx: s.idx, slot: placed.get(s) || null }));
        });
        return out;
    }

    global.MinervaLeaveSchedule = { create, localIso, dayNameOf, mondayOf, addDays, placeLeaveSubs, slotMins, recoverBakedSubs, SUBFOR,
        adjClass, isClassAdj, adjMatchesClass, adjCovers, subBusySpans, declineList, refusedBy, applyDutySubs, syncDutyChart, dutyDatesOf, dutyAdjPlace, teacherDay, teacherDayHtml, isWaitingForIncharge, adjStatusText, assignedByOf, assignedByText, subLine,
        VERSION: 6 };
})(typeof window !== "undefined" ? window : globalThis);
