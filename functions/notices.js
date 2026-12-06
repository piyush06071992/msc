// Notice Board (admin-meetings.html → collection "notices")
//
//   cleanNotices: a notice is deleted one week after its expiry date (deleteAfter), with its files
//                 (Storage notices/<id>/) and its "seen" answers. A meeting with minutes or action items
//                 keeps its text: files and answers removed, it no longer reaches anyone (keys emptied),
//                 and the admin finds it under "Minutes archive".
//                 Runs when a notice or an answer is saved, at most every 6 hours (no scheduler needed).
//   pushUrgent:   a notice saved as URGENT sends a phone alert to the staff and students it reaches.
const EVERY_MS = 6 * 3600 * 1000;

const up = (x) => String(x == null ? "" : x).toUpperCase().trim();
const code = (x) => up(x).replace(/[^A-Z0-9_]/g, "_");
const low = (x) => String(x == null ? "" : x).toLowerCase().trim();

async function cleanNotices(admin, now = Date.now()) {
    const fs = admin.firestore();
    const marker = fs.collection("system_metadata").doc("notices_cleanup");
    const m = await marker.get();
    if (m.exists && now - (m.data().lastRun || 0) < EVERY_MS) return { skipped: true };
    await marker.set({ lastRun: now }, { merge: true });
    const bucket = admin.storage().bucket();
    const snap = await fs.collection("notices").where("deleteAfter", "<", now).limit(200).get();
    let deleted = 0, archived = 0;
    for (const d of snap.docs) {
        const n = d.data();
        const [files] = await bucket.getFiles({ prefix: `notices/${d.id}/` }).catch(() => [[]]);
        for (const f of files) await f.delete().catch(() => {});
        const acks = await d.ref.collection("acks").get();
        for (let i = 0; i < acks.docs.length; i += 400) {
            const b = fs.batch(); acks.docs.slice(i, i + 400).forEach((a) => b.delete(a.ref)); await b.commit();
        }
        const keepText = n.kind === "MEETING" && (String(n.minutes || "").trim() || (n.actions || []).length);
        if (keepText) { await d.ref.update({ archived: true, keys: [], attachments: [], deleteAfter: null, archivedAt: now }); archived++; }
        else { await d.ref.delete(); deleted++; }
    }
    return { deleted, archived };
}

// the same receiver keys as notices.js (staffKeys / studentKeys)
function staffKeysOf(s, branches) {
    const det = s.details || {};
    const find = (re) => { const k = Object.keys(det).find((k) => re.test(k.toLowerCase())); return k ? det[k] : ""; };
    const center = find(/cent|branch/) || s.center || "";
    const depts = String(find(/department|subject/) || s.dept || "General").split(",").map(up).filter(Boolean);
    const brs = center ? [code(center)] : branches;
    const k = ["ST|P|" + low(s.email)];
    brs.forEach((b) => { k.push("ST|ALL|" + b); depts.forEach((d) => k.push("ST|D|" + b + "|" + d)); });
    return k;
}
// same tolerant class / section form as notices.js
const nCls = (x) => { const v = up(x).replace(/[^A-Z0-9]/g, "").replace(/^CLASS/, ""); const m = v.match(/^(\d+)(TH|ST|ND|RD)?$/); return m ? m[1] : v; };
const nSec = (x) => up(x).replace(/[^A-Z0-9]/g, "");
function studentKeysOf(s, branch) {
    const k = ["SU|ALL|" + branch];
    const add = (cl, se) => {
        if (!cl) return;
        k.push("SU|C|" + branch + "|" + up(cl), "SU|c|" + branch + "|" + nCls(cl));
        if (se) k.push("SU|S|" + branch + "|" + up(cl) + "|" + up(se), "SU|s|" + branch + "|" + nCls(cl) + "|" + nSec(se));
    };
    add(s.className, s.section);
    (s.additionalSections || []).forEach((x) => { if (typeof x === "string") { const p = x.split("|"); add(p.length > 1 ? p[0] : s.className, p.length > 1 ? p[1] : x); } });
    return k;
}

async function pushUrgent(admin, id, n) {
    const fs = admin.firestore(), keys = new Set(n.keys || []);
    if (!keys.size) return { sent: 0 };
    const branches = ((n.audience || {}).branches || []).map(code);
    const staffTokens = new Set(), studentTokens = new Set();
    const owner = new Map();   // token -> the record it is saved on (dead tokens are removed after sending)
    const tokensOf = (s) => (Array.isArray(s.fcmTokens) ? s.fcmTokens : []).concat(s.fcmToken ? [s.fcmToken] : []).filter(Boolean);
    if ([...keys].some((k) => k.startsWith("ST|"))) {
        const staff = await fs.collection("staff_applications").where("status", "==", "approved").get();
        staff.forEach((d) => {
            const s = d.data();
            if (!staffKeysOf(s, branches).some((k) => keys.has(k))) return;
            tokensOf(s).forEach((t) => { staffTokens.add(t); owner.set(t, { ref: d.ref, single: s.fcmToken === t }); });
        });
    }
    // students: the page saved each branch's students collection of this session (studentColls, same order as branches)
    const colls = Array.isArray(n.studentColls) ? n.studentColls : [];
    for (let i = 0; i < colls.length; i++) {
        if (!/^[a-z0-9_]*students$/.test(colls[i])) continue;
        const branch = branches[i] || "";
        const snap = await fs.collection(colls[i]).select("className", "section", "additionalSections", "fcmToken", "fcmTokens").get();
        snap.forEach((d) => { const s = d.data(); if (studentKeysOf(s, branch).some((k) => keys.has(k))) tokensOf(s).forEach((t) => { studentTokens.add(t); owner.set(t, { ref: d.ref, single: s.fcmToken === t }); }); });
    }
    const when = n.kind === "MEETING" ? `Meeting ${n.date || ""} ${n.startTime || ""}`.trim() : "Notice";
    const send = async (tokens, link) => {
        const list = [...tokens];
        for (let i = 0; i < list.length; i += 500) {
            const part = list.slice(i, i + 500);
            const res = await admin.messaging().sendEachForMulticast({
                notification: { title: "🚨 " + String(n.title || "Urgent notice").slice(0, 80), body: (when + " · " + String(n.body || "").slice(0, 120)).trim() },
                webpush: { headers: { Urgency: "high" }, notification: { requireInteraction: true }, fcmOptions: { link } },
                tokens: part
            }).catch((e) => { console.error("[notices] push", e.message); return null; });
            // phones that uninstalled / cleared the browser: take their address off the record
            if (res) res.responses.forEach((r, j) => {
                const c = r.error && r.error.code;
                if (c === "messaging/registration-token-not-registered" || c === "messaging/invalid-registration-token") {
                    const o = owner.get(part[j]), F = admin.firestore.FieldValue;
                    if (o) o.ref.update(Object.assign({ fcmTokens: F.arrayRemove(part[j]) }, o.single ? { fcmToken: F.delete() } : {})).catch(() => { });
                }
            });
        }
        return list.length;
    };
    const a = await send(staffTokens, "https://minervaacademy.web.app/teacher-portal.html#notices");
    const b = await send(studentTokens, "https://minervaacademy.web.app/student-portal.html");
    return { sent: a + b };
}

module.exports = { cleanNotices, pushUrgent, staffKeysOf, studentKeysOf };
