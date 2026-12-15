// paper-publish.js — one live paper and one answer key per paper group.
//
// Paper: a new upload (admin per section, admin bulk, coordinator) retires the older uploads of the same
//        sections + series that it replaces, so room printing only ever finds one paper.
// Key:   the master key is exam_answer_keys/{paperGroupId}. Every upload's answer_keys/{uploadKey} doc is a
//        copy of it (OMR sheets keep pointing at the upload key). Readers lay the master over the copy,
//        and a new upload gets the master copied in, so the key is never typed twice.
(function () {
    const N = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const U = (x) => String(x || '').toUpperCase().trim();
    let prefixFn = null;          // a page can set its own (admin-exam: the selected session of its branch)
    const prefixOf = (b) => prefixFn ? prefixFn(b) : ((window.ExamCtx && ExamCtx.prefixOf) ? ExamCtx.prefixOf(b) : '');
    const uploadKey = (qpPath, omrPath) => btoa(encodeURIComponent((qpPath || 'NO_QP') + '|||' + (omrPath || 'NO_OMR'))).replace(/=/g, '');
    const KEY_FIELDS = ['answers', 'structure', 'bonusConfig', 'choiceRules', 'omr', 'marking', 'subjectRanges', 'pattern'];      // pattern: key typed in the pattern form (pattern-key.js)
    // Series B / C / D have their own master key: exam_answer_keys/{pgId}__S{B|C|D} (exam-score.js)
    const seriesOf = (x) => { const s = String(x == null ? '' : x).toUpperCase().replace(/SERIES|SET|[^A-Z]/g, ''); return /^[B-D]$/.test(s) ? s : 'A'; };
    const masterId = (pgId, series) => seriesOf(series) === 'A' ? pgId : `${pgId}__S${seriesOf(series)}`;

    // normal paper groups (not superseded) of these sections on this date that cover these subjects.
    // sections: [{branch, className, section}], subjects: [] = any subject, code = the coordinator's paper code
    async function groupsFor(db, date, sections, subjects, code) {
        let snap; try { snap = await db.collection('admin_paper_groups').where('date', '==', date).get(); } catch (e) { return []; }
        const all = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(g => !g.superseded);
        if (code) { const own = all.filter(g => N(g.combinedCode) === N(code)); if (own.length) return own; }
        const want = new Set(sections.map(s => `${N(s.branch)}|${N(s.className)}|${N(s.section)}`));
        const subs = (subjects || []).map(N).filter(s => s && s !== 'FULLPAPER');
        return all.filter(g => !g.isExtra && !g.optionalSubject && !g.isOptionalPaper).filter(g => {
            const keys = (g.sectionKeys || []).map(k => String(k).split('|').map(N).join('|'));
            const gs = (g.subjects || []).map(N);
            return keys.some(k => want.has(k)) && (!subs.length || !gs.length || subs.some(s => gs.includes(s)));
        });
    }

    // removes older uploads that the new upload replaces (same date + section + series):
    //   o.wholeSection (admin's per-section upload): every paper of the section, except optional papers
    //   otherwise: uploads of the same subjects (o.subjects), FULL PAPERs and joined parts of paper groups
    //   (o.pgs) whose subjects are all in the new upload
    // keepIds: ids of the new upload's own docs. Returns the upload keys of the retired papers.
    async function retire(db, o) {
        const subs = new Set((o.subjects || []).map(U).filter(s => s && s !== 'FULL PAPER'));
        const pgs = o.pgs || [];
        const covered = new Set(pgs.filter(g => o.wholeSection || ((g.subjects || []).length && g.subjects.every(x => subs.has(U(x))))).map(g => g.id));
        const coveredCodes = new Set(pgs.filter(g => covered.has(g.id) && g.combinedCode).map(g => N(g.combinedCode)));
        const ownIds = new Set(pgs.map(g => g.id)), ownCodes = new Set(pgs.map(g => N(g.combinedCode)).filter(Boolean));
        const keep = new Set(o.keepIds || []);
        const series = N(o.series || 'DEFAULT');
        const byBranch = {};
        o.sections.forEach(s => { const b = U(s.branch); (byBranch[b] = byBranch[b] || new Set()).add(`${N(s.className)}|${N(s.section)}`); });
        const retired = new Set(), gone = [];       // gone: the replaced records (who uploaded them, when): upload history
        // optional papers (IT / P.ED students' paper, student-list paper): an upload of one only replaces that same paper,
        // and a normal upload never replaces one (a teacher's optional upload has no isOptionalPaper flag: know it by its group)
        const isOptG = (g) => !!(g.optionalSubject || g.isOptionalPaper);
        const optUpload = !!o.optional || (pgs.length > 0 && pgs.every(isOptG));
        const optIds = new Set(), optCodes = new Set();
        try { (await db.collection('admin_paper_groups').where('date', '==', o.date).get()).forEach(d => { const g = d.data(); if (isOptG(g)) { optIds.add(d.id); if (g.combinedCode) optCodes.add(N(g.combinedCode)); } }); } catch (e) {}
        pgs.filter(isOptG).forEach(g => { optIds.add(g.id); if (g.combinedCode) optCodes.add(N(g.combinedCode)); });
        for (const b of Object.keys(byBranch)) {
            let snap; try { snap = await db.collection(prefixOf(b) + 'question_papers').where('date', '==', o.date).get(); } catch (e) { continue; }
            const batch = db.batch(); let n = 0;
            snap.forEach(d => {
                const x = d.data();
                if (keep.has(d.id) || !byBranch[b].has(`${N(x.className)}|${N(x.section)}`)) return;
                const own = ownIds.has(x.paperGroupId) || (x.sharedGroupCode && ownCodes.has(N(x.sharedGroupCode)));
                const cov = covered.has(x.paperGroupId) || (x.sharedGroupCode && coveredCodes.has(N(x.sharedGroupCode)));
                const optDoc = x.isOptionalPaper || optIds.has(x.paperGroupId) || (x.sharedGroupCode && optCodes.has(N(x.sharedGroupCode)));
                if (optDoc && !own) return;                             // an optional paper is its own paper
                if (optUpload && !own) return;                          // an optional upload replaces only its own paper
                if (x.source !== 'parts' && N(x.series || 'DEFAULT') !== series) return;  // Series A and Series B live side by side
                const sub = U(x.subject);
                const hit = optUpload ? true : o.wholeSection ? (x.source !== 'parts' || cov)
                    : x.source === 'parts' || sub === 'FULL PAPER' ? cov
                    : subs.has(sub);
                if (!hit) return;
                if (x.storagePath || x.url) retired.add(uploadKey(x.storagePath, x.omrStoragePath));
                gone.push({ ...x, branch: b });
                batch.delete(d.ref); n++;
            });
            if (n) await batch.commit();
        }
        const out = [...retired]; out.replaced = summarize(gone);
        return out;
    }

    // ---------- upload history: who uploaded / replaced / deleted which paper (collection paper_upload_log) ----------
    function who() {
        try { const an = sessionStorage.getItem('minervaAdminName'); if (an) return { name: an, email: sessionStorage.getItem('minervaAdminEmail') || '', role: sessionStorage.getItem('minervaAdminRole') || 'admin', side: 'admin' }; } catch (e) { }
        try { const st = JSON.parse(localStorage.getItem('minervaActiveStaff') || 'null') || {}; return { name: st.name || st.email || 'Staff', email: st.email || '', role: 'teacher', side: 'teacher' }; } catch (e) { }
        return { name: 'Unknown', email: '', role: '', side: '' };
    }
    const secLabel = (x) => `${x.className}-${x.section}` + (x.branch ? ` (${String(x.branch).toUpperCase()})` : '');
    // question_papers records → one entry per uploaded file: who, when, which sections
    function summarize(list) {
        const m = new Map();
        (list || []).forEach(x => {
            const k = (x.storagePath || x.url || x.fileName || '') + '|' + (x.uploadedAt || '');
            if (!m.has(k)) m.set(k, { fileName: x.fileName || x.omrFileName || '', by: x.uploadedBy || '', at: Number(x.uploadedAt) || 0, code: x.sharedGroupCode || '', series: x.series || '', sections: [] });
            const e = m.get(k), l = secLabel(x); if (!e.sections.includes(l)) e.sections.push(l);
        });
        return [...m.values()];
    }
    // the records that these doc ids already hold (an upload with the same id overwrites them): byBranch {BRANCH: [ids]}
    async function existing(db, date, byBranch) {
        const out = [];
        for (const b of Object.keys(byBranch || {})) {
            const ids = new Set(byBranch[b]);
            try { (await db.collection(prefixOf(b) + 'question_papers').where('date', '==', date).get()).forEach(d => { if (ids.has(d.id) && (d.data().storagePath || d.data().url)) out.push({ ...d.data(), branch: b }); }); } catch (e) { }
        }
        return summarize(out);
    }
    // e: { action: 'upload' | 'replace-pdf' | 'delete' | 'delete-key', date, series, code, paperGroupId, kind, fileName, sections: [], replaced: [] }
    async function log(db, e) {
        try { await db.collection('paper_upload_log').add({ ...e, sections: (e.sections || []).map(x => typeof x === 'string' ? x : secLabel(x)), who: who(), at: Date.now() }); }
        catch (err) { console.warn('upload history not saved', err); }
    }
    async function history(db, date) {
        const snap = await db.collection('paper_upload_log').where('date', '==', date).get();
        return snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.at || 0) - (a.at || 0));
    }

    // the OMR layout of a key that has none (key saved in the evaluator / joined from parts)
    function omrOf(k) {
        if (k.omr && k.omr.total) return k.omr;
        const qs = Object.keys(k.answers || {}).map(Number).filter(q => q > 0);
        if (!qs.length) return null;
        const nums = qs.filter(q => !/^[A-Z](\s*[,/]\s*[A-Z])*$/i.test(String(k.answers[q]).trim()));
        const numDigits = ((k.structure || []).find(x => /num/i.test(x.type || '')) || {}).digits || 4;
        return { version: 2, total: Math.max(...qs), mcqLabels: 'ABCD', numericDigits: numDigits, numericQuestions: nums };
    }

    // gives the new upload the paper group's key (master first, else the key of a paper it replaced)
    async function copyKey(db, o) {
        const pgIds = (o.pgIds || []).filter(Boolean);
        let src = null;
        for (const id of pgIds) { try { const d = await db.collection('exam_answer_keys').doc(masterId(id, o.series)).get(); if (d.exists && d.data().answers) { src = d.data(); break; } } catch (e) { } }
        if (!src) for (const k of (o.fromKeys || [])) {
            for (const b of o.branches) { try { const d = await db.collection(prefixOf(b) + 'answer_keys').doc(k).get(); if (d.exists && d.data().answers) { src = d.data(); break; } } catch (e) { } }
            if (src) break;
        }
        if (!src) return false;
        const doc = { groupKey: o.uploadKey, date: o.date, paperGroupIds: pgIds, series: seriesOf(o.series), updatedAt: Date.now(), updatedBy: o.by || 'Upload', copiedFrom: pgIds[0] || 'previous upload' };
        KEY_FIELDS.forEach(f => { if (src[f] != null) doc[f] = src[f]; });
        doc.omr = omrOf(src);
        if (!doc.omr) return false;
        for (const b of o.branches) await db.collection(prefixOf(b) + 'answer_keys').doc(o.uploadKey).set(doc);
        return true;
    }

    // the key a reader should use: the copy, with the paper group's master key laid over it
    const masterCache = {};
    // series: of the upload, for key copies saved before keys carried their series
    async function withMaster(db, key, series) {
        if (!key) return key;
        const id = (key.paperGroupIds || [])[0] ? masterId(key.paperGroupIds[0], key.series || series) : '';
        if (!id) return key;
        if (masterCache[id] === undefined) {
            try { const d = await db.collection('exam_answer_keys').doc(id).get(); masterCache[id] = d.exists ? d.data() : null; } catch (e) { masterCache[id] = null; }
        }
        const m = masterCache[id];
        if (!m || !m.answers) return key;
        const out = { ...key };
        KEY_FIELDS.forEach(f => { if (m[f] != null) out[f] = m[f]; });
        out.omr = (m.omr && m.omr.total) ? m.omr : (key.omr || omrOf(m));
        return out;
    }

    // the series of a paper group that have a saved key: ['A'] or ['A', 'B', …] (3 small reads, cached)
    const serCache = {};
    function seriesList(db, pgId) {
        if (!pgId) return Promise.resolve(['A']);
        if (!serCache[pgId]) serCache[pgId] = Promise.all(['B', 'C', 'D'].map(s => db.collection('exam_answer_keys').doc(`${pgId}__S${s}`).get()
            .then(d => d.exists && d.data().answers ? s : '').catch(() => ''))).then(r => ['A', ...r.filter(Boolean)]);
        return serCache[pgId];
    }
    // true when a key's paper has Series B / C / D too
    async function multiSeries(db, key) { const pg = key && (key.paperGroupIds || [])[0]; return (await seriesList(db, pg)).length > 1; }

    window.PaperPublish = { seriesList, multiSeries, setPrefix: (fn) => { prefixFn = fn; }, uploadKey, groupsFor, retire, who, summarize, existing, log, history, copyKey, withMaster, omrOf, seriesOf, masterId, clearCache: () => { Object.keys(masterCache).forEach(k => delete masterCache[k]); Object.keys(serCache).forEach(k => delete serCache[k]); } };
})();
