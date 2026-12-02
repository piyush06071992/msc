// =====================================================================================
// EXTRA PAPER FOR SELECTED STUDENTS (admin-exam → Exam Mapping)
// Some students of a section write a different paper on the same exam (e.g. Competitive instead
// of Board). Nothing in scheduling / HOD mapping changes: the section keeps its normal paper, and
// admin adds a paper group "only for these students" with its own coordinator. Everything after
// that already works per paper group: the coordinator uploads the paper + answer key, the seating
// page prints each listed student this paper's OMR sheet, reading accepts it only for them, and the
// Results Hub shows it as its own paper.
//
// admin_paper_groups/{id}: usual fields + isExtra: true, onlyLabel, onlyStudentIds [ids],
//                          onlyRolls ["BRANCH|roll"], onlyCount
// =====================================================================================
(function () {
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const U = (v) => String(v == null ? '' : v).trim().toUpperCase();
    const rollOf = (s) => String(s.rollNo || '').replace(/[^0-9]/g, '');   // digits only, as on the OMR sheet
    const PX = { date: '', secs: [], students: {}, edit: null, list: [] };

    const nameOf = (t) => { const k = Object.keys(t.details || {}).find(x => x.toLowerCase().includes('name')); return k ? t.details[k] : t.email; };

    // ---------- strip in the mapping view: extra papers of this date ----------
    window.pxStrip = function (date, groups) {
        PX.date = date; PX.list = groups || [];
        const el = document.getElementById('px-strip'); if (!el) return;
        el.innerHTML = `<div class="flex flex-wrap items-center gap-2 mt-2">
            <button onclick="pxOpen()" class="bg-fuchsia-600 hover:bg-fuchsia-500 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest shadow-sm">➕ Extra paper for selected students</button>
            ${PX.list.map(g => `<button onclick="pxOpen('${esc(g.id)}')" class="bg-fuchsia-50 border border-fuchsia-200 text-fuchsia-800 px-2.5 py-1 rounded-lg text-[10px] font-black" title="Edit">
                ${esc(g.onlyLabel || 'Selected')} · ${esc((g.subjects || []).join(', '))} · ${esc((g.sectionKeys || []).map(k => k.split('|').slice(1).join(' ')).join(', '))} · ${g.onlyCount || (g.onlyStudentIds || []).length} students · ${esc(g.coordinatorPerson || 'no coordinator')}</button>`).join('')}
        </div>`;
    };

    function modal() {
        let m = document.getElementById('px-modal');
        if (m) return m;
        m = document.createElement('div'); m.id = 'px-modal';
        m.className = 'fixed inset-0 bg-slate-900/70 backdrop-blur-sm z-[400] hidden items-center justify-center p-0 sm:p-4';
        m.innerHTML = `<div class="bg-white w-full max-w-4xl h-full sm:h-[92vh] sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
            <div class="bg-gradient-to-r from-fuchsia-700 to-purple-700 text-white px-5 py-3 flex items-center gap-3 shrink-0">
                <span class="text-2xl">🎯</span><div class="flex-1"><div class="font-black uppercase tracking-widest text-sm">Extra paper for selected students</div>
                <div class="text-[10px] font-bold text-fuchsia-100 uppercase tracking-widest" id="px-sub"></div></div>
                <button onclick="pxClose()" class="bg-white/15 hover:bg-rose-600 w-9 h-9 rounded-xl font-black">✕</button></div>
            <div id="px-body" class="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50"></div>
            <div class="p-3 bg-white border-t border-slate-200 flex gap-2 items-center shrink-0">
                <button id="px-del" onclick="pxDelete()" class="hidden bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-4 py-2.5 rounded-xl text-xs font-black uppercase">🗑 Delete</button>
                <div class="flex-1 text-[11px] font-bold text-slate-500" id="px-count"></div>
                <button onclick="pxClose()" class="bg-slate-100 hover:bg-slate-200 text-slate-600 px-4 py-2.5 rounded-xl text-xs font-black uppercase">Cancel</button>
                <button id="px-save" onclick="pxSave()" class="bg-fuchsia-600 hover:bg-fuchsia-500 text-white px-5 py-2.5 rounded-xl text-xs font-black uppercase shadow">💾 Save</button>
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
                const add = (cls, sec, subs) => { (Array.isArray(subs) ? subs : [subs]).forEach(sub => { if (cls && sec && sub) out.push({ branch: c, cls: String(cls).trim(), sec: String(sec).trim(), sub: U(sub), type: d.type || 'EXAM', mode: d.mode || 'Offline' }); }); };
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
        const subjects = [...new Set(PX.secs.map(x => x.sub))].sort();
        const e = PX.edit;
        const eSub = e ? U((e.subjects || [])[0]) : '';
        body.innerHTML = `
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                <label class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Subject / paper
                    <select id="px-subject" onchange="pxSecs()" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold">${subjects.map(s => `<option ${s === eSub ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
                <label class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Label (shown on the paper code)
                    <input id="px-label" value="${esc(e ? e.onlyLabel : 'Competitive')}" maxlength="20" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold uppercase"></label>
                <label class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Mode
                    <select id="px-mode" class="mt-1 w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold"><option ${e && e.mode === 'Online' ? '' : 'selected'}>Offline</option><option ${e && e.mode === 'Online' ? 'selected' : ''}>Online</option></select></label>
            </div>
            <div class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">Sections writing this subject today — tick the ones that have students for this paper</div>
            <div id="px-secs" class="flex flex-wrap gap-2 mb-3"></div>
            <div class="flex flex-wrap items-end gap-2 mb-2">
                <label class="flex-1 min-w-[220px] text-[10px] font-black text-slate-500 uppercase tracking-widest">Paste roll numbers (any separator) — they are ticked below
                    <textarea id="px-paste" rows="2" placeholder="e.g. 2601, 2604 2611" class="mt-1 w-full p-2 bg-white border border-slate-300 rounded-xl text-xs font-mono"></textarea></label>
                <button onclick="pxPaste()" class="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2.5 rounded-xl text-xs font-black uppercase">Tick these</button>
            </div>
            <div id="px-stu" class="bg-white border border-slate-200 rounded-2xl p-3 text-xs"></div>
            <div class="mt-3 bg-white border border-slate-200 rounded-2xl p-3">
                <div class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Coordinator (uploads this paper and its answer key)</div>
                <div class="flex flex-wrap gap-2">
                    <select id="px-cbranch" onchange="pxStaff()" class="p-2 bg-white border border-slate-300 rounded-lg text-xs font-bold">${axBranchCodes().map(c => `<option value="${c}" ${e && e.coordinatorBranch === c ? 'selected' : ''}>${esc(axBranchName(c))}</option>`).join('')}</select>
                    <select id="px-cperson" class="flex-1 min-w-[200px] p-2 bg-white border border-slate-300 rounded-lg text-xs font-bold"></select>
                </div>
            </div>
            <div class="mt-3 text-[11px] font-bold text-slate-500 bg-fuchsia-50 border border-fuchsia-100 rounded-xl p-3">
                The ticked students get <b>this</b> paper's OMR sheet (seating → OMR print); everyone else in these sections keeps the normal paper.
                The coordinator sees it in <b>Merging duties</b> to upload the paper and save its answer key. Results appear in the Results Hub as their own paper.</div>`;
        pxStaff(e && e.coordinatorPerson);
        await pxSecs(e);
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
        const was = e && e.sectionKeys ? new Set(e.sectionKeys.map(U)) : new Set([...document.querySelectorAll('.px-sec:checked')].map(c => c.value));
        document.getElementById('px-secs').innerHTML = secs.length ? secs.map(x => {
            const k = `${x.branch}|${x.cls}|${x.sec}`;
            return `<label class="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-black cursor-pointer"><input type="checkbox" class="px-sec" value="${esc(k)}" ${was.has(U(k)) ? 'checked' : ''} onchange="pxStudents()"> ${esc(axBranchName(x.branch).slice(0, 3))} · ${esc(x.cls)} ${esc(x.sec)}</label>`;
        }).join('') : '<span class="text-xs font-bold text-slate-400">No section writes this subject on this date.</span>';
        await pxStudents(e ? new Set(e.onlyStudentIds || []) : null);
    };

    window.pxStudents = async function (keepIds) {
        const ticked = keepIds || new Set([...document.querySelectorAll('.px-stu:checked')].map(c => c.value));
        const secs = [...document.querySelectorAll('.px-sec:checked')].map(c => c.value.split('|'));
        const box = document.getElementById('px-stu');
        if (!secs.length) { box.innerHTML = '<span class="font-bold text-slate-400">Tick a section above to list its students.</span>'; pxCount(); return; }
        box.innerHTML = '<span class="font-bold text-slate-400">Loading students…</span>';
        const groups = await Promise.all(secs.map(([b, c, s]) => studentsOf(b, c, s).then(list => ({ b, c, s, list }))));
        box.innerHTML = groups.map(g => `<div class="mb-2"><div class="flex items-center gap-2 font-black text-slate-700 mb-1">${esc(g.c)} ${esc(g.s)} <span class="text-slate-400 font-bold">(${g.list.length})</span>
                <button onclick="pxAll('${esc(g.b)}|${esc(g.c)}|${esc(g.s)}', true)" class="text-[10px] text-indigo-600 font-black">all</button><button onclick="pxAll('${esc(g.b)}|${esc(g.c)}|${esc(g.s)}', false)" class="text-[10px] text-slate-500 font-black">none</button></div>
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1">${g.list.map(s => `<label class="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-fuchsia-50 cursor-pointer"><input type="checkbox" class="px-stu" data-sec="${esc(g.b)}|${esc(g.c)}|${esc(g.s)}" data-roll="${esc(rollOf(s))}" data-branch="${esc(g.b)}" value="${esc(s.id)}" ${ticked.has(s.id) ? 'checked' : ''} onchange="pxCount()"><span class="font-mono text-slate-500">${esc(s.rollNo)}</span> <span class="font-bold truncate">${esc(s.name)}</span></label>`).join('')}</div></div>`).join('');
        pxCount();
    };
    window.pxAll = (sec, on) => { document.querySelectorAll('.px-stu').forEach(c => { if (c.dataset.sec === sec) c.checked = on; }); pxCount(); };
    window.pxPaste = function () {
        const want = new Set(String(document.getElementById('px-paste').value || '').split(/[^0-9]+/).filter(Boolean));
        let hit = 0; document.querySelectorAll('.px-stu').forEach(c => { if (want.has(c.dataset.roll)) { c.checked = true; hit++; } });
        const missing = [...want].filter(r => ![...document.querySelectorAll('.px-stu')].some(c => c.dataset.roll === r));
        pxCount();
        if (missing.length) alert(`${hit} ticked. Not found in the ticked sections: ${missing.join(', ')}`);
    };
    function pxCount() {
        const n = document.querySelectorAll('.px-stu:checked').length;
        const el = document.getElementById('px-count'); if (el) el.innerText = `${n} student(s) will write this paper`;
    }
    window.pxCount = pxCount;

    window.pxSave = async function () {
        const sub = document.getElementById('px-subject').value;
        const label = U(document.getElementById('px-label').value).replace(/[^A-Z0-9 ]/g, '').trim() || 'SELECTED';
        const secKeys = [...document.querySelectorAll('.px-sec:checked')].map(c => c.value);
        const stus = [...document.querySelectorAll('.px-stu:checked')];
        const person = document.getElementById('px-cperson').value;
        if (!sub) return alert('Choose the subject.');
        if (!secKeys.length) return alert('Tick at least one section.');
        if (!stus.length) return alert('Tick the students who write this paper.');
        if (!person) return alert('Choose the coordinator who uploads this paper.');
        const ids = stus.map(c => c.value), rolls = stus.map(c => `${c.dataset.branch}|${c.dataset.roll}`);
        // used on another extra paper of the same subject today?
        const clash = PX.list.filter(g => (!PX.edit || g.id !== PX.edit.id) && (g.subjects || []).map(U).includes(sub) && (g.onlyStudentIds || []).some(i => ids.includes(i)));
        if (clash.length && !confirm(`Some of these students are already on "${clash[0].onlyLabel}" (${sub}). One student should have one paper per subject. Save anyway?`)) return;
        const date = PX.date, [dy, dm] = [date.slice(8, 10), date.slice(5, 7)];
        const first = PX.secs.find(x => `${x.branch}|${x.cls}|${x.sec}` === secKeys[0]) || {};
        const secCodes = [...new Set(secKeys.map(k => { const [b, c, s] = k.split('|'); return (window.secCodeMap && window.secCodeMap[`${b}_${U(c)}_${U(s)}`]) || s; }))];
        const examType = U(first.type || 'EXAM');
        const combinedCode = `${examType}/${secCodes.join('/')}/${dy}${dm}/${label.replace(/\s+/g, '')}`.toUpperCase();
        const id = PX.edit ? PX.edit.id : ('pgx_' + date + '_' + Date.now().toString(36)).replace(/[^a-zA-Z0-9_]/g, '_');
        const branch = document.getElementById('px-cbranch').value;
        const doc = {
            date, groupKey: id, fingerprint: 'EXTRA_' + id, isExtra: true, onlyLabel: label,
            onlyStudentIds: ids, onlyRolls: rolls, onlyCount: ids.length,
            className: first.cls || '', branches: [...new Set(secKeys.map(k => k.split('|')[0]))], sectionKeys: secKeys,
            subjects: [sub], subExams: { [sub]: { shortCode: label, teacherName: person } },
            combinedCode, examType, mode: document.getElementById('px-mode').value,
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
        if (!confirm(`Delete the extra paper "${g.combinedCode}"?\n\nIts students go back to the section's normal paper. Results already saved for it stay saved.`)) return;
        try { await db.collection('admin_paper_groups').doc(g.id).delete(); pxClose(); if (typeof loadExamMappingData === 'function') await loadExamMappingData(); }
        catch (e) { alert('Could not delete: ' + e.message); }
    };
})();
