// =====================================================================================
// PAPER MAPPING — read-only view for every teacher (teacher-exam.html, Exams tab)
// Who is making which paper on an exam date, every branch. Nothing can be edited here;
// HODs keep editing in their own mapping window.
// Reads: the date list (1 small doc per branch, once) and, per date picked, that date's
// exam_mappings + exam_schedules of each branch. No student lists. Each date is read once.
// =====================================================================================
(function () {
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const U = (v) => String(v == null ? '' : v).trim().toUpperCase();
    const PM = { dates: null, cache: {}, rows: [], q: '', mineOnly: false };

    function css() {
        if (document.getElementById('pm-css')) return;
        const s = document.createElement('style'); s.id = 'pm-css';
        s.textContent = `.pm-t{width:100%;border-collapse:separate;border-spacing:0;font-size:12px}.pm-t th{position:sticky;top:0;background:#f8fafc;z-index:1;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:#64748b;text-align:left;padding:8px;border-bottom:1px solid #e2e8f0}
        .pm-t td{padding:8px;border-bottom:1px solid #f1f5f9;vertical-align:top}.pm-t tr.pm-me td{background:#ecfeff}.pm-t tr.pm-none td{background:#fff7ed}
        .pm-chip{display:inline-block;font-size:10px;font-weight:800;padding:1px 7px;border-radius:999px;margin:1px 2px 1px 0;background:#eef2ff;color:#3730a3;border:1px solid #e0e7ff}
        .pm-sub{font-weight:900;color:#0f172a}.pm-who{font-weight:800;color:#0f766e}.pm-f{font-size:11px;font-weight:800;padding:4px 10px;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:#475569}.pm-f.on{background:#0f766e;color:#fff;border-color:#0f766e}`;
        document.head.appendChild(s);
    }

    function modal() {
        let m = document.getElementById('pm-modal');
        if (m) return m;
        css();
        m = document.createElement('div'); m.id = 'pm-modal';
        m.className = 'fixed inset-0 bg-slate-900/70 backdrop-blur-sm z-[300] hidden items-center justify-center p-0 sm:p-4';
        m.innerHTML = `<div class="bg-white w-full max-w-5xl h-full sm:h-[90vh] sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
            <div class="bg-gradient-to-r from-teal-700 to-cyan-700 text-white px-4 sm:px-6 py-3 flex items-center gap-3 shrink-0">
                <span class="text-2xl">🗂️</span><div class="flex-1 min-w-0"><div class="font-black uppercase tracking-widest text-sm">Paper mapping</div>
                <div class="text-[10px] font-bold text-teal-100 uppercase tracking-widest">Who is making which paper · view only</div></div>
                <button onclick="pmClose()" class="bg-white/15 hover:bg-rose-600 w-9 h-9 rounded-xl font-black">✕</button></div>
            <div class="p-3 border-b border-slate-200 bg-slate-50 flex flex-wrap gap-2 items-center shrink-0">
                <select id="pm-date" onchange="pmLoad()" class="border-2 border-slate-200 rounded-xl px-3 py-2 text-xs font-black outline-none focus:border-teal-500"></select>
                <select id="pm-branch" onchange="pmDraw()" class="border-2 border-slate-200 rounded-xl px-3 py-2 text-xs font-black outline-none focus:border-teal-500"></select>
                <input id="pm-q" oninput="PMq(this.value)" placeholder="Search subject, class, teacher…" class="flex-1 min-w-[160px] border-2 border-slate-200 rounded-xl px-3 py-2 text-xs font-bold outline-none focus:border-teal-500">
                <button id="pm-mine" onclick="pmMine()" class="pm-f">👤 Mine only</button>
            </div>
            <div id="pm-sum" class="px-4 py-2 text-[11px] font-bold text-slate-500 shrink-0"></div>
            <div id="pm-body" class="flex-1 overflow-auto"></div></div>`;
        document.body.appendChild(m);
        return m;
    }

    async function loadDates() {
        if (PM.dates) return PM.dates;
        const set = new Set();
        await Promise.all(teBranchCodes().map(async c => {
            const m = await db.collection(ExamCtx.prefixOf(c) + 'exam_meta').doc('dates').get().catch(() => null);
            if (m && m.exists && m.data().dates) Object.keys(m.data().dates).forEach(d => set.add(d));
        }));
        if (!set.size) {   // no date index yet: read the schedules once
            await Promise.all(teBranchCodes().map(async c => {
                const sn = await db.collection(ExamCtx.prefixOf(c) + 'exam_schedules').get().catch(() => null);
                if (sn) sn.forEach(d => { if (d.data().date) set.add(d.data().date); });
            }));
        }
        const sp = window.ExamIndex ? ExamIndex.split(Object.fromEntries([...set].map(d => [d, 1]))) : null;
        PM.dates = sp ? sp.upcoming.concat(sp.past) : [...set].sort();
        return PM.dates;
    }

    // (class, section, subject) of a schedule doc, old and new formats
    function schedulePieces(d) {
        const out = [];
        const push = (cls, sec, sub) => { if (cls && sec && sub) out.push({ cls: U(cls), sec: U(sec), sub: U(sub) }); };
        if (Array.isArray(d.targets) && d.targets.length) {
            d.targets.forEach(t => (t.sections || []).forEach(s => {
                const sName = typeof s === 'object' ? s.section : s;
                const subs = typeof s === 'object' && s.subjects ? s.subjects : (t.subjects || []);
                (Array.isArray(subs) ? subs : [subs]).forEach(sub => push(t.className, sName, sub));
            }));
        } else {
            (Array.isArray(d.subjects) ? d.subjects : [d.subject]).forEach(sub => push(d.className, d.section, sub));
        }
        return out.filter(p => !/^(BREAK|LUNCH|ASSEMBLY)/.test(p.sub));
    }

    async function readDate(date) {
        if (PM.cache[date]) return PM.cache[date];
        const codes = teBranchCodes();
        const optP = db.collection('admin_paper_groups').where('date', '==', date).get().then(sn => sn.docs.map(d => d.data()).filter(g => g.isOptionalPaper && !g.superseded)).catch(() => []);
        const per = await Promise.all(codes.map(c => Promise.all([
            db.collection(ExamCtx.prefixOf(c) + 'exam_mappings').where('date', '==', date).get().catch(() => ({ forEach() {} })),
            db.collection(ExamCtx.prefixOf(c) + 'exam_schedules').where('date', '==', date).get().catch(() => ({ forEach() {} }))
        ])));
        // one row per paper: same subject + S.No. on this date (a clubbed paper is saved once per branch)
        const papers = new Map(), covered = new Set(), sched = [];
        // the same rule as every screen (paper-group-engine.js): a section's current record is the newest of its branch
        const res = window.PGEngine ? PGEngine.resolveMappings(codes, per.map(x => x[0])) : null;
        codes.forEach((c, i) => {
            per[i][0].forEach(doc => {
                const m = doc.data(); if (m.isDeleted || m.status === 'DELETED') return;
                const sub = U(m.subject), key = `${sub}|${U(m.sNo) || doc.id}`;
                const p = papers.get(key) || { subject: sub, sNo: m.sNo || '', code: m.shortCode || '', mode: m.mode || '', dept: m.department || m.creatorDept || '', who: m.assignedTeacherName || m.creatorPerson || '', whoEmail: String(m.assignedTeacherEmail || '').toLowerCase(), whoBranch: m.creatorBranch || '', sections: [] };
                const secs = Array.isArray(m.sections) && m.sections.length ? m.sections.map(s => typeof s === 'object' ? { cls: s.className || m.className, sec: s.section } : { cls: m.className, sec: s }) : [{ cls: m.className, sec: m.section || m.sectionName }];
                secs.forEach(s => {
                    if (!s.sec) return;
                    const cur = res && res.get(c, s.cls, s.sec, sub);
                    if (cur && cur.docId !== doc.id) return;       // an older record of this section: not shown
                    const k = `${c}|${U(s.cls)}|${U(s.sec)}`;
                    if (!p.sections.some(x => x.k === k)) p.sections.push({ k, branch: c, cls: U(s.cls), sec: U(s.sec) });
                    covered.add(`${k}|${sub}`);
                });
                if (!p.code && m.shortCode) p.code = m.shortCode;
                if (p.sections.length) papers.set(key, p);
            });
            per[i][1].forEach(doc => schedulePieces(doc.data()).forEach(x => sched.push({ branch: c, ...x })));
        });
        // scheduled but nobody mapped yet
        const missing = new Map();
        sched.forEach(x => {
            if (covered.has(`${x.branch}|${x.cls}|${x.sec}|${x.sub}`)) return;
            const p = missing.get(x.sub) || { subject: x.sub, none: true, sections: [] };
            const k = `${x.branch}|${x.cls}|${x.sec}`;
            if (!p.sections.some(s => s.k === k)) p.sections.push({ k, branch: x.branch, cls: x.cls, sec: x.sec });
            missing.set(x.sub, p);
        });
        // optional papers (same subject, for the students ticked in Students Manager)
        (await optP).forEach(g => {
            const sub = U((g.subjects || [])[0]);
            papers.set(`OPT|${sub}|${g.combinedCode}`, { subject: sub + ' · Optional paper', sNo: '', code: g.combinedCode || '', mode: g.paperType === 'SUBJECTIVE' ? 'Subjective' : 'OMR',
                dept: '', who: g.coordinatorPerson || '', whoEmail: '', whoBranch: g.coordinatorBranch || '',
                sections: (g.sectionKeys || []).map(k => { const [b, c, sec] = String(k).split('|'); return { k: `${U(b)}|${U(c)}|${U(sec)}`, branch: U(b), cls: U(c), sec: U(sec) }; }), optCount: g.onlyCount || 0 });
        });
        const rows = [...papers.values()].sort((a, b) => a.subject.localeCompare(b.subject) || String(a.sNo).localeCompare(String(b.sNo), undefined, { numeric: true }))
            .concat([...missing.values()].sort((a, b) => a.subject.localeCompare(b.subject)));
        rows.forEach(r => r.sections.sort((a, b) => a.k.localeCompare(b.k, undefined, { numeric: true })));
        PM.cache[date] = rows;
        return rows;
    }

    window.openPaperMappingView = async function () {
        const m = modal();
        m.classList.replace('hidden', 'flex');
        const bs = document.getElementById('pm-branch');
        if (!bs.options.length) bs.innerHTML = '<option value="ALL">All branches</option>' + teBranchCodes().map(c => `<option value="${c}">${esc(teBranchName(c))}</option>`).join('');
        const ds = document.getElementById('pm-date');
        if (!ds.options.length) {
            ds.innerHTML = '<option>Loading dates…</option>';
            const dates = await loadDates();
            ds.innerHTML = dates.length ? dates.map(d => `<option value="${d}">${new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</option>`).join('') : '<option value="">No exam dates</option>';
        }
        pmLoad();
    };
    window.pmClose = () => document.getElementById('pm-modal').classList.replace('flex', 'hidden');
    window.PMq = (v) => { PM.q = v.trim().toLowerCase(); pmDraw(); };
    window.pmMine = () => { PM.mineOnly = !PM.mineOnly; document.getElementById('pm-mine').classList.toggle('on', PM.mineOnly); pmDraw(); };

    window.pmLoad = async function () {
        const date = document.getElementById('pm-date').value, body = document.getElementById('pm-body');
        if (!date) { body.innerHTML = ''; return; }
        if (!PM.cache[date]) body.innerHTML = '<div class="text-center py-20 text-slate-400 font-black text-xs uppercase tracking-widest animate-pulse">Loading…</div>';
        try { PM.rows = await readDate(date); pmDraw(); }
        catch (e) { console.error(e); body.innerHTML = `<div class="text-center py-16 text-rose-600 font-bold text-sm">Could not load: ${esc(e.message)}</div>`; }
    };

    window.pmDraw = function () {
        const br = document.getElementById('pm-branch').value;
        const st = typeof activeStaff !== 'undefined' && activeStaff ? activeStaff : {};
        const me = String(st.email || '').toLowerCase();
        const myName = U(st.name);
        const isMe = (r) => !r.none && ((me && r.whoEmail === me) || (myName && U(r.who) === myName));
        const multi = teBranchCodes().length > 1;
        const secTxt = (s) => `${multi && br === 'ALL' ? teBranchName(s.branch).slice(0, 3) + ' · ' : ''}${s.cls} ${s.sec}`;
        const rows = PM.rows.map(r => ({ ...r, sections: br === 'ALL' ? r.sections : r.sections.filter(s => s.branch === br) }))
            .filter(r => r.sections.length)
            .filter(r => !PM.mineOnly || isMe(r))
            .filter(r => !PM.q || [r.subject, r.who, r.dept, r.code, r.sNo, ...r.sections.map(secTxt)].join(' ').toLowerCase().includes(PM.q));
        const made = rows.filter(r => !r.none).length, none = rows.filter(r => r.none).length;
        document.getElementById('pm-sum').innerHTML = `${made} paper(s) mapped${none ? ` · <span class="text-orange-600">${none} subject(s) not assigned yet</span>` : ''} · <span class="text-cyan-700">your papers are highlighted</span>`;
        const body = document.getElementById('pm-body');
        if (!rows.length) { body.innerHTML = '<div class="text-center py-16 text-slate-400 font-bold text-sm">Nothing to show for this date.</div>'; return; }
        body.innerHTML = `<table class="pm-t"><thead><tr><th>Subject</th><th>Classes</th><th>Paper made by</th><th class="hidden sm:table-cell">S.No. · Code</th><th class="hidden sm:table-cell">Mode</th></tr></thead><tbody>
            ${rows.map(r => `<tr class="${r.none ? 'pm-none' : isMe(r) ? 'pm-me' : ''}">
                <td><div class="pm-sub">${esc(r.subject)}</div>${r.dept ? `<div class="text-[10px] font-bold text-slate-400">${esc(r.dept)}</div>` : ''}</td>
                <td>${r.sections.map(s => `<span class="pm-chip">${esc(secTxt(s))}</span>`).join('')}</td>
                <td>${r.none ? '<span class="text-orange-600 font-black text-[11px]">Not assigned yet</span>' : `<div class="pm-who">${esc(r.who || '—')}${isMe(r) ? ' <span class="text-[10px] text-cyan-700">(you)</span>' : ''}</div>${r.whoBranch && multi ? `<div class="text-[10px] font-bold text-slate-400">${esc(teBranchName(U(r.whoBranch)))}</div>` : ''}<div class="sm:hidden text-[10px] font-bold text-slate-400">${esc([r.sNo, r.code, r.mode].filter(Boolean).join(' · '))}</div>`}</td>
                <td class="hidden sm:table-cell text-[11px] font-bold text-slate-600 whitespace-nowrap">${esc([r.sNo, r.code].filter(Boolean).join(' · ') || '—')}</td>
                <td class="hidden sm:table-cell text-[11px] font-bold text-slate-600">${esc(r.mode || (r.none ? '' : '—'))}</td></tr>`).join('')}
            </tbody></table>`;
    };
})();
