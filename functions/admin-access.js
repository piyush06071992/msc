// =====================================================================================
// ADMIN ACCESS (Cloud Function "adminAccess", see index.js)
//
// Who may use the admin side:
//   • owner      — a document owners/{uid} (added by hand in the Firebase console; see the guide)
//   • sub admin  — a document sub_admins/{uid} with active: true (created by the owner on
//                  admin-subadmins.html through this function)
// Every other admin-page login is refused.
//
// Actions (POST JSON { action, ... }, header Authorization: Bearer <Firebase ID token>):
//   whoami          {}                                  -> { role, name, email, branches, mustChangePassword }
//   setOwnPassword  { newPassword }                     -> clears "must change" (first login)
// Owner only:
//   list            {}                                  -> { owners, subAdmins, others }   (others = old admin logins)
//   create          { name, email, password, branches } -> creates, or reuses the login with that email
//   update          { uid, name?, branches? }
//   revoke          { uid }                              -> login disabled + signed out everywhere
//   restore         { uid }
//   resetPassword   { uid, password }                   -> new first password, must change at next login
//   log             {}                                  -> last 100 changes
// Passwords are never stored in Firestore (only in Firebase Authentication).
// =====================================================================================
"use strict";

const STAFF_DOMAIN = "@staff.minerva.internal";
const MIN_LEN = 8;

function createAdminAccess({ admin, clock = () => Date.now() }) {
    const db = admin.firestore(), auth = admin.auth();
    const clean = (x, n = 200) => String(x == null ? "" : x).trim().slice(0, n);
    const ok = (json) => ({ status: 200, json: { ok: true, ...(json || {}) } });
    const fail = (code, message, status = 400) => ({ status, json: { ok: false, code, message } });
    const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
    const cleanBranches = (list) => {
        const arr = [...new Set((Array.isArray(list) ? list : []).map(x => clean(x, 60).toUpperCase().replace(/[^A-Z0-9_]/g, "_")).filter(Boolean))];
        return arr.includes("ALL") ? ["ALL"] : arr;
    };

    async function caller(idToken) {
        if (!idToken) return null;
        try {
            const t = await auth.verifyIdToken(idToken, true);          // true: a revoked / disabled login is refused at once
            if (t.staff || t.student) return null;
            if (((t.firebase || {}).sign_in_provider) !== "password") return null;
            return t;
        } catch (e) { return null; }
    }
    // a field typed by hand in the console: "name", "Name", "name " ... all count
    const field = (d, key) => { const k = Object.keys(d || {}).find(x => x.trim().toLowerCase() === key); return k ? clean(d[k], 120) : ""; };
    // the access of one login: { role: 'owner' | 'subadmin', ... } or null
    async function roleOf(uid) {
        const o = await db.collection("owners").doc(uid).get();
        if (o.exists) { const d = o.data() || {}; return { role: "owner", name: field(d, "name"), email: field(d, "email"), branches: ["ALL"], mustChangePassword: false }; }
        const s = await db.collection("sub_admins").doc(uid).get();
        if (s.exists && s.data().active === true) {
            const d = s.data();
            return { role: "subadmin", name: d.name || "", email: d.email || "", branches: cleanBranches(d.branches), mustChangePassword: d.mustChangePassword === true };
        }
        return null;
    }
    async function logIt(by, action, target, details) {
        try {
            await db.collection("admin_access_log").add({ at: clock(), by: by.email || by.uid, byUid: by.uid, action, target: target || "", details: details || {} });
        } catch (e) { }
    }

    async function whoami(t) {
        const r = await roleOf(t.uid);
        if (!r) return fail("NO_ACCESS", "Your admin access is not active. Please contact the owner.", 403);
        return ok({ ...r, email: r.email || t.email || "" });
    }
    async function setOwnPassword(t, b) {
        const r = await roleOf(t.uid);
        if (!r) return fail("NO_ACCESS", "Your admin access is not active. Please contact the owner.", 403);
        const pw = String(b.newPassword || "");
        if (pw.length < MIN_LEN) return fail("WEAK", `The new password must have at least ${MIN_LEN} characters.`);
        await auth.updateUser(t.uid, { password: pw });
        if (r.role === "subadmin") await db.collection("sub_admins").doc(t.uid).update({ mustChangePassword: false, passwordChangedAt: clock() });
        await logIt(t, "own-password", t.email, {});
        return ok({});
    }

    // ---------- owner ----------
    async function list() {
        const [ow, sa] = await Promise.all([db.collection("owners").get(), db.collection("sub_admins").get()]);
        const owners = ow.docs.map(d => ({ uid: d.id, name: field(d.data(), "name"), email: field(d.data(), "email") }));
        const known = new Set([...ow.docs.map(d => d.id), ...sa.docs.map(d => d.id)]);
        const users = {};
        const others = [];
        let token;
        do {
            const page = await auth.listUsers(1000, token);
            page.users.forEach(u => {
                users[u.uid] = u;
                const c = u.customClaims || {};
                if (!u.email || u.email.toLowerCase().endsWith(STAFF_DOMAIN) || c.staff || c.student || known.has(u.uid)) return;
                if (!(u.providerData || []).some(p => p.providerId === "password")) return;
                others.push({ uid: u.uid, email: u.email, name: u.displayName || "", disabled: !!u.disabled, lastSignIn: u.metadata.lastSignInTime || "" });
            });
            token = page.pageToken;
        } while (token);
        const subAdmins = sa.docs.map(d => {
            const x = d.data(), u = users[d.id];
            return { uid: d.id, name: x.name || "", email: x.email || "", branches: cleanBranches(x.branches), active: x.active === true,
                mustChangePassword: x.mustChangePassword === true, createdAt: x.createdAt || 0, lastSignIn: u ? (u.metadata.lastSignInTime || "") : "", missing: !u };
        }).sort((a, b) => a.name.localeCompare(b.name));
        return ok({ owners, subAdmins, others });
    }

    async function create(t, b) {
        const name = clean(b.name, 80), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || ""), branches = cleanBranches(b.branches);
        if (!name) return fail("BAD_REQUEST", "Please enter the name.");
        if (!validEmail(email) || email.endsWith(STAFF_DOMAIN)) return fail("BAD_REQUEST", "Please enter a valid email.");
        if (pw.length < MIN_LEN) return fail("WEAK", `The first password must have at least ${MIN_LEN} characters.`);
        if (!branches.length) return fail("BAD_REQUEST", "Please choose at least one branch.");
        let user = null, reused = false;
        try { user = await auth.getUserByEmail(email); } catch (e) { if (e.code !== "auth/user-not-found") throw e; }
        if (user) {
            const c = user.customClaims || {};
            if (c.staff || c.student) return fail("BAD_REQUEST", "This email belongs to a staff / student login. Use another email.");
            if ((await db.collection("owners").doc(user.uid).get()).exists) return fail("BAD_REQUEST", "This email is an owner login.");
            await auth.updateUser(user.uid, { password: pw, disabled: false, displayName: name });
            await auth.revokeRefreshTokens(user.uid);                    // old sessions of this login end
            reused = true;
        } else {
            user = await auth.createUser({ email, password: pw, displayName: name, disabled: false });
        }
        await db.collection("sub_admins").doc(user.uid).set({ name, email, branches, active: true, mustChangePassword: true,
            createdAt: clock(), createdBy: t.email || t.uid, updatedAt: clock() }, { merge: true });
        await logIt(t, "create", email, { branches, reused });
        return ok({ uid: user.uid });
    }

    async function subDoc(uid) {
        const id = clean(uid, 128); if (!id) return null;
        const ref = db.collection("sub_admins").doc(id); const d = await ref.get();
        return d.exists ? { id, ref, data: d.data() } : null;
    }
    async function update(t, b) {
        const s = await subDoc(b.uid); if (!s) return fail("NOT_FOUND", "Sub admin not found.", 404);
        const ch = { updatedAt: clock() };
        if (b.name != null) { const n = clean(b.name, 80); if (!n) return fail("BAD_REQUEST", "Please enter the name."); ch.name = n; try { await auth.updateUser(s.id, { displayName: n }); } catch (e) { } }
        if (b.branches != null) { const br = cleanBranches(b.branches); if (!br.length) return fail("BAD_REQUEST", "Please choose at least one branch."); ch.branches = br; }
        await s.ref.update(ch);
        await logIt(t, "update", s.data.email, { name: ch.name, branches: ch.branches });
        return ok({});
    }
    async function revoke(t, b) {
        const s = await subDoc(b.uid); if (!s) return fail("NOT_FOUND", "Sub admin not found.", 404);
        try { await auth.updateUser(s.id, { disabled: true }); await auth.revokeRefreshTokens(s.id); } catch (e) { if (e.code !== "auth/user-not-found") throw e; }
        await s.ref.update({ active: false, revokedAt: clock(), updatedAt: clock() });
        await logIt(t, "revoke", s.data.email, {});
        return ok({});
    }
    async function restore(t, b) {
        const s = await subDoc(b.uid); if (!s) return fail("NOT_FOUND", "Sub admin not found.", 404);
        await auth.updateUser(s.id, { disabled: false });
        await s.ref.update({ active: true, updatedAt: clock() });
        await logIt(t, "restore", s.data.email, {});
        return ok({});
    }
    async function resetPassword(t, b) {
        const s = await subDoc(b.uid); if (!s) return fail("NOT_FOUND", "Sub admin not found.", 404);
        const pw = String(b.password || "");
        if (pw.length < MIN_LEN) return fail("WEAK", `The password must have at least ${MIN_LEN} characters.`);
        await auth.updateUser(s.id, { password: pw });
        await auth.revokeRefreshTokens(s.id);
        await s.ref.update({ mustChangePassword: true, updatedAt: clock() });
        await logIt(t, "reset-password", s.data.email, {});
        return ok({});
    }
    async function log() {
        const q = await db.collection("admin_access_log").orderBy("at", "desc").limit(100).get();
        return ok({ entries: q.docs.map(d => d.data()) });
    }

    return async function handle(body, idToken) {
        try {
            const b = body || {};
            const t = await caller(idToken);
            if (!t) return fail("NOT_SIGNED_IN", "Please log in again on the Admin login page.", 401);
            if (b.action === "whoami") return await whoami(t);
            if (b.action === "setOwnPassword") return await setOwnPassword(t, b);
            const r = await roleOf(t.uid);
            if (!r || r.role !== "owner") return fail("NOT_OWNER", "Only the owner can manage admins.", 403);
            switch (b.action) {
                case "list": return await list();
                case "create": return await create(t, b);
                case "update": return await update(t, b);
                case "revoke": return await revoke(t, b);
                case "restore": return await restore(t, b);
                case "resetPassword": return await resetPassword(t, b);
                case "log": return await log();
                default: return fail("BAD_REQUEST", "Unknown action.");
            }
        } catch (e) {
            console.error("adminAccess", e);
            const msg = String((e && (e.code || e.message)) || e);
            if (/email-already-exists/.test(msg)) return fail("BAD_REQUEST", "This email is already used by another login.");
            if (/invalid-password/.test(msg)) return fail("WEAK", "That password is not accepted. Use at least 8 characters.");
            return fail("ERROR", "Something went wrong. Please try again.", 500);
        }
    };
}

// used by other functions (e.g. staffAuth admin actions): is this uid the owner or an active sub admin?
async function isActiveAdmin(admin, uid) {
    const db = admin.firestore();
    if ((await db.collection("owners").doc(uid).get()).exists) return true;
    const s = await db.collection("sub_admins").doc(uid).get();
    return s.exists && s.data().active === true;
}

module.exports = { createAdminAccess, isActiveAdmin };
