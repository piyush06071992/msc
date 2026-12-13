// =====================================================================================
// ACTIVITY LOG: who changed marks, answer keys or attendance, and when.
//
// Firestore triggers (with the sign-in of whoever made the change, read on the server, so a page
// cannot fake it) write one entry per change to `activity_log`. Only owners / sub admins can read
// it (firestore.rules); nobody can write it from a page. admin-activity-log.html shows it.
//
// Entry: { at, kind, coll, docId, action: create|update|delete, who: {uid, name, email, role},
//          ctx: {...short facts: groupId, rollNo, className, month...},
//          changes: [{ f: "records.2026-12-13.<id>", from, to }], more: n (changes not listed) }
// =====================================================================================
"use strict";

const MAX_CHANGES = 200, MAX_VAL = 120, MAX_DEPTH = 4;
// saved on every write: not a real change
const NOISE = /^(updatedAt|lastUpdated|lastModified|modifiedAt|timestamp|syncedAt|clientAt|_[a-zA-Z]+)$/;

function short(v) {
    if (v === undefined) return null;
    if (v && typeof v.toMillis === "function") return v.toMillis();
    if (v === null || typeof v === "number" || typeof v === "boolean") return v;
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length > MAX_VAL ? s.slice(0, MAX_VAL - 1) + "…" : s;
}
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v) && typeof v.toMillis !== "function";
const same = (a, b) => {
    if (a === b) return true;
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
};

// field-by-field difference (maps opened up to MAX_DEPTH levels, lists compared item by item)
function diff(before, after) {
    const out = [];
    let more = 0;
    const push = (f, a, b) => { if (out.length < MAX_CHANGES) out.push({ f, from: short(a), to: short(b) }); else more++; };
    const walk = (a, b, path, depth) => {
        if (same(a, b)) return;
        const last = path.split(".").pop();
        if (path && NOISE.test(last)) return;
        if (depth < MAX_DEPTH && (isObj(a) || a === undefined) && (isObj(b) || b === undefined) && (isObj(a) || isObj(b))) {
            const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
            [...keys].sort().forEach(k => walk((a || {})[k], (b || {})[k], path ? `${path}.${k}` : k, depth + 1));
            return;
        }
        if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.length <= 400) {
            a.forEach((x, i) => { if (!same(x, b[i])) push(`${path}[${i + 1}]`, x, b[i]); });
            return;
        }
        push(path, a, b);
    };
    walk(before || {}, after || {}, "", 0);
    return { changes: out, more };
}

// short facts that say WHICH record this is (shown on the log line)
const CTX_FIELDS = ["groupId", "rollNo", "studentName", "name", "className", "section", "subject", "date", "month", "examTitle", "series", "center"];
function ctxOf(doc) {
    const c = {};
    if (!doc) return c;
    CTX_FIELDS.forEach(k => { if (doc[k] != null && typeof doc[k] !== "object" && String(doc[k]).trim()) c[k] = short(doc[k]); });
    return c;
}

function createActivityLog({ admin, now = () => Date.now() }) {
    const db = admin.firestore();
    const people = new Map();   // uid -> who (kept while the server instance is warm)

    async function whoIs(authType, authId) {
        if (authType !== "app_user" || !authId) {
            const role = authType === "admin" || authType === "system" ? "server" : (authType || "unknown");
            return { uid: authId || "", name: role === "server" ? "Server (automatic)" : "Unknown", email: "", role };
        }
        if (people.has(authId)) return people.get(authId);
        let who = { uid: authId, name: "", email: "", role: "unknown" };
        try {
            const [o, s] = await Promise.all([db.collection("owners").doc(authId).get(), db.collection("sub_admins").doc(authId).get()]);
            if (o.exists) who = { uid: authId, name: String(o.get("name") || ""), email: String(o.get("email") || ""), role: "owner" };
            else if (s.exists) who = { uid: authId, name: String(s.get("name") || ""), email: String(s.get("email") || ""), role: "subadmin" };
            else {
                const u = await admin.auth().getUser(authId);
                const cl = u.customClaims || {};
                who.email = u.email || "";
                if (cl.staff && cl.staffId) {
                    who.role = "staff";
                    const sd = await db.collection("staff_applications").doc(String(cl.staffId)).get();
                    if (sd.exists) {
                        const d = sd.data() || {}, det = d.details || {};
                        const nk = Object.keys(det).find(k => /name/i.test(k) && !/father|mother|guardian/i.test(k));
                        who.name = String(d.name || (nk ? det[nk] : "") || "");   // name and email only: nothing else is copied
                        who.email = String(d.email || who.email || "");
                    }
                } else if (cl.student) { who.role = "student"; who.name = `Student ${cl.sid || ""}`.trim(); }
                else if (u.email) who.role = "admin";
            }
        } catch (e) { console.warn("[activity-log] who", authId, e.message); }
        if (!who.name) who.name = who.email || authId;
        people.set(authId, who);
        return who;
    }

    // one trigger event -> one log entry (or nothing when nothing real changed)
    async function record(kind, event) {
        const b = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null;
        const a = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
        const action = !b ? "create" : !a ? "delete" : "update";
        const { changes, more } = action === "update" ? diff(b, a) : { changes: [], more: 0 };
        if (action === "update" && !changes.length && !more) return null;   // only timestamps moved
        const coll = event.document ? String(event.document).split("/")[0] : "";
        const docId = event.document ? String(event.document).split("/").slice(1).join("/") : "";
        const entry = {
            at: now(), kind, coll, docId, action,
            who: await whoIs(event.authType, event.authId),
            ctx: ctxOf(a || b),
            changes, more,
        };
        // a created / deleted record: list its main fields once (not the whole record)
        if (action !== "update") entry.changes = diff(action === "create" ? {} : b, action === "create" ? a : {}).changes.slice(0, 30);
        await db.collection("activity_log").add(entry);
        return entry;
    }

    return { record, whoIs };
}

module.exports = { createActivityLog, diff, ctxOf };
