// =====================================================================================
// EXAM DATES INDEX — one small document listing every exam date of the branch, so date lists
// (Manage Uploads, Seating Plan, exam list "Next") cost 1 read instead of reading exam records.
//   exam_meta/dates  (branch collection)  { dates: { 'YYYY-MM-DD': { types: [..], modes: [..], n } }, builtAt, updatedAt }
// Admin-exam updates the dates it changes (sync); if the document is missing it is built once
// from all exam records (admin / exam editors only). Needs page globals: db, getCollection.
// =====================================================================================
(function () {
    const ref = () => getCollection('exam_meta').doc('dates');
    let cache = null;

    function entryOf(docs) {
        const types = new Set(), modes = new Set(); let n = 0;
        docs.forEach(d => {
            if (d.type) types.add(d.type);
            modes.add(d.mode || 'Offline');
            if (d.targets && d.targets.length) d.targets.forEach(t => t.sections.forEach(sec => { n += ((typeof sec === 'object' && sec.subjects) ? sec.subjects : (t.subjects || [])).length; }));
            else n += (d.subjects || []).length;
        });
        return { types: [...types].sort(), modes: [...modes].sort(), n };
    }

    async function rebuildAll() {
        const snap = await getCollection('exam_schedules').get();
        const by = {};
        snap.forEach(doc => { const d = doc.data(); if (d.date) (by[d.date] = by[d.date] || []).push(d); });
        const dates = {}; Object.keys(by).forEach(k => { dates[k] = entryOf(by[k]); });
        await ref().set({ dates, builtAt: Date.now(), updatedAt: Date.now() });
        cache = dates;
        return dates;
    }

    // dates -> { date: {types, modes, n} }; builds the index the first time if allowed
    async function get(opts) {
        if (cache && !(opts && opts.fresh)) return cache;
        const d = await ref().get();
        if (d.exists && d.data().dates) { cache = d.data().dates; return cache; }
        if (opts && opts.canBuild) return rebuildAll();
        return null;
    }

    // after exams of these dates were saved / removed / moved
    async function sync(dates) {
        const list = [...new Set((dates || []).filter(Boolean))];
        if (!list.length) return;
        try {
            const cur = await ref().get();
            if (!cur.exists) { await rebuildAll(); return; }
            const patch = {};
            for (const date of list) {
                const snap = await getCollection('exam_schedules').where('date', '==', date).get();
                patch[date] = snap.empty ? firebase.firestore.FieldValue.delete() : entryOf(snap.docs.map(x => x.data()));
            }
            await ref().set({ dates: patch, updatedAt: Date.now() }, { merge: true });
            cache = null;
        } catch (e) { console.warn('Exam dates index not updated', e); }
    }

    const todayISO = () => { const t = new Date(); return new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    // sorted helpers: upcoming (today first, ascending) and past (latest first)
    function split(dates) {
        const t = todayISO(), all = Object.keys(dates || {}).sort();
        return { today: t, upcoming: all.filter(d => d >= t), past: all.filter(d => d < t).reverse() };
    }
    const pretty = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

    window.ExamIndex = { get, sync, rebuildAll, split, pretty, todayISO };
})();
