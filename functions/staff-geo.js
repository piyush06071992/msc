// =====================================================================================
// STAFF GEO ATTENDANCE: check in / check out with the phone's location and a face check
//
// Set by the admin (admin-staff-leaves.html → 📍 Geo attendance):
//   mode per DEPARTMENT, changed for single staff when needed:
//     off     no geo attendance
//     campus  marking works only inside the staff member's branch area (Manage Branches → location + radius)
//     field   marking works anywhere; the place is saved (marketing)
//     both    inside the branch = campus, outside = saved and shown as "outside"
//   face on / off (same way: department, then single staff)
//
// Staff (staff-checkin.html): registers the face once (consent + blink), then Check in / Visit / Check out.
// The phone reads the location and makes a face code (128 numbers, face-api.js, on the phone). THIS server
// decides everything else: India time, the distance to the branch, inside / outside, whether the face is the
// registered one (the registered face code never leaves the server), and saves the record.
//
// Records (server only: closed in firestore.rules, no page reads or writes them directly):
//   staff_geo_config/settings      { departments: {DEPT: {mode, face}}, staff: {staffId: {mode, face}} }
//   staff_geo_faces/{staffId}      { descriptor[128], status pending|approved, photoId, consentAt, ... }
//   staff_geo_attendance/{date}_{staffId}  { date, staffId, name, dept, center, mode, punches[], attempts[] }
//   staff_geo_photos/{id}          { jpeg (base64, small), staffId, date, kind face|punch, createdAt }
// Punch photos are deleted after PHOTO_DAYS days (cleanup()); the attendance rows stay.
// =====================================================================================
const crypto = require("crypto");

const MODES = ["off", "campus", "field", "both"];
const FACE_MATCH = 0.5;            // face-api.js: distance of two face codes of the same person is usually < 0.45
const MIN_GAP_MS = 60 * 1000;      // one punch a minute at most
const PHOTO_DAYS = 90;
const MAX_PHOTO = 90 * 1024;       // base64 characters of one selfie (a small JPEG)
const GPS_SLACK_MAX = 50;          // metres of GPS error forgiven at the branch edge
const IST = 5.5 * 3600e3;

const U = (x) => String(x === undefined || x === null ? "" : x).trim().toUpperCase();
const N = (x) => U(x).replace(/[^A-Z0-9]/g, "");
const clean = (x, n = 200) => String(x === undefined || x === null ? "" : x).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const todayIST = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const num = (x) => (typeof x === "number" && isFinite(x)) ? x : NaN;

// the staff record's details{} (free-form keys), same choice as staff-cache.js / staff-auth.js
function nameOf(d) { const det = d.details || {}; const k = Object.keys(det).find(x => x.toLowerCase() === "full name") || Object.keys(det).find(x => x.toLowerCase().includes("name")); return clean((k && det[k]) || d.name || ""); }
function centerOf(d) { const det = d.details || {}; const k = Object.keys(det).find(x => /cent|branch/i.test(x)); return U((k && det[k]) || d.center || d.branch || "GHUMARWIN"); }
function deptsOf(d) {
    const det = d.details || {};
    const keys = Object.keys(det).filter(k => { const l = k.toLowerCase(); return !l.includes("branch") && !l.includes("cent"); });
    const k = keys.find(k => { const l = k.toLowerCase(); return l.includes("department") || l.includes("dept"); }) || keys.find(k => k.toLowerCase().includes("subject"));
    const v = k ? det[k] : "";
    const list = String(Array.isArray(v) ? v.join(",") : (v || "")).split(",").map(U).filter(Boolean);
    return list.length ? [...new Set(list)] : ["GENERAL"];
}

// metres between two points (haversine)
function distanceM(a, b) {
    const R = 6371000, r = (x) => x * Math.PI / 180;
    const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function faceDistance(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 128 || b.length !== 128) return Infinity;
    let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s);
}
function goodDescriptor(x) { return Array.isArray(x) && x.length === 128 && x.every(v => typeof v === "number" && isFinite(v) && Math.abs(v) < 2); }

// the mode + face setting of one staff member: their own setting, else the first of their departments that has one
function settingFor(config, staffId, depts) {
    const c = config || {}, own = (c.staff || {})[staffId] || {}, D = c.departments || {};
    const dep = depts.map(d => D[d]).find(x => x && MODES.includes(x.mode)) || {};
    const mode = MODES.includes(own.mode) ? own.mode : (MODES.includes(dep.mode) ? dep.mode : "off");
    const face = typeof own.face === "boolean" ? own.face : dep.face === true;
    return { mode, face: mode !== "off" && face, from: MODES.includes(own.mode) ? "staff" : (dep.mode ? "department" : "none") };
}
function branchGeo(branches, center) {
    const b = branches.find(x => U(x.code) === U(center) || N(x.name) === N(center) || N(x.id).replace(/^BRANCH/, "") === N(center));
    const g = b && b.geo;
    if (!g || !isFinite(+g.lat) || !isFinite(+g.lng) || !(+g.radiusM > 0)) return { branch: b || null, geo: null };
    return { branch: b, geo: { lat: +g.lat, lng: +g.lng, radiusM: +g.radiusM } };
}
function checkJpeg(x) {
    const s = String(x || "").replace(/^data:image\/jpeg;base64,/, "");
    if (!s || s.length > MAX_PHOTO || !/^[A-Za-z0-9+/=]+$/.test(s)) return null;
    return s.startsWith("/9j/") ? s : null;            // JPEG files start with FF D8 FF
}

function createStaffGeo({ db, verifyIdToken, now = () => Date.now(), serverTs }) {
    const ok = (json) => ({ status: 200, json: { ok: true, ...(json || {}) } });
    const fail = (message, status = 400, extra) => ({ status, json: { ok: false, message, ...(extra || {}) } });
    const C = (n) => db.collection(n);
    const stamp = () => (serverTs ? serverTs() : new Date(now()));

    async function caller(tok) {
        if (!tok) return null;
        let t; try { t = await verifyIdToken(tok); } catch (e) { return null; }
        if (t.student) return null;
        if (t.staff && t.staffId) {
            const s = await C("staff_applications").doc(clean(t.staffId, 128)).get();
            if (!s.exists || String(s.data().status || "").toLowerCase() !== "approved") return null;
            return { kind: "staff", staffId: s.id, doc: s.data() };
        }
        if (((t.firebase || {}).sign_in_provider) !== "password") return null;
        if ((await C("owners").doc(t.uid).get()).exists) return { kind: "admin", uid: t.uid, branches: ["ALL"] };
        const sa = await C("sub_admins").doc(t.uid).get();
        if (sa.exists && sa.data().active === true) {
            const br = (Array.isArray(sa.data().branches) ? sa.data().branches : []).map(U);
            return { kind: "admin", uid: t.uid, branches: br.length && !br.includes("ALL") ? br : ["ALL"] };
        }
        return null;
    }
    const mayBranch = (who, center) => who.branches.includes("ALL") || who.branches.includes(U(center));
    async function config() { const s = await C("staff_geo_config").doc("settings").get(); return s.exists ? s.data() : {}; }
    async function branches() { const s = await C("branches").get(); const out = []; s.forEach(d => out.push({ id: d.id, ...d.data() })); return out; }
    async function savePhoto(jpeg, staffId, date, kind) {
        const id = `${kind}_${staffId}_${now()}_${crypto.randomBytes(3).toString("hex")}`;
        const doc = { jpeg, staffId, date, kind, createdAt: stamp(), createdMs: now() };
        if (kind === "punch") doc.expireMs = now() + PHOTO_DAYS * 864e5;       // cleanup() removes it then
        await C("staff_geo_photos").doc(id).set(doc);
        return id;
    }
    const publicPunch = (p) => ({ type: p.type, atMs: p.atMs, inside: p.inside, distM: p.distM, accM: p.accM, lat: p.lat, lng: p.lng, note: p.note || "", face: p.face || null, photoId: p.photoId || null, outside: !!p.outside });

    // ---------------- staff ----------------
    async function status(who) {
        const d = who.doc, depts = deptsOf(d), center = centerOf(d);
        const [cfg, brs, face, day] = await Promise.all([config(), branches(), C("staff_geo_faces").doc(who.staffId).get(), C("staff_geo_attendance").doc(`${todayIST(now())}_${who.staffId}`).get()]);
        const set = settingFor(cfg, who.staffId, depts);
        const { branch, geo } = branchGeo(brs, center);
        const punches = day.exists ? (day.data().punches || []).map(publicPunch) : [];
        return ok({
            name: nameOf(d), center, branchName: branch ? clean(branch.name) : center, depts, mode: set.mode, face: set.face,
            geo: (set.mode === "campus" || set.mode === "both") ? geo : null,
            faceStatus: face.exists ? face.data().status : "none",
            date: todayIST(now()), punches, serverMs: now()
        });
    }

    async function registerFace(who, b) {
        if (b.consent !== true) return fail("Please tick the consent box first.");
        if (!goodDescriptor(b.descriptor)) return fail("The face was not read. Try again in good light.");
        if (b.blink !== true) return fail("Please blink when asked, so we know it is a real face.");
        const jpeg = checkJpeg(b.photo); if (!jpeg) return fail("The photo was not taken. Try again.");
        const ref = C("staff_geo_faces").doc(who.staffId), old = await ref.get();
        if (old.exists && old.data().status === "approved") return fail("Your face is already registered. Ask the admin to reset it if you need a new one.");
        if (old.exists && old.data().photoId) { try { await C("staff_geo_photos").doc(old.data().photoId).delete(); } catch (e) { } }
        const photoId = await savePhoto(jpeg, who.staffId, todayIST(now()), "face");
        await ref.set({ descriptor: b.descriptor.map(v => Math.round(v * 1e6) / 1e6), status: "pending", photoId, consentAt: stamp(), registeredAt: stamp(), registeredMs: now(), name: nameOf(who.doc), center: centerOf(who.doc) });
        return ok({ faceStatus: "pending" });
    }

    async function punch(who, b) {
        const type = ["in", "out", "visit"].includes(b.type) ? b.type : null;
        if (!type) return fail("Unknown action.");
        const d = who.doc, depts = deptsOf(d), center = centerOf(d), date = todayIST(now());
        const [cfg, brs] = await Promise.all([config(), branches()]);
        const set = settingFor(cfg, who.staffId, depts);
        if (set.mode === "off") return fail("Geo attendance is not on for you. Ask the admin.");
        const lat = num(b.lat), lng = num(b.lng), acc = num(b.acc);
        if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || !(acc >= 0)) return fail("Your location was not read. Turn on location and try again.");
        if (acc > 500) return fail(`Your location is not exact yet (± ${Math.round(acc)} m). Go near a window or outside and try again.`);
        if (type === "visit" && set.mode === "campus") return fail("Visits are only for field staff.");

        const ref = C("staff_geo_attendance").doc(`${date}_${who.staffId}`);
        const day = await ref.get();
        const rec = day.exists ? day.data() : { date, staffId: who.staffId, punches: [], attempts: [] };
        const punches = rec.punches || [];
        const last = punches[punches.length - 1];
        const lastInOut = [...punches].reverse().find(p => p.type !== "visit");
        const isIn = lastInOut && lastInOut.type === "in";
        if (type === "in" && isIn) return fail("You are already checked in. Check out first.");
        if ((type === "out" || type === "visit") && !isIn) return fail("Check in first.");
        if (last && now() - last.atMs < MIN_GAP_MS) return fail("Please wait a minute between two markings.");

        // place
        const { geo } = branchGeo(brs, center);
        let inside = null, distM = null;
        if (geo) { distM = Math.round(distanceM(geo, { lat, lng })); inside = distM <= geo.radiusM + Math.min(acc, GPS_SLACK_MAX); }
        const attempt = (why) => { const a = (rec.attempts || []).slice(-19); a.push({ type, atMs: now(), why, lat, lng, accM: Math.round(acc), distM }); return a; };
        if (set.mode === "campus") {
            if (!geo) return fail("Your branch location is not set yet. Ask the admin (Manage Branches → location).");
            if (!inside) {
                await ref.set({ ...rec, name: nameOf(d), center, dept: depts.join(", "), mode: set.mode, attempts: attempt("outside"), updatedAt: stamp() });
                return fail(`You are ${distM} m from the branch (allowed ${geo.radiusM} m). Marking works only inside the branch.`, 400, { distM });
            }
        }
        // face
        let face = null, photoId = null;
        if (set.face) {
            const f = await C("staff_geo_faces").doc(who.staffId).get();
            if (!f.exists) return fail("Register your face first.", 400, { needFace: true });
            // a registered face counts only after the admin has checked its photo (someone else could have registered)
            if (f.data().status !== "approved") return fail("Your face waits for the admin's approval. You can mark attendance once it is approved.", 403, { facePending: true });
            if (!goodDescriptor(b.descriptor)) return fail("The face was not read. Try again in good light.");
            if (b.blink !== true) return fail("Please blink when asked.");
            const jpeg = checkJpeg(b.photo); if (!jpeg) return fail("The photo was not taken. Try again.");
            const dist = faceDistance(f.data().descriptor, b.descriptor);
            const match = dist <= FACE_MATCH;
            if (!match) {
                await ref.set({ ...rec, name: nameOf(d), center, dept: depts.join(", "), mode: set.mode, attempts: attempt("face"), updatedAt: stamp() });
                return fail("The face does not match your registered face. Try again facing the camera in good light.");
            }
            photoId = await savePhoto(jpeg, who.staffId, date, "punch");
            face = { dist: Math.round(dist * 1000) / 1000, approved: f.data().status === "approved" };
        }
        const p = { type, atMs: now(), lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, accM: Math.round(acc), inside, distM, outside: set.mode === "both" && inside === false,      // field staff are meant to be out: not flagged
            note: clean(b.note, 200), face, photoId, app: b.app === true, ua: clean(b.ua, 160) };
        punches.push(p);
        const ins = punches.filter(x => x.type === "in"), outs = punches.filter(x => x.type === "out");
        await ref.set({
            ...rec, punches, name: nameOf(d), center, dept: depts.join(", "), mode: set.mode, faceOn: set.face,
            firstInMs: ins.length ? ins[0].atMs : null, lastOutMs: outs.length ? outs[outs.length - 1].atMs : null,
            outsideCount: punches.filter(x => x.outside).length, updatedAt: stamp()
        });
        return ok({ punch: publicPunch(p), punches: punches.map(publicPunch) });
    }

    // ---------------- admin ----------------
    async function staffList(who) {
        const s = await C("staff_applications").where("status", "==", "approved").get();
        const out = [];
        s.forEach(x => { const d = x.data(), center = centerOf(d); if (mayBranch(who, center)) out.push({ id: x.id, name: nameOf(d), center, depts: deptsOf(d) }); });
        return out.sort((a, b) => a.name.localeCompare(b.name));
    }
    async function adminConfig(who) {
        const [cfg, staff, brs, faces] = await Promise.all([config(), staffList(who), branches(), C("staff_geo_faces").get()]);
        const fs = {}; faces.forEach(f => { fs[f.id] = { status: f.data().status, photoId: f.data().photoId || null, registeredMs: f.data().registeredMs || null }; });
        staff.forEach(s => { s.face = fs[s.id] || null; s.setting = settingFor(cfg, s.id, s.depts); });
        return ok({
            departments: cfg.departments || {}, overrides: cfg.staff || {}, staff,
            branches: brs.filter(b => mayBranch(who, b.code || b.name)).map(b => ({ code: U(b.code || b.name), name: clean(b.name), geo: branchGeo([b], b.code || b.name).geo }))
        });
    }
    async function saveConfig(who, b) {
        const D = {}, S = {};
        Object.entries(b.departments || {}).slice(0, 300).forEach(([k, v]) => {
            const key = U(k).slice(0, 80); if (!key || !v || !MODES.includes(v.mode)) return;
            D[key] = { mode: v.mode, face: v.face === true };
        });
        const cur = await config();
        // a sub admin changes only staff of their own branches
        const mine = who.branches.includes("ALL") ? null : new Set((await staffList(who)).map(s => s.id));
        const keep = {}; Object.entries(cur.staff || {}).forEach(([id, v]) => { if (mine && !mine.has(id)) keep[id] = v; });
        Object.entries(b.staff || {}).slice(0, 2000).forEach(([id, v]) => {
            const sid = clean(id, 128); if (!sid || !v || (mine && !mine.has(sid))) return;
            const o = {};
            if (MODES.includes(v.mode)) o.mode = v.mode;
            if (typeof v.face === "boolean") o.face = v.face;
            if (Object.keys(o).length) S[sid] = o;
        });
        await C("staff_geo_config").doc("settings").set({ departments: who.branches.includes("ALL") ? D : (cur.departments || {}), staff: { ...keep, ...S }, updatedAt: stamp(), updatedBy: who.uid });
        return ok({ saved: true, departmentsSaved: who.branches.includes("ALL") });
    }
    async function report(who, b) {
        const from = validDate(b.from) ? b.from : todayIST(now()), to = validDate(b.to) ? b.to : from;
        if (from > to) return fail("From is after To.");
        if ((Date.parse(to) - Date.parse(from)) / 864e5 > 31) return fail("Choose at most 31 days.");
        const center = U(b.center);
        if (center && !mayBranch(who, center)) return fail("Not your branch.", 403);
        const s = await C("staff_geo_attendance").where("date", ">=", from).where("date", "<=", to).get();
        const rows = [];
        s.forEach(x => {
            const d = x.data();
            if (center ? U(d.center) !== center : !mayBranch(who, d.center)) return;
            rows.push({ date: d.date, staffId: d.staffId, name: d.name, dept: d.dept, center: d.center, mode: d.mode, faceOn: !!d.faceOn, punches: (d.punches || []).map(publicPunch), attempts: (d.attempts || []).map(a => ({ type: a.type, atMs: a.atMs, why: a.why, distM: a.distM, accM: a.accM, lat: a.lat, lng: a.lng })) });
        });
        rows.sort((a, c) => a.date.localeCompare(c.date) || String(a.name).localeCompare(String(c.name)));
        return ok({ from, to, rows });
    }
    async function photo(who, b) {
        const id = clean(b.id, 200); if (!id) return fail("No photo.");
        const p = await C("staff_geo_photos").doc(id).get();
        if (!p.exists) return fail(`The photo is no longer kept (photos are deleted after ${PHOTO_DAYS} days).`, 404);
        const st = await C("staff_applications").doc(p.data().staffId).get();
        if (st.exists && !mayBranch(who, centerOf(st.data()))) return fail("Not your branch.", 403);
        return ok({ jpeg: p.data().jpeg });
    }
    async function faceAction(who, b, approve) {
        const sid = clean(b.staffId, 128);
        const st = await C("staff_applications").doc(sid).get();
        if (!st.exists) return fail("Staff not found.");
        if (!mayBranch(who, centerOf(st.data()))) return fail("Not your branch.", 403);
        const ref = C("staff_geo_faces").doc(sid), f = await ref.get();
        if (!f.exists) return fail("No face registered.");
        if (approve) { await ref.set({ status: "approved", approvedAt: stamp(), approvedBy: who.uid }, { merge: true }); return ok({ faceStatus: "approved" }); }
        if (f.data().photoId) { try { await C("staff_geo_photos").doc(f.data().photoId).delete(); } catch (e) { } }
        await ref.delete();
        return ok({ faceStatus: "none" });
    }

    async function handle(tok, body) {
        try {
            const b = body || {}, who = await caller(tok);
            if (!who) return fail("Please sign in again.", 401);
            const a = String(b.action || "");
            if (who.kind === "staff") {
                if (a === "status") return await status(who);
                if (a === "registerFace") return await registerFace(who, b);
                if (a === "punch") return await punch(who, b);
                return fail("Not allowed.", 403);
            }
            if (a === "config") return await adminConfig(who);
            if (a === "saveConfig") return await saveConfig(who, b);
            if (a === "report") return await report(who, b);
            if (a === "photo") return await photo(who, b);
            if (a === "faceApprove") return await faceAction(who, b, true);
            if (a === "faceReset") return await faceAction(who, b, false);
            return fail("Unknown action.");
        } catch (e) {
            console.error("[staff-geo]", e);
            return fail("Something went wrong. Please try again.", 500);
        }
    }

    // punch photos older than PHOTO_DAYS days (registered face photos stay until the face is reset)
    async function cleanup() {
        let removed = 0;
        for (let round = 0; round < 20; round++) {
            const s = await C("staff_geo_photos").where("expireMs", "<", now()).limit(300).get();
            if (s.empty) break;
            const batch = db.batch(); s.forEach(d => batch.delete(d.ref)); await batch.commit();
            removed += s.size;
            if (s.size < 300) break;
        }
        return removed;
    }

    return { handle, cleanup };
}

module.exports = { createStaffGeo, settingFor, distanceM, faceDistance, deptsOf, centerOf, MODES, FACE_MATCH, PHOTO_DAYS };
