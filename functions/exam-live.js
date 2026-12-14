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
//                          events (last 40), unlockAt (written by the invigilator screen)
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
const BYPASS_ROLLS = ["2391"];         // test roll: may check in on any date (same as the student portal)

function createExamLive({ admin, now = () => Date.now() }) {
    const db = admin.firestore();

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
        const startMs = timing ? istMs(date, timing.start) : 0, endMs = timing ? istMs(date, timing.end) : 0;
        if (sec && timing && endMs && t > endMs && !BYPASS_ROLLS.includes(String(stu.rollNo || "").trim()))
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

        const key = crypto.randomBytes(24).toString("hex");
        const id = `${date}_${sid}`;
        const ref = db.collection(prefix + "exam_presence").doc(id);
        const old = (await ref.get()).data() || {};
        const events = (old.events || []).slice(-39);
        const devices = old.devices || {};
        // "entered again" = the same kind of device checked in again (laptop lock + SEB on one laptop is normal)
        const devEntries = ((devices[device] && devices[device].entries) || 0) + 1;
        const entries = Math.max(old.entries || 0, devEntries);
        events.push({ at: t, device, ev: devEntries > 1 ? "entered-again" : "entered" });
        // an Unlock pressed before this check-in does not apply to it
        devices[device] = { keyHash: sha(key), state: "entered", lastAt: t, since: t, entries: devEntries, unlockSeen: old.unlockAt || 0, ua: String(body.ua || "").slice(0, 160) };
        await ref.set({
            date, sid, coll, name: stu.name || "", rollNo: String(stu.rollNo || ""), className: stu.className || "", section: stu.section || "",
            seat, room, entries, devices, events, startMs, endMs, updatedAt: t, firstAt: old.firstAt || t
        }, { merge: true });

        const out = { ok: true, secured: !!(sec && timing), id, prefix, key, seat, room, startMs, endMs, now: t,
            name: stu.name || "", rollNo: String(stu.rollNo || "") };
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
        if (dev.state !== state) {
            upd[`devices.${device}.state`] = state;
            upd[`devices.${device}.since`] = t;
            const events = (d.events || []).slice(-39);
            events.push({ at: t, device, ev: state, note: String(body.note || "").slice(0, 80) });
            upd.events = events;
        }
        // remote unlock from the invigilator screen: delivered once to each device
        let unlock = false;
        if (d.unlockAt && !(dev.unlockSeen >= d.unlockAt)) { unlock = true; upd[`devices.${device}.unlockSeen`] = d.unlockAt; }
        if (dev.lastAt && t - dev.lastAt < 4000 && dev.state === state && !unlock) return { status: 200, json: { ok: true, endMs: d.endMs || 0, now: t } };   // too often: no write
        await ref.update(upd);
        return { status: 200, json: { ok: true, endMs: d.endMs || 0, now: t, unlock } };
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
