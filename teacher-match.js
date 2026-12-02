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

    global.MinervaTeacher = { me, isMine, mySlots, nameVariants, normName, normEmail };
})(typeof window !== "undefined" ? window : globalThis);
