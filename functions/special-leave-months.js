// special-leave-months.js — one summary document per month of the ACTIVE school duties / authorised leaves.
//
// The attendance page needs every duty / leave of the whole session (ledgers, past registers, audits). They are
// stored one document per student per day in <prefix>special_leaves, so each page visit read ~730 documents.
// This keeps a copy in <prefix>special_leaves_months/<YYYY-MM> = { items: { <leave id>: <leave>, ... } }, so the
// page reads ~6 documents instead. <prefix>special_leaves_months/__status = { ready: true } says the copy is
// complete; without it (or for a branch/session with no trigger here) the page reads special_leaves itself.
//
//   onWrite(db, prefix, id, beforeDate, afterDate)   a leave changed: copy its CURRENT state into its month(s)
//   rebuild(db, prefix)                              builds every month again from special_leaves, marks ready
//   PREFIXES                                         the branch/session data prefixes that have a trigger
"use strict";
const admin = require("firebase-admin");

const PREFIXES = ["", "dharamshala_"];
const SRC = (p) => p + "special_leaves";
const DST = (p) => p + "special_leaves_months";
const monthOf = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) ? String(d).slice(0, 7) : null);
const isActive = (x) => !!x && x.status === "ACTIVE" && !!monthOf(x.date);
const MAX_BYTES = 900000;     // a month document must stay under Firestore's 1 MB

// a leave was created / changed / deleted. Reads its current state (not the event's copy), so events that arrive
// late or out of order still leave the right result.
async function onWrite(db, prefix, id, beforeDate, afterDate) {
    const months = [...new Set([monthOf(beforeDate), monthOf(afterDate)].filter(Boolean))];
    if (!months.length) return;
    const cur = await db.collection(SRC(prefix)).doc(id).get();
    const data = cur.exists ? cur.data() : null;
    const keepIn = isActive(data) ? monthOf(data.date) : null;
    for (const m of months) {
        const ref = db.collection(DST(prefix)).doc(m);
        if (m === keepIn) await ref.set({ items: { [id]: data }, updatedAt: Date.now() }, { merge: true });
        else await ref.set({ items: { [id]: admin.firestore.FieldValue.delete() }, updatedAt: Date.now() }, { merge: true });
    }
}

// one month from scratch, in a transaction so a leave saved at the same moment is not lost
async function rebuildMonth(db, prefix, m) {
    const ref = db.collection(DST(prefix)).doc(m);
    const q = db.collection(SRC(prefix)).where("date", ">=", m + "-01").where("date", "<=", m + "-31");
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(q);
        const items = {};
        snap.docs.forEach((d) => { const x = d.data(); if (isActive(x) && monthOf(x.date) === m) items[d.id] = x; });
        const doc = { items, updatedAt: Date.now(), builtAt: Date.now() };
        if (Buffer.byteLength(JSON.stringify(doc)) > MAX_BYTES) { tx.set(ref, { tooBig: true, items: {}, updatedAt: Date.now() }); return -1; }
        tx.set(ref, doc);
        return Object.keys(items).length;
    });
}

async function rebuild(db, prefix) {
    const [src, dst] = await Promise.all([
        db.collection(SRC(prefix)).where("status", "==", "ACTIVE").get(),
        db.collection(DST(prefix)).get()
    ]);
    const months = new Set();
    src.docs.forEach((d) => { const m = monthOf(d.data().date); if (m) months.add(m); });
    dst.docs.forEach((d) => { if (/^\d{4}-\d{2}$/.test(d.id)) months.add(d.id); });   // months that may now be empty
    const counts = {};
    for (const m of [...months].sort()) counts[m] = await rebuildMonth(db, prefix, m);
    await db.collection(DST(prefix)).doc("__status").set({ ready: true, builtAt: Date.now(), months: counts });
    return counts;
}

// the hourly check: build when there is no complete copy yet, or once a day as a safety net
async function ensure(db, prefix, now) {
    const st = await db.collection(DST(prefix)).doc("__status").get();
    const s = st.exists ? st.data() : {};
    if (s.ready && now - (+s.builtAt || 0) < 24 * 3600 * 1000) return null;
    return rebuild(db, prefix);
}

module.exports = { PREFIXES, onWrite, rebuild, rebuildMonth, ensure, monthOf, isActive };
