// =====================================================================================
// TEACHER MATCH — which timetable slots belong to the logged-in teacher.
// A slot is matched by the teacher's EMAIL (saved on every slot by the timetable editor),
// so a later change in the spelling of a name (or a stray space) never hides a class.
// Only a slot with no email falls back to the name (ignoring spaces and capitals).
//
//   MinervaTeacher.me(activeStaff)                -> { email, name }
//   MinervaTeacher.isMine(slot, me)               -> true / false
//   await MinervaTeacher.mySlots(timetableColl, me) -> Firestore docs of my slots
//       one query by email; the name query runs only if the email query finds nothing
// =====================================================================================
(function (global) {
    "use strict";
    const normName = (x) => String(x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const normEmail = (x) => String(x || "").trim().toLowerCase();

    function me(staff) {
        staff = staff || {};
        const name = staff.name && staff.name !== "undefined" ? staff.name : "";
        return { email: normEmail(staff.email), rawEmail: String(staff.email || "").trim(), name: normName(name) };
    }

    function isMine(slot, who) {
        if (!slot || !who) return false;
        const e = normEmail(slot.teacherEmail);
        if (e && who.email) return e === who.email;
        if (!who.name) return false;
        return normName(slot.teacherName) === who.name || normName(slot.teacher) === who.name;
    }

    // name spellings to try when a slot has no email: as saved, trimmed, with a stray space
    function nameVariants(raw) {
        const t = String(raw || "").trim();
        return [...new Set([String(raw || ""), t, t + " ", " " + t].filter(Boolean))];
    }

    async function mySlots(coll, who, rawName) {
        let docs = [];
        if (who && who.email) {
            const emails = [...new Set([who.email, who.rawEmail].filter(Boolean))];
            const snap = await coll.where("teacherEmail", "in", emails).get();
            docs = snap.docs;
        }
        if (!docs.length && rawName) {
            const snap = await coll.where("teacherName", "in", nameVariants(rawName)).get();
            docs = snap.docs.filter(d => isMine(d.data(), who));
        }
        return docs;
    }

    // ---- current names (display): email -> the staff list's current spelling ----
    const live = new Map();
    function staffName(st) {
        const det = (st && st.details) || {};
        const key = Object.keys(det).find(k => k.toLowerCase() === "full name") || Object.keys(det).find(k => k.toLowerCase().includes("name"));
        return String((key && det[key]) || st.name || "").replace(/\s+/g, " ").trim();
    }
    function setStaff(list) {
        (list || []).forEach(st => { const e = normEmail(st && st.email), n = staffName(st); if (e && n) live.set(e, n); });
    }
    // loads the approved staff list (device cache: 1 small read unless the staff list changed)
    let loading = null;
    function loadNames(db) {
        if (!loading) loading = (global.MinervaStaffCache && db
            ? global.MinervaStaffCache.getApproved(db.collection("staff_applications")).then(snap => setStaff(snap.docs.map(d => d.data())))
            : Promise.resolve()).catch(() => {});
        return loading;
    }
    // the name to show for a slot (or for an email + saved name)
    function nameOf(slotOrEmail, savedName) {
        const slot = (slotOrEmail && typeof slotOrEmail === "object") ? slotOrEmail : { teacherEmail: slotOrEmail, teacherName: savedName };
        const n = live.get(normEmail(slot.teacherEmail));
        return n || String(slot.teacherName || slot.teacher || savedName || "").replace(/\s+/g, " ").trim();
    }

    // show current names on a list of slots (in place); a slot without a teacher is left as it is
    function liveSlots(slots) {
        (slots || []).forEach(sl => {
            if (!sl || typeof sl !== "object") return;
            const cur = sl.teacher || sl.teacherName;
            if (!cur || String(cur).toUpperCase() === "NONE") return;
            const n = nameOf(sl);
            if (n) { sl.teacher = n; sl.teacherName = n; }
        });
        return slots;
    }

    global.MinervaTeacher = { me, isMine, mySlots, nameVariants, normName, normEmail, setStaff, loadNames, nameOf, liveSlots };
})(typeof window !== "undefined" ? window : globalThis);
