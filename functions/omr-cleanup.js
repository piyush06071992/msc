// Sheet pictures saved by OMR Checking (omr_scans/...) are kept 7 days, then deleted.
// Runs when OMR Checking saves a room (a write to omr_checkers), at most every 6 hours,
// so no extra scheduler service is needed.
const KEEP_DAYS = 7;
const EVERY_MS = 6 * 3600 * 1000;

async function cleanOldScans(admin, now = Date.now()) {
    const marker = admin.firestore().collection("system_metadata").doc("omr_scan_cleanup");
    const m = await marker.get();
    if (m.exists && now - (m.data().lastRun || 0) < EVERY_MS) return { skipped: true };
    await marker.set({ lastRun: now }, { merge: true });
    const bucket = admin.storage().bucket();
    const [files] = await bucket.getFiles({ prefix: "omr_scans/" });
    const limit = now - KEEP_DAYS * 86400000;
    let deleted = 0;
    for (const f of files) {
        const t = Date.parse((f.metadata && f.metadata.timeCreated) || "");
        if (t && t < limit) { await f.delete().catch(() => {}); deleted++; }
    }
    await marker.set({ lastRun: now, lastDeleted: deleted, lastChecked: files.length }, { merge: true });
    return { deleted, checked: files.length };
}

module.exports = { cleanOldScans, KEEP_DAYS };
