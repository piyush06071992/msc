// =====================================================================================
// STUDENT LOGINS on the server (Cloud Function "studentAuth", wired in index.js)
//
// Before this, the whole student login ran in the browser: the page downloaded the
// student record (with a READABLE password), compared the password in the browser, and
// checked the mobile number in the browser for "set password" / "forgot". That only works
// while the student collection is open to read, and it exposes the password and the mobiles.
//
// This moves the check to the server and replaces the readable password with a salted
// scrypt hash (pwHash). The browser never sees the password or the hash, and the mobile
// numbers are verified on the server. Students keep logging in exactly as before.
//
// Actions (POST JSON { action, ... }). `collection` is the student collection name the page
// already resolved (e.g. "students", "dharamshala_students"); the server only accepts a name
// that ends in "students".
//   identify        { collection, roll } -> { ok, student:{ id, rollNo, name, hasPassword, isActive,
//                                           statusChangeDate, statusRemark } }   (first step, before
//                                           the student is signed in; nothing private is returned)
//   login           { collection, roll, password }  -> { ok, customToken }  or { ok:false, code:"SET_NEW" }
//                                                       (no password yet: the page shows "set password")
//   setup           { collection, roll, mobile, newPassword } -> { ok, customToken }   (first password)
//   resetWithMobile { collection, roll, mobile, newPassword } -> { ok }   (forgot password)
//
// customToken: a Firebase sign-in pass for this one student (uid "stu_<collection>_<docId>",
// claims { student:true, coll, sid }). The page signs in with it, so every database request
// from the student pages carries who the student is; the database rules use this to show a
// student only their own records. If the pass cannot be made the login still works (as before).
//
// pwHash format:  scrypt$<saltHex>$<hashHex>  (one-way; safe even in an open collection).
// A readable `password` left from before is checked once at the next login and then replaced
// by the hash and deleted. Nothing else in the app reads the student password field.
// =====================================================================================
"use strict";
const crypto = require("crypto");

function createStudentAuth({ admin, clock = () => Date.now() }) {
    const db = admin.firestore(), FV = admin.firestore.FieldValue;
    const MIN_LEN = 6, MAX_FAILS = 8, LOCK_MIN = 15;

    const clean = (x, n = 200) => String(x == null ? "" : x).trim().slice(0, n);
    const ok = (json) => ({ status: 200, json: { ok: true, ...json } });
    const fail = (code, message, status = 400, extra) => ({ status, json: { ok: false, code, message, ...(extra || {}) } });
    const sameBuf = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

    // ---------- password hashing (scrypt, per-user salt) ----------
    function makeHash(password) {
        const salt = crypto.randomBytes(16).toString("hex");
        const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
        return `scrypt$${salt}$${hash}`;
    }
    function hashOk(password, stored) {
        const parts = String(stored || "").split("$");
        if (parts.length !== 3 || parts[0] !== "scrypt") return false;
        let hash; try { hash = crypto.scryptSync(String(password), parts[1], 64).toString("hex"); } catch (e) { return false; }
        return sameBuf(hash, parts[2]);
    }

    // ---------- find the student record ----------
    // The collection name is validated so this can only ever read a student collection.
    const validCollection = (c) => /^[a-z0-9_]{0,40}students$/.test(c);
    async function findStudent(collection, roll) {
        const col = clean(collection, 60), r = clean(roll, 40).toUpperCase();
        if (!validCollection(col) || !r) return null;
        const snap = await db.collection(col).where("rollNo", "==", r).limit(1).get();
        return snap.empty ? null : snap.docs[0];
    }

    const cleanPhone = (num) => (num ? String(num).replace(/\D/g, "").slice(-10) : "");
    function mobileMatches(d, mobile) {
        const m = cleanPhone(mobile);
        if (m.length !== 10) return false;
        return [d.fMobile, d.mMobile, d.whatsapp1, d.whatsapp2].map(cleanPhone).includes(m);
    }

    function disabledMsg(d) {
        if (d.isActive !== false) return null;
        const offset = new Date().getTimezoneOffset() * 60000;
        const todayISO = new Date(clock() - offset).toISOString().split("T")[0];
        if (!d.statusChangeDate || todayISO >= d.statusChangeDate) {
            return `Account disabled: ${clean(d.statusRemark, 200) || "Please contact the office."}`;
        }
        return null;
    }

    // ---------- demo student (roll T001, Ghumarwin) ----------
    // Shared by many phones for showing the student app. Its sign-in pass says demo (not student), so it cannot
    // read the real database: the student pages show fixed demo data (demo-db.js). Its password cannot be changed
    // from the login page (so one person cannot lock everyone else out).
    const isDemo = (doc) => /^(ghumarwin_[a-z0-9_]*)?students$/.test(doc.ref.parent.id) && String(doc.data().rollNo || "").trim().toUpperCase() === "T001";

    // ---------- Firebase sign-in pass ----------
    async function passFor(doc) {
        const coll = doc.ref.parent.id, sid = doc.id;
        let uid = `stu_${coll}_${sid}`;
        if (uid.length > 120) uid = "stu_" + crypto.createHash("sha256").update(coll + "/" + sid).digest("hex");
        try { return await admin.auth().createCustomToken(uid, isDemo(doc) ? { demo: true, coll, sid } : { student: true, coll, sid }); }
        catch (e) { console.warn("studentAuth: sign-in pass", e.message); return null; }
    }
    const okIn = async (doc, extra) => ok({ ...(extra || {}), customToken: await passFor(doc) });

    async function noteFail(doc) {
        const d = doc.data(), n = (d.pwFails || 0) + 1;
        await doc.ref.update(n >= MAX_FAILS ? { pwFails: 0, pwLockUntil: clock() + LOCK_MIN * 60000 } : { pwFails: n });
    }

    // ---------- login ----------
    async function login(b) {
        const password = String(b.password == null ? "" : b.password);
        const BAD = fail("BAD_LOGIN", "Invalid password.", 401);
        const doc = await findStudent(b.collection, b.roll);
        if (!doc) return fail("NOT_FOUND", "Record not found. Please check your branch and roll number.", 404);
        const d = doc.data();
        const dis = disabledMsg(d); if (dis) return fail("DISABLED", dis, 403);
        if ((d.pwLockUntil || 0) > clock()) return fail("LOCKED", `Too many wrong attempts. Please try again after ${LOCK_MIN} minutes.`, 429);
        if (!password) return BAD;

        // already hashed
        if (d.pwHash) {
            if (hashOk(password, d.pwHash)) { if (d.pwFails) await doc.ref.update({ pwFails: 0 }); return okIn(doc); }
            await noteFail(doc); return BAD;
        }
        // old readable password: check once, then replace with a hash and delete it
        if (d.password != null && d.password !== "") {
            if (sameBuf(d.password, password)) {
                if (password.length < MIN_LEN) return fail("SET_NEW", "Please set a new password (at least 6 characters).", 200);
                await doc.ref.update({ pwHash: makeHash(password), password: FV.delete(), pwFails: 0 });
                return okIn(doc);
            }
            await noteFail(doc); return BAD;
        }
        // no password at all: the page should show "set password"
        return fail("SET_NEW", "Please set your password.", 200);
    }

    // ---------- identify (first step of the login page) ----------
    async function identify(b) {
        const doc = await findStudent(b.collection, b.roll);
        if (!doc) return fail("NOT_FOUND", "Record not found. Please check your branch and roll number.", 404);
        const d = doc.data();
        return ok({ student: {
            id: doc.id, rollNo: clean(d.rollNo, 40), name: clean(d.name, 120),
            hasPassword: !!(d.pwHash || (d.password != null && d.password !== "")),
            isActive: d.isActive !== false, statusChangeDate: clean(d.statusChangeDate, 20), statusRemark: clean(d.statusRemark, 200),
        } });
    }

    // ---------- set first password / forgot (verify a registered mobile number) ----------
    async function setWithMobile(b, which) {
        const newPassword = String(b.newPassword || "");
        const doc = await findStudent(b.collection, b.roll);
        if (!doc) return fail("NOT_FOUND", "Record not found. Please check your branch and roll number.", 404);
        const d = doc.data();
        const dis = disabledMsg(d); if (dis) return fail("DISABLED", dis, 403);
        if (isDemo(doc) && (d.pwHash || d.password)) return fail("DEMO", "This is the demo account: its password cannot be changed here.", 403);
        if (!mobileMatches(d, b.mobile)) return fail("BAD_MOBILE", "Mobile number does not match the records for this roll number.", 401);
        if (newPassword.length < MIN_LEN) return fail("WEAK", "The password must have at least 6 characters.");
        await doc.ref.update({ pwHash: makeHash(newPassword), password: FV.delete(), pwFails: 0, pwLockUntil: 0, pwChangedAt: clock() });
        // setup logs the student straight in; after "forgot" the page asks them to log in again
        return which === "setup" ? okIn(doc, { set: which }) : ok({ set: which });
    }

    return async function handle(body) {
        const b = body || {};
        try {
            switch (b.action) {
                case "identify": return await identify(b);
                case "login": return await login(b);
                case "setup": return await setWithMobile(b, "setup");
                case "resetWithMobile": return await setWithMobile(b, "reset");
                default: return fail("BAD_REQUEST", "Unknown action.");
            }
        } catch (e) {
            console.error("studentAuth", b && b.action, e);
            return fail("SERVER", "Something went wrong. Please try again.", 500);
        }
    };
}

module.exports = { createStudentAuth };
