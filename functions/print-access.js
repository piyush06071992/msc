// Room print (compileSingleRoomOnDemand) is only for our own exam people:
//   • owner / active sub admin (password login), or
//   • a staff login (exam teachers open the seating plan through their delegated access).
// Students, phone sign-ins and anyone without a login get nothing: the packages hold the question papers.
//
// Old print packages (print_packages/<center>/<date>/...) are deleted 3 days after their exam date,
// so a link that was copied somewhere stops working. Runs from the print function itself,
// at most every 6 hours (no scheduler service needed).
"use strict";
const { isActiveAdmin } = require("./admin-access");

const KEEP_DAYS_AFTER_EXAM = 3;
const EVERY_MS = 6 * 3600 * 1000;

// -> { uid, kind: 'admin' | 'staff' } or null
async function printCaller(admin, req) {
    const tok = String((req.get && req.get("Authorization")) || "").replace(/^Bearer\s+/i, "").trim();
    if (!tok) return null;
    let d;
    try { d = await admin.auth().verifyIdToken(tok); } catch (e) { return null; }
    if (d.student === true) return null;
    if (d.staff === true) return { uid: d.uid, kind: "staff" };
    const provider = d.firebase && d.firebase.sign_in_provider;
    if (provider === "password" && await isActiveAdmin(admin, d.uid)) return { uid: d.uid, kind: "admin" };
    return null;
}

function isoDay(ms) { return new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10); }   // India date

async function cleanOldPrintPackages(admin, now = Date.now()) {
    const marker = admin.firestore().collection("system_metadata").doc("print_package_cleanup");
    const m = await marker.get();
    if (m.exists && now - (m.data().lastRun || 0) < EVERY_MS) return { skipped: true };
    await marker.set({ lastRun: now }, { merge: true });
    const lastKeep = isoDay(now - KEEP_DAYS_AFTER_EXAM * 86400000);   // exam dates before this are removed
    const [files] = await admin.storage().bucket().getFiles({ prefix: "print_packages/" });
    let deleted = 0;
    for (const f of files) {
        const date = (f.name.split("/")[2] || "");                     // print_packages/<center>/<date>/<file>
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date < lastKeep) { await f.delete().catch(() => { }); deleted++; }
    }
    await marker.set({ lastRun: now, lastDeleted: deleted, lastChecked: files.length }, { merge: true });
    return { deleted, checked: files.length };
}

module.exports = { printCaller, cleanOldPrintPackages, KEEP_DAYS_AFTER_EXAM, isoDay };
