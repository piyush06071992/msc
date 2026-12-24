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
    const blank = () => ({ name: '', code: '', doubt: false, subjectMode: 'FIXED', paperMode: 'ASK', marksEntry: 'TOTAL', style: 'OBJECTIVE', duration: '', numbering: 'CONTINUOUS', instructions: '', subjects: [{ name: '', sections: [sec('Section A', 'SINGLE', '')] }] });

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

    const OPT_TXT = { '': 'not set', ABCD: 'A) B) C) D)', '1234': '1) 2) 3) 4)' };
    const ANY = 'ANY';      // the subject name of the one block of an open (STAGING) pattern
    const isOpen = (p) => !!p && p.subjectMode === 'STAGING';
    function clean(p) {
        const num = (v, d) => { const n = parseFloat(v); return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : d; };
        const int = (v, d) => { const n = parseInt(v, 10); return isFinite(n) && n >= 0 ? n : d; };
        return {
            name: String(p.name || '').trim().replace(/\s+/g, ' ').slice(0, 80),
            code: String(p.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6),     // short code: paper codes JM/…, like OT/ and UT/
            doubt: !!p.doubt,                                                                    // doubt session after the exam (timetable remark)
            // FIXED: the subjects listed here (JEE Main, NEET …). STAGING: any subject(s) of the section, chosen at staging;
            // the one block of sections below is used for every chosen subject.
            subjectMode: p.subjectMode === 'STAGING' ? 'STAGING' : 'FIXED',
            // several subjects chosen at staging: PER_SUBJECT = one paper each (own timetable block), COMBINED = one paper
            // for all, ASK = the person staging chooses. FIXED patterns are always one paper.
            paperMode: p.subjectMode === 'STAGING' && ['PER_SUBJECT', 'COMBINED'].includes(p.paperMode) ? p.paperMode : 'ASK',
            // written (subjective) marks: TOTAL = one number per student and subject, SECTION = per section
            marksEntry: p.marksEntry === 'SECTION' ? 'SECTION' : 'TOTAL',
            style: ['OBJECTIVE', 'SUBJECTIVE', 'MIXED'].includes(p.style) ? p.style : 'OBJECTIVE',
            // how the options are labelled on the teachers' papers: ABCD (numbers in the key are numerical questions) or
            // 1234 (NEET: every answer is an option, no numerical questions). '' = not set: read from the teachers' uploads
            optStyle: ['ABCD', '1234'].includes(p.optStyle) ? p.optStyle : '',
            duration: int(p.duration, 0),
            numbering: p.numbering === 'PER_SUBJECT' ? 'PER_SUBJECT' : 'CONTINUOUS',
            instructions: String(p.instructions || '').slice(0, 4000),
            series: cleanSeries(p),
            subjects: (p.subjectMode === 'STAGING' ? (p.subjects || []).slice(0, 1) : (p.subjects || [])).map(s => ({
                name: p.subjectMode === 'STAGING' ? ANY : String(s.name || '').trim().replace(/\s+/g, ' ').slice(0, 60),
                sections: (s.sections || []).map(x => {
                    const t = TYPES[x.type] ? x.type : 'SINGLE', marks = {};
                    Object.keys(TYPES[t].marks).forEach(k => { marks[k] = num(x.marks && x.marks[k], TYPES[t].marks[k]); });
                    const o = { name: String(x.name || '').trim().slice(0, 60), type: t, count: int(x.count, 0), attempt: int(x.attempt, 0), paragraph: !!x.paragraph, marks };
                    if (o.attempt >= o.count) o.attempt = 0;
                    if (t === 'INTEGER' || t === 'DECIMAL') o.digits = Math.min(8, Math.max(4, int(x.digits, 4)));   // OMR: never fewer than 4 answer boxes
                    if (t === 'DECIMAL') { o.decimals = Math.min(2, Math.max(1, int(x.decimals, 2))); o.negative = !!x.negative; }   // answers to 2 decimal places at most
                    if (t === 'MATRIX') { o.rows = Math.min(6, Math.max(2, int(x.rows, 4))); o.cols = Math.min(8, Math.max(2, int(x.cols, 5))); o.perRow = !!x.perRow; }
                    return o;
                })
            }))
        };
    }
    // ---------- series layouts (Series B / C / D: the sections in another order) ----------
    // series: { count: 1–4, orders: { B: [flat section numbers in the order printed], C: …, D: … } }
    // flat section number = place in the list of every section of every subject (for a pattern whose subjects are
    // chosen at staging: of its one block, used inside each chosen subject). No order (or an out-of-date one) = Series A's.
    const SERIES = ['A', 'B', 'C', 'D'];
    const flatSections = (p) => { const out = []; (p.subjects || []).forEach((s, si) => (s.sections || []).forEach((x, i) => out.push({ si, i, subject: s.name, x }))); return out; };
    const isPerm = (o, n) => Array.isArray(o) && o.length === n && new Set(o).size === n && o.every(v => Number.isInteger(v) && v >= 0 && v < n);
    function cleanSeries(p) {
        const sr = p.series || {}, count = Math.min(4, Math.max(1, parseInt(sr.count, 10) || 1)), n = flatSections(p).length, orders = {};
        SERIES.slice(1, count).forEach(L => { const o = (sr.orders || {})[L]; if (Array.isArray(o)) { const v = o.map(Number); if (isPerm(v, n) && v.some((k, j) => k !== j)) orders[L] = v; } });
        return { count, orders };
    }
    // the section order of one series (flat section numbers)
    function seriesOrder(p, L) {
        const n = flatSections(p).length, o = ((p.series || {}).orders || {})[L];
        return isPerm(o, n) ? o.slice() : Array.from({ length: n }, (_, j) => j);
    }
    const seriesCount = (p) => Math.min(4, Math.max(1, parseInt((p && p.series || {}).count, 10) || 1));

    // the answer key plan of one series: question numbers, evaluator structure, attempt-any rules and the OMR layout spec.
    //   paperSubjects: for a pattern whose subjects are chosen at staging, the subjects of this paper (its one block of
    //   sections is used for each, in the series' order). Subjective sections have no OMR and are left out.
    function seriesPlan(p, L, paperSubjects) {
        L = SERIES.includes(String(L || 'A').toUpperCase()) ? String(L || 'A').toUpperCase() : 'A';
        const order = seriesOrder(p, L), flat = flatSections(p), blocks = [];
        if (isOpen(p)) {
            const names = (paperSubjects && paperSubjects.length ? paperSubjects : ['GENERAL']);
            names.forEach(nm => order.forEach(j => blocks.push({ subject: nm, x: flat[j].x, flat: j })));
        } else order.forEach(j => blocks.push({ subject: flat[j].subject, x: flat[j].x, flat: j }));
        const n2 = (v) => Math.round((+v || 0) * 100) / 100;
        const sections = [], structure = [], choiceRules = [], types = {}, numericQuestions = [];
        let q = 0, maxDigits = 0;
        blocks.forEach(b => {
            const x = b.x, cnt = +x.count || 0;
            if (x.type === 'SUBJECTIVE' || !cnt) return;
            const start = q + 1, end = q + cnt; q = end;
            const mk = x.marks || {}, wrong = -n2(mk.wrong);
            const st = { subject: b.subject, start, end, sectionName: x.name || '', unattemptedMarks: 0, wrongMarks: wrong === 0 ? 0 : wrong };
            let tp = null;
            if (x.type === 'SINGLE') Object.assign(st, { type: 'MCQ', correctMarks: n2(mk.correct), options: 4, labels: 'A,B,C,D' });
            else if (x.type === 'MULTI') { Object.assign(st, { type: 'MCQ', qtype: 'MULTI', correctMarks: n2(mk.correct), partialMarks: n2(mk.partial), options: 4, labels: 'A,B,C,D' }); tp = { t: 'MULTI' }; }
            else if (x.type === 'INTEGER') { Object.assign(st, { type: 'Numeric', qtype: 'INT', correctMarks: n2(mk.correct), digits: +x.digits || 4 }); tp = { t: 'INT', digits: +x.digits || 4 }; }
            else if (x.type === 'DECIMAL') { const dec = Math.min(2, Math.max(1, +x.decimals || 2)); Object.assign(st, { type: 'Numeric', qtype: 'DEC', correctMarks: n2(mk.correct), digits: +x.digits || 4, decimals: dec, negative: !!x.negative }); tp = { t: 'DEC', digits: +x.digits || 4, decimals: dec, neg: !!x.negative }; }
            else if (x.type === 'MATRIX') {
                const rows = +x.rows || 4, cols = +x.cols || 5;
                Object.assign(st, { type: 'MCQ', qtype: 'MATRIX', rows, cols, perRow: !!x.perRow, correctMarks: x.perRow ? n2(n2(mk.correct) * rows) : n2(mk.correct) }, x.perRow ? { rowMarks: n2(mk.correct) } : {});
                tp = { t: 'MATRIX', rows, cols };
            }
            structure.push(st);
            for (let k = start; k <= end; k++) if (tp) { types[k] = tp; if (tp.t === 'INT' || tp.t === 'DEC') numericQuestions.push(k); }
            if (tp && tp.digits) maxDigits = Math.max(maxDigits, tp.digits);
            if (+x.attempt > 0 && +x.attempt < cnt) choiceRules.push({ from: start, to: end, attempt: +x.attempt, rule: 'FIRST' });
            sections.push({ subject: b.subject, name: x.name || '', type: x.type, count: cnt, attempt: +x.attempt || 0, start, end, flat: b.flat });
        });
        const subjectRanges = [];
        structure.forEach(st => { const r = subjectRanges[subjectRanges.length - 1]; if (r && r.subject === st.subject && r.to === st.start - 1) r.to = st.end; else subjectRanges.push({ subject: st.subject, from: st.start, to: st.end }); });
        const omr = { version: 2, total: q, mcqLabels: 'ABCD', numericDigits: maxDigits || 4, numericQuestions, types, choiceRules: choiceRules.map(r => ({ ...r })) };
        return { series: L, total: q, sections, structure, choiceRules, subjectRanges, omr };
    }
    // the OMR layout spec of every series of this pattern (all keys carry them, so the reader can switch after the SERIES box)
    function seriesSpecs(p, paperSubjects) {
        const out = {}; SERIES.slice(0, seriesCount(p)).forEach(L => { out[L] = seriesPlan(p, L, paperSubjects).omr; }); return out;
    }

    function problems(p, all, id) {
        const out = [];
        if (!p.name) out.push('Give the pattern a name.');
        if (p.optStyle === '1234' && (p.subjects || []).some(x => (x.sections || []).some(y => y.type === 'INTEGER' || y.type === 'DECIMAL')))
            out.push('Options 1) 2) 3) 4) cannot have numerical sections (a number answer would look like an option). Choose A) B) C) D) or remove the numerical sections.');
        else if (all.some(x => x.id !== id && !x.archived && String(x.name).toLowerCase() === p.name.toLowerCase())) out.push(`A pattern called "${p.name}" already exists.`);
        // the name is used as the timetable's exam slot: it must not look like a class or a fixed slot
        { const N = String(p.name || '').trim().toUpperCase().replace(/\s+/g, ' ');
          const FIXED = ['EXAM', 'UT', 'OT', 'TERMINAL EXAMS', 'PREBOARD', 'BOARD EXAM', 'BREAK', 'LUNCH BREAK', 'FRUIT BREAK', 'ASSEMBLY', 'EVENT', 'EXTRA DUTY', 'NONE', 'FREE', 'CLASS INCHARGE'];
          if (N && FIXED.includes(N)) out.push(`"${p.name}" is already a fixed timetable slot: choose another name.`);
          else if (N && Array.isArray(subjectList) && subjectList.some(x => String(x).trim().toUpperCase().replace(/\s+/g, ' ') === N)) out.push(`"${p.name}" is a subject name: the timetable would mix its classes with this exam. Choose another name (e.g. "${p.name} Test").`); }
        if (!p.code) out.push('Enter a short code (2 to 6 letters or numbers, e.g. JM).');
        else if (p.code.length < 2) out.push('The short code needs at least 2 letters or numbers.');
        else if (['UT', 'OT', 'EXAM', 'TE', 'PB', 'BE'].includes(p.code)) out.push(`${p.code} is already used by the timetable's exam types: choose another short code.`);
        else { const o = all.find(x => x.id !== id && String(x.code || '').toUpperCase() === p.code); if (o) out.push(`The short code ${p.code} is already used by "${o.name}"${o.archived ? ' (archived)' : ''}.`); }
        if (!p.duration) out.push('Enter the duration in minutes.');
        if (!p.subjects.length) out.push(isOpen(p) ? 'Add at least one section.' : 'Add at least one subject.');
        const seen = new Set();
        p.subjects.forEach((s, i) => {
            if (isOpen(p)) { /* subjects are chosen at staging */ }
            else if (!s.name) out.push(`Subject ${i + 1}: choose a subject.`);
            else if (seen.has(s.name.toLowerCase())) out.push(`${s.name} is listed twice.`); else seen.add(s.name.toLowerCase());
            const sn = isOpen(p) ? 'Every subject' : (s.name || 'Subject ' + (i + 1));
            if (!s.sections.length) out.push(`${sn}: add at least one section.`);
            s.sections.forEach((x, j) => { if (!x.count) out.push(`${sn} · ${x.name || 'section ' + (j + 1)}: number of questions is 0.`); });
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
        f('name', a.name, b.name, 'Name'); f('code', a.code || '', b.code || '', 'Short code'); f('doubt', !!a.doubt, !!b.doubt, 'Doubt session'); f('subjectMode', a.subjectMode || 'FIXED', b.subjectMode || 'FIXED', 'Subjects'); f('paperMode', a.paperMode || 'ASK', b.paperMode || 'ASK', 'Several subjects'); f('marksEntry', a.marksEntry || 'TOTAL', b.marksEntry || 'TOTAL', 'Written marks entry'); f('style', a.style, b.style, 'Paper style'); f('optStyle', OPT_TXT[a.optStyle || ''], OPT_TXT[b.optStyle || ''], 'Options'); f('duration', a.duration, b.duration, 'Duration (min)');
        f('numbering', a.numbering, b.numbering, 'Numbering');
        f('series', seriesCount(a), seriesCount(b), 'Series');
        SERIES.slice(1).forEach(L => { const x = ((a.series || {}).orders || {})[L], y = ((b.series || {}).orders || {})[L]; if (JSON.stringify(x || null) !== JSON.stringify(y || null)) out.push(`Series ${L} layout ${y ? 'changed' : 'same as A'}`); });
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

    // ---------- for staging / timetable / keys (one place that knows fixed and open patterns) ----------
    const nk = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    // can this pattern be staged for a section that studies these subjects?
    // FIXED: the section has every subject of the pattern. Open: the section has at least one subject.
    function fitsSection(p, sectionSubjects) {
        const have = new Set((sectionSubjects || []).map(nk));
        if (isOpen(p)) return have.size > 0;
        return (p.subjects || []).every(s => have.has(nk(s.name)));
    }
    // the subjects missing in a section (to show why a pattern is greyed out)
    function missingIn(p, sectionSubjects) {
        if (isOpen(p)) return [];
        const have = new Set((sectionSubjects || []).map(nk));
        return (p.subjects || []).filter(s => !have.has(nk(s.name))).map(s => s.name);
    }
    // is the person staging asked "one paper per subject or one paper for all"?
    const asksPaperMode = (p) => isOpen(p) && (p.paperMode || 'ASK') === 'ASK';
    // the papers to stage: [{ subjects: [{ name, sections }], duration, marks, questions }]
    //   FIXED pattern → one paper with its own subjects. Open pattern → the chosen subjects, each with the
    //   pattern's sections: one paper each (PER_SUBJECT) or one paper for all (COMBINED). choice = the
    //   staging person's answer when the pattern says ASK (default PER_SUBJECT).
    function papersFor(p, chosen, choice) {
        const mkPaper = (subjects) => { const q = { ...p, subjects }; const t = totals(q); return { subjects, duration: p.duration, marks: t.marks, questions: t.questions }; };
        if (!isOpen(p)) return [mkPaper(JSON.parse(JSON.stringify(p.subjects || [])))];
        const block = ((p.subjects || [])[0] || {}).sections || [];
        const subs = [...new Set((chosen || []).filter(Boolean))].map(n => ({ name: n, sections: JSON.parse(JSON.stringify(block)) }));
        if (!subs.length) return [];
        const mode = (p.paperMode && p.paperMode !== 'ASK') ? p.paperMode : (choice === 'COMBINED' ? 'COMBINED' : 'PER_SUBJECT');
        return mode === 'COMBINED' ? [mkPaper(subs)] : subs.map(s => mkPaper([s]));
    }
    // one line about the subjects / papers, for cards and views
    function modeText(p) {
        if (!isOpen(p)) return '';
        const pm = { ASK: 'one paper per subject or one paper for all: chosen at staging', PER_SUBJECT: 'one paper per subject', COMBINED: 'one paper for all chosen subjects' }[p.paperMode || 'ASK'];
        return `Subjects chosen at staging · ${pm}`;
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
        // subjects come from the live list (staff form Departments ticked for a section in Manage Classes);
        // a saved subject that is no longer in it is shown in red so the admin picks it again
        const inList = (n) => !subjectList || subjectList.some(x => String(x).trim().toUpperCase() === String(n || '').trim().toUpperCase());
        const stale = live.filter(p => !isOpen(p) && (p.subjects || []).some(s => !inList(s.name)));
        const card = (p) => {
            const t = totals(p);
            return `<div class="border-2 ${p.archived ? 'border-slate-200 bg-slate-50 opacity-70' : 'border-indigo-100'} rounded-2xl p-4">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <div><div class="text-base font-black text-slate-900">${esc(p.name)} ${p.code ? `<span class="ml-1 bg-slate-900 text-white px-2 py-0.5 rounded-lg text-[11px] font-black font-mono align-middle">${esc(p.code)}</span>` : '<span class="ml-1 bg-amber-100 text-amber-800 px-2 py-0.5 rounded-lg text-[10px] font-black align-middle">no short code</span>'}${p.doubt ? ' <span class="ml-1 bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-lg text-[10px] font-black align-middle">💬 doubt session</span>' : ''}</div>
                  <div class="text-[11px] font-black text-indigo-700 uppercase tracking-wide">${STYLE[p.style] || ''} · ${p.duration} min · ${t.questions} questions${t.attempt !== t.questions ? ' (attempt ' + t.attempt + ')' : ''} · ${t.marks} marks${isOpen(p) ? ' per subject' : ''}${p.optStyle ? ' · options ' + OPT_TXT[p.optStyle] : ''}</div>
                  ${isOpen(p) ? `<div class="text-[11px] font-bold text-emerald-700">📚 ${esc(modeText(p))}</div>` : ''}</div>
                  <div class="flex flex-wrap gap-1.5">
                    <button type="button" data-view="${p.id}" class="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[11px] font-black">👁 View</button>
                    ${opts.canEdit ? `${p.archived ? '' : `<button type="button" data-edit="${p.id}" class="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-black">✏️ Edit</button>`}
                    <button type="button" data-copy="${p.id}" class="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-[11px] font-black">⧉ Copy</button>
                    <button type="button" data-arch="${p.id}" class="px-3 py-1.5 rounded-xl ${p.archived ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'} text-[11px] font-black">${p.archived ? '↩ Restore' : '🗄 Archive'}</button>` : ''}
                  </div></div>
                <div class="mt-2 flex flex-wrap gap-1.5">${(p.subjects || []).map(s => { const gone = !isOpen(p) && !inList(s.name); return `<span class="${gone ? 'bg-rose-50 text-rose-700 border border-rose-300' : 'bg-slate-100 text-slate-700'} px-2 py-0.5 rounded-lg text-[11px] font-black" ${gone ? 'title="Not in the subject list now (Departments ticked in Manage Classes): open Edit and choose it again"' : ''}>${gone ? '⚠️ ' : ''}${isOpen(p) ? 'Every subject' : esc(s.name)}: ${(s.sections || []).map(x => x.count + ' ' + TYPES[x.type].short).join(' + ')}${gone ? ' · not in the subject list' : ''}</span>`; }).join('')}</div>
                <div class="mt-1.5 text-[10px] font-bold text-slate-400">Last saved ${fdt(p.updatedAt)} by ${esc(p.updatedBy || '')}</div></div>`;
        };
        const body = m.querySelector('#xp-body');
        body.innerHTML = `
            ${opts.canEdit ? `<button type="button" data-new class="mb-4 w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black uppercase tracking-widest">➕ New pattern</button>` : ''}
            ${stale.length ? `<div class="mb-3 bg-rose-50 border-2 border-rose-200 rounded-2xl p-3 text-[12px] font-black text-rose-800">⚠️ ${stale.map(p => esc(p.name)).join(', ')}: a subject is not in the subject list now (renamed or removed in Departments / Manage Classes). Open ✏️ Edit and choose it again from the list.</div>` : ''}
            <div class="grid gap-3">${live.map(card).join('') || '<div class="text-slate-400 font-bold">No patterns yet.</div>'}</div>
            ${old.length ? `<details class="mt-4"><summary class="cursor-pointer text-xs font-black text-slate-500 uppercase tracking-widest">🗄 Archived (${old.length})</summary><div class="grid gap-3 mt-2">${old.map(card).join('')}</div></details>` : ''}
            ${log.length ? `<details class="mt-4"><summary class="cursor-pointer text-xs font-black text-slate-500 uppercase tracking-widest">🕘 Change history (${log.length})</summary>
              <div class="mt-2 space-y-1.5">${log.slice(0, 100).map(l => `<div class="text-[11px] font-bold text-slate-600 border-l-4 border-slate-200 pl-2"><b class="text-slate-800">${esc(l.name)}</b> · ${esc(l.action)} · ${fdt(l.at)} · ${esc(l.by)}<br><span class="text-slate-500">${(l.changes || []).map(esc).join('<br>')}</span></div>`).join('')}</div></details>` : ''}`;
        body.querySelectorAll('[data-new]').forEach(b => b.onclick = () => editor(null, blank()));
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
              <h3 class="text-xl font-black text-slate-900">${esc(p.name)}${p.code ? ` <span class="bg-slate-900 text-white px-2 py-0.5 rounded-lg text-sm font-mono align-middle">${esc(p.code)}</span>` : ''}</h3>
              <div class="text-[11px] font-black ${p.doubt ? 'text-emerald-700' : 'text-slate-400'}">${p.doubt ? '💬 Doubt session after the exam' : 'No doubt session'}</div>
              ${isOpen(p) ? `<div class="text-[11px] font-black text-emerald-700">📚 ${esc(modeText(p))}</div>` : ''}
              ${p.style !== 'OBJECTIVE' ? `<div class="text-[11px] font-black text-slate-500">Written marks: ${p.marksEntry === 'SECTION' ? 'entered per section' : 'one total per student'}</div>` : ''}
              <div class="text-[11px] font-black text-slate-500">${t.questions} questions${t.attempt !== t.questions ? ' · attempt ' + t.attempt : ''} · maximum ${t.marks} marks</div></div>
              <button type="button" data-x class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 font-black">✕</button></div>
            <div class="p-5 overflow-y-auto flex-1 space-y-4">
              ${(p.subjects || []).map((s, si) => `<div><div class="text-sm font-black text-slate-900 mb-1">${isOpen(p) ? 'Every subject chosen at staging' : esc(s.name)}</div>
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
            m.querySelector('#xp-sum').textContent = `${t.questions} questions${t.attempt !== t.questions ? ' · attempt ' + t.attempt : ''} · maximum ${t.marks} marks${isOpen(p) ? ' per subject' : ''} · ${p.duration || 0} min`;
            const nums = numbers(p);
            form.querySelectorAll('[data-qn]').forEach(el => { const [a, b] = el.dataset.qn.split(':').map(Number); el.textContent = (nums[a] && nums[a][b]) || ''; });
        };
        const digitsInput = (x, si, i) => `<label class="text-[10px] font-black text-slate-500 uppercase" title="Answer boxes on the OMR sheet (at least 4)">OMR digits (min 4)<input type="number" min="4" max="8" value="${x.digits}" data-f="${si}:${i}:digits" class="${small} block mt-0.5"></label>`;
        const markInputs = (x, si, i) => Object.keys(TYPES[x.type].marks).map(k => `<label class="text-[10px] font-black text-slate-500 uppercase">${MARK_LABEL[k] && !(x.type === 'SUBJECTIVE') ? MARK_LABEL[k] : 'Max marks'}${x.type === 'MATRIX' && x.perRow && k !== 'partial' ? ' (row)' : ''}
                <input type="number" min="0" step="0.25" value="${x.marks[k]}" data-mark="${si}:${i}:${k}" class="${small} block mt-0.5"></label>`).join('');
        const extraInputs = (x, si, i) => x.type === 'INTEGER' ? digitsInput(x, si, i)
            : x.type === 'DECIMAL' ? `${digitsInput(x, si, i)}<label class="text-[10px] font-black text-slate-500 uppercase">Decimal places<input type="number" min="1" max="2" value="${x.decimals}" data-f="${si}:${i}:decimals" class="${small} block mt-0.5"></label>
                <label class="flex items-center gap-1 text-[11px] font-black text-slate-600 mt-4"><input type="checkbox" ${x.negative ? 'checked' : ''} data-fb="${si}:${i}:negative" class="w-4 h-4 accent-indigo-600"> may be negative</label>`
            : x.type === 'MATRIX' ? `<label class="text-[10px] font-black text-slate-500 uppercase">Rows<input type="number" min="2" max="6" value="${x.rows}" data-f="${si}:${i}:rows" class="${small} block mt-0.5"></label>
                <label class="text-[10px] font-black text-slate-500 uppercase">Columns<input type="number" min="2" max="8" value="${x.cols}" data-f="${si}:${i}:cols" class="${small} block mt-0.5"></label>
                <label class="flex items-center gap-1 text-[11px] font-black text-slate-600 mt-4"><input type="checkbox" ${x.perRow ? 'checked' : ''} data-fb="${si}:${i}:perRow" class="w-4 h-4 accent-indigo-600"> marks per row</label>` : '';

        // Series layouts: how many series, and the order of the sections in Series B / C / D (unset = as Series A)
        const secLabel = (f) => `${isOpen(p) ? '' : esc(f.subject || 'Subject') + ' · '}${esc(f.x.name || 'Section')} <span class="text-slate-400">(${+f.x.count || 0} × ${TYPES[f.x.type].short})</span>`;
        const seriesBlock = () => {
            p.series = p.series || { count: 1, orders: {} }; p.series.orders = p.series.orders || {};
            const flat = flatSections(p), cnt = seriesCount(p);
            const rows = SERIES.slice(1, cnt).map(L => {
                const own = ((p.series.orders || {})[L]), stale = Array.isArray(own) && !isPerm(own, flat.length), o = seriesOrder(p, L), same = o.every((k, j) => k === j);
                return `<div class="border border-slate-200 rounded-xl p-3">
                  <div class="flex flex-wrap items-center gap-2 mb-2"><span class="px-2 py-0.5 rounded-lg bg-indigo-600 text-white text-xs font-black">Series ${L}</span>
                    <span class="text-[11px] font-black ${same ? 'text-slate-500' : 'text-indigo-700'}">${same ? 'same layout as Series A' : 'own layout'}</span>
                    ${stale ? '<span class="text-[11px] font-black text-amber-700">⚠ the sections changed: set this layout again</span>' : ''}
                    <span class="flex-1"></span>${same ? '' : `<button type="button" data-sreset="${L}" class="px-2 h-7 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-black">↺ Same as A</button>`}</div>
                  <ol class="space-y-1">${o.map((k, j) => `<li class="flex items-center gap-2 text-[12px] font-bold text-slate-700"><span class="w-6 text-right font-black text-slate-400">${j + 1}.</span><span class="flex-1">${secLabel(flat[k])}</span>
                    <button type="button" data-smv="${L}:${j}:-1" ${j ? '' : 'disabled'} class="w-7 h-7 rounded-lg bg-white border border-slate-200 font-black disabled:opacity-30" title="Move up">↑</button>
                    <button type="button" data-smv="${L}:${j}:1" ${j < o.length - 1 ? '' : 'disabled'} class="w-7 h-7 rounded-lg bg-white border border-slate-200 font-black disabled:opacity-30" title="Move down">↓</button></li>`).join('')}</ol></div>`;
            }).join('');
            return `<div class="mt-5 border-2 border-indigo-100 rounded-2xl p-3 bg-indigo-50/40">
              <div class="flex flex-wrap items-center gap-2"><div class="text-sm font-black text-slate-800 flex-1">🔀 Series layouts <span class="block text-[11px] font-bold text-slate-500">Each series can print the sections in its own order: its answer key form and OMR sheet follow it. Not changed = the same layout as Series A.${isOpen(p) ? ' The order is used inside every subject chosen at staging.' : ''}</span></div>
                <label class="text-[10px] font-black text-slate-500 uppercase">Series<select id="xp-scount" class="${inp} block mt-0.5">${[1, 2, 3, 4].map(n => `<option value="${n}" ${cnt === n ? 'selected' : ''}>${n === 1 ? 'Only one (A)' : 'A' + '–' + SERIES[n - 1]}</option>`).join('')}</select></label></div>
              ${seriesReset && cnt > 1 ? '<div class="mt-2 text-[11px] font-black text-amber-700">⚠ The sections were changed, so Series B–D went back to the Series A layout: set their order again.</div>' : ''}
              ${cnt > 1 ? `<div class="grid lg:grid-cols-2 gap-2 mt-3">${rows}</div>` : ''}</div>`;
        };
        const draw = () => {
            form.innerHTML = `
              <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">Pattern name<input id="xp-name" value="${esc(p.name)}" maxlength="80" placeholder="e.g. Foundation weekly test" class="${inp} w-full block mt-0.5"></label>
                <label class="text-[10px] font-black text-slate-500 uppercase">Paper style<select id="xp-style" class="${inp} w-full block mt-0.5">${Object.keys(STYLE).map(k => `<option value="${k}" ${p.style === k ? 'selected' : ''}>${STYLE[k]}</option>`).join('')}</select></label>
                <label class="text-[10px] font-black text-slate-500 uppercase" title="Teachers download their papers with these options; the bot, the upload check, the answer key and the OMR follow it">Options on the paper<select id="xp-opt" class="${inp} w-full block mt-0.5">
                  <option value="" ${!p.optStyle ? 'selected' : ''}>Not set (read from uploads)</option>
                  <option value="ABCD" ${p.optStyle === 'ABCD' ? 'selected' : ''}>A) B) C) D) · numbers = numerical</option>
                  <option value="1234" ${p.optStyle === '1234' ? 'selected' : ''}>1) 2) 3) 4) · no numerical</option></select></label>
                <label class="text-[10px] font-black text-slate-500 uppercase">Duration (minutes)<input id="xp-dur" type="number" min="0" value="${p.duration}" class="${inp} w-full block mt-0.5"></label>
                <label class="text-[10px] font-black text-slate-500 uppercase" title="Used in paper codes and HOD codes, like OT/ and UT/">Short code<input id="xp-code" value="${esc(p.code || '')}" maxlength="6" placeholder="e.g. JM" class="${inp} w-full block mt-0.5 uppercase font-mono"></label>
                <label class="flex items-center gap-2 mt-4 text-[11px] font-black text-slate-700 cursor-pointer"><input id="xp-doubt" type="checkbox" ${p.doubt ? 'checked' : ''} class="w-5 h-5 accent-indigo-600"> Doubt session after the exam</label>
                <label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">Subjects<select id="xp-smode" class="${inp} w-full block mt-0.5">
                  <option value="FIXED" ${!isOpen(p) ? 'selected' : ''}>Fixed subjects, listed below (JEE Main, NEET …)</option>
                  <option value="STAGING" ${isOpen(p) ? 'selected' : ''}>Chosen at staging: one or more of the section's subjects</option></select></label>
                ${isOpen(p) ? `<label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">More than one subject on a day<select id="xp-pmode" class="${inp} w-full block mt-0.5">
                  <option value="ASK" ${(p.paperMode || 'ASK') === 'ASK' ? 'selected' : ''}>Ask at staging (one paper per subject, or one paper for all)</option>
                  <option value="PER_SUBJECT" ${p.paperMode === 'PER_SUBJECT' ? 'selected' : ''}>Always one paper per subject (each its own time)</option>
                  <option value="COMBINED" ${p.paperMode === 'COMBINED' ? 'selected' : ''}>Always one paper for all chosen subjects</option></select></label>` : ''}
                ${p.style !== 'OBJECTIVE' ? `<label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">Written marks entry<select id="xp-mentry" class="${inp} w-full block mt-0.5">
                  <option value="TOTAL" ${p.marksEntry !== 'SECTION' ? 'selected' : ''}>One total per student</option>
                  <option value="SECTION" ${p.marksEntry === 'SECTION' ? 'selected' : ''}>Marks per section (better analysis)</option></select></label>` : ''}
                <label class="sm:col-span-2 text-[10px] font-black text-slate-500 uppercase">Question numbers<select id="xp-numb" class="${inp} w-full block mt-0.5">
                  <option value="CONTINUOUS" ${p.numbering !== 'PER_SUBJECT' ? 'selected' : ''}>Continuous through the paper (1, 2, 3 … to the end)</option>
                  <option value="PER_SUBJECT" ${p.numbering === 'PER_SUBJECT' ? 'selected' : ''}>Restart in every subject (Physics 1–18, Chemistry 1–18 …)</option></select></label>
              </div>
              <div class="mt-5 space-y-4">${p.subjects.map((s, si) => `
                <div class="border-2 border-slate-200 rounded-2xl overflow-hidden">
                  <div class="bg-slate-50 p-3 flex flex-wrap items-center gap-2">
                    <span class="w-7 h-7 rounded-lg bg-indigo-600 text-white font-black text-xs flex items-center justify-center">${isOpen(p) ? '★' : si + 1}</span>
                    ${isOpen(p) ? `<div class="flex-1 text-sm font-black text-slate-800">Every subject chosen at staging <span class="text-[11px] font-bold text-slate-500">(these sections and marks are used for each subject)</span></div>`
                    : subjectList ? `<select data-sname="${si}" class="${inp} flex-1 min-w-[10rem] ${s.name ? '' : 'border-amber-400'}"><option value="">— choose subject —</option>
                      ${(subjectList.some(x => x === s.name) || !s.name ? [] : [s.name]).map(x => `<option value="${esc(x)}" selected>${esc(x)} (not in any section now)</option>`).join('')}
                      ${subjectList.map(x => { const used = p.subjects.some((o, oi) => oi !== si && o.name === x); return `<option value="${esc(x)}" ${s.name === x ? 'selected' : ''} ${used ? 'disabled' : ''}>${esc(x)}${used ? ' (already added)' : ''}</option>`; }).join('')}</select>`
                    : `<input value="${esc(s.name)}" data-sname="${si}" placeholder="Subject name" maxlength="60" class="${inp} flex-1 min-w-[10rem]">`}
                    ${isOpen(p) ? '' : `<button type="button" data-sup="${si}" ${si ? '' : 'disabled'} class="w-8 h-8 rounded-lg bg-white border border-slate-200 font-black disabled:opacity-30" title="Move up">↑</button>
                    <button type="button" data-sdown="${si}" ${si < p.subjects.length - 1 ? '' : 'disabled'} class="w-8 h-8 rounded-lg bg-white border border-slate-200 font-black disabled:opacity-30" title="Move down">↓</button>
                    <button type="button" data-sdel="${si}" class="px-2.5 h-8 rounded-lg bg-rose-50 text-rose-700 text-[11px] font-black">✕ Remove subject</button>`}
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
                ${isOpen(p) ? '' : `<button type="button" id="xp-sadd" class="w-full py-3 rounded-2xl border-2 border-dashed border-indigo-300 text-indigo-700 hover:bg-indigo-50 text-sm font-black">➕ Add subject</button>`}
              </div>
              ${seriesBlock()}
              <label class="block mt-5 text-[10px] font-black text-slate-500 uppercase">Special instructions (printed on the paper's cover, shown before an online test)
                <textarea id="xp-ins" rows="5" maxlength="4000" class="${inp} w-full block mt-0.5 font-semibold">${esc(p.instructions)}</textarea></label>`;
            bind(); summary();
        };
        // sections added / removed / moved: a Series B/C/D order would point at the wrong sections, so it starts again
        const structChanged = () => { const o = (p.series || {}).orders || {}; if (Object.keys(o).length) { p.series.orders = {}; seriesReset = true; } };
        let seriesReset = false;
        const at = (key) => { const [si, i, f] = key.split(':'); return { x: p.subjects[+si].sections[+i], f }; };
        const bind = () => {
            form.querySelector('#xp-name').oninput = (e) => { p.name = e.target.value; summary(); };
            form.querySelector('#xp-style').onchange = (e) => { p.style = e.target.value; draw(); };
            form.querySelector('#xp-opt').onchange = (e) => { p.optStyle = e.target.value; };
            form.querySelector('#xp-smode').onchange = (e) => {
                if (e.target.value === 'STAGING') {
                    if (p.subjects.length > 1 && !confirm('Subjects chosen at staging use ONE block of sections for every subject. Keep the sections of the first subject and remove the others?')) { e.target.value = 'FIXED'; return; }
                    structChanged(); p.subjectMode = 'STAGING'; p.subjects = [{ name: ANY, sections: (p.subjects[0] || { sections: [sec('Section A', 'SINGLE', '')] }).sections }];
                } else { p.subjectMode = 'FIXED'; p.subjects.forEach(x => { if (x.name === ANY) x.name = ''; }); }
                draw();
            };
            const pm = form.querySelector('#xp-pmode'); if (pm) pm.onchange = (e) => { p.paperMode = e.target.value; };
            const me = form.querySelector('#xp-mentry'); if (me) me.onchange = (e) => { p.marksEntry = e.target.value; };
            form.querySelector('#xp-code').oninput = (e) => { const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); if (v !== e.target.value) e.target.value = v; p.code = v; };
            form.querySelector('#xp-doubt').onchange = (e) => { p.doubt = e.target.checked; };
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
            form.querySelectorAll('[data-xadd]').forEach(b => b.onclick = () => { const s = p.subjects[+b.dataset.xadd]; structChanged(); s.sections.push(sec('Section ' + String.fromCharCode(65 + s.sections.length), (s.sections[s.sections.length - 1] || {}).type || 'SINGLE', '')); draw(); });
            form.querySelectorAll('[data-xdel]').forEach(b => b.onclick = () => { const [si, i] = b.dataset.xdel.split(':').map(Number); structChanged(); p.subjects[si].sections.splice(i, 1); draw(); });
            form.querySelectorAll('[data-sdel]').forEach(b => b.onclick = () => { const si = +b.dataset.sdel; if (!confirm(`Remove ${p.subjects[si].name || 'this subject'} and its sections?`)) return; structChanged(); p.subjects.splice(si, 1); draw(); });
            form.querySelectorAll('[data-sup]').forEach(b => b.onclick = () => { const si = +b.dataset.sup; structChanged(); [p.subjects[si - 1], p.subjects[si]] = [p.subjects[si], p.subjects[si - 1]]; draw(); });
            form.querySelectorAll('[data-sdown]').forEach(b => b.onclick = () => { const si = +b.dataset.sdown; structChanged(); [p.subjects[si + 1], p.subjects[si]] = [p.subjects[si], p.subjects[si + 1]]; draw(); });
            form.querySelector('#xp-scount').onchange = (e) => { p.series.count = +e.target.value; draw(); };
            form.querySelectorAll('[data-sreset]').forEach(b => b.onclick = () => { delete p.series.orders[b.dataset.sreset]; draw(); });
            form.querySelectorAll('[data-smv]').forEach(b => b.onclick = () => {
                const [L, j, d] = b.dataset.smv.split(':'), o = seriesOrder(p, L), a = +j, z = a + (+d);
                [o[a], o[z]] = [o[z], o[a]]; p.series.orders[L] = o; draw();
            });
            const sadd = form.querySelector('#xp-sadd'); if (sadd) sadd.onclick = () => { structChanged(); const last = p.subjects[p.subjects.length - 1]; p.subjects.push({ name: '', sections: last ? JSON.parse(JSON.stringify(last.sections)) : [sec('Section A', 'SINGLE', '')] }); draw(); };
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

    g.MinervaPatterns = { SERIES, seriesCount, seriesOrder, seriesPlan, seriesSpecs, flatSections, ANY, isOpen, fitsSection, missingIn, asksPaperMode, papersFor, modeText, TYPES, list, get, totals, numbers, clean, problems, describeChanges, open };
})(window);
