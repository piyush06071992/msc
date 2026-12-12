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
//   forgot  { identifier }                    -> emails a 6-digit code to the staff member's real email { sentTo (masked) }
//   resetWithCode { identifier, code, newPassword } -> { ok, authEmail, staffId }
//   session (Bearer = ID token of an older staff sign-in) -> { ok, customToken }  (move it to the main app)
//   google  {} + header Authorization: Bearer <ID token of a Google sign-in> -> { ok, staffId, customToken|null }
// Admin only (header Authorization: Bearer <Firebase ID token of an admin login>):
//   status  {}                     -> counts
//   migrate {}                     -> creates accounts with the CURRENT passwords (silent move)
//   cleanup {}                     -> deletes the readable passwords of staff who have an account
//   reset   { staffId }            -> { tempPassword } one-time (only for staff who cannot use their email)
//   forceAll { off? }              -> every staff member must set a NEW password (not the current one) at next login
//
// Staff accounts carry the custom claim { staff: true, staffId } so the admin login can refuse them.
// The Firebase account uses a private internal address (not the real email), so one real email / mobile
// can also be an admin or student / parent login with a different password.
// =====================================================================================
"use strict";
const crypto = require("crypto");
const { isActiveAdmin } = require("./admin-access");

const API_KEY = "AIzaSyCSXjpko1RN6D4a3yYqFYdsZOfdxord-MQ";   // public web key (same as the pages)
const MAX_FAILS = 6, LOCK_MIN = 15, SETUP_MIN = 30, MIN_LEN = 6;

function createStaffAuth({ admin, idtBase = "https://identitytoolkit.googleapis.com", fetchFn = fetch, clock = () => Date.now(), sendEmail = async () => { } }) {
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
    // The Firebase account of a staff member uses a hidden internal address, never the real email.
    // So the same real email / mobile can also be an admin login, a student / parent login etc.,
    // each with its own password (the login buttons are separate). The real email is only used to
    // find the person and to send them emails.
    const authEmailFor = (id) => {
        const hex = Buffer.from(String(id)).toString("hex");
        return `staff.${hex.length <= 56 ? hex : sha(id).slice(0, 40)}@staff.minerva.internal`;
    };

    // ---------- create (or update) the Firebase account of one staff record ----------
    async function ensureAccount(id, d, password) {
        const email = authEmailFor(id);
        const getOr = async (fn) => { try { return await fn(); } catch (e) { if (e.code === "auth/user-not-found") return null; throw e; } };
        let user = null;
        if (d.authUid) user = await getOr(() => auth.getUser(d.authUid));
        if (!user) user = await getOr(() => auth.getUserByEmail(email));
        if (!user) {
            const same = await getOr(() => auth.getUser(id));          // left over from an earlier, unfinished move
            if (same && (same.customClaims || {}).staff) user = same;
        }
        if (user) {
            const upd = { email, disabled: false }; if (password) upd.password = password;
            await auth.updateUser(user.uid, upd);
            const claims = user.customClaims || {};
            if (!claims.staff || claims.staffId !== id) await auth.setCustomUserClaims(user.uid, { ...claims, staff: true, staffId: id });
        } else {
            const base = { email, password: password || crypto.randomBytes(18).toString("base64"), displayName: nameOf(d).slice(0, 100) || undefined };
            try { user = await auth.createUser({ uid: id, ...base }); }
            catch (e) { if (e.code === "auth/uid-already-exists") user = await auth.createUser(base); else throw e; }
            await auth.setCustomUserClaims(user.uid, { staff: true, staffId: id });
        }
        await apps().doc(id).update({ authUid: user.uid, authEmail: email, authMigratedAt: clock() });
        return { uid: user.uid, email };
    }
    // accounts made by the first version used the real email: switch them to the internal one (password kept)
    async function fixEmail(doc) {
        const d = doc.data(), email = authEmailFor(doc.id);
        if (!d.authUid || d.authEmail === email) return d.authEmail;
        return (await ensureAccount(doc.id, d, null)).email;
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
    // "everyone sets a new password": staff whose password was last set before this time must choose a new one
    async function forceAfter() { try { return Number(((await flagDoc().get()).data() || {}).forceChangeAfter) || 0; } catch (e) { return 0; } }
    const mustRenew = (d, after) => after > 0 && (Number(d.passwordChangedAt) || 0) < after;
    const SECURITY = (id, token) => fail("SET_NEW", "For security reasons, please set a new password.", 200, { staffId: id, setupToken: token, reason: "SECURITY" });
    // the new password may not be the one the account has now
    async function sameAsNow(d, newPassword) { return !!(d.authEmail && (await passwordOk(d.authEmail, newPassword)).ok); }
    const SAME = () => fail("SAME", "The new password must be different from your old password.");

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
                    const authEmail = await fixEmail(doc);
                    if (d.mustChangePassword) return fail("SET_NEW", "Please set your new password.", 200, { staffId: doc.id, setupToken: await giveSetupToken(doc.id), reason: "ONE_TIME" });
                    if (mustRenew(d, await forceAfter())) return SECURITY(doc.id, await giveSetupToken(doc.id));
                    return ok({ authEmail, staffId: doc.id });
                }
                await noteFail(doc);
                continue;
            }
            // not moved yet: check the old password once, then move this person now
            if (d.password != null && d.password !== "" && sameText(d.password, password)) {
                if (password.length < MIN_LEN) return fail("SET_NEW", "Please set a new password (at least 6 characters).", 200, { staffId: doc.id, setupToken: await giveSetupToken(doc.id), reason: "SHORT" });
                const r = await ensureAccount(doc.id, d, password);
                if (await cleanupDone()) await doc.ref.update({ password: FV.delete() });
                if (mustRenew(d, await forceAfter())) return SECURITY(doc.id, await giveSetupToken(doc.id));
                return ok({ authEmail: r.email, staffId: doc.id });
            }
            if (d.password != null) await noteFail(doc);
        }
        if (lockedSeen) return fail("LOCKED", `Too many wrong attempts. Please try again after ${LOCK_MIN} minutes.`, 429);
        return BAD;
    }

    // ---------- forgot password: a 6-digit code is emailed to the staff member's real email ----------
    const maskEmail = (e) => { const [u, d] = String(e).split("@"); return (u.length <= 2 ? u[0] + "*" : u.slice(0, 2) + "*".repeat(Math.min(6, u.length - 2))) + "@" + d; };
    const CODE_MIN = 15, CODE_TRIES = 5;
    async function forgot(b) {
        const docs = (await findStaff(b.identifier)).filter(x => validEmail(normEmail(x.data().email)));
        if (!docs.length) return fail("NO_EMAIL", "No email is saved for this login. Please ask the office for a one-time password.", 404);
        const doc = docs[0], d = doc.data();
        if (((d.resetCode || {}).sentAt || 0) > clock() - 120000) return fail("WAIT", "A code was sent just now. Please check your email (and Spam), or try again in 2 minutes.", 429);
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
        await doc.ref.update({ resetCode: { hash: sha(doc.id + ":" + code), exp: clock() + CODE_MIN * 60000, tries: 0, sentAt: clock() } });
        const sent = await sendEmail({ type: "APPLICANT_OTP", email: normEmail(d.email), applicantName: nameOf(d) || "Staff member", code, minutes: CODE_MIN });
        // only say "sent" when the email bot really sent it (an old bot without this email type, or a full
        // daily Gmail limit, used to answer "success" / an error that was never checked)
        if (!sent || sent.status !== "success" || sent.sent !== true) {
            console.error("staffAuth forgot: reset email NOT sent", doc.id, JSON.stringify(sent || {}).slice(0, 300));
            await doc.ref.update({ resetCode: FV.delete(), resetMailError: { at: clock(), reason: String((sent && (sent.message || sent.skipped)) || (sent && sent.status === "success" ? "email bot has no APPLICANT_OTP (old version)" : "no reply")).slice(0, 300) } });
            return fail("EMAIL_FAILED", "Sorry, the code email could not be sent right now. Please ask the office for a one-time password.", 503);
        }
        if (d.resetMailError) await doc.ref.update({ resetMailError: FV.delete() });
        return ok({ sentTo: maskEmail(normEmail(d.email)) });
    }
    async function resetWithCode(b) {
        const code = clean(b.code, 10).replace(/\D/g, ""), newPassword = String(b.newPassword || "");
        if (newPassword.length < MIN_LEN) return fail("WEAK", "The new password must have at least 6 characters.");
        const BAD = fail("BAD_CODE", "Wrong or expired code. Please check the email or ask for a new code.", 401);
        if (code.length !== 6) return BAD;
        const docs = (await findStaff(b.identifier)).filter(x => (x.data().resetCode || {}).hash);
        for (const doc of docs) {
            const rc = doc.data().resetCode;
            if (rc.exp < clock() || rc.tries >= CODE_TRIES) continue;
            if (!sameText(rc.hash, sha(doc.id + ":" + code))) { await doc.ref.update({ "resetCode.tries": (rc.tries || 0) + 1 }); continue; }
            if (await sameAsNow(doc.data(), newPassword)) return SAME();
            const r = await ensureAccount(doc.id, doc.data(), newPassword);
            await doc.ref.update({ resetCode: FV.delete(), password: FV.delete(), mustChangePassword: FV.delete(), staffLoginFails: 0, staffLockUntil: 0, passwordChangedAt: clock() });
            return ok({ authEmail: r.email, staffId: doc.id });
        }
        return BAD;
    }

    async function setup(b) {
        const id = clean(b.staffId, 128), newPassword = String(b.newPassword || "");
        if (!id || !b.setupToken) return fail("BAD_REQUEST", "Please log in again.");
        if (newPassword.length < MIN_LEN) return fail("WEAK", "The new password must have at least 6 characters.");
        const doc = await apps().doc(id).get();
        if (!doc.exists || doc.data().status !== "approved") return fail("BAD_REQUEST", "Please log in again.");
        const d = doc.data(), st = d.authSetup || {};
        if (!st.hash || (st.exp || 0) < clock() || !sameText(st.hash, sha(id + ":" + clean(b.setupToken, 100)))) return fail("EXPIRED", "This step has expired. Please log in again.", 401);
        if (await sameAsNow(d, newPassword)) return SAME();
        let email;
        email = (await ensureAccount(id, d, newPassword)).email;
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
            if (!(await isActiveAdmin(admin, t.uid))) return null;      // only the owner or an active sub admin
            return t;
        } catch (e) { return null; }
    }
    const tempPassword = () => {
        const L = "ABCDEFGHJKMNPQRSTUVWXYZ", D = "23456789", pick = (s, n) => Array.from(crypto.randomBytes(n), x => s[x % s.length]).join("");
        return `MSC-${pick(D, 4)}-${pick(L, 2)}`;
    };

    async function status() {
        const s = await apps().where("status", "==", "approved").get();
        const after = await forceAfter();
        const c = { approved: s.size, withLogin: 0, oldPasswordLeft: 0, notMovedYet: 0, shortPassword: 0, noPassword: 0, oneTimePending: 0, oldAddress: 0, forceOn: after > 0, forceAt: after, renewPending: 0, renewDone: 0 };
        s.docs.forEach(x => {
            const d = x.data(), has = d.password != null && d.password !== "";
            if (d.authUid) c.withLogin++;
            if (d.authUid && d.authEmail !== authEmailFor(x.id)) c.oldAddress++;
            if (has) c.oldPasswordLeft++;
            if (!d.authUid && has) { c.notMovedYet++; if (String(d.password).length < MIN_LEN) c.shortPassword++; }
            if (!d.authUid && !has) c.noPassword++;
            if (d.mustChangePassword) c.oneTimePending++;
            if (after > 0 && (d.authUid || has)) { if (mustRenew(d, after)) c.renewPending++; else c.renewDone++; }
        });
        return ok({ counts: c });
    }

    const runTag = (b) => "run:" + String(b.runId || "").slice(0, 40);
    const needsWork = (x) => { const d = x.data(); return !d.authUid || d.authEmail !== authEmailFor(x.id); };
    async function migrate(b, deadline) {
        const s = await apps().where("status", "==", "approved").get();
        const report = [];
        let more = false, done = 0;
        const limit = Math.max(1, Math.min(200, Number(b.limit) || 200));
        for (const x of s.docs) {
            const d = x.data(), row = { id: x.id, name: nameOf(d), branch: branchOf(d), email: d.email || "", mobile: String(d.mobile || "") };
            if (!needsWork(x)) continue;                   // already moved (safe to run again)
            if (d.authSkip === runTag(b)) continue;        // already reported in this run
            if (clock() > deadline || done >= limit) { more = true; break; }
            done++;
            if (d.authUid) {                               // moved by the first version: switch to the private address
                if (b.runId) await x.ref.update({ authSkip: runTag(b) });
                try { await fixEmail(x); report.push({ ...row, result: "MOVED", reason: "" }); }
                catch (e) { report.push({ ...row, result: "ERROR", reason: String(e.code || e.message || e).slice(0, 200) }); }
                continue;
            }
            const has = d.password != null && d.password !== "";
            if (b.runId) await x.ref.update({ authSkip: runTag(b) });
            if (!has) { report.push({ ...row, result: "SKIPPED", reason: "No password saved (logs in with Google, or never set one)" }); continue; }
            if (String(d.password).length < MIN_LEN) { report.push({ ...row, result: "LATER", reason: "Password shorter than 6 characters: will be asked to set a new one at next login" }); continue; }
            try {
                const r = await ensureAccount(x.id, d, String(d.password));
                report.push({ ...row, result: "MOVED", reason: "" });
            } catch (e) { report.push({ ...row, result: "ERROR", reason: String(e.code || e.message || e).slice(0, 200) }); }
        }
        const left = s.docs.filter(x => needsWork(x) && x.data().authSkip !== runTag(b)).length - done;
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

    // admin: from now on every staff member must set a new password (different from the old one) at their next login
    async function forceAll(b) {
        const on = b.off !== true;
        await flagDoc().set({ forceChangeAfter: on ? clock() : 0, forceChangeSetAt: clock() }, { merge: true });
        return ok({ on });
    }

    async function reset(b) {
        const id = clean(b.staffId, 128);
        const doc = await apps().doc(id).get();
        if (!doc.exists) return fail("NOT_FOUND", "Staff record not found.", 404);
        const d = doc.data();
        if (d.status !== "approved") return fail("NOT_APPROVED", "Only approved staff can have a login.");
        const temp = tempPassword();
        await ensureAccount(id, d, temp);
        await apps().doc(id).update({ mustChangePassword: true, password: FV.delete(), staffLoginFails: 0, staffLockUntil: 0, oneTimeIssuedAt: clock() });
        return ok({ tempPassword: temp, name: nameOf(d), login: d.email || String(d.mobile || "") });
    }

    // ---------- Google sign-in: the page signs in with Google, the server finds the staff record ----------
    // Matched on the verified Google email, ignoring capitals / spaces in the saved email (or an email
    // kept inside the application details). Returns a sign-in token for the staff member's own account.
    async function google(idToken) {
        let t;
        try { t = await auth.verifyIdToken(String(idToken || "")); } catch (e) { return fail("BAD_TOKEN", "Google sign-in expired. Please try again.", 401); }
        if ((t.firebase || {}).sign_in_provider !== "google.com") return fail("BAD_TOKEN", "Please sign in with Google again.", 401);
        // compare emails loosely: capitals, spaces, invisible characters, and dots in Gmail names don't matter
        const loose = (x) => {
            let v = String(x == null ? "" : x).replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "").toLowerCase();
            const m = v.match(/^([^@]+)@(gmail\.com|googlemail\.com)$/);
            if (m) v = m[1].split("+")[0].replace(/\./g, "") + "@gmail.com";
            return v;
        };
                // only the email Google has verified counts (other emails linked to the account are not trusted)
        if (!t.email || t.email_verified === false) {
            const other = (((t.firebase || {}).identities || {}).email || []).map(x => maskEmail(normEmail(x))).join(", ");
            return fail("BAD_TOKEN", `Google did not send a verified email for this sign-in${other ? " (linked: " + other + ")" : ""}. Please try again.`, 401);
        }
        const mails = [normEmail(t.email)];
        const E = new Set(mails.map(loose));
        const approved = (d) => String(d.status || "").trim().toLowerCase() === "approved";
        let scanned = 0;
        let docs = [];
        for (const m of mails) if (!docs.length) docs = (await apps().where("email", "==", m).where("status", "==", "approved").get()).docs;
        if (!docs.length) {
            // any text field holding an email, also inside nested maps / lists (old forms saved it in different places)
            const hasEmail = (v, depth) => typeof v === "string" ? (v.includes("@") && E.has(loose(v)))
                : (v && typeof v === "object" && depth < 4 && Object.values(v).some(x => hasEmail(x, depth + 1)));
            const snapAll = await apps().get();
            scanned = snapAll.size;
            const all = snapAll.docs.filter(x => { const d = x.data(); return E.has(loose(d.email)) || hasEmail(d, 0); });
            docs = all.filter(x => approved(x.data()));
            if (!docs.length && all.length) return fail("NOT_APPROVED", `Your staff record was found but its status is "${clean(all[0].data().status, 30) || "empty"}", not approved. Please ask the office.`, 403);
        }
        if (!docs.length) {
            console.warn("staffAuth google: no record", { googleEmails: mails.map(maskEmail), scanned, uid: t.uid });
            return fail("NOT_STAFF", `This Google account (${mails.map(maskEmail).join(", ") || "no email"}) is not on any of the ${scanned} staff records. Ask the office to save this email on your record.`, 404);
        }
        const doc = docs[0], d = doc.data();
        if ((d.staffLockUntil || 0) > clock()) return fail("LOCKED", `Too many wrong attempts. Please try again after ${LOCK_MIN} minutes.`, 429);
        if (d.authUid) {
            try { const u = await auth.getUser(d.authUid); if (u.disabled) return fail("DISABLED", "This login is switched off. Please contact the office.", 403); } catch (er) { }
        }
        // every staff login must end signed in to the database as this staff member: a record without a
        // Firebase account yet gets one now. An old readable password (if any) becomes the account's
        // password, so the email / mobile + password login keeps working; with none, a random one
        // (they keep using Google, or use "Forgot password"). A too-short old password: left as it is,
        // the next password login moves it (and asks for a new one).
        let uid = d.authUid || null;
        const oldPw = d.password == null ? "" : String(d.password);
        if (!uid && (!oldPw || oldPw.length >= MIN_LEN)) try {
            uid = (await ensureAccount(doc.id, d, oldPw || null)).uid;
            if (oldPw && await cleanupDone()) await doc.ref.update({ password: FV.delete() });
        } catch (er) { console.warn("staffAuth google: account", er.message); }
        let customToken = null;
        if (uid) try { customToken = await auth.createCustomToken(uid, { staff: true, staffId: doc.id }); } catch (er) { console.warn("staffAuth google: custom token", er.message); }
        return ok({ staffId: doc.id, customToken });
    }

    // ---------- move an older login to the main app ----------
    // Staff who logged in before every page signed in to the database are signed in on a separate
    // 'staff' app in their browser. The page sends that sign-in (ID token); if it is still a valid
    // staff login for an approved record, a sign-in pass for the main app comes back. Nothing new
    // is unlocked: it is the same person with the same staff claims.
    async function session(idToken) {
        let t;
        if (!idToken) return fail("BAD_TOKEN", "Please log in again.", 401);
        try { t = await auth.verifyIdToken(String(idToken), true); } catch (e) { return fail("BAD_TOKEN", "Please log in again.", 401); }
        if (!t.staff || !t.staffId) return fail("BAD_TOKEN", "Please log in again.", 401);
        const snap = await apps().doc(String(t.staffId)).get();
        if (!snap.exists) return fail("NOT_FOUND", "Account not found.", 404);
        const d = snap.data();
        if (d.authUid !== t.uid) return fail("BAD_TOKEN", "Please log in again.", 401);
        if (String(d.status || "").trim().toLowerCase() !== "approved") return fail("NOT_APPROVED", "Your staff record is not approved.", 403);
        if ((d.staffLockUntil || 0) > clock()) return fail("LOCKED", "Please try again later.", 429);
        return ok({ staffId: snap.id, customToken: await auth.createCustomToken(t.uid, { staff: true, staffId: snap.id }) });
    }

    return async function handle(body, idToken, deadline) {
        const b = body || {};
        try {
            switch (b.action) {
                case "login": return await login(b);
                case "setup": return await setup(b);
                case "forgot": return await forgot(b);
                case "resetWithCode": return await resetWithCode(b);
                case "google": return await google(idToken);
                case "session": return await session(idToken);
                case "status": case "migrate": case "cleanup": case "reset": case "forceAll": {
                    if (!(await adminCaller(idToken))) return fail("NOT_ADMIN", "Please log in again as admin in this browser (Admin login page), then try again.", 403);
                    if (b.action === "status") return await status();
                    if (b.action === "migrate") return await migrate(b, deadline || (clock() + 400000));
                    if (b.action === "cleanup") return await cleanup();
                    if (b.action === "forceAll") return await forceAll(b);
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
