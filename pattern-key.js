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
        box.querySelector('#ak-pattern-go').onclick = () => open(group, saved, p, pgs, { ...(opts || {}), special });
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
            others: null, savedOtherLayout: !!(saved && saved.answers && Object.keys(saved.answers).length && !sameLayout), special: !!opts.special };
        // a real key from the Excel window / teacher uploads exists: this empty form must never overwrite it by mistake
        S.blocked = S.savedOtherLayout && !S.special;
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

    // ---------- one question's input (dropdowns; numbers typed) ----------
    const combos = (letters) => { const L = letters.split(''), out = []; for (let m = 1; m < (1 << L.length); m++) out.push(L.filter((_, i) => m & (1 << i)).join('')); return out.sort((a, b) => a.length - b.length || a.localeCompare(b)); };
    const MULTI_OPTS = combos('ABCD');
    const selCls = 'p-1.5 border-2 rounded-lg font-mono font-black text-sm focus:border-indigo-500 outline-none bg-white';
    const select = (data, opts, v, ro) => `<select ${ro ? 'disabled' : ''} ${data} class="${selCls} ${v ? 'border-indigo-300 text-indigo-800' : 'border-amber-300 text-slate-400'}"><option value="">—</option>${opts.map(o => `<option value="${o}" ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    const matrixInfo = (q) => { const st = S.plan.structure.find(x => q >= x.start && q <= x.end) || {}; return { rows: MinervaOMR.MATRIX_ROWS.slice(0, +st.rows || 4).split(''), cols: MinervaOMR.MATRIX_COLS.slice(0, +st.cols || 5) }; };
    function qInput(sec, q) {
        const v = S.answers[q] || '', ro = S.ro;
        if (sec.type === 'SINGLE') return select(`data-pks="${q}"`, ['A', 'B', 'C', 'D'], v, ro);
        if (sec.type === 'MULTI') return select(`data-pks="${q}"`, MULTI_OPTS, v, ro);
        if (sec.type === 'MATRIX') {
            const { rows, cols } = matrixInfo(q), m = g.ExamScore ? ExamScore.matrixOf(v) : {};
            return `<div class="space-y-0.5">${rows.map(r => `<div class="flex items-center gap-1"><span class="w-4 text-[11px] font-black text-slate-500">${r}</span>${select(`data-pkx="${q}:${r}"`, combos(cols), m[r] || '', ro)}</div>`).join('')}</div>`;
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
                ${S.blocked ? '<div class="mt-2 p-2.5 rounded-xl border-2 border-rose-300 bg-rose-50 text-[11px] font-black text-rose-800">🔒 This paper already has its answer key in the Excel window (teacher uploads / Excel). Change it there: close this form and use ✏️ Edit answers and 💾 Save in the Excel window. This form cannot save, so the real key is never replaced by mistake.<button type="button" id="pk-back" class="mt-2 block w-full py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white uppercase tracking-widest">↩ Back to the Excel window</button></div>'
                  : S.savedOtherLayout ? '<div class="mt-1 text-[11px] font-black text-amber-700">⚠ A key saved earlier for this paper has another layout (Excel window or an older pattern): it is not shown here. Saving replaces it — you will be asked to confirm.</div>' : ''}</div>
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
              <div class="flex flex-wrap gap-2 items-center">
                ${S.ro ? '' : `<button type="button" id="pk-xl" class="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-black uppercase" title="An Excel file of this series with a dropdown for every answer: fill it, then upload it here. 📤 Upload Excel also reads a plain key: Q number in column A, answer in column B, one sheet per series">📥 Excel template</button>
                <label class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase cursor-pointer">📤 Upload Excel<input type="file" id="pk-xlin" accept=".xlsx" class="hidden"></label>`}
                <span class="flex-1"></span>
                <button type="button" id="pk-prev"class="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-black uppercase">👁 OMR sheet (Series ${S.series})</button>
                <button type="button" id="pk-prevk" class="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-black uppercase">👁 OMR filled with this key</button>
                ${S.ro || S.blocked ? '' : `<button type="button" id="pk-save" class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black uppercase">💾 Save ${cnt > 1 ? 'Series ' + S.series + ' ' : ''}key</button>`}
              </div></div></div>`;
        document.body.appendChild(m);
        m.querySelector('#pk-x').onclick = () => { if (S.ro || !S.dirty || confirm('Close without saving?')) { m.remove(); } };
        m.querySelector('#pk-prev').onclick = () => preview(false);
        m.querySelector('#pk-prevk').onclick = () => preview(true);
        const sv = m.querySelector('#pk-save'); if (sv) sv.onclick = save;
        const bk = m.querySelector('#pk-back'); if (bk) bk.onclick = () => m.remove();
        const xl = m.querySelector('#pk-xl'); if (xl) xl.onclick = () => template().catch(e => alert('Could not make the Excel file: ' + e.message));
        const xi = m.querySelector('#pk-xlin'); if (xi) xi.onchange = () => { const f = xi.files[0]; xi.value = ''; if (f) readFilled(f).catch(e => alert('Could not read the Excel file: ' + e.message)); };
        bind(m); check();
    }

    const secOf = (q) => S.plan.sections.find(x => q >= x.start && q <= x.end);
    function redrawQ(q) { const el = document.querySelector(`[data-pkq="${q}"]`); if (el) { el.innerHTML = qInput(secOf(q), q); bindIn(el); } S.dirty = true; check(); }
    function bindIn(root) {
        root.querySelectorAll('[data-pks]').forEach(el => el.onchange = () => { S.answers[el.dataset.pks] = el.value; redrawQ(el.dataset.pks); });
        root.querySelectorAll('[data-pkx]').forEach(el => el.onchange = () => {
            const [q, r] = el.dataset.pkx.split(':'), mm = ExamScore.matrixOf(S.answers[q] || '');
            if (el.value) mm[r] = el.value; else delete mm[r];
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
        S.need = needOf(answers);
        Object.keys(S.need).forEach(k => { const n = S.need[k]; if (n.digits > MAX_DIGITS) errors.push(`${n.label}: an answer needs ${n.digits} boxes, the OMR holds at most ${MAX_DIGITS}`); });
        return { errors, warnings, answers, bonusConfig: bonus, notes: fitNotes() };
    }

    // ---------- the OMR fits the key ----------
    // Numerical sections get as many answer boxes as their longest answer needs (never fewer than the pattern's),
    // a − column when an answer is negative and 2 decimal places when an answer has them. Every series of the key
    // gets the same widths (the same questions, shuffled), so each student's sheet fits whatever series they write.
    const MAX_DIGITS = 8;
    const secKey = (x) => (x.subject || '') + '|' + x.flat;
    function needOf(answers) {
        const out = {};
        S.plan.sections.forEach(sec => {
            if (sec.type !== 'INTEGER' && sec.type !== 'DECIMAL') return;
            const st = S.plan.structure.find(x => x.start === sec.start) || {};
            let dec = sec.type === 'DECIMAL' ? (+st.decimals || 2) : 0, ip = 1, neg = false;
            for (let q = sec.start; q <= sec.end; q++) String(answers[q] || '').split(/\||\.\./).forEach(v => {
                v = v.trim(); if (!v) return;
                if (v.startsWith('-')) neg = true;
                const [a, b] = v.replace(/^-/, '').split('.');
                ip = Math.max(ip, String(a || '').replace(/^0+(?=\d)/, '').length || 1);
                if (sec.type === 'DECIMAL') dec = Math.min(2, Math.max(dec, (b || '').length));
            });
            const base = +st.digits || 4, digits = Math.max(base, ip + dec);
            out[secKey(sec)] = { digits, neg: neg || !!st.negative, dec, base, baseNeg: !!st.negative, baseDec: sec.type === 'DECIMAL' ? (+st.decimals || 2) : 0, type: sec.type,
                label: `${MinervaPatterns.isOpen(S.pattern) || !sec.subject ? '' : sec.subject + ' · '}${sec.name || 'section'} (Q${sec.start}–${sec.end})` };
        });
        // One look for every numerical question of the paper (Dec 2026): the same number of boxes, the same
        // decimal places and the same − column everywhere, so a sheet never hints that one subject / section has
        // a longer, decimal or negative answer. Decimal sections keep their point; integer sections have none.
        const all = Object.values(out);
        if (all.length > 1) {          // (computed before the decimals are levelled, so no section loses a place)
            const dec = Math.max(0, ...all.filter(n => n.type === 'DECIMAL').map(n => n.dec)), neg = all.some(n => n.neg);
            const ipDec = Math.max(0, ...all.filter(n => n.type === 'DECIMAL').map(n => n.digits - n.dec));   // places before the point
            all.forEach(n => { if (n.type === 'DECIMAL') n.dec = dec; n.neg = neg; });
            const digits = Math.max(...all.map(n => n.type === 'DECIMAL' ? ipDec + dec : n.digits));
            all.forEach(n => { n.digits = digits; });
        }
        return out;
    }
    function fitNotes() {
        return Object.values(S.need || {}).filter(n => n.digits !== n.base || n.neg !== n.baseNeg || n.dec !== n.baseDec)
            .map(n => `${n.label}: OMR set to ${n.digits} boxes${n.dec ? ` (${n.dec} after the decimal point)` : ''}${n.neg ? ' with a − sign' : ''}, to fit the answers`);
    }
    // a plan (one series) with the fitted numerical sections: structure + OMR types
    function fitPlan(plan) {
        const need = S.need || {}, out = JSON.parse(JSON.stringify(plan));
        out.sections.forEach(sec => {
            const n = need[secKey(sec)]; if (!n) return;
            const st = out.structure.find(x => x.start === sec.start);
            if (st) { st.digits = n.digits; if (n.type === 'DECIMAL') st.decimals = n.dec; st.negative = n.neg; }
            for (let q = sec.start; q <= sec.end; q++) { const t = out.omr.types[q]; if (!t) continue; t.digits = n.digits; if (t.t === 'DEC') t.decimals = n.dec; t.neg = n.neg; }
        });
        out.omr.numericDigits = Math.max(4, ...Object.values(out.omr.types).map(t => +t.digits || 0));
        return out;
    }
    const fittedPlan = () => fitPlan(S.plan);
    function fittedSpecs() {
        const out = {};
        MinervaPatterns.SERIES.slice(0, MinervaPatterns.seriesCount(S.pattern)).forEach(L => { out[L] = fitPlan(MinervaPatterns.seriesPlan(S.pattern, L, S.subjects)).omr; });
        return out;
    }
    function check() {
        const box = document.getElementById('pk-msg'); if (!box || !S) return null;
        const c = compute();
        const filled = Object.keys(c.answers).length;
        box.innerHTML = `<div class="text-slate-600 font-black">${filled} / ${S.plan.total} answered${S.others ? (Object.keys(S.others).length ? ` · compared with Series ${Object.keys(S.others).sort().join(', ')}` : '') : ' · reading the other series…'}</div>`
            + c.errors.slice(0, 8).map(e => `<div class="text-rose-700">✕ ${esc(e)}</div>`).join('')
            + c.warnings.slice(0, 10).map(w => `<div class="text-amber-700">⚠ ${esc(w)}</div>`).join('')
            + (c.notes || []).map(w => `<div class="text-indigo-700">📐 ${esc(w)}</div>`).join('');
        return c;
    }

    // ---------- Excel template (a dropdown for every answer) and the filled upload ----------
    // One row per question (a matrix question: one row per matrix row). A hidden sheet keeps which pattern / series /
    // layout the file is for, so a file of another series or of an older layout is refused.
    const XL_TYPES = { SINGLE: 'Single correct', MULTI: 'One or more correct', INTEGER: 'Integer', DECIMAL: 'Decimal (max 2 places)', MATRIX: 'Matrix match' };
    function loadExcelJS() {
        if (g.ExcelJS) return Promise.resolve();
        return new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'; sc.onload = res; sc.onerror = () => rej(new Error('the Excel tool could not be loaded (internet?)')); document.head.appendChild(sc); });
    }
    const layoutSig = () => JSON.stringify(S.plan.omr.types) + '|' + S.plan.total + '|' + S.plan.sections.map(x => x.start + '-' + x.end).join(',');
    function xlRows() {
        const out = [];
        S.plan.sections.forEach(sec => { for (let q = sec.start; q <= sec.end; q++) {
            if (sec.type === 'MATRIX') { const { rows, cols } = matrixInfo(q), m = ExamScore.matrixOf(S.answers[q] || ''); rows.forEach(r => out.push({ q, row: r, sec, cols, v: m[r] || '' })); }
            else out.push({ q, row: '', sec, v: S.answers[q] || '' });
        } });
        return out;
    }
    async function template() {
        await loadExcelJS();
        const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Answer key', { views: [{ state: 'frozen', ySplit: 5 }] }), lists = wb.addWorksheet('Lists'), meta = wb.addWorksheet('_meta');
        lists.state = 'veryHidden'; meta.state = 'veryHidden';
        const code = (S.pgs[0] && (S.pgs[0].combinedCode || S.pgs[0].groupKey)) || '';
        meta.getCell('A1').value = JSON.stringify({ v: 1, pattern: S.pattern.id, series: S.series, sig: layoutSig(), code });
        // the dropdown lists (on a hidden sheet: Excel's own list text is limited to 255 letters)
        const listRef = {}; let lc = 1;
        const addList = (name, vals) => { vals.forEach((v, i) => { lists.getCell(i + 1, lc).value = v; }); const L = lists.getColumn(lc).letter; listRef[name] = `Lists!$${L}$1:$${L}$${vals.length}`; lc++; };
        addList('SINGLE', ['A', 'B', 'C', 'D']); addList('MULTI', MULTI_OPTS); addList('BONUS', ['Bonus to everyone', 'Bonus if attempted', 'Dropped']);
        const rowsAll = xlRows();
        rowsAll.forEach(r => { if (r.cols && !listRef['MX' + r.cols]) addList('MX' + r.cols, combos(r.cols)); });
        ws.columns = [{ width: 8 }, { width: 7 }, { width: 18 }, { width: 22 }, { width: 22 }, { width: 16 }, { width: 22 }, { width: 46 }];
        ws.mergeCells('A1:H1'); ws.getCell('A1').value = `${S.pattern.name} · Series ${S.series} · Answer key`;
        ws.getCell('A1').font = { bold: true, size: 15, color: { argb: 'FF312E81' } };
        ws.mergeCells('A2:H2'); ws.getCell('A2').value = `${code} · ${S.plan.total} questions · fill the yellow ANSWER column (and Bonus / drop if needed), then upload this file in the pattern key form`;
        ws.getCell('A2').font = { italic: true, size: 10, color: { argb: 'FF475569' } };
        ws.mergeCells('A3:H3'); ws.getCell('A3').value = 'Single / Multiple / Matrix: choose from the dropdown. Integer: a whole number. Decimal: up to 2 decimal places (e.g. 2.25, -0.5).';
        ws.getCell('A3').font = { size: 10, color: { argb: 'FF475569' } };
        const head = ws.getRow(5);
        ['Q No', 'Row', 'Subject', 'Section', 'Question type', 'ANSWER', 'Bonus / drop', 'Marks'].forEach((h, i) => { head.getCell(i + 1).value = h; });
        head.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4338CA' } }; c.alignment = { horizontal: 'center', vertical: 'middle' }; });
        head.height = 22;
        const bc = {}; ['ALL', 'ATTEMPTED', 'DROP'].forEach(k => akParseRanges(S.bonus[k] || '').forEach(q => { bc[q] = k; }));
        const BTXT = { ALL: 'Bonus to everyone', ATTEMPTED: 'Bonus if attempted', DROP: 'Dropped' };
        const edge = { style: 'thin', color: { argb: 'FFF59E0B' } };
        let rn = 6, band = 0, lastSec = null;
        rowsAll.forEach(r => {
            if (r.sec !== lastSec) { band ^= 1; lastSec = r.sec; }
            const st = S.plan.structure.find(x => r.q >= x.start && r.q <= x.end) || {};
            const marks = [r.sec.type === 'MATRIX' && st.perRow ? `+${st.rowMarks} per row` : `+${st.correctMarks}`, st.partialMarks ? `partial ${st.partialMarks}/option` : '', st.wrongMarks ? `${st.wrongMarks} wrong` : '', r.sec.attempt ? `attempt any ${r.sec.attempt} of Q${r.sec.start}–${r.sec.end}` : ''].filter(Boolean).join(' · ');
            const numeric = r.sec.type === 'INTEGER' || r.sec.type === 'DECIMAL';
            const first = !r.row || r.row === 'A';
            const row = ws.getRow(rn);
            row.values = [first ? r.q : '', r.row, r.sec.subject, r.sec.name, XL_TYPES[r.sec.type], numeric && r.v !== '' && /^-?\d+(\.\d+)?$/.test(r.v) ? Number(r.v) : r.v, first ? (BTXT[bc[r.q]] || '') : '', first ? marks : ''];
            row.getCell(1).value = r.q;                            // the question number on every row (matrix rows too): read back by it
            if (!first) row.getCell(1).font = { color: { argb: 'FF94A3B8' } };
            for (let i = 1; i <= 8; i++) { const c = row.getCell(i); c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: band ? 'FFF8FAFC' : 'FFEEF2FF' } }; c.border = { bottom: { style: 'hair', color: { argb: 'FFCBD5E1' } } }; c.protection = { locked: true }; }
            const a = row.getCell(6), ref = 'F' + rn;
            a.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } }; a.font = { bold: true, size: 12 }; a.alignment = { horizontal: 'center' }; a.protection = { locked: false };
            a.border = { top: edge, bottom: edge, left: edge, right: edge };
            if (r.sec.type === 'SINGLE') a.dataValidation = { type: 'list', allowBlank: true, formulae: [listRef.SINGLE], showErrorMessage: true, errorTitle: 'Single correct', error: 'Choose A, B, C or D from the list' };
            else if (r.sec.type === 'MULTI') a.dataValidation = { type: 'list', allowBlank: true, formulae: [listRef.MULTI], showErrorMessage: true, errorTitle: 'One or more correct', error: 'Choose the right options from the list (e.g. ACD)' };
            else if (r.sec.type === 'MATRIX') a.dataValidation = { type: 'list', allowBlank: true, formulae: [listRef['MX' + r.cols]], showErrorMessage: true, errorTitle: 'Matrix row ' + r.row, error: 'Choose the matching columns from the list (e.g. PQ)' };
            else if (r.sec.type === 'INTEGER') { a.dataValidation = { type: 'custom', allowBlank: true, formulae: [`OR(ISBLANK(${ref}),AND(ISNUMBER(${ref}),INT(${ref})=${ref}))`], showErrorMessage: true, errorStyle: 'warning', errorTitle: 'Integer', error: 'A whole number (e.g. 25). For "24 or 25" type 24|25 and press Yes.' }; a.numFmt = '0'; }
            else { a.dataValidation = { type: 'custom', allowBlank: true, formulae: [`OR(ISBLANK(${ref}),AND(ISNUMBER(${ref}),ROUND(${ref},2)=${ref}))`], showErrorMessage: true, errorStyle: 'warning', errorTitle: 'Decimal', error: 'A number with at most 2 decimal places (e.g. 2.25 or -0.5). For a range type 1.20..1.30 and press Yes.' }; a.numFmt = 'General'; }
            if (first) { const b = row.getCell(7); b.protection = { locked: false }; b.dataValidation = { type: 'list', allowBlank: true, formulae: [listRef.BONUS], showErrorMessage: true, error: 'Choose from the list or leave it blank' }; }
            rn++;
        });
        await ws.protect('', { selectLockedCells: true, selectUnlockedCells: true, formatColumns: true });
        const buf = await wb.xlsx.writeBuffer();
        const name = `Answer key ${S.pattern.code || S.pattern.name} Series ${S.series} ${code}`.replace(/[^a-zA-Z0-9_\- ]+/g, '_').trim() + '.xlsx';
        const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    async function readFilled(file) {
        if (typeof XLSX === 'undefined') throw new Error('the Excel reader is not loaded');
        const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
        let meta = null; try { meta = JSON.parse(String((wb.Sheets._meta && wb.Sheets._meta.A1 && wb.Sheets._meta.A1.v) || '')); } catch (e) { }
        if (!meta) return readPlain(wb);
        if (meta.pattern !== S.pattern.id) return alert('This is not the answer key template of this pattern. Download the template here (📥 Excel template), fill it and upload that file.');
        if (meta.series !== S.series) return alert(`This file is for Series ${meta.series}, but this upload is Series ${S.series}. Open the Series ${meta.series} upload's answer key, or download the Series ${S.series} template.`);
        if (meta.sig !== layoutSig()) return alert('The pattern (sections / question types / series order) was changed after this template was made. Download the template again and copy the answers into it.');
        const ws = wb.Sheets['Answer key']; if (!ws) throw new Error('the sheet "Answer key" is missing');
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }).slice(5);
        const ans = {}, mx = {}, bonus = { ALL: [], ATTEMPTED: [], DROP: [] }, BK = { 'BONUS TO EVERYONE': 'ALL', 'BONUS IF ATTEMPTED': 'ATTEMPTED', 'DROPPED': 'DROP' };
        rows.forEach(r => {
            const q = parseInt(r[0], 10); if (!(q >= 1 && q <= S.plan.total)) return;
            const row = String(r[1] || '').trim().toUpperCase(), raw = r[5];
            const v = typeof raw === 'number' ? String(Math.round(raw * 100) / 100) : String(raw == null ? '' : raw).trim().toUpperCase();
            if (row) { if (v) (mx[q] = mx[q] || {})[row] = [...new Set(v.replace(/[^P-W]/g, '').split(''))].sort().join(''); }
            else if (v) ans[q] = letterAns(q, v);
            const b = BK[String(r[6] || '').trim().toUpperCase()]; if (b && !bonus[b].includes(q)) bonus[b].push(q);
        });
        Object.keys(mx).forEach(q => { const m = mx[q]; ans[q] = Object.keys(m).sort().filter(r => m[r]).map(r => r + ':' + m[r]).join(','); if (!ans[q]) delete ans[q]; });
        S.answers = {}; Object.keys(ans).forEach(q => { S.answers[+q] = ans[q]; });
        S.bonus = { ALL: bonus.ALL.join(','), ATTEMPTED: bonus.ATTEMPTED.join(','), DROP: bonus.DROP.join(',') };
        S.dirty = true; draw();
        const c = check();
        alert(`📤 ${Object.keys(ans).length} of ${S.plan.total} answers read from the Excel file.\n${c && c.errors.length ? 'Some need fixing: see the red lines at the bottom.' : 'Check them on screen, then press 💾 Save.'}`);
    }

    // a typed or pasted answer of a lettered question: "b, d" → "BD" (single: one letter); numbers as they are
    function letterAns(q, v) {
        const sec = secOf(q); if (!sec) return v;
        if (sec.type === 'SINGLE' && /^[A-D]$/.test(v.replace(/[^A-Z]/g, ''))) return v.replace(/[^A-Z]/g, '');
        if (sec.type === 'MULTI' && /^[A-D](\s*[,;/&+ ]?\s*[A-D])*$/.test(v)) return [...new Set(v.replace(/[^A-D]/g, '').split(''))].sort().join('');
        return v;
    }
    // a plain answer-key Excel (not the template): Q number in the first column, the answer in the next one,
    // one sheet per series ("Set - 1", "Series B" …). Matrix questions need the template.
    function readPlain(wb) {
        const idx = S.series.charCodeAt(0) - 64;
        const keyOf = (n) => { const t = String(n).toUpperCase().replace(/[^A-Z0-9]/g, ' ').trim(), m = t.match(/(?:^|\s)([A-D]|[1-4])$/); return m ? (/\d/.test(m[1]) ? +m[1] : m[1].charCodeAt(0) - 64) : 0; };
        const readSheet = (name) => {
            const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }), out = {};
            rows.forEach(r => { const q = typeof r[0] === 'number' ? r[0] : (/^\s*Q?\s*(\d+)\s*\.?\s*$/i.exec(String(r[0])) || [])[1];
                const n = +q; if (!(n >= 1 && n === Math.floor(n))) return;
                const raw = r.slice(1).find(x => x !== '' && x != null); if (raw === undefined) return;
                out[n] = typeof raw === 'number' ? String(Math.round(raw * 100) / 100) : String(raw).trim().toUpperCase(); });
            return out;
        };
        const sheets = wb.SheetNames.filter(n => !/^_|^LISTS$/i.test(n)).map(n => ({ n, a: readSheet(n) })).filter(x => Object.keys(x.a).length);
        if (!sheets.length) return alert('No answers found. Put the question number in column A and its answer in column B (one sheet per series), or use 📥 Excel template.');
        // several sheets: always asked which one is this series (the sheet whose name ends in the series' letter /
        // number is filled in already, e.g. "Set - 2" for Series B)
        let pick = sheets.length === 1 ? sheets[0] : null;
        if (!pick) {
            const guess = sheets.findIndex(x => keyOf(x.n) === idx);
            const ch = prompt(`This file has ${sheets.length} sheets. Which one is the key of SERIES ${S.series}?\n\n` + sheets.map((x, i) => `${i + 1}. ${x.n}  (${Object.keys(x.a).length} answers)`).join('\n') + '\n\nType its number:', guess >= 0 ? String(guess + 1) : '');
            pick = ch && sheets[(+ch || 0) - 1]; if (!pick) return;
        }
        if (S.plan.sections.some(x => x.type === 'MATRIX')) return alert('This pattern has matrix-match questions: use 📥 Excel template for it.');
        const qs = Object.keys(pick.a).map(Number), extra = qs.filter(q => q > S.plan.total);
        S.answers = {}; qs.filter(q => q <= S.plan.total).forEach(q => { S.answers[q] = letterAns(q, pick.a[q]); });
        S.dirty = true; draw();
        const c = check();
        alert(`📤 ${Object.keys(S.answers).length} of ${S.plan.total} answers read from the sheet "${pick.n}" for Series ${S.series}.` + (extra.length ? `\n⚠️ Q${extra.join(', ')} are beyond the ${S.plan.total} questions of this pattern: left out.` : '')
            + `\n${c && c.errors.length ? 'Some need fixing: see the red lines at the bottom.' : 'Check them on screen, then press 💾 Save.'}`);
    }

    // the section order a series' PDF must follow (Manage Uploads shows it when a pattern paper is uploaded)
    function orderHtml(p, L, subjects) {
        return MinervaPatterns.seriesPlan(p, L, subjects).sections.map(x => `<div class="flex gap-2"><span class="w-16 shrink-0 font-black text-slate-800">Q${x.start}${x.end > x.start ? '–' + x.end : ''}</span><span>${MinervaPatterns.isOpen(p) ? '' : esc(x.subject) + ' · '}${esc(x.name)} <span class="text-slate-500">(${x.count} × ${esc((MinervaPatterns.TYPES[x.type] || {}).short || x.type)})</span></span></div>`).join('');
    }

    // ---------- OMR preview ----------
    function layoutOf() {
        const cnt = MinervaPatterns.seriesCount(S.pattern), specs = fittedSpecs(), fp = fittedPlan();
        const differ = Object.keys(specs).some(L => JSON.stringify(specs[L]) !== JSON.stringify(specs.A));
        return MinervaOMR.layout({ questions: MinervaOMR.questionsOf(fp.omr), numericDigits: fp.omr.numericDigits, rollDigits: 10, mcqLabels: 'ABCD', seriesBox: cnt > 1,
            choiceNotes: g.ExamScore ? ExamScore.choiceNotes(S.plan.choiceRules) : [], ...(differ ? { seriesLabel: S.series } : {}) });
    }
    function preview(filled) {
        const c = compute(), ans = {};
        const lay = layoutOf();
        if (!lay.fits) return alert(lay.reason || 'The questions do not fit on one A4 sheet.');
        // a range / choice of numbers shows its first value on the sheet
        Object.keys(c.answers).forEach(q => { ans[q] = String(c.answers[q]).split('|')[0].split('..')[0]; });
        const code = (S.pgs[0] && (S.pgs[0].combinedCode || S.pgs[0].groupKey)) || '';
        const data = filled ? { name: 'ANSWER KEY · SERIES ' + S.series, paperCode: code, qrText: '' } : { blank: true, branchName: (g.ExamCtx && ExamCtx.branch && ExamCtx.branch.name) || (typeof activeCenter !== 'undefined' ? activeCenter : '') };
        const fill = filled ? { answers: ans } : null;
        const svg = MinervaOMR.render(lay, data, fill);
        try { akPreviewSvg = svg; akPreviewSheet = { layout: lay, data, fill }; } catch (e) { }     // 🖨 Print makes an A4 PDF of this sheet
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
        if (S.blocked) return alert('🔒 This paper already has its answer key in the Excel window. Change it there.');
        if (S.savedOtherLayout && prompt('This REPLACES the answer key saved earlier for this paper (it is not shown in this form).\nType REPLACE to continue:') !== 'REPLACE') return;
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
            const fp = fittedPlan(), specs = fittedSpecs();       // the OMR fits this key's answers (boxes, − sign, decimals)
            const omr = { ...fp.omr, seriesSpecs: specs };
            const pattern = { id: S.pattern.id, name: S.pattern.name, code: S.pattern.code || '', series: ser, order: MinervaPatterns.seriesOrder(S.pattern, ser) };
            const examDate = akDate();
            const keyDoc = { groupKey: group.groupKey, date: examDate, answers: c.answers, omr, marking: null, subjectRanges: S.plan.subjectRanges, structure: fp.structure,
                bonusConfig: c.bonusConfig, choiceRules: S.plan.choiceRules, paperGroupIds: pgs.map(p => p.id), series: ser, pattern, updatedAt: Date.now(), updatedBy: who };
            for (const coll of akBranches(group).map(br => akColl('answer_keys', br))) await coll.doc(group.groupKey).set(keyDoc);
            for (const pg of pgs) {
                const payload = { groupKey: pg.groupKey || '', combinedCode: pg.combinedCode || '', date: pg.date || examDate, series: ser, paperGroupId: pg.id,
                    structure: fp.structure, answers: c.answers, bonusConfig: c.bonusConfig, choiceRules: S.plan.choiceRules, omr, marking: null, subjectRanges: S.plan.subjectRanges,
                    pattern, omrVersion: 2, source: 'pattern-form', answerKeyId: group.groupKey, updatedAt: Date.now(), updatedBy: who };
                const ref = db.collection('exam_answer_keys').doc(pg._masterId);
                if (pg._keyExists) await ref.update(payload); else await ref.set(payload);
            }
            if (g.PaperPublish) PaperPublish.clearCache();
            const rescored = await akRescoreSaved(pgs.map(p => p.id), { structure: fp.structure, answers: c.answers, bonusConfig: c.bonusConfig, choiceRules: S.plan.choiceRules }, who, ser);
            S.dirty = false;
            alert(`✅ ${MinervaPatterns.seriesCount(S.pattern) > 1 ? 'Series ' + ser + ' key' : 'Answer key'} saved.${rescored ? `\n${rescored} saved result(s) worked out again with this key.` : ''}\nUsed by the OMR sheets, OMR checking and the evaluator for ${pgs.length} paper group(s).`);
            document.getElementById('pk-modal').remove();
            if (typeof closeAnswerKeyModal === 'function') closeAnswerKeyModal();
            if (typeof akRefreshList === 'function') akRefreshList();
            if (typeof window._akOnSaved === 'function') window._akOnSaved();
        } catch (e) { console.error(e); alert('Could not save: ' + e.message); }
        finally { if (document.getElementById('pk-save')) { b.disabled = false; b.textContent = orig; } }
    }

    g.MinervaPatternKey = { offer, patternOf, orderHtml, _numOk: numOk, _test: { set: (x) => { S = x; }, get: () => S, compute, fittedPlan, fittedSpecs, readPlain } };
})(window);
