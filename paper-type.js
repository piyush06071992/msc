// Paper type: OMR (objective: answer key + OMR sheet) or WRITTEN (subjective: no key, no OMR, marks typed in the Evaluator).
// One rule for every page and the server:
//   0. a paper whose exam type is a pattern in 📐 Exam Patterns (optional papers too): the pattern's Paper style
//   1. the paper's own setting (admin_paper_groups.paperType = 'OBJECTIVE' | 'SUBJECTIVE', Exam Mapping → Paper settings)
//   2. else the admin's default for its exam type (exam_settings/paper_types.byType, e.g. { UT: 'SUBJECTIVE', OT: 'OBJECTIVE' })
//      — for an exam type that is a pattern in 📐 Exam Patterns (NEET, JEE Mains …): the pattern's Paper style
//        (Objective / Mixed → OMR, Subjective → written); it wins over the saved default
//   3. else OMR (nothing set: as before)
// Nothing here is fixed per exam type: the admin sets the defaults in admin-exam → Settings → ✍️ OMR or written.
(function (g) {
    'use strict';
    const U = (x) => String(x || '').trim().toUpperCase();
    const TYPES = ['OBJECTIVE', 'SUBJECTIVE'];
    const clean = (map) => { const o = {}; Object.keys(map || {}).forEach(k => { const t = U(map[k]); if (U(k) && TYPES.includes(t)) o[U(k)] = t; }); return o; };

    // byType: the saved defaults; examType: 'UT' / 'OT' / … (paper group examType or exam_schedules type)
    function ofType(examType, byType) { return clean(byType)[U(examType)] || 'OBJECTIVE'; }
    // g: a paper group (or anything with paperType / examType)
    function of(grp, byType) {
        const pt = fromPat[U(grp && (grp.examType || grp.type))];
        if (pt) return pt;                // NEET / JEE Mains / Subjective Test …: the exam pattern decides (also optional papers; no per-paper switch)
        const own = U(grp && grp.paperType);
        if (TYPES.includes(own)) return own;
        return ofType(grp && (grp.examType || grp.type), byType);
    }
    const written = (grp, byType) => of(grp, byType) === 'SUBJECTIVE';
    // where the answer came from, in words (for badges / tool tips)
    function why(grp, byType) {
        const pt = fromPat[U(grp && (grp.examType || grp.type))];
        if (pt) return `${U(grp.examType || grp.type)} pattern`;
        const own = U(grp && grp.paperType);
        if (TYPES.includes(own)) return 'set on this paper';
        const t = U(grp && (grp.examType || grp.type));
        return t && fromPat[t] ? `${t} pattern` : t && clean(byType)[t] ? `default for ${t} exams` : 'no setting: OMR';
    }

    // ---------- browser: read / save the defaults ----------
    let cache = null, fromPat = {}, merged = null, pats = {};
    const DOC = () => g.firebase.firestore().collection('exam_settings').doc('paper_types');
    // saved defaults + the exam patterns' styles (the patterns win)
    async function load(force) {
        if (merged && !force) return merged;
        try { const d = await DOC().get(); cache = clean(d.exists ? d.data().byType : {}); } catch (e) { console.warn('paper types not read', e); cache = cache || {}; }
        try {
            const d = await g.firebase.firestore().collection('exam_settings').doc('exam_patterns').get(), f = {};
            Object.values((d.exists && d.data().patterns) || {}).forEach(x => { if (x && !x.archived && x.name) f[U(x.name)] = U(x.style) === 'SUBJECTIVE' ? 'SUBJECTIVE' : 'OBJECTIVE'; });
            fromPat = f; pats = {};
            Object.values((d.exists && d.data().patterns) || {}).forEach(x => { if (x && !x.archived && x.name) pats[U(x.name)] = x; });
        } catch (e) { console.warn('exam patterns not read', e); }
        merged = { ...cache, ...fromPat };
        g.__paperTypes = merged;
        return merged;
    }
    async function save(byType, who) {
        const m = clean(byType);
        Object.keys(fromPat).forEach(k => { delete m[k]; });       // set by the exam pattern, not saved here
        await DOC().set({ byType: m, updatedAt: Date.now(), updatedBy: who || '' });
        cache = m; merged = { ...m, ...fromPat }; g.__paperTypes = merged;
        return merged;
    }
    const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    // settings window. opts: { canEdit, who, types: [exam types seen on recent papers], onSave }
    async function openSettings(opts) {
        opts = opts || {};
        const cur = await load(true);
        const list = [...new Set([...(opts.types || []).map(U), ...Object.keys(cur)].filter(Boolean))].sort();
        const old = document.getElementById('pt-modal'); if (old) old.remove();
        const m = document.createElement('div'); m.id = 'pt-modal';
        m.className = 'fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[500] flex items-center justify-center p-4';
        const row = (t) => fromPat[t] ? `<div class="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100">
            <b class="text-sm font-black text-slate-800">${esc(t)}</b>
            <span class="text-[11px] font-black text-indigo-700">${fromPat[t] === 'SUBJECTIVE' ? '✍️ Written' : '⭕ OMR'} · from 📐 Exam Patterns</span></div>`
            : `<div class="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100" data-t="${esc(t)}">
            <b class="text-sm font-black text-slate-800">${esc(t)}</b>
            <select class="pt-sel p-2 border-2 border-slate-200 rounded-xl text-xs font-black" ${opts.canEdit ? '' : 'disabled'}>
              <option value="OBJECTIVE" ${cur[t] !== 'SUBJECTIVE' ? 'selected' : ''}>⭕ OMR (answer key + OMR sheet)</option>
              <option value="SUBJECTIVE" ${cur[t] === 'SUBJECTIVE' ? 'selected' : ''}>✍️ Written (no key, no OMR)</option></select></div>`;
        m.innerHTML = `<div class="bg-white w-full max-w-md rounded-3xl shadow-2xl p-5 space-y-3 max-h-[92vh] overflow-y-auto">
            <div class="flex items-start justify-between gap-2"><div><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600">All exams · all branches</div>
              <h3 class="text-lg font-black text-slate-900">✍️ OMR or written</h3></div>
              <button type="button" id="pt-x" class="w-9 h-9 rounded-xl bg-slate-100 font-black">✕</button></div>
            <p class="text-[11px] font-bold text-slate-500">The default for every paper of an exam type. Written papers need no answer key and get no OMR sheet; marks are typed in the Evaluator. One paper can be different: Exam Mapping → ⚙️ Paper settings.</p>
            <div id="pt-rows">${list.map(row).join('') || '<p class="text-xs font-bold text-slate-400">No exam types yet.</p>'}</div>
            ${opts.canEdit ? `<div class="flex gap-2"><input id="pt-new" placeholder="Another exam type, e.g. TERMINAL" class="flex-1 p-2 border-2 border-slate-200 rounded-xl text-xs font-bold uppercase">
              <button type="button" id="pt-add" class="px-3 rounded-xl bg-slate-800 text-white text-xs font-black">+ Add</button></div>
            <button type="button" id="pt-save" class="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black uppercase tracking-widest text-sm">💾 Save</button>` : ''}</div>`;
        document.body.appendChild(m);
        m.querySelector('#pt-x').onclick = () => m.remove();
        if (!opts.canEdit) return;
        m.querySelector('#pt-add').onclick = () => {
            const t = U(m.querySelector('#pt-new').value).replace(/[^A-Z0-9_ -]/g, '');
            if (!t || m.querySelector(`[data-t="${t}"]`)) return;
            const box = m.querySelector('#pt-rows'); if (!box.querySelector('[data-t]')) box.innerHTML = '';
            box.insertAdjacentHTML('beforeend', row(t)); m.querySelector('#pt-new').value = '';
        };
        m.querySelector('#pt-save').onclick = async () => {
            const map = {}; m.querySelectorAll('[data-t]').forEach(r => { map[r.dataset.t] = r.querySelector('.pt-sel').value; });
            try { await save(map, opts.who); m.remove(); if (opts.onSave) opts.onSave(map); }
            catch (e) { alert('Could not save: ' + e.message); }
        };
    }

    // one subject's maximum marks from its exam pattern (questions × marks of each section); 0 when the
    // pattern does not list it (then it is typed in the Evaluator as before)
    const same = (a, b) => { a = U(a).replace(/[^A-Z0-9]/g, ''); b = U(b).replace(/[^A-Z0-9]/g, ''); return !!a && (a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4))); };
    function maxOf(grp, subject) {
        const p = pats[U(grp && (grp.examType || grp.type))]; if (!p) return 0;
        const s = (p.subjects || []).find(x => x && same(x.name, subject)); if (!s) return 0;
        return (s.sections || []).reduce((t, y) => t + (Number(y && y.count) || 0) * Math.abs(Number(y && y.marks && y.marks.correct) || 0), 0);
    }
    const api = { of, ofType, written, why, load, save, openSettings, clean, maxOf };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else g.MinervaPaperType = api;
})(typeof window !== 'undefined' ? window : globalThis);
