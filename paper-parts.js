// paper-parts.js — shared rules of the "parts" paper workflow (admin-exam, teacher-exam, admin-seating-plan).
//
//   Each subject teacher uploads his own part (website PDF + answer key page); the portal joins the parts
//   of a paper group in the admin's subject order. This file holds the settings the pages share:
//
//   • pattern of a subject combination (class + subjects): subject order, questions per subject
//     → start number of each subject, marks per question, duration.  Saved once in `paper_patterns`
//     and used again for every later exam with the same class + subjects.
//   • lock period: uploads close N working days before the exam (Sundays and staff-off holidays of
//     the main branch's `school_holidays` are not working days). Saved in `exam_settings/paper_parts`.
(function (g) {
    const DB = () => (typeof db !== 'undefined' ? db : g.firebase.firestore());
    const norm = (s) => String(s || '').trim().toUpperCase();
    const keyPart = (s) => norm(s).replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');

    // ---------- pattern of a subject combination ----------
    function patternKey(className, subjects) {
        return (keyPart(className) || 'ANY') + '__' + [...new Set((subjects || []).map(keyPart).filter(Boolean))].sort().join('_');
    }
    // the saved pattern for this class + subjects; else the newest one with the same subjects (another class)
    async function loadPattern(className, subjects) {
        const id = patternKey(className, subjects);
        try {
            const d = await DB().collection('paper_patterns').doc(id).get();
            if (d.exists) return { id, ...d.data(), exact: true };
            const subjKey = id.split('__')[1];
            const sn = await DB().collection('paper_patterns').where('subjectsKey', '==', subjKey).get();
            const best = sn.docs.map(x => x.data()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
            if (best) return { ...best, id, className, exact: false };
        } catch (e) { console.warn('pattern', e); }
        return null;
    }
    // order + counts → start numbers: [{ subject, count, start, end }]
    function withStarts(order, counts) {
        let n = 1;
        return (order || []).map(s => {
            const count = Math.max(0, parseInt((counts || {})[s], 10) || 0);
            const row = { subject: s, count, start: n, end: count ? n + count - 1 : n - 1 };
            n += count;
            return row;
        });
    }
    async function savePattern(className, subjects, p) {
        const id = patternKey(className, subjects);
        const data = {
            className: norm(className), subjects: [...new Set(subjects.map(norm))].sort(),
            subjectsKey: id.split('__')[1],
            order: p.order.map(norm), counts: p.counts || {},
            marksPerQ: Number(p.marksPerQ) || 0, negPerQ: Number(p.negPerQ) || 0, duration: Number(p.duration) || 0,
            updatedAt: Date.now(), updatedBy: p.by || ''
        };
        await DB().collection('paper_patterns').doc(id).set(data);
        return { id, ...data };
    }
    // a short text: "PHYSICS 1–45 · CHEMISTRY 46–90"
    function patternText(p) {
        if (!p || !p.order) return '';
        return withStarts(p.order, p.counts).map(r => `${r.subject} ${r.count ? r.start + '–' + r.end : '?'}`).join(' · ');
    }

    // ---------- lock period ----------
    let settingsCache = null;
    async function getSettings() {
        if (settingsCache) return settingsCache;
        try { const d = await DB().collection('exam_settings').doc('paper_parts').get(); settingsCache = d.exists ? d.data() : {}; }
        catch (e) { settingsCache = {}; }
        settingsCache = { lockWorkingDays: 3, skipSundays: true, ...settingsCache };
        return settingsCache;
    }
    async function saveSettings(s) {
        const data = { lockWorkingDays: Math.max(0, parseInt(s.lockWorkingDays, 10) || 0), skipSundays: s.skipSundays !== false, updatedAt: Date.now() };
        await DB().collection('exam_settings').doc('paper_parts').set(data, { merge: true });
        settingsCache = null;
        return data;
    }
    let holidayCache = null;
    async function holidays() {
        if (holidayCache) return holidayCache;
        try {
            const sn = await DB().collection('school_holidays').get();     // main branch calendar
            holidayCache = sn.docs.map(d => d.data()).filter(h => (h.status || 'ACTIVE') === 'ACTIVE' && (h.staffStatus || 'OFF') === 'OFF' && h.isFullDay !== false && h.startDate);
        } catch (e) { holidayCache = []; }
        return holidayCache;
    }
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    function isWorkingDay(dIso, hol, skipSundays) {
        const d = new Date(dIso + 'T00:00:00');
        if (skipSundays && d.getDay() === 0) return false;
        return !hol.some(h => dIso >= h.startDate && dIso <= (h.endDate || h.startDate));
    }
    // the last day teachers can upload: the Nth working day before the exam (uploads close at its end)
    function lockDateSync(examDateIso, days, hol, skipSundays) {
        const d = new Date(examDateIso + 'T00:00:00');
        let left = days;
        if (left <= 0) { d.setDate(d.getDate() - 1); return iso(d); }
        for (let guard = 0; guard < 120 && left > 0; guard++) {
            d.setDate(d.getDate() - 1);
            if (isWorkingDay(iso(d), hol, skipSundays)) left--;
        }
        return iso(d);
    }
    async function lockInfo(examDateIso) {
        const [s, hol] = await Promise.all([getSettings(), holidays()]);
        const last = lockDateSync(examDateIso, s.lockWorkingDays, hol, s.skipSundays);
        const today = iso(new Date());
        // working days left for uploading (today counts)
        let left = 0;
        for (let d = new Date(today + 'T00:00:00'), guard = 0; iso(d) <= last && guard < 120; d.setDate(d.getDate() + 1), guard++) if (isWorkingDay(iso(d), hol, s.skipSundays)) left++;
        return { lastDay: last, locked: today > last, daysLeft: left, settings: s };
    }

    g.MinervaParts = { patternKey, loadPattern, savePattern, withStarts, patternText, getSettings, saveSettings, holidays, lockDateSync, lockInfo, isWorkingDay };
})(window);
