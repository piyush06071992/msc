// paper-group-engine.js — ONE place that turns
//   staged exams (<branch>exam_schedules)  +  HOD clubbing (<branch>exam_mappings)
// into paper groups, and keeps admin_paper_groups in step with them.
//
// Used by admin-exam (Paper groups view) and teacher-exam (HOD "Save all mappings").
// Every reader of admin_paper_groups skips docs with superseded: true (see PGEngine.live).
//
// Rules (same for every screen):
//  • HOD record of a section+subject = the newest exam_mappings doc of THAT branch that lists the section.
//  • A saved paper group stays the same paper (same doc id, coordinator, uploads, parts) while the same
//    fingerprint exists, or — after a code/teacher change — while the same sections + subjects stay together.
//  • A saved group whose sections were detached / re-clubbed is marked superseded (kept for history,
//    ignored by every list). Re-clubbing back to it revives it.
//  • Past dates are never rewritten.
//  • A paper group made for a direct upload (fromUpload, paper-publish.js) is adopted when the same paper is mapped,
//    never superseded.
(function () {
    const U = (x) => String(x || '').trim().toUpperCase();
    const nn = (x) => String(x || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const T = (x) => String(x || '').trim();
    const OPTSUB_FROM = '2026-12-03';

    function papersOf(d) {
        const all = (d.subjects || []).map(U);
        if (Array.isArray(d.optionalPapers)) return {
            main: Array.isArray(d.mainSubjects) ? d.mainSubjects.map(U) : all,
            // an optional paper can have its own exam type / mode (e.g. main paper OT online, optional paper UT offline)
            opt: d.optionalPapers.map(p => ({ optionalSubject: U(p.optionalSubject), subjects: [...new Set((p.subjects || []).map(U))], ...(p.mergeKey ? { mergeKey: p.mergeKey } : {}), ...(p.type ? { type: p.type } : {}), ...(p.mode ? { mode: p.mode } : {}) })).filter(p => p.optionalSubject && p.subjects.length)
        };
        const legacy = (d.optionalStaged || []).map(U);
        return { main: all.filter(x => !legacy.includes(x)), opt: legacy.map(x => ({ optionalSubject: x, subjects: [x] })) };
    }

    // HOD records → one answer per branch|class|section|SUBJECT (newest doc of that branch wins)
    function resolveMappings(codes, mapSnaps) {
        const own = {};
        codes.forEach((branch, i) => (mapSnaps[i] || { forEach() {} }).forEach(doc => {
            const m = doc.data();
            const subject = U(m.subject);
            if (!subject) return;
            const rec = {
                ...m, shortCode: T(m.shortCode), teacherName: m.assignedTeacherName || m.creatorPerson || '',
                teacherEmail: m.assignedTeacherEmail || '', sNo: m.sNo || '', mode: m.mode || 'Offline',
                timestamp: m.timestamp || 0, docId: doc.id, branch
            };
            const put = (c, s) => {
                c = T(c); s = T(s); if (!c || !s) return;
                const k = `${U(branch)}|${U(c)}|${U(s)}|${subject}`;
                if (!own[k] || own[k].timestamp <= rec.timestamp) own[k] = rec;
            };
            const secs = m.sections || [];
            if (secs.length) secs.forEach(sec => (sec && typeof sec === 'object') ? put(sec.className, sec.section) : put(m.className, sec));
            else put(m.className, m.section || m.sectionName);
        }));
        return {
            get: (branch, c, s, subject) => own[`${U(branch)}|${U(c)}|${U(s)}|${U(subject)}`] || null,
            all: own
        };
    }

    // exam type → the short code of its 📐 Exam Pattern ("JEE Advanced" → "JA"); the 5 fixed types stay as they are
    let TYPE_CODES = {}, typeCodesP = null;
    const typeCodeOf = (t) => TYPE_CODES[U(t)] || U(t || 'EXAM');
    function loadTypeCodes(db, fresh) {
        if (typeCodesP && !fresh) return typeCodesP;
        typeCodesP = db.collection('exam_settings').doc('exam_patterns').get().then(d => {
            const p = (d.exists && d.data().patterns) || {}, m = {};
            Object.values(p).forEach(x => { if (x && !x.archived && x.name && x.code) m[U(x.name)] = U(x.code).replace(/[^A-Z0-9-]/g, ''); });
            TYPE_CODES = m; return m;
        }).catch(e => { console.warn('pattern short codes not read', e); typeCodesP = null; return TYPE_CODES; });
        return typeCodesP;
    }
    // [Exam type code]/[section codes]/[optional subject]/[DDMM]
    function combinedCodeOf(g, date, secCodeMap) {
        const secCodes = [...new Set((g.sectionKeys || []).map(sk => {
            const [b, c, s] = sk.split('|');
            const key = `${b}_${T(c)}_${T(s)}`.toUpperCase();
            return (secCodeMap && secCodeMap[key]) || s;
        }))];
        const d = String(date || '').split('-');
        const dSuffix = d.length === 3 ? `/${d[2]}${d[1]}` : '';
        const optTag = g.optionalSubject ? '/' + String(g.optionalSubject).replace(/[^A-Z0-9]/gi, '') : '';
        return `${typeCodeOf(g.examType)}/${secCodes.join('/')}${optTag}${dSuffix}`.toUpperCase();
    }

    const sig = (sectionKeys, subjects, opt) => [...(sectionKeys || [])].map(U).sort().join(',') + '#' + [...(subjects || [])].map(U).sort().join(',') + '#' + U(opt);

    // input: { date, codes, sched:[snap], maps:[snap], struct:[snap], pgDocs:[{id,...data}] } (arrays aligned with codes)
    // returns { groups, writes, secCodeMap, schedDocs, mapRes }
    function compute(input) {
        const { date, codes } = input;
        const none = { forEach() {} };
        const sched = input.sched.map(s => s || none), struct = input.struct.map(s => s || none);

        const secCodeMap = {};
        codes.forEach((c, i) => struct[i].forEach(d => {
            const s = d.data();
            if (s.className && s.sectionName) secCodeMap[`${c}_${U(s.className)}_${U(s.sectionName)}`] = s.shortCode || s.sectionName;
        }));

        // 1. staged sections → subjects, exam type, mode, staged optional papers
        const sectionSubjects = {}, examTypeBySection = {}, examModeBySection = {}, optPapersBySec = {};
        codes.forEach((branch, i) => sched[i].forEach(doc => {
            const p = doc.data();
            const proc = (cName, secName, subs) => {
                const k = branch + '|' + cName + '|' + secName;
                if (!sectionSubjects[k]) sectionSubjects[k] = new Set();
                (Array.isArray(subs) ? subs : [subs]).forEach(s => { if (s) sectionSubjects[k].add(s.trim().toUpperCase()); });
                examTypeBySection[k] = p.type || 'EXAM';
                if (!(p.targets && p.targets.length)) papersOf(p).opt.forEach(op => { const l = (optPapersBySec[k] = optPapersBySec[k] || []); if (!l.some(q => q.optionalSubject === op.optionalSubject)) l.push(op); });
                examModeBySection[k] = p.mode || 'Offline';
            };
            if (p.targets && p.targets.length > 0) {
                p.targets.forEach(t => t.sections.forEach(s => {
                    const sn = typeof s === 'object' ? s.section : s;
                    const sb = typeof s === 'object' && s.subjects ? s.subjects : (t.subjects || []);
                    proc(t.className, sn, sb);
                }));
            } else proc(p.className, p.section, papersOf(p).main);
        }));
        const schedDocs = {};
        const addSched = (k, rec) => (schedDocs[k] = schedDocs[k] || []).push(rec);
        codes.forEach((c, i) => sched[i].forEach(d => {
            const x = d.data();
            if (x.className && x.section) addSched(`${c}|${x.className}|${x.section}`, { branch: c, id: d.id, data: x });
            else if (x.targets && x.targets.length) x.targets.forEach(t => (t.sections || []).forEach(s => {     // staged for several sections at once
                const sn = typeof s === 'object' ? s.section : s;
                if (t.className && sn) addSched(`${c}|${t.className}|${sn}`, { branch: c, id: d.id, data: x, viaTargets: true });
            }));
        }));

        // 2. HOD records
        const mapRes = resolveMappings(codes, input.maps);
        const hod = (secKey, sub) => { const [b, c, s] = secKey.split('|'); return mapRes.get(b, c, s, sub); };

        // 3. sections with the same subjects + the same HOD codes = one paper
        const fingerprintGroups = {}, fpSubjects = {}, fpOptional = {}, fpSkip = {}, fpOptPaper = {}, fpType = {}, fpMode = {};
        const optBySec = {};
        codes.forEach((c, i) => struct[i].forEach(d => {
            const st = d.data();
            if (st.className && (st.sectionName || st.section)) optBySec[`${c}|${nn(st.className)}|${nn(st.sectionName || st.section)}`] = new Set((st.optionalSubjects || []).map(nn).filter(Boolean));
        }));
        const splitOptional = date >= OPTSUB_FROM;
        Object.keys(sectionSubjects).forEach(secKey => {
            const all = Array.from(sectionSubjects[secKey]).sort();
            const [sb, sc, ss] = secKey.split('|');
            const explicit = optPapersBySec[secKey] || [];
            const opts = explicit.length ? new Set() : (splitOptional ? (optBySec[`${sb}|${nn(sc)}|${nn(ss)}`] || new Set()) : new Set());
            const subjects = all.filter(sub => !opts.has(nn(sub)));
            const skip = explicit.map(p => p.optionalSubject).sort();
            const code = (sub) => (hod(secKey, sub) || {}).shortCode || '';
            const add = (fp, subs, opt) => {
                (fingerprintGroups[fp] = fingerprintGroups[fp] || []).push(secKey);
                fpSubjects[fp] = fpSubjects[fp] || new Set();
                subs.forEach(x => fpSubjects[fp].add(x));
                if (opt) fpOptional[fp] = opt;
            };
            // one paper = the same subjects AND the same HOD paper codes. A section where no HOD has mapped any subject
            // yet has no codes to compare, so it stays its own paper (before: every unmapped section with the same
            // subjects on the date was shown as one combined paper, across classes and branches)
            if (subjects.length) { const fp = (subjects.some(sub => code(sub)) ? '' : 'UNMAPPED|' + secKey + '|') + subjects.map(sub => sub + ':' + code(sub)).join('||'); add(fp, subjects, ''); if (skip.length) (fpSkip[fp] = fpSkip[fp] || {})[secKey] = skip; }
            explicit.forEach(op => {
                const subs = op.subjects.slice().sort();
                const fp = 'OPTPAPER|' + op.optionalSubject + '|' + (op.mergeKey ? 'M:' + op.mergeKey : secKey);
                add(fp, subs, op.optionalSubject);
                fpOptPaper[fp] = op.mergeKey || '';
                if (op.type) fpType[fp] = op.type;
                if (op.mode) fpMode[fp] = op.mode;
            });
            all.filter(sub => opts.has(nn(sub))).forEach(sub => add('OPTSUB|' + sub + ':' + code(sub), [sub], sub));
        });

        // saved docs: by fingerprint (a live one first, else a superseded one that can be revived)
        const pgDocs = (input.pgDocs || []).filter(d => !d.isExtra);
        const byFp = {};
        pgDocs.forEach(d => {
            if (!d.fingerprint) return;
            const cur = byFp[d.fingerprint];
            const better = !cur || (!!cur.superseded !== !!d.superseded ? !d.superseded : (cur.timestamp || 0) < (d.timestamp || 0));
            if (better) byFp[d.fingerprint] = d;
        });

        const groups = [], used = new Set();
        Object.keys(fingerprintGroups).forEach(fp => {
            const secKeys = fingerprintGroups[fp];
            const parts = secKeys.map(k => k.split('|'));
            const branches = new Set(parts.map(p => p[0]));
            const classes = new Set(parts.map(p => p[1]));
            const sections = parts.map(p => p[2]);
            const branchClassSections = {};
            secKeys.forEach(sk => {
                const [b, c, s] = sk.split('|');
                ((branchClassSections[b] = branchClassSections[b] || {})[c] = branchClassSections[b][c] || new Set()).add(s);
            });
            const subjects = Array.from(fpSubjects[fp] || []).sort();
            const isOptPaper = fp in fpOptPaper;
            const subjectDetails = {};
            if (!isOptPaper) subjects.forEach(sub => { for (const sk of secKeys) { const hd = hod(sk, sub); if (hd) { subjectDetails[sub] = hd; break; } } });
            const allMapped = subjects.every(sub => subjectDetails[sub] && subjectDetails[sub].shortCode);
            const someMapped = subjects.some(sub => subjectDetails[sub] && subjectDetails[sub].shortCode);
            const status = isOptPaper ? 'ready' : (allMapped ? 'ready' : (someMapped ? 'partial' : 'pending'));
            let h = 0; for (let i = 0; i < fp.length; i++) { h = ((h << 5) - h) + fp.charCodeAt(i); h |= 0; }
            const groupKey = ('grp_' + Math.abs(h) + '_' + Array.from(classes).sort().join('').replace(/[^a-zA-Z0-9]/g, '')).substring(0, 50);
            groups.push({
                fingerprint: fp, groupKey, sectionKeys: secKeys, isCombined: secKeys.length > 1 || branches.size > 1,
                branchSet: branches, classSet: classes, className: Array.from(classes).sort().join('/'),
                branchClassSections,
                sections: sections.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
                subjectSet: new Set(subjects), subjectDetails,
                examType: fpType[fp] || examTypeBySection[secKeys[0]] || 'EXAM', status,
                // every section staged with the same exam type (only then the saved paper follows a type change)
                oneType: fpType[fp] ? true : secKeys.every(k => (examTypeBySection[k] || '') === (examTypeBySection[secKeys[0]] || '')),
                // online only when every section is online: a paper printed for any section needs its PDF
                mode: fpMode[fp] || (secKeys.every(k => examModeBySection[k] === 'Online') ? 'Online' : 'Offline'),
                mixedMode: fpMode[fp] ? false : new Set(secKeys.map(k => examModeBySection[k] || 'Offline')).size > 1,
                optionalSubject: fpOptional[fp] || '',
                skipBySection: fpSkip[fp] || {},
                skipOptional: [...new Set(Object.values(fpSkip[fp] || {}).flat())].sort(),
                isOptPaper, mergeKey: fpOptPaper[fp] || '',
                saved: null
            });
        });
        // match: same fingerprint first, then same sections + subjects (HOD changed a code / teacher only)
        groups.forEach(g => { const d = byFp[g.fingerprint]; if (d && !used.has(d.id)) { g.saved = d; used.add(d.id); } });
        groups.forEach(g => {
            if (g.saved) return;
            const want = sig(g.sectionKeys, g.subjectSet, g.optionalSubject);
            const d = pgDocs.filter(x => !used.has(x.id) && sig(x.sectionKeys, x.subjects, x.optionalSubject) === want)
                .sort((a, b) => (!!a.superseded - !!b.superseded) || ((b.timestamp || 0) - (a.timestamp || 0)))[0];
            if (d) { g.saved = d; used.add(d.id); }
        });
        // a paper that grew (more sections clubbed in): keeps the saved paper whose sections are all inside it
        groups.forEach(g => {
            if (g.saved) return;
            const mine = new Set(g.sectionKeys.map(U)), subs = [...g.subjectSet].map(U).sort().join(',');
            const d = pgDocs.filter(x => !used.has(x.id) && (x.sectionKeys || []).length && (x.sectionKeys || []).every(k => mine.has(U(k)))
                    && [...(x.subjects || [])].map(U).sort().join(',') === subs && U(x.optionalSubject) === U(g.optionalSubject))
                .sort((a, b) => (!!a.superseded - !!b.superseded) || ((b.sectionKeys || []).length - (a.sectionKeys || []).length) || ((b.timestamp || 0) - (a.timestamp || 0)))[0];
            if (d) { g.saved = d; used.add(d.id); }
        });

        // writes that bring admin_paper_groups in step
        const writes = [];
        const subExamsOf = (g) => { const o = {}; g.subjectSet.forEach(sub => { const d = g.subjectDetails[sub] || {}; o[sub] = { shortCode: d.shortCode || '', teacherName: d.teacherName || 'Pending' }; }); return o; };
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        groups.forEach(g => {
            const d = g.saved;
            if (!d) return;
            g.groupKey = d.groupKey || g.groupKey;           // the stored identity (paper parts / builds use it)
            g.savedDocId = d.id;
            const upd = {};
            if (d.superseded) { upd.superseded = false; upd.supersededAt = 0; }
            if (d.fingerprint !== g.fingerprint) upd.fingerprint = g.fingerprint;
            const keys = [...g.sectionKeys].sort();
            if (!same([...(d.sectionKeys || [])].sort(), keys)) {
                upd.sectionKeys = g.sectionKeys; upd.branches = Array.from(g.branchSet); upd.className = g.className;
                if (d.combinedCode) upd.combinedCode = combinedCodeOf({ ...g, examType: d.examType || g.examType }, date, secCodeMap);
            }
            if (!same([...(d.subjects || [])].sort(), Array.from(g.subjectSet).sort())) upd.subjects = Array.from(g.subjectSet);
            if (d.autoCreated && (d.mode || 'Offline') !== g.mode) upd.mode = g.mode;
            // the exam type changed in the staging (e.g. NT → UT): the main paper follows it too (its pattern, subject
            // order, marks and code prefix come from the type), when all its sections have the same new type
            if (!g.isOptPaper && g.oneType && d.examType && g.examType && g.examType !== 'EXAM' && d.examType !== g.examType) {
                upd.examType = g.examType; if (d.combinedCode) upd.combinedCode = String(d.combinedCode).replace(/^[^/]*\//, typeCodeOf(g.examType) + '/');
            }
            if (g.isOptPaper) {                              // optional paper: its own type / mode follow the staging
                if ((d.mode || 'Offline') !== g.mode) upd.mode = g.mode;
                if (d.examType && d.examType !== g.examType) { upd.examType = g.examType; if (d.combinedCode) upd.combinedCode = String(d.combinedCode).replace(/^[^/]*\//, typeCodeOf(g.examType) + '/'); }
            }   // staging changed online/offline (a mode the admin set by hand stays)
            // a code made with the pattern's full name ("JEE ADVANCED/…") takes its short code ("JA/…")
            { const cc = upd.combinedCode || d.combinedCode || '', t = upd.examType || d.examType || g.examType, pre = cc.split('/')[0];
              if (cc && pre === U(t) && typeCodeOf(t) !== pre) upd.combinedCode = typeCodeOf(t) + cc.slice(pre.length); }
            if (!g.isOptPaper) { const se = subExamsOf(g); if (!same(d.subExams || {}, se)) upd.subExams = se; }
            if (Object.keys(upd).length) writes.push({ id: d.id, data: upd });
            Object.assign(d, upd);
        });
        const goneNow = [];
        pgDocs.forEach(d => { if (!used.has(d.id) && !d.superseded && !d.fromUpload) { writes.push({ id: d.id, data: { superseded: true, supersededAt: Date.now() } }); goneNow.push(d); } });
        // a paper that became a NEW paper group (a subject added / removed, sections re-clubbed): the new record names
        // the old one (replaces), so the server takes the exam office's answer-key corrections, bonus and dropped
        // questions from it (the teachers' parts already follow by section). They used to stay on the old record.
        const replacedFor = (g) => { const mine = new Set((g.sectionKeys || []).map(U)); const o = goneNow.find(d => (d.sectionKeys || []).some(k => mine.has(U(k))) && !!d.optionalSubject === !!g.optionalSubject && !!d.isOptionalPaper === !!g.isOptPaper); return o ? o.id : ''; };

        // a paper gets its record and combined code by itself as soon as one subject is mapped (the code needs only
        // the sections, exam type and date), so each teacher uploads his part without waiting for the other subjects;
        // the whole paper is joined when every part has arrived. No coordinator needed. Same record the old
        // coordinator save made (id pg_<date>_<groupKey>).
        groups.forEach(g => {
            if (g.status === 'pending') return;
            if (g.saved) {
                if (!g.saved.combinedCode) { const cc = combinedCodeOf(g, date, secCodeMap); writes.push({ id: g.saved.id, data: { combinedCode: cc } }); g.saved.combinedCode = cc; }
                return;
            }
            const id = ('pg_' + date + '_' + g.groupKey).replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 80);
            const doc = {
                date, groupKey: g.groupKey, className: g.className, branches: Array.from(g.branchSet), sectionKeys: g.sectionKeys,
                subjects: Array.from(g.subjectSet), fingerprint: g.fingerprint, combinedCode: combinedCodeOf(g, date, secCodeMap),
                examType: g.examType || 'EXAM', mode: g.mode || 'Offline', subExams: g.isOptPaper ? {} : subExamsOf(g),
                skipOptional: g.skipOptional || [], skipBySection: g.skipBySection || {},
                ...(g.optionalSubject ? { optionalSubject: g.optionalSubject, paperType: 'OBJECTIVE', maxMarks: 0 } : {}),
                timestamp: Date.now(), superseded: false, autoCreated: true
            };
            const rep = replacedFor(g); if (rep) doc.replaces = rep;
            writes.push({ id, data: doc });
            g.saved = { id, ...doc }; g.savedDocId = id;
        });

        groups.forEach(g => {
            const s = g.saved || {};
            Object.assign(g, {
                combinedCode: s.combinedCode || '', coordinator: s.coordinatorPerson || '',
                coordinatorBranch: s.coordinatorBranch || '', coordinatorDept: s.coordinatorDept || '', coordinatorPerson: s.coordinatorPerson || '',
                paperType: s.paperType || '', maxMarks: s.maxMarks || 0
            });
        });
        return { groups, writes, secCodeMap, schedDocs, mapRes };
    }

    function todayIso() { const o = new Date().getTimezoneOffset() * 60000; return new Date(Date.now() - o).toISOString().split('T')[0]; }

    async function apply(db, writes, date) {
        if (!writes.length || !date || date < todayIso()) return 0;
        for (let i = 0; i < writes.length; i += 400) {
            const b = db.batch();
            writes.slice(i, i + 400).forEach(w => b.set(db.collection('admin_paper_groups').doc(w.id), w.data, { merge: true }));
            await b.commit();
        }
        return writes.length;
    }

    // reads every branch (no filter), computes, writes. Throws if any read fails (never guesses from half the data).
    async function read(db, date, codes, prefixOf) {
        await loadTypeCodes(db);
        const per = await Promise.all(codes.map(c => Promise.all([
            db.collection(prefixOf(c) + 'exam_schedules').where('date', '==', date).get(),
            db.collection(prefixOf(c) + 'exam_mappings').where('date', '==', date).get(),
            db.collection(prefixOf(c) + 'institute_structure').get()
        ])));
        const pg = await db.collection('admin_paper_groups').where('date', '==', date).get();
        return { date, codes, sched: per.map(p => p[0]), maps: per.map(p => p[1]), struct: per.map(p => p[2]), pgDocs: pg.docs.map(d => ({ id: d.id, ...d.data() })) };
    }
    async function sync(db, date, codes, prefixOf) {
        const r = compute(await read(db, date, codes, prefixOf));
        return apply(db, r.writes, date);
    }

    const live = (g) => !!g && !g.superseded;

    window.PGEngine = { compute, apply, read, sync, resolveMappings, combinedCodeOf, papersOf, live, OPTSUB_FROM, typeCodeOf, loadTypeCodes };
})();
