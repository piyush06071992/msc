// Exam Patterns (admin-exam → Settings → 📐 Exam Patterns)
// The admin describes a kind of exam once: its name (any, e.g. "JEE Main – Foundation"), paper style,
// duration, subjects in order, the sections of every subject (question type, number of questions,
// attempt any N, marking) and special instructions. Nothing else reads these yet: later the staging,
// answer keys, OMR sheets and the evaluator take their format from here. The timetable's OT / UT stay as they are.
// Saved in exam_settings/exam_patterns: { patterns: { <id>: pattern }, log: [ { at, by, id, name, action, changes } ] }
(function (g) {
    'use strict';
    const DOC = () => firebase.firestore().collection('exam_settings').doc('exam_patterns');

    // ---------- question types ----------
    // marks: the fields shown for the type (all positive numbers; "wrong" is taken off)
    const TYPES = {
        SINGLE: { label: 'Single correct (MCQ)', short: 'Single', omr: '4 bubbles, one answer', marks: { correct: 4, wrong: 1 } },
        MULTI: { label: 'One or more correct', short: 'Multiple', omr: '4 bubbles, one or more answers', marks: { correct: 4, partial: 1, wrong: 2 } },
        INTEGER: { label: 'Numerical: integer', short: 'Integer', omr: 'digit boxes', marks: { correct: 4, wrong: 0 }, digits: 4 },
        DECIMAL: { label: 'Numerical: decimal', short: 'Decimal', omr: 'digit boxes with a decimal point', marks: { correct: 4, wrong: 0 }, digits: 4, decimals: 2 },
        MATRIX: { label: 'Matrix match (grid)', short: 'Matrix', omr: 'rows × columns grid', marks: { correct: 3, wrong: 1 }, rows: 4, cols: 5 },
        SUBJECTIVE: { label: 'Subjective (written)', short: 'Subjective', omr: 'no OMR, marks entered by the teacher', marks: { correct: 5 } }
    };
    const MARK_LABEL = { correct: 'Correct +', partial: 'Partial + (per right option)', wrong: 'Wrong −' };

    // ---------- ready-made starting points (every field can be changed) ----------
    const sec = (name, type, count, extra) => Object.assign({ name, type, count, attempt: 0, paragraph: false, marks: { ...TYPES[type].marks } }, TYPES[type].digits ? { digits: TYPES[type].digits } : {}, TYPES[type].decimals ? { decimals: TYPES[type].decimals } : {}, TYPES[type].rows ? { rows: TYPES[type].rows, cols: TYPES[type].cols } : {}, extra || {});
    // a new pattern starts empty: the admin defines every subject, section and mark
    const blank = () => ({ name: '', style: 'OBJECTIVE', duration: '', numbering: 'CONTINUOUS', instructions: '', subjects: [{ name: '', sections: [sec('Section A', 'SINGLE', '')] }] });

    // ---------- ready patterns (open in the editor; the admin checks and saves) ----------
    const mk = (marks) => ({ marks });
    const TEMPLATES = {
        JEE_MAIN: () => ({ name: 'JEE Main', style: 'OBJECTIVE', duration: 180, numbering: 'CONTINUOUS',
            instructions: 'Options A B C D. Section A: single correct (+4 / −1). Section B: numerical answer (+4 / −1).',
            subjects: ['Physics', 'Chemistry', 'Mathematics'].map(n => ({ name: n, sections: [
                sec('Section A', 'SINGLE', 20, mk({ correct: 4, wrong: 1 })),
                sec('Section B', 'INTEGER', 5, mk({ correct: 4, wrong: 1 }))] })) }),
        NEET: () => ({ name: 'NEET', style: 'OBJECTIVE', duration: 180, numbering: 'CONTINUOUS',
            instructions: 'Options 1 2 3 4. Single correct: +4 / −1.',
            subjects: [['Physics', 45], ['Chemistry', 45], ['Biology', 90]].map(([n, c]) => ({ name: n, sections: [sec('Section A', 'SINGLE', c, mk({ correct: 4, wrong: 1 }))] })) }),
        // as the mp.minerva.academy JEE Advanced paper: per subject 4 single + 5 one-or-more + 5 numerical + 2 numerical
        JEE_ADV: () => ({ name: 'JEE Advanced', style: 'OBJECTIVE', duration: 180, numbering: 'CONTINUOUS',
            instructions: 'Options A B C D.\nSection 1: single correct (+3 / −1).\nSection 2: one or more correct (+4 all correct, +1 each right option when no wrong option is marked, −2 any wrong).\nSection 3: numerical value, up to 3 decimal places (+4 / 0).\nSection 4: numerical value (+2 / 0).',
            subjects: ['Mathematics', 'Physics', 'Chemistry'].map(n => ({ name: n, sections: [
                sec('Section 1', 'SINGLE', 4, mk({ correct: 3, wrong: 1 })),
                sec('Section 2', 'MULTI', 5, mk({ correct: 4, partial: 1, wrong: 2 })),
                sec('Section 3', 'DECIMAL', 5, { marks: { correct: 4, wrong: 0 }, digits: 7, decimals: 3 }),
                sec('Section 4', 'INTEGER', 2, { marks: { correct: 2, wrong: 0 }, digits: 4 })] })) })
    };
    const TEMPLATE_INFO = [['JEE_MAIN', 'JEE Main', '75 Q · 300 marks · A B C D'], ['NEET', 'NEET', '180 Q · 720 marks · 1 2 3 4'], ['JEE_ADV', 'JEE Advanced', '48 Q · 168 marks · as the Minerva paper']];
    // the template's subject names → the names used in Manage Classes (Maths / Mathematics, Bio / Biology …)
    function fitSubjects(p) {
        if (!subjectList || !subjectList.length) return p;
        const key = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
        const alias = { mathematics: ['maths', 'math', 'mathematics'], biology: ['biology', 'bio'], physics: ['physics', 'phy'], chemistry: ['chemistry', 'chem'] };
        p.subjects.forEach(s => {
            const want = alias[key(s.name)] || [key(s.name)];
            const hit = subjectList.find(x => want.includes(key(x))) || subjectList.find(x => want.some(w => key(x).startsWith(w)));
            if (hit) s.name = hit;
        });
        return p;
    }

    // ---------- reading, saving ----------
    async function list() {
        const d = await DOC().get();
        const p = (d.exists && d.data().patterns) || {};
        return Object.keys(p).map(id => ({ id, ...p[id] })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    }
    async function get(id) { const all = await list(); return all.find(p => p.id === id) || null; }

    // totals of one pattern: questions on paper, questions to attempt, maximum marks
    function totals(p) {
        let questions = 0, attempt = 0, marks = 0;
        (p.subjects || []).forEach(s => (s.sections || []).forEach(x => {
            const n = +x.count || 0, a = +x.attempt > 0 && +x.attempt < n ? +x.attempt : n;
            const full = x.type === 'MATRIX' && x.perRow ? (+x.marks.correct || 0) * (+x.rows || 0) : (+x.marks.correct || 0);
            questions += n; attempt += a; marks += a * full;
        }));
        return { questions, attempt, marks };
    }
    // question numbers of every section ("Q1–20")
    function numbers(p) {
        const out = []; let q = 0;
        (p.subjects || []).forEach((s, si) => {
            if (p.numbering === 'PER_SUBJECT') q = 0;
            out[si] = (s.sections || []).map(x => { const n = +x.count || 0, from = q + 1; q += n; return n ? (n === 1 ? 'Q' + from : `Q${from}–${q}`) : '—'; });
        });
        return out;
    }

    function clean(p) {
        const num = (v, d) => { const n = parseFloat(v); return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : d; };
        const int = (v, d) => { const n = parseInt(v, 10); return isFinite(n) && n >= 0 ? n : d; };
        return {
            name: String(p.name || '').trim().replace(/\s+/g, ' ').slice(0, 80),
            style: ['OBJECTIVE', 'SUBJECTIVE', 'MIXED'].includes(p.style) ? p.style : 'OBJECTIVE',
            duration: int(p.duration, 0),
            numbering: p.numbering === 'PER_SUBJECT' ? 'PER_SUBJECT' : 'CONTINUOUS',
            instructions: String(p.instructions || '').slice(0, 4000),
            subjects: (p.subjects || []).map(s => ({
                name: String(s.name || '').trim().replace(/\s+/g, ' ').slice(0, 60),
                sections: (s.sections || []).map(x => {
                    const t = TYPES[x.type] ? x.type : 'SINGLE', marks = {};
                    Object.keys(TYPES[t].marks).forEach(k => { marks[k] = num(x.marks && x.marks[k], TYPES[t].marks[k]); });
                    const o = { name: String(x.name || '').trim().slice(0, 60), type: t, count: int(x.count, 0), attempt: int(x.attempt, 0), paragraph: !!x.paragraph, marks };
                    if (o.attempt >= o.count) o.attempt = 0;
                    if (t === 'INTEGER' || t === 'DECIMAL') o.digits = Math.min(8, Math.max(4, int(x.digits, 4)));   // OMR: never fewer than 4 answer boxes
                    if (t === 'DECIMAL') { o.decimals = Math.min(4, Math.max(1, int(x.decimals, 2))); o.negative = !!x.negative; }
                    if (t === 'MATRIX') { o.rows = Math.min(6, Math.max(2, int(x.rows, 4))); o.cols = Math.min(8, Math.max(2, int(x.cols, 5))); o.perRow = !!x.perRow; }
                    return o;
                })
            }))
        };
    }
    function problems(p, all, id) {
        const out = [];
        if (!p.name) out.push('Give the pattern a name.');
        else if (all.some(x => x.id !== id && !x.archived && String(x.name).toLowerCase() === p.name.toLowerCase())) out.push(`A pattern called "${p.name}" already exists.`);
        if (!p.duration) out.push('Enter the duration in minutes.');
        if (!p.subjects.length) out.push('Add at least one subject.');
        const seen = new Set();
        p.subjects.forEach((s, i) => {
            if (!s.name) out.push(`Subject ${i + 1}: choose a subject.`);
            else if (seen.has(s.name.toLowerCase())) out.push(`${s.name} is listed twice.`); else seen.add(s.name.toLowerCase());
            if (!s.sections.length) out.push(`${s.name || 'Subject ' + (i + 1)}: add at least one section.`);
            s.sections.forEach((x, j) => { if (!x.count) out.push(`${s.name || 'Subject ' + (i + 1)} · ${x.name || 'section ' + (j + 1)}: number of questions is 0.`); });
        });
        if (p.style === 'OBJECTIVE' && p.subjects.some(s => s.sections.some(x => x.type === 'SUBJECTIVE'))) out.push('An objective paper has a subjective section: choose "Mixed" or change the section.');
        if (p.style === 'SUBJECTIVE' && p.subjects.some(s => s.sections.some(x => x.type !== 'SUBJECTIVE'))) out.push('A subjective paper has objective sections: choose "Mixed" or change the sections.');
        return out;
    }

    // what changed, in words ("Physics · Section B: questions 5 → 10")
    function describeChanges(a, b) {
        if (!a) return ['created'];
        const out = [], f = (k, x, y, label) => { if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${label || k}: ${fmt(x)} → ${fmt(y)}`); };
        const fmt = (v) => v === undefined || v === '' ? '—' : typeof v === 'object' ? Object.keys(v).map(k => k + ' ' + v[k]).join(', ') : String(v);
        f('name', a.name, b.name, 'Name'); f('style', a.style, b.style, 'Paper style'); f('duration', a.duration, b.duration, 'Duration (min)');
        f('numbering', a.numbering, b.numbering, 'Numbering');
        if ((a.instructions || '') !== (b.instructions || '')) out.push('Special instructions changed');
        const an = (a.subjects || []).map(s => s.name), bn = (b.subjects || []).map(s => s.name);
        bn.filter(n => !an.includes(n)).forEach(n => out.push(`Subject added: ${n}`));
        an.filter(n => !bn.includes(n)).forEach(n => out.push(`Subject removed: ${n}`));
        if (an.filter(n => bn.includes(n)).join('|') !== bn.filter(n => an.includes(n)).join('|')) out.push(`Subject order: ${bn.join(' → ')}`);
        (b.subjects || []).forEach(s => {
            const o = (a.subjects || []).find(x => x.name === s.name); if (!o) return;
            const len = Math.max(o.sections.length, s.sections.length);
            for (let i = 0; i < len; i++) {
                const x = o.sections[i], y = s.sections[i], tag = `${s.name} · ${(y || x).name || 'section ' + (i + 1)}`;
                if (!x) { out.push(`${tag}: added (${y.count} × ${TYPES[y.type].short})`); continue; }
                if (!y) { out.push(`${tag}: removed`); continue; }
                ['name', 'type', 'count', 'attempt', 'paragraph', 'marks', 'digits', 'decimals', 'negative', 'rows', 'cols', 'perRow'].forEach(k => f(k, x[k], y[k], `${tag}: ${k}`));
            }
        });
        return out.length ? out : ['saved (no change)'];
    }

    async function save(id, pattern, who, action) {
        const ref = DOC(), by = (who && (who.name || who.email)) || 'Admin';
        return firebase.firestore().runTransaction(async tx => {
            const d = await tx.get(ref), cur = (d.exists && d.data()) || {}, pats = cur.patterns || {};
            const before = pats[id] || null, now = Date.now();
            const next = action === 'archive' || action === 'restore' ? { ...before, archived: action === 'archive' }
                : { ...pattern, archived: before ? !!before.archived : false, createdAt: before ? before.createdAt : now, createdBy: before ? before.createdBy : by };
            next.updatedAt = now; next.updatedBy = by;
            const changes = action === 'archive' ? ['archived'] : action === 'restore' ? ['restored'] : describeChanges(before, next);
            const log = [{ at: now, by, id, name: next.name, action: action || (before ? 'edited' : 'created'), changes }].concat(cur.log || []).slice(0, 200);
            tx.set(ref, { patterns: { ...pats, [id]: next }, log, updatedAt: now }, { merge: false });
            return next;
        });
    }

    // ---------- screen ----------
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fdt = (t) => t ? new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const STYLE = { OBJECTIVE: 'Objective', SUBJECTIVE: 'Subjective', MIXED: 'Mixed' };
    let opts = { canEdit: false, who: null };
    let subjectList = null;            // departments ticked for some section in Manage Classes (opts.subjects() gives them)

    function shell(id, inner, wide) {
        const old = document.getElementById(id); if (old) old.remove();
        const m = document.createElement('div'); m.id = id;
        m.className = 'fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[600] flex items-center justify-center p-2 sm:p-4';
        m.innerHTML = `<div class="bg-white w-full ${wide ? 'max-w-5xl' : 'max-w-3xl'} rounded-3xl shadow-2xl flex flex-col max-h-[94vh]">${inner}</div>`;
        document.body.appendChild(m); return m;
    }

    async function open(o) {
        opts = Object.assign({ canEdit: false, who: null }, o || {});
        if (typeof opts.subjects === 'function') { try { subjectList = (await opts.subjects()) || null; } catch (e) { console.warn('subjects', e); subjectList = null; } }
        else if (Array.isArray(opts.subjects)) subjectList = opts.subjects;
        const m = shell('xp-list', `<div class="p-5 border-b border-slate-100 flex items-start justify-between gap-3">
              <div><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600">All branches · ${opts.canEdit ? 'admin' : 'view only'}</div>
              <h3 class="text-xl font-black text-slate-900">📐 Exam Patterns</h3>
              <p class="text-[11px] font-bold text-slate-500 mt-0.5">The format of each kind of exam: subjects, sections, question types, marking and instructions. Timetable OT / UT stay as they are.</p></div>
              <button type="button" data-x class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 hover:bg-rose-100 font-black">✕</button></div>
            <div id="xp-body" class="p-5 overflow-y-auto flex-1 text-sm font-bold text-slate-500">Loading…</div>`);
        m.querySelector('[data-x]').onclick = () => m.remove();
        let all = [], log = [];
        try { const d = await DOC().get(); const v = (d.exists && d.data()) || {}; all = Object.keys(v.patterns || {}).map(id => ({ id, ...v.patterns[id] })).sort((a, b) => String(a.name).localeCompare(String(b.name))); log = v.log || []; }
        catch (e) { m.querySelector('#xp-body').innerHTML = `<div class="text-rose-700">Could not read the patterns: ${esc(e.message)}</div>`; return; }
        const live = all.filter(p => !p.archived), old = all.filter(p => p.archived);
        const card = (p) => {
            const t = totals(p);
            return `<div class="border-2 ${p.archived ? 'border-slate-200 bg-slate-50 opacity-70' : 'border-indigo-100'} rounded-2xl p-4">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <div><div class="text-base font-black text-slate-900">${esc(p.name)}</div>
                  <div class="text-[11px] font-black text-indigo-700 uppercase tracking-wide">${STYLE[p.style] || ''} · ${p.duration} min · ${t.questions} questions${t.attempt !== t.questions ? ' (attempt ' + t.attempt + ')' : ''} · ${t.marks} marks</div></div>
                  <div class="flex flex-wrap gap-1.5">
                    <button type="button" data-view="${p.id}" class="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[11px] font-black">👁 View</button>
                    ${opts.canEdit ? `${p.archived ? '' : `<button type="button" data-edit="${p.id}" class="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-black">✏️ Edit</button>`}
                    <button type="button" data-copy="${p.id}" class="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[11px] font-black">⧉ Copy</button>
                    <button type="button" data-arch="${p.id}" class="px-3 py-1.5 rounded-xl ${p.archived ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'} text-[11px] font-black">${p.archived ? '↩ Restore' : '🗄 Archive'}</button>` : ''}
                  </div></div>
                <div class="mt-2 flex flex-wrap gap-1.5">${(p.subjects || []).map(s => `<span class="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-lg text-[11px] font-black">${esc(s.name)}: ${(s.sections || []).map(x => x.count + ' ' + TYPES[x.type].short).join(' + ')}</span>`).join('')}</div>
                <div class="mt-1.5 text-[10px] font-bold text-slate-400">Last saved ${fdt(p.updatedAt)} by ${esc(p.updatedBy || '')}</div></div>`;
        };
        const body = m.querySelector('#xp-body');
        body.innerHTML = `
            ${opts.canEdit ? `<button type="button" data-new class="mb-2 w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black uppercase tracking-widest">➕ New pattern</button>
              <div class="mb-4 border-2 border-dashed border-indigo-200 rounded-2xl p-3"><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600 mb-2">Or start from a ready pattern (opens filled in: check it, then save)</div>
                <div class="grid sm:grid-cols-3 gap-2">${TEMPLATE_INFO.map(([k, n, d]) => { const made = live.some(x => String(x.name).toLowerCase() === n.toLowerCase());
                  return `<button type="button" data-tpl="${k}" class="text-left px-3 py-2.5 rounded-xl ${made ? 'bg-slate-50 text-slate-400' : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800'} border border-indigo-100"><div class="text-sm font-black">${n}${made ? ' ✓' : ''}</div><div class="text-[10px] font-bold">${made ? 'already saved: opens as a copy' : d}</div></button>`; }).join('')}</div></div>` : ''}
            <div class="grid gap-3">${live.map(card).join('') || '<div class="text-slate-400 font-bold">No patterns yet.</div>'}</div>
            ${old.length ? `<details class="mt-4"><summary class="cursor-pointer text-xs font-black text-slate-500 uppercase tracking-widest">🗄 Archived (${old.length})</summary><div class="grid gap-3 mt-2">${old.map(card).join('')}</div></details>` : ''}
            ${log.length ? `<details class="mt-4"><summary class="cursor-pointer text-xs font-black text-slate-500 uppercase tracking-widest">🕘 Change history (${log.length})</summary>
              <div class="mt-2 space-y-1.5">${log.slice(0, 100).map(l => `<div class="text-[11px] font-bold text-slate-600 border-l-4 border-slate-200 pl-2"><b class="text-slate-800">${esc(l.name)}</b> · ${esc(l.action)} · ${fdt(l.at)} · ${esc(l.by)}<br><span class="text-slate-500">${(l.changes || []).map(esc).join('<br>')}</span></div>`).join('')}</div></details>` : ''}`;
        body.querySelectorAll('[data-new]').forEach(b => b.onclick = () => editor(null, blank()));
        body.querySelectorAll('[data-tpl]').forEach(b => b.onclick = () => {
            const p = fitSubjects(TEMPLATES[b.dataset.tpl]());
            if (live.some(x => String(x.name).toLowerCase() === p.name.toLowerCase())) p.name += ' (copy)';
            editor(null, p);
        });
        body.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { const p = all.find(x => x.id === b.dataset.edit); editor(p.id, JSON.parse(JSON.stringify(p))); });
        body.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => { const p = JSON.parse(JSON.stringify(all.find(x => x.id === b.dataset.copy))); p.name = p.name + ' (copy)'; editor(null, p); });
        body.querySelectorAll('[data-view]').forEach(b => b.onclick = () => view(all.find(x => x.id === b.dataset.view)));
        body.querySelectorAll('[data-arch]').forEach(b => b.onclick = async () => {
            const p = all.find(x => x.id === b.dataset.arch), act = p.archived ? 'restore' : 'archive';
            if (act === 'archive' && !confirm(`Archive "${p.name}"? It is hidden from new exams; exams already using it are not changed. You can restore it later.`)) return;
            if (act === 'restore' && live.some(x => String(x.name).toLowerCase() === String(p.name).toLowerCase())) return alert(`A pattern called "${p.name}" already exists. Rename that one first.`);
            try { await save(p.id, null, opts.who, act); open(opts); } catch (e) { alert('Could not save: ' + e.message); }
        });
    }

    function view(p) {
        const t = totals(p), nums = numbers(p);
        const m = shell('xp-view', `<div class="p-5 border-b border-slate-100 flex items-start justify-between gap-3">
              <div><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600">${STYLE[p.style]} · ${p.duration} min · ${p.numbering === 'PER_SUBJECT' ? 'numbers restart per subject' : 'continuous numbers'}</div>
              <h3 class="text-xl font-black text-slate-900">${esc(p.name)}</h3>
              <div class="text-[11px] font-black text-slate-500">${t.questions} questions${t.attempt !== t.questions ? ' · attempt ' + t.attempt : ''} · maximum ${t.marks} marks</div></div>
              <button type="button" data-x class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 font-black">✕</button></div>
            <div class="p-5 overflow-y-auto flex-1 space-y-4">
              ${(p.subjects || []).map((s, si) => `<div><div class="text-sm font-black text-slate-900 mb-1">${esc(s.name)}</div>
                <table class="w-full text-left text-[12px]"><thead><tr class="text-[10px] uppercase tracking-widest text-slate-400"><th class="py-1 pr-2">Section</th><th class="pr-2">Questions</th><th class="pr-2">Type</th><th class="pr-2">Attempt</th><th>Marking</th></tr></thead><tbody>
                ${s.sections.map((x, i) => `<tr class="border-t border-slate-100 font-bold text-slate-700"><td class="py-1.5 pr-2">${esc(x.name)}${x.paragraph ? ' <span class="text-[10px] text-indigo-600">passage based</span>' : ''}</td><td class="pr-2">${nums[si][i]}</td><td class="pr-2">${TYPES[x.type].label}${x.type === 'INTEGER' ? ' (' + x.digits + ' OMR digits)' : x.type === 'DECIMAL' ? ' (' + x.digits + ' OMR digits, ' + x.decimals + ' places' + (x.negative ? ', may be negative' : '') + ')' : x.type === 'MATRIX' ? ' (' + x.rows + '×' + x.cols + (x.perRow ? ', marks per row' : '') + ')' : ''}</td><td class="pr-2">${x.attempt ? 'any ' + x.attempt + ' of ' + x.count : 'all'}</td><td>${markText(x)}</td></tr>`).join('')}
                </tbody></table></div>`).join('')}
              ${p.instructions ? `<div><div class="text-[11px] font-black uppercase tracking-widest text-slate-400 mb-1">Special instructions</div><div class="text-[12px] font-bold text-slate-700 whitespace-pre-wrap bg-amber-50 border border-amber-200 rounded-xl p-3">${esc(p.instructions)}</div></div>` : ''}
            </div>`);
        m.querySelector('[data-x]').onclick = () => m.remove();
    }
    function markText(x) {
        const k = x.marks || {};
        if (x.type === 'SUBJECTIVE') return `up to ${k.correct} marks each`;
        if (x.type === 'MULTI') return `+${k.correct} all correct · +${k.partial} each right option (none wrong) · −${k.wrong} any wrong`;
        if (x.type === 'MATRIX' && x.perRow) return `+${k.correct} each right row · −${k.wrong} each wrong row`;
        return `+${k.correct}${k.wrong ? ' / −' + k.wrong : ' / 0'}`;
    }

    // the editor works on a plain object (p) and redraws itself on every structural change
    function editor(id, p) {
        const m = shell('xp-edit', `<div class="p-4 sm:p-5 border-b border-slate-100 flex items-start justify-between gap-3">
              <div><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600">${id ? 'Edit pattern' : 'New pattern'}</div>
              <h3 class="text-xl font-black text-slate-900">📐 <span id="xp-title"></span></h3>
              <div id="xp-sum" class="text-[11px] font-black text-indigo-700"></div></div>
              <button type="button" data-x class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 font-black">✕</button></div>
            <div id="xp-form" class="p-4 sm:p-5 overflow-y-auto flex-1"></div>
            <div class="p-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <div id="xp-err" class="text-[11px] font-black text-rose-700 flex-1"></div>
              <div class="flex gap-2"><button type="button" data-x class="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-black uppercase">Cancel</button>
              <button type="button" id="xp-save" class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black uppercase">💾 Save pattern</button></div></div>`, true);
        m.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { if (confirm('Close without saving?')) m.remove(); });
        const form = m.querySelector('#xp-form');
        const inp = 'p-2 border-2 border-slate-200 rounded-xl font-bold text-sm focus:border-indigo-500 outline-none';
        const small = 'w-16 p-1.5 border-2 border-slate-200 rounded-lg font-black text-center text-sm focus:border-indigo-500 outline-none';

        const summary = () => {
            const t = totals(p);
            m.querySelector('#xp-title').textContent = p.name || 'Untitled pattern';
            m.querySelector('#xp-sum').textContent = `${t.questions} questions${t.attempt !== t.questions ? ' · attempt ' + t.attempt : ''} · maximum ${t.marks} marks · ${p.duration || 0} min`;
            const nums = numbers(p);
            form.querySelectorAll('[data-qn]').forEach(el => { const [a, b] = el.dataset.qn.split(':').map(Number); el.textContent = (nums[a] && nums[a][b]) || ''; });
        };
        const digitsInput = (x, si, i) => `<label class="text-[10px] font-black text-slate-500 uppercase" title="Answer boxes on the OMR sheet (at least 4)">OMR digits (min 4)<input type="number" min="4" max="8" value="${x.digits}" data-f="${si}:${i}:digits" class="${small} block mt-0.5"></label>`;
        const markInputs = (x, si, i) => Object.keys(TYPES[x.type].marks).map(k => `<label class="text-[10px] font-black text-slate-500 uppercase">${MARK_LABEL[k] && !(x.type === 'SUBJECTIVE') ? MARK_LABEL[k] : 'Max marks'}${x.type === 'MATRIX' && x.perRow && k !== 'partial' ? ' (row)' : ''}
                <input type="number" min="0" step="0.25" value="${x.marks[k]}" data-mark="${si}:${i}:${k}" class="${small} block mt-0.5"></label>`).join('');
        const extraInputs = (x, si, i) => x.type === 'INTEGER' ? digitsInput(x, si, i)
            : x.type === 'DECIMAL' ? `${digitsInput(x, si, i)}<label class="text-[10px] font-black text-slate-500 uppercase">Decimal places<input type="number" min="1" max="4" value="${x.decimals}" data-f="${si}:${i}:decimals" class="${small} block mt-0.5"></label>
                <label class="flex items-center gap-1 text-[11px] font-black text-slate-600 mt-4"><input type="checkbox" ${x.negative ? 'checked' : ''} data-fb="${si}:${i}:negative" class="w-4 h-4 accent-indigo-600"> may be negative</label>`
            : x.type === 'MATRIX' ? `<label class="text-[10px] font-black text-slate-500 uppercase">Rows<input type="number" min="2" max="6" value="${x.rows}" data-f="${si}:${i}:rows" class="${small} block mt-0.5"></label>
                <label class="text-[10px] font-black text-slate-500 uppercase">Columns<input type="number" min="2" max="8" value="${x.cols}" data-f="${si}:${i}:cols" class="${small} block mt-0.5"></label>
                <label class="flex items-center gap-1 text-[11px] font-black text-slate-600 mt-4"><input type="checkbox" ${x.perRow ? 'checked' : ''} data-fb="${si}:${i}:perRow" class="w-4 h-4 accent-indigo-600"> marks per row</label>` : '';

        const draw = () => {
            form.innerHTML = `
              <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">Pattern name<input id="xp-name" value="${esc(p.name)}" maxlength="80" placeholder="e.g. Foundation weekly test" class="${inp} w-full block mt-0.5"></label>
                <label class="text-[10px] font-black text-slate-500 uppercase">Paper style<select id="xp-style" class="${inp} w-full block mt-0.5">${Object.keys(STYLE).map(k => `<option value="${k}" ${p.style === k ? 'selected' : ''}>${STYLE[k]}</option>`).join('')}</select></label>
                <label class="text-[10px] font-black text-slate-500 uppercase">Duration (minutes)<input id="xp-dur" type="number" min="0" value="${p.duration}" class="${inp} w-full block mt-0.5"></label>
                <label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">Question numbers<select id="xp-numb" class="${inp} w-full block mt-0.5">
                  <option value="CONTINUOUS" ${p.numbering !== 'PER_SUBJECT' ? 'selected' : ''}>Continuous through the paper (1, 2, 3 … to the end)</option>
                  <option value="PER_SUBJECT" ${p.numbering === 'PER_SUBJECT' ? 'selected' : ''}>Restart in every subject (Physics 1–18, Chemistry 1–18 …)</option></select></label>
              </div>
              <div class="mt-5 space-y-4">${p.subjects.map((s, si) => `
                <div class="border-2 border-slate-200 rounded-2xl overflow-hidden">
                  <div class="bg-slate-50 p-3 flex flex-wrap items-center gap-2">
                    <span class="w-7 h-7 rounded-lg bg-indigo-600 text-white font-black text-xs flex items-center justify-center">${si + 1}</span>
                    ${subjectList ? `<select data-sname="${si}" class="${inp} flex-1 min-w-[10rem] ${s.name ? '' : 'border-amber-400'}"><option value="">— choose subject —</option>
                      ${(subjectList.some(x => x === s.name) || !s.name ? [] : [s.name]).map(x => `<option value="${esc(x)}" selected>${esc(x)} (not in any section now)</option>`).join('')}
                      ${subjectList.map(x => { const used = p.subjects.some((o, oi) => oi !== si && o.name === x); return `<option value="${esc(x)}" ${s.name === x ? 'selected' : ''} ${used ? 'disabled' : ''}>${esc(x)}${used ? ' (already added)' : ''}</option>`; }).join('')}</select>`
                    : `<input value="${esc(s.name)}" data-sname="${si}" placeholder="Subject name" maxlength="60" class="${inp} flex-1 min-w-[10rem]">`}
                    <button type="button" data-sup="${si}" ${si ? '' : 'disabled'} class="w-8 h-8 rounded-lg bg-white border border-slate-200 font-black disabled:opacity-30" title="Move up">↑</button>
                    <button type="button" data-sdown="${si}" ${si < p.subjects.length - 1 ? '' : 'disabled'} class="w-8 h-8 rounded-lg bg-white border border-slate-200 font-black disabled:opacity-30" title="Move down">↓</button>
                    <button type="button" data-sdel="${si}" class="px-2.5 h-8 rounded-lg bg-rose-50 text-rose-700 text-[11px] font-black">✕ Remove subject</button>
                  </div>
                  <div class="p-3 space-y-2">${s.sections.map((x, i) => `
                    <div class="border border-slate-200 rounded-xl p-3">
                      <div class="flex flex-wrap items-end gap-2">
                        <label class="text-[10px] font-black text-slate-500 uppercase">Section<input value="${esc(x.name)}" data-f="${si}:${i}:name" maxlength="60" class="${inp} block mt-0.5 w-40"></label>
                        <label class="text-[10px] font-black text-slate-500 uppercase">Question type<select data-type="${si}:${i}" class="${inp} block mt-0.5">${Object.keys(TYPES).map(k => `<option value="${k}" ${x.type === k ? 'selected' : ''}>${TYPES[k].label}</option>`).join('')}</select></label>
                        <label class="text-[10px] font-black text-slate-500 uppercase">Questions<input type="number" min="0" value="${x.count}" data-f="${si}:${i}:count" class="${small} block mt-0.5"></label>
                        <label class="text-[10px] font-black text-slate-500 uppercase">Attempt any<input type="number" min="0" value="${x.attempt || ''}" placeholder="all" data-f="${si}:${i}:attempt" class="${small} block mt-0.5"></label>
                        <span class="text-[11px] font-black text-indigo-700 pb-2" data-qn="${si}:${i}"></span>
                        <span class="flex-1"></span>
                        <button type="button" data-xdel="${si}:${i}" class="px-2 h-8 rounded-lg bg-rose-50 text-rose-700 text-[11px] font-black" title="Remove section">✕</button>
                      </div>
                      <div class="flex flex-wrap items-start gap-3 mt-2">${markInputs(x, si, i)}${extraInputs(x, si, i)}
                        <label class="flex items-center gap-1 text-[11px] font-black text-slate-600 mt-4"><input type="checkbox" ${x.paragraph ? 'checked' : ''} data-fb="${si}:${i}:paragraph" class="w-4 h-4 accent-indigo-600" title="One passage (paragraph) is given, and several questions of this section are asked from it"> passage based <span class="text-slate-400 font-bold normal-case">(questions from a given passage)</span></label>
                      </div>
                      <div class="text-[10px] font-bold text-slate-400 mt-1">OMR: ${TYPES[x.type].omr}</div>
                    </div>`).join('')}
                    <button type="button" data-xadd="${si}" class="w-full py-2 rounded-xl border-2 border-dashed border-slate-300 text-slate-500 hover:border-indigo-400 hover:text-indigo-700 text-xs font-black">➕ Add section to ${esc(s.name || 'this subject')}</button>
                  </div></div>`).join('')}
                <button type="button" id="xp-sadd" class="w-full py-3 rounded-2xl border-2 border-dashed border-indigo-300 text-indigo-700 hover:bg-indigo-50 text-sm font-black">➕ Add subject</button>
              </div>
              <label class="block mt-5 text-[10px] font-black text-slate-500 uppercase">Special instructions (printed on the paper's cover, shown before an online test)
                <textarea id="xp-ins" rows="5" maxlength="4000" class="${inp} w-full block mt-0.5 font-semibold">${esc(p.instructions)}</textarea></label>`;
            bind(); summary();
        };
        const at = (key) => { const [si, i, f] = key.split(':'); return { x: p.subjects[+si].sections[+i], f }; };
        const bind = () => {
            form.querySelector('#xp-name').oninput = (e) => { p.name = e.target.value; summary(); };
            form.querySelector('#xp-style').onchange = (e) => { p.style = e.target.value; };
            form.querySelector('#xp-dur').oninput = (e) => { p.duration = e.target.value; summary(); };
            form.querySelector('#xp-numb').onchange = (e) => { p.numbering = e.target.value; summary(); };
            form.querySelector('#xp-ins').oninput = (e) => { p.instructions = e.target.value; };
            form.querySelectorAll('[data-sname]').forEach(el => { if (el.tagName === 'SELECT') el.onchange = () => { p.subjects[+el.dataset.sname].name = el.value; draw(); }; else el.oninput = () => { p.subjects[+el.dataset.sname].name = el.value; }; });
            form.querySelectorAll('[data-f]').forEach(el => el.oninput = () => { const { x, f } = at(el.dataset.f); x[f] = el.value; summary(); });
            form.querySelectorAll('[data-fb]').forEach(el => el.onchange = () => { const { x, f } = at(el.dataset.fb); x[f] = el.checked; if (f === 'perRow') draw(); else summary(); });
            form.querySelectorAll('[data-mark]').forEach(el => el.oninput = () => { const [si, i, k] = el.dataset.mark.split(':'); p.subjects[+si].sections[+i].marks[k] = el.value; summary(); });
            form.querySelectorAll('[data-type]').forEach(el => el.onchange = () => {
                const [si, i] = el.dataset.type.split(':').map(Number), old = p.subjects[si].sections[i];
                p.subjects[si].sections[i] = sec(old.name, el.value, old.count, { attempt: old.attempt, paragraph: old.paragraph });
                if (el.value === 'SUBJECTIVE' && p.style === 'OBJECTIVE') p.style = 'MIXED';
                draw();
            });
            form.querySelectorAll('[data-xadd]').forEach(b => b.onclick = () => { const s = p.subjects[+b.dataset.xadd]; s.sections.push(sec('Section ' + String.fromCharCode(65 + s.sections.length), (s.sections[s.sections.length - 1] || {}).type || 'SINGLE', '')); draw(); });
            form.querySelectorAll('[data-xdel]').forEach(b => b.onclick = () => { const [si, i] = b.dataset.xdel.split(':').map(Number); p.subjects[si].sections.splice(i, 1); draw(); });
            form.querySelectorAll('[data-sdel]').forEach(b => b.onclick = () => { const si = +b.dataset.sdel; if (!confirm(`Remove ${p.subjects[si].name || 'this subject'} and its sections?`)) return; p.subjects.splice(si, 1); draw(); });
            form.querySelectorAll('[data-sup]').forEach(b => b.onclick = () => { const si = +b.dataset.sup; [p.subjects[si - 1], p.subjects[si]] = [p.subjects[si], p.subjects[si - 1]]; draw(); });
            form.querySelectorAll('[data-sdown]').forEach(b => b.onclick = () => { const si = +b.dataset.sdown; [p.subjects[si + 1], p.subjects[si]] = [p.subjects[si], p.subjects[si + 1]]; draw(); });
            form.querySelector('#xp-sadd').onclick = () => { const last = p.subjects[p.subjects.length - 1]; p.subjects.push({ name: '', sections: last ? JSON.parse(JSON.stringify(last.sections)) : [sec('Section A', 'SINGLE', '')] }); draw(); };
        };
        m.querySelector('#xp-save').onclick = async () => {
            if (!opts.canEdit) return alert('Only the admin can change exam patterns.');
            const c = clean(p), all = await list(), errs = problems(c, all, id);
            const box = m.querySelector('#xp-err');
            if (errs.length) { box.innerHTML = errs.map(esc).join('<br>'); return; }
            box.textContent = '';
            const pid = id || ('pat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
            const btn = m.querySelector('#xp-save'); btn.disabled = true; btn.textContent = 'Saving…';
            try { await save(pid, c, opts.who); m.remove(); open(opts); }
            catch (e) { btn.disabled = false; btn.textContent = '💾 Save pattern'; box.textContent = 'Could not save: ' + e.message; }
        };
        p.subjects = p.subjects || []; p.subjects.forEach(s => s.sections = (s.sections || []).map(x => Object.assign(sec(x.name, TYPES[x.type] ? x.type : 'SINGLE', x.count), x, { marks: Object.assign({ ...TYPES[TYPES[x.type] ? x.type : 'SINGLE'].marks }, x.marks || {}) })));
        draw();
    }

    g.MinervaPatterns = { TEMPLATES, TYPES, list, get, totals, numbers, clean, problems, describeChanges, open };
})(window);
