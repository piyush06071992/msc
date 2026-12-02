// =====================================================================================
// STAFF LOGINS → FIREBASE AUTHENTICATION (Cloud Function "staffAuth", see index.js)
//
// Staff keep logging in exactly as before (email or mobile + their password). Behind the scenes
// each approved staff member gets a Firebase Authentication account, and the readable password in
// staff_applications can then be deleted. Nothing here ever stores a password in Firestore.
//
// Actions (POST JSON { action, ... }):
//   login   { identifier, password }          -> { ok, authEmail, staffId }  (client then signs in
//                                                with Firebase using authEmail + the same password)
//            or { ok:false, code:"SET_NEW", staffId, setupToken }  when a new password must be set
//            (old password shorter than 6 characters, or a one-time password given by admin)
//   setup   { staffId, setupToken, newPassword } -> { ok, authEmail, staffId }
//   forgot  { identifier }                    -> Firebase emails a reset link to the staff email { sentTo (masked) }
// Admin only (header Authorization: Bearer <Firebase ID token of an admin login>):
//   status  {}                     -> counts
//   migrate {}                     -> creates accounts with the CURRENT passwords (silent move)
//   cleanup {}                     -> deletes the readable passwords of staff who have an account
//   reset   { staffId }            -> { tempPassword } one-time (only for staff who cannot use their email)
//
// Staff accounts carry the custom claim { staff: true, staffId } so the admin login can refuse them.
// An email that already has a non-staff password login (e.g. an admin account) is never touched.
// =====================================================================================
"use strict";
const crypto = require("crypto");

const API_KEY = "AIzaSyCSXjpko1RN6D4a3yYqFYdsZOfdxord-MQ";   // public web key (same as the pages)
const MAX_FAILS = 6, LOCK_MIN = 15, SETUP_MIN = 30, MIN_LEN = 6;

function createStaffAuth({ admin, idtBase = "https://identitytoolkit.googleapis.com", fetchFn = fetch, clock = () => Date.now() }) {
    const db = admin.firestore(), auth = admin.auth(), FV = admin.firestore.FieldValue;
    const apps = () => db.collection("staff_applications");
    const clean = (x, n = 200) => String(x == null ? "" : x).trim().slice(0, n);
    const normEmail = (x) => clean(x).toLowerCase();
    const sha = (x) => crypto.createHash("sha256").update(String(x)).digest("hex");
    const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
    const ok = (json) => ({ status: 200, json: { ok: true, ...json } });
    const fail = (code, message, status = 400, extra) => ({ status, json: { ok: false, code, message, ...(extra || {}) } });
    const nameOf = (d) => { const det = d.details || {}; const k = Object.keys(det).find(x => x.toLowerCase() === "full name") || Object.keys(det).find(x => x.toLowerCase().includes("name")); return clean((k && det[k]) || d.name || ""); };
    const branchOf = (d) => { const det = d.details || {}; const k = Object.keys(det).find(x => /center|branch/i.test(x)); return clean((k && det[k]) || d.center || d.branch || ""); };
    const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
    // the login email of the Firebase account (staff without a usable email get an internal one)
    const authEmailFor = (id, d) => { const e = normEmail(d.email); return validEmail(e) ? e : `staff.${String(id).toLowerCase().replace(/[^a-z0-9]/g, "")}@staff.minerva.internal`; };

    // ---------- create (or adopt) the Firebase account of one staff record ----------
    async function ensureAccount(id, d, password) {
        const email = authEmailFor(id, d);
        let user = null;
        try { user = await auth.getUserByEmail(email); } catch (e) { if (e.code !== "auth/user-not-found") throw e; }
        if (user) {
            const claims = user.customClaims || {};
            const hasPassword = (user.providerData || []).some(p => p.providerId === "password");
            if (!claims.staff && hasPassword) return { conflict: "This email already has another (non-staff) login, e.g. an admin account. Not changed." };
            await auth.updateUser(user.uid, { password, disabled: false });
            if (!claims.staff || claims.staffId !== id) await auth.setCustomUserClaims(user.uid, { ...claims, staff: true, staffId: id });
        } else {
            const base = { email, password, displayName: nameOf(d).slice(0, 100) || undefined };
            try { user = await auth.createUser({ uid: id, ...base }); }
            catch (e) { if (e.code === "auth/uid-already-exists") user = await auth.createUser(base); else throw e; }
            await auth.setCustomUserClaims(user.uid, { staff: true, staffId: id });
        }
        await apps().doc(id).update({ authUid: user.uid, authEmail: email, authMigratedAt: clock() });
        return { uid: user.uid, email };
    }

    // ---------- check a password against the Firebase account ----------
    async function passwordOk(email, password) {
        const r = await fetchFn(`${idtBase}/v1/accounts:signInWithPassword?key=${API_KEY}`, {
            method: "POST", headers: { "Content-Type": "application/json", "Referer": "https://minervaacademy.web.app/" },
            body: JSON.stringify({ email, password, returnSecureToken: false })
        });
        if (r.ok) return { ok: true };
        let msg = ""; try { msg = ((await r.json()).error || {}).message || ""; } catch (e) { }
        if (/TOO_MANY_ATTEMPTS/.test(msg)) return { ok: false, locked: true };
        if (/USER_DISABLED/.test(msg)) return { ok: false, disabled: true };
        return { ok: false };
    }

    async function findStaff(identifier) {
        const raw = clean(identifier, 120);
        if (!raw) return [];
        if (raw.includes("@")) {
            const s = await apps().where("email", "==", raw.toLowerCase()).where("status", "==", "approved").get();
            return s.docs;
        }
        const tries = [...new Set([raw, raw.replace(/\s+/g, "")])];
        const out = new Map();
        for (const t of tries) {
            (await apps().where("mobile", "==", t).where("status", "==", "approved").get()).docs.forEach(x => out.set(x.id, x));
            if (/^\d+$/.test(t)) (await apps().where("mobile", "==", Number(t)).where("status", "==", "approved").get()).docs.forEach(x => out.set(x.id, x));
        }
        return [...out.values()];
    }

    // once the admin has deleted the readable passwords (step 2), people moved later lose theirs at once
    const flagDoc = () => db.collection("system_metadata").doc("staff_auth");
    async function cleanupDone() { try { return !!((await flagDoc().get()).data() || {}).cleanupDone; } catch (e) { return false; } }

    async function giveSetupToken(id) {
        const token = crypto.randomBytes(24).toString("hex");
        await apps().doc(id).update({ authSetup: { hash: sha(id + ":" + token), exp: clock() + SETUP_MIN * 60000 } });
        return token;
    }
    async function noteFail(doc) {
        const d = doc.data(), n = (d.staffLoginFails || 0) + 1;
        await doc.ref.update(n >= MAX_FAILS ? { staffLoginFails: 0, staffLockUntil: clock() + LOCK_MIN * 60000 } : { staffLoginFails: n });
    }

    async function login(b) {
        const password = String(b.password == null ? "" : b.password);
        const BAD = fail("BAD_LOGIN", "Wrong email / mobile number or password.", 401);
        if (!password) return BAD;
        const docs = await findStaff(b.identifier);
        if (!docs.length) return BAD;
        let lockedSeen = false;
        for (const doc of docs) {
            const d = doc.data();
            if ((d.staffLockUntil || 0) > clock()) { lockedSeen = true; continue; }
            if (d.authUid && d.authEmail) {
                const v = await passwordOk(d.authEmail, password);
                if (v.locked) { lockedSeen = true; continue; }
                if (v.disabled) return fail("DISABLED", "This login is switched off. Please contact the office.", 403);
                if (v.ok) {
                    if (d.staffLoginFails) await doc.ref.update({ staffLoginFails: 0 });
                    if (d.mustChangePassword) return fail("SET_NEW", "Please set your new password.", 200, { staffId: doc.id, setupToken: await giveSetupToken(doc.id), reason: "ONE_TIME" });
                    return ok({ authEmail: d.authEmail, staffId: doc.id });
                }
                await noteFail(doc);
                continue;
            }
            // not moved yet: check the old password once, then move this person now
            if (d.password != null && d.password !== "" && sameText(d.password, password)) {
                if (password.length < MIN_LEN) return fail("SET_NEW", "Please set a new password (at least 6 characters).", 200, { staffId: doc.id, setupToken: await giveSetupToken(doc.id), reason: "SHORT" });
                const r = await ensureAccount(doc.id, d, password);
                if (!r.conflict && await cleanupDone()) await doc.ref.update({ password: FV.delete() });
                // same email as an admin (non-staff) login: keep the old way for this person, never touch the admin account
                if (r.conflict) return ok({ authEmail: null, staffId: doc.id, oldLogin: true });
                return ok({ authEmail: r.email, staffId: doc.id });
            }
            if (d.password != null) await noteFail(doc);
        }
        if (lockedSeen) return fail("LOCKED", `Too many wrong attempts. Please try again after ${LOCK_MIN} minutes.`, 429);
        return BAD;
    }

    // ---------- forgot password: Firebase sends a reset link to the staff member's own email ----------
    const maskEmail = (e) => { const [u, d] = String(e).split("@"); return (u.length <= 2 ? u[0] + "*" : u.slice(0, 2) + "*".repeat(Math.min(6, u.length - 2))) + "@" + d; };
    async function forgot(b) {
        const docs = (await findStaff(b.identifier)).filter(x => validEmail(normEmail(x.data().email)));
        const NONE = fail("NO_EMAIL", "No email is saved for this login. Please ask the office for a one-time password.", 404);
        if (!docs.length) return NONE;
        const doc = docs[0], d = doc.data();
        if ((d.resetMailAt || 0) > clock() - 120000) return fail("WAIT", "A reset email was sent just now. Please check your inbox (and Spam), or try again in 2 minutes.", 429);
        let email = d.authEmail;
        if (!d.authUid || !email) {
            // not moved yet: make the Firebase login now with a random password; the email link sets the real one
            const r = await ensureAccount(doc.id, d, crypto.randomBytes(18).toString("base64"));
            if (r.conflict) return fail("CONFLICT", "Your login needs the office's help. Please ask the office for a one-time password.", 409);
            email = r.email;
            await doc.ref.update({ password: FV.delete() });
        }
        const r = await fetchFn(`${idtBase}/v1/accounts:sendOobCode?key=${API_KEY}`, {
            method: "POST", headers: { "Content-Type": "application/json", "Referer": "https://minervaacademy.web.app/" },
            body: JSON.stringify({ requestType: "PASSWORD_RESET", email })
        });
        if (!r.ok) { let m = ""; try { m = ((await r.json()).error || {}).message || ""; } catch (e) { } console.error("staffAuth forgot sendOobCode", m); return fail("MAIL_FAILED", "Could not send the email right now. Please try again later or ask the office.", 502); }
        await doc.ref.update({ resetMailAt: clock(), mustChangePassword: FV.delete(), staffLoginFails: 0, staffLockUntil: 0 });
        return ok({ sentTo: maskEmail(email) });
    }

    async function setup(b) {
        const id = clean(b.staffId, 128), newPassword = String(b.newPassword || "");
        if (!id || !b.setupToken) return fail("BAD_REQUEST", "Please log in again.");
        if (newPassword.length < MIN_LEN) return fail("WEAK", "The new password must have at least 6 characters.");
        const doc = await apps().doc(id).get();
        if (!doc.exists || doc.data().status !== "approved") return fail("BAD_REQUEST", "Please log in again.");
        const d = doc.data(), st = d.authSetup || {};
        if (!st.hash || (st.exp || 0) < clock() || !sameText(st.hash, sha(id + ":" + clean(b.setupToken, 100)))) return fail("EXPIRED", "This step has expired. Please log in again.", 401);
        let email;
        if (d.authUid && d.authEmail) { await auth.updateUser(d.authUid, { password: newPassword }); email = d.authEmail; }
        else { const r = await ensureAccount(id, d, newPassword); if (r.conflict) return fail("CONFLICT", "Your login needs the office's help. Please contact the admin.", 409); email = r.email; }
        await apps().doc(id).update({ authSetup: FV.delete(), mustChangePassword: FV.delete(), password: FV.delete(), staffLoginFails: 0, passwordChangedAt: clock() });
        return ok({ authEmail: email, staffId: id });
    }

    // ---------- admin ----------
    async function adminCaller(idToken) {
        if (!idToken) return null;
        try {
            const t = await auth.verifyIdToken(idToken);
            if (t.staff || t.student) return null;
            if (((t.firebase || {}).sign_in_provider) !== "password") return null;
            return t;
        } catch (e) { return null; }
    }
    const tempPassword = () => {
        const L = "ABCDEFGHJKMNPQRSTUVWXYZ", D = "23456789", pick = (s, n) => Array.from(crypto.randomBytes(n), x => s[x % s.length]).join("");
        return `MSC-${pick(D, 4)}-${pick(L, 2)}`;
    };

    async function status() {
        const s = await apps().where("status", "==", "approved").get();
        const c = { approved: s.size, withLogin: 0, oldPasswordLeft: 0, notMovedYet: 0, shortPassword: 0, noPassword: 0, oneTimePending: 0 };
        s.docs.forEach(x => {
            const d = x.data(), has = d.password != null && d.password !== "";
            if (d.authUid) c.withLogin++;
            if (has) c.oldPasswordLeft++;
            if (!d.authUid && has) { c.notMovedYet++; if (String(d.password).length < MIN_LEN) c.shortPassword++; }
            if (!d.authUid && !has) c.noPassword++;
            if (d.mustChangePassword) c.oneTimePending++;
        });
        return ok({ counts: c });
    }

    const runTag = (b) => "run:" + String(b.runId || "").slice(0, 40);
    async function migrate(b, deadline) {
        const s = await apps().where("status", "==", "approved").get();
        const report = [];
        let more = false, done = 0;
        const limit = Math.max(1, Math.min(200, Number(b.limit) || 200));
        for (const x of s.docs) {
            const d = x.data(), row = { id: x.id, name: nameOf(d), branch: branchOf(d), email: d.email || "", mobile: String(d.mobile || "") };
            if (d.authUid) continue;                       // already moved (safe to run again)
            if (d.authSkip === runTag(b)) continue;        // already reported in this run
            if (clock() > deadline || done >= limit) { more = true; break; }
            done++;
            const has = d.password != null && d.password !== "";
            if (b.runId) await x.ref.update({ authSkip: runTag(b) });
            if (!has) { report.push({ ...row, result: "SKIPPED", reason: "No password saved (logs in with Google, or never set one)" }); continue; }
            if (String(d.password).length < MIN_LEN) { report.push({ ...row, result: "LATER", reason: "Password shorter than 6 characters: will be asked to set a new one at next login" }); continue; }
            try {
                const r = await ensureAccount(x.id, d, String(d.password));
                report.push(r.conflict ? { ...row, result: "SKIPPED", reason: r.conflict } : { ...row, result: "MOVED", reason: "" });
            } catch (e) { report.push({ ...row, result: "ERROR", reason: String(e.code || e.message || e).slice(0, 200) }); }
        }
        const left = s.docs.filter(x => !x.data().authUid && x.data().authSkip !== runTag(b)).length - done;
        return ok({ report, more, total: s.size, left: Math.max(0, more ? left : 0) });
    }

    async function cleanup() {
        const s = await apps().where("status", "==", "approved").get();
        let deleted = 0, kept = 0;
        const docs = s.docs.filter(x => x.data().password != null);
        for (let i = 0; i < docs.length; i += 400) {
            const batch = db.batch();
            docs.slice(i, i + 400).forEach(x => {
                if (x.data().authUid) { batch.update(x.ref, { password: FV.delete() }); deleted++; } else kept++;
            });
            await batch.commit();
        }
        await flagDoc().set({ cleanupDone: true, cleanupAt: clock() }, { merge: true });
        return ok({ deleted, keptNotMovedYet: kept });
    }

    async function reset(b) {
        const id = clean(b.staffId, 128);
        const doc = await apps().doc(id).get();
        if (!doc.exists) return fail("NOT_FOUND", "Staff record not found.", 404);
        const d = doc.data();
        if (d.status !== "approved") return fail("NOT_APPROVED", "Only approved staff can have a login.");
        const temp = tempPassword();
        if (d.authUid) { await auth.updateUser(d.authUid, { password: temp, disabled: false }); }
        else { const r = await ensureAccount(id, d, temp); if (r.conflict) return fail("CONFLICT", r.conflict, 409); }
        await apps().doc(id).update({ mustChangePassword: true, password: FV.delete(), staffLoginFails: 0, staffLockUntil: 0, oneTimeIssuedAt: clock() });
        return ok({ tempPassword: temp, name: nameOf(d), login: d.email || String(d.mobile || "") });
    }

    return async function handle(body, idToken, deadline) {
        try {
            const b = body || {};
            switch (b.action) {
                case "login": return await login(b);
                case "setup": return await setup(b);
                case "forgot": return await forgot(b);
                case "status": case "migrate": case "cleanup": case "reset": {
                    if (!(await adminCaller(idToken))) return fail("NOT_ADMIN", "Please log in again as admin in this browser (Admin login page), then try again.", 403);
                    if (b.action === "status") return await status();
                    if (b.action === "migrate") return await migrate(b, deadline || (clock() + 400000));
                    if (b.action === "cleanup") return await cleanup();
                    return await reset(b);
                }
                default: return fail("BAD_REQUEST", "Unknown action.");
            }
        } catch (e) {
            console.error("staffAuth", b && b.action, e);
            return fail("SERVER", "Something went wrong. Please try again.", 500);
        }
    };
}

module.exports = { createStaffAuth };
