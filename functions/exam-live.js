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
// a lab PC's token from its exam browser (it-security.js labToken): "PCNAME.DATE.SIG", checked with the branch's PC key
const ITS = require("./it-security");
const { labSig } = ITS;

// ---- one login for the student's own laptop / iPad (Safe Exam Browser hand-off) ----
// Chrome / Safari (signed in) -> "handoff": a one-time pass (3 minutes, used once) -> SEB opens our light exam file
// (GET ?seb=1&c=PASS) which starts on the login page with the pass -> "redeem" signs the student in inside SEB.
// The pass is kept as a hash in exam_presence/ho_<date>_<sid> (no "date" field, so the live screen never lists it).
const SITE = "https://minervaacademy.web.app";
const FN_HOST = "asia-south1-shop-portal-bbbbb.cloudfunctions.net";
const HO_MS = 3 * 60000;
const passUid = (coll, sid) => { const u = `stu_${coll}_${sid}`; return u.length > 120 ? "stu_" + sha(coll + "/" + sid) : u; };   // same as student-auth.js
// the exam file for a student's own device: like the lab exam file (light), no lab-only settings (SEB service, desktop)
function buildStudentSeb(startUrl, quitPassword) {
    const { setKey, rulesXml, procXml, xmlEsc, TEMPLATE, PORTAL_HOSTS, SEB_REMOTE_TOOLS, SEB_CLOSE_APPS } = ITS;
    let xml = TEMPLATE;
    xml = setKey(xml, "startURL", `<string>${xmlEsc(startUrl)}</string>`);
    xml = setKey(xml, "URLFilterEnable", "<true/>");
    xml = setKey(xml, "URLFilterEnableContentFilter", "<false/>");
    xml = setKey(xml, "URLFilterRules", rulesXml([...PORTAL_HOSTS, "mp.minerva.academy"]));   // + the old exam website (Exam security → other screen)
    xml = setKey(xml, "browserWindowAllowAddressBar", "<false/>");
    xml = setKey(xml, "newBrowserWindowAllowAddressBar", "<false/>");
    xml = setKey(xml, "allowDownUploads", "<false/>");
    xml = setKey(xml, "newBrowserWindowByLinkPolicy", "<integer>1</integer>");      // links open in the same window
    xml = setKey(xml, "newBrowserWindowByScriptPolicy", "<integer>1</integer>");    // pages cannot open new windows either
    xml = setKey(xml, "allowBrowsingBackForward", "<false/>");                     // no Back button (it led to the login page)
    xml = setKey(xml, "allowQuit", "<true/>");
    if (quitPassword) xml = setKey(xml, "hashedQuitPassword", `<string>${sha(quitPassword)}</string>`);
    xml = setKey(xml, "allowWlan", "<true/>");                                     // pick / reconnect Wi-Fi without quitting
    xml = setKey(xml, "allowedDisplaysMaxNumber", "<integer>1</integer>");
    xml = setKey(xml, "allowedDisplaysIgnoreFailure", "<true/>");
    // iPad / iPhone: Apple's exam mode (single app: no app switching, notifications, Siri or dictation)
    xml = setKey(xml, "mobileEnableASAM", "<true/>");
    xml = setKey(xml, "mobileEnableModernAAC", "<true/>");
    xml = setKey(xml, "allowSiri", "<false/>");
    xml = setKey(xml, "allowDictation", "<false/>");
    // remote-control tools (AnyDesk, TeamViewer ...) and the other listed apps: SEB closes them by itself, without asking
    // the student. (A remote tool running as a Windows service cannot be closed by SEB: the student must quit it.)
    xml = setKey(xml, "prohibitedProcesses", "<array>\n" + SEB_REMOTE_TOOLS.map(e => procXml(e, true)).join("") +
        SEB_CLOSE_APPS.filter(e => !/ResetUtility/i.test(e)).map(e => procXml(e, true)).join("") + "    </array>");
    return xml;
}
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
        if (date !== todayIST(t))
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
        if (sec && timing && endMs && t > endOf({ endMs, extraMin: old.extraMin }))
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

    // Chrome / Safari, signed in: a one-time pass for opening the exam in Safe Exam Browser
    async function handoff(idToken, body) {
        let claims;
        try { claims = await admin.auth().verifyIdToken(String(idToken || "")); }
        catch (e) { return { status: 401, json: { ok: false, message: "Sign in again." } }; }
        const coll = claims.coll, sid = claims.sid;
        if (claims.student !== true || !validColl(coll) || !sid || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) return { status: 403, json: { ok: false, message: "Students only." } };
        const date = String(body.date || ""), t = now();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { status: 400, json: { ok: false, message: "Bad request." } };
        if (date !== todayIST(t)) return { status: 403, json: { ok: false, message: "This exam is not today." } };
        const prefix = coll.slice(0, -"students".length);
        const sec = (await db.collection(prefix + "exam_security").doc(date).get()).data();
        if (!sec || !sec.quitPassword) return { status: 409, json: { ok: false, message: "The exam settings are not saved yet. Tell your invigilator." } };
        const rand = crypto.randomBytes(24).toString("hex");
        await db.collection(prefix + "exam_presence").doc(`ho_${date}_${sid}`).set({ h: sha(rand), exp: t + HO_MS, used: 0, coll, sid, d: date, at: t });
        const code = `${prefix}.${date}_${sid}.${rand}`;
        return { status: 200, json: { ok: true, code, sebUrl: `sebs://${FN_HOST}/examLive?seb=1&c=${encodeURIComponent(code)}`, exp: t + HO_MS } };
    }
    // the pass -> its record (not used, not expired); null when it is not valid
    async function passRecord(code) {
        const m = String(code || "").match(/^([a-z0-9_]{0,40})\.(\d{4}-\d{2}-\d{2})_([A-Za-z0-9_-]{1,80})\.([a-f0-9]{48})$/);
        if (!m || !validPrefix(m[1])) return null;
        const ref = db.collection(m[1] + "exam_presence").doc(`ho_${m[2]}_${m[3]}`);
        const snap = await ref.get();
        if (!snap.exists) return null;
        const d = snap.data();
        if (d.h !== sha(m[4]) || d.used || !(d.exp > now()) || d.sid !== m[3] || d.d !== m[2]) return null;
        return { ref, d, prefix: m[1], date: m[2] };
    }
    // GET ?seb=1&c=PASS (Safe Exam Browser downloads its settings): the light exam file, starting on the login page with the pass
    async function sebFile(q) {
        const r = await passRecord(q.c);
        if (!r) return { status: 403, text: "This link has expired. Go back to the student portal and press Start exam again." };
        const sec = (await db.collection(r.prefix + "exam_security").doc(r.date).get()).data() || {};
        const start = `${SITE}/student-login.html?exam=1&ho=${encodeURIComponent(String(q.c))}`;
        return { status: 200, seb: buildStudentSeb(start, sec.quitPassword || "") };
    }
    // inside SEB: the pass -> a sign-in for that student (used once)
    async function redeem(body) {
        const r = await passRecord(body.code);
        if (!r) return { status: 403, json: { ok: false, message: "This link has expired. Close Safe Exam Browser, go back to the student portal and press Start exam again." } };
        const used = await db.runTransaction(async (tx) => {
            const s = await tx.get(r.ref);
            if (!s.exists || s.data().used) return true;
            tx.update(r.ref, { used: now() });
            return false;
        });
        if (used) return { status: 403, json: { ok: false, message: "This link was already used. Go back to the student portal and press Start exam again." } };
        const { coll, sid } = r.d;
        const stu = await db.collection(coll).doc(sid).get();
        if (!stu.exists) return { status: 404, json: { ok: false, message: "Student record not found." } };
        const s = stu.data();
        if (s.isActive === false) return { status: 403, json: { ok: false, message: "Account disabled. Please contact the office." } };
        const customToken = await admin.auth().createCustomToken(passUid(coll, sid), { student: true, coll, sid });
        return { status: 200, json: { ok: true, customToken, coll, sid, branch: branchOfPrefix(r.prefix), student: { rollNo: String(s.rollNo || ""), name: String(s.name || "") } } };
    }

    async function ping(body) {
        const prefix = String(body.prefix || ""), id = String(body.id || ""), key = String(body.key || "");
        const device = DEVICES.includes(body.device) ? body.device : "";
        const sent = STATES.includes(body.state) ? body.state : "writing";
        if (!validPrefix(prefix) || !/^\d{4}-\d{2}-\d{2}_[A-Za-z0-9_-]{1,80}$/.test(id) || key.length < 20 || !device)
            return { status: 400, json: { ok: false } };
        const ref = db.collection(prefix + "exam_presence").doc(id);
        const snap = await ref.get();
        if (!snap.exists) return { status: 404, json: { ok: false } };
        const d = snap.data(), dev = (d.devices || {})[device];
        if (!dev || dev.keyHash !== sha(key)) return { status: 403, json: { ok: false, code: "replaced" } };
        // submitted stays submitted: the server marks it on the submit (online-exam.js), and a device that does not
        // know yet (Android app, SEB) keeps sending "writing" / "left" until the end time.
        // After the submit the record stays "submitted" while the device only says it is still writing (it may not
        // know yet). Leaving the app after the submit (until the end time) is still news: "left" + the alarm.
        // App 2.10.0 sends "submitted" + the reason when it was left after the submit.
        const done = dev.state === "submitted" || !!d.submittedAt;
        const leftNote = String(body.note || "");
        const leftAfter = done && sent === "submitted" && !!leftNote && !OK_NOTES.includes(leftNote);
        const state = leftAfter ? "left" : done && sent === "writing" ? "submitted" : sent;
        const t = now();
        const upd = { updatedAt: t, [`devices.${device}.lastAt`]: t };
        // Android app 2.10+: internet lock (VPN) on / off; only a change is written
        if (device === "android" && (body.net === "locked" || body.net === "open") && dev.net !== body.net) upd[`devices.${device}.net`] = body.net;
        // Android app 2.11: screen really pinned / Minerva is the Home app ("yes" / "no"); only a change is written
        for (const k of ["pinned", "home"])
            if (device === "android" && (body[k] === "yes" || body[k] === "no") && dev[k] !== body[k]) upd[`devices.${device}.${k}`] = body[k];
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
        if (dev.lastAt && t - dev.lastAt < 4000 && !changed && !unlock) return { status: 200, json: { ok: true, endMs: endOf(d), now: t, ...(done ? { submitted: true } : {}) } };   // too often: no write
        await ref.update(upd);
        if (alarm) {
            try {
                await Promise.race([alarmPush(prefix, d, device, state), new Promise(r => setTimeout(r, 6000))]);
            } catch (e) { console.warn("[exam-live] alert push", e.message); }
        }
        return { status: 200, json: { ok: true, endMs: endOf(d), now: t, unlock, ...(done || state === "submitted" ? { submitted: true } : {}) } };
    }

    async function handle(idToken, body) {
        body = body || {};
        try {
            if (body.action === "checkin") return await checkin(idToken, body);
            if (body.action === "ping") return await ping(body);
            if (body.action === "handoff") return await handoff(idToken, body);
            if (body.action === "redeem") return await redeem(body);
            return { status: 400, json: { ok: false, message: "Unknown action." } };
        } catch (e) {
            console.error("[exam-live]", e);
            return { status: 500, json: { ok: false, message: "Server error." } };
        }
    };
    handle.sebFile = async (q) => { try { return await sebFile(q || {}); } catch (e) { console.error("[exam-live] seb", e); return { status: 500, text: "Server error." }; } };
    return handle;
}

module.exports = { createExamLive, secKey, istMs, buildStudentSeb };
