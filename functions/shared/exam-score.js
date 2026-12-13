// =====================================================================================
// CHOICE QUESTIONS ("attempt any 6 of Q21–30") — one shared rule for every page that works out marks
// (OMR checking, Student result, evaluator, student performance).
//
//   key.choiceRules = [{ from, to, attempt, rule }]
//     rule 'FIRST'     — the first N questions the student attempted (in question order) are checked;
//                        anything attempted after them is not counted, even if correct (JEE style)
//     rule 'BEST'      — the N questions that give the most marks are counted (a wrong answer can
//                        still count when fewer than N are right)
//     rule 'BEST_POS'  — the N best are counted, and a wrong answer inside the range never takes marks away
//   Max marks of a range = N questions (not all of them).
//
//   ExamScore.choiceMap(key, responses, overrides)
//     -> null when the key has no choice rules, else { q: { count: true|false, mark?: number } }
//        count:false  -> the question is not counted (no marks, not in the maximum)
//        mark         -> marks to use for a counted question (only when they differ from the usual ones)
//   ExamScore.choiceNotes(rules) -> ["Q21–30: attempt any 6 (first 6 attempted checked)", ...]
//   Bonus / drop / marks set by hand are applied the same way as everywhere else.
// =====================================================================================
(function (global) {
    const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
    const RULES = { FIRST: 'first N attempted are checked', BEST: 'best N count', BEST_POS: 'best N count, no minus' };

    function rulesOf(key) {
        return ((key && key.choiceRules) || []).map(r => ({ from: +r.from, to: +r.to, attempt: +r.attempt, rule: r.rule || 'FIRST' }))
            .filter(r => r.from >= 1 && r.to >= r.from && r.attempt >= 1);
    }

    function choiceMap(key, resp, overrides) {
        const rules = rulesOf(key); if (!rules.length) return null;
        resp = resp || {}; overrides = overrides || {};
        const ans = key.answers || {}, bonus = key.bonusConfig || {};
        const secOf = (q) => (key.structure || []).find(s => q >= +s.start && q <= +s.end);
        const map = {};
        rules.forEach(R => {
            const qs = [];
            for (let q = R.from; q <= R.to; q++) {
                if ((bonus[q] || 'NONE') === 'DROP') continue;
                const st = secOf(q); if (!st) continue;
                const pos = has(st.correctMarks) ? +st.correctMarks : 4, neg = has(st.wrongMarks) ? +st.wrongMarks : -1, un = has(st.unattemptedMarks) ? +st.unattemptedMarks : 0;
                const r = resp[q], at = has(r), ok = at && String(r).trim() === String(ans[q]).trim();
                const b = bonus[q] || 'NONE';
                let m = b === 'ALL' ? pos : b === 'ATTEMPTED' ? (at ? pos : un) : (!at ? un : ok ? pos : neg);
                const ov = overrides[q], hand = has(ov) && !isNaN(Number(ov));
                if (hand) m = Number(ov);
                qs.push({ q, at, m, adj: R.rule === 'BEST_POS' && !hand && m < 0 ? 0 : m });
            }
            const n = Math.min(R.attempt, qs.length);
            let pick;
            if (R.rule === 'FIRST') {
                pick = qs.filter(x => x.at).slice(0, n);
                if (pick.length < n) pick = pick.concat(qs.filter(x => !x.at).slice(0, n - pick.length));
            } else {
                pick = qs.slice().sort((a, b) => (b.adj - a.adj) || (a.q - b.q)).slice(0, n);
            }
            const on = new Set(pick.map(x => x.q));
            qs.forEach(x => { map[x.q] = on.has(x.q) ? (x.adj !== x.m ? { count: true, mark: x.adj } : { count: true }) : { count: false }; });
        });
        return map;
    }

    const dash = '–';
    function choiceNotes(rules) {
        return (rules || []).map(r => `Q${r.from}${dash}${r.to}: attempt any ${r.attempt}` + (r.rule === 'FIRST' || !r.rule ? ` (first ${r.attempt} attempted checked)` : ''));
    }

    // ---------------------------------------------------------------------------------
    // SERIES (A / B / C / D): the same questions shuffled inside each subject, so every series has its own key.
    //   exam_answer_keys/{pgId}            Series A (and every paper that has only one series)
    //   exam_answer_keys/{pgId}__S{B|C|D}  Series B / C / D of that paper group
    //   omr_submissions.series             the series the student wrote ('' / 'A' = Series A)
    // ---------------------------------------------------------------------------------
    function seriesOf(x) {
        const s = String(x == null ? '' : x).toUpperCase().replace(/SERIES|SET|[^A-Z]/g, '');
        return /^[B-D]$/.test(s) ? s : 'A';           // '', 'DEFAULT', 'SERIES A' -> A
    }
    const seriesKeyId = (pgId, series) => seriesOf(series) === 'A' ? pgId : `${pgId}__S${seriesOf(series)}`;
    // the key of one saved result: its series' key, else the paper group's
    const keyFor = (cache, gId, sub) => (sub && seriesOf(sub.series) !== 'A' && cache[seriesKeyId(gId, sub.series)]) || cache[gId];
    // reads the series keys the results need that are not in the cache yet
    async function loadSeriesKeys(db, subs, cache) {
        const ids = [...new Set((subs || []).filter(x => x && x.groupId && seriesOf(x.series) !== 'A').map(x => seriesKeyId(x.groupId, x.series)))].filter(id => cache[id] === undefined);
        await Promise.all(ids.map(async id => { try { const d = await db.collection('exam_answer_keys').doc(id).get(); if (d.exists) cache[id] = d.data(); } catch (e) { } }));
        return cache;
    }

    global.ExamScore = { choiceMap, choiceNotes, rulesOf, RULES, seriesOf, seriesKeyId, keyFor, loadSeriesKeys };
})(typeof window !== 'undefined' ? window : globalThis);
