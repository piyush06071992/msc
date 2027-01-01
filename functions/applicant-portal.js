// ============================================================================
// APPLICANT PORTAL (server side) — used by application-status.html
// ----------------------------------------------------------------------------
// Applicants log in with email / CV ID / mobile + password. Everything runs here on the
// server, so the browser only ever receives THIS applicant's safe information:
// stage, interview link, offer (salary, joining date, letter). Scores, remarks, interviewer
// notes, history and other applicants' data never leave the server.
//
// Actions (POST JSON { action, ... }):
//   login        { identifier, password }            -> { token, view }
//   status       { token }                           -> { view }
//   requestReset { identifier }                      -> emails a 6-digit code (10 min)
//   confirmReset { identifier, code, newPassword }   -> sets the new password
//   forgotCvId   { identifier (email or mobile) }    -> emails the CV ID to the registered email
//   respondOffer { token, kind, comment, agree, signName, signImage, signedCopyUrl }
//   changePassword { token, oldPassword, newPassword }
//   logout       { token }
//   checkDuplicate { type: email|mobile|aadhaar, value } -> { exists, staff }   (registration form)
//   myForm   { token }                               -> { form }  own answers to fill the form again + editable?
//   saveEdit { token, details, formKeys }            -> { changed }  only before the interview stage starts
//   adminForm / adminSaveEdit { cvId, ... }          -> the same for the owner / a sub admin (any stage; header
//                                                      Authorization: Bearer <ID token>)
// Every change is kept: staff_application_edits/{cvId}_{ms} { cvId, at, by, byRole, changes[{ field, old, new }] }
// and a line in the application's history. Email, mobile and Aadhaar are not changed here.
// Data: staff_applications (existing), applicant_sessions/{sha256(token)} (new).
// Passwords stay in the existing `password` field so staff login keeps working
// (moving every page to scrambled passwords is a separate step).
// ============================================================================
const crypto = require("crypto");

const EMAIL_BOT_URL = "https://script.google.com/macros/s/AKfycbyWUqGV1jd73NK_3zOU2Sy6wXCwcrjCG0ErqyRHM41f7qzcsNwxwjXfUlk2ZjFVeUmcdQ/exec";
const STATUS_PAGE = "https://minervaacademy.web.app/application-status.html";
const SESSION_HOURS = 12;
const OTP_MINUTES = 10;
const MAX_LOGIN_FAILS = 8;          // then locked for 15 minutes
const MAX_OTP_TRIES = 5;

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const clean = (s, n) => String(s === undefined || s === null ? "" : s).trim().slice(0, n || 500);
function sameText(a, b) {
    const x = Buffer.from(sha(a)), y = Buffer.from(sha(b));
    return crypto.timingSafeEqual(x, y);
}

function nameOf(app) {
    const d = app.details || {};
    const k = Object.keys(d).find(k => k.toLowerCase().includes("name") && !/father|mother|husband|guardian/i.test(k));
    return (k && d[k]) ? String(d[k]).trim() : (app.email || "Applicant");
}
function branchOf(app) {
    const d = app.details || {};
    const k = Object.keys(d).find(k => /branch|cent/i.test(k));
    return (k && d[k]) ? String(d[k]) : "";
}

// Stage shown to the applicant (no scores, no internal notes)
function stageOf(app) {
    const st = String(app.status || "").toLowerCase();
    const stage = String(app.stage || "");
    if (st === "approved") return { step: 5, key: "JOINED", title: "Welcome to Minerva!", note: "You have joined. Please use Staff Login from now on." };
    if (st === "rejected") return { step: -1, key: "CLOSED", title: "Thank you for applying", note: "We are unable to take your application further at this time. We will contact you if a suitable position opens." };
    if (st.indexOf("offer_") === 0) {
        const note = { offer_sent: "Your offer letter is ready. Please read it below and respond.", offer_accepted: "You have accepted the offer. See you on your date of joining!", offer_change: "Your request for a change has been sent to HR. They will contact you.", offer_declined: "You have declined the offer." }[st] || "";
        return { step: 4, key: "OFFER", title: "Offer", note };
    }
    if (st === "hr_round" || (stage === "HR")) return { step: 3, key: "HR", title: "HR round", note: "Your application is with HR. You will be contacted soon." };
    if (["interview_assigned", "reassigned", "demo_scheduled", "sent_to_admin", "on_hold"].includes(st)) {
        return { step: 2, key: "INTERVIEW", title: "Interview", note: st === "demo_scheduled" ? "Your interview / demo is scheduled. Please check your email for the details." : "Your application is being reviewed by our faculty." };
    }
    return { step: 1, key: "APPLIED", title: "Application received", note: "Your application has been received and is waiting for review." };
}

// What the applicant may see
function viewOf(id, app) {
    const st = String(app.status || "").toLowerCase();
    const o = app.offer || null;
    const details = {};
    Object.entries(app.details || {}).forEach(([k, v]) => {
        if (/password/i.test(k)) return;
        details[k] = (v && typeof v === "object" && !Array.isArray(v)) ? { file: v.fileName || "file", url: v.url || "" } : v;
    });
    const interview = (app.demoMode === "Online" && app.meetLink && app.roomActive !== false && ["interview_assigned", "reassigned", "demo_scheduled"].includes(st))
        ? { link: String(app.meetLink) } : null;
    const offer = (o && o.status && ["offer_sent", "offer_accepted", "offer_change", "offer_declined", "approved"].includes(st)) ? {
        status: o.status, post: o.post || "", branch: o.branch || "", monthlySalary: o.monthlySalary || 0, annualPackage: o.annualPackage || 0,
        breakup: o.showBreakup === false ? [] : (o.breakup || []), joiningDate: o.joiningDate || "", letterHtml: o.letterHtml || "",
        pdfUrl: o.pdfUrl || "", sentAt: o.sentAt || "", letterDate: o.letterDate || "",
        response: o.response ? { kind: o.response.kind, comment: o.response.comment || "", at: o.response.at || "", via: o.response.via || "" } : null,
        signature: o.signature ? { name: o.signature.name, image: o.signature.image, at: o.signature.at } : null,
        signedCopyUrl: o.signedCopyUrl || ""
    } : null;
    return {
        id, cvId: app.cvId || id, name: nameOf(app), email: app.email || "", mobile: app.mobile || "",
        branch: branchOf(app), appliedOn: app.appliedOn && app.appliedOn.toDate ? app.appliedOn.toDate().toISOString() : (app.createdAtMs ? new Date(app.createdAtMs).toISOString() : ""),
        stage: stageOf(app), interview, offer, details, consultancy: app.consultancyName || "", canEdit: editableByCandidate(app).ok
    };
}

// ---------- editing an application (the job form filled again) ----------
const STORAGE_URL = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/shop-portal-bbbbb\./;
const LOCKED_KEYS = ["Aadhaar Number"];            // who the person is: not changed in the form
// form answers as the form makes them: text, lists of text, uploaded files (our storage only); no password fields
function cleanDetails(src) {
    const out = {};
    const o = (src && typeof src === "object" && !Array.isArray(src)) ? src : {};
    for (const k of Object.keys(o).slice(0, 150)) {
        const key = clean(k, 150), v = o[k];
        if (!key || /password/i.test(key)) continue;
        if (typeof v === "string" || typeof v === "number") out[key] = clean(v, 3000);
        else if (Array.isArray(v)) out[key] = v.slice(0, 50).map(x => clean(x, 500));
        else if (v && typeof v === "object" && STORAGE_URL.test(String(v.url || ""))) {
            out[key] = { url: clean(v.url, 1000), fileName: clean(v.fileName, 200), format: v.format === "pdf" ? "pdf" : "jpg", sizeKb: Number(v.sizeKb) || 0,
                width: Number(v.width) || 0, height: Number(v.height) || 0, storagePath: /^staff_documents\/[^/]+$/.test(String(v.storagePath || "")) ? String(v.storagePath) : "" };
        }
    }
    return out;
}
const isFile = (v) => !!(v && typeof v === "object" && !Array.isArray(v) && v.url);
const showVal = (v) => v === undefined || v === null ? "" : isFile(v) ? { file: v.fileName || "file", url: v.url } : Array.isArray(v) ? v.join(", ") : String(v);
const sameVal = (a, b) => isFile(a) || isFile(b) ? (isFile(a) && isFile(b) && a.url === b.url) : JSON.stringify(showVal(a)) === JSON.stringify(showVal(b));
// the candidate may edit until the interview stage starts (then only the owner / a sub admin)
function editableByCandidate(app) {
    if (app.notMe) return { ok: false, why: "This application is on hold. Please contact the Minerva office." };
    if (stageOf(app).key !== "APPLIED") return { ok: false, why: "Your application is already being reviewed, so it cannot be changed here. To change something, please contact the Minerva office." };
    return { ok: true };
}
// the new answers: keys of the form that were not sent are removed (a question now hidden); answers to questions that
// are no longer on the form stay; locked keys keep the saved value
function mergeEdit(old, sent, formKeys, lockAll) {
    const next = { ...(old || {}) };
    const keys = new Set((Array.isArray(formKeys) ? formKeys : []).slice(0, 200).map(k => clean(k, 150)).filter(Boolean));
    keys.forEach(k => { if (!(k in sent)) delete next[k]; });
    Object.keys(sent).forEach(k => { next[k] = sent[k]; });
    Object.keys(old || {}).forEach(k => { if (/password/i.test(k)) next[k] = old[k]; });
    (lockAll ? LOCKED_KEYS : []).forEach(k => { if (old && k in old) next[k] = old[k]; else delete next[k]; });
    const changes = [];
    new Set([...Object.keys(old || {}), ...Object.keys(next)]).forEach(k => {
        if (/password/i.test(k)) return;
        if (!sameVal((old || {})[k], next[k])) changes.push({ field: k, old: showVal((old || {})[k]), new: showVal(next[k]) });
    });
    return { next, changes };
}

function createPortal({ db, FieldValue, sendEmail, now, auth, isAdmin }) {
    const clock = now || (() => Date.now());
    const apps = () => db.collection("staff_applications");

    // email / CV ID / mobile -> matching applications (newest, non-rejected first)
    async function findApplications(identifier) {
        const raw = clean(identifier, 120);
        if (!raw) return [];
        let snap;
        if (raw.includes("@")) snap = await apps().where("email", "==", raw.toLowerCase()).limit(10).get();
        else if (/^(cv)?[-\s]?\d{6}$/i.test(raw)) {
            const id = "CV-" + raw.replace(/\D/g, "");
            const one = await apps().doc(id).get();
            if (one.exists) return [{ id: one.id, data: one.data() }];
            snap = await apps().where("cvId", "==", id).limit(5).get();
        } else {
            const digits = raw.replace(/\D/g, "").slice(-10);
            if (digits.length !== 10) return [];
            snap = await apps().where("mobile", "==", digits).limit(10).get();
        }
        const list = snap.docs.map(d => ({ id: d.id, data: d.data() }));
        const rank = (a) => (String(a.data.status) === "rejected" ? 1 : 0);
        const t = (a) => (a.data.appliedOn && a.data.appliedOn.toMillis ? a.data.appliedOn.toMillis() : (a.data.createdAtMs || 0));
        return list.sort((a, b) => rank(a) - rank(b) || t(b) - t(a));
    }

    async function newSession(appId) {
        const token = crypto.randomBytes(24).toString("hex");
        await db.collection("applicant_sessions").doc(sha(token)).set({ appId, exp: clock() + SESSION_HOURS * 3600 * 1000, createdAt: clock() });
        return token;
    }
    async function sessionApp(token) {
        if (!/^[a-f0-9]{48}$/.test(String(token || ""))) return null;
        const s = await db.collection("applicant_sessions").doc(sha(token)).get();
        if (!s.exists || (s.data().exp || 0) < clock()) return null;
        const d = await apps().doc(s.data().appId).get();
        return d.exists ? { id: d.id, ref: d.ref || apps().doc(d.id), data: d.data() } : null;
    }
    const fail = (code, message, status) => ({ status: status || 400, json: { ok: false, code, message } });
    const ok = (extra) => ({ status: 200, json: { ok: true, ...(extra || {}) } });
    // first time the applicant sees a sent offer -> HR sees "opened"
    async function markOfferViewed(id, data) {
        if (data.offer && data.offer.status === "SENT" && !data.offer.viewedAt) {
            const at = new Date(clock()).toISOString();
            await apps().doc(id).update({ "offer.viewedAt": at, offerTimeline: FieldValue.arrayUnion(entry(data, "Candidate opened the offer in the status portal", "VIEWED")) });
        }
    }
    const entry = (app, text, kind) => ({ at: new Date(clock()).toISOString(), by: nameOf(app) + " (candidate)", byEmail: app.email || "", kind, text });

    const actions = {
        // registration form: is this email / mobile / Aadhaar already used? Only yes/no and whether it is a
        // staff member comes back (the form used to read the staff list itself, which needs it open to everyone)
        async checkDuplicate(b) {
            const type = String(b.type || ""), v = clean(b.value, 120);
            if (!v || !["email", "mobile", "aadhaar"].includes(type)) return fail("BAD_REQUEST", "Nothing to check.");
            const q = type === "email" ? apps().where("email", "==", v.toLowerCase())
                : type === "mobile" ? apps().where("mobile", "==", v)
                : apps().where("details.Aadhaar Number", "==", v);
            const statuses = (await q.limit(20).get()).docs.map(d => String(d.data().status || "")).filter(st => st !== "rejected");
            return ok({ exists: statuses.length > 0, staff: statuses.includes("approved") });
        },
        async login(b) {
            const list = await findApplications(b.identifier);
            const pass = String(b.password || "");
            if (!list.length || !pass) return fail("BAD_LOGIN", "Wrong email / CV ID / mobile or password.", 401);
            for (const a of list) {
                const d = a.data;
                if ((d.portalLockUntil || 0) > clock()) return fail("LOCKED", "Too many wrong attempts. Please try again after 15 minutes or reset your password.", 429);
                if (d.password && sameText(d.password, pass)) {
                    if (String(d.status) === "approved") return fail("STAFF", "You are already part of Minerva staff. Please use Staff Login.", 403);
                    await apps().doc(a.id).update({ portalLoginFails: 0, portalLastLogin: new Date(clock()).toISOString() });
                    await markOfferViewed(a.id, d);
                    return ok({ token: await newSession(a.id), view: viewOf(a.id, d) });
                }
            }
            // sent by a consultancy and no password yet: the candidate sets one with the login code first
            if (list.every(x => !x.data.password) && list.some(x => x.data.loginCode)) return fail("USE_CODE", "First time here? Press \"I have a login code\" and set your password with the code your consultancy gave you (or use Forgot password).", 401);
            const a = list[0];
            const fails = (a.data.portalLoginFails || 0) + 1;
            await apps().doc(a.id).update(fails >= MAX_LOGIN_FAILS ? { portalLoginFails: 0, portalLockUntil: clock() + 15 * 60000 } : { portalLoginFails: fails });
            return fail("BAD_LOGIN", "Wrong email / CV ID / mobile or password.", 401);
        },

        async status(b) {
            const a = await sessionApp(b.token);
            if (!a) return fail("SESSION", "Please log in again.", 401);
            await markOfferViewed(a.id, a.data);
            return ok({ view: viewOf(a.id, a.data) });
        },

        async logout(b) {
            if (/^[a-f0-9]{48}$/.test(String(b.token || ""))) await db.collection("applicant_sessions").doc(sha(b.token)).delete().catch(() => {});
            return ok();
        },

        async requestReset(b) {
            const list = (await findApplications(b.identifier)).filter(a => String(a.data.status) !== "approved" && a.data.email);
            const a = list[0];
            if (a) {
                const last = (a.data.resetOtp && a.data.resetOtp.sentAt) || 0;
                if (clock() - last > 60000) {   // at most one code per minute
                    const code = String(crypto.randomInt(100000, 1000000));
                    await apps().doc(a.id).update({ resetOtp: { hash: sha(a.id + ":" + code), exp: clock() + OTP_MINUTES * 60000, tries: 0, sentAt: clock() } });
                    await sendEmail({ type: "APPLICANT_OTP", email: a.data.email, applicantName: nameOf(a.data), code, minutes: OTP_MINUTES });
                }
            }
            // same answer whether or not the account exists (nobody can probe for accounts)
            return ok({ message: "If this account exists, a 6-digit code has been sent to its registered email." });
        },

        async confirmReset(b) {
            const list = (await findApplications(b.identifier)).filter(a => String(a.data.status) !== "approved");
            const a = list.find(x => x.data.resetOtp);
            const newPass = String(b.newPassword || "");
            if (newPass.length < 6) return fail("WEAK", "The new password must have at least 6 characters.");
            if (!a) return fail("BAD_CODE", "Wrong or expired code. Please ask for a new one.");
            const otp = a.data.resetOtp;
            if (otp.exp < clock() || otp.tries >= MAX_OTP_TRIES) {
                await apps().doc(a.id).update({ resetOtp: FieldValue.delete() });
                return fail("BAD_CODE", "This code has expired. Please ask for a new one.");
            }
            if (!sameText(otp.hash, sha(a.id + ":" + clean(b.code, 10)))) {
                await apps().doc(a.id).update({ "resetOtp.tries": (otp.tries || 0) + 1 });
                return fail("BAD_CODE", "Wrong code. Please check the email and try again.");
            }
            await apps().doc(a.id).update({ password: newPass, resetOtp: FieldValue.delete(), loginCode: FieldValue.delete(), portalLoginFails: 0, portalLockUntil: 0, passwordChangedAt: new Date(clock()).toISOString() });
            return ok({ message: "Password changed. You can log in now." });
        },

        // a candidate sent by a consultancy: first password with the login code the consultant was shown once
        async setupWithCode(b) {
            const newPass = String(b.newPassword || "");
            if (newPass.length < 6) return fail("WEAK", "The new password must have at least 6 characters.");
            const code = String(b.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
            const a = (await findApplications(b.identifier)).find(x => x.data.loginCode && String(x.data.status) !== "approved");
            const k = a && a.data.loginCode;
            if (!k || !k.hash || k.exp < clock() || (k.tries || 0) >= MAX_OTP_TRIES) return fail("BAD_CODE", "Wrong or expired code. Please use Forgot password, or ask your consultancy / the Minerva office.");
            if (!sameText(k.hash, sha(a.id + ":" + code))) {
                await apps().doc(a.id).update({ "loginCode.tries": (k.tries || 0) + 1 });
                return fail("BAD_CODE", "Wrong code. Please check it and try again.");
            }
            await apps().doc(a.id).update({ password: newPass, loginCode: FieldValue.delete(), portalLoginFails: 0, portalLockUntil: 0, passwordChangedAt: new Date(clock()).toISOString() });
            return ok({ token: await newSession(a.id), view: viewOf(a.id, a.data) });
        },

        // "I did not apply" link in the email to a candidate sent by a consultancy: HR sees a red mark
        async notMe(b) {
            const id = "CV-" + String(b.cvId || "").replace(/\D/g, "").slice(0, 6);
            const t = String(b.t || "");
            const d = /^[a-f0-9]{32}$/.test(t) ? await apps().doc(id).get() : null;
            if (!d || !d.exists || !d.data().notMeHash || !sameText(d.data().notMeHash, sha(id + ":" + t))) return fail("BAD_LINK", "This link is not valid.");
            if (!d.data().notMe) {
                const at = new Date(clock()).toISOString();
                await apps().doc(id).update({ notMe: { at, comment: clean(b.comment, 500) },
                    history: FieldValue.arrayUnion({ at, actor: nameOf(d.data()), actorEmail: d.data().email || "", role: "Candidate", action: "Candidate says they did NOT agree to this application", remarks: clean(b.comment, 500) }) });
            }
            return ok({ message: "Thank you. We have noted that you did not agree to this application. Our office will look into it." });
        },

        async forgotCvId(b) {
            const raw = clean(b.identifier, 120);
            if (raw && !/^(cv)?[-\s]?\d{6}$/i.test(raw)) {
                const a = (await findApplications(raw)).filter(x => x.data.email)[0];
                const last = a && a.data.cvIdReminderAt || 0;
                if (a && clock() - last > 60000) {
                    await apps().doc(a.id).update({ cvIdReminderAt: clock() });
                    await sendEmail({ type: "APPLICANT_CVID_REMINDER", email: a.data.email, applicantName: nameOf(a.data), cvId: a.data.cvId || a.id, portalLink: STATUS_PAGE });
                }
            }
            return ok({ message: "If this email or mobile number is registered, the CV ID has been sent to the registered email." });
        },

        // ---------- edit my application ----------
        async myForm(b) {
            const a = await sessionApp(b.token);
            if (!a) return fail("SESSION", "Please log in again.", 401);
            return ok({ form: formOf(a.id, a.data, editableByCandidate(a.data)) });
        },
        async saveEdit(b) {
            const a = await sessionApp(b.token);
            if (!a) return fail("SESSION", "Please log in again.", 401);
            const e = editableByCandidate(a.data);
            if (!e.ok) return fail("LOCKED", e.why, 403);
            return saveChanges(a.id, a.data, b, { actor: nameOf(a.data), actorEmail: a.data.email || "", role: "Candidate", lockAll: true });
        },

        async changePassword(b) {
            const a = await sessionApp(b.token);
            if (!a) return fail("SESSION", "Please log in again.", 401);
            if (!a.data.password || !sameText(a.data.password, String(b.oldPassword || ""))) return fail("BAD_PASSWORD", "The current password is wrong.");
            if (String(b.newPassword || "").length < 6) return fail("WEAK", "The new password must have at least 6 characters.");
            await apps().doc(a.id).update({ password: String(b.newPassword), passwordChangedAt: new Date(clock()).toISOString() });
            return ok({ message: "Password changed." });
        },

        async respondOffer(b) {
            const a = await sessionApp(b.token);
            if (!a) return fail("SESSION", "Please log in again.", 401);
            const o = a.data.offer;
            const kind = String(b.kind || "");
            if (!o || !["SENT", "CHANGE_REQUESTED", "ACCEPTED", "DECLINED"].includes(o.status)) return fail("NO_OFFER", "There is no open offer to respond to.");
            if (!["ACCEPTED", "CHANGE_REQUESTED", "DECLINED"].includes(kind)) return fail("BAD", "Unknown response.");
            if (o.status === "ACCEPTED" && kind === "ACCEPTED") return fail("DONE", "You have already accepted this offer.");
            const comment = clean(b.comment, 1000);
            if (kind !== "ACCEPTED" && !comment) return fail("COMMENT", "Please write a short message for HR.");
            const at = new Date(clock()).toISOString();
            const upd = {
                status: { ACCEPTED: "offer_accepted", CHANGE_REQUESTED: "offer_change", DECLINED: "offer_declined" }[kind],
                "offer.status": kind,
                "offer.response": { kind, comment, at, via: "CANDIDATE" }
            };
            let how = "";
            if (kind === "ACCEPTED") {
                if (b.agree !== true) return fail("AGREE", "Please tick \"I accept the terms of this offer\".");
                const signName = clean(b.signName, 80);
                const img = String(b.signImage || "");
                const copy = clean(b.signedCopyUrl, 600);
                const okImg = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img) && img.length < 250000;
                const okCopy = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/shop-portal-bbbbb\./.test(copy);
                if (!okImg && !okCopy) return fail("SIGN", "Please sign on the screen or upload the signed letter.");
                if (okImg) {
                    if (signName.length < 3) return fail("SIGN_NAME", "Please type your full name under the signature.");
                    upd["offer.signature"] = { name: signName, image: img, at };
                    how = "signed on screen";
                }
                if (okCopy) { upd["offer.signedCopyUrl"] = copy; how = how ? how + " + uploaded signed copy" : "uploaded signed copy"; }
            }
            const label = { ACCEPTED: `accepted the offer (${how})`, CHANGE_REQUESTED: "asked for a change", DECLINED: "declined the offer" }[kind];
            upd.offerTimeline = FieldValue.arrayUnion(entry(a.data, `Candidate ${label}${comment ? ': "' + comment + '"' : ""}`, kind));
            upd.history = FieldValue.arrayUnion({ at, actor: nameOf(a.data), actorEmail: a.data.email || "", role: "Candidate", action: `Offer → ${label}`, remarks: comment });
            await apps().doc(a.id).update(upd);
            await sendEmail({ type: "OFFER_RESPONSE", applicantName: nameOf(a.data), cvId: a.data.cvId || a.id, response: kind, comment, joiningDate: o.joiningDate || "", branch: o.branch || "" });
            const fresh = await apps().doc(a.id).get();
            return ok({ view: viewOf(a.id, fresh.data()) });
        }
    };

    // ---------- owner / sub admin: edit any application, at any stage ----------
    async function adminCaller(idToken) {
        if (!idToken || !auth || !isAdmin) return null;
        try {
            const t = await auth.verifyIdToken(idToken);
            if (t.staff || t.student || ((t.firebase || {}).sign_in_provider) !== "password") return null;
            return (await isAdmin(t.uid)) ? t : null;
        } catch (e) { return null; }
    }
    const cvOf = (x) => { const m = /^CV-?(\d{6})$/i.exec(String(x || "").trim()); return m ? "CV-" + m[1] : ""; };
    const adminActions = {
        async adminForm(b) {
            const id = cvOf(b.cvId), d = id && await apps().doc(id).get();
            if (!d || !d.exists) return fail("NOT_FOUND", "This application was not found.");
            return ok({ form: formOf(d.id, d.data(), { ok: true }) });
        },
        async adminSaveEdit(b, who) {
            const id = cvOf(b.cvId), d = id && await apps().doc(id).get();
            if (!d || !d.exists) return fail("NOT_FOUND", "This application was not found.");
            return saveChanges(d.id, d.data(), b, { actor: who.name || who.email || "Admin", actorEmail: who.email || "", role: "Admin", lockAll: false });
        }
    };
    function formOf(id, app, e) {
        const details = {};
        Object.entries(app.details || {}).forEach(([k, v]) => { if (!/password/i.test(k)) details[k] = v; });
        return { cvId: app.cvId || id, email: app.email || "", mobile: app.mobile || "", name: nameOf(app), details, editable: !!e.ok, why: e.why || "",
            locked: LOCKED_KEYS, stage: stageOf(app).title, editCount: app.editCount || 0 };
    }
    async function saveChanges(id, app, b, who) {
        const sent = cleanDetails(b.details);
        if (JSON.stringify(sent).length > 200000) return fail("TOO_BIG", "The answers are too long.");
        const { next, changes } = mergeEdit(app.details || {}, sent, b.formKeys, who.lockAll);
        if (!changes.length) return ok({ changed: 0, message: "Nothing was changed." });
        const at = clock(), iso = new Date(at).toISOString();
        const fields = changes.map(c => c.field);
        await db.collection("staff_application_edits").doc(`${id}_${at}`).set({ cvId: app.cvId || id, at, by: who.actor, byEmail: who.actorEmail, byRole: who.role, changes });
        await apps().doc(id).update({
            details: next, editCount: (app.editCount || 0) + 1, lastEdit: { at, by: who.actor, role: who.role, fields: fields.slice(0, 30) },
            history: FieldValue.arrayUnion({ at: iso, actor: who.actor, actorEmail: who.actorEmail, role: who.role, action: `Application edited by ${who.role === "Admin" ? "the office" : "the candidate"}`,
                remarks: `${changes.length} answer(s) changed: ${fields.slice(0, 12).join(", ")}${fields.length > 12 ? " …" : ""}` })
        });
        return ok({ changed: changes.length, fields, message: `Saved. ${changes.length} answer(s) changed.` });
    }

    return async function handle(body, idToken) {
        const b = body || {};
        if (adminActions[b.action]) {
            try {
                const who = await adminCaller(idToken);
                if (!who) return fail("NOT_ADMIN", "Only the owner or a sub admin can do this. Please log in again on the Admin login page.", 403);
                return await adminActions[b.action](b, who);
            } catch (e) { console.error("applicantPortal", b.action, e); return fail("ERROR", "Something went wrong. Please try again.", 500); }
        }
        const fn = actions[b.action];
        if (!fn) return fail("BAD", "Unknown request.");
        try { return await fn(b); }
        catch (e) { console.error("applicantPortal", b.action, e); return fail("ERROR", "Something went wrong. Please try again.", 500); }
    };
}

// returns the bot's reply ({ status: "success", sent: true, ... }) or { status: "error", message }
async function sendEmailViaBot(payload) {
    try {
        const r = await fetch(EMAIL_BOT_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), redirect: "follow" });
        const text = await r.text();
        try { return JSON.parse(text); } catch (e) { return { status: "error", message: `HTTP ${r.status}: ${text.slice(0, 200)}` }; }
    } catch (e) { console.error("Email bot error:", e.message); return { status: "error", message: e.message }; }
}

module.exports = { createPortal, sendEmailViaBot, viewOf, stageOf, cleanDetails, mergeEdit };
