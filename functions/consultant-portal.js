// ============================================================================
// CONSULTANT PORTAL (server side) — used by consultant.html, admin-consultants.html and the job
// application form (staff-registration.html in "consultant" mode).
// ----------------------------------------------------------------------------
// A consultancy sends candidates to Minerva. The admin makes the consultancy's account; the
// consultant sets their OWN password with a one-time code that the admin passes on (WhatsApp /
// phone). Nobody else ever knows the password: it is kept as a salted scrypt hash in
// consultant_secrets (closed to every page by the database rules).
//
// Admin (header Authorization: Bearer <ID token of an owner / active sub admin login>):
//   adminList                                   -> { consultants: [...with counts] }
//   adminSave  { id?, name, owner, mobiles[], email, active } -> { id }
//   adminMakeCode { id }                        -> { code }   (shown once; 48 hours; one use)
//   adminCandidateCode { cvId }                 -> { code }   a candidate's new login code (any application not yet
//                                                  staff; also works as a password reset). Shown once; 30 days.
// Consultant:
//   setup  { identifier, code, newPassword }     -> first password (or a new one) with the admin's code
//   login  { identifier, password }              -> { token, me }
//   me / list { token }                          -> own profile / own candidates (safe stage only)
//   checkDuplicate { token, type, value }        -> { exists }   (no details of the other application)
//   submit { token, consent, application{ email, mobile, details } } -> { cvId, loginCode }
//   candidateCode { token, cvId }                -> { code }   a new login code for OWN candidate, only until the
//                                                  candidate has set their own password (then: admin / Forgot password)
//   changePassword { token, oldPassword, newPassword } ; logout { token }
// Data: consultants/{id} (profile), consultant_secrets/{id}, consultant_sessions/{sha(token)},
//       staff_applications (consultantId, consultancyName, submittedBy: "CONSULTANT", loginCode, notMe).
// ============================================================================
const crypto = require("crypto");

const STATUS_PAGE = "https://minervaacademy.web.app/application-status.html";
const SESSION_HOURS = 12;
const CODE_HOURS = 48;               // admin's one-time code for the consultant
const CANDIDATE_CODE_DAYS = 30;      // the candidate's first-login code (shown to the consultant once)
const OWN_DAYS = 183;                // a candidate sent by one consultancy cannot be sent by another for 6 months
const MAX_LOGIN_FAILS = 8;           // then locked for 15 minutes
const MAX_CODE_TRIES = 5;

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const clean = (s, n) => String(s === undefined || s === null ? "" : s).trim().slice(0, n || 500);
const digits10 = (s) => String(s || "").replace(/\D/g, "").slice(-10);
const sameHex = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// codes people type: no 0/O, 1/I/L (easy to read out on the phone)
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () => { const p = Array.from(crypto.randomBytes(8), (x) => CODE_CHARS[x % CODE_CHARS.length]).join(""); return p.slice(0, 4) + "-" + p.slice(4); };
const normCode = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function hashPassword(pw) {
    const salt = crypto.randomBytes(16).toString("hex");
    return { salt, pwHash: crypto.scryptSync(String(pw), salt, 64).toString("hex") };
}
const checkPassword = (pw, s) => !!(s && s.salt && s.pwHash) && sameHex(crypto.scryptSync(String(pw), s.salt, 64).toString("hex"), s.pwHash);

function nameOf(app) {
    const d = app.details || {};
    const k = Object.keys(d).find(k => k.toLowerCase().includes("name") && !/father|mother|husband|guardian/i.test(k));
    return (k && d[k]) ? String(d[k]).trim() : (app.email || "Candidate");
}
// the consultant may make a new code only until the candidate has their own password
const canCodeFor = (a) => !a.password && !a.notMe && String(a.status || "").toLowerCase() !== "approved";
const aadhaarOf = (details) => String((details || {})["Aadhaar Number"] || "").replace(/\D/g, "");

function createConsultantPortal({ db, FieldValue, auth, isAdmin, sendEmail, stageOf, now }) {
    const clock = now || (() => Date.now());
    const cons = () => db.collection("consultants");
    const secrets = () => db.collection("consultant_secrets");
    const sessions = () => db.collection("consultant_sessions");
    const apps = () => db.collection("staff_applications");
    const fail = (code, message, status) => ({ status: status || 400, json: { ok: false, code, message } });
    const ok = (extra) => ({ status: 200, json: { ok: true, ...(extra || {}) } });
    const profileOut = (id, c) => ({ id, name: c.name || "", owner: c.owner || "", mobiles: c.mobiles || [], email: c.email || "", active: c.active !== false });

    // ---------- who is asking ----------
    async function adminCaller(idToken) {
        if (!idToken) return null;
        try {
            const t = await auth.verifyIdToken(idToken);
            if (t.staff || t.student || ((t.firebase || {}).sign_in_provider) !== "password") return null;
            return (await isAdmin(t.uid)) ? t : null;
        } catch (e) { return null; }
    }
    async function findConsultant(identifier) {
        const raw = clean(identifier, 120);
        if (!raw) return null;
        let snap;
        if (raw.includes("@")) snap = await cons().where("email", "==", raw.toLowerCase()).limit(2).get();
        else {
            const m = digits10(raw);
            if (m.length !== 10) return null;
            snap = await cons().where("mobiles", "array-contains", m).limit(2).get();
        }
        const d = snap.docs[0];
        return d ? { id: d.id, data: d.data() } : null;
    }
    async function sessionConsultant(token) {
        if (!/^[a-f0-9]{48}$/.test(String(token || ""))) return null;
        const s = await sessions().doc(sha(token)).get();
        if (!s.exists || (s.data().exp || 0) < clock()) return null;
        const c = await cons().doc(s.data().cid).get();
        if (!c.exists || c.data().active === false) return null;      // suspended: every open session stops at once
        return { id: c.id, data: c.data() };
    }
    async function newSession(cid) {
        const token = crypto.randomBytes(24).toString("hex");
        await sessions().doc(sha(token)).set({ cid, exp: clock() + SESSION_HOURS * 3600 * 1000, createdAt: clock() });
        return token;
    }

    // ---------- the same person already in our system? (email / mobile / Aadhaar) ----------
    async function existingFor(type, value, consultantId) {
        const v = type === "email" ? clean(value, 120).toLowerCase() : type === "mobile" ? digits10(value) : String(value || "").replace(/\D/g, "");
        if (!v || (type === "mobile" && v.length !== 10) || (type === "aadhaar" && v.length !== 12)) return false;
        const q = type === "email" ? apps().where("email", "==", v) : type === "mobile" ? apps().where("mobile", "==", v) : apps().where("details.Aadhaar Number", "==", v);
        const list = (await q.limit(20).get()).docs.map(d => d.data());
        return list.some(a => {
            if (String(a.status || "").toLowerCase() !== "rejected") return true;            // an open application (or staff)
            const at = (a.appliedOn && a.appliedOn.toMillis) ? a.appliedOn.toMillis() : (a.createdAtMs || 0);
            return a.consultantId && a.consultantId !== consultantId && clock() - at < OWN_DAYS * 86400000;   // another consultancy's, within 6 months
        });
    }

    // ---------- a candidate's one-time login code (the old code stops working) ----------
    const cleanCv = (x) => { const m = /^CV-?(\d{6})$/i.exec(String(x || "").trim()); return m ? "CV-" + m[1] : ""; };
    async function newCandidateCode(ref, actor, role, note) {
        const code = makeCode(), at = clock();
        await ref.update({
            loginCode: { hash: sha(ref.id + ":" + normCode(code)), exp: at + CANDIDATE_CODE_DAYS * 86400000, tries: 0, by: actor, byRole: role, at },
            history: FieldValue.arrayUnion({ at: new Date(at).toISOString(), actor, role, action: "New login code made for the candidate", remarks: note })
        });
        return code;
    }

    // ---------- admin ----------
    const adminActions = {
        async adminList() {
            const [cs, as] = await Promise.all([cons().get(), apps().where("submittedBy", "==", "CONSULTANT").get()]);
            const counts = {};
            as.docs.forEach(d => {
                const a = d.data(), c = counts[a.consultantId] || (counts[a.consultantId] = { submitted: 0, interview: 0, offer: 0, joined: 0, closed: 0, notMe: 0 });
                c.submitted++;
                const k = stageOf(a).key;
                if (k === "INTERVIEW" || k === "HR") c.interview++;
                if (k === "OFFER") c.offer++;
                if (k === "JOINED") c.joined++;
                if (k === "CLOSED") c.closed++;
                if (a.notMe) c.notMe++;
            });
            const sec = {};
            await Promise.all(cs.docs.map(async d => { const s = await secrets().doc(d.id).get(); sec[d.id] = s.exists ? s.data() : {}; }));
            const list = cs.docs.map(d => {
                const c = d.data(), s = sec[d.id] || {};
                return { ...profileOut(d.id, c), createdAt: c.createdAt || 0, lastLogin: c.lastLogin || 0, hasPassword: !!s.pwHash,
                    codeOpen: !!(s.code && s.code.exp > clock()), codeExp: (s.code && s.code.exp) || 0, counts: counts[d.id] || { submitted: 0, interview: 0, offer: 0, joined: 0, closed: 0, notMe: 0 } };
            }).sort((a, b) => a.name.localeCompare(b.name));
            return ok({ consultants: list });
        },
        async adminSave(b, who) {
            const name = clean(b.name, 120), owner = clean(b.owner, 120), email = clean(b.email, 120).toLowerCase();
            const mobiles = [...new Set((Array.isArray(b.mobiles) ? b.mobiles : []).map(digits10).filter(m => m.length === 10))].slice(0, 5);
            if (name.length < 2) return fail("NAME", "Please write the consultancy name.");
            if (owner.length < 2) return fail("OWNER", "Please write the owner's full name.");
            if (!mobiles.length) return fail("MOBILE", "Please add at least one 10-digit mobile number.");
            if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("EMAIL", "The email address does not look right.");
            let id = clean(b.id, 40);
            if (id && !(await cons().doc(id).get()).exists) return fail("NOT_FOUND", "This consultancy was not found.");
            // the login (email / any mobile) must point to one consultancy only
            const clash = [];
            if (email) (await cons().where("email", "==", email).limit(3).get()).docs.forEach(d => { if (d.id !== id) clash.push("email " + email); });
            for (const m of mobiles) (await cons().where("mobiles", "array-contains", m).limit(3).get()).docs.forEach(d => { if (d.id !== id) clash.push("mobile " + m); });
            if (clash.length) return fail("USED", `Already used by another consultancy: ${[...new Set(clash)].join(", ")}.`);
            const rec = { name, owner, email, mobiles, active: b.active !== false, updatedAt: clock(), updatedBy: who.email || who.uid };
            if (!id) {
                for (let i = 0; i < 20 && !id; i++) { const t = "CN-" + crypto.randomInt(100000, 1000000); if (!(await cons().doc(t).get()).exists) id = t; }
                rec.createdAt = clock(); rec.createdBy = who.email || who.uid;
            }
            await cons().doc(id).set(rec, { merge: true });
            if (rec.active === false) await secrets().doc(id).set({ code: null }, { merge: true });     // a suspended account keeps no open code
            return ok({ id });
        },
        async adminMakeCode(b, who) {
            const id = clean(b.id, 40);
            const c = id && await cons().doc(id).get();
            if (!c || !c.exists) return fail("NOT_FOUND", "This consultancy was not found.");
            if (c.data().active === false) return fail("SUSPENDED", "This consultancy is suspended. Switch it on first.");
            const code = makeCode();
            await secrets().doc(id).set({ code: { hash: sha(id + ":" + normCode(code)), exp: clock() + CODE_HOURS * 3600000, tries: 0, by: who.email || who.uid, at: clock() } }, { merge: true });
            return ok({ code, hours: CODE_HOURS });
        },
        async adminCandidateCode(b, who) {
            const id = cleanCv(b.cvId);
            const ref = id && apps().doc(id), d = ref && await ref.get();
            if (!d || !d.exists) return fail("NOT_FOUND", "This application was not found.");
            if (String(d.data().status || "").toLowerCase() === "approved") return fail("STAFF", "This candidate has already joined as staff: they log in on the staff login page.");
            const code = await newCandidateCode(ref, who.email || who.uid, "Admin", "Made by the Minerva office. The earlier code stops working.");
            return ok({ code, codeDays: CANDIDATE_CODE_DAYS });
        }
    };

    // ---------- consultant ----------
    const actions = {
        async setup(b) {
            const c = await findConsultant(b.identifier);
            const pw = String(b.newPassword || "");
            if (pw.length < 8) return fail("WEAK", "The password must have at least 8 characters.");
            if (!c || c.data.active === false) return fail("BAD_CODE", "Wrong or expired code. Please ask the Minerva office for a new one.");
            const sref = secrets().doc(c.id), s = (await sref.get()).data() || {};
            const k = s.code;
            if (!k || !k.hash || k.exp < clock() || (k.tries || 0) >= MAX_CODE_TRIES) return fail("BAD_CODE", "Wrong or expired code. Please ask the Minerva office for a new one.");
            if (!sameHex(k.hash, sha(c.id + ":" + normCode(b.code)))) {
                await sref.set({ code: { ...k, tries: (k.tries || 0) + 1 } }, { merge: true });
                return fail("BAD_CODE", "Wrong code. Please check it and try again.");
            }
            await sref.set({ ...hashPassword(pw), code: null, fails: 0, lockUntil: 0, passwordSetAt: clock() }, { merge: true });
            return ok({ message: "Password set. You can log in now." });
        },
        async login(b) {
            const c = await findConsultant(b.identifier);
            const pw = String(b.password || "");
            if (!c || !pw) return fail("BAD_LOGIN", "Wrong email / mobile or password.", 401);
            if (c.data.active === false) return fail("SUSPENDED", "This account is switched off. Please contact the Minerva office.", 403);
            const sref = secrets().doc(c.id), s = (await sref.get()).data() || {};
            if ((s.lockUntil || 0) > clock()) return fail("LOCKED", "Too many wrong attempts. Please try again after 15 minutes.", 429);
            if (!s.pwHash) return fail("NO_PASSWORD", "Please set your password first with the code from the Minerva office (\"First time / new code\").", 401);
            if (!checkPassword(pw, s)) {
                const fails = (s.fails || 0) + 1;
                await sref.set(fails >= MAX_LOGIN_FAILS ? { fails: 0, lockUntil: clock() + 15 * 60000 } : { fails }, { merge: true });
                return fail("BAD_LOGIN", "Wrong email / mobile or password.", 401);
            }
            await sref.set({ fails: 0 }, { merge: true });
            await cons().doc(c.id).set({ lastLogin: clock() }, { merge: true });
            return ok({ token: await newSession(c.id), me: profileOut(c.id, c.data) });
        },
        async me(b) {
            const c = await sessionConsultant(b.token);
            return c ? ok({ me: profileOut(c.id, c.data) }) : fail("SESSION", "Please log in again.", 401);
        },
        // own candidates only, with the same safe stage the candidate sees (no scores, remarks or offer details)
        async list(b) {
            const c = await sessionConsultant(b.token);
            if (!c) return fail("SESSION", "Please log in again.", 401);
            const snap = await apps().where("consultantId", "==", c.id).get();
            const t = (a) => (a.appliedOn && a.appliedOn.toMillis) ? a.appliedOn.toMillis() : (a.createdAtMs || 0);
            const rows = snap.docs.map(d => {
                const a = d.data(), st = stageOf(a);
                return { cvId: a.cvId || d.id, name: nameOf(a), post: [].concat((a.details || {})["Department"] || []).join(", "), branch: String((a.details || {})["Preferred Branch"] || ""), appliedOn: t(a),
                    stage: { step: st.step, key: st.key, title: st.title }, notMe: !!a.notMe, canCode: canCodeFor(a) };
            }).sort((x, y) => y.appliedOn - x.appliedOn);
            return ok({ me: profileOut(c.id, c.data), candidates: rows });
        },
        // a new login code for one of OWN candidates: only while the candidate has not set their own password
        async candidateCode(b) {
            const c = await sessionConsultant(b.token);
            if (!c) return fail("SESSION", "Please log in again.", 401);
            const id = cleanCv(b.cvId);
            const ref = id && apps().doc(id), d = ref && await ref.get();
            if (!d || !d.exists || d.data().consultantId !== c.id) return fail("NOT_FOUND", "This candidate was not found in your list.");
            const a = d.data();
            if (a.notMe) return fail("NOT_ME", "This candidate said they did not apply. Please contact the Minerva office.");
            if (String(a.status || "").toLowerCase() === "approved") return fail("STAFF", "This candidate has already joined as staff.");
            if (a.password) return fail("HAS_PASSWORD", "The candidate has already set their own password. They can use \"Forgot password\" on the status page, or ask the Minerva office.");
            const code = await newCandidateCode(ref, c.data.owner || c.data.name || "Consultant", "Consultant", `Made by consultancy ${c.data.name || ""}. The earlier code stops working.`);
            return ok({ code, codeDays: CANDIDATE_CODE_DAYS });
        },
        async checkDuplicate(b) {
            const c = await sessionConsultant(b.token);
            if (!c) return fail("SESSION", "Please log in again.", 401);
            const type = String(b.type || "");
            if (!["email", "mobile", "aadhaar"].includes(type)) return fail("BAD_REQUEST", "Nothing to check.");
            return ok({ exists: await existingFor(type, b.value, c.id) });
        },
        async submit(b) {
            const c = await sessionConsultant(b.token);
            if (!c) return fail("SESSION", "Your login has expired. Please log in again in another tab, then press Submit again.", 401);
            if (b.consent !== true) return fail("CONSENT", "Please tick that the candidate agreed to this application.");
            const a = b.application || {};
            const email = clean(a.email, 120).toLowerCase(), mobile = digits10(a.mobile);
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("EMAIL", "Please enter the candidate's own email address.");
            if (mobile.length !== 10) return fail("MOBILE", "Please enter the candidate's 10-digit mobile number.");
            if ((c.data.email && email === c.data.email) || (c.data.mobiles || []).includes(mobile)) return fail("OWN", "Please enter the candidate's own email and mobile number, not the consultancy's.");
            // form answers: text, lists of text and uploaded files only (what the form makes), no password fields
            const details = {};
            const src = (a.details && typeof a.details === "object") ? a.details : {};
            const keys = Object.keys(src).slice(0, 150);
            for (const k of keys) {
                const key = clean(k, 150);
                if (!key || /password/i.test(key)) continue;
                const v = src[k];
                if (typeof v === "string" || typeof v === "number") details[key] = clean(v, 3000);
                else if (Array.isArray(v)) details[key] = v.slice(0, 50).map(x => clean(x, 500));
                else if (v && typeof v === "object" && /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/shop-portal-bbbbb\./.test(String(v.url || ""))) {
                    details[key] = { url: clean(v.url, 1000), fileName: clean(v.fileName, 200), format: v.format === "pdf" ? "pdf" : "jpg", sizeKb: Number(v.sizeKb) || 0,
                        width: Number(v.width) || 0, height: Number(v.height) || 0, storagePath: /^staff_documents\/[^/]+$/.test(String(v.storagePath || "")) ? String(v.storagePath) : "" };
                }
            }
            if (JSON.stringify(details).length > 200000) return fail("TOO_BIG", "The answers are too long.");
            // the same person already in our system: say so, show nothing about that application
            for (const [type, v] of [["email", email], ["mobile", mobile], ["aadhaar", aadhaarOf(details)]]) {
                if (await existingFor(type, v, c.id)) return fail("ALREADY", `This candidate (same ${type === "aadhaar" ? "Aadhaar number" : type}) is already in our system, so a new application cannot be made.`, 409);
            }
            let cvId = "";
            for (let i = 0; i < 30 && !cvId; i++) { const t = "CV-" + crypto.randomInt(100000, 1000000); if (!(await apps().doc(t).get()).exists) cvId = t; }
            if (!cvId) return fail("ERROR", "Please try again.", 500);
            const loginCode = makeCode(), notMe = crypto.randomBytes(16).toString("hex"), at = clock();
            await apps().doc(cvId).set({
                cvId, email, mobile, status: "pending", appliedOn: FieldValue.serverTimestamp(), createdAtMs: at, details,
                submittedBy: "CONSULTANT", consultantId: c.id, consultancyName: c.data.name || "", consultantOwner: c.data.owner || "",
                consentAt: at,
                loginCode: { hash: sha(cvId + ":" + normCode(loginCode)), exp: at + CANDIDATE_CODE_DAYS * 86400000, tries: 0 },
                notMeHash: sha(cvId + ":" + notMe),
                history: [{ at: new Date(at).toISOString(), actor: c.data.owner || c.data.name || "Consultant", role: "Consultant", action: `Application submitted by consultancy ${c.data.name || ""}`, remarks: "The consultant confirmed that the candidate agreed." }]
            });
            // the candidate is told (and can say "this was not me"); email may fail, the application stays
            let mailed = false;
            try {
                const r = await sendEmail({ type: "CONSULTANT_APPLICATION", email, applicantName: nameOf({ details, email }), cvId, consultancyName: c.data.name || "",
                    portalLink: STATUS_PAGE, notMeLink: `${STATUS_PAGE}?notme=${encodeURIComponent(cvId)}&t=${notMe}` });
                mailed = !!(r && r.status !== "error");
            } catch (e) { console.warn("consultant submit email", e.message); }
            return ok({ cvId, loginCode, codeDays: CANDIDATE_CODE_DAYS, mailed });
        },
        async changePassword(b) {
            const c = await sessionConsultant(b.token);
            if (!c) return fail("SESSION", "Please log in again.", 401);
            const sref = secrets().doc(c.id), s = (await sref.get()).data() || {};
            if (!checkPassword(String(b.oldPassword || ""), s)) return fail("BAD_PASSWORD", "The current password is wrong.");
            if (String(b.newPassword || "").length < 8) return fail("WEAK", "The new password must have at least 8 characters.");
            await sref.set({ ...hashPassword(b.newPassword), passwordSetAt: clock() }, { merge: true });
            return ok({ message: "Password changed." });
        },
        async logout(b) {
            if (/^[a-f0-9]{48}$/.test(String(b.token || ""))) await sessions().doc(sha(b.token)).delete().catch(() => {});
            return ok();
        }
    };

    return async function handle(body, idToken) {
        const b = body || {};
        try {
            if (adminActions[b.action]) {
                const who = await adminCaller(idToken);
                if (!who) return fail("NOT_ADMIN", "Only the owner or a sub admin can do this. Please log in again on the Admin login page.", 403);
                return await adminActions[b.action](b, who);
            }
            const fn = actions[b.action];
            if (!fn) return fail("BAD", "Unknown request.");
            return await fn(b);
        } catch (e) { console.error("consultantPortal", b.action, e); return fail("ERROR", "Something went wrong. Please try again.", 500); }
    };
}

module.exports = { createConsultantPortal, makeCode, normCode, sha };
