// ============================================================================
// ROSTER CACHE  (Firebase cost fix)
// ----------------------------------------------------------------------------
// WHY: several admin pages (attendance, evaluator, seating, duty) read the WHOLE
// students collection — one read per student (~2,800) — every time they are opened.
// That makes the Firestore bill rise with every page visit (hundreds of thousands
// of reads a day). This keeps a small, SHARDED copy of each branch's roster so those
// pages can read ~8 small documents instead of ~2,800. That is a 99%+ cut and a
// predictable bill.
//
// HOW IT STAYS CORRECT: a trigger fires on ANY write to a students collection — an
// admission, an edit, or a write from any background process alike — and updates just
// that student's entry in its shard, within a second or two. So the cache follows the
// real records automatically; no page or other process has to call it.
//
// SAFETY: this ONLY reads students and writes the separate roster_cache collections.
// It NEVER writes to the students collection, so it cannot loop and cannot affect any
// other process that reads or writes students. It is a read-cost optimisation only and
// changes nothing that users see. The pages are switched over to read it in a later,
// separate change (with a fallback to the old full read), so merging this alone is safe.
// ============================================================================

const SHARDS = 8;                         // roster is spread over this many cache docs
// branches: "" = Ghumarwin (students / roster_cache), "dharamshala_" = Dharamshala
const BRANCHES = ["", "dharamshala_"];

// stable hash of a student id -> which shard it lives in (an id always maps to the same shard)
function shardOf(id) {
    let h = 5381;
    const s = String(id);
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h % SHARDS;
}

// Cache-format version. A page will only trust the cache once EVERY shard has been fully
// rebuilt in this format (see rebuildAll). Bump this if the stored shape ever changes, and
// pages fall back to the live read until the next rebuild stamps the new version.
const FORMAT = 2;

// Store the full student record, minus any unexpectedly large field (e.g. a base64 photo),
// so the cache is an exact drop-in for a live students read — the roster pages use many
// fields (admNo, fMobile/mMobile, transferDate, seatId, optSubEffectiveDate, ...), so a
// hand-picked subset would silently drop some. Staff can already read the students
// collection directly under the existing rules, so this copies nothing they can't see.
const MAX_FIELD_BYTES = 8000;
function slim(data) {
    const out = {};
    for (const k of Object.keys(data || {})) {
        const v = data[k];
        if (v === undefined) continue;
        try { if (JSON.stringify(v).length > MAX_FIELD_BYTES) continue; } catch (e) { continue; }
        out[k] = v;
    }
    return out;
}

function createRosterCache({ admin }) {
    const db = admin.firestore();
    const FV = admin.firestore.FieldValue;
    const cacheColl = (prefix) => `${prefix}roster_cache`;

    // one student changed -> update (or remove) its entry in its shard.
    // [id] is written as a MAP KEY (not a field path), so any id is safe.
    async function onWrite(prefix, event) {
        const id = event.params.id;
        const after = event.data && event.data.after;
        const exists = after && after.exists;
        const data = exists ? after.data() : null;
        const ref = db.collection(cacheColl(prefix)).doc("shard_" + shardOf(id));
        // PENDING admissions are left out of the roster (the same filter the pages use).
        if (!exists || data.admissionStatus === "PENDING") {
            await ref.set({ s: { [id]: FV.delete() }, _updatedAt: Date.now() }, { merge: true });
            return;
        }
        await ref.set({ s: { [id]: slim(data) }, _updatedAt: Date.now() }, { merge: true });
    }

    // full rebuild from the students collection (initial fill, or to self-heal any drift).
    // Reads every student once (a one-off cost); the triggers keep it fresh the rest of the time.
    async function rebuildAll() {
        const counts = {};
        for (const prefix of BRANCHES) {
            const snap = await db.collection(`${prefix}students`).where("admissionStatus", "!=", "PENDING").get();
            const shards = Array.from({ length: SHARDS }, () => ({}));
            snap.forEach((d) => { shards[shardOf(d.id)][d.id] = slim(d.data()); });
            const batch = db.batch();
            const at = Date.now();
            for (let i = 0; i < SHARDS; i++) {
                batch.set(db.collection(cacheColl(prefix)).doc("shard_" + i), {
                    s: shards[i], _v: FORMAT, _updatedAt: at, _rebuiltAt: at, _count: Object.keys(shards[i]).length
                });
            }
            await batch.commit();
            counts[prefix || "ghumarwin"] = snap.size;
        }
        return counts;
    }

    // owner-only HTTP wrapper around rebuildAll (for an on-demand fill if ever needed)
    async function rebuild(idToken) {
        let claims;
        try { claims = await admin.auth().verifyIdToken(String(idToken || "")); }
        catch (e) { return { status: 401, json: { ok: false, message: "Please log in again." } }; }
        if (!claims || claims.firebase.sign_in_provider !== "password") {
            return { status: 403, json: { ok: false, message: "Owner only." } };
        }
        const ownerDoc = await db.collection("owners").doc(claims.uid).get();
        if (!ownerDoc.exists) return { status: 403, json: { ok: false, message: "Owner only." } };
        const counts = await rebuildAll();
        return { status: 200, json: { ok: true, counts } };
    }

    return { onWrite, rebuild, rebuildAll, SHARDS, BRANCHES };
}

module.exports = { createRosterCache };
