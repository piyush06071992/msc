// paper-parts.js — shared rules of the "parts" paper workflow (admin-exam, teacher-exam, admin-seating-plan).
//
//   Each subject teacher uploads his own part (website PDF + answer key page); the portal joins the parts
//   of a paper group in the admin's subject order. This file holds the settings the pages share:
//
//   • pattern of a subject combination (class + subjects): only the subject order (the first subject takes the
//     title page). Saved once in `paper_patterns` and used again for every later exam with the same class + subjects.
//     Each teacher numbers the questions as agreed (Physics Q1–25, Chemistry Q26–50 ...); the server joins the
//     parts as numbered and stops only when two subjects use the same numbers. Marks per question (default +4 / −1) are chosen by each teacher while uploading; the duration by the
//     teacher of the first subject.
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
    // a section's own order (saved only when the admin saved the order for a paper of that section)
    function sectionPatternKey(className, section, subjects) {
        return (keyPart(className) || 'ANY') + '@' + keyPart(section) + '__' + patternKey(className, subjects).split('__')[1];
    }
    // "CENTER|CLASS|SEC" keys (or plain section names) -> section names of this class
    function sectionsOf(className, keysOrSecs) {
        return [...new Set((keysOrSecs || []).map(k => { const p = String(k).split('|'); return p.length >= 3 ? (norm(p[1]) === norm(className) ? norm(p[2]) : '') : norm(String(k).replace(/^SEC\s+/i, '')); }).filter(Boolean))];
    }
    // Order of a paper (class + subjects, its sections): the newest order saved for one of its sections;
    // else the class's order; else the newest order of another class with the same subjects.
    // P = all saved patterns { id: data } (pages that loaded them) — or null to read from the database.
    function pickPattern(P, className, subjects, sections) {
        const newest = (ids) => ids.filter(i => P[i]).sort((a, b) => (P[b].updatedAt || 0) - (P[a].updatedAt || 0))[0];
        const own = newest((sections || []).map(sec => sectionPatternKey(className, sec, subjects)));
        if (own) return { ...P[own], id: own, exact: true, bySection: true };
        const id = patternKey(className, subjects);
        if (P[id]) return { ...P[id], id, exact: true };
        const sk = id.split('__')[1];
        const other = newest(Object.keys(P).filter(i => P[i].subjectsKey === sk && !P[i].section));
        return other ? { ...P[other], id: other, exact: false } : null;
    }
    async function loadPattern(className, subjects, sections) {
        const id = patternKey(className, subjects);
        try {
            const P = {};
            const secIds = (sections || []).map(sec => sectionPatternKey(className, sec, subjects));
            const docs = await Promise.all([id, ...secIds].map(x => DB().collection('paper_patterns').doc(x).get()));
            docs.forEach(d => { if (d.exists) P[d.id] = d.data(); });
            if (!docs[0].exists && !docs.slice(1).some(d => d.exists)) {
                const sn = await DB().collection('paper_patterns').where('subjectsKey', '==', id.split('__')[1]).get();
                sn.forEach(d => { P[d.id] = d.data(); });
            }
            const p = pickPattern(P, className, subjects, sections);
            if (p) return p;
        } catch (e) { console.warn('pattern', e); }
        return null;
    }
    // each subject with the numbers its teacher gave (uploaded parts): [{ subject, count, start, end, uploaded }]
    // option style from a key alone: a letter answer → A B C D; ten or more answers all 1–4 → 1 2 3 4; else unknown
    function styleOfAnswers(answers) {
        const v = Object.values(answers || {}).map(x => String(x).trim().toUpperCase()).filter(Boolean);
        if (v.some(x => /^[A-D]+$/.test(x))) return 'ABCD';
        if (v.length >= 10 && v.every(x => /^[1-4]$/.test(x))) return '1234';
        return '';
    }
    const styleOf = (p) => (p && (p.optStyle || styleOfAnswers(p.answers))) || '';
    const STYLE_TXT = { ABCD: 'A) B) C) D)', '1234': '1) 2) 3) 4)' };
    function ownRanges(order, parts) {
        return (order || []).map(s => {
            const p = (parts || {})[norm(s)] || (parts || {})[s];
            if (!p || !p.storagePath || !p.count) return { subject: s, count: 0, start: 0, end: 0, uploaded: false };
            const start = Number(p.start) || 1;
            return { subject: s, count: Number(p.count), start, end: start + Number(p.count) - 1, uploaded: true, optStyle: styleOf(p) };
        });
    }
    // the number a subject should start from: after the subject uploaded just before it (if that one is uploaded)
    function startHint(rows, subject) {
        const i = rows.findIndex(r => norm(r.subject) === norm(subject));
        if (i <= 0) return i === 0 ? 1 : 0;
        const prev = rows[i - 1];
        return prev.uploaded ? prev.end + 1 : 0;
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
    // saved for the class (used by its sections that have no own order) and, given sections, for each of them
    async function savePattern(className, subjects, p, sections) {
        const id = patternKey(className, subjects);
        const data = {
            className: norm(className), subjects: [...new Set(subjects.map(norm))].sort(),
            subjectsKey: id.split('__')[1],
            order: p.order.map(norm),
            updatedAt: Date.now(), updatedBy: p.by || ''
        };
        const out = [{ id, ...data }];
        for (const sec of (sections || [])) out.push({ id: sectionPatternKey(className, sec, subjects), ...data, section: norm(sec) });
        // sections first: the class write starts the rebuild of the joined papers, which then finds the sections' orders
        for (const x of out.slice(1).concat(out[0])) { const { id: did, ...d } = x; await DB().collection('paper_patterns').doc(did).set(d); }
        return out;
    }
    // a short text: "PHYSICS → CHEMISTRY → MATHEMATICS"
    function patternText(p) {
        if (!p || !p.order) return '';
        return p.order.join(' → ');
    }
    const DEFAULT_MARKING = { correct: 4, wrong: 1, wrongNum: 1 };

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
    // the last day teachers can upload: the Nth working day before the exam (uploads close at its end); 0 = the exam day
    function lockDateSync(examDateIso, days, hol, skipSundays) {
        const d = new Date(examDateIso + 'T00:00:00');
        let left = days;
        if (left <= 0) return iso(d);                 // 0 days: teachers can still upload on the exam day itself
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
    // ---------- seating plan lock ----------
    // The seating plan of a date locks on the SAME day as teacher uploads (lockWorkingDays, same holidays / Sundays rule):
    // the series A B C D follow the seats (functions/series-seating.js works them out from the seating plan, by itself)
    // until then; after it seats and series are final. The admin can open it for some hours:
    // exam_settings/seating_unlock_<CENTER>_<date> { until, by, at } (the series then follow the seats again, not for an
    // exam that is over).
    const unlockDocId = (date, center) => ('seating_unlock_' + norm(center) + '_' + date).replace(/[^a-zA-Z0-9_\-]/g, '_');
    async function seatingLockInfo(date, center) {
        const [s, hol] = await Promise.all([getSettings(), holidays()]);
        const last = lockDateSync(date, s.lockWorkingDays, hol, s.skipSundays), today = iso(new Date());
        let un = null; try { const d = await DB().collection('exam_settings').doc(unlockDocId(date, center)).get(); un = d.exists ? d.data() : null; } catch (e) { }
        const openUntil = un && un.until > Date.now() ? un.until : 0;
        // NO LOCK (admin's choice, Dec 2026): seats can always be changed; lastDay only marks when printed copies stop being drafts
        return { lastDay: last, pastLock: today > last, locked: false, openUntil, openBy: un ? un.by || '' : '' };
    }
    async function unlockSeating(date, center, hours, who) {
        await DB().collection('exam_settings').doc(unlockDocId(date, center)).set({ date, center: norm(center), until: Date.now() + hours * 3600e3, by: who || 'Admin', at: Date.now() }, { merge: true });
    }

    // teachers correct their own answers (not the paper) from the upload deadline until 6 PM (IST) of the first
    // working day after the exam; after that only the exam office (Exam Manager page) can
    const KEY_FIX_HOUR = '18:00';
    async function keyFixInfo(examDateIso) {
        const [s, hol] = await Promise.all([getSettings(), holidays()]);
        const d = new Date(examDateIso + 'T00:00:00');
        for (let guard = 0; guard < 60; guard++) { d.setDate(d.getDate() + 1); if (isWorkingDay(iso(d), hol, s.skipSundays)) break; }
        const lastDay = iso(d), until = Date.parse(lastDay + 'T' + KEY_FIX_HOUR + ':00+05:30');
        const untilText = new Date(lastDay + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }) + ', 6 PM';
        return { lastDay, until, untilText, open: Date.now() < until };
    }

    // ---------- reading an uploaded part (website PDF "Question paper + Answer key") ----------
    const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    let pdfjsReady = null;
    function loadPdfJs() {
        if (g.pdfjsLib) return Promise.resolve(g.pdfjsLib);
        if (!pdfjsReady) pdfjsReady = new Promise((ok, bad) => {
            const s = document.createElement('script'); s.src = PDFJS + 'pdf.min.js';
            s.onload = () => { g.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; ok(g.pdfjsLib); };
            s.onerror = () => { pdfjsReady = null; bad(new Error('Could not load the PDF reader. Check the internet and try again.')); };
            document.head.appendChild(s);
        });
        return pdfjsReady;
    }
    // text of a page as rows (top to bottom) of words with x centres
    async function pageRows(page) {
        const tc = await page.getTextContent();
        const words = [];
        tc.items.forEach(it => {
            const str = String(it.str || ''); if (!str.trim()) return;
            const x = it.transform[4], y = it.transform[5], w = it.width || 0;
            // split "1 2 3" drawn as one item into words, spreading the width over the characters
            let pos = 0;
            str.split(/(\s+)/).forEach(tok => {
                if (tok.trim()) words.push({ t: tok, x: x + w * (pos + tok.length / 2) / str.length, x0: x + w * pos / str.length, x1: x + w * (pos + tok.length) / str.length, y, size: Math.abs(it.transform[3]) || Math.abs(it.transform[0]) || 10 });
                pos += tok.length;
            });
        });
        words.sort((a, b) => b.y - a.y || a.x - b.x);
        const rows = [];
        words.forEach(w => {
            const r = rows.find(r => Math.abs(r.y - w.y) < 3);
            if (r) r.words.push(w); else rows.push({ y: w.y, words: [w] });
        });
        rows.forEach(r => { r.words.sort((a, b) => a.x - b.x); r.text = r.words.map(w => w.t).join(' '); });
        return rows;
    }
    // answer key tables: a "Q. No" row and the "Answer" row under it; answers matched by column
    function keyFromRows(rows) {
        const answers = {};
        rows.forEach((r, i) => {
            if (!/^Q\s*\.?\s*No\.?/i.test(r.text)) return;
            const ans = rows.slice(i + 1, i + 3).find(x => /^Ans(wer)?\b/i.test(x.text)); if (!ans) return;
            const qs = r.words.filter(w => /^\d+$/.test(w.t));
            const as = ans.words.filter(w => !/^Ans(wer)?:?$/i.test(w.t));
            qs.forEach(q => {
                let best = null, bd = 1e9;
                as.forEach(a => { const d = Math.abs(a.x - q.x); if (d < bd) { bd = d; best = a; } });
                if (best && bd < 25) answers[+q.t] = best.t.toUpperCase();
            });
        });
        return answers;
    }
    // → { pages, questionPages, keyPages, titled, examName, answers {q: 'A'|'12'}, firstQ, lastQ, count, paperQs }
    // SERIES CHECK (Jan 2027): a Series B / C / D must have the same questions as Series A, only in another order.
    // Compared by the words of both PDFs (3+ letters, without the SET / SERIES labels; nothing is kept or shown): the
    // same questions shuffled give ~100 %, another paper of the same subjects ~50 %. null = too little text (scanned).
    async function wordsOf(bytes) {
        const lib = await loadPdfJs();
        const pdf = await lib.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;     // a copy: pdfBytes keeps its buffer for the viewer
        let all = '';
        for (let i = 1; i <= pdf.numPages; i++) { const c = await (await pdf.getPage(i)).getTextContent(); all += ' ' + c.items.map(x => x.str).join(' ').toUpperCase(); }
        const list = all.replace(/\b(?:SET|SERIES)\s*[-:\u2013.]?\s*(?:NO\.?\s*)?\(?\s*[A-D1-4]\b/g, ' ').match(/[A-Z]{3,}/g) || [];
        const bag = {}; list.forEach(w => { bag[w] = (bag[w] || 0) + 1; });
        return { bag, n: list.length, seq: list.join(' ') };
    }
    async function sameQuestions(file, urlA) {
        const [a, b] = await Promise.all([pdfBytes(urlA).then(wordsOf), file.arrayBuffer().then(wordsOf)]);
        if (a.n < 300 || b.n < 300) return null;
        let s = 0; for (const k in a.bag) s += Math.min(a.bag[k], b.bag[k] || 0);
        return { pct: Math.round(100 * s / Math.max(a.n, b.n)), sameOrder: a.seq === b.seq };
    }
    async function readPart(file) {
        const lib = await loadPdfJs();
        const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        const n = pdf.numPages, rowsOf = [];
        for (let i = 1; i <= n; i++) rowsOf.push(await pageRows(await pdf.getPage(i)));
        // key pages: the last pages that carry the "Answer Key" table
        let firstKey = n;
        for (let i = n - 1; i >= 0; i--) {
            const t = rowsOf[i].map(r => r.text).join('\n');
            if (/Answer\s*Key/i.test(t) || rowsOf[i].some(r => /^Q\s*\.?\s*No/i.test(r.text))) firstKey = i; else break;
        }
        const answers = {};
        rowsOf.slice(firstKey).forEach(rows => Object.assign(answers, keyFromRows(rows)));
        const qs = Object.keys(answers).map(Number).sort((a, b) => a - b);
        // title page: "Exam Name: <code>  Subject: …"
        let titled = false, examName = '';
        const first = rowsOf[0] || [];
        const er = first.find(r => /Exam\s*Name\s*:/i.test(r.text));
        if (er) { titled = true; examName = (er.text.split(/Exam\s*Name\s*:/i)[1] || '').split(/Subject\s*:/i)[0].trim(); }
        // where the title values and the page number sit (the server rewrites them when joining)
        const r1 = (n) => Math.round(n * 10) / 10;
        const titleBoxes = {};
        if (titled) {
            const labels = [['marks', /^Marks:?$/i], ['duration', /^Duration:?$/i], ['total', /^Ques:?$/i], ['subject', /^Subject:?$/i], ['name', /^Name:?$/i]];
            first.forEach(r => r.words.forEach((w, i) => {
                const hit = labels.find(([k, re]) => re.test(w.t) && !titleBoxes[k]); if (!hit) return;
                const vals = []; for (let j = i + 1; j < r.words.length && !/:$/.test(r.words[j].t) && !/^(Duration|Total|Subject|Marks|Exam)/i.test(r.words[j].t); j++) vals.push(r.words[j]);
                // the label too ("Total Ques:" starts at "Total"): the server may move it left to make room for a longer value
                const lab0 = (hit[0] === 'total' || hit[0] === 'name') && i > 0 && /^(Total|Exam)$/i.test(r.words[i - 1].t) ? r.words[i - 1] : w;
                if (vals.length) titleBoxes[hit[0]] = { x0: r1(vals[0].x0), x1: r1(vals[vals.length - 1].x1), y: r1(r.y), size: r1(vals[0].size), text: vals.map(v => v.t).join(' '),
                    lab: { x0: r1(lab0.x0), x1: r1(w.x1), size: r1(w.size), text: (lab0 === w ? '' : lab0.t + ' ') + w.t } };
            }));
        }
        let footer = null;
        (rowsOf[0] || []).forEach(r => { if (!footer && r.y < 40 && /^Page\s*No/i.test(r.text)) footer = { x0: r1(r.words[0].x0), x1: r1(r.words[r.words.length - 1].x1), y: r1(r.y), size: r1(r.words[0].size) }; });
        // question numbers printed in the paper ("Q51."): their places (kept for reference; nothing is renumbered now)
        const paperQs = new Set(), qLabels = [], seenQ = {};
        rowsOf.slice(0, firstKey).forEach((rows, p) => rows.forEach(r => {
            (r.text.match(/\bQ\s?(\d{1,3})\s?\./g) || []).forEach(m => paperQs.add(+m.replace(/\D/g, '')));
            r.words.forEach(w => {
                const m = /^Q(\d{1,3})\.$/.exec(w.t); if (!m) return;
                const q = +m[1]; seenQ[q] = (seenQ[q] || 0) + 1;
                qLabels.push({ p, n: q, x0: r1(w.x0), x1: r1(w.x1), y: r1(w.y), size: r1(w.size) });
            });
        }));
        // section headings "Mathematics (Q1 to 25)": the range is written again with the numbers of the whole paper
        const ranges = [];
        rowsOf.slice(0, firstKey).forEach((rows, p) => rows.forEach(r => r.words.forEach((w, i) => {
            const a = /^\(?Q(\d{1,3})$/.exec(w.t), t = r.words[i + 1], z = r.words[i + 2] && /^(\d{1,3})\)?$/.exec(r.words[i + 2].t);
            if (!a || !t || !/^to$/i.test(t.t) || !z) return;
            // brackets: in the same word, or a word of their own right next to it
            const pw = r.words[i - 1], nw = r.words[i + 3];
            const paren = w.t.startsWith('(') || !!(pw && /\($/.test(pw.t) && w.x0 - pw.x1 < 2), close = r.words[i + 2].t.endsWith(')') || !!(nw && /^\)/.test(nw.t) && nw.x0 - r.words[i + 2].x1 < 2);
            const own = (x) => x && /^[()]$/.test(x.t);       // a bracket drawn as its own word: its place and size
            ranges.push({ p, a: +a[1], b: +z[1], x0: r1(w.x0), x1: r1(r.words[i + 2].x1), y: r1(r.y), size: r1(w.size), paren, close,
                px0: paren && own(pw) ? r1(pw.x0) : null, px1: close && own(nw) ? r1(nw.x1) : null, psize: r1((own(pw) ? pw.size : own(nw) ? nw.size : w.size * 1.08)) });
        })));
        // how the options are labelled: "A) B) C) D)" or "1) 2) 3) 4)" (every subject of one paper must be the same)
        let optL = 0, optN = 0;
        rowsOf.slice(0, firstKey).forEach(rows => rows.forEach(r => r.words.forEach(w => {
            if (/^\(?[A-D]\)$/.test(w.t)) optL++; else if (/^\(?[1-4]\)$/.test(w.t)) optN++;
        })));
        const optStyle = optL > 2 * optN && optL >= 4 ? 'ABCD' : optN > 2 * optL && optN >= 4 ? '1234' : styleOfAnswers(answers);
        const durTxt = titleBoxes.duration ? String(titleBoxes.duration.text || '') : '';
        // the set printed on the pages by the paper website ("SET-B  Page No: 1"): the letter most pages carry
        const setVotes = {};
        rowsOf.forEach(rows => { const m = rows.map(r => r.text).join('\n').match(/\bSET\s*[-–]\s*([A-D])\b/); if (m) setVotes[m[1].toUpperCase()] = (setVotes[m[1].toUpperCase()] || 0) + 1; });
        const series = Object.keys(setVotes).sort((a, b) => setVotes[b] - setVotes[a])[0] || '';
        return { optStyle, series,
            pages: n, questionPages: firstKey, keyPages: n - firstKey, titled, examName, answers, titleBoxes, footer, qLabels, ranges, labelCounts: seenQ,
            duration: parseInt(durTxt.replace(/[^0-9]/g, ''), 10) || 0,
            firstQ: qs[0] || 0, lastQ: qs[qs.length - 1] || 0, count: qs.length, paperQs: [...paperQs].sort((a, b) => a - b)
        };
    }
    // ---------- the exam's pattern (📐 Exam Patterns): option style + the subject's sections ----------
    // a paper's exam type is a pattern's name (its code is the paper code's prefix: JM/…). OT / UT and types without
    // a pattern give null: today's rules (style read from the uploads) stay.
    let examPatCache = null;
    async function examPatterns() {
        if (examPatCache) return examPatCache;
        try { const d = await DB().collection('exam_settings').doc('exam_patterns').get(); examPatCache = (d.exists && d.data().patterns) || {}; }
        catch (e) { console.warn('exam patterns', e); return {}; }
        return examPatCache;
    }
    function examPatternOf(P, examType, combinedCode) {
        const list = Object.values(P || {}).filter(x => x && !x.archived && x.name);
        const t = norm(examType), pre = norm(String(combinedCode || '').split('/')[0]);
        return list.find(x => t && norm(x.name) === t) || list.find(x => pre && x.code && norm(x.code) === pre) || null;
    }
    // { pattern, optStyle, sections } for one subject of a paper (sections: [{ type, count }] or null when the
    // pattern does not list this subject)
    // the same subject: the same name, or the same first 4 letters (Maths / Mathematics) — as the server
    const sameSub = (a, b) => { a = norm(a); b = norm(b); return a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4)); };
    const examSubOf = (x, subject) => (x.subjectMode === 'STAGING' ? (x.subjects || [])[0] : (x.subjects || []).find(y => sameSub(y.name, subject))) || null;
    // marks of a subject in the pattern: option (Single) and numerical (Integer / Decimal) questions; null: not listed
    function examMarksOf(x, subject) {
        const s = x && examSubOf(x, subject); if (!s) return null;
        const n = (v, d) => (isFinite(Number(v)) && v !== '' && v !== null ? Math.abs(Number(v)) : d);
        const one = (types) => { const y = (s.sections || []).find(z => types.includes(z.type)); return y ? { correct: n((y.marks || {}).correct, 4), wrong: n((y.marks || {}).wrong, 0) } : null; };
        const mcq = one(['SINGLE']), num = one(['INTEGER', 'DECIMAL']);
        if (!mcq && !num) return null;
        const m = mcq || num, k = num || mcq;
        return { correct: m.correct, wrong: m.wrong, numCorrect: k.correct, wrongNum: k.wrong };
    }
    // the paper's subjects in the pattern's order (others follow as staged): { order, pattern } or null
    function examOrderOf(P, examType, combinedCode, subjects) {
        const x = examPatternOf(P, examType, combinedCode);
        if (!x || x.subjectMode === 'STAGING') return null;
        const left = (subjects || []).map(norm), out = [];
        (x.subjects || []).forEach(y => { const k = left.findIndex(z => sameSub(z, y.name)); if (k >= 0) out.push(left.splice(k, 1)[0]); });
        return out.length ? { order: out.concat(left), pattern: x.name } : null;
    }
    // where a subject's questions start in a pattern paper: 1 + the questions of the subjects before it in the
    // paper's order (JEE Mains: Physics 1, Chemistry 26, Mathematics 51). 0: unknown (a subject before it is not in the pattern)
    function examStartOf(P, examType, combinedCode, order, subject) {
        const x = examPatternOf(P, examType, combinedCode);
        if (!x || x.subjectMode === 'STAGING') return 0;
        let n = 1;
        for (const s of (order || [])) {
            if (sameSub(s, subject)) return n;
            const y = examSubOf(x, s); if (!y) return 0;
            n += (y.sections || []).reduce((t, z) => t + (+z.count || 0), 0);
        }
        return 0;
    }
    function examRuleOf(P, examType, combinedCode, subject) {
        const x = examPatternOf(P, examType, combinedCode);
        if (!x) return null;
        const s = examSubOf(x, subject);
        return { pattern: x.name, optStyle: x.optStyle === '1234' || x.optStyle === 'ABCD' ? x.optStyle : '',
            marks: examMarksOf(x, subject), duration: +x.duration || 0,
            sections: s ? (s.sections || []).map(y => ({ type: y.type, count: +y.count || 0 })) : null };
    }
    // the exam's rule on one read part: [{ ok, msg }] (rule: examRuleOf; series: B / C / D skip the section check,
    // their questions are shuffled)
    function checkRule(info, rule, series) {
        const out = [], add = (ok, msg) => out.push({ ok, msg });
        if (!rule || !rule.optStyle) return out;
        const want = rule.optStyle, qs = Object.keys(info.answers || {}).map(Number).sort((a, b) => a - b);
        const val = (q) => String(info.answers[q] == null ? '' : info.answers[q]).trim().toUpperCase();
        const other = want === '1234' ? 'ABCD' : '1234';
        if (info.optStyle === other) { add(false, `${rule.pattern} papers use options ${STYLE_TXT[want]}, but your PDF has ${STYLE_TXT[other]}. Download it again from the website with options ${STYLE_TXT[want]}.`); return out; }
        if (want === '1234') {
            const bad = qs.filter(q => !/^[1-4]$/.test(val(q)));
            if (bad.length) add(false, `${rule.pattern} has no numerical questions: every answer must be 1, 2, 3 or 4. Check Q${bad.slice(0, 6).join(', Q')}${bad.length > 6 ? '…' : ''}.`);
            else add(true, `Options ${STYLE_TXT[want]} ✓ as set for ${rule.pattern}`);
            return out;
        }
        // A B C D: numbers are numerical questions; with the subject's sections, each question must be of its section's kind
        const isNum = (v) => /^-?\d*\.?\d+$/.test(v), isOpt = (v) => /^[A-D]+$/.test(v);
        const secs = rule.sections || [], total = secs.reduce((a, x) => a + x.count, 0);
        const plain = secs.length && secs.every(x => ['SINGLE', 'INTEGER', 'DECIMAL'].includes(x.type));
        if (series && series !== 'A' || !plain || total !== qs.length) {
            const bad = qs.filter(q => !isNum(val(q)) && !isOpt(val(q)));
            if (bad.length) add(false, `Answers must be A, B, C, D or a number. Check Q${bad.slice(0, 6).join(', Q')}.`);
            else add(true, `Options ${STYLE_TXT[want]} ✓ as set for ${rule.pattern}`);
            return out;
        }
        const wrong = [], kinds = [];
        secs.forEach(x => { for (let k = 0; k < x.count; k++) kinds.push(x.type); });
        qs.forEach((q, j) => { const num = kinds[j] !== 'SINGLE', v = val(q); if (num ? !isNum(v) : !/^[A-D]$/.test(v)) wrong.push(`Q${q} (${num ? 'numerical' : 'option'})`); });
        const plan = secs.map(x => `${x.count} ${x.type === 'SINGLE' ? 'option' : 'numerical'}`).join(' + ');
        if (wrong.length) add(false, `${rule.pattern}: this subject is ${plan}. These answers are of the wrong kind: ${wrong.slice(0, 6).join(', ')}${wrong.length > 6 ? '…' : ''}. Fix the key on the website and download again.`);
        else add(true, `${plan} ✓ as in ${rule.pattern}`);
        return out;
    }

    // numerical answers the OMR sheet cannot take: its numerical boxes are digits 0-9 only (no decimal point, no minus).
    // -> [{ q, v }] (Dec 2026: a key with 0.2 could not be filled or read; the question had to be a bonus)
    function notWholeAnswers(info) {
        const a = (info && info.answers) || {};
        return Object.keys(a).map(Number).sort((x, y) => x - y).map(q => ({ q, v: String(a[q] == null ? '' : a[q]).trim() }))
            .filter(x => /\d/.test(x.v) && !/^[A-Da-d1-4]+$/.test(x.v) && !/^\d+$/.test(x.v));
    }
    function notWholeMsg(list) {
        return `Numerical answers must be whole numbers (0, 1, 2 …): the OMR sheet has no decimal point or minus sign, so students cannot fill them and the OMR cannot read them. Check ${list.slice(0, 6).map(x => 'Q' + x.q).join(', ')}${list.length > 6 ? '…' : ''}. Change the question on the website so the answer is a whole number (e.g. "nearest integer", or "the value is x × 10⁻¹, find x"), then download the PDF with the key again.`;
    }

    // checks of a read part: [{ ok, msg }]. want: { title, code, subject, taken: [{subject, start, end}] }.
    // The teacher numbers the questions (Physics Q1–25, Chemistry Q26–50 ...): the portal keeps these numbers,
    // it only checks they do not clash with a subject uploaded already (taken: other subjects, in the paper's order).
    function checkPart(info, want) {
        const out = [], add = (ok, msg) => out.push({ ok, msg });
        if (!info.count) { add(false, 'No answer key found on the last page. Download the PDF again from the website as "Question paper + Answer key".'); return out; }
        if (!info.questionPages) add(false, 'The PDF has only the answer key page, no questions.');
        const gaps = []; for (let q = info.firstQ; q <= info.lastQ; q++) if (!(q in info.answers)) gaps.push(q);
        if (gaps.length) add(false, `Answer key has no answer for Q${gaps.slice(0, 5).join(', Q')}${gaps.length > 5 ? '…' : ''}.`);
        const nw = notWholeAnswers(info);
        if (nw.length) add(false, notWholeMsg(nw));
        // the other subjects uploaded already: numbers must not clash, and follow the paper's subject order
        const order = (want.order || []).map(norm), me = order.indexOf(norm(want.subject));
        const bad = (want.taken || []).filter(t => t && t.end >= t.start && norm(t.subject) !== norm(want.subject)).filter(t => {
            const ti = order.indexOf(norm(t.subject));
            if (me >= 0 && ti >= 0) return ti < me ? info.firstQ <= t.end : info.lastQ >= t.start;   // before me: I start after it; after me: I end before it
            return info.firstQ <= t.end && info.lastQ >= t.start;
        });
        // a pattern paper: each subject has fixed numbers (JEE Mains Mathematics Q51–75)
        if (want.patStart && info.firstQ !== want.patStart) add(false, `In the ${want.rule && want.rule.pattern || 'exam'} pattern your questions start at Q${want.patStart} (your PDF starts at Q${info.firstQ}). Download again with question start ${want.patStart}.`);
        if (bad.length) add(false, `Your questions Q${info.firstQ}–Q${info.lastQ} clash with ${bad.map(t => `${t.subject} Q${t.start}–Q${t.end}`).join(', ')} (uploaded already). Number your questions on the website as agreed and download again.`);
        else add(true, `${info.count} questions (Q${info.firstQ}–Q${info.lastQ}) ✓ used as numbered`);
        // options labelled the same way as the subjects uploaded already (one paper, one style; the OMR follows it)
        const ruled = checkRule(info, want.rule, want.series);
        ruled.forEach(c => out.push(c));
        const others = ruled.length ? [] : (want.taken || []).filter(t => t && t.optStyle && norm(t.subject) !== norm(want.subject));
        const diff = info.optStyle ? others.filter(t => t.optStyle !== info.optStyle) : [];
        if (diff.length) add(false, `Your options are ${STYLE_TXT[info.optStyle]}, but ${diff.map(t => t.subject).join(', ')} (uploaded already) use ${STYLE_TXT[diff[0].optStyle]}. Download your paper again from the website with options as ${STYLE_TXT[diff[0].optStyle]}.`);
        else if (info.optStyle && others.length) add(true, `Options ${STYLE_TXT[info.optStyle]} ✓ same as the other subjects`);
        if (want.title) {
            if (!info.titled) add(false, 'Your part must have the title page (you are the first subject). Download "with title".');
            else add(true, 'Title page ✓ (the portal writes the paper code, all subjects, marks, questions and duration on it)');
            if (info.firstQ !== 1) add(false, `You are the first subject: your questions must start at Q1 (they start at Q${info.firstQ}). Download again with start number 1.`);
        } else if (info.titled) add(false, 'Your part must NOT have the title page (only the first subject has it). Download "without title".');
        else add(true, 'Without title ✓');
        return out;
    }

    // ---------- saving a part (teacher, or admin for a teacher) ----------
    // SERIES: Series A is the part itself (id as before); Series B / C / D of the same subject are extra uploads
    // (the same questions shuffled), id + '__SB' … The server joins one paper per series.
    const seriesOf = (x) => { const s = String(x == null ? '' : x).toUpperCase().replace(/SERIES|SET|[^A-Z]/g, ''); return /^[B-D]$/.test(s) ? s : 'A'; };
    const partId = (date, groupKey, subject, series) => (('pp_' + date + '_' + groupKey + '_' + norm(subject)).replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 140)) + (seriesOf(series) === 'A' ? '' : '__S' + seriesOf(series));
    const pgIdOf = (date, groupKey) => ('pg_' + date + '_' + groupKey).replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 80);
    // ctx: { date, groupKey, combinedCode, className, subjects, subject, shortCode, want:{title,code}, marking:{correct,wrong,wrongNum}, duration }
    async function savePart(ctx, file, info, who, opts) {
        opts = opts || {};
        const ser = seriesOf(ctx.series);
        const id = partId(ctx.date, ctx.groupKey, ctx.subject, ser), ref = DB().collection('paper_parts').doc(id);
        const prev = await ref.get(), p = prev.exists ? prev.data() : {};
        if (!opts.admin) {
            const lock = await lockInfo(ctx.date);
            if (lock.locked && !(p.unlockedUntil > Date.now())) throw new Error('Uploads for this exam are closed. Ask the admin.');
        }
        const subj = norm(ctx.subject), version = (p.version || 0) + 1, at = Date.now();
        const sref = g.firebase.storage().ref().child(`question_papers/PARTS/${ctx.date}/${ctx.groupKey}/${subj.replace(/[^A-Z0-9]/g, '_')}${ser === 'A' ? '' : '_SERIES_' + ser}_v${version}_${at}.pdf`);
        // a part saved again with "Print → Save as PDF" (Letter size, rotated pages …): put on A4 like every other paper
        let body = file;
        try {
            if (g.MinervaPaperLayout && g.MinervaPaperLayout.normalizeA4 && g.PDFLib) {
                const src = await g.PDFLib.PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true });
                const fixed = await g.MinervaPaperLayout.normalizeA4(src);
                if (fixed !== src) body = new Blob([await fixed.save()], { type: 'application/pdf' });
            }
        } catch (e) { console.warn('part kept as uploaded', e); }
        await sref.put(body, { contentType: 'application/pdf' });
        const url = await sref.getDownloadURL();
        const by = (who && (who.name || who.email)) || (opts.admin ? 'Admin' : 'Teacher');
        const doc = {
            date: ctx.date, groupKey: ctx.groupKey, paperGroupId: pgIdOf(ctx.date, ctx.groupKey),
            combinedCode: ctx.combinedCode || '', className: ctx.className || '', subjects: ctx.subjects || [], subject: subj, series: ser, shortCode: ctx.shortCode || p.shortCode || '',
            start: info.firstQ, count: info.count, title: !!ctx.want.title, titled: !!info.titled, optStyle: info.optStyle || '', qLabels: info.qLabels || [],
            marking: cleanMarking(ctx.marking), duration: ctx.want.title ? (Number(ctx.duration) || info.duration || 0) : 0,
            pages: info.pages, questionPages: info.questionPages, keyPages: info.keyPages, examName: info.examName || '',
            titleBoxes: info.titleBoxes || {}, footer: info.footer || null, ranges: info.ranges || [],
            answers: info.answers, url, storagePath: sref.fullPath, fileName: file.name, version,
            uploadedAt: at, uploadedBy: by + (opts.admin ? ' (admin)' : ''), uploadedByEmail: String((who && who.email) || '').toLowerCase(),
            unlockedUntil: 0, deletedAt: 0,     // a re-upload after a delete is live again
            history: g.firebase.firestore.FieldValue.arrayUnion({ version, at, by: by + (opts.admin ? ' (admin)' : ''), storagePath: sref.fullPath, fileName: file.name })
        };
        await ref.set(doc, { merge: true });
        return { id, doc };
    }
    function cleanMarking(m) {
        const n = (v, d) => { const x = Math.abs(Number(v)); return isFinite(x) && String(v).trim() !== '' ? x : d; };
        m = m || {};
        return { correct: n(m.correct, DEFAULT_MARKING.correct) || DEFAULT_MARKING.correct, wrong: n(m.wrong, DEFAULT_MARKING.wrong), wrongNum: n(m.wrongNum, DEFAULT_MARKING.wrongNum) };
    }
    // removes an uploaded part (paper + answer key are one PDF): the whole paper waits for a new upload.
    // Teacher: only before the lock (or while the admin has opened it). The file stays in the history.
    async function deletePart(ctx, who, opts) {
        opts = opts || {};
        const ref = DB().collection('paper_parts').doc(partId(ctx.date, ctx.groupKey, ctx.subject, ctx.series));
        const prev = await ref.get(); if (!prev.exists) return false;
        const p = prev.data();
        if (!opts.admin) {
            const lock = await lockInfo(ctx.date);
            if (lock.locked && !(p.unlockedUntil > Date.now())) throw new Error('Uploads for this exam are closed. Ask the admin.');
        }
        // the record stays (history + the old files for the cleanup); only the current file is taken off
        const by = (who && (who.name || who.email)) || (opts.admin ? 'Admin' : 'Teacher');
        await ref.set({ storagePath: '', url: '', answers: {}, count: 0, deletedAt: Date.now(),
            history: g.firebase.firestore.FieldValue.arrayUnion({ at: Date.now(), by: by + (opts.admin ? ' (admin)' : ''), deleted: true, version: 0 }) }, { merge: true });
        return true;
    }
    // opens an uploaded part without its answer key page(s): only the question pages (the key has its own button).
    // The question-only copy is made once per file and kept (prefetchQuestions makes it before the click), so a
    // second click, or a click after the card has loaded, opens at once.
    const _qCache = {};
    function questionsBlob(url, questionPages) {
        const k = url + '#' + (questionPages || 0);
        if (!_qCache[k]) _qCache[k] = (async () => {
            if (!g.PDFLib || !questionPages) throw new Error('no reader');
            const src = await g.PDFLib.PDFDocument.load(await (await fetch(url)).arrayBuffer(), { ignoreEncryption: true });
            const n = Math.min(questionPages, src.getPageCount());
            if (n >= src.getPageCount()) return null;                       // no key page in the file: open it as it is
            const out = await g.PDFLib.PDFDocument.create();
            (await out.copyPages(src, [...Array(n).keys()])).forEach(pg => out.addPage(pg));
            return URL.createObjectURL(new Blob([await out.save()], { type: 'application/pdf' }));
        })().catch(e => { delete _qCache[k]; throw e; });
        return _qCache[k];
    }
    // ---- question paper viewer: inside the page (no new tab / outside PDF app), question pages only ----
    // A new tab pointed at a PDF later was slow on phones (handed to another app) and on PCs often stayed blank
    // until the tab was left and opened again. pdf.js draws the pages here instead, the first page as soon as it is ready.
    const _bytes = {};
    function pdfBytes(url) {
        if (!_bytes[url]) _bytes[url] = (async () => {
            let last = '';
            for (let t = 0; t < 3; t++) {          // storage sometimes answers 429 / 503 for a moment: try again
                if (t) await new Promise(r => setTimeout(r, 1200 * t));
                try { const r = await fetch(url); if (r.ok) return await r.arrayBuffer(); last = String(r.status); if (![429, 500, 502, 503, 504].includes(r.status)) break; }
                catch (e) { last = e.message; }
            }
            throw new Error('Could not download the paper (' + last + ')');
        })().catch(e => { delete _bytes[url]; throw e; });
        return _bytes[url];
    }
    // only the small PDF reader is loaded ahead (papers are downloaded when opened: no data used for papers not viewed)
    function prefetchQuestions(url, questionPages) { loadPdfJs().catch(() => {}); }
    async function viewQuestions(url, questionPages) {
        const old = document.getElementById('mp-qview'); if (old) old.remove();
        const box = document.createElement('div'); box.id = 'mp-qview';
        box.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.92);display:flex;flex-direction:column';
        box.innerHTML = '<div style="display:flex;align-items:center;gap:8px;padding:10px 12px;background:#0f172a;color:#fff;font:800 13px system-ui">'
            + '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">&#128196; Question paper <span data-st style="font-weight:600;color:#94a3b8"></span></span>'
            + '<button data-zo style="background:#334155;color:#fff;border:0;border-radius:8px;padding:6px 10px;font:800 13px system-ui">&minus;</button>'
            + '<button data-zi style="background:#334155;color:#fff;border:0;border-radius:8px;padding:6px 10px;font:800 13px system-ui">+</button>'
            + '<button data-x style="background:#e11d48;color:#fff;border:0;border-radius:8px;padding:6px 12px;font:800 12px system-ui">&#10005; Close</button></div>'
            + '<div data-pages style="flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:12px 8px;text-align:center"><div data-msg style="color:#e2e8f0;font:700 14px system-ui;margin-top:30vh">&#9203; Opening the question paper&hellip;</div></div>';
        document.body.appendChild(box);
        const st = box.querySelector('[data-st]'), pages = box.querySelector('[data-pages]'), msg = box.querySelector('[data-msg]');
        let closed = false, zoom = 1, doc = null, n = 0, gen = 0;
        const close = () => { closed = true; box.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = e => { if (e.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey);
        box.querySelector('[data-x]').onclick = close;
        const draw = async () => {
            const my = ++gen;
            pages.querySelectorAll('canvas').forEach(c => c.remove());
            const w = Math.max(200, Math.min(pages.clientWidth - 16, 900)), dpr = Math.min(2, g.devicePixelRatio || 1);
            for (let i = 1; i <= n; i++) {
                if (closed || my !== gen) return;
                const page = await doc.getPage(i);
                const base = page.getViewport({ scale: 1 });
                const scale = Math.min(w / base.width, 2.5) * zoom;
                const vp = page.getViewport({ scale: scale * dpr });
                const c = document.createElement('canvas');
                c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
                c.style.cssText = `display:block;margin:0 auto 12px;background:#fff;box-shadow:0 4px 18px rgba(0,0,0,.4);width:${Math.floor(vp.width / dpr)}px;max-width:none`;
                pages.appendChild(c);
                await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                if (msg) msg.remove();
                st.textContent = `\u00B7 ${n} page${n > 1 ? 's' : ''}`;
            }
        };
        box.querySelector('[data-zi]').onclick = () => { if (doc) { zoom = Math.min(3, zoom * 1.25); draw(); } };
        box.querySelector('[data-zo]').onclick = () => { if (doc) { zoom = Math.max(0.5, zoom / 1.25); draw(); } };
        try {
            const [lib, buf] = await Promise.all([loadPdfJs(), pdfBytes(url)]);
            if (closed) return;
            doc = await lib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
            const qp = Number(questionPages) || 0;
            n = qp > 0 ? Math.min(qp, doc.numPages) : doc.numPages;     // answer-key pages at the end are not shown
            await draw();
        } catch (e) {
            if (closed) return;
            pages.innerHTML = '';
            const d = document.createElement('div'); d.style.cssText = 'color:#fecaca;font:700 14px system-ui;margin-top:25vh;padding:0 16px';
            d.textContent = '\u26A0\uFE0F ' + (e && e.message ? e.message : 'Could not open the paper.') + ' ';
            const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open the file instead';
            a.style.cssText = 'color:#93c5fd;text-decoration:underline'; d.appendChild(a); pages.appendChild(d);
        }
    }
    // admin: let the teacher upload again after the lock (for some hours)
    async function unlockPart(ctx, hours, who) {
        const ref = DB().collection('paper_parts').doc(partId(ctx.date, ctx.groupKey, ctx.subject));
        const until = Date.now() + hours * 3600 * 1000;
        await ref.set({ date: ctx.date, groupKey: ctx.groupKey, paperGroupId: pgIdOf(ctx.date, ctx.groupKey), subject: norm(ctx.subject), combinedCode: ctx.combinedCode || '',
            unlockedUntil: until, history: g.firebase.firestore.FieldValue.arrayUnion({ at: Date.now(), by: ((who && (who.name || who.email)) || 'Admin') + ' (admin)', unlockedUntil: until }) }, { merge: true });
        return until;
    }

    // the whole-paper key of x's paper group: the same questions corrected there at once (the join that follows
    // makes the same answers). An earlier correction of these questions by the exam office is replaced by this one.
    async function patchHandKey(x, changed, answers, by) {
        const pgId = x.paperGroupId || pgIdOf(x.date, x.groupKey), L = seriesOf(x.series);
        let off = 0;     // where the part's numbers sit in the whole paper, as the server joins them
        try { const b = await DB().collection('paper_builds').doc(pgId).get(); const row = ((b.exists && b.data().order) || []).find(o => norm(o.subject) === norm(x.subject));
              if (row && row.start > 0) off = row.start - (Number(x.start) || row.start); } catch (e) {}
        const kref = DB().collection('exam_answer_keys').doc(L === 'A' ? pgId : pgId + '__S' + L), k = await kref.get();
        if (!k.exists) return false;
        const d = k.data(), a = JSON.parse(JSON.stringify(d.answers || {})), first = Object.keys(a)[0], nested = first !== undefined && isNaN(parseInt(first, 10));
        const over = { ...(d.answerOverrides || {}) };
        changed.forEach(q => {
            const pq = String(q + off);
            delete over[pq];
            if (!nested) { a[pq] = answers[q]; return; }
            const box = Object.keys(a).find(s => a[s] && a[s][pq] !== undefined) || Object.keys(a).find(s => norm(s) === norm(x.subject)) || norm(x.subject);
            (a[box] = a[box] || {})[pq] = answers[q];
        });
        // update (not set with merge): a merge KEPT the removed corrections inside the map, so the server put the office's
        // old answer back a minute later and the teacher's correction was lost (Dec 2026)
        const at = { ...(d.answerOverridesAt || {}) }; Object.keys(at).forEach(q => { if (over[q] === undefined) delete at[q]; });
        await kref.update({ answers: a, ...(d.answerOverrides ? { answerOverrides: over, answerOverridesAt: at } : {}), updatedAt: Date.now(), updatedBy: by + ' · ' + norm(x.subject) + ' part key' });
        return d.source !== 'parts';
    }
    // admin: correct answers of an uploaded part from the 🔑 Key window. edits = { ownQ: 'A' | '12' } (the part's own numbers).
    // The part is saved with the new answers → the server joins the paper again and remakes the combined key.
    // A combined key edited by hand (not "joined from parts") is never remade by the server, so the same questions
    // are corrected in it here too: the whole-paper key always matches the part.
    async function editPartKey(p, edits, who) {
        const fv = g.firebase.firestore.FieldValue, by = ((who && (who.name || who.email)) || 'Admin') + ' (' + ((who && who.role) || 'admin') + ')';
        const clean = (v) => { v = String(v == null ? '' : v).toUpperCase().trim(); return /^\d+$/.test(v) ? String(parseInt(v, 10)) : v; };
        const old = p.answers || {}, vals = Object.values(old).map(clean);
        // a key written as 1 2 3 4 (NEET style) stays 1 2 3 4: a correction typed as a letter is written as its number
        const digitsOnly = vals.length && vals.every(v => /^[1-4]$/.test(v));
        const answers = {};
        Object.keys(old).forEach(q => { answers[q] = clean(old[q]); });
        const changed = [];
        Object.keys(edits || {}).forEach(q => { let v = clean(edits[q]); if (digitsOnly && /^[A-D]$/.test(v)) v = String('ABCD'.indexOf(v) + 1); if (v && v !== answers[q]) { answers[q] = v; changed.push(+q); } });
        if (!changed.length) return { changed: [] };
        // a part used here as a copy of another paper's upload: the correction goes to that upload (the copies follow it)
        let src = null;
        if (p.copiedFrom) try { const d = await DB().collection('paper_parts').doc(p.copiedFrom).get(); if (d.exists) src = { id: d.id, ...d.data() }; } catch (e) {}
        let handKey = false;
        // the whole-paper key at once (the server join does the same a minute later; a teacher without the right to
        // write keys only waits for that join)
        for (const x of [p, src].filter(Boolean)) { try { if (await patchHandKey(x, changed, answers, by)) handKey = true; } catch (e) { if (!(who && who.role === 'teacher')) throw e; } }
        await DB().collection('paper_parts').doc(src ? src.id : partId(p.date, p.groupKey, p.subject, p.series)).set({ answers, keyEditedAt: Date.now(),
            history: fv.arrayUnion({ at: Date.now(), by, keyEdited: changed.map(q => `Q${q}: ${clean(old[q]) || '–'}→${answers[q]}`).join(', '), version: p.version || 1 }) }, { merge: true });
        // the copy used in this paper follows its source at the next join: ask for that join now
        if (src) await DB().collection('paper_parts').doc(partId(p.date, p.groupKey, p.subject, p.series)).set({ rebuildRequestedAt: Date.now() }, { merge: true });
        p.answers = answers;
        return { changed, handKey, shared: !!src };
    }

    // the joined paper's state in words: the same text on Exam Mapping, Manage Uploads and the teacher card
    // b = paper_builds doc (or null), uploaded = number of parts uploaded
    function buildStatus(b, uploaded) {
        uploaded = uploaded || 0;
        // a join running now (the server marks it; a run that died is asked for again by the server's watchdog)
        if (b && b.buildingAt) {
            const min = Math.floor((Date.now() - b.buildingAt) / 60000);
            return min < 10 ? { tone: 'waiting', text: `⏳ Joining the paper… (started ${min ? min + ' min ago' : 'just now'})${b.status === 'ready' ? ' · the old copy is shown until it is done' : ''}` }
                : { tone: 'error', text: `⚠️ Joining is taking long — the server tries again by itself${b.buildTries ? ' (try ' + (b.buildTries + 1) + ' of 3)' : ''}` };
        }
        if (b && b.status === 'ready') {
            const ser = (b.series || []).length ? ` · Series A${b.series.map(x => ', ' + x.series).join('')}` : '';
            const warn = (b.seriesWarnings || []).length ? ' · ⚠️ ' + b.seriesWarnings.join('; ') : '';
            return { tone: (b.seriesWarnings || []).length ? 'error' : 'ready', text: `✅ Paper ready · ${b.pages} pages · ${b.layout === 'A3_BOOKLET' ? 'A3 booklet' : 'A4'}${ser}${(b.gaps || []).length ? ' · ⚠️ unused numbers ' + b.gaps.join('; ') : ''}${warn}` };
        }
        if (b && b.status === 'manual') return { tone: 'manual', text: '✋ Full paper uploaded by hand (parts not used)' };
        if (b && b.status === 'error') return { tone: 'error', text: '⚠️ Joining failed' + (b.reason ? ': ' + b.reason : '') + ((b.buildTries || 0) < 3 && !/Press Rebuild/.test(b.reason || '') ? ' · the server tries again by itself in a few minutes' : '') };
        // a paper with no part uploaded anywhere (subjective, IT, PE, uploaded whole) has nothing to join yet: no "missing" list
        if (b && b.status === 'waiting' && (uploaded || (b.uploaded || []).length || (b.order || []).some(o => o.uploaded) || (b.clash || []).length)) {
            const n = (b.order || []).length;
            if ((b.clash || []).length) return { tone: 'error', text: '⚠️ Question numbers clash: ' + b.clash.join('; ') };
            return { tone: 'waiting', text: `⏳ ${uploaded}/${n || '?'} parts${(b.missing || []).length ? ' · missing ' + b.missing.join(', ') : ''}${!n && b.reason ? ' · ' + b.reason : ''}` };
        }
        if (uploaded) return { tone: 'waiting', text: `⏳ ${uploaded} part(s) uploaded` };
        return { tone: 'none', text: '📦 Parts: none uploaded yet' };
    }
    // answers can be flat {"1":"A"} or (old keys) by subject {"PHYSICS":{"1":"A"}}
    function flatAnswers(a) {
        const out = {}; a = a || {};
        const first = Object.keys(a)[0];
        if (first !== undefined && isNaN(parseInt(first, 10))) Object.values(a).forEach(m => Object.keys(m || {}).forEach(q => { out[parseInt(q, 10)] = m[q]; }));
        else Object.keys(a).forEach(q => { out[parseInt(q, 10)] = a[q]; });
        return out;
    }
    // answer key as an Excel file. Column A = question, B = answer (the answer-key upload reads the same layout).
    // sheets: [{ name, answers, ranges: [{subject, start, end}], shift (part → whole paper), marking, bonus, drop }]
    function keyExcel(fileName, sheets) {
        if (!g.XLSX) { alert('Excel library not loaded. Refresh the page and try again.'); return false; }
        const wb = g.XLSX.utils.book_new(), used = new Set();
        (sheets || []).forEach((s, i) => {
            const ans = flatAnswers(s.answers);
            const qs = Object.keys(ans).map(Number).filter(n => n > 0).sort((a, b) => a - b);
            const subOf = (q) => { const r = (s.ranges || []).find(r => q >= Number(r.start || r.from) && q <= Number(r.end || r.to)); return r ? r.subject : (s.subject || ''); };
            const hasShift = s.shift !== undefined && s.shift !== null && Number(s.shift) !== 0;
            const head = ['Q No', 'Answer', 'Subject', 'Type'];
            if (hasShift) head.push('Q No in whole paper');
            if (s.marking) head.push('Marks if correct', 'Minus if wrong');
            if (s.notes) head.push('Note');
            const rows = [head];
            qs.forEach(q => {
                let a = String(ans[q] == null ? '' : ans[q]).trim(); if (/^[a-d]$/.test(a)) a = a.toUpperCase();
                const isNum = !/^[A-Da-d]$/.test(a) && a !== '';
                const row = [q, isNum && /^-?\d+(\.\d+)?$/.test(a) ? Number(a) : a, subOf(q), isNum ? 'Numeric' : 'MCQ'];
                if (hasShift) row.push(q + Number(s.shift));
                if (s.marking) row.push(Number(s.marking.correct ?? 4), Number(isNum ? (s.marking.wrongNum ?? s.marking.wrong ?? 0) : (s.marking.wrong ?? 1)));
                if (s.notes) row.push(s.notes[q] || '');
                rows.push(row);
            });
            const ws = g.XLSX.utils.aoa_to_sheet(rows);
            ws['!cols'] = head.map((h, k) => ({ wch: k === 2 ? 14 : Math.max(8, h.length + 2) }));
            let name = String(s.name || ('Key ' + (i + 1))).replace(/[\\\/\?\*\[\]:]/g, '-').slice(0, 31) || 'Key';
            while (used.has(name)) name = name.slice(0, 28) + '_' + (i + 1);
            used.add(name);
            g.XLSX.utils.book_append_sheet(wb, ws, name);
        });
        if (!wb.SheetNames.length) { alert('No answer key to download.'); return false; }
        g.XLSX.writeFile(wb, String(fileName || 'answer_key').replace(/[\\\/\?\*\[\]:"<>|]/g, '-') + '.xlsx');
        return true;
    }

    g.MinervaParts = { sameQuestions, examPatterns, examPatternOf, examRuleOf, examStartOf, examOrderOf, examMarksOf, checkRule, keyFixInfo, seriesOf, DEFAULT_MARKING, cleanMarking, patternKey, sectionPatternKey, sectionsOf, pickPattern, loadPattern, savePattern, withStarts, patternText, getSettings, saveSettings, holidays, lockDateSync, lockInfo, seatingLockInfo, unlockSeating, isWorkingDay, readPart, checkPart, notWholeAnswers, notWholeMsg, loadPdfJs, savePart, deletePart, unlockPart, editPartKey, viewQuestions, prefetchQuestions, partId, pgIdOf, ownRanges, startHint, buildStatus, flatAnswers, keyExcel };
})(window);
