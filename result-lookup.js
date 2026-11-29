// =====================================================================================
// STUDENT RESULT LOOKUP — find a student by roll number or name, see every exam result,
// and correct it on the spot (e.g. when a student comes with a query).
// For admin and exam editors only (admin-exam menu; evaluator for admin).
//   omr_submissions/{groupId}_{ROLL}: responses (answer sheets / online) or directScores (marks entered)
//   exam_answer_keys/{groupId}: structure + answers + bonusConfig (the evaluator's key)
// Staff can change a result for 4 days after it was saved (same rule as the evaluator); admin always.
// Needs page globals: db (and getCollection / activeCenter when the page has them).
// =====================================================================================
(function () {
    const LOCK_DAYS = 4;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ROLL = (r) => String(r == null ? '' : r).trim().toUpperCase();
    const RL = { stu: null, subs: [], keys: {}, groups: {} };
    // branch collection (pages without getCollection(), e.g. the evaluator)
    const coll = (n) => {
        if (typeof getCollection === 'function') return getCollection(n);
        const c = (typeof activeCenter !== 'undefined' && activeCenter) || sessionStorage.getItem('minervaAdminCenter') || 'GHUMARWIN';
        return c === 'GHUMARWIN' ? db.collection(n) : db.collection(c.toLowerCase() + '_' + n);
    };
    window.ResultLookup = RL;

    function who() {
        let st = null; try { st = JSON.parse(localStorage.getItem('minervaActiveStaff') || 'null'); } catch (e) { }
        const realAdmin = sessionStorage.getItem('minervaAdminAuth') === 'true' && !(st && st.uid);
        return { realAdmin, name: st ? (st.name || st.email) : 'Admin', email: st ? st.email : 'admin', viewOnly: window.examAccessLevel === 'view' };
    }
    const locked = (x) => {
        if (!x || !x.updatedAt) return false;
        const lim = Date.now() - LOCK_DAYS * 86400000;
        return x.updatedAt < lim && !(x.unlockedAt && x.unlockedAt >= lim);
    };
    // evaluator rules: per range correct / wrong / unattempted marks, bonus questions
    function score(key, resp) {
        const ans = key.answers || {}, bonus = key.bonusConfig || {};
        const out = { obt: 0, max: 0, subjects: {}, att: 0, cor: 0, wr: 0 };
        (key.structure || []).forEach(st => {
            const sub = (st.subject || 'PAPER').toUpperCase();
            const S = out.subjects[sub] || (out.subjects[sub] = { obt: 0, max: 0, att: 0, cor: 0, wr: 0 });
            const pos = st.correctMarks !== undefined ? +st.correctMarks : 4, neg = st.wrongMarks !== undefined ? +st.wrongMarks : -1, un = st.unattemptedMarks !== undefined ? +st.unattemptedMarks : 0;
            for (let q = st.start; q <= st.end; q++) {
                const r = resp[q], at = r !== undefined && r !== null && String(r).trim() !== '';
                const ok = at && String(r).trim() === String(ans[q]).trim();
                const b = bonus[q] || 'NONE';
                const m = b === 'ALL' ? pos : b === 'ATTEMPTED' ? (at ? pos : un) : (!at ? un : ok ? pos : neg);
                if (at) { S.att++; out.att++; if (ok) { S.cor++; out.cor++; } else { S.wr++; out.wr++; } }
                S.obt += m; S.max += pos; out.obt += m; out.max += pos;
            }
        });
        return out;
    }

    // ---------------- window ----------------
    window.openResultLookup = function () {
        const w = who();
        if (w.viewOnly) return alert('You have view-only access to exams.');
        let m = document.getElementById('rl-modal');
        if (!m) {
            m = document.createElement('div'); m.id = 'rl-modal';
            m.className = 'fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[360] flex items-center justify-center p-0 sm:p-4';
            m.innerHTML = `<div class="bg-slate-50 w-full max-w-5xl h-full sm:h-[92vh] sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
                <div class="bg-gradient-to-r from-indigo-900 to-slate-900 text-white px-4 sm:px-6 py-3 flex items-center gap-3">
                    <span class="text-2xl">🔍</span><div><div class="font-black uppercase tracking-widest text-sm">Student result</div><div class="text-[10px] font-bold text-indigo-300 uppercase tracking-widest">Find by roll number or name · correct a result</div></div>
                    <button onclick="document.getElementById('rl-modal').classList.add('hidden')" class="ml-auto bg-white/10 hover:bg-rose-600 w-9 h-9 rounded-xl font-black">✕</button></div>
                <div class="p-3 sm:p-4 bg-white border-b border-slate-200 flex gap-2">
                    <input id="rl-q" placeholder="Roll number or student name" class="flex-1 border-2 border-slate-200 focus:border-indigo-500 rounded-xl px-3 py-2.5 text-sm font-bold outline-none" onkeydown="if(event.key==='Enter')rlSearch()">
                    <button onclick="rlSearch()" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-xl text-xs font-black uppercase tracking-widest">Search</button></div>
                <div id="rl-body" class="flex-1 overflow-y-auto p-3 sm:p-5 text-slate-800"><div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Type a roll number (exact) or the first letters of a name</div></div></div>`;
            document.body.appendChild(m);
        }
        m.classList.remove('hidden');
        setTimeout(() => document.getElementById('rl-q').focus(), 50);
    };

    // roll number: exact; name: starts with (tried as typed, Title Case and CAPITALS)
    window.rlSearch = async function () {
        const q = document.getElementById('rl-q').value.trim(); if (!q) return;
        const body = document.getElementById('rl-body');
        body.innerHTML = '<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Searching…</div>';
        try {
            const found = new Map();
            const add = (sn) => sn.forEach(d => { const x = d.data(); if (x.admissionStatus !== 'REJECTED') found.set(d.id, { id: d.id, ...x }); });
            if (/^[0-9A-Za-z-]+$/.test(q) && /\d/.test(q)) {
                const variants = [...new Set([q, q.toUpperCase(), isNaN(+q) ? null : +q].filter(v => v !== null))];
                for (const v of variants) add(await coll('students').where('rollNo', '==', v).limit(5).get());
            } else {
                const title = q.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
                for (const v of [...new Set([q, title, q.toUpperCase()])]) add(await coll('students').orderBy('name').startAt(v).endAt(v + '').limit(15).get());
            }
            const list = [...found.values()];
            if (!list.length) {
                // not in the student list: still look for results saved under this roll number
                if (/\d/.test(q)) return rlOpen({ id: '', name: '(not in student list)', rollNo: q, className: '', section: '' });
                body.innerHTML = '<div class="text-center py-16 text-slate-400 font-bold text-sm">No student found.</div>'; return;
            }
            if (list.length === 1) return rlOpen(list[0]);
            RL._list = list;
            body.innerHTML = `<div class="text-xs font-black uppercase tracking-widest text-slate-400 mb-2">${list.length} students — pick one</div>` + list.map((s, i) => `<button onclick="rlOpen(ResultLookup._list[${i}])" class="w-full text-left bg-white border border-slate-200 hover:border-indigo-400 rounded-xl p-3 mb-2 flex items-center gap-3"><span class="font-mono text-xs text-slate-500 w-24">${esc(s.rollNo)}</span><span class="font-black">${esc(s.name)}</span><span class="ml-auto text-xs font-bold text-slate-500">${esc(s.className)} ${esc(s.section)}</span></button>`).join('');
        } catch (e) { console.error(e); body.innerHTML = `<div class="text-center py-16 text-rose-600 font-bold text-sm">Search failed: ${esc(e.message)}</div>`; }
    };

    async function keyOf(gid) {
        if (RL.keys[gid] === undefined) { try { const d = await db.collection('exam_answer_keys').doc(gid).get(); RL.keys[gid] = d.exists ? d.data() : null; } catch (e) { RL.keys[gid] = null; } }
        return RL.keys[gid];
    }
    async function groupOf(gid) {
        if (RL.groups[gid] === undefined) {
            try {
                let d = await db.collection('admin_paper_groups').doc(gid).get();
                if (!d.exists) d = await coll('exam_schedules').doc(gid).get();
                RL.groups[gid] = d.exists ? d.data() : null;
            } catch (e) { RL.groups[gid] = null; }
        }
        return RL.groups[gid];
    }

    window.rlOpen = async function (stu) {
        RL.stu = stu;
        const body = document.getElementById('rl-body');
        body.innerHTML = '<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Loading results…</div>';
        try {
            const roll = ROLL(stu.rollNo);
            // roll numbers are saved as text; very old results may have them as numbers
            const snaps = [await db.collection('omr_submissions').where('rollNo', '==', roll).get()];
            if (/^\d+$/.test(roll)) snaps.push(await db.collection('omr_submissions').where('rollNo', '==', +roll).get());
            const docs = new Map(); snaps.forEach(sn => sn.forEach(d => docs.set(d.id, d)));
            RL.subs = [];
            for (const d of docs.values()) {
                const x = { docId: d.id, ...d.data() };
                const [key, grp] = await Promise.all([keyOf(x.groupId), groupOf(x.groupId)]);
                x.key = key; x.grp = grp; x.date = (grp && grp.date) || x.examDate || '';
                RL.subs.push(x);
            }
            RL.subs.sort((a, b) => String(b.date).localeCompare(String(a.date)));
            rlRender();
        } catch (e) { console.error(e); body.innerHTML = `<div class="text-center py-16 text-rose-600 font-bold text-sm">Could not load: ${esc(e.message)}</div>`; }
    };

    function rlRender() {
        const s = RL.stu, w = who();
        const rows = RL.subs.map((x, i) => {
            let marks = '—', max = '';
            if (x.isCancelled) marks = '<span class="text-rose-600">CANCELLED</span>';
            else if (x.isDirectImport) { const v = Object.values(x.directScores || {}); marks = v.reduce((a, b) => a + (parseFloat(b) || 0), 0); }
            else if (x.key) { const sc = score(x.key, x.responses || {}); marks = +sc.obt.toFixed(2); max = ' / ' + sc.max; }
            const lk = locked(x) && !w.realAdmin;
            return `<tr class="border-t border-slate-100"><td class="p-3 font-bold whitespace-nowrap">${esc(x.date)}</td><td class="p-3 text-xs">${esc((x.grp && (x.grp.combinedCode || x.grp.title || x.grp.type)) || x.groupId)}</td>
                <td class="p-3 text-xs">${x.isDirectImport ? 'Marks entered' : (x.source === 'omr-check' ? 'OMR sheet' : 'Answers')}</td><td class="p-3 text-right font-black">${marks}<span class="text-slate-400 font-bold">${max}</span></td>
                <td class="p-3 text-right">${lk ? '<span class="text-[10px] font-black text-slate-400">🔒 locked (ask admin)</span>' : `<button onclick="rlEdit(${i})" class="bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase">✏️ Correct</button>`}</td></tr>`;
        }).join('');
        document.getElementById('rl-body').innerHTML = `
            <div class="bg-white border border-slate-200 rounded-2xl p-4 mb-3 flex items-center gap-3 flex-wrap"><div class="text-3xl">🎓</div><div><div class="font-black text-lg">${esc(s.name)}</div><div class="text-xs font-bold text-slate-500">Roll ${esc(s.rollNo)} · ${esc(s.className)} ${esc(s.section)}</div></div><div class="ml-auto text-xs font-black text-indigo-600">${RL.subs.length} result(s)</div></div>
            ${RL.subs.length ? `<div class="bg-white border border-slate-200 rounded-2xl overflow-x-auto"><table class="w-full text-sm"><thead class="bg-slate-50 text-[10px] uppercase tracking-widest text-slate-500"><tr><th class="p-3 text-left">Date</th><th class="p-3 text-left">Paper</th><th class="p-3 text-left">From</th><th class="p-3 text-right">Marks</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="text-center py-10 text-slate-400 font-bold">No saved results for this roll number.</div>'}
            <div id="rl-edit" class="mt-4"></div>`;
    }

    window.rlEdit = async function (i) {
        const x = RL.subs[i]; if (!x) return;
        const box = document.getElementById('rl-edit');
        if (x.isDirectImport) {
            box.innerHTML = `<div class="bg-white border-2 border-indigo-200 rounded-2xl p-4"><div class="font-black mb-2">Correct marks · ${esc(x.date)}</div>
                ${Object.entries(x.directScores || {}).map(([sub, v]) => `<label class="flex items-center gap-3 mb-2 text-sm font-bold"><span class="w-40">${esc(sub)}</span><input data-sub="${esc(sub)}" class="rl-direct border-2 border-slate-200 rounded-lg px-2 py-1 w-28" value="${esc(typeof v === 'object' && v ? v.value : v)}"></label>`).join('')}
                <input id="rl-reason" placeholder="Reason (e.g. re-checked on student's request)" class="w-full border-2 border-slate-200 rounded-lg px-3 py-2 text-sm font-bold my-2">
                <button onclick="rlSave(${i})" class="w-full bg-indigo-600 text-white py-2.5 rounded-xl text-xs font-black uppercase">💾 Save correction</button></div>`;
            return;
        }
        if (!x.key) { box.innerHTML = '<div class="text-rose-600 font-bold text-sm">The answer key of this exam is missing, so answers cannot be checked here.</div>'; return; }
        const total = Math.max(0, ...(x.key.structure || []).map(s => s.end || 0));
        const resp = x.responses || {}, ans = x.key.answers || {};
        RL.editing = { i, resp: { ...resp } };
        const cells = Array.from({ length: total }, (_, k) => k + 1).map(q => {
            const r = resp[q] === undefined ? '' : resp[q];
            const ok = r !== '' && String(r).trim() === String(ans[q]).trim();
            return `<label class="flex items-center gap-1 text-[11px] font-mono"><span class="w-7 text-right text-slate-400">${q}</span><input data-q="${q}" value="${esc(r)}" oninput="rlLive()" class="rl-ans w-12 border rounded px-1 py-0.5 text-center font-bold ${r === '' ? 'border-slate-200' : ok ? 'border-emerald-400 bg-emerald-50' : 'border-rose-300 bg-rose-50'}"><span class="text-[9px] text-slate-400 w-6">${esc(ans[q])}</span></label>`;
        }).join('');
        box.innerHTML = `<div class="bg-white border-2 border-indigo-200 rounded-2xl p-4">
            <div class="flex items-center gap-2 flex-wrap mb-2"><div class="font-black">Correct answers · ${esc(x.date)}</div>${x.scanPath ? `<button onclick="rlPic('${esc(x.scanPath)}')" class="bg-slate-100 hover:bg-slate-200 px-3 py-1 rounded-lg text-[10px] font-black uppercase">🖼 Sheet picture</button>` : ''}<div id="rl-live" class="ml-auto text-sm font-black text-indigo-700"></div></div>
            <div class="text-[11px] font-bold text-slate-500 mb-2">Student's answer in each box (MCQ letter or number; empty = not attempted). The small grey value is the key.</div>
            <div id="rl-pic"></div>
            <div class="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-8 gap-x-2 gap-y-1 max-h-[40vh] overflow-y-auto border border-slate-100 rounded-xl p-2">${cells}</div>
            <input id="rl-reason" placeholder="Reason (e.g. re-checked on student's request)" class="w-full border-2 border-slate-200 rounded-lg px-3 py-2 text-sm font-bold my-2">
            <button onclick="rlSave(${i})" class="w-full bg-indigo-600 text-white py-2.5 rounded-xl text-xs font-black uppercase">💾 Save correction</button></div>`;
        rlLive();
        box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    window.rlPic = async function (path) {
        const el = document.getElementById('rl-pic');
        try { const url = await firebase.storage().ref(path).getDownloadURL(); el.innerHTML = `<img src="${url}" class="w-full max-w-xl mx-auto mb-2 border rounded-lg">`; }
        catch (e) { el.innerHTML = '<div class="text-xs font-bold text-slate-400 mb-2">Picture no longer kept (pictures are kept 7 days).</div>'; }
    };
    function readResp() {
        const r = {};
        document.querySelectorAll('.rl-ans').forEach(inp => { const v = inp.value.trim().toUpperCase(); if (v !== '') r[inp.dataset.q] = /^\d+$/.test(v) ? String(parseInt(v, 10)) : v; });
        return r;
    }
    window.rlLive = function () {
        const x = RL.subs[RL.editing.i]; const sc = score(x.key, readResp()), old = score(x.key, x.responses || {});
        document.getElementById('rl-live').innerHTML = `Marks: ${+old.obt.toFixed(2)} → <span class="${sc.obt === old.obt ? '' : 'text-emerald-600'}">${+sc.obt.toFixed(2)}</span> / ${sc.max}`;
    };
    window.rlSave = async function (i) {
        const x = RL.subs[i], w = who();
        const reason = (document.getElementById('rl-reason') || {}).value || '';
        if (!reason.trim()) return alert('Please write a short reason for the correction.');
        if (locked(x) && !w.realAdmin) return alert(`This result was saved more than ${LOCK_DAYS} days ago. Only admin can change it.`);
        const upd = { updatedAt: Date.now(), editLog: firebase.firestore.FieldValue.arrayUnion({ at: Date.now(), by: w.name, reason: reason.trim() }) };
        if (x.isDirectImport) {
            const ds = { ...(x.directScores || {}) };
            document.querySelectorAll('.rl-direct').forEach(inp => { const v = inp.value.trim(); ds[inp.dataset.sub] = isNaN(+v) || v === '' ? v : +v; });
            upd.directScores = ds;
        } else {
            const resp = readResp();
            upd.responses = resp;
            if (x.omrStats) {      // keep the saved subject-wise counts in step
                const sc = score(x.key, resp);
                const subjects = {}; Object.keys(sc.subjects).forEach(k => { const t = sc.subjects[k]; subjects[k] = { attempted: t.att, correct: t.cor, wrong: t.wr, marks: +t.obt.toFixed(2), max: t.max }; });
                upd.omrStats = { subjects, total: { attempted: sc.att, correct: sc.cor, wrong: sc.wr, marks: +sc.obt.toFixed(2), max: sc.max } };
                upd.doubtsLeft = 0;
            }
        }
        try {
            await db.collection('omr_submissions').doc(x.docId).update(upd);
            alert('✅ Result corrected.');
            await rlOpen(RL.stu);
        } catch (e) { alert('Could not save: ' + e.message); }
    };
})();
