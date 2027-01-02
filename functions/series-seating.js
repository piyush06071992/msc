// series-seating.js — every student's SERIES (A B C D) comes from the SEATING PLAN, never from printing.
//
//   The series of a seat is worked out exactly like the room print does it (seat order, one A-B-C-D round per paper in
//   the room, only the series uploaded for that paper), and saved BESIDE the seating (exam_series_seats/{date_CENTER_room}
//   { date, center, room, seats { studentId: letter }, source: 'seating' }); the seating documents are never touched.
//   Printing (any number of times) only reads it. OMR checking uses it when a student leaves the series box blank.
//
//   Automatic: a change of the seating, of a question paper or of a paper group of a date works the series out again
//   (debounced: many writes in a row = one run, series_jobs/{CENTER_date}). Only one paper series uploaded = everyone A:
//   nothing saved.
//   Frozen at the lock: the same lock as teacher uploads (exam_settings/paper_parts lockWorkingDays, Sundays + staff-off
//   holidays of school_holidays are not working days). From the day after the last open day, every saved letter stays
//   as it is: a seat change, an upload or a NEW PROGRAM RULE never changes it (28 Dec 2026: a rule change re-lettered
//   a room after its PDF was made). A student newly seated in a room only gets a letter of their own (the others keep
//   theirs). A change that would need other letters is not made: it is listed (series_state.lockedSkip) for the seating
//   page. Only the admin's "Open for changes" (exam_settings/seating_unlock_<CENTER>_<date>, until) lets it work them
//   out again, and the change (how many students, which rooms) is kept in series_state_<CENTER>_<date>.
//   Seats themselves can still be moved after the lock (admin's choice, Dec 2026); a moved student keeps their letter.
//   Dates already written (results may be saved) are never worked out again once locked.
const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const iso = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
// today in India (the institute's day)
const todayIst = (now) => iso(new Date((now || Date.now()) + 5.5 * 3600e3));
const roomDocId = (date, center, room) => `${date}_${String(center).toUpperCase()}_${String(room)}`.replace(/[^a-zA-Z0-9_\-]/g, "_").substring(0, 140);
const stateId = (date, center) => ("series_state_" + norm(center) + "_" + date).replace(/[^a-zA-Z0-9_\-]/g, "_");
const unlockId = (date, center) => ("seating_unlock_" + String(center || "").trim().toUpperCase() + "_" + date)     // = paper-parts.js unlockDocId.replace(/[^a-zA-Z0-9_\-]/g, "_");

function isWorkingDay(dIso, hol, skipSundays) {
    const d = new Date(dIso + "T00:00:00Z");
    if (skipSundays && d.getUTCDay() === 0) return false;
    return !hol.some((h) => dIso >= h.startDate && dIso <= (h.endDate || h.startDate));
}
// the last day before the lock (same rule as paper-parts.js lockDateSync)
function lastOpenDay(examIso, days, hol, skipSundays) {
    const d = new Date(examIso + "T00:00:00Z");
    let left = days;
    if (left <= 0) return iso(d);                 // 0 days: open until the exam day itself
    for (let guard = 0; guard < 120 && left > 0; guard++) {
        d.setUTCDate(d.getUTCDate() - 1);
        if (isWorkingDay(iso(d), hol, skipSundays)) left--;
    }
    return iso(d);
}

function createSeriesSeating({ admin, compile, now }) {
    const fs = () => admin.firestore();
    const clock = now || (() => Date.now());

    async function lockState(date, center) {
        const [setDoc, holSnap, unDoc] = await Promise.all([
            fs().collection("exam_settings").doc("paper_parts").get().catch(() => null),
            fs().collection("school_holidays").get().catch(() => ({ docs: [] })),
            fs().collection("exam_settings").doc(unlockId(date, center)).get().catch(() => null)
        ]);
        const s = { lockWorkingDays: 3, skipSundays: true, ...((setDoc && setDoc.exists && setDoc.data()) || {}) };
        const hol = holSnap.docs.map((d) => d.data()).filter((h) => (h.status || "ACTIVE") === "ACTIVE" && (h.staffStatus || "OFF") === "OFF" && h.isFullDay !== false && h.startDate);
        const lastDay = lastOpenDay(date, Math.max(0, parseInt(s.lockWorkingDays, 10) || 0), hol, s.skipSundays !== false);
        const un = unDoc && unDoc.exists ? unDoc.data() : null;
        const openUntil = un && un.until > clock() ? un.until : 0;
        const pastLock = todayIst(clock()) > lastDay;
        // seats stay movable after lastDay (admin's choice, Dec 2026), but the SERIES are locked from then on, unless opened
        return { lastDay, pastLock, locked: pastLock && !openUntil, openUntil };
    }

    // every room of the date with its seats (the same reading as the Manage Uploads counter)
    async function roomsOf(center, date) {
        const all = {};
        const snap = await fs().collection("exam_seating_rooms").where("date", "==", date).where("center", "==", center).get();
        snap.docs.forEach((d) => Object.assign(all, d.data().allocations || {}));
        if (!Object.keys(all).length) {
            const old = await fs().collection("exam_seating_allocations").doc(`${center}_${date}`).get().catch(() => null);
            if (old && old.exists) { const a = old.data().allocations; Object.assign(all, typeof a === "string" ? JSON.parse(a) : (a || {})); }
        }
        const byRoom = {};
        Object.keys(all).forEach((k) => { const m = /^(.*)-R\d+-S\d+$/i.exec(k); if (!m || !all[k] || !all[k].className) return; (byRoom[m[1]] = byRoom[m[1]] || {})[k] = all[k]; });
        return byRoom;
    }

    // works the series of a date + centre out again and saves them (not for a locked date, nor once the exam day is over)
    async function recompute(center, date, why) {
        center = String(center || "").toUpperCase();
        if (!center || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return { skipped: "bad date" };
        const lock = await lockState(date, center);
        const stRef = fs().collection("exam_settings").doc(stateId(date, center));
        const [stDoc, oldSnap] = await Promise.all([stRef.get(), fs().collection("exam_series_seats").where("date", "==", date).get()]);
        const oldDocs = oldSnap.docs.filter((d) => norm(d.data().center) === norm(center));
        if (date < todayIst(clock())) return { skipped: "exam over", lock };     // old dates: what was given stays (results)
        // locked, and the date already has its series: keep every saved letter, only give newly seated students one
        if (lock.locked && (stDoc.exists || oldDocs.length)) return keepLocked(center, date, lock, stRef, oldDocs, why);
        const prefix = center === "DHARAMSHALA" ? "dharamshala_" : "";
        const [qp, pg] = await Promise.all([
            fs().collection(`${prefix}question_papers`).where("date", "==", date).get(),
            fs().collection("admin_paper_groups").where("date", "==", date).get().catch(() => ({ docs: [] }))
        ]);
        const byRoom = await roomsOf(center, date);
        const fresh = {};                                       // room -> { studentId: letter }
        for (const room of Object.keys(byRoom)) {
            const r = await compile(center, date, room, byRoom[room], "qp", undefined, { mode: "counts", seriesOnly: true, fresh: true, pre: { qp, pg } });
            const ser = (r && r.series) || {};
            if (Object.values(ser).some((x) => x !== "A")) fresh[room] = ser;     // everyone A: nothing to save
        }
        // what changed (by student, any room)
        const before = {}, after = {};
        oldDocs.forEach((d) => Object.assign(before, d.data().seats || {}));
        Object.values(fresh).forEach((s) => Object.assign(after, s));
        const changedRooms = new Set();
        let changed = 0;
        new Set([...Object.keys(before), ...Object.keys(after)]).forEach((id) => {
            if ((before[id] || "A") === (after[id] || "A")) return;
            changed++;
            Object.keys(fresh).forEach((room) => { if (fresh[room][id]) changedRooms.add(room); });
            oldDocs.forEach((d) => { if ((d.data().seats || {})[id]) changedRooms.add(d.data().room || ""); });
        });
        // save: one doc per room (replaced), rooms no longer needing one removed; unchanged docs not written again
        const keep = new Set();
        const batch = fs().batch();
        let writes = 0;
        for (const room of Object.keys(fresh)) {
            const id = roomDocId(date, center, room);
            keep.add(id);
            const old = oldDocs.find((d) => d.id === id);
            const same = old && old.data().source === "seating" && JSON.stringify(Object.entries(old.data().seats || {}).sort()) === JSON.stringify(Object.entries(fresh[room]).sort());
            if (!same) { batch.set(fs().collection("exam_series_seats").doc(id), { date, center, room, seats: fresh[room], source: "seating", updatedAt: clock() }); writes++; }
        }
        oldDocs.filter((d) => !keep.has(d.id)).forEach((d) => { batch.delete(d.ref); writes++; });
        const state = { date, center, computedAt: clock(), why: String(why || ""), rooms: Object.keys(fresh).length, students: Object.keys(after).length, lastDay: lock.lastDay };
        if (changed && lock.pastLock) state.lastChange = { at: clock(), students: changed, rooms: [...changedRooms].filter(Boolean).sort(), afterLock: lock.pastLock };
        batch.set(stRef, state, { merge: true });
        await batch.commit();
        return { ok: true, writes, changed, rooms: state.rooms, lock };
    }

    // LOCKED date: the saved letters never change. The rooms are worked out with the saved letters kept (the room print
    // reads them the same way); a student who has no letter yet (newly seated) gets the one worked out now. A room that
    // has no saved letters (everyone Series A when it locked) gets the letters the print gives it now (the print never
    // stopped for it). A saved letter that is no longer an uploaded series of the room: nothing is changed and the rooms
    // are listed for the admin.
    async function keepLocked(center, date, lock, stRef, oldDocs, why) {
        const prefix = center === "DHARAMSHALA" ? "dharamshala_" : "";
        const [qp, pg] = await Promise.all([
            fs().collection(`${prefix}question_papers`).where("date", "==", date).get(),
            fs().collection("admin_paper_groups").where("date", "==", date).get().catch(() => ({ docs: [] }))
        ]);
        const byRoom = await roomsOf(center, date);
        const batch = fs().batch();
        let writes = 0, added = 0;
        const skipRooms = new Set(), addRooms = new Set();
        for (const room of Object.keys(byRoom)) {
            const id = roomDocId(date, center, room);
            const old = oldDocs.find((d) => d.id === id);
            const r = await compile(center, date, room, byRoom[room], "qp", undefined, { mode: "counts", seriesOnly: true, pre: { qp, pg } });
            const now = (r && r.series) || {};
            if (!old) {
                // no letters saved for this room at the lock (everyone A then). The question-paper print does NOT stop
                // here: it works each seat's letter out from the seat order (the same compile, same fixed room start),
                // so papers may already be printed with B / C / D (Jan 2027, Dharamshala LH-2). Save exactly those
                // letters, so the screen, the OMR sheets and OMR checking use what the papers carry. The saved letters of
                // every other room are read by compile and never changed.
                if (Object.values(now).some((x) => x !== "A")) {
                    batch.set(fs().collection("exam_series_seats").doc(id), { date, center, room, seats: now, source: "seating", updatedAt: clock(), addedAfterLock: clock() });
                    writes++; added += Object.keys(now).length; addRooms.add(room);
                }
                continue;
            }
            const seats = { ...(old.data().seats || {}) }, add = {};
            Object.keys(now).forEach((stuId) => {
                if (seats[stuId]) { if (seats[stuId] !== now[stuId]) skipRooms.add(room); return; }   // kept; differs = not an uploaded series any more
                add[stuId] = now[stuId];
            });
            if (Object.keys(add).length) {
                batch.set(old.ref, { seats: add, updatedAt: clock(), addedAfterLock: clock() }, { merge: true });
                writes++; added += Object.keys(add).length; addRooms.add(room);
            }
        }
        const state = { date, center, computedAt: clock(), why: String(why || "") + " (locked: letters kept)", lastDay: lock.lastDay,
            lockedSkip: skipRooms.size ? { at: clock(), rooms: [...skipRooms].sort() } : null };
        if (added) state.lockedAdded = { at: clock(), students: added, rooms: [...addRooms].sort() };
        batch.set(stRef, state, { merge: true });
        await batch.commit();
        return { ok: true, locked: true, writes, added, changed: 0, skippedRooms: [...skipRooms], lock };
    }

    // many writes in a row (a seating save writes every room, a paper build every section) = one run
    async function debounced(center, date, why, waitMs) {
        const id = `${norm(center)}_${date}`.replace(/[^a-zA-Z0-9_\-]/g, "_");
        const ref = fs().collection("series_jobs").doc(id);
        const mine = `${clock()}_${Math.random().toString(36).slice(2, 8)}`;
        await ref.set({ token: mine, center: String(center).toUpperCase(), date, at: clock() });
        await new Promise((r) => setTimeout(r, waitMs === undefined ? 20000 : waitMs));
        const cur = await ref.get();
        if (!cur.exists || cur.data().token !== mine) return { skipped: "newer run" };
        return recompute(center, date, why);
    }

    // a question paper / paper group of a date changed: every centre seated that day (DHARAMSHALA has its own papers)
    async function centresOf(date, onlyDharamshala) {
        const snap = await fs().collection("exam_seating_rooms").where("date", "==", date).get();
        const set = new Set(snap.docs.map((d) => String(d.data().center || "").toUpperCase()).filter(Boolean));
        return [...set].filter((c) => onlyDharamshala === undefined || (c === "DHARAMSHALA") === onlyDharamshala);
    }

    return { lockState, recompute, keepLocked, debounced, centresOf, roomDocId, stateId, todayIst };
}

module.exports = { createSeriesSeating, lastOpenDay, todayIst };
