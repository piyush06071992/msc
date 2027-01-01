// demo-db.js — DEMO STUDENT (roll T001, Ghumarwin): fixed sample data on every student page.
//
// Load right after firebase-firestore-compat.js (and read-audit.js) on the student pages, and on the student login.
// When the logged-in student is the demo student, firebase.firestore() gives the pages an in-memory database
// with the sample data below instead of the real one, and the results / exam functions answer from it too. So:
//   - the pages work unchanged, with no real reads (the demo's sign-in pass cannot read the real database anyway)
//   - nothing is ever saved: every write is ignored ("Demo account: nothing is saved")
//   - the data never goes stale: dates are worked out from today (recent attendance, an exam a few days ahead ...)
// For everyone else this file only defines MinervaDemo.isDemo() and does nothing.
// To change the demo (marks, attendance %, subjects ...), edit the DATA section below.
(function () {
    "use strict";
    const M = window.MinervaDemo = {
        active: false,
        isDemo: (s) => !!s && String(s.rollNo || "").trim().toUpperCase() === "T001" && String(s.center || "GHUMARWIN").toUpperCase().includes("GHUMARWIN"),
    };

    // ============================ DATA ============================
    const PROFILE = {
        id: "DEMO_T001", rollNo: "T001", name: "DEMO STUDENT", fatherName: "DEMO PARENT", motherName: "", gender: "M",
        className: "10", section: "TESTING", center: "GHUMARWIN", admissionStatus: "ACTIVE", isActive: true,
        optionalSubject: "", additionalSections: []
    };
    M.profile = PROFILE;
    let stu = null;
    try { if (sessionStorage.getItem("minervaStudentAuth") === "true") stu = JSON.parse(sessionStorage.getItem("minervaStudentData") || "null"); } catch (e) { }
    if (!M.isDemo(stu) || !window.firebase || !firebase.firestore) return;
    M.active = true;

    const SUBJECTS = ["ENGLISH", "HINDI", "MATHEMATICS", "SCIENCE", "SOCIAL SCIENCE"];
    const TEACHERS = { ENGLISH: "Ms. Sharma", HINDI: "Mr. Verma", MATHEMATICS: "Mr. Thakur", SCIENCE: "Ms. Kaushal", "SOCIAL SCIENCE": "Mr. Rana" };
    const CLS = PROFILE.className, SEC = PROFILE.section, SID = PROFILE.id, STRUCT_ID = "DEMO_10_TESTING";

    const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const TODAY = iso(today);
    const dayOff = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return iso(d); };
    const weekday = (s) => new Date(s + "T12:00:00").getDay();             // 0 = Sunday
    const nextWorkday = (n) => { let k = n; while (weekday(dayOff(k)) === 0) k++; return dayOff(k); };
    // same answer for the same day every time (the demo looks the same on every phone)
    const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };
    const y = today.getFullYear(), m = today.getMonth() + 1;
    const SESSION_START = ["2026-08-01", `${m >= 4 ? y : y - 1}-04-01`].sort().pop();

    const store = {};                                  // collection base name -> { id: data }
    const put = (c, id, d) => { (store[c] = store[c] || {})[id] = d; };

    put("students", SID, PROFILE);
    put("institute_structure", STRUCT_ID, { className: CLS, sectionName: SEC, subjects: SUBJECTS.slice(), startTime: "08:50", endTime: "14:30" });

    // holidays / events: one a few days ago, one coming up (the calendar and the "coming up" line)
    const HOLS = [
        { startDate: dayOff(-9), endDate: dayOff(-9), isFullDay: true, type: "HOLIDAY", reason: "Local Festival", targetClasses: ["ALL"] },
        { startDate: nextWorkday(12), endDate: nextWorkday(12), isFullDay: true, type: "EVENT", reason: "Annual Sports Day", targetClasses: ["ALL"] },
        { startDate: nextWorkday(25), endDate: nextWorkday(26), isFullDay: true, type: "HOLIDAY", reason: "Winter Break", targetClasses: ["ALL"] }
    ];
    HOLS.forEach((h, i) => put("school_holidays", "demo_hol_" + i, h));
    const isHoliday = (d) => HOLS.some(h => h.type === "HOLIDAY" && d >= h.startDate && d <= h.endDate);

    // timetable: Monday–Saturday, 6 periods (Class Incharge in the first)
    const PERIODS = [["08:50", "09:40"], ["09:40", "10:30"], ["10:45", "11:35"], ["11:35", "12:25"], ["13:00", "13:50"], ["13:50", "14:30"]];
    ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].forEach((day, di) => {
        PERIODS.forEach(([a, b], pi) => {
            const sub = SUBJECTS[(di + pi) % SUBJECTS.length];
            put("timetable", `demo_tt_${di}_${pi}`, { day, className: CLS, section: SEC, subject: sub, teacher: TEACHERS[sub], room: "Room 12", start24: a, end24: b });
        });
    });

    // attendance: every working day of the session up to today, ~92% present (the same on every phone)
    const monthRecs = {};                              // "YYYY_MM|SUBJECT" -> { date: { SID: mark } }
    for (let d = SESSION_START; d <= TODAY; d = (() => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + 1); return iso(x); })()) {
        if (weekday(d) === 0 || isHoliday(d)) continue;
        const absentDay = hash("day" + d) < 0.07;      // a whole day on leave now and then
        ["CLASS INCHARGE"].concat(SUBJECTS).forEach(sub => {
            const mark = absentDay || hash(sub + d) < 0.02 ? "L" : "P";
            const k = d.slice(0, 7).replace("-", "_") + "|" + sub;
            (monthRecs[k] = monthRecs[k] || {})[d] = { [SID]: mark };
        });
    }
    Object.entries(monthRecs).forEach(([k, records]) => {
        const [monthKey, subject] = k.split("|");
        put("attendance_records", `demo_${monthKey}_${subject.replace(/\s+/g, "_")}`, { monthKey, className: CLS, section: SEC, subject, records, lastUpdated: Date.now() });
    });

    // syllabus: chapters per subject, the first ~60% covered in class
    const CHAPTERS = {
        ENGLISH: ["A Letter to God", "Nelson Mandela", "Two Stories about Flying", "From the Diary of Anne Frank", "Grammar: Tenses"],
        HINDI: ["Surdas ke Pad", "Ram-Lakshman-Parshuram Samvad", "Atmakathya", "Vyakaran: Sandhi", "Lekhan: Patra"],
        MATHEMATICS: ["Real Numbers", "Polynomials", "Pair of Linear Equations", "Quadratic Equations", "Arithmetic Progressions", "Triangles"],
        SCIENCE: ["Chemical Reactions and Equations", "Acids, Bases and Salts", "Life Processes", "Light: Reflection and Refraction", "Electricity"],
        "SOCIAL SCIENCE": ["Rise of Nationalism in Europe", "Resources and Development", "Power Sharing", "Development", "Federalism"]
    };
    SUBJECTS.forEach(sub => {
        const rows = [];
        CHAPTERS[sub].forEach((ch, ci) => ["Introduction", "Concepts and examples", "Practice questions"].forEach((t, ti) => rows.push({ "CHAPTER NAME": ch, "SUBTOPICS": t, "LECTURE NUMBER": String(ci * 3 + ti + 1) })));
        const done = Math.round(rows.length * 0.6);
        rows.forEach((r, i) => { r.isDone = i < done; });
        put("lesson_planners", `${STRUCT_ID}_${sub}`.replace(/\s+/g, "_"), { syllabusData: rows, className: CLS, sectionName: SEC, subject: sub });
    });
    put("student_mastery", `${PROFILE.rollNo}_${CLS}_${SEC}`.replace(/[^a-zA-Z0-9]/g, "_"), { masteryMap: {} });

    // mentor
    put("mentorship_allocations", SID, {
        teacherEmail: "mentor@demo.local", teacherName: "Ms. Kaushal (Demo Mentor)",
        goals: [
            { text: "Finish Mathematics chapter 4 practice questions", due: dayOff(7), status: "OPEN" },
            { text: "Read one English story every week", due: dayOff(20), status: "OPEN" },
            { text: "Complete Science revision notes for the unit test", due: dayOff(-5), status: "DONE" }
        ]
    });

    // notices
    put("notices", "demo_n1", { kind: "ANNOUNCEMENT", title: "Unit Test next week", body: "The unit test timetable is in the Exams section. Bring your admit card and two blue/black pens.",
        priority: "HIGH", keys: ["SU|ALL|GHUMARWIN"], branches: ["GHUMARWIN"], expiresOn: dayOff(10), createdAt: Date.now() - 86400000 });
    put("notices", "demo_n2", { kind: "ANNOUNCEMENT", title: "Annual Sports Day", body: "Sports Day on " + nextWorkday(12) + ". Students must come in sports uniform.",
        priority: "NORMAL", keys: ["SU|ALL|GHUMARWIN"], branches: ["GHUMARWIN"], expiresOn: nextWorkday(12), createdAt: Date.now() - 3 * 86400000 });

    // exams: two coming up (with seat), three past ones with results
    const EX1 = nextWorkday(4), EX2 = nextWorkday(6);
    put("exam_schedules", "demo_ex1", { className: CLS, section: SEC, date: EX1, type: "UNIT TEST", subjects: ["MATHEMATICS", "SCIENCE"], mode: "Offline",
        syllabi: { MATHEMATICS: "Real Numbers, Polynomials, Pair of Linear Equations", SCIENCE: "Chemical Reactions and Equations, Acids, Bases and Salts" } });
    put("exam_schedules", "demo_ex2", { className: CLS, section: SEC, date: EX2, type: "UNIT TEST", subjects: ["ENGLISH", "SOCIAL SCIENCE"], mode: "Offline",
        syllabi: { ENGLISH: "A Letter to God, Nelson Mandela, Grammar: Tenses", "SOCIAL SCIENCE": "Rise of Nationalism in Europe, Resources and Development" } });
    [EX1, EX2].forEach((d, i) => put("exam_seating_rooms", "demo_room_" + i, { date: d, center: "GHUMARWIN", roomName: "Room 12",
        allocations: { [`Room 12-R${2 + i}-S${4 - i}`]: { id: SID, rollNo: PROFILE.rollNo, name: PROFILE.name, className: CLS, section: SEC } } }));

    const PAST = [
        { id: "demo_r1", date: dayOff(-40), examType: "UNIT TEST", subjects: ["MATHEMATICS", "SCIENCE"], got: [52, 61], rank: 6 },
        { id: "demo_r2", date: dayOff(-25), examType: "UNIT TEST", subjects: ["ENGLISH", "HINDI", "SOCIAL SCIENCE"], got: [64, 58, 55], rank: 4 },
        { id: "demo_r3", date: dayOff(-10), examType: "MONTHLY TEST", subjects: ["MATHEMATICS", "SCIENCE", "ENGLISH"], got: [66, 63, 70], rank: 3 }
    ];
    PAST.forEach(p => put("exam_schedules", p.id, { className: CLS, section: SEC, date: p.date, type: p.examType, subjects: p.subjects, mode: "Offline" }));
    const MAXQ = 20, QMARK = 4;                          // 20 questions of 4 marks per subject = 80
    const resultOf = (p) => {
        const s = {}, mx = {}, bd = {};
        p.subjects.forEach((sub, i) => {
            s[sub] = p.got[i]; mx[sub] = MAXQ * QMARK;
            const correct = Math.floor(p.got[i] / QMARK), wrong = Math.min(MAXQ - correct, 3);
            bd[sub] = { attempted: correct + wrong, correct, incorrect: wrong };
        });
        const total = p.got.reduce((a, b) => a + b, 0), max = p.subjects.length * MAXQ * QMARK;
        return { id: p.id, date: p.date, examType: p.examType, title: p.subjects.join(" + "), subjects: p.subjects, clubbed: false,
            rollNo: PROFILE.rollNo, name: PROFILE.name, className: CLS, section: SEC, isCancelled: false, cancelReason: "", isDirect: false,
            subjectScores: s, subjectMax: mx, subjectBreakdown: bd, total, max, pct: +((total / max) * 100).toFixed(1),
            ranks: { SEC: { rank: p.rank, outOf: 40, label: `Section ${CLS} ${SEC}`, scope: "SEC" } }, hasDetails: true };
    };
    const boardOf = (p) => {
        const me = resultOf(p), rows = [];
        for (let i = 1; i <= 10; i++) {
            if (i === p.rank) { rows.push({ rank: i, name: PROFILE.name, rollNo: PROFILE.rollNo, className: CLS, section: SEC, center: "GHUMARWIN", total: me.total, max: me.max, pct: me.pct, subjectScores: me.subjectScores, me: true }); continue; }
            const total = Math.max(0, me.total + (p.rank - i) * 6), ss = {};
            p.subjects.forEach((sub, k) => { ss[sub] = Math.min(80, Math.max(0, Math.round(total / p.subjects.length) + (k - 1) * 2)); });
            rows.push({ rank: i, name: "Classmate " + String.fromCharCode(64 + i), rollNo: "—", className: CLS, section: SEC, center: "GHUMARWIN", total, max: me.max, pct: +((total / me.max) * 100).toFixed(1), subjectScores: ss, me: false });
        }
        return { examType: p.examType, title: me.title, date: p.date, subjects: p.subjects, scope: "SEC", label: `Section ${CLS} ${SEC}`, clubbed: false, rows };
    };
    const detailOf = (p) => {
        const rows = []; let q = 0;
        p.subjects.forEach((sub, i) => {
            const correct = Math.floor(p.got[i] / QMARK), wrong = Math.min(MAXQ - correct, 3);
            for (let k = 0; k < MAXQ; k++) {
                q++; const key = "ABCD"[(q * 7) % 4];
                const st = k < correct ? "right" : k < correct + wrong ? "wrong" : "blank";
                const r = st === "right" ? key : st === "wrong" ? "ABCD"[(q * 7 + 1) % 4] : "";
                rows.push({ q: String(q), s: sub, r, k: key, st, m: st === "right" ? QMARK : st === "wrong" ? -1 : 0 });
            }
        });
        return { rows, scanUrl: "", online: false };
    };

    // ============================ IN-MEMORY DATABASE ============================
    const RAW = firebase.firestore;
    const PASS = ["branches"];                        // public settings: read from the real database
    let realDb = null;
    const real = () => realDb || (realDb = RAW.call(firebase));
    const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
    const baseOf = (name) => {
        if (store[name] || PASS.includes(name)) return name;
        let best = null;
        Object.keys(store).concat(PASS).forEach(b => { if (name.endsWith("_" + b) && (!best || b.length > best.length)) best = b; });
        return best;
    };
    const rowsOf = (path) => {
        const parts = path.split("/");
        if (parts.length !== 1) return {};          // sub-collections (notice acks ...): empty
        const b = baseOf(parts[0]);
        return (b && store[b]) || {};
    };
    const getField = (o, f) => String(f).split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
    const isId = (f) => typeof f !== "string" || f === "__name__";

    let lastTap = 0;
    document.addEventListener("click", () => { lastTap = Date.now(); }, true);
    let toastAt = 0;
    function wrote() {
        if (Date.now() - lastTap > 4000 || Date.now() - toastAt < 3000) return;    // background saves stay quiet
        toastAt = Date.now();
        try {
            const t = document.createElement("div");
            t.textContent = "Demo account: nothing is saved";
            t.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#0f172a;color:#fff;font:800 13px system-ui;padding:10px 16px;border-radius:12px;z-index:2147483647;box-shadow:0 8px 24px rgba(0,0,0,.25)";
            document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
        } catch (e) { }
    }
    const done = () => { wrote(); return Promise.resolve(); };

    function docSnap(ref, data) {
        return { id: ref.id, ref, exists: data !== undefined, metadata: { fromCache: false, hasPendingWrites: false },
            data: () => clone(data), get: (f) => clone(getField(data, f)) };
    }
    function docRef(collPath, id) {
        const path = collPath + "/" + id;
        const ref = {
            id, path, parent: null, firestore: null,
            collection: (c) => collRef(path + "/" + c),
            get: () => Promise.resolve(docSnap(ref, rowsOf(collPath)[id])),
            onSnapshot: (a, b) => { const cb = typeof a === "function" ? a : a && a.next; ref.get().then(s => cb && cb(s)).catch(e => { const f = typeof b === "function" ? b : a && a.error; if (f) f(e); }); return () => { }; },
            set: done, update: done, delete: done,
            isEqual: (o) => !!o && o.path === path
        };
        if (PASS.includes(collPath)) { const r = real().collection(collPath).doc(id); ref.get = (o) => r.get(o); ref.onSnapshot = (...x) => r.onSnapshot(...x); }
        return ref;
    }
    function query(collPath, st) {
        const s = st || { f: [], o: [], lim: 0, last: 0, after: null };
        const next = (ch) => query(collPath, Object.assign({}, s, ch));
        const q = {
            where: (f, op, v) => next({ f: s.f.concat([[f, op, v]]) }),
            orderBy: (f, dir) => next({ o: s.o.concat([[f, dir === "desc" ? -1 : 1]]) }),
            limit: (n) => next({ lim: n }), limitToLast: (n) => next({ last: n }),
            startAfter: (x) => next({ after: x }), startAt: () => q, endAt: () => q, endBefore: () => q,
            get: () => Promise.resolve(run()),
            onSnapshot: (a, b) => { const cb = typeof a === "function" ? a : a && a.next; Promise.resolve().then(() => cb && cb(run())); return () => { }; },
            count: () => ({ get: () => Promise.resolve({ data: () => ({ count: run().size }) }) })
        };
        function test(id, d) {
            return s.f.every(([f, op, v]) => {
                const x = isId(f) ? id : getField(d, f);
                switch (op) {
                    case "==": return x === v;
                    case "!=": return x !== undefined && x !== v;
                    case "<": return x !== undefined && x < v;
                    case "<=": return x !== undefined && x <= v;
                    case ">": return x !== undefined && x > v;
                    case ">=": return x !== undefined && x >= v;
                    case "in": return (v || []).includes(x);
                    case "not-in": return x !== undefined && !(v || []).includes(x);
                    case "array-contains": return Array.isArray(x) && x.includes(v);
                    case "array-contains-any": return Array.isArray(x) && x.some(y => (v || []).includes(y));
                    default: return false;
                }
            });
        }
        function run() {
            const rows = rowsOf(collPath);
            let ids = Object.keys(rows).filter(id => test(id, rows[id]));
            if (s.o.length) ids.sort((a, b) => { for (const [f, dir] of s.o) { const x = isId(f) ? a : getField(rows[a], f), z = isId(f) ? b : getField(rows[b], f); if (x < z) return -dir; if (x > z) return dir; } return 0; });
            if (s.after && s.after.id) { const i = ids.indexOf(s.after.id); if (i >= 0) ids = ids.slice(i + 1); }
            if (s.lim) ids = ids.slice(0, s.lim);
            if (s.last) ids = ids.slice(-s.last);
            const docs = ids.map(id => docSnap(docRef(collPath, id), rows[id]));
            return { docs, size: docs.length, empty: !docs.length, forEach: (f) => docs.forEach(f), query: q,
                metadata: { fromCache: false, hasPendingWrites: false },
                docChanges: () => docs.map((doc, i) => ({ type: "added", doc, oldIndex: -1, newIndex: i })) };
        }
        return q;
    }
    let autoN = 0;
    function collRef(path) {
        if (PASS.includes(path)) { const r = real().collection(path); const c = Object.create(r); c.doc = (id) => docRef(path, id || "demo_" + (++autoN)); c.add = () => done().then(() => docRef(path, "demo_" + (++autoN))); return c; }
        const c = query(path);
        c.id = path.split("/").pop(); c.path = path;
        c.doc = (id) => docRef(path, id || "demo_auto_" + Date.now() + "_" + (++autoN));
        c.add = () => done().then(() => c.doc());
        return c;
    }
    const batch = () => { const b = { set: () => b, update: () => b, delete: () => b, commit: done }; return b; };
    const fakeDb = {
        collection: collRef,
        doc: (p) => { const i = p.lastIndexOf("/"); return docRef(p.slice(0, i), p.slice(i + 1)); },
        collectionGroup: () => query("__none__"),
        batch,
        runTransaction: (fn) => fn({ get: (r) => r.get(), set() { return this; }, update() { return this; }, delete() { return this; } }).then((x) => { wrote(); return x; }),
        settings: () => { }, enablePersistence: () => Promise.resolve(), enableNetwork: () => Promise.resolve(), disableNetwork: () => Promise.resolve(),
        clearPersistence: () => Promise.resolve(), terminate: () => Promise.resolve(), waitForPendingWrites: () => Promise.resolve(),
        get app() { return firebase.app(); }
    };
    const fake = function () { return fakeDb; };
    Object.getOwnPropertyNames(RAW).forEach(k => { if (["length", "name", "prototype", "caller", "arguments"].includes(k)) return; try { fake[k] = RAW[k]; } catch (e) { } });
    firebase.firestore = fake;

    // ============================ SERVER FUNCTIONS ============================
    const rawFetch = window.fetch.bind(window);
    const reply = (obj, status) => Promise.resolve(new Response(JSON.stringify(obj), { status: status || 200, headers: { "Content-Type": "application/json" } }));
    window.fetch = function (input, init) {
        const url = String((input && input.url) || input || "");
        if (/cloudfunctions\.net\/studentResults/.test(url)) {
            let b = {}; try { b = JSON.parse((init && init.body) || "{}"); } catch (e) { }
            const p = PAST.find(x => x.id === b.id);
            if (b.action === "list") return reply({ ok: true, exams: PAST.map(resultOf).sort((a, z) => z.date.localeCompare(a.date)) });
            if (b.action === "board" && p) return reply({ ok: true, board: boardOf(p) });
            if (b.action === "detail" && p) return reply({ ok: true, detail: detailOf(p) });
            return reply({ ok: false, message: "Not available." }, 404);
        }
        if (/cloudfunctions\.net\/(examLive|onlineExam|pushTest|pushRegister)/.test(url)) return reply({ ok: false, message: "Not available in the demo account." }, 403);
        return rawFetch(input, init);
    };
    console.info("[demo] demo student: sample data, nothing is saved");
})();
