// =====================================================================================
// OMR CHECKING (admin-exam.html) — date -> rooms (seated / present / absent from the exam room
// register) -> upload the room's filled sheets (one PDF or many JPG/PNG) -> read (omr-reader.js)
// -> cross-check with attendance -> review doubts -> marks preview.
// Uses admin-exam globals: db, getCollection, activeCenter, structureData.
// Saving to results (omr_submissions) comes in the next step.
// =====================================================================================
(function () {
    const LIBS = {
        pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
        pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
        jsqr: 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'
    };
    const OC = { date: '', rooms: [], att: {}, byRoom: {}, roomId: null, keys: {}, paperKeys: null };
    window.OMRCheck = OC;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const digits = (x) => String(x || '').replace(/[^0-9]/g, '');
    const nm = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const EXAM_SUB = /(^|[^A-Z])(EXAM|UT|OT|PREBOARD|TERMINAL)/;

    function loadScript(src) {
        return new Promise((ok, bad) => {
            if (document.querySelector(`script[src="${src}"]`)) return ok();
            const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load ' + src)); document.head.appendChild(s);
        });
    }
    async function ensureLibs() {
        if (typeof window.jsQR !== 'function') await loadScript(LIBS.jsqr);
        if (!window.pdfjsLib) { await loadScript(LIBS.pdf); }
        if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) window.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
    }

    function classLabel(stu) {
        const st = (structureData || []).find(x => nm(x.className) === nm(stu.className) && nm(x.sectionName || x.section) === nm(stu.section));
        return (st && (st.registerName || '').trim()) || `${stu.className || ''} - ${stu.section || ''}`;
    }

    // ---------------- window ----------------
    window.openOmrCheck = function () {
        let m = document.getElementById('omr-check-modal');
        if (!m) {
            m = document.createElement('div'); m.id = 'omr-check-modal';
            m.className = 'fixed inset-0 bg-slate-900/80 z-[300] flex items-center justify-center p-2 sm:p-4';
            m.innerHTML = `
            <div class="bg-white w-full max-w-7xl h-[95vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
              <div class="bg-slate-900 text-white px-4 py-3 flex items-center gap-3 flex-wrap">
                <h3 class="font-black uppercase tracking-widest text-sm">📷 OMR Checking</h3>
                <input type="date" id="oc-date" class="text-slate-800 text-xs font-bold rounded px-2 py-1">
                <button onclick="ocLoadDate()" class="bg-indigo-500 hover:bg-indigo-400 px-3 py-1.5 rounded-lg text-[11px] font-black uppercase">Load</button>
                <span id="oc-crumb" class="text-xs font-bold text-slate-300"></span>
                <button onclick="ocClose()" class="ml-auto bg-white/10 hover:bg-rose-600 px-3 py-1.5 rounded-lg text-xs font-black">✕</button>
              </div>
              <div id="oc-body" class="flex-1 overflow-y-auto p-3 sm:p-5 bg-slate-50 text-slate-800"></div>
            </div>`;
            document.body.appendChild(m);
            const t = new Date(); document.getElementById('oc-date').value = new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
            document.getElementById('oc-body').innerHTML = `<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Pick the exam date and press Load</div>`;
        }
        m.classList.remove('hidden');
    };
    window.ocClose = function () {
        const has = Object.values(OC.byRoom).some(r => r.sheets.length && !r.saved);
        if (has && !confirm('Sheets that were read are not saved yet. Close anyway? (They stay here until the page is reloaded.)')) return;
        document.getElementById('omr-check-modal').classList.add('hidden');
    };

    // ---------------- date: rooms + attendance ----------------
    window.ocLoadDate = async function () {
        const date = document.getElementById('oc-date').value; if (!date) return;
        const body = document.getElementById('oc-body');
        body.innerHTML = `<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Loading rooms and exam attendance…</div>`;
        try {
            if (OC.date !== date) { OC.byRoom = {}; OC.paperKeys = null; }
            OC.date = date; OC.roomId = null;
            const snap = await db.collection('exam_seating_rooms').where('date', '==', date).where('center', '==', activeCenter).get();
            OC.rooms = snap.docs.map(d => {
                const a = d.data().allocations || {};
                const students = Object.keys(a).filter(k => a[k] && a[k].id).map(seatId => ({ seatId, ...a[seatId] }));
                students.sort((x, y) => seatNo(x.seatId) - seatNo(y.seatId) || x.seatId.localeCompare(y.seatId));
                return { id: d.id, roomName: d.data().roomName || d.id, students };
            }).filter(r => r.students.length).sort((a, b) => a.roomName.localeCompare(b.roomName, undefined, { numeric: true }));
            await loadAttendance(date);
            renderDate();
        } catch (e) { console.error(e); body.innerHTML = `<div class="text-center py-16 text-rose-600 font-bold text-sm">Could not load: ${esc(e.message)}</div>`; }
    };
    function seatNo(id) { const r = String(id).match(/-R(\d+)-S(\d+)$/); return r ? (+r[1]) * 1000 + (+r[2]) : 999999; }

    // exam room attendance lives in each section's exam register (attendance_records, subject EXAM / UT / ...)
    async function loadAttendance(date) {
        const monthKey = date.slice(0, 7).replace('-', '_');
        const pairs = new Map(); let unmatched = false;
        OC.rooms.forEach(r => r.students.forEach(stu => {
            const st = (structureData || []).find(x => nm(x.className) === nm(stu.className) && nm(x.sectionName || x.section) === nm(stu.section));
            if (!st) { unmatched = true; return; }
            pairs.set(`${st.className}|${st.sectionName || st.section}`, [st.className, st.sectionName || st.section]);
        }));
        let docs;
        if (unmatched || !pairs.size) docs = (await getCollection('attendance_records').where('monthKey', '==', monthKey).get()).docs;
        else docs = (await Promise.all([...pairs.values()].map(([c, s]) => getCollection('attendance_records').where('monthKey', '==', monthKey).where('className', '==', c).where('section', '==', s).get()))).flatMap(x => x.docs);
        const att = {};
        docs.forEach(d => {
            const x = d.data(); const sub = String(x.subject || '').toUpperCase();
            if (!EXAM_SUB.test(sub) || sub.includes('INCHARGE')) return;
            const day = (x.records || {})[date]; if (!day) return;
            Object.keys(day).forEach(id => { if (!att[id] || day[id] === 'P') att[id] = day[id]; });
        });
        OC.att = att;
    }
    const attOf = (stu) => { const v = OC.att[stu.id]; return !v ? 'NM' : (v === 'P' ? 'P' : 'A'); };

    function roomCounts(r) {
        const c = { seated: r.students.length, P: 0, A: 0, NM: 0 };
        r.students.forEach(s => c[attOf(s)]++);
        const st = OC.byRoom[r.id];
        c.sheets = st ? st.sheets.length : 0; c.saved = st && st.saved;
        return c;
    }

    function renderDate() {
        document.getElementById('oc-crumb').textContent = `${activeCenter} · ${OC.date}`;
        const body = document.getElementById('oc-body');
        if (!OC.rooms.length) { body.innerHTML = `<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">No seating plan saved for ${esc(OC.date)} (${esc(activeCenter)})</div>`; return; }
        const tot = { seated: 0, P: 0, A: 0, NM: 0, sheets: 0 };
        const rows = OC.rooms.map(r => {
            const c = roomCounts(r); Object.keys(tot).forEach(k => tot[k] += c[k] || 0);
            return `<tr class="border-b border-slate-100 hover:bg-indigo-50/40">
              <td class="p-2 font-black">${esc(r.roomName)}</td><td class="p-2 text-center">${c.seated}</td>
              <td class="p-2 text-center text-emerald-700 font-black">${c.P}</td><td class="p-2 text-center text-rose-600 font-black">${c.A}</td>
              <td class="p-2 text-center ${c.NM ? 'text-amber-600 font-black' : 'text-slate-400'}">${c.NM}</td>
              <td class="p-2 text-center">${c.sheets ? `<b>${c.sheets}</b>` : '—'}</td>
              <td class="p-2 text-right"><button onclick="ocOpenRoom('${esc(r.id)}')" class="bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase">Open room</button></td></tr>`;
        }).join('');
        const card = (label, v, cls) => `<div class="bg-white border rounded-xl p-3 text-center shadow-sm"><div class="text-[10px] font-black uppercase tracking-widest text-slate-400">${label}</div><div class="text-2xl font-black ${cls}">${v}</div></div>`;
        body.innerHTML = `
          <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-4">
            ${card('Rooms', OC.rooms.length, 'text-slate-800')}${card('Seated', tot.seated, 'text-slate-800')}${card('Present', tot.P, 'text-emerald-600')}${card('Absent', tot.A, 'text-rose-600')}${card('Not marked', tot.NM, tot.NM ? 'text-amber-600' : 'text-slate-400')}
          </div>
          ${tot.NM ? `<div class="mb-3 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">⚠️ ${tot.NM} seated student(s) have no exam room attendance for this date. Ask the invigilators to mark it, or check sheets carefully for those rooms.</div>` : ''}
          <div class="bg-white rounded-xl border overflow-x-auto"><table class="w-full text-xs"><thead class="bg-slate-100 text-[10px] uppercase tracking-widest text-slate-500"><tr>
            <th class="p-2 text-left">Room</th><th class="p-2">Seated</th><th class="p-2">Present</th><th class="p-2">Absent</th><th class="p-2">Not marked</th><th class="p-2">Sheets read</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>
          <p class="text-[11px] text-slate-500 mt-3 font-bold">Tip: scan in <b>colour</b> at 200 DPI — the red print then disappears and only the student's marks are read. Grey scans also work.</p>`;
    }

    // ---------------- one room ----------------
    window.ocOpenRoom = function (roomId) {
        OC.roomId = roomId;
        if (!OC.byRoom[roomId]) OC.byRoom[roomId] = { sheets: [], saved: false };
        renderRoom();
    };
    const curRoom = () => OC.rooms.find(r => r.id === OC.roomId);

    async function getKey(id) {
        if (!id) return null;
        if (OC.keys[id] === undefined) {
            try { const d = await getCollection('answer_keys').doc(id).get(); OC.keys[id] = d.exists ? d.data() : null; } catch (e) { OC.keys[id] = null; }
        }
        return OC.keys[id];
    }
    // answer keys of this date's papers (used only for sheets whose QR can't be read)
    async function paperKeyIds() {
        if (OC.paperKeys) return OC.paperKeys;
        const ids = new Set();
        try {
            const s = await getCollection('question_papers').where('date', '==', OC.date).get();
            s.forEach(d => { const x = d.data(); ids.add(btoa(encodeURIComponent((x.storagePath || 'NO_QP') + '|||' + (x.omrStoragePath || 'NO_OMR'))).replace(/=/g, '')); });
        } catch (e) { }
        OC.paperKeys = [...ids];
        return OC.paperKeys;
    }

    window.ocUpload = async function (input) {
        const files = [...(input.files || [])]; input.value = '';
        if (!files.length) return;
        const room = curRoom(), R = OC.byRoom[room.id];
        const prog = document.getElementById('oc-progress');
        const say = (t) => { if (prog) prog.textContent = t; };
        try { say('Loading reader…'); await ensureLibs(); } catch (e) { alert('Could not load the PDF / QR reader. Check the internet connection.\n' + e.message); say(''); return; }
        const pending = []; let n = 0;
        const t0 = Date.now();
        const handle = async (img) => {
            n++; say(`Reading sheet ${n}… (${img.label})`);
            await new Promise(r => setTimeout(r, 0));
            const res = await MinervaOMRReader.readSheet(img.canvas, getKey, null);
            if (!res.qr && !res.error?.startsWith('Corner')) { pending.push({ img, res }); return; }
            addSheet(R, img.label, res);
        };
        for (const f of files) {
            try { await MinervaOMRReader.fileToImages(f, (img) => handle(img)); }
            catch (e) { console.error(e); R.sheets.push({ id: 'S' + Date.now() + Math.random(), label: f.name, error: 'File could not be opened: ' + e.message, answers: {}, doubts: [] }); }
        }
        // sheets without a readable QR: try this room's papers, matched by the bubbled roll number
        if (pending.length) {
            const seen = new Set(R.sheets.map(s => s.keyId).filter(Boolean));
            (await paperKeyIds()).forEach(k => seen.add(k));
            const cands = [];
            for (const k of seen) { const key = await getKey(k); if (key && key.omr && key.omr.version >= 2) cands.push(k); }
            const rd = Math.max(...room.students.map(s => digits(s.rollNo).length), 1);
            const rollSet = new Set(room.students.map(s => digits(s.rollNo)));
            for (const p of pending) {
                say(`Re-checking sheet without QR (${p.img.label})…`);
                const res = await MinervaOMRReader.readSheet(p.img.canvas, getKey, { candidates: cands.map(k => ({ keyId: k, rollDigits: rd })), matchRoll: (roll) => rollSet.has(roll) });
                if (!res.layout && !res.error) res.error = 'QR could not be read';
                addSheet(R, p.img.label, res);
            }
        }
        match(room);
        R.saved = false;
        say(`Done: ${n} page(s) in ${Math.round((Date.now() - t0) / 1000)} s`);
        renderRoom();
    };

    function addSheet(R, label, res) {
        const sh = { id: 'S' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), label, error: res.error || '', warnings: res.warnings || [],
            qr: res.qr, roll: res.roll || '', rollStatus: res.rollStatus, keyId: res.keyId || '', answers: { ...(res.answers || {}) }, doubts: (res.doubts || []).slice(), matchedByRoll: !!res.matchedByRoll,
            img: MinervaOMRReader.annotate(res, 1000), stuId: '' };
        R.sheets.push(sh);
        res.canvas = null;
    }

    // sheet -> student of this room (QR first, then the bubbled roll number)
    function match(room) {
        const R = OC.byRoom[room.id];
        R.sheets.forEach(sh => {
            sh.notes = [];
            if (sh.manual) return;
            sh.stuId = '';
            if (sh.error && !sh.keyId) return;
            let stu = null;
            if (sh.qr) {
                stu = room.students.find(s => s.id && s.id === sh.qr.studentId) || room.students.find(s => digits(s.rollNo) === digits(sh.qr.roll));
                if (sh.qr.branch && sh.qr.branch !== activeCenter) sh.notes.push(`Sheet is for ${sh.qr.branch}`);
                if (sh.roll && digits(sh.qr.roll) && sh.roll !== digits(sh.qr.roll)) sh.notes.push(`Bubbled roll ${sh.roll} ≠ printed ${digits(sh.qr.roll)}`);
                if (!stu) {
                    const other = OC.rooms.find(r => r.id !== room.id && r.students.some(s => s.id === sh.qr.studentId || digits(s.rollNo) === digits(sh.qr.roll)));
                    sh.notes.push(other ? `Student is seated in ${other.roomName}` : `Roll ${digits(sh.qr.roll)} is not seated on this date`);
                }
            } else if (sh.roll) stu = room.students.find(s => digits(s.rollNo) === sh.roll);
            if (stu) sh.stuId = stu.id;
        });
        const count = {}; R.sheets.forEach(s => { if (s.stuId) count[s.stuId] = (count[s.stuId] || 0) + 1; });
        R.sheets.forEach(s => { if (s.stuId && count[s.stuId] > 1) s.notes.push('Same student has more than one sheet'); });
    }

    function sheetScore(sh) {
        const key = OC.keys[sh.keyId]; if (!key || !key.structure) return null;
        return MinervaOMRReader.score(key, sh.answers);
    }

    function renderRoom() {
        const room = curRoom(), R = OC.byRoom[room.id];
        document.getElementById('oc-crumb').innerHTML = `${esc(activeCenter)} · ${esc(OC.date)} · <b class="text-white">${esc(room.roomName)}</b>`;
        const c = roomCounts(room);
        const sheetOf = {}; R.sheets.forEach(s => { if (s.stuId) (sheetOf[s.stuId] = sheetOf[s.stuId] || []).push(s); });
        // cross-check
        const issues = [];
        const presentNoSheet = room.students.filter(s => attOf(s) === 'P' && !sheetOf[s.id]);
        const absentWithSheet = room.students.filter(s => attOf(s) === 'A' && sheetOf[s.id]);
        const nmWithSheet = room.students.filter(s => attOf(s) === 'NM' && sheetOf[s.id]);
        const unassigned = R.sheets.filter(s => !s.stuId);
        const dup = room.students.filter(s => (sheetOf[s.id] || []).length > 1);
        const doubtSheets = R.sheets.filter(s => s.stuId && s.doubts.length);
        if (R.sheets.length) {
            if (presentNoSheet.length) issues.push(['rose', `${presentNoSheet.length} present but no sheet uploaded`, presentNoSheet.map(s => `${s.rollNo} ${s.name}`)]);
            if (absentWithSheet.length) issues.push(['rose', `${absentWithSheet.length} marked absent but a sheet was found`, absentWithSheet.map(s => `${s.rollNo} ${s.name}`)]);
            if (nmWithSheet.length) issues.push(['amber', `${nmWithSheet.length} sheet(s) for students with no attendance marked`, nmWithSheet.map(s => `${s.rollNo} ${s.name}`)]);
            if (unassigned.length) issues.push(['rose', `${unassigned.length} sheet(s) not matched to a student of this room`, unassigned.map(s => `${s.label}: ${s.error || (s.notes || []).join(', ') || 'no match'}`)]);
            if (dup.length) issues.push(['rose', `${dup.length} student(s) with more than one sheet`, dup.map(s => `${s.rollNo} ${s.name}`)]);
            if (doubtSheets.length) issues.push(['amber', `${doubtSheets.length} sheet(s) have doubtful answers to review`, doubtSheets.map(s => `${s.label}: ${s.doubts.length} doubt(s)`)]);
            if (!issues.length) issues.push(['emerald', `All clear: ${R.sheets.length} sheets match the ${c.P} present students`, []]);
        }
        const issueHtml = issues.map(([col, t, list]) => `<details class="mb-2 bg-${col}-50 border border-${col}-200 rounded-lg"><summary class="cursor-pointer p-2 text-xs font-black text-${col}-800">${esc(t)}</summary>${list.length ? `<div class="px-3 pb-2 text-[11px] font-bold text-slate-700">${list.map(esc).join('<br>')}</div>` : ''}</details>`).join('');
        // section-wise
        const secs = {};
        room.students.forEach(s => { const k = classLabel(s); const o = secs[k] || (secs[k] = { n: 0, p: 0, sh: 0 }); o.n++; if (attOf(s) === 'P') o.p++; if (sheetOf[s.id]) o.sh++; });
        const secHtml = Object.keys(secs).sort().map(k => `<span class="inline-block bg-white border rounded-lg px-2 py-1 mr-1 mb-1 text-[11px] font-bold">${esc(k)}: <b>${secs[k].sh}</b> sheets / ${secs[k].p} present / ${secs[k].n} seated</span>`).join('');
        const attBadge = (s) => ({ P: '<span class="text-emerald-700 font-black">P</span>', A: '<span class="text-rose-600 font-black">A</span>', NM: '<span class="text-amber-600 font-black">—</span>' })[attOf(s)];
        const rows = room.students.map(s => {
            const list = sheetOf[s.id] || [];
            const sh = list[0];
            let sheetCell = '<span class="text-slate-300">no sheet</span>', doubts = '', mark = '', btn = '';
            if (sh) {
                const sc = sheetScore(sh);
                sheetCell = `<span class="text-emerald-700 font-black">✔ read</span>${list.length > 1 ? ' <span class="text-rose-600 font-black">×' + list.length + '</span>' : ''}${(sh.notes || []).length ? `<div class="text-[10px] text-rose-600 font-bold">${esc(sh.notes.join('; '))}</div>` : ''}${sh.matchedByRoll ? '<div class="text-[10px] text-amber-600 font-bold">matched by roll bubbles (QR unreadable)</div>' : ''}`;
                doubts = sh.doubts.length ? `<span class="bg-amber-100 text-amber-800 px-2 py-0.5 rounded font-black">${sh.doubts.length}</span>` : '<span class="text-slate-300">0</span>';
                mark = sc ? `<b>${sh.doubts.length ? '≈' : ''}${+sc.obt.toFixed(2)}</b><span class="text-slate-400"> / ${sc.max}</span>` : '<span class="text-slate-300">key?</span>';
                btn = `<button onclick="ocReview('${sh.id}')" class="bg-slate-800 hover:bg-indigo-600 text-white px-2.5 py-1 rounded-lg text-[10px] font-black uppercase">Review</button>`;
            }
            const warn = (attOf(s) === 'P' && !sh && R.sheets.length) || (attOf(s) === 'A' && sh);
            return `<tr class="border-b border-slate-100 ${warn ? 'bg-rose-50' : ''}"><td class="p-2 text-slate-500">${esc(String(s.seatId).replace(/^.*-(R\d+-S\d+)$/, '$1'))}</td><td class="p-2 font-mono">${esc(s.rollNo)}</td><td class="p-2 font-bold">${esc(s.name)}</td><td class="p-2">${esc(classLabel(s))}</td><td class="p-2 text-center">${attBadge(s)}</td><td class="p-2">${sheetCell}</td><td class="p-2 text-center">${doubts}</td><td class="p-2 text-right whitespace-nowrap">${mark}</td><td class="p-2 text-right">${btn}</td></tr>`;
        }).join('');
        const extra = unassigned.map(sh => `<tr class="border-b bg-amber-50"><td class="p-2" colspan="5"><b>${esc(sh.label)}</b><div class="text-[10px] text-rose-600 font-bold">${esc(sh.error || (sh.notes || []).join('; ') || 'Not matched')}</div></td><td class="p-2 text-amber-700 font-black">unmatched</td><td class="p-2 text-center">${sh.doubts.length || ''}</td><td></td><td class="p-2 text-right">${sh.keyId || sh.img ? `<button onclick="ocReview('${sh.id}')" class="bg-amber-600 text-white px-2.5 py-1 rounded-lg text-[10px] font-black uppercase">Assign</button>` : ''} <button onclick="ocRemoveSheet('${sh.id}')" class="bg-rose-100 text-rose-700 px-2 py-1 rounded-lg text-[10px] font-black">✕</button></td></tr>`).join('');
        document.getElementById('oc-body').innerHTML = `
          <div class="flex flex-wrap items-center gap-2 mb-3">
            <button onclick="ocBack()" class="bg-white border px-3 py-1.5 rounded-lg text-[11px] font-black uppercase">← All rooms</button>
            <span class="text-xs font-black">Seated ${c.seated} · <span class="text-emerald-700">Present ${c.P}</span> · <span class="text-rose-600">Absent ${c.A}</span>${c.NM ? ` · <span class="text-amber-600">Not marked ${c.NM}</span>` : ''} · Sheets read <b>${R.sheets.length}</b></span>
            <label class="ml-auto bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg text-[11px] font-black uppercase cursor-pointer">⬆ Upload filled sheets (PDF / JPG)
              <input type="file" accept="application/pdf,image/*" multiple class="hidden" onchange="ocUpload(this)"></label>
            ${R.sheets.length ? `<button onclick="ocClearRoom()" class="bg-rose-50 border border-rose-200 text-rose-700 px-3 py-2 rounded-lg text-[11px] font-black uppercase">Clear sheets</button>` : ''}
          </div>
          <div id="oc-progress" class="text-xs font-bold text-indigo-700 mb-2"></div>
          ${issueHtml}
          <div class="mb-2">${secHtml}</div>
          <div class="bg-white rounded-xl border overflow-x-auto"><table class="w-full text-xs"><thead class="bg-slate-100 text-[10px] uppercase tracking-widest text-slate-500"><tr>
            <th class="p-2 text-left">Seat</th><th class="p-2 text-left">Roll</th><th class="p-2 text-left">Name</th><th class="p-2 text-left">Class</th><th class="p-2">Att.</th><th class="p-2 text-left">Sheet</th><th class="p-2">Doubts</th><th class="p-2 text-right">Marks</th><th></th></tr></thead>
            <tbody>${rows}${extra}</tbody></table></div>
          <p class="text-[11px] text-slate-500 mt-3 font-bold">Marks are a preview from the answer key. Saving into results comes in the next step.</p>`;
    }
    window.ocBack = function () { OC.roomId = null; renderDate(); };
    window.ocClearRoom = function () { if (!confirm('Remove all sheets read for this room?')) return; OC.byRoom[OC.roomId] = { sheets: [], saved: false }; renderRoom(); };
    window.ocRemoveSheet = function (id) { const R = OC.byRoom[OC.roomId]; R.sheets = R.sheets.filter(s => s.id !== id); match(curRoom()); renderRoom(); };

    // ---------------- review one sheet ----------------
    window.ocReview = function (id) {
        const room = curRoom(), R = OC.byRoom[room.id], sh = R.sheets.find(s => s.id === id); if (!sh) return;
        const key = OC.keys[sh.keyId];
        const labels = key && key.omr && key.omr.mcqLabels === '1234' ? ['1', '2', '3', '4'] : ['A', 'B', 'C', 'D'];
        const numSet = new Set(((key && key.omr && key.omr.numericQuestions) || []).map(Number));
        const stu = room.students.find(s => s.id === sh.stuId);
        const taken = new Set(R.sheets.filter(s => s.stuId && s.id !== sh.id).map(s => s.stuId));
        const opts = room.students.map(s => `<option value="${esc(s.id)}" ${s.id === sh.stuId ? 'selected' : ''}>${esc(s.rollNo)} · ${esc(s.name)} · ${esc(classLabel(s))}${taken.has(s.id) ? ' (has a sheet)' : ''}${attOf(s) === 'A' ? ' (absent)' : ''}</option>`).join('');
        const doubtRows = sh.doubts.map(d => {
            const why = { multi: 'more than one mark', faint: 'very light mark', gap: 'digits with a gap', blank: 'blank' }[d.reason] || d.reason;
            const input = numSet.has(d.q) || d.type === 'NUM'
                ? `<input id="ocd-${d.q}" value="${esc(d.suggestion)}" class="w-20 border rounded px-2 py-1 text-xs font-mono" inputmode="numeric">`
                : labels.map(l => `<label class="mr-1"><input type="radio" name="ocd-${d.q}" value="${l}" ${d.suggestion === l ? 'checked' : ''}> ${l}</label>`).join('') + `<label><input type="radio" name="ocd-${d.q}" value="" ${!d.suggestion ? 'checked' : ''}> blank</label>`;
            return `<tr class="border-b"><td class="p-1.5 font-black">Q${d.q}</td><td class="p-1.5 text-amber-700 text-[11px] font-bold">${esc(why)}${d.suggestion ? ` (looks like <b>${esc(d.suggestion)}</b>)` : ''}</td><td class="p-1.5 text-xs">${input}</td></tr>`;
        }).join('');
        const sc = sheetScore(sh);
        const subj = sc ? Object.keys(sc.subjects).map(k => `${esc(k)} ${+sc.subjects[k].obt.toFixed(2)}/${sc.subjects[k].max}`).join(' · ') : '';
        const ansList = key ? Array.from({ length: key.omr.total }, (_, i) => i + 1).map(q => { const a = sh.answers[q]; const ok = a !== undefined && String(a) === String((key.answers || {})[q]); return `<span class="inline-block w-[4.6rem] text-[10px] font-mono ${a === undefined ? 'text-slate-300' : ok ? 'text-emerald-700' : 'text-rose-600'}">${q}:${a === undefined ? '–' : esc(a)}</span>`; }).join('') : '';
        const m = document.createElement('div'); m.id = 'oc-review';
        m.className = 'fixed inset-0 bg-slate-900/80 z-[320] flex items-center justify-center p-2';
        m.innerHTML = `<div class="bg-white w-full max-w-6xl h-[94vh] rounded-2xl overflow-hidden flex flex-col">
          <div class="bg-slate-800 text-white px-4 py-2 flex items-center gap-2"><b class="text-sm">${esc(sh.label)}</b><span class="text-xs text-slate-300">${stu ? esc(stu.rollNo + ' · ' + stu.name) : 'not matched'}</span><button onclick="document.getElementById('oc-review').remove()" class="ml-auto bg-white/10 hover:bg-rose-600 px-3 py-1 rounded font-black">✕</button></div>
          <div class="flex-1 overflow-hidden flex flex-col md:flex-row">
            <div class="md:w-1/2 overflow-auto bg-slate-200 p-2">${sh.img ? `<img src="${sh.img}" class="w-full shadow cursor-zoom-in" title="Click to zoom" onclick="this.style.width = this.style.width ? '' : '220%'; this.style.maxWidth = 'none';">` : '<div class="p-10 text-center text-slate-500 font-bold">No picture</div>'}
              <div class="text-[10px] font-bold text-slate-600 mt-1">Green rings = marks the reader saw. Orange = doubtful question. Click the picture to zoom.</div></div>
            <div class="md:w-1/2 overflow-auto p-3 text-slate-800">
              ${sh.error ? `<div class="mb-2 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded p-2">${esc(sh.error)}</div>` : ''}
              ${(sh.warnings || []).concat(sh.notes || []).length ? `<div class="mb-2 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">${(sh.warnings || []).concat(sh.notes || []).map(esc).join('<br>')}</div>` : ''}
              <label class="block text-[10px] font-black uppercase text-slate-500">Student</label>
              <select id="oc-assign" class="w-full border rounded px-2 py-1.5 text-xs font-bold mb-1"><option value="">— not matched —</option>${opts}</select>
              <div class="text-[11px] text-slate-500 mb-3">Bubbled roll: <b class="font-mono">${esc(sh.roll || (sh.rollStatus ? '(' + sh.rollStatus + ')' : '—'))}</b>${sh.qr ? ` · QR roll: <b class="font-mono">${esc(sh.qr.roll)}</b>` : ' · QR not read'}</div>
              ${sh.keyId ? '' : '<div class="text-xs font-bold text-rose-700 mb-2">This sheet could not be read (no answer key matched), so answers cannot be checked. Check it by hand.</div>'}
              ${sh.doubts.length ? `<div class="text-xs font-black uppercase text-amber-700 mb-1">Doubtful answers — look at the picture and choose</div><table class="w-full mb-3">${doubtRows}</table>` : (sh.keyId ? '<div class="text-xs font-bold text-emerald-700 mb-3">No doubtful answers.</div>' : '')}
              ${sh.keyId ? `<div class="flex items-center gap-2 mb-3 text-xs"><span class="font-black">Change any answer:</span> Q <input id="oc-eq" class="w-14 border rounded px-1 py-0.5" inputmode="numeric"> = <input id="oc-ev" class="w-16 border rounded px-1 py-0.5" placeholder="A / 25 / empty"></div>` : ''}
              ${sc ? `<div class="text-xs font-bold mb-1">Marks ${sh.doubts.length ? '(before fixing doubts)' : ''}: <b>${+sc.obt.toFixed(2)} / ${sc.max}</b> · right ${sc.right} · wrong ${sc.wrong} · blank ${sc.blank}</div><div class="text-[11px] text-slate-600 mb-2">${subj}</div>` : ''}
              ${ansList ? `<details><summary class="text-[11px] font-black cursor-pointer">All answers read (green = correct)</summary><div class="mt-1">${ansList}</div></details>` : ''}
              <button onclick="ocReviewSave('${sh.id}')" class="mt-3 w-full bg-indigo-600 hover:bg-indigo-500 text-white py-2.5 rounded-lg text-xs font-black uppercase">Apply</button>
            </div></div></div>`;
        document.body.appendChild(m);
    };
    window.ocReviewSave = function (id) {
        const room = curRoom(), R = OC.byRoom[room.id], sh = R.sheets.find(s => s.id === id); if (!sh) return;
        const sel = document.getElementById('oc-assign').value;
        if (sel !== sh.stuId) {
            const other = R.sheets.find(s => s.id !== sh.id && s.stuId === sel);
            if (sel && other && !confirm('This student already has a sheet. Give this sheet to them as well? (Remove the wrong one afterwards.)')) return;
            sh.stuId = sel; sh.manual = true;
        }
        sh.doubts = sh.doubts.filter(d => {
            const inp = document.getElementById('ocd-' + d.q);
            let v;
            if (inp) v = digits(inp.value); else { const r = document.querySelector(`input[name="ocd-${d.q}"]:checked`); v = r ? r.value : null; }
            if (v === null) return true;
            if (v === '') delete sh.answers[d.q]; else sh.answers[d.q] = inp ? String(parseInt(v, 10)) : v;
            return false;
        });
        const eq = document.getElementById('oc-eq'), ev = document.getElementById('oc-ev');
        if (eq && eq.value) {
            const q = parseInt(eq.value, 10), v = String(ev.value || '').trim().toUpperCase();
            if (q > 0) { if (!v) delete sh.answers[q]; else sh.answers[q] = /^\d+$/.test(v) ? String(parseInt(v, 10)) : v; sh.doubts = sh.doubts.filter(d => d.q !== q); }
        }
        sh.edited = true;
        if (!sh.manual) match(room); else { const keep = sh.notes; match(room); sh.notes = keep || []; }
        document.getElementById('oc-review').remove();
        renderRoom();
    };
})();
