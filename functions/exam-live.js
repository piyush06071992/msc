// =====================================================================================
// EXAM LIVE: online-exam check-in and device signals (invigilator room screen)
//
//   checkin (student, signed in)  -> the student's seat, room, exam end time (from Exam Manager ->
//                                    Exam security: timetable timing of the section), the invigilator
//                                    PIN as a protected hash, and a private key for this device
//   ping    (device, with its key) -> "still here" + state: writing / submitted / left / restarted /
//                                    closed. Answers with the end time and a remote unlock when the
//                                    invigilator pressed Unlock for this student.
//
// Records (branch + session prefix, staff only; students never read them):
//   exam_security/{date}   set in Exam Manager: pin, quitPassword, pinSalt/pinHash/pinIter,
//                          sections { "CLASS|SECTION": { start: "09:00", end: "12:00" } }
//   exam_presence/{date}_{sid}  one per student: seat, room, devices { android|guard|seb: {...} },
//                          events (last 40), unlockAt + extraMin (written by the invigilator screen),
//                          lab (the lab PC's name when the student checked in from a lab PC's exam browser)
// =====================================================================================
const crypto = require("crypto");

const U = (x) => String(x === undefined || x === null ? "" : x).trim().toUpperCase();
const N = (x) => U(x).replace(/[^A-Z0-9]/g, "");
const secKey = (cls, sec) => `${N(cls)}|${N(sec)}`;
const validColl = (c) => /^[a-z0-9_]{0,40}students$/.test(c || "");
const validPrefix = (p) => /^[a-z0-9_]{0,40}$/.test(p || "") && (!p || p.endsWith("_"));
const branchOfPrefix = (p) => p ? p.replace(/_+$/, "").split("_")[0].toUpperCase() : "GHUMARWIN";
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const DEVICES = ["android", "guard", "seb"];
const STATES = ["writing", "submitted", "left", "restarted", "closed", "entered"];
const IST = 5.5 * 3600e3;
const todayIST = (now) => new Date(now + IST).toISOString().slice(0, 10);
// "2026-12-14" + "12:00" (India time) -> ms
const istMs = (date, hhmm) => {
    const m = String(hhmm || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 0;
    return Date.parse(`${date}T${m[1].padStart(2, "0")}:${m[2]}:00+05:30`);
};
const BYPASS_ROLLS = ["2391"];
// a lab PC's token from its exam browser (it-security.js labToken): "PCNAME.DATE.SIG", checked with the branch's PC key
const { labSig } = require("./it-security");
const endOf = (d) => (d.endMs ? d.endMs + Math.max(0, +d.extraMin || 0) * 60000 : 0);   // + the invigilator's extra minutes         // test roll: may check in on any date (same as the student portal)

// notes that mean the lock was closed on purpose (invigilator PIN / Unlock / exam time over): no alarm
const OK_NOTES = ["pin", "unlock", "end"];
const ALARM_STATES = ["left", "closed", "restarted"];
const DEV_NAME = { android: "Android app", guard: "Laptop lock", seb: "SEB" };
const STATE_TEXT = { left: "left the exam / lock stopped", closed: "closed the secure app", restarted: "restarted the device" };

// sendPush(data): optional, sends a phone alert (push.js sendOutbox) to the invigilators on duty in the student's room
function createExamLive({ admin, now = () => Date.now(), sendPush = null }) {
    const db = admin.firestore();

    // e-mails of the staff on the exam duty chart of this date for one room (all shifts of the date)
    async function dutyEmails(prefix, date, room) {
        const want = N(String(room || "").split(" [")[0]);
        if (!want) return [];
        const id = admin.firestore.FieldPath.documentId();
        const snap = await db.collection(prefix + "duty_rosters").where(id, ">=", "exam_duty_" + date).where(id, "<=", "exam_duty_" + date + "\uf8ff").get();
        const out = new Set();
        snap.forEach(doc => {
            const rd = doc.data().rosterData || {};
            Object.keys(rd).forEach(rn => {
                if (N(rn.split(" [")[0]) !== want) return;
                Object.values((rd[rn] || {}).columns || {}).forEach(c => { if (c && c.staff && c.staff.email) out.add(String(c.staff.email).trim()); });
            });
        });
        return [...out];
    }

    async function alarmPush(prefix, d, device, state) {
        if (!sendPush || !d.room) return;
        const emails = await dutyEmails(prefix, d.date, d.room);
        if (!emails.length) return;
        const who = [d.seat ? "Seat " + String(d.seat).replace(String(d.room) + "-", "") : "", d.rollNo ? "Roll " + d.rollNo : ""].filter(Boolean).join(" · ");
        await sendPush({
            kind: "EXAM_LIVE_ALERT",
            title: "🚨 EXAM ALERT · " + d.room,
            body: (who ? who + ": " : "") + DEV_NAME[device] + " — " + STATE_TEXT[state] + ". Go to the student now.",
            link: "exam-live.html?date=" + d.date,
            emails
        });
    }

    async function checkin(idToken, body) {
        let claims;
        try { claims = await admin.auth().verifyIdToken(String(idToken || "")); }
        catch (e) { return { status: 401, json: { ok: false, message: "Sign in again." } }; }
        const coll = claims.coll, sid = claims.sid;
        if (claims.student !== true || !validColl(coll) || !sid) return { status: 403, json: { ok: false, message: "Students only." } };
        const date = String(body.date || "");
        const device = DEVICES.includes(body.device) ? body.device : "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !device) return { status: 400, json: { ok: false, message: "Bad request." } };
        const prefix = coll.slice(0, -"students".length);

        const stuSnap = await db.collection(coll).doc(sid).get();
        if (!stuSnap.exists) return { status: 404, json: { ok: false, message: "Student record not found." } };
        const stu = stuSnap.data();
        const t = now();
        if (date !== todayIST(t) && !BYPASS_ROLLS.includes(String(stu.rollNo || "").trim()))
            return { status: 403, json: { ok: false, message: "This exam is not today." } };

        const secSnap = await db.collection(prefix + "exam_security").doc(date).get();
        const sec = secSnap.exists ? secSnap.data() : null;
        const timing = sec && sec.sections ? sec.sections[secKey(stu.className, stu.section)] : null;
        // our own exam screen: each student writes from their own start (late entry), so the lock lasts until the close time
        const own = !!(sec && sec.onlineScreen === "own");
        const startMs = timing ? istMs(date, timing.start) : 0, endMs = timing ? ((own && timing.closeAt && istMs(date, timing.closeAt)) || istMs(date, timing.end)) : 0;
        const id = `${date}_${sid}`;
        const ref = db.collection(prefix + "exam_presence").doc(id);
        const old = (await ref.get()).data() || {};
        if (sec && timing && endMs && t > endOf({ endMs, extraMin: old.extraMin }) && !BYPASS_ROLLS.includes(String(stu.rollNo || "").trim()))
            return { status: 403, json: { ok: false, message: "This exam is over." } };

        // seat + room from the seating plan of the date
        let seat = "", room = "";
        try {
            const center = branchOfPrefix(prefix);
            const rooms = await db.collection("exam_seating_rooms").where("date", "==", date).where("center", "==", center).get();
            rooms.forEach(d => {
                const a = d.data().allocations || {};
                Object.keys(a).forEach(k => { if (!seat && a[k] && a[k].id === sid) { seat = k; room = d.data().roomName || d.id; } });
            });
        } catch (e) { console.warn("[exam-live] seating", e.message); }

        // from a lab PC (IT Security exam browser)? The token is checked, never trusted as written
        let lab = "";
        const lt = String(body.lab || "").match(/^([A-Z0-9_-]{1,40})\.(\d{4}-\d{2}-\d{2})\.([a-f0-9]{24})$/);
        if (lt && device === "seb" && lt[2] === date) {
            try {
                const branch = branchOfPrefix(prefix);
                const it = await db.collection("it_security").doc(branch).get();
                const cfg = it.exists ? it.data() : null;
                if (cfg && cfg.pcKey && labSig(cfg, branch, lt[1], date) === lt[3]) lab = lt[1];
            } catch (e) { console.warn("[exam-live] lab token", e.message); }
        }

        const key = crypto.randomBytes(24).toString("hex");
        const events = (old.events || []).slice(-39);
        const devices = old.devices || {};
        // "entered again" = the same kind of device checked in again (laptop lock + SEB on one laptop is normal)
        const devEntries = ((devices[device] && devices[device].entries) || 0) + 1;
        const entries = Math.max(old.entries || 0, devEntries);
        events.push({ at: t, device, ev: devEntries > 1 ? "entered-again" : "entered", ...(lab ? { note: "lab " + lab } : {}) });
        // an Unlock pressed before this check-in does not apply to it
        devices[device] = { keyHash: sha(key), state: "entered", lastAt: t, since: t, entries: devEntries, unlockSeen: old.unlockAt || 0, ua: String(body.ua || "").slice(0, 160), lab };
        await ref.set({
            date, sid, coll, name: stu.name || "", rollNo: String(stu.rollNo || ""), className: stu.className || "", section: stu.section || "",
            seat, room, entries, devices, events, startMs, endMs, updatedAt: t, firstAt: old.firstAt || t, ...(lab ? { lab } : {})
        }, { merge: true });

        const out = { ok: true, secured: !!(sec && timing), id, prefix, key, seat, room, startMs, endMs: endOf({ endMs, extraMin: old.extraMin }), now: t, lab,
            name: stu.name || "", rollNo: String(stu.rollNo || ""), screen: own ? "own" : "" };
        if (sec && sec.pinHash) out.pin = { salt: sec.pinSalt, hash: sec.pinHash, iter: sec.pinIter || 150000 };
        return { status: 200, json: out };
    }

    async function ping(body) {
        const prefix = String(body.prefix || ""), id = String(body.id || ""), key = String(body.key || "");
        const device = DEVICES.includes(body.device) ? body.device : "";
        const state = STATES.includes(body.state) ? body.state : "writing";
        if (!validPrefix(prefix) || !/^\d{4}-\d{2}-\d{2}_[A-Za-z0-9_-]{1,80}$/.test(id) || key.length < 20 || !device)
            return { status: 400, json: { ok: false } };
        const ref = db.collection(prefix + "exam_presence").doc(id);
        const snap = await ref.get();
        if (!snap.exists) return { status: 404, json: { ok: false } };
        const d = snap.data(), dev = (d.devices || {})[device];
        if (!dev || dev.keyHash !== sha(key)) return { status: 403, json: { ok: false, code: "replaced" } };
        const t = now();
        const upd = { updatedAt: t, [`devices.${device}.lastAt`]: t };
        // a new note on the same state is news too: "left" (left the app) -> "left" + "pin" (closed with the PIN)
        const note = String(body.note || "").slice(0, 80);
        const lastEv = (d.events || []).filter(e => e.device === device).pop();
        const changed = dev.state !== state || (!!note && note !== ((lastEv && lastEv.note) || ""));
        if (changed) {
            upd[`devices.${device}.state`] = state;
            upd[`devices.${device}.since`] = t;
            const events = (d.events || []).slice(-39);
            events.push({ at: t, device, ev: state, note });
            upd.events = events;
        }
        const alarm = changed && dev.state !== state && ALARM_STATES.includes(state) && !OK_NOTES.includes(note);
        // remote unlock from the invigilator screen: delivered once to each device
        let unlock = false;
        if (d.unlockAt && !(dev.unlockSeen >= d.unlockAt)) { unlock = true; upd[`devices.${device}.unlockSeen`] = d.unlockAt; }
        if (dev.lastAt && t - dev.lastAt < 4000 && !changed && !unlock) return { status: 200, json: { ok: true, endMs: endOf(d), now: t } };   // too often: no write
        await ref.update(upd);
        if (alarm) {
            try {
                await Promise.race([alarmPush(prefix, d, device, state), new Promise(r => setTimeout(r, 6000))]);
            } catch (e) { console.warn("[exam-live] alert push", e.message); }
        }
        return { status: 200, json: { ok: true, endMs: endOf(d), now: t, unlock } };
    }

    return async function handle(idToken, body) {
        body = body || {};
        try {
            if (body.action === "checkin") return await checkin(idToken, body);
            if (body.action === "ping") return await ping(body);
            return { status: 400, json: { ok: false, message: "Unknown action." } };
        } catch (e) {
            console.error("[exam-live]", e);
            return { status: 500, json: { ok: false, message: "Server error." } };
        }
    };
}

module.exports = { createExamLive, secKey, istMs };
