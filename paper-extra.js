// =====================================================================================
// OPTIONAL PAPER (admin-exam → Exam Mapping)
// Some students write another paper of the SAME subject ("optional paper"; they are ticked once in
// Students Manager: students.optionalPaper = true). Nothing in scheduling / HOD mapping changes: the
// section keeps its normal paper. For an exam date + subject, admin sets up the optional paper here:
// sections, its students (pre-ticked from Students Manager), maker / coordinator, paper type and exam
// type. Everything after that works per paper group: the coordinator uploads the paper (+ answer key if
// objective), seating prints each listed student this paper, OMR reading accepts it only for them,
// subjective marks are entered in the Evaluator (Manual Entry), and the Results Hub shows it as its own
// paper. Wording is neutral on purpose ("Optional paper" only).
//
// admin_paper_groups/{id}: usual paper-group fields +
//   isExtra: true, isOptionalPaper: true, onlyLabel: 'Optional paper',
//   onlyStudentIds [ids], onlyRolls ["BRANCH|roll"], onlyCount,
//   paperType: 'OBJECTIVE' | 'SUBJECTIVE', examType: 'UT' | 'OT' | 'TERMINAL' | …, maxMarks (subjective)
// =====================================================================================
(function () {
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const U = (v) => String(v == null ? '' : v).trim().toUpperCase();
    const rollOf = (s) => String(s.rollNo || '').replace(/[^0-9]/g, '');   // digits only, as on the OMR sheet
    const PX = { date: '', secs: [], students: {}, edit: null, list: [] };
    // the 📝 Optional paper tick in force on this paper's date (it has a w.e.f. date: optional-paper-rule.js tickedOn)
    const tickOn = (x) => window.OptPaperRule ? OptPaperRule.tickedOn(x, PX.date) : x.optionalPaper === true;
    const LABEL = 'Optional paper';

    const nameOf = (t) => { const k = Object.keys(t.details || {}).find(x => x.toLowerCase().includes('name')); return k ? t.details[k] : t.email; };

    // ---------- strip in the mapping view: optional papers of this date ----------
    window.pxStrip = function (date, groups) {
        PX.date = date; PX.list = groups || [];
        const el = document.getElementById('px-strip'); if (!el) return;
        el.innerHTML = `<div class="flex flex-wrap items-center gap-2 mt-2">
            <button onclick="pxOpen()" class="bg-teal-600 hover:bg-teal-500 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest shadow-sm">➕ Optional paper</button>
            ${PX.list.map(g => `<button onclick="pxOpen('${esc(g.id)}')" class="bg-teal-50 border border-teal-200 text-teal-800 px-2.5 py-1 rounded-lg text-[10px] font-black" title="Edit">
                📝 ${esc((g.subjects || []).join(', '))} · ${esc((g.sectionKeys || []).map(k => k.split('|').slice(1).join(' ')).join(', '))} · ${g.onlyCount || (g.onlyStudentIds || []).length} students · ${g.paperType === 'SUBJECTIVE' ? 'subjective' : 'OMR'} · ${esc(g.coordinatorPerson || 'no maker')}</button>`).join('')}
        </div>`;
    };

    function modal() {
        let m = document.getElementById('px-modal');
        if (m) return m;
        m = document.createElement('div'); m.id = 'px-modal';
        m.className = 'fixed inset-0 bg-slate-900/70 backdrop-blur-sm z-[400] hidden items-center justify-center p-0 sm:p-4';
        m.innerHTML = `<div class="bg-white w-full max-w-4xl h-full sm:h-[92vh] sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
            <div class="bg-gradient-to-r from-teal-700 to-cyan-700 text-white px-5 py-3 flex items-center gap-3 shrink-0">
                <span class="text-2xl">📝</span><div class="flex-1"><div class="font-black uppercase tracking-widest text-sm">Optional paper</div>
                <div class="text-[10px] font-bold text-teal-100 uppercase tracking-widest" id="px-sub"></div></div>
                <button onclick="pxClose()" class="bg-white/15 hover:bg-rose-600 w-9 h-9 rounded-xl font-black">✕</button></div>
            <div id="px-body" class="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50"></div>
            <div class="p-3 bg-white border-t border-slate-200 flex gap-2 items-center shrink-0">
                <button id="px-del" onclick="pxDelete()" class="hidden bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-4 py-2.5 rounded-xl text-xs font-black uppercase">🗑 Delete</button>
                <div class="flex-1 text-[11px] font-bold text-slate-500" id="px-count"></div>
                <button onclick="pxClose()" class="bg-slate-100 hover:bg-slate-200 text-slate-600 px-4 py-2.5 rounded-xl text-xs font-black uppercase">Cancel</button>
                <button id="px-save" onclick="pxSave()" class="bg-teal-600 hover:bg-teal-500 text-white px-5 py-2.5 rounded-xl text-xs font-black uppercase shadow">💾 Save</button>
            </div></div>`;
        document.body.appendChild(m);
        return m;
    }
    window.pxClose = () => document.getElementById('px-modal').classList.replace('flex', 'hidden');

    // sections and subjects staged for this date, every branch
    async function loadSecs(date) {
        const out = [];
        await Promise.all(axBranchCodes().map(async (c) => {
            const snap = await db.collection(axPrefix(c) + 'exam_schedules').where('date', '==', date).get().catch(() => null);
            if (!snap) return;
            snap.forEach(doc => {
                const d = doc.data();
                const add = (cls, sec, subs) => { (Array.isArray(subs) ? subs : [subs]).forEach(sub => { if (cls && sec && sub) out.push({ branch: c, cls: String(cls).trim(), sec: String(sec).trim(), sub: U(sub), type: d.type || 'UT', mode: d.mode || 'Offline' }); }); };
                if (Array.isArray(d.targets) && d.targets.length) d.targets.forEach(t => (t.sections || []).forEach(s => add(t.className, typeof s === 'object' ? s.section : s, typeof s === 'object' && s.subjects ? s.subjects : (t.subjects || []))));
                else add(d.className, d.section, Array.isArray(d.subjects) ? d.subjects : d.subject);
            });
        }));
        const seen = new Set();
        return out.filter(x => { const k = `${x.branch}|${U(x.cls)}|${U(x.sec)}|${x.sub}`; if (seen.has(k)) return false; seen.add(k); return true; });
    }
    async function studentsOf(branch, cls, sec) {
        const k = `${branch}|${U(cls)}|${U(sec)}`;
        if (!PX.students[k]) {
            const snap = await db.collection(axPrefix(branch) + 'students').where('className', '==', cls).where('section', '==', sec).get().catch(() => ({ docs: [] }));
            PX.students[k] = snap.docs.map(d => ({ id: d.id, branch, ...d.data() })).filter(s => s.isActive !== false && String(s.admissionStatus || 'APPROVED').toUpperCase() !== 'REJECTED')
                .sort((a, b) => String(a.rollNo).localeCompare(String(b.rollNo), undefined, { numeric: true }));
        }
        return PX.students[k];
    }

    window.pxOpen = async function (id) {
        const date = (document.getElementById('map-view-date') || {}).value || PX.date;
        if (!date) return alert('Pick the exam date first.');
        PX.date = date;
        const m = modal(); m.classList.replace('hidden', 'flex');
        const body = document.getElementById('px-body');
        body.innerHTML = '<div class="text-center py-16 text-slate-400 font-black text-xs uppercase tracking-widest animate-pulse">Loading…</div>';
        PX.edit = id ? (PX.list.find(g => g.id === id) || null) : null;
        document.getElementById('px-del').classList.toggle('hidden', !PX.edit);
        document.getElementById('px-sub').innerText = new Date(date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + (PX.edit ? ' · editing' : ' · new');
        if (typeof ensureTeachers === 'function') await ensureTeachers();
        PX.secs = await loadSecs(date);
        // only sections with at least one student ticked for the optional paper (Students Manager)
        const secKeys = [...new Set(PX.secs.map(x => `${x.branch}|${x.cls}|${x.sec}`))];
        const flagged = new Set();
        await Promise.all(secKeys.map(async k => { const [b, c, s] = k.split('|'); if ((await studentsOf(b, c, s)).some(tickOn)) flagged.add(k); }));
        PX.secs = PX.secs.filter(x => flagged.has(`${x.branch}|${x.cls}|${x.sec}`) || (PX.edit && (PX.edit.sectionKeys || []).map(U).includes(U(`${x.branch}|${x.cls}|${x.sec}`))));
        if (!PX.secs.length) {
            body.innerHTML = `<div class="text-center py-16 text-slate-500 font-bold text-sm">No section writing an exam on this date has students ticked for the optional paper.<br><span class="text-xs text-slate-400">Tick them in Students Manager → 📝 Optional paper.</span></div>`;
            return;
        }
        const subjects = [...new Set(PX.secs.map(x => x.sub))].sort();
        const e = PX.edit;
        const eSub = e ? U((e.subjects || [])[0]) : '';
        const types = [...new Set(['UT', 'OT', 'TERMINAL', ...PX.secs.map(x => U(x.type)).filter(Boolean)])];
        const eType = e ? U(e.examType) : 'UT';
        body.innerHTML = `
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
                <label class="col-span-2 sm:col-span-1 text-[10px] font-black text-slate-500 uppercase tracking-widest">Subject
                    <select id="px-subject" onchange="pxSecs()" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold">${subjects.map(s => `<option ${s === eSub ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
                <label class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Exam type
                    <select id="px-etype" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold">${types.map(t => `<option ${t === eType ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
                <label class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Paper type
                    <select id="px-ptype" onchange="pxType()" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold">
                        <option value="OBJECTIVE" ${e && e.paperType === 'SUBJECTIVE' ? '' : 'selected'}>Objective (OMR)</option>
                        <option value="SUBJECTIVE" ${e && e.paperType === 'SUBJECTIVE' ? 'selected' : ''}>Subjective (marks entered)</option></select></label>
                <label id="px-max-box" class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Max marks
                    <input id="px-max" type="number" min="1" value="${esc(e && e.maxMarks ? e.maxMarks : '')}" placeholder="e.g. 40" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold"></label>
            </div>
            <div class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">Sections writing this subject today (with optional-paper students)</div>
            <div id="px-secs" class="flex flex-wrap gap-2 mb-3"></div>
            <div class="text-[11px] font-bold text-slate-500 mb-1">Students ticked in Students Manager are pre-ticked. Untick anyone who writes the normal paper this time.</div>
            <div id="px-stu" class="bg-white border border-slate-200 rounded-2xl p-3 text-xs"></div>
            <div class="mt-3 bg-white border border-slate-200 rounded-2xl p-3">
                <div class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Paper maker / coordinator (uploads the paper${''} and, if objective, its answer key; enters marks if subjective)</div>
                <div class="flex flex-wrap gap-2">
                    <select id="px-cbranch" onchange="pxStaff()" class="p-2 bg-white border border-slate-300 rounded-lg text-xs font-bold">${axBranchCodes().map(c => `<option value="${c}" ${e && e.coordinatorBranch === c ? 'selected' : ''}>${esc(axBranchName(c))}</option>`).join('')}</select>
                    <select id="px-cperson" class="flex-1 min-w-[200px] p-2 bg-white border border-slate-300 rounded-lg text-xs font-bold"></select>
                </div>
            </div>`;
        pxStaff(e && e.coordinatorPerson);
        pxType();
        await pxSecs(e);
    };
    window.pxType = function () {
        const subj = document.getElementById('px-ptype').value === 'SUBJECTIVE';
        document.getElementById('px-max-box').style.visibility = subj ? 'visible' : 'hidden';
    };

    window.pxStaff = function (want) {
        const b = document.getElementById('px-cbranch').value, sel = document.getElementById('px-cperson');
        const list = (typeof allTeachers !== 'undefined' ? allTeachers : []).filter(t => Object.values(t.details || {}).join(' ').toUpperCase().includes(b));
        const cur = typeof want === 'string' ? want : sel.value;
        sel.innerHTML = '<option value="">-- choose a teacher --</option>' + list.map(t => nameOf(t)).sort().map(n => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
    };

    window.pxSecs = async function (e) {
        const sub = document.getElementById('px-subject').value;
        const secs = PX.secs.filter(x => x.sub === sub);
        const was = e && e.sectionKeys ? new Set(e.sectionKeys.map(U)) : null;
        document.getElementById('px-secs').innerHTML = secs.length ? secs.map(x => {
            const k = `${x.branch}|${x.cls}|${x.sec}`;
            return `<label class="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-black cursor-pointer"><input type="checkbox" class="px-sec" value="${esc(k)}" ${!was || was.has(U(k)) ? 'checked' : ''} onchange="pxStudents()"> ${esc(axBranchName(x.branch).slice(0, 3))} · ${esc(x.cls)} ${esc(x.sec)}</label>`;
        }).join('') : '<span class="text-xs font-bold text-slate-400">No section with optional-paper students writes this subject on this date.</span>';
        await pxStudents(e ? new Set(e.onlyStudentIds || []) : null);
    };

    window.pxStudents = async function (keepIds) {
        const ticked = keepIds || null;
        const secs = [...document.querySelectorAll('.px-sec:checked')].map(c => c.value.split('|'));
        const box = document.getElementById('px-stu');
        if (!secs.length) { box.innerHTML = '<span class="font-bold text-slate-400">Tick a section above.</span>'; pxCount(); return; }
        const shown = new Set([...document.querySelectorAll('.px-stu')].map(c => c.value));          // keep earlier choices
        const prev = new Set([...document.querySelectorAll('.px-stu:checked')].map(c => c.value));
        box.innerHTML = '<span class="font-bold text-slate-400">Loading students…</span>';
        const groups = await Promise.all(secs.map(([b, c, s]) => studentsOf(b, c, s).then(list => ({ b, c, s, list: list.filter(x => tickOn(x) || (ticked && ticked.has(x.id))) }))));
        const on = (x) => ticked ? ticked.has(x.id) : (shown.has(x.id) ? prev.has(x.id) : tickOn(x));
        box.innerHTML = groups.map(g => `<div class="mb-2"><div class="font-black text-slate-700 mb-1">${esc(g.c)} ${esc(g.s)} <span class="text-slate-400 font-bold">(${g.list.length})</span></div>
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1">${g.list.map(s => `<label class="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-teal-50 cursor-pointer"><input type="checkbox" class="px-stu" data-roll="${esc(rollOf(s))}" data-branch="${esc(g.b)}" value="${esc(s.id)}" ${on(s) ? 'checked' : ''} onchange="pxCount()"><span class="font-mono text-slate-500">${esc(s.rollNo)}</span> <span class="font-bold truncate">${esc(s.name)}</span></label>`).join('') || '<span class="text-slate-400 font-bold">none ticked in Students Manager</span>'}</div></div>`).join('');
        pxCount();
    };
    function pxCount() {
        const n = document.querySelectorAll('.px-stu:checked').length;
        const el = document.getElementById('px-count'); if (el) el.innerText = `${n} student(s) write this optional paper`;
    }
    window.pxCount = pxCount;

    window.pxSave = async function () {
        const sub = document.getElementById('px-subject').value;
        const secKeys = [...document.querySelectorAll('.px-sec:checked')].map(c => c.value);
        const stus = [...document.querySelectorAll('.px-stu:checked')];
        const person = document.getElementById('px-cperson').value;
        const paperType = document.getElementById('px-ptype').value;
        const examType = U(document.getElementById('px-etype').value) || 'UT';
        const maxMarks = Number(document.getElementById('px-max').value) || 0;
        if (!sub) return alert('Choose the subject.');
        if (!secKeys.length) return alert('Tick at least one section.');
        if (!stus.length) return alert('Tick the students who write this paper.');
        if (!person) return alert('Choose the paper maker / coordinator.');
        if (paperType === 'SUBJECTIVE' && !(maxMarks > 0)) return alert('Enter the max marks of the subjective paper.');
        const ids = stus.map(c => c.value), rolls = stus.map(c => `${c.dataset.branch}|${c.dataset.roll}`);
        const clash = PX.list.filter(g => (!PX.edit || g.id !== PX.edit.id) && (g.subjects || []).map(U).includes(sub) && (g.onlyStudentIds || []).some(i => ids.includes(i)));
        if (clash.length) return alert(`Some of these students are already on another optional paper of ${sub} on this date. One student has one paper per subject.`);
        const date = PX.date, [dy, dm] = [date.slice(8, 10), date.slice(5, 7)];
        const first = PX.secs.find(x => `${x.branch}|${x.cls}|${x.sec}` === secKeys[0]) || {};
        const secCodes = [...new Set(secKeys.map(k => { const [b, c, s] = k.split('|'); return (window.secCodeMap && window.secCodeMap[`${b}_${U(c)}_${U(s)}`]) || s; }))];
        const combinedCode = `${examType}/${secCodes.join('/')}/${dy}${dm}/OPT`.toUpperCase();
        const id = PX.edit ? PX.edit.id : ('pgx_' + date + '_' + Date.now().toString(36)).replace(/[^a-zA-Z0-9_]/g, '_');
        const branch = document.getElementById('px-cbranch').value;
        const doc = {
            date, groupKey: id, fingerprint: 'EXTRA_' + id, isExtra: true, isOptionalPaper: true, onlyLabel: LABEL,
            onlyStudentIds: ids, onlyRolls: rolls, onlyCount: ids.length,
            paperType, examType, type: examType, maxMarks: paperType === 'SUBJECTIVE' ? maxMarks : null,
            className: first.cls || '', branches: [...new Set(secKeys.map(k => k.split('|')[0]))], sectionKeys: secKeys,
            subjects: [sub], subExams: { [sub]: { shortCode: 'OPT', teacherName: person } },
            combinedCode, mode: paperType === 'SUBJECTIVE' ? 'Offline' : (first.mode || 'Offline'),
            coordinatorBranch: branch, coordinatorDept: '', coordinatorPerson: person, timestamp: Date.now()
        };
        const btn = document.getElementById('px-save'); btn.disabled = true; btn.innerText = 'Saving…';
        try {
            await db.collection('admin_paper_groups').doc(id).set(doc, { merge: true });
            pxClose();
            if (typeof showAdminCopyToast === 'function') showAdminCopyToast('✅ Saved: ' + combinedCode);
            if (typeof loadExamMappingData === 'function') await loadExamMappingData();
        } catch (e) { alert('Could not save: ' + e.message); }
        finally { btn.disabled = false; btn.innerText = '💾 Save'; }
    };

    window.pxDelete = async function () {
        const g = PX.edit; if (!g) return;
        if (!confirm(`Delete the optional paper "${g.combinedCode}"?\n\nIts students write the section's normal paper. Results already saved for it stay saved.`)) return;
        try { await db.collection('admin_paper_groups').doc(g.id).delete(); pxClose(); if (typeof loadExamMappingData === 'function') await loadExamMappingData(); }
        catch (e) { alert('Could not delete: ' + e.message); }
    };
})();
