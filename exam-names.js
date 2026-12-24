// exam-names.js — which timetable subjects are exams (Dec 2026)
// The fixed exam types (EXAM, UT, OT, TERMINAL EXAMS, PREBOARD, BOARD EXAM, anything with "EXAM") plus the
// names of the admin's exam patterns (exam_settings/exam_patterns, e.g. JEE MAINS, NEET, SUBJECTIVE TEST),
// read live. Every page asks MinervaExamNames.isExam(subject) instead of its own fixed list.
//   isExam(sub)      true for an exam slot (archived pattern names too: old timetables keep them)
//   isPattern(sub)   true for a pattern exam name (not UT / OT / …)
//   names()          pattern names for dropdowns (not archived), as the admin wrote them
//   doubt(sub)       doubt session after this exam? OT always (as before); a pattern only when ticked
//   load()           read once (cached on the device so isExam works at once on the next visit)
//   watch(cb)        live: cb() each time the patterns change
//   extend(arr)      add the pattern names to a page's own fixed list (e.g. SPECIAL_SUBJECTS), now and on every load
(function (g) {
    const BASE = ['EXAM', 'UT', 'OT', 'TERMINAL EXAMS', 'PREBOARD', 'BOARD EXAM'];
    const LS = 'minerva_exam_names_v1';
    const U = (v) => String(v == null ? '' : v).trim().toUpperCase().replace(/\s+/g, ' ');
    let st = { all: [], live: [], doubt: {} };
    try { const c = JSON.parse(localStorage.getItem(LS) || 'null'); if (c && Array.isArray(c.all)) st = c; } catch (e) { }

    function apply(data) {
        const pats = (data && data.patterns) || {};
        const all = [], live = [], doubt = {};
        Object.values(pats).forEach(p => {
            if (!p || !p.name) return;
            const n = U(p.name);
            if (!n || BASE.includes(n)) return;
            if (!all.includes(n)) all.push(n);
            if (!p.archived) { if (!live.some(x => U(x) === n)) live.push(String(p.name).trim()); if (p.doubt) doubt[n] = true; }
        });
        st = { all, live: live.sort((a, b) => a.localeCompare(b)), doubt };
        try { localStorage.setItem(LS, JSON.stringify(st)); } catch (e) { }
        lists.forEach(fill);
        return st;
    }
    const lists = [];
    const fill = (arr) => { st.all.forEach(n => { if (!arr.includes(n)) arr.push(n); }); };
    function extend(arr) { if (Array.isArray(arr) && !lists.includes(arr)) { lists.push(arr); if (lists.length > 40) lists.shift(); } fill(arr); return arr; }   // lists made inside a function: only the newest are kept
    const doc = () => g.firebase.firestore().collection('exam_settings').doc('exam_patterns');
    let loading = null;
    function load(fresh) {
        if (!loading || fresh) loading = doc().get().then(d => apply(d.exists ? d.data() : {})).catch(e => { console.warn('exam names', e); loading = null; return st; });
        return loading;
    }
    function watch(cb) {
        try { return doc().onSnapshot(d => { apply(d.exists ? d.data() : {}); loading = Promise.resolve(st); try { cb && cb(st); } catch (e) { console.error(e); } }, e => console.warn('exam names', e)); }
        catch (e) { console.warn('exam names', e); return () => { }; }
    }
    const isBase = (sub) => { const u = U(sub); return BASE.includes(u) || u.includes('EXAM'); };
    const isPattern = (sub) => { const u = U(sub); return !!u && !isBase(u) && st.all.includes(u); };
    const isExam = (sub) => isBase(sub) || isPattern(sub);
    const doubt = (sub) => { const u = U(sub); return u === 'OT' || !!st.doubt[u]; };
    const names = () => st.live.slice();
    // the pattern's own spelling for a staged exam type (e.g. "JEE MAINS" -> "JEE Mains")
    const nameOf = (type) => st.live.find(x => U(x) === U(type)) || String(type || '').trim();

    // every page: read the names once someone is signed in (the device copy is used until then)
    (function auto(n) {
        try { if (g.firebase && g.firebase.apps && g.firebase.apps.length && g.firebase.auth) { g.firebase.auth().onAuthStateChanged(u => { if (u) load(true); }); return; } } catch (e) { }
        if (n < 80) setTimeout(() => auto(n + 1), 250);
    })(0);

    g.MinervaExamNames = { BASE, load, extend, watch, isExam, isBase, isPattern, doubt, names, nameOf, norm: U };
})(window);
