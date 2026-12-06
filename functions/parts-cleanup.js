// Storage of the teachers' paper parts (paper_parts, question_papers/PARTS/...).
//
//   prunePart:     when a teacher uploads a new version, only the latest file and the one before it are kept;
//                  older versions' files are deleted (their history lines stay, marked "file removed").
//   cleanOldParts: 30 days after the exam the teachers' upload files are deleted, and so are the per-subject
//                  "as in the paper" files. The joined paper, its print file and the answer key are kept.
//                  Runs when a part is saved, at most every 12 hours (no extra scheduler service needed).
const KEEP_VERSIONS = 2;
const KEEP_DAYS = 30;
const EVERY_MS = 12 * 3600 * 1000;

const istDate = (ms) => new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

// a file is still needed when another part uses it (a part copied to a new paper group after re-clubbing)
async function usedElsewhere(fs, path, selfId) {
    const snap = await fs.collection("paper_parts").where("storagePath", "==", path).get();
    return snap.docs.some((d) => d.id !== selfId);
}

async function prunePart(admin, id, data) {
    const fs = admin.firestore(), bucket = admin.storage().bucket();
    const hist = Array.isArray(data.history) ? data.history : [];
    const versions = [...new Set(hist.filter((h) => h && h.version && h.storagePath).map((h) => h.version))].sort((a, b) => b - a);
    const keep = new Set(versions.slice(0, KEEP_VERSIONS));
    let changed = false;
    const out = [];
    for (const h of hist) {
        if (h && h.version && h.storagePath && !keep.has(h.version) && h.storagePath !== data.storagePath) {
            if (!(await usedElsewhere(fs, h.storagePath, id))) await bucket.file(h.storagePath).delete().catch(() => {});
            out.push({ ...h, storagePath: "", pruned: true });
            changed = true;
        } else out.push(h);
    }
    if (changed) await fs.collection("paper_parts").doc(id).set({ history: out, prunedAt: Date.now() }, { merge: true });
    return changed;
}

async function cleanOldParts(admin, now = Date.now()) {
    const fs = admin.firestore(), bucket = admin.storage().bucket();
    const marker = fs.collection("system_metadata").doc("paper_parts_cleanup");
    const m = await marker.get();
    if (m.exists && now - (m.data().lastRun || 0) < EVERY_MS) return { skipped: true };
    await marker.set({ lastRun: now }, { merge: true });
    const cutoff = istDate(now - KEEP_DAYS * 86400000);          // exams before this date
    let files = 0, parts = 0, builds = 0;

    const old = await fs.collection("paper_parts").where("date", "<", cutoff).get();
    for (const d of old.docs) {
        const x = d.data();
        if (x.filesDeletedAt) continue;
        const paths = new Set([x.storagePath, ...(x.history || []).map((h) => h && h.storagePath)].filter(Boolean));
        for (const p of paths) { await bucket.file(p).delete().catch(() => {}); files++; }
        await d.ref.set({ filesDeletedAt: now, url: "" }, { merge: true });
        parts++;
    }
    const oldBuilds = await fs.collection("paper_builds").where("date", "<", cutoff).get();
    for (const d of oldBuilds.docs) {
        const b = d.data();
        if (b.partFilesDeletedAt || !(b.order || []).some((o) => o.partPath)) continue;
        for (const o of b.order) if (o.partPath) { await bucket.file(o.partPath).delete().catch(() => {}); files++; }
        await d.ref.set({ order: b.order.map(({ partUrl, partPath, ...o }) => o), partFilesDeletedAt: now }, { merge: true });
        builds++;
    }
    await marker.set({ lastRun: now, cutoff, lastFiles: files, lastParts: parts, lastBuilds: builds }, { merge: true });
    return { cutoff, files, parts, builds };
}

module.exports = { prunePart, cleanOldParts, KEEP_VERSIONS, KEEP_DAYS };
