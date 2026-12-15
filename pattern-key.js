// PATTERN ANSWER KEY (admin-exam / teacher-exam → Manage Uploads → Answer Key)
// A paper staged with an Exam Pattern (exam type = the pattern's name) gets its answer key typed here, in the form of
// the pattern: each section with its own question type, in the order of THIS upload's series (Exam Patterns →
// 🔀 Series layouts). One or more correct, integer, decimal (2 places at most) and matrix match questions; attempt-any
// sections; bonus / drop. Saved exactly where the usual key goes (answer_keys/{upload} and exam_answer_keys/{paper
// group}[__S{B|C|D}]), with the extra fields the OMR sheet, the reader and the marks need:
//   omr.types {q: {t, digits, decimals, neg, rows, cols}} · omr.seriesSpecs {A, B, C, D} · structure[].qtype · pattern
// The usual Excel key window stays as it is for every other paper. Uses answer-key-editor.js helpers (akFindPaperGroups,
// akBranches, akColl, akSeriesOf, akMasterId, akRescoreSaved, akSameAsOtherSeries) and exam-patterns.js (seriesPlan).
(function (g) {
    'use strict';
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const nm = (x) => String(x || '').replace(/["'<>\\]/g, '').trim().toUpperCase();
    const TNAME = { SINGLE: 'Single correct', MULTI: 'One or more correct', INTEGER: 'Integer', DECIMAL: 'Decimal (2 places)', MATRIX: 'Matrix match' };
    let S = null;          // { group, pattern, pgs, plan, series, answers, ro, opts, subjects }

    // the pattern of this paper: paper group exam type = a pattern's name (or its short code)
    async function patternOf(pgs) {
        if (!g.MinervaPatterns || !pgs || !pgs.length) return null;
        const t = nm(pgs[0].examType); if (!t) return null;
        let all = []; try { all = await MinervaPatterns.list(); } catch (e) { return null; }
        return all.find(p => !p.archived && nm(p.name) === t) || all.find(p => !p.archived && p.code && nm(p.code) === t) || null;
    }
    const hasOmrSection = (p) => (p.subjects || []).some(s => (s.sections || []).some(x => x.type !== 'SUBJECTIVE' && +x.count > 0));

    // called by akOpen (answer-key-editor.js) once the usual window is open: a pattern paper gets a banner + button
    async function offer(group, saved, opts) {
        const box = document.getElementById('ak-pattern-banner'); if (!box) return;
        box.classList.add('hidden'); box.innerHTML = '';
        let pgs = [], p = null;
        try { pgs = await akFindPaperGroups(); p = await patternOf(pgs); } catch (e) { console.warn('pattern not read', e); }
        if (window._currentAkGroup !== group) return;            // another paper was opened meanwhile
        if (!p || !hasOmrSection(p)) return;
        const fromPattern = !!(saved && saved.pattern && saved.omr && saved.omr.types !== undefined);
        const special = (p.subjects || []).some(s => (s.sections || []).some(x => ['MULTI', 'DECIMAL', 'MATRIX'].includes(x.type) || (x.type === 'INTEGER' && (+x.digits || 4) !== 4)))
            || Object.keys(((p.series || {}).orders) || {}).length > 0;
        const ser = akSeriesOf(group.series);
        box.innerHTML = `<div class="p-3 rounded-2xl border-2 ${special || fromPattern ? 'border-indigo-400 bg-indigo-50' : 'border-indigo-200 bg-white'} flex flex-wrap items-center gap-2">
            <div class="flex-1 min-w-[12rem] text-xs font-bold text-slate-700"><b class="text-indigo-800">📐 ${esc(p.name)}</b>${MinervaPatterns.seriesCount(p) > 1 ? ` · Series ${ser}` : ''}<br>
            ${fromPattern ? 'This key was typed in the pattern form: open it there to see or change it.' : special ? 'This paper has one-or-more-correct / decimal / matrix questions or its own series layout: type its key in the pattern form (the Excel upload below cannot hold them).' : 'You can type this key in the pattern form (sections and marks come from the pattern), or upload Excel below as usual.'}</div>
            <button type="button" id="ak-pattern-go" class="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black uppercase">📐 ${opts && opts.readOnly ? 'View' : 'Open'} pattern key form</button></div>`;
        box.classList.remove('hidden');
        box.querySelector('#ak-pattern-go').onclick = () => open(group, saved, p, pgs, opts || {});
        // a key typed in the pattern form is changed only there (the Excel window would drop its question types)
        if (fromPattern || special) { const sb = document.getElementById('btn-save-ak'); if (sb) sb.dataset.patternLock = '1'; }
    }

    function open(group, saved, p, pgs, opts) {
        const ser = akSeriesOf(group.series);
        const subjects = MinervaPatterns.isOpen(p) ? ((pgs[0] && pgs[0].subjects) || []).map(x => String(x).trim().toUpperCase()) : null;
        const plan = MinervaPatterns.seriesPlan(p, ser, subjects);
        const answers = {};
        const sameLayout = saved && saved.omr && saved.omr.total === plan.total && saved.pattern && saved.pattern.id === p.id;
        if (sameLayout) Object.keys(saved.answers || {}).forEach(q => { answers[+q] = String(saved.answers[q]); });
        const bc = (sameLayout && saved.bonusConfig) || {};
        S = { group, pattern: p, pgs, plan, series: ser, answers, ro: !!opts.readOnly || !!window._akReadOnly, opts, subjects,
            bonus: { ALL: Object.keys(bc).filter(q => bc[q] === 'ALL').join(','), ATTEMPTED: Object.keys(bc).filter(q => bc[q] === 'ATTEMPTED').join(','), DROP: Object.keys(bc).filter(q => bc[q] === 'DROP').join(',') },
            others: null, savedOtherLayout: saved && saved.answers && !sameLayout };
        draw();
        loadOthers().then(() => { if (S && document.getElementById('pk-modal')) check(); });
    }

    // the saved keys of the other series of these paper groups (proof check: the same questions, shuffled)
    async function loadOthers() {
        const out = {};
        for (const L of MinervaPatterns.SERIES.slice(0, MinervaPatterns.seriesCount(S.pattern))) {
            if (L === S.series) continue;
            for (const pg of S.pgs) {
                try { const d = await db.collection('exam_answer_keys').doc(akMasterId(pg.id, L)).get(); if (d.exists && d.data().answers) { out[L] = d.data(); break; } } catch (e) { }
            }
        }
        S.others = out;
    }

    // ---------- one question's input ----------
    const btn = (on, label, data, ro) => `<button type="button" ${ro ? 'disabled' : ''} data-${data} class="w-7 h-7 rounded-lg text-[11px] font-black border ${on ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-300'}">${label}</button>`;
    function qInput(sec, q) {
        const v = S.answers[q] || '', ro = S.ro;
        if (sec.type === 'SINGLE') return 'ABCD'.split('').map(c => btn(v === c, c, `pk1="${q}:${c}"`, ro)).join('');
        if (sec.type === 'MULTI') return 'ABCD'.split('').map(c => btn(v.includes(c), c, `pkm="${q}:${c}"`, ro)).join('');
        if (sec.type === 'MATRIX') {
            const st = S.plan.structure.find(x => q >= x.start && q <= x.end), rows = +st.rows || 4, cols = +st.cols || 5, m = g.ExamScore ? ExamScore.matrixOf(v) : {};
            return `<div class="space-y-0.5">${MinervaOMR.MATRIX_ROWS.slice(0, rows).split('').map(r => `<div class="flex items-center gap-0.5"><span class="w-4 text-[11px] font-black text-slate-500">${r}</span>${MinervaOMR.MATRIX_COLS.slice(0, cols).split('').map(c => btn((m[r] || '').includes(c), c, `pkx="${q}:${r}:${c}"`, ro)).join('')}</div>`).join('')}</div>`;
        }
        const ph = sec.type === 'DECIMAL' ? 'e.g. 2.25' : 'e.g. 25';
        return `<input ${ro ? 'disabled' : ''} data-pkn="${q}" value="${esc(v)}" placeholder="${ph}" class="w-28 p-1.5 border-2 border-slate-200 rounded-lg font-mono font-black text-sm focus:border-indigo-500 outline-none" inputmode="decimal">`;
    }
    function secHead(sec) {
        const st = S.plan.structure.find(x => x.start === sec.start) || {};
        const mk = sec.type === 'MATRIX' && st.perRow ? `+${st.rowMarks} per row` : `+${st.correctMarks}`;
        const extra = [mk, st.partialMarks ? `partial ${st.partialMarks}/option` : '', st.wrongMarks ? `${st.wrongMarks} wrong` : 'no minus',
            sec.attempt ? `attempt any ${sec.attempt}` : '', sec.type === 'DECIMAL' ? `${st.decimals} decimal place${st.decimals > 1 ? 's' : ''}${st.negative ? ', may be negative' : ''}` : ''].filter(Boolean).join(' · ');
        return `<div class="flex flex-wrap items-center gap-2"><span class="px-2 py-0.5 rounded-lg bg-slate-800 text-white text-[11px] font-black">Q${sec.start}${sec.end > sec.start ? '–' + sec.end : ''}</span>
            <b class="text-sm text-slate-800">${MinervaPatterns.isOpen(S.pattern) || !sec.subject ? '' : esc(sec.subject) + ' · '}${esc(sec.name || 'Section')}</b>
            <span class="text-[11px] font-black text-indigo-700">${TNAME[sec.type] || sec.type}</span><span class="text-[11px] font-bold text-slate-500">${extra}</span>
            <span class="flex-1"></span>${S.ro ? '' : `<input data-pkpaste="${sec.start}" placeholder="paste ${sec.type === 'MATRIX' ? 'A:PQ,B:R ; A:S,…' : 'A B CD …'}" class="w-48 p-1 border border-slate-200 rounded-lg text-[11px] font-mono" title="${sec.type === 'MATRIX' ? 'One question after another, separated by ;' : 'Answers in question order, separated by spaces or commas'}">`}</div>`;
    }

    function draw() {
        document.getElementById('pk-modal') && document.getElementById('pk-modal').remove();
        const p = S.pattern, cnt = MinervaPatterns.seriesCount(p), code = (S.pgs[0] && (S.pgs[0].combinedCode || S.pgs[0].groupKey)) || '';
        const own = cnt > 1 && JSON.stringify(MinervaPatterns.seriesOrder(p, S.series)) !== JSON.stringify(MinervaPatterns.seriesOrder(p, 'A'));
        const m = document.createElement('div');
        m.id = 'pk-modal';
        m.className = 'fixed inset-0 z-[460] bg-slate-900/70 flex items-center justify-center p-2 sm:p-4';
        m.innerHTML = `<div class="bg-white rounded-3xl shadow-2xl w-full max-w-5xl max-h-[96vh] flex flex-col overflow-hidden">
            <div class="p-4 border-b border-slate-100 flex items-start gap-3">
              <div class="flex-1"><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600">📐 Pattern answer key${S.ro ? ' · view only' : ''}</div>
                <h3 class="text-lg font-black text-slate-900">${esc(p.name)}${cnt > 1 ? ` · <span class="text-indigo-700">Series ${S.series}</span>` : ''}</h3>
                <div class="text-[11px] font-bold text-slate-500">${esc(code)} · ${S.plan.total} questions on the OMR${cnt > 1 ? ` · ${own ? 'own section order (Exam Patterns → Series layouts)' : 'same section order as Series A'}` : ''}${S.subjects ? ' · ' + esc(S.subjects.join(', ')) : ''}</div>
                ${S.savedOtherLayout ? '<div class="mt-1 text-[11px] font-black text-amber-700">⚠ A key saved earlier for this paper has another layout (Excel window or an older pattern): it is not shown here. Saving replaces it.</div>' : ''}</div>
              <button type="button" id="pk-x" class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 font-black">✕</button></div>
            <div id="pk-body" class="p-4 overflow-y-auto flex-1 space-y-3">
              ${S.plan.sections.map(sec => `<div class="border-2 border-slate-200 rounded-2xl p-3">${secHead(sec)}
                <div class="mt-2 grid gap-x-4 gap-y-1.5" style="grid-template-columns:repeat(auto-fill,minmax(${sec.type === 'MATRIX' ? '15rem' : sec.type === 'SINGLE' || sec.type === 'MULTI' ? '11rem' : '10rem'},1fr))">
                ${Array.from({ length: sec.end - sec.start + 1 }, (_, j) => sec.start + j).map(q => `<div class="flex items-${sec.type === 'MATRIX' ? 'start' : 'center'} gap-1.5"><span class="w-9 text-right text-[11px] font-black text-slate-500">Q${q}</span><div class="flex gap-0.5" data-pkq="${q}">${qInput(sec, q)}</div></div>`).join('')}
                </div></div>`).join('')}
              <div class="border-2 border-amber-200 bg-amber-50/50 rounded-2xl p-3 grid sm:grid-cols-3 gap-2">
                ${[['ALL', 'Bonus to everyone'], ['ATTEMPTED', 'Bonus if attempted'], ['DROP', 'Dropped (removed from the paper)']].map(([k, t]) => `<label class="text-[10px] font-black text-slate-600 uppercase">${t}<input ${S.ro ? 'disabled' : ''} data-pkb="${k}" value="${esc(S.bonus[k])}" placeholder="e.g. 3, 7-9" class="w-full block mt-0.5 p-1.5 border-2 border-slate-200 rounded-lg font-mono text-sm"></label>`).join('')}
              </div>
            </div>
            <div class="p-3 border-t border-slate-100">
              <div id="pk-msg" class="text-[11px] font-bold mb-2 max-h-28 overflow-y-auto"></div>
              <div class="flex flex-wrap gap-2 justify-end">
                <button type="button" id="pk-prev" class="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-black uppercase">👁 OMR sheet (Series ${S.series})</button>
                <button type="button" id="pk-prevk" class="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-black uppercase">👁 OMR filled with this key</button>
                ${S.ro ? '' : `<button type="button" id="pk-save" class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black uppercase">💾 Save ${cnt > 1 ? 'Series ' + S.series + ' ' : ''}key</button>`}
              </div></div></div>`;
        document.body.appendChild(m);
        m.querySelector('#pk-x').onclick = () => { if (S.ro || !S.dirty || confirm('Close without saving?')) { m.remove(); } };
        m.querySelector('#pk-prev').onclick = () => preview(false);
        m.querySelector('#pk-prevk').onclick = () => preview(true);
        const sv = m.querySelector('#pk-save'); if (sv) sv.onclick = save;
        bind(m); check();
    }

    const secOf = (q) => S.plan.sections.find(x => q >= x.start && q <= x.end);
    function redrawQ(q) { const el = document.querySelector(`[data-pkq="${q}"]`); if (el) { el.innerHTML = qInput(secOf(q), q); bindIn(el); } S.dirty = true; check(); }
    function bindIn(root) {
        root.querySelectorAll('[data-pk1]').forEach(b => b.onclick = () => { const [q, c] = b.dataset.pk1.split(':'); S.answers[q] = S.answers[q] === c ? '' : c; redrawQ(q); });
        root.querySelectorAll('[data-pkm]').forEach(b => b.onclick = () => {
            const [q, c] = b.dataset.pkm.split(':'), cur = new Set(String(S.answers[q] || '').split('').filter(Boolean));
            cur.has(c) ? cur.delete(c) : cur.add(c); S.answers[q] = [...cur].sort().join(''); redrawQ(q);
        });
        root.querySelectorAll('[data-pkx]').forEach(b => b.onclick = () => {
            const [q, r, c] = b.dataset.pkx.split(':'), mm = ExamScore.matrixOf(S.answers[q] || ''), cur = new Set(String(mm[r] || '').split('').filter(Boolean));
            cur.has(c) ? cur.delete(c) : cur.add(c); mm[r] = [...cur].sort().join(''); if (!mm[r]) delete mm[r];
            S.answers[q] = Object.keys(mm).sort().map(k => k + ':' + mm[k]).join(','); redrawQ(q);
        });
        root.querySelectorAll('[data-pkn]').forEach(i => i.oninput = () => { S.answers[i.dataset.pkn] = i.value.trim(); S.dirty = true; check(); });
    }
    function bind(m) {
        bindIn(m);
        m.querySelectorAll('[data-pkb]').forEach(i => i.oninput = () => { S.bonus[i.dataset.pkb] = i.value; S.dirty = true; check(); });
        m.querySelectorAll('[data-pkpaste]').forEach(i => i.onchange = () => {
            const sec = secOf(+i.dataset.pkpaste), raw = i.value.trim(); if (!raw) return;
            const parts = sec.type === 'MATRIX' ? raw.split(/[;\n]+/) : raw.split(/[\s,;]+/);
            parts.map(x => x.trim()).filter(Boolean).slice(0, sec.end - sec.start + 1).forEach((v, j) => {
                const q = sec.start + j;
                if (sec.type === 'SINGLE') S.answers[q] = v.toUpperCase().replace(/[^A-D]/g, '').slice(0, 1);
                else if (sec.type === 'MULTI') S.answers[q] = [...new Set(v.toUpperCase().replace(/[^A-D]/g, '').split(''))].sort().join('');
                else if (sec.type === 'MATRIX') { const mm = ExamScore.matrixOf(v); S.answers[q] = Object.keys(mm).sort().map(k => k + ':' + mm[k]).join(','); }
                else S.answers[q] = v;
                const el = document.querySelector(`[data-pkq="${q}"]`); if (el) { el.innerHTML = qInput(sec, q); bindIn(el); }
            });
            i.value = ''; S.dirty = true; check();
        });
    }

    // ---------- checks ----------
    // one typed number / range / choice of numbers: '25', '-1.5', '2.25|2.5', '1.2..1.3'
    function numOk(v, dec, neg) {
        return String(v).split('|').every(part => {
            const xs = part.trim().split(/\s*(?:\.\.|to)\s*/i);
            if (xs.length > 2) return false;
            return xs.every(x => (dec ? /^-?\d+(\.\d{1,2})?$|^-?\.\d{1,2}$/ : /^-?\d+$/).test(x) && (neg || !x.startsWith('-')));
        });
    }
    function bonusOf(errors) {
        const out = {};
        [['ALL', 'Bonus'], ['ATTEMPTED', 'Bonus'], ['DROP', 'Drop']].forEach(([k, t]) => akParseRanges(S.bonus[k] || '').forEach(q => {
            if (q < 1 || q > S.plan.total) errors.push(`${t}: Q${q} is outside Q1–${S.plan.total}`);
            else if (out[q]) errors.push(`Q${q} is in two bonus / drop lists`); else out[q] = k;
        }));
        return out;
    }
    function compute() {
        const errors = [], warnings = [], answers = {}, bonus = bonusOf(errors), blank = [];
        S.plan.sections.forEach(sec => {
            const st = S.plan.structure.find(x => x.start === sec.start) || {};
            for (let q = sec.start; q <= sec.end; q++) {
                const v = String(S.answers[q] || '').trim().toUpperCase();
                if (!v) { if (bonus[q] !== 'DROP' && bonus[q] !== 'ALL') blank.push(q); continue; }
                if (sec.type === 'INTEGER' && !numOk(v, false, true)) errors.push(`Q${q}: "${v}" is not a whole number`);
                if (sec.type === 'DECIMAL' && !numOk(v, true, true)) errors.push(`Q${q}: "${v}" — a number with at most 2 decimal places (e.g. 2.25, -0.5)`);
                if (sec.type === 'DECIMAL' && !st.negative && v.split(/\||\.\.|TO/).some(x => x.trim().startsWith('-'))) warnings.push(`Q${q}: negative answer, but the OMR has no − sign for this section (Exam Patterns → may be negative)`);
                if ((sec.type === 'INTEGER' || sec.type === 'DECIMAL')) {
                    const first = v.split('|')[0].split(/\.\.|TO/)[0].trim(), digitsNeeded = first.replace(/[^0-9]/g, '').length + (sec.type === 'DECIMAL' && !first.includes('.') ? st.decimals : sec.type === 'DECIMAL' ? Math.max(0, st.decimals - (first.split('.')[1] || '').length) : 0);
                    if (digitsNeeded > (+st.digits || 4)) warnings.push(`Q${q}: ${first} needs more than the ${st.digits} answer boxes on the OMR`);
                }
                if (sec.type === 'MATRIX') { const rows = Object.keys(ExamScore.matrixOf(v)); if (rows.length < (+st.rows || 4)) warnings.push(`Q${q}: matrix rows without a match: ${MinervaOMR.MATRIX_ROWS.slice(0, +st.rows || 4).split('').filter(r => !rows.includes(r)).join(', ')}`); }
                answers[q] = sec.type === 'INTEGER' || sec.type === 'DECIMAL' ? v.replace(/TO/g, '..').replace(/\s+/g, '') : v;
            }
        });
        if (blank.length) errors.push(`No answer for Q${typeof akCompactRanges === 'function' ? akCompactRanges(blank) : blank.join(', ')}${blank.length > 3 ? ` (${blank.length} questions)` : ''}`);
        // proof check against the other series: each section has the same questions shuffled, so the same answers
        const sameLetters = (a) => a.slice().sort().join(' ');
        Object.keys(S.others || {}).sort().forEach(L => {
            const k = S.others[L];
            if (!k.pattern || k.pattern.id !== S.pattern.id) { warnings.push(`Series ${L}: its key was not typed in this pattern form, so it is not compared`); return; }
            const op = MinervaPatterns.seriesPlan(S.pattern, L, S.subjects);
            if (!k.omr || k.omr.total !== op.total) { warnings.push(`Series ${L}: its key was saved with another layout (the pattern changed since): save Series ${L} again`); return; }
            S.plan.sections.forEach(sec => {
                const o = op.sections.find(x => x.flat === sec.flat && x.subject === sec.subject); if (!o) return;
                if (o.count !== sec.count) { warnings.push(`${sec.subject} · ${sec.name}: ${sec.count} questions here, ${o.count} in Series ${L}`); return; }
                const mine = [], theirs = [];
                for (let q = sec.start; q <= sec.end; q++) if (answers[q]) mine.push(answers[q]);
                for (let q = o.start; q <= o.end; q++) if (k.answers[q] !== undefined && k.answers[q] !== '') theirs.push(String(k.answers[q]).toUpperCase());
                if (mine.length === sec.count && theirs.length === o.count && sameLetters(mine) !== sameLetters(theirs))
                    warnings.push(`${MinervaPatterns.isOpen(S.pattern) ? '' : sec.subject + ' · '}${sec.name || 'section'} (Q${sec.start}–${sec.end}): the answers are not the same set as Series ${L} (Q${o.start}–${o.end}). Same questions shuffled should give the same answers: check`);
            });
        });
        return { errors, warnings, answers, bonusConfig: bonus };
    }
    function check() {
        const box = document.getElementById('pk-msg'); if (!box || !S) return null;
        const c = compute();
        const filled = Object.keys(c.answers).length;
        box.innerHTML = `<div class="text-slate-600 font-black">${filled} / ${S.plan.total} answered${S.others ? (Object.keys(S.others).length ? ` · compared with Series ${Object.keys(S.others).sort().join(', ')}` : '') : ' · reading the other series…'}</div>`
            + c.errors.slice(0, 8).map(e => `<div class="text-rose-700">✕ ${esc(e)}</div>`).join('')
            + c.warnings.slice(0, 10).map(w => `<div class="text-amber-700">⚠ ${esc(w)}</div>`).join('');
        return c;
    }

    // ---------- OMR preview ----------
    function layoutOf() {
        const cnt = MinervaPatterns.seriesCount(S.pattern), specs = MinervaPatterns.seriesSpecs(S.pattern, S.subjects);
        const differ = Object.keys(specs).some(L => JSON.stringify(specs[L]) !== JSON.stringify(specs.A));
        return MinervaOMR.layout({ questions: MinervaOMR.questionsOf(S.plan.omr), numericDigits: S.plan.omr.numericDigits, rollDigits: 10, mcqLabels: 'ABCD', seriesBox: cnt > 1,
            choiceNotes: g.ExamScore ? ExamScore.choiceNotes(S.plan.choiceRules) : [], ...(differ ? { seriesLabel: S.series } : {}) });
    }
    function preview(filled) {
        const lay = layoutOf();
        if (!lay.fits) return alert(lay.reason || 'The questions do not fit on one A4 sheet.');
        const c = compute(), ans = {};
        // a range / choice of numbers shows its first value on the sheet
        Object.keys(c.answers).forEach(q => { ans[q] = String(c.answers[q]).split('|')[0].split('..')[0]; });
        const code = (S.pgs[0] && (S.pgs[0].combinedCode || S.pgs[0].groupKey)) || '';
        const svg = MinervaOMR.render(lay, filled ? { name: 'ANSWER KEY · SERIES ' + S.series, paperCode: code, qrText: '' } : { blank: true, branchName: (g.ExamCtx && ExamCtx.branch && ExamCtx.branch.name) || (typeof activeCenter !== 'undefined' ? activeCenter : '') }, filled ? { answers: ans } : null);
        try { akPreviewSvg = svg; } catch (e) { }
        const pm = document.getElementById('omr-preview-modal');
        if (pm) {
            document.getElementById('omr-preview-title').textContent = `${filled ? 'OMR filled with the key' : 'Blank OMR'} · ${S.pattern.name} · Series ${S.series}`;
            document.getElementById('omr-preview-body').innerHTML = svg.replace('width="210mm" height="297mm"', 'width="100%" style="display:block"');
            pm.classList.replace('hidden', 'flex');
        } else { const w = window.open('', '_blank'); if (w) { w.document.write(svg); w.document.close(); } }
    }

    // ---------- save (same places as the usual key window) ----------
    async function save() {
        if (S.ro) return;
        const c = check();
        if (c.errors.length) return alert('Please fix these first:\n• ' + c.errors.slice(0, 12).join('\n• '));
        if (c.warnings.length && !confirm('Please check:\n• ' + c.warnings.slice(0, 10).join('\n• ') + '\n\nOK = save anyway · Cancel = go back')) return;
        const lay = layoutOf(); if (!lay.fits) return alert(lay.reason || 'The questions do not fit on one A4 sheet.');
        const b = document.getElementById('pk-save'), orig = b.textContent; b.disabled = true; b.textContent = 'Saving…';
        try {
            const group = S.group, ser = S.series, pgs = await akFindPaperGroups();
            if (!pgs.length) throw new Error('No paper group found for this upload (Paper Group Engine). Stage the paper first.');
            for (const pg of pgs) { pg._masterId = akMasterId(pg.id, ser); const k = await db.collection('exam_answer_keys').doc(pg._masterId).get(); pg._keyExists = k.exists; pg._key = k.exists ? k.data() : null; }
            if (pgs.some(pg => pg._key && pg._key.source === 'parts')) throw new Error('This paper is joined from teacher parts: its key is made from the parts. Use the usual key window.');
            const same = await akSameAsOtherSeries(pgs, ser, c.answers);
            if (same.length && !confirm(`The answers are exactly the same as Series ${same.join(', ')}.\n\nOK = save anyway · Cancel = do not save`)) return;
            const who = typeof activeStaff !== 'undefined' && activeStaff ? (activeStaff.name || activeStaff.email) : 'Admin';
            const specs = MinervaPatterns.seriesSpecs(S.pattern, S.subjects);
            const omr = { ...S.plan.omr, seriesSpecs: specs };
            const pattern = { id: S.pattern.id, name: S.pattern.name, code: S.pattern.code || '', series: ser, order: MinervaPatterns.seriesOrder(S.pattern, ser) };
            const examDate = akDate();
            const keyDoc = { groupKey: group.groupKey, date: examDate, answers: c.answers, omr, marking: null, subjectRanges: S.plan.subjectRanges, structure: S.plan.structure,
                bonusConfig: c.bonusConfig, choiceRules: S.plan.choiceRules, paperGroupIds: pgs.map(p => p.id), series: ser, pattern, updatedAt: Date.now(), updatedBy: who };
            for (const coll of akBranches(group).map(br => akColl('answer_keys', br))) await coll.doc(group.groupKey).set(keyDoc);
            for (const pg of pgs) {
                const payload = { groupKey: pg.groupKey || '', combinedCode: pg.combinedCode || '', date: pg.date || examDate, series: ser, paperGroupId: pg.id,
                    structure: S.plan.structure, answers: c.answers, bonusConfig: c.bonusConfig, choiceRules: S.plan.choiceRules, omr, marking: null, subjectRanges: S.plan.subjectRanges,
                    pattern, omrVersion: 2, source: 'pattern-form', answerKeyId: group.groupKey, updatedAt: Date.now(), updatedBy: who };
                const ref = db.collection('exam_answer_keys').doc(pg._masterId);
                if (pg._keyExists) await ref.update(payload); else await ref.set(payload);
            }
            if (g.PaperPublish) PaperPublish.clearCache();
            const rescored = await akRescoreSaved(pgs.map(p => p.id), { structure: S.plan.structure, answers: c.answers, bonusConfig: c.bonusConfig, choiceRules: S.plan.choiceRules }, who, ser);
            S.dirty = false;
            alert(`✅ ${MinervaPatterns.seriesCount(S.pattern) > 1 ? 'Series ' + ser + ' key' : 'Answer key'} saved.${rescored ? `\n${rescored} saved result(s) worked out again with this key.` : ''}\nUsed by the OMR sheets, OMR checking and the evaluator for ${pgs.length} paper group(s).`);
            document.getElementById('pk-modal').remove();
            if (typeof closeAnswerKeyModal === 'function') closeAnswerKeyModal();
            if (typeof akRefreshList === 'function') akRefreshList();
            if (typeof window._akOnSaved === 'function') window._akOnSaved();
        } catch (e) { console.error(e); alert('Could not save: ' + e.message); }
        finally { if (document.getElementById('pk-save')) { b.disabled = false; b.textContent = orig; } }
    }

    g.MinervaPatternKey = { offer, patternOf, _numOk: numOk };
})(window);
