// =====================================================================================
// OMR CHECKING — used in evaluator.html (admin / exam editors / viewers) and
// teacher-exam.html (room checkers: only the rooms assigned to them).
//
// date (only dates whose answer keys are uploaded) -> rooms with seated / present / absent
// (exam room register), checker and status -> upload a room's filled sheets (PDF / JPG) ->
// read (omr-reader.js) -> cross-check with attendance -> fix doubts -> SAVE to omr_submissions
// (the evaluator's results) + a 7-day picture of each sheet.
//
// Firestore:
//   omr_checkers/{date}  (branch-prefixed)  { date, center, rooms: { roomId: { email, name, roomName } },
//                                           checkerEmails: [...], status: { roomId: { state, by, at, saved } } }
//   omr_submissions/{groupId}_{ROLL}        { groupId, rollNo, responses, source: 'omr-check', omrStats, ... }
// Storage: omr_scans/{center}/{date}/{roomId}/{ROLL}.jpg  (deleted after 7 days by functions/omr-cleanup.js)
// Two ways for admin / exam editors (chosen when opened from the evaluator):
//   Room-wise      — rooms, checkers, upload per room (as before)
//   Direct upload  — all sheets of a date at once; each sheet finds its student, room and attendance itself
// Needs the page globals: db, getCollection, activeCenter (and structureData when the page has it).
// =====================================================================================
(function () {
    const LIBS = {
        pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
        pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
        jsqr: 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'
    };
    const LOCK_DAYS = 4;          // same as the evaluator: results older than this are locked for non-admins
    const KEEP_DAYS = 7;          // sheet pictures are kept this long
    const OC = { mode: 'admin', date: '', dates: [], rooms: [], allRooms: [], att: {}, byRoom: {}, roomId: null, keys: {}, groups: {}, assign: null, staff: null, structs: null };
    window.OMRCheck = OC;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const digits = (x) => String(x || '').replace(/[^0-9]/g, '');
    const nm = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const ROLL = (r) => String(r == null ? '' : r).trim().toUpperCase();
    const EXAM_SUB = /(^|[^A-Z])(EXAM|UT|OT|PREBOARD|TERMINAL)/;
    const FP = (...p) => new firebase.firestore.FieldPath(...p);
    const todayISO = () => { const t = new Date(); return new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const shiftISO = (iso, days) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + days); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const prettyDate = (iso) => { try { return new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }); } catch (e) { return iso; } };
    const timeOf = (ms) => ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

    function me() {
        let st = null; try { st = JSON.parse(localStorage.getItem('minervaActiveStaff') || 'null'); } catch (e) { }
        const isAdmin = sessionStorage.getItem('minervaAdminAuth') === 'true' && !(st && st.uid && window.examAccessLevel);
        // the admin signed in in THIS tab is the person saving (Dec 2026): a teacher login left in this browser
        // (localStorage, shared by every tab and kept after switching users) put that teacher's name on the admin's saves.
        // A room checker (teacher portal) is always the teacher.
        const an = sessionStorage.getItem('minervaAdminName');
        if (OC.mode !== 'checker' && sessionStorage.getItem('minervaAdminAuth') === 'true' && an)
            return { email: String(sessionStorage.getItem('minervaAdminEmail') || 'admin').trim().toLowerCase(), name: an, isRealAdmin: true, isAdmin: true };
        return {
            email: st && st.email ? String(st.email).trim().toLowerCase() : 'admin',
            name: st ? (st.name || st.email) : (sessionStorage.getItem('minervaAdminName') || 'Admin'),
            isRealAdmin: sessionStorage.getItem('minervaAdminAuth') === 'true' && !(st && st.uid), isAdmin
        };
    }
    const canEdit = () => OC.mode === 'admin' || OC.mode === 'checker';
    const canAssign = () => OC.mode === 'admin';

    function loadScript(src) {
        return new Promise((ok, bad) => {
            if (document.querySelector(`script[src="${src}"]`)) return ok();
            const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load ' + src)); document.head.appendChild(s);
        });
    }
    async function ensureLibs() {
        if (typeof window.jsQR !== 'function') await loadScript(LIBS.jsqr);
        if (!window.pdfjsLib) await loadScript(LIBS.pdf);
        if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) window.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
    }
    async function structs() {
        if (typeof structureData !== 'undefined' && structureData && structureData.length) return structureData;   // admin-exam already has it
        if (!OC.structs) { try { OC.structs = (await getCollection('institute_structure').get()).docs.map(d => d.data()); } catch (e) { OC.structs = []; } }
        return OC.structs;
    }
    function structOf(stu) { return (OC._structs || []).find(x => nm(x.className) === nm(stu.className) && nm(x.sectionName || x.section) === nm(stu.section)); }
    function classLabel(stu) { const st = structOf(stu); return (st && (st.registerName || '').trim()) || `${stu.className || ''} - ${stu.section || ''}`; }

    // ---------------- styles (small, self-contained) ----------------
    function css() {
        if (document.getElementById('oc-css')) return;
        const s = document.createElement('style'); s.id = 'oc-css';
        s.textContent = `
        #omr-check-modal .oc-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,.05)}
        #omr-check-modal .oc-btn{display:inline-flex;align-items:center;gap:6px;border-radius:10px;padding:8px 14px;font-weight:900;font-size:11px;text-transform:uppercase;letter-spacing:.06em;transition:all .15s}
        #omr-check-modal .oc-btn:disabled{opacity:.45;cursor:not-allowed}
        #omr-check-modal .oc-pill{display:inline-flex;align-items:center;gap:4px;border-radius:999px;padding:2px 10px;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:.05em}
        #omr-check-modal table.oc-t th{position:sticky;top:0;background:#f8fafc;z-index:1}
        #omr-check-modal .oc-stat{border-radius:14px;padding:12px;text-align:center;border:1px solid #e2e8f0;background:#fff}
        @media (max-width:640px){#omr-check-modal .oc-hide-sm{display:none}}`;
        document.head.appendChild(s);
    }

    // =====================================================================================
    // OPEN
    // =====================================================================================
    window.openOmrCheck = async function (opts) {
        opts = opts || {};
        OC.mode = opts.checker ? 'checker' : (window.examAccessLevel === 'view' ? 'viewer' : 'admin');
        OC.view = OC.mode === 'admin' && opts.choose ? (OC.view || 'choose') : 'rooms';
        css();
        let m = document.getElementById('omr-check-modal');
        if (!m) {
            m = document.createElement('div'); m.id = 'omr-check-modal';
            m.className = 'fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[300] flex items-center justify-center p-0 sm:p-4';
            m.innerHTML = `
            <div class="bg-slate-50 w-full max-w-7xl h-full sm:h-[95vh] sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
              <div class="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white px-4 sm:px-6 py-3 flex items-center gap-3 flex-wrap">
                <div class="flex items-center gap-2"><span class="text-2xl">📷</span><div><h3 class="font-black uppercase tracking-widest text-sm leading-none">OMR Checking</h3><div id="oc-sub" class="text-[10px] font-bold text-indigo-300 uppercase tracking-widest mt-1"></div></div></div>
                <select id="oc-date" onchange="ocLoadDate()" class="ml-0 sm:ml-4 text-slate-800 text-xs font-bold rounded-lg px-2 py-1.5 max-w-[240px]"><option>Loading dates…</option></select>
                <button onclick="ocLoadDate()" title="Refresh" class="bg-white/10 hover:bg-white/20 px-2.5 py-1.5 rounded-lg text-xs font-black">⟳</button>
                <span id="oc-crumb" class="text-xs font-bold text-slate-300"></span>
                <div id="oc-views" class="hidden bg-white/10 rounded-lg p-0.5 text-[11px] font-black"><button onclick="ocView('rooms')" data-v="rooms" class="px-2.5 py-1 rounded-md">🏫 Room-wise</button><button onclick="ocView('direct')" data-v="direct" class="px-2.5 py-1 rounded-md">⚡ Direct upload</button></div>
                <button onclick="ocClose()" class="ml-auto bg-white/10 hover:bg-rose-600 w-9 h-9 rounded-xl text-sm font-black">✕</button>
              </div>
              <div id="oc-body" class="flex-1 overflow-y-auto p-3 sm:p-5 text-slate-800"></div>
            </div>`;
            document.body.appendChild(m);
        }
        m.classList.remove('hidden');
        const who = me();
        document.getElementById('oc-sub').textContent = `${activeCenter} · ${OC.mode === 'checker' ? 'Room checker: ' + who.name : OC.mode === 'viewer' ? 'View only' : 'Admin'}`;
        const body = document.getElementById('oc-body');
        body.innerHTML = `<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Loading exam dates…</div>`;
        try { await loadDates(); } catch (e) { console.error(e); body.innerHTML = `<div class="text-center py-16 text-rose-600 font-bold text-sm">Could not load dates: ${esc(e.message)}</div>`; return; }
        const sel = document.getElementById('oc-date');
        if (!OC.dates.length) {
            sel.innerHTML = '<option value="">No dates</option>';
            body.innerHTML = `<div class="max-w-lg mx-auto mt-10 oc-card p-6 text-center"><div class="text-4xl mb-2">🗓️</div><div class="font-black text-slate-700">${OC.mode === 'checker' ? 'No rooms are assigned to you for checking.' : 'No exam dates with an uploaded OMR answer key yet.'}</div><div class="text-xs text-slate-500 font-bold mt-2">${OC.mode === 'checker' ? 'When the exam team assigns you a room, it will appear here.' : 'Upload the answer key in Manage Uploads → 🔑 Answer Key; that date then appears here.'}</div></div>`;
            return;
        }
        const keep = OC.date && OC.dates.includes(OC.date) ? OC.date : (OC.dates.find(d => d <= todayISO()) || OC.dates[OC.dates.length - 1]);
        sel.innerHTML = OC.dates.map(d => `<option value="${d}" ${d === keep ? 'selected' : ''}>${prettyDate(d)}${d === todayISO() ? ' · today' : ''}</option>`).join('');
        await window.ocLoadDate();
    };
    window.ocClose = function () {
        const has = Object.values(OC.byRoom).some(r => r.sheets.some(s => s.stuId && !s.savedAt));
        if (has && !confirm('Some sheets that were read are NOT saved yet. Close anyway? (They stay here until the page is reloaded.)')) return;
        document.getElementById('omr-check-modal').classList.add('hidden');
    };

    // dates whose (new) answer keys are uploaded; checkers: only dates with a room assigned to them
    async function loadDates() {
        const since = shiftISO(todayISO(), -120);
        const ks = await getCollection('answer_keys').where('date', '>=', since).get();
        const keyDates = new Set();
        ks.forEach(d => { const x = d.data(); OC.keys[d.id] = x; if (x.omr && x.omr.version >= 2 && x.date) keyDates.add(x.date); });
        if (OC.mode === 'checker') {
            const a = await getCollection('omr_checkers').where('checkerEmails', 'array-contains', me().email).get();
            OC.dates = a.docs.map(d => d.data().date || d.id).filter(d => d >= since && keyDates.has(d));
        } else OC.dates = [...keyDates];
        OC.dates = [...new Set(OC.dates)].sort().reverse();
    }

    // =====================================================================================
    // DATE: rooms, attendance, checkers, status
    // =====================================================================================
    window.ocLoadDate = async function () {
        const date = document.getElementById('oc-date').value; if (!date) return;
        const body = document.getElementById('oc-body');
        body.innerHTML = `<div class="text-center py-16 text-slate-400 font-bold text-xs uppercase tracking-widest">Loading rooms, attendance and checkers…</div>`;
        try {
            if (OC.date !== date) { OC.byRoom = {}; OC._dateKeysLoaded = false; }
            OC.date = date; OC.roomId = null;
            OC._structs = await structs();
            const [snap, asg] = await Promise.all([
                db.collection('exam_seating_rooms').where('date', '==', date).where('center', '==', activeCenter).get(),
                getCollection('omr_checkers').doc(date).get()
            ]);
            OC.assign = asg.exists ? asg.data() : { rooms: {}, status: {} };
            OC.assign.rooms = OC.assign.rooms || {}; OC.assign.status = OC.assign.status || {};
            OC.allRooms = snap.docs.map(d => {
                const a = d.data().allocations || {};
                const students = Object.keys(a).filter(k => a[k] && a[k].id).map(seatId => ({ seatId, ...a[seatId] }));
                students.sort((x, y) => seatNo(x.seatId) - seatNo(y.seatId) || x.seatId.localeCompare(y.seatId));
                return { id: d.id, roomName: d.data().roomName || d.id, students };
            }).filter(r => r.students.length).sort((a, b) => a.roomName.localeCompare(b.roomName, undefined, { numeric: true }));
            const mine = me().email;
            OC.rooms = OC.mode === 'checker' ? OC.allRooms.filter(r => (OC.assign.rooms[r.id] || {}).email === mine) : OC.allRooms;
            await loadAttendance(date);
            OC.missingKeys = OC.mode === 'admin' ? await papersWithoutKey(date) : { none: [], old: [] };
            OC.directRoom = { id: '__ALL__', direct: true, roomName: 'All rooms · direct upload',
                students: OC.rooms.flatMap(r => r.students.map(st => ({ ...st, _roomId: r.id, _roomName: r.roomName }))) };
            showView();
        } catch (e) { console.error(e); body.innerHTML = `<div class="text-center py-16 text-rose-600 font-bold text-sm">Could not load: ${esc(e.message)}</div>`; }
    };
    // which screen: chooser / rooms / direct upload (admin & exam editors only)
    function showView() {
        const tabs = document.getElementById('oc-views');
        if (tabs) {
            tabs.classList.toggle('hidden', OC.mode !== 'admin' || OC.view === 'choose');
            tabs.querySelectorAll('button').forEach(b => { const on = b.dataset.v === OC.view; b.style.background = on ? '#fff' : 'transparent'; b.style.color = on ? '#312e81' : '#e0e7ff'; });
        }
        if (OC.view === 'direct') return window.ocOpenRoom('__ALL__');
        if (OC.view === 'choose') return renderChooser();
        renderDate();
    }
    window.ocView = function (v) { OC.view = v; OC.roomId = null; showView(); };
    function renderChooser() {
        document.getElementById('oc-crumb').textContent = '';
        const n = OC.directRoom ? OC.directRoom.students.length : 0;
        const card = (v, icon, title, text, cls) => `<button onclick="ocView('${v}')" class="oc-card p-6 text-left hover:shadow-lg hover:-translate-y-0.5 transition border-2 ${cls}">
            <div class="text-4xl mb-3">${icon}</div><div class="text-lg font-black text-slate-900">${title}</div><div class="text-xs font-bold text-slate-500 mt-1 leading-relaxed">${text}</div></button>`;
        document.getElementById('oc-body').innerHTML = `
          <div class="max-w-3xl mx-auto mt-4 sm:mt-10">
            <div class="text-center mb-6"><div class="text-[10px] font-black uppercase tracking-widest text-indigo-500">${esc(activeCenter)}</div><h2 class="text-xl sm:text-2xl font-black text-slate-900">${esc(prettyDate(OC.date))}</h2>
              <div class="text-xs font-bold text-slate-500 mt-1">${OC.rooms.length} room(s) · ${n} student(s) seated</div></div>
            <div class="grid sm:grid-cols-2 gap-4">
              ${card('rooms', '🏫', 'Room-wise', 'Rooms with their checkers. Upload and save one room at a time. Room checkers do this from their teacher portal.', 'border-indigo-100 hover:border-indigo-400')}
              ${card('direct', '⚡', 'Direct upload', 'Upload all filled sheets of this date at once, in any order. Each sheet finds its student, room and attendance by itself. Best on a PC.', 'border-emerald-100 hover:border-emerald-400')}
            </div></div>`;
    }
    function seatNo(id) { const r = String(id).match(/-R(\d+)-S(\d+)$/); return r ? (+r[1]) * 1000 + (+r[2]) : 999999; }

    // exam room attendance lives in each section's exam register (attendance_records, subject EXAM / UT / ...)
    async function loadAttendance(date) {
        const monthKey = date.slice(0, 7).replace('-', '_');
        const pairs = new Map(); let unmatched = false;
        OC.rooms.forEach(r => r.students.forEach(stu => {
            const st = structOf(stu);
            if (!st) { unmatched = true; return; }
            pairs.set(`${st.className}|${st.sectionName || st.section}`, [st.className, st.sectionName || st.section]);
        }));
        let docs = [];
        if (!OC.rooms.length) docs = [];
        else if (unmatched || !pairs.size) docs = (await getCollection('attendance_records').where('monthKey', '==', monthKey).get()).docs;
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

    // papers of this date whose OMR answer key is not uploaded yet (shown to admin as a warning)
    // papers of this date whose OMR answer key is not ready (shown to admin as a warning).
    // Uploads with no question paper (old "OMR PDF only" uploads) are not papers and are skipped.
    async function papersWithoutKey(date) {
        try {
            const qp = await getCollection('question_papers').where('date', '==', date).get();
            const none = [], old = [];
            const docs = qp.docs.map(d => d.data()).filter(x => x.storagePath || x.url);
            const types = window.MinervaPaperType ? await MinervaPaperType.load().catch(() => ({})) : {};
            for (const x of docs) {
                // written (subjective) papers have no answer key and no OMR: not missing
                // a teacher's own upload (Manage Uploads) has no paperGroupId: its paper group is found by the date's
                // groups (paper code, else its section + subject), so a Subjective Test paper never asks for a key
                const g = x.paperGroupId ? await paperGroup(x.paperGroupId) : await groupOfUpload(x);
                if (g && (window.MinervaPaperType ? MinervaPaperType.written(g, types) : g.paperType === 'SUBJECTIVE')) continue;
                const gk = btoa(encodeURIComponent((x.storagePath || 'NO_QP') + '|||' + (x.omrStoragePath || 'NO_OMR'))).replace(/=/g, '');
                let k = OC.keys[gk];
                if (k === undefined) k = await getKey(gk);           // key saved without a date: read it once
                const label = `${x.className} ${x.section} ${x.subject && x.subject !== 'FULL PAPER' ? x.subject : (x.fileName || x.subject || '')}`.trim();
                if (!k) none.push(label);
                else if (!(k.omr && k.omr.version >= 2)) old.push(label);
            }
            return { none: [...new Set(none)], old: [...new Set(old)] };
        } catch (e) { return { none: [], old: [] }; }
    }

    function roomCounts(r) {
        const c = { seated: r.students.length, P: 0, A: 0, NM: 0 };
        r.students.forEach(s => c[attOf(s)]++);
        const st = OC.byRoom[r.id];
        c.sheets = st ? st.sheets.length : 0;
        return c;
    }
    function statusPill(roomId) {
        const s = (OC.assign.status || {})[roomId];
        if (s && s.state === 'saved') return `<span class="oc-pill bg-emerald-100 text-emerald-800" title="${esc(timeOf(s.at))}">🟢 Saved ${s.saved || ''}</span><div class="text-[10px] text-slate-400 font-bold mt-0.5">${esc(s.by || '')} · ${esc(timeOf(s.at))}</div>`;
        if (s && s.state === 'progress') return `<span class="oc-pill bg-amber-100 text-amber-800">🟡 In progress</span><div class="text-[10px] text-slate-400 font-bold mt-0.5">${esc(s.by || '')} · ${esc(timeOf(s.at))}</div>`;
        return `<span class="oc-pill bg-slate-100 text-slate-500">⚪ Not started</span>`;
    }

    function renderDate() {
        document.getElementById('oc-crumb').textContent = '';
        const body = document.getElementById('oc-body');
        if (!OC.rooms.length) {
            body.innerHTML = `<div class="max-w-lg mx-auto mt-10 oc-card p-6 text-center"><div class="text-4xl mb-2">🏫</div><div class="font-black text-slate-700">${OC.mode === 'checker' ? 'No room is assigned to you on this date.' : `No seating plan saved for ${esc(prettyDate(OC.date))}.`}</div></div>`;
            return;
        }
        const tot = { seated: 0, P: 0, A: 0, NM: 0 };
        let saved = 0, prog = 0, assigned = 0;
        OC.rooms.forEach(r => { const c = roomCounts(r); Object.keys(tot).forEach(k => tot[k] += c[k] || 0); const st = OC.assign.status[r.id]; if (st && st.state === 'saved') saved++; else if (st && st.state === 'progress') prog++; if (OC.assign.rooms[r.id]) assigned++; });
        const card = (label, v, cls, icon) => `<div class="oc-stat"><div class="text-[10px] font-black uppercase tracking-widest text-slate-400">${icon} ${label}</div><div class="text-2xl font-black ${cls}">${v}</div></div>`;
        const checkerCell = (r) => {
            const a = OC.assign.rooms[r.id];
            const who = a ? `<div class="font-black text-slate-800">${esc(a.name || a.email)}</div><div class="text-[10px] text-slate-400 font-bold">${esc(a.email || '')}</div>` : `<span class="text-slate-400 font-bold">— not assigned —</span>`;
            return canAssign() ? `<div class="flex items-center gap-2">${who}<button onclick="ocAssignOpen('${esc(r.id)}')" class="ml-auto bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 border border-indigo-200 px-2 py-1 rounded-lg text-[10px] font-black uppercase">${a ? 'Change' : 'Assign'}</button></div>` : who;
        };
        const rows = OC.rooms.map(r => {
            const c = roomCounts(r);
            return `<tr class="border-b border-slate-100 hover:bg-indigo-50/40">
              <td class="p-3 font-black text-slate-900">${esc(r.roomName)}</td>
              <td class="p-3 text-center">${c.seated}</td>
              <td class="p-3 text-center text-emerald-700 font-black">${c.P}</td>
              <td class="p-3 text-center text-rose-600 font-black">${c.A}</td>
              <td class="p-3 text-center ${c.NM ? 'text-amber-600 font-black' : 'text-slate-300'}">${c.NM}</td>
              <td class="p-3 min-w-[180px]">${checkerCell(r)}</td>
              <td class="p-3">${statusPill(r.id)}${c.sheets ? `<div class="text-[10px] font-bold text-indigo-600 mt-0.5">${c.sheets} sheet(s) read here</div>` : ''}</td>
              <td class="p-3 text-right"><button onclick="ocOpenRoom('${esc(r.id)}')" class="oc-btn bg-indigo-600 hover:bg-indigo-500 text-white">Open ›</button></td></tr>`;
        }).join('');
        const cards = OC.rooms.map(r => {      // phones: cards instead of the table
            const c = roomCounts(r), a = OC.assign.rooms[r.id];
            return `<div class="oc-card p-3"><div class="flex items-center justify-between"><div class="font-black text-slate-900">${esc(r.roomName)}</div>${statusPill(r.id)}</div>
              <div class="grid grid-cols-4 gap-1 text-center text-[11px] font-black my-2"><div>${c.seated}<div class="text-[9px] text-slate-400">SEATED</div></div><div class="text-emerald-700">${c.P}<div class="text-[9px] text-slate-400">PRESENT</div></div><div class="text-rose-600">${c.A}<div class="text-[9px] text-slate-400">ABSENT</div></div><div class="text-amber-600">${c.NM}<div class="text-[9px] text-slate-400">NOT MARKED</div></div></div>
              <div class="text-[11px] font-bold text-slate-500 mb-2">Checker: <b class="text-slate-800">${esc(a ? (a.name || a.email) : 'not assigned')}</b></div>
              <div class="flex gap-2">${canAssign() ? `<button onclick="ocAssignOpen('${esc(r.id)}')" class="oc-btn flex-1 justify-center bg-indigo-50 text-indigo-700 border border-indigo-200">${a ? 'Change checker' : 'Assign checker'}</button>` : ''}<button onclick="ocOpenRoom('${esc(r.id)}')" class="oc-btn flex-1 justify-center bg-indigo-600 text-white">Open ›</button></div></div>`;
        }).join('');
        body.innerHTML = `
          <div class="flex items-end justify-between flex-wrap gap-2 mb-3"><div><div class="text-[10px] font-black uppercase tracking-widest text-indigo-500">${esc(activeCenter)}</div><h2 class="text-xl sm:text-2xl font-black text-slate-900">${esc(prettyDate(OC.date))}</h2></div>
            ${canAssign() ? `<button onclick="ocAssignOpen('*')" class="oc-btn bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-600 hover:text-white">👤 Assign one checker to all unassigned rooms</button>` : ''}</div>
          <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 mb-4">
            ${card('Rooms', OC.rooms.length, 'text-slate-800', '🏫')}${card('Seated', tot.seated, 'text-slate-800', '💺')}${card('Present', tot.P, 'text-emerald-600', '✅')}${card('Absent', tot.A, 'text-rose-600', '❌')}${card('Not marked', tot.NM, tot.NM ? 'text-amber-600' : 'text-slate-300', '⚠️')}
            ${card('Saved rooms', `${saved}/${OC.rooms.length}`, saved === OC.rooms.length ? 'text-emerald-600' : 'text-slate-800', '💾')}${card(OC.mode === 'checker' ? 'In progress' : 'Checkers set', OC.mode === 'checker' ? prog : `${assigned}/${OC.rooms.length}`, 'text-indigo-600', OC.mode === 'checker' ? '🟡' : '👤')}
          </div>
          ${(OC.missingKeys && OC.missingKeys.none.length) ? `<div class="mb-3 text-xs font-bold text-rose-800 bg-rose-50 border border-rose-200 rounded-xl p-3">🔑 No answer key uploaded yet for: ${esc(OC.missingKeys.none.slice(0, 12).join(', '))}${OC.missingKeys.none.length > 12 ? ` and ${OC.missingKeys.none.length - 12} more` : ''}. Upload it in Manage Uploads → 🔑 Answer Key.</div>` : ''}
          ${(OC.missingKeys && OC.missingKeys.old.length) ? `<div class="mb-3 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">🔑 Answer key saved in the old format (no OMR settings) for: ${esc(OC.missingKeys.old.slice(0, 12).join(', '))}${OC.missingKeys.old.length > 12 ? ` and ${OC.missingKeys.old.length - 12} more` : ''}. Open it in Manage Uploads → 🔑 Answer Key, check step 4 and save again.</div>` : ''}
          ${tot.NM ? `<div class="mb-3 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">⚠️ ${tot.NM} seated student(s) have no exam room attendance for this date yet. Ask the invigilators to mark it, so the sheet count can be verified.</div>` : ''}
          <div class="hidden md:block oc-card overflow-x-auto"><table class="oc-t w-full text-xs"><thead class="text-[10px] uppercase tracking-widest text-slate-500"><tr>
            <th class="p-3 text-left">Room</th><th class="p-3">Seated</th><th class="p-3">Present</th><th class="p-3">Absent</th><th class="p-3">Not marked</th><th class="p-3 text-left">Checker</th><th class="p-3 text-left">Status</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>
          <div class="md:hidden grid gap-2">${cards}</div>
          <p class="text-[11px] text-slate-500 mt-3 font-bold">Tip: scan in <b>colour</b> at 200 DPI — the red print then disappears and only the student's marks are read. Grey scans also work.</p>`;
    }

    // ---------------- checker assignment (Branch -> Department -> Staff) ----------------
    async function staffList() {
        if (OC.staff) return OC.staff;
        const snap = await MinervaStaffCache.getApproved(db.collection('staff_applications'));
        OC.staff = snap.docs.map(doc => {
            const d = doc.data(), det = d.details || {};
            const ck = Object.keys(det).find(k => k.toLowerCase().includes('cent') || k.toLowerCase() === 'branch');
            const dk = Object.keys(det).find(k => k.toLowerCase().includes('department') || k.toLowerCase().includes('subject'));
            const nk = Object.keys(det).find(k => k.toLowerCase().includes('name'));
            const depts = String(dk ? det[dk] : 'General').split(',').map(x => x.trim()).filter(x => x && x !== 'undefined');
            return { id: doc.id, email: String(d.email || '').trim().toLowerCase(), name: (nk && det[nk]) || d.name || d.email, center: ck ? String(det[ck]).toUpperCase() : 'GHUMARWIN', depts: depts.length ? depts : ['General'] };
        }).filter(s => s.email).sort((a, b) => String(a.name).localeCompare(String(b.name)));
        return OC.staff;
    }
    window.ocAssignOpen = async function (roomId) {
        const all = roomId === '*';
        const room = all ? null : OC.allRooms.find(r => r.id === roomId);
        const cur = all ? null : OC.assign.rooms[roomId];
        const m = document.createElement('div'); m.id = 'oc-assign';
        m.className = 'fixed inset-0 bg-slate-900/70 z-[330] flex items-center justify-center p-3';
        m.innerHTML = `<div class="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden"><div class="bg-indigo-700 text-white px-4 py-3 font-black text-sm uppercase tracking-widest">👤 ${all ? 'Checker for all unassigned rooms' : 'Checker for ' + esc(room.roomName)}</div>
          <div class="p-4 space-y-3 text-xs font-bold text-slate-700"><div class="text-center text-slate-400 py-6" id="oc-as-loading">Loading staff…</div><div id="oc-as-form" class="hidden space-y-3">
          <label class="block">Branch<select id="oc-as-branch" class="mt-1 w-full border border-slate-300 rounded-lg p-2"></select></label>
          <label class="block">Department<select id="oc-as-dept" class="mt-1 w-full border border-slate-300 rounded-lg p-2"></select></label>
          <label class="block">Staff<select id="oc-as-staff" class="mt-1 w-full border border-slate-300 rounded-lg p-2"></select></label>
          ${cur ? `<div class="text-[11px] text-slate-500">Now: <b>${esc(cur.name || cur.email)}</b></div>` : ''}</div></div>
          <div class="px-4 pb-4 flex gap-2">${cur ? `<button onclick="ocAssignSave('${esc(roomId)}', true)" class="oc-btn bg-rose-50 text-rose-700 border border-rose-200">Remove</button>` : ''}<button onclick="document.getElementById('oc-assign').remove()" class="oc-btn bg-slate-100 text-slate-600 ml-auto">Cancel</button><button onclick="ocAssignSave('${esc(roomId)}')" class="oc-btn bg-indigo-600 text-white">Save</button></div></div>`;
        document.body.appendChild(m);
        try {
            const st = await staffList();
            const br = document.getElementById('oc-as-branch'), dp = document.getElementById('oc-as-dept'), sf = document.getElementById('oc-as-staff');
            const centers = [...new Set([...((window.ExamCtx && ExamCtx.branches) || []).map(b => MinervaContext.branchCode(b)), ...st.map(s => s.center)])].filter(Boolean).sort();   // branches from admin-branches
            br.innerHTML = centers.map(c => `<option ${c === activeCenter ? 'selected' : ''}>${esc(c)}</option>`).join('');
            const fillDept = () => { const ds = [...new Set(st.filter(s => s.center === br.value).flatMap(s => s.depts))].sort(); dp.innerHTML = ds.map(d => `<option>${esc(d)}</option>`).join(''); fillStaff(); };
            const fillStaff = () => { const ss = st.filter(s => s.center === br.value && s.depts.includes(dp.value)); sf.innerHTML = ss.map(s => `<option value="${esc(s.email)}" ${cur && cur.email === s.email ? 'selected' : ''}>${esc(s.name)} · ${esc(s.email)}</option>`).join('') || '<option value="">No staff</option>'; };
            br.onchange = fillDept; dp.onchange = fillStaff;
            fillDept();
            if (cur) { const s = st.find(x => x.email === cur.email); if (s) { br.value = s.center; fillDept(); dp.value = s.depts[0]; fillStaff(); sf.value = s.email; } }
            document.getElementById('oc-as-loading').remove(); document.getElementById('oc-as-form').classList.remove('hidden');
        } catch (e) { document.getElementById('oc-as-loading').textContent = 'Could not load staff: ' + e.message; }
    };
    window.ocAssignSave = async function (roomId, remove) {
        const email = remove ? '' : (document.getElementById('oc-as-staff') || {}).value;
        if (!remove && !email) return alert('Choose a staff member.');
        const s = email ? (OC.staff || []).find(x => x.email === email) : null;
        const targets = roomId === '*' ? OC.allRooms.filter(r => !OC.assign.rooms[r.id]).map(r => r.id) : [roomId];
        if (!targets.length) { document.getElementById('oc-assign').remove(); return alert('Every room already has a checker.'); }
        const rooms = { ...OC.assign.rooms };
        const patch = {};
        targets.forEach(id => {
            const r = OC.allRooms.find(x => x.id === id);
            if (remove) { delete rooms[id]; patch[id] = firebase.firestore.FieldValue.delete(); }
            else { rooms[id] = { email, name: s ? s.name : email, roomName: r ? r.roomName : id, at: Date.now() }; patch[id] = rooms[id]; }
        });
        try {
            await getCollection('omr_checkers').doc(OC.date).set({ date: OC.date, center: activeCenter, rooms: patch, checkerEmails: [...new Set(Object.values(rooms).map(x => x.email))], updatedAt: Date.now(), updatedBy: me().name }, { merge: true });
            OC.assign.rooms = rooms;
            document.getElementById('oc-assign').remove();
            renderDate();
        } catch (e) { alert('Could not save: ' + e.message); }
    };

    async function setStatus(roomId, st) {
        try {
            await getCollection('omr_checkers').doc(OC.date).set({ date: OC.date, center: activeCenter, status: { [roomId]: st } }, { merge: true });
            OC.assign.status[roomId] = st;
        } catch (e) { console.warn('status not saved', e); }
    }

    // =====================================================================================
    // ROOM
    // =====================================================================================
    window.ocOpenRoom = function (roomId) {
        OC.roomId = roomId;
        if (!OC.byRoom[roomId]) OC.byRoom[roomId] = { sheets: [], failed: [], progressMarked: false };
        renderRoom();
        if (roomId === '__ALL__') loadInbox().then(() => { if (OC.roomId === '__ALL__' && !OC.busy) { addEarlier(); renderRoom(); } });   // files read earlier for this date
    };
    const curRoom = () => OC.roomId === '__ALL__' ? OC.directRoom : OC.rooms.find(r => r.id === OC.roomId);
    const roomOfStu = (room, stu) => room.direct ? { id: stu._roomId, name: stu._roomName } : { id: room.id, name: room.roomName };

    // id = full answer key id, or the 6-letter short code printed in the QR of v3 sheets
    async function getKey(id) {
        if (!id) return null;
        const cm = String(id).match(/^(.+)#S([A-D])$/);       // '<upload key>#SB' = that paper's Series B key
        if (cm) return seriesKey(id, cm[1], cm[2]);
        if (String(id).length <= 8) {
            const find = () => Object.keys(OC.keys).find(k => !k.includes('#') && OC.keys[k] && MinervaOMR.shortKey(k) === id);
            let full = find();
            if (!full && OC.date && !OC._dateKeysLoaded) {
                OC._dateKeysLoaded = true;
                try { (await getCollection('answer_keys').where('date', '==', OC.date).get()).forEach(d => { OC.keys[d.id] = d.data(); }); } catch (e) { }
                full = find();
            }
            // a key saved without this date (or with another one): the seating print reads it by the paper's id,
            // so look it up the same way here — by the ids of this date's uploaded papers
            if (!full && OC.date) { await loadPaperKeys(); full = find(); }
            if (!full) return null;
            return withMaster(full);
        }
        if (OC.keys[id] === undefined) {
            try { const d = await getCollection('answer_keys').doc(id).get(); OC.keys[id] = d.exists ? d.data() : null; } catch (e) { OC.keys[id] = null; }
        }
        return withMaster(id);
    }
    // answer keys of this date's uploaded papers, read by id (the id the seating page prints in the QR)
    async function loadPaperKeys() {
        if (OC._paperKeysDate === OC.date) return;
        OC._paperKeysDate = OC.date; OC.paperKeyIds = new Set();
        try {
            const qp = await getCollection('question_papers').where('date', '==', OC.date).get();
            const ids = [...new Set(qp.docs.map(d => d.data()).filter(x => x.storagePath || x.url)
                .map(x => btoa(encodeURIComponent((x.storagePath || 'NO_QP') + '|||' + (x.omrStoragePath || 'NO_OMR'))).replace(/=/g, '')))];
            await Promise.all(ids.map(async (id) => {
                if (OC.keys[id] === undefined) { try { const d = await getCollection('answer_keys').doc(id).get(); OC.keys[id] = d.exists ? d.data() : null; } catch (e) { OC.keys[id] = null; } }
                if (OC.keys[id]) OC.paperKeyIds.add(id);
            }));
        } catch (e) { }
    }
    // a key corrected in another tab (Manage Uploads / Evaluator) while this page is open: when the page is looked at
    // again, every key already read is read again (the new value replaces the old one only once it is read, so a sheet
    // on screen never loses its key)
    async function refreshKeys() {
        if (!window.PaperPublish || OC._refreshing) return;
        OC._refreshing = true;
        try {
            PaperPublish.clearCache(); OC.pgSeries = {}; OC._keyMiss = {};
            for (const id of Object.keys(OC.keys)) {
                const k = OC.keys[id];
                if (k === null) { delete OC.keys[id]; continue; }
                const cm = String(id).match(/^(.+)#S([A-D])$/);
                if (cm) { await seriesKey(id, cm[1], cm[2], true); continue; }
                if (!k.__m) continue;
                try { const d = await getCollection('answer_keys').doc(id).get(); if (d.exists) OC.keys[id] = { ...(await PaperPublish.withMaster(db, d.data())), __m: true, __id: id }; } catch (e) { }
            }
        } finally { OC._refreshing = false; }
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && OC.keys && Object.keys(OC.keys).length) refreshKeys(); });
    // one key per paper group: the paper group's saved key (exam_answer_keys) is laid over the upload's copy
    async function withMaster(id) {
        let k = OC.keys[id];
        if (k && !k.__m && window.PaperPublish) { try { k = OC.keys[id] = { ...(await PaperPublish.withMaster(db, k)), __m: true }; } catch (e) { } }
        if (k) k.__id = id;
        return k;
    }
    // ---------------- SERIES (A B C D: the same questions shuffled inside each subject) ----------------
    // The sheet is checked with the key of the series the student wrote: the SERIES box on the sheet; if it is blank,
    // the series the seating plan gave the student (exam_series_seats) and the sheet goes to review.
    // A paper with only Series A works exactly as before.
    const SER = (x) => window.ExamScore ? ExamScore.seriesOf(x) : (/^[B-D]$/.test(String(x || '').toUpperCase().replace(/SERIES|SET|[^A-Z]/g, '')) ? String(x).toUpperCase().replace(/SERIES|SET|[^A-Z]/g, '') : 'A');
    const masterOf = (pgId, s) => SER(s) === 'A' ? pgId : `${pgId}__S${SER(s)}`;
    const baseKeyId = (id) => String(id || '').replace(/#S[A-D]$/, '');
    async function seriesKey(id, base, S, force) {
        // a series key not saved (or not read) is looked up again after a minute: a key saved meanwhile in Manage
        // Uploads is used without reloading the page
        const missAt = (OC._keyMiss = OC._keyMiss || {})[id];
        if (OC.keys[id] === null && missAt && Date.now() - missAt > 60e3) delete OC.keys[id];
        if (OC.keys[id] === undefined || force) {
            const b = await getKey(base), pg = b && (b.paperGroupIds || [])[0];
            let m = null; if (pg) try { const d = await db.collection('exam_answer_keys').doc(masterOf(pg, S)).get(); m = d.exists ? d.data() : null; } catch (e) { }
            if (!m || !m.answers) { OC.keys[id] = null; OC._keyMiss[id] = Date.now(); }
            else {
                const out = { ...b, series: S, __m: true };
                ['answers', 'structure', 'bonusConfig', 'choiceRules', 'marking', 'subjectRanges'].forEach(f => { if (m[f] != null) out[f] = m[f]; });
                out.omr = (m.omr && m.omr.total) ? m.omr : b.omr;
                OC.keys[id] = out;
            }
        }
        if (OC.keys[id]) OC.keys[id].__id = id;
        return OC.keys[id];
    }
    // the series of a paper group that have a saved key: ['A', 'B', …]
    // the series of a paper: read again after a minute (a B/C/D key saved after the page was opened counts at once),
    // and never remembered after a failed read (a failed read used to make the paper "Series A only" for good, so a
    // blank series box was saved as Series A without asking)
    async function seriesOfPaper(pgId) {
        OC.pgSeries = OC.pgSeries || {};
        if (!pgId) return ['A'];
        const c = OC.pgSeries[pgId];
        if (c && Date.now() - c.at < 60e3) return c.list;
        const out = ['A']; let failed = false;
        await Promise.all(['B', 'C', 'D'].map(async s => { try { const d = await db.collection('exam_answer_keys').doc(masterOf(pgId, s)).get(); if (d.exists && d.data().answers) out.push(s); } catch (e) { failed = true; } }));
        out.sort();
        if (failed && c) return c.list;                  // keep what was read before
        if (!failed) OC.pgSeries[pgId] = { at: Date.now(), list: out };
        return out;
    }
    async function seatSeriesOf(stuId) {
        if (!stuId) return '';
        if (!OC.seatSeries || OC.seatSeries._key !== OC.date + '|' + activeCenter) {
            const m = { _key: OC.date + '|' + activeCenter };
            try { (await db.collection('exam_series_seats').where('date', '==', OC.date).get()).forEach(d => { const x = d.data(); if (String(x.center || '').toUpperCase() === String(activeCenter || '').toUpperCase()) Object.assign(m, x.seats || {}); }); } catch (e) { }
            OC.seatSeries = m;
        }
        return OC.seatSeries[stuId] || '';
    }
    async function applySeries(sh) {
        if (!sh || !sh.keyId || sh.manual) return;
        const base = baseKeyId(sh.keyId);
        const k0 = await getKey(base), pgId = k0 && (k0.paperGroupIds || [])[0];
        sh.notes = (sh.notes || []).filter(n => !/^(Series |More than one series|Sheet printed with|Sheet printed for)/.test(n));
        const have = await seriesOfPaper(pgId);
        // Dec 2026: the series is ONLY what the student bubbled (or what the checker chooses by hand from the student's
        // question paper). The seating plan is never used: students checked their paper and filled the series themselves.
        let S = '', how = '';
        if (sh.seriesSet) { S = sh.seriesSet; how = 'set'; }
        else if (sh.seriesStatus === 'ok' && sh.seriesRead) { S = sh.seriesRead; how = 'box'; }
        else if (sh.seriesStatus === 'faint' && sh.seriesSuggestion) { S = sh.seriesSuggestion; how = 'light'; }
        sh.seriesMissing = false;
        sh.doubts = (sh.doubts || []).filter(d => d.reason !== 'design');
        if (have.length < 2 && (!S || SER(S) === 'A')) { sh.keyId = base; sh.series = ''; return; }        // one series only: as before
        if (!S) {
            // no series bubbled (blank / two bubbles): never guessed. Marks wait until the checker chooses it in Review.
            sh.seriesMissing = true; sh.series = ''; sh.keyId = base;
            sh.notes.push(`${sh.seriesStatus === 'multi' ? 'More than one series filled' : 'Series not filled'} — look at the student's question paper and choose the series in Review`);
            return;
        }
        S = SER(S);
        sh.series = S; sh.keyId = base + '#S' + S;
        // the QR says which series the sheet was printed for (sheets from Dec 2026). Marks still follow what the student
        // filled; a different series means the wrong sheet or paper may have been handed out: the checker looks at it.
        const printedFor = sh.qr && sh.qr.series;
        if (printedFor && printedFor !== S) sh.notes.push(`Sheet printed for Series ${printedFor}, student filled Series ${S} — check the student's question paper`);
        // printed for another series' design: questions whose kind differs (e.g. MCQ printed, numeric asked) are doubts
        const kS = await getKey(sh.keyId);
        const diff = (sh.designDiff || {})[S] || [];
        if (diff.length) {
            const tS = (kS && kS.omr && kS.omr.types) || {}, numS = new Set(((kS && kS.omr && kS.omr.numericQuestions) || []).map(Number));
            diff.forEach(q => sh.doubts.push({ q, type: tS[q] ? (tS[q].t === 'INT' || tS[q].t === 'DEC' ? 'NUM' : tS[q].t === 'MATRIX' ? 'MATRIX' : 'MCQ') : numS.has(q) ? 'NUM' : 'MCQ', reason: 'design',
                suggestion: sh.answers[q] !== undefined && sh.answers[q] !== '?' ? String(sh.answers[q]) : '' }));
            sh.notes.push(`Sheet printed with the Series ${sh.printedAs || 'A'} design, student wrote Series ${S}: ${diff.length} question(s) of another kind — check them in Review`);
        }
        if (!have.includes(S)) { sh.notes.push(`Series ${S} ${how === 'set' ? 'chosen' : 'is filled on the sheet'}, but no Series ${S} answer key is saved. Save it in Manage Uploads, then check this sheet again`); return; }
        if (how === 'light') sh.notes.push(`Series box filled lightly — read as Series ${S}. Check`);
    }
    window.ocSetSeries = async function (id, v) {
        const room = curRoom(), R = OC.byRoom[room.id], sh = R.sheets.find(s => s.id === id); if (!sh) return;
        sh.seriesSet = v || ''; if (sh.manual) { sh.series = v ? SER(v) : ''; const k0 = await getKey(baseKeyId(sh.keyId)); sh.seriesMissing = !v && (await seriesOfPaper(k0 && (k0.paperGroupIds || [])[0])).length > 1; sh.keyId = baseKeyId(sh.keyId) + (v ? '#S' + SER(v) : ''); } else await applySeries(sh);
        await getKey(sh.keyId);
        sh.edited = true; sh.savedAt = null;
        document.getElementById('oc-review') && document.getElementById('oc-review').remove();
        renderRoom(); ocReview(id);
    };

    // answer keys of this date's papers (used only for sheets whose QR can't be read)
    function dateKeyIds() { return Object.keys(OC.keys).filter(k => !k.includes('#') && OC.keys[k] && (OC.keys[k].date === OC.date || (OC._paperKeysDate === OC.date && OC.paperKeyIds.has(k))) && OC.keys[k].omr && OC.keys[k].omr.version >= 2); }

    // ---------------- upload + read (one page at a time; failed pages listed for retry) ----------------
    window.ocUpload = async function (input) {
        const files = [...(input.files || [])]; input.value = '';
        if (!files.length) return;
        if (OC.busy) return alert('Sheets are still being read. Wait until this upload has finished, then add the next PDF.');
        await readFiles(files.map(f => ({ file: f, pages: null })));
    };
    window.ocRetryFailed = async function () {
        const R = OC.byRoom[OC.roomId]; const list = R.failed; R.failed = [];
        const byFile = new Map(); list.forEach(f => { const k = byFile.get(f.file) || []; k.push(f.page); byFile.set(f.file, k); });
        await readFiles([...byFile.entries()].map(([file, pages]) => ({ file, pages })));
    };

    // =====================================================================================
    // FAST READING — every CPU core, and it keeps going in a hidden / minimised tab.
    //  · PDF pages are drawn by several pdf.js workers at once (one copy of the file each, only
    //    while it fits in memory), each page goes to a reader worker (omr-worker.js) that reads the
    //    bubbles + makes the review picture. The page itself only matches and saves.
    //  · No timers in the loop (hidden tabs slow timers down to once a second / once a minute);
    //    a Web Lock tells the browser not to freeze the tab while sheets are being read.
    //  · Browsers without workers / OffscreenCanvas: the same steps on the page, one at a time.
    // =====================================================================================
    const OCP = { workers: null, broken: false };
    const PAGE_LIMIT = 4 * 60 * 1000;      // one page: reading + matching never takes this long; past it the page fails
    const CORES = Math.max(2, Math.min(8, navigator.hardwareConcurrency || 2));
    const yieldNow = () => new Promise(r => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); });   // not slowed in hidden tabs
    async function readerPool() {
        if (OCP.broken) return null;
        if (OCP.workers) return OCP.workers;
        if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') { OCP.broken = true; return null; }
        const n = Math.max(1, Math.min(4, CORES - 1));
        try {
            OCP.workers = await Promise.all(Array.from({ length: n }, () => new Promise((res, rej) => {
                const w = new Worker('omr-worker.js?v=9');
                const to = setTimeout(() => rej(new Error('reader worker did not start')), 20000);
                w.onmessage = (e) => { if (e.data.t === 'ready') { clearTimeout(to); res({ w, busy: 0 }); } else if (e.data.t === 'broken') { clearTimeout(to); rej(new Error(e.data.why)); } };
                w.onerror = (e) => { clearTimeout(to); rej(new Error(e.message || 'reader worker failed')); };
                w.postMessage({ t: 'init', jsqr: LIBS.jsqr, v: 29 });   // the files the worker loads (raise with omr-sheet.js / omr-reader.js / exam-score.js)
            })));
        } catch (e) { console.warn('Reading on the page (no background workers):', e); (OCP.workers || []).forEach(x => x.w.terminate()); OCP.workers = null; OCP.broken = true; }
        return OCP.workers;
    }
    // roll lengths used in this room, most common first (a mixed room can have 4-digit and 10-digit rolls;
    // a sheet without QR is read with each, never only with the longest)
    function rollLengths(room) {
        const n = {}; room.students.forEach(s => { const l = digits(s.rollNo).length; if (l) n[l] = (n[l] || 0) + 1; });
        const out = Object.keys(n).map(Number).sort((a, b) => n[b] - n[a] || b - a);
        // the room print sizes the grid by the longest roll of the whole SECTION: a room may hold only its shorter rolls
        out.slice().forEach(l => { if (!out.includes(l + 1)) out.push(l + 1); });
        if (!out.includes(10)) out.push(10);           // reusable sheets are usually printed with the 10-digit grid
        return out;
    }
    // every paper of the date × every roll length × sheet version
    function candTry(cands, rds) { return cands.flatMap(k => rds.flatMap(rd => [{ keyId: k, rollDigits: rd, version: 3 }, { keyId: k, rollDigits: rd, version: 2 }])); }
    const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');

    // jobs [{file, pages?}] -> for every page: onSheet(meta {file, page, label}, res (plain), img dataURL)
    // opts: { guess: {cands, rds} | null, rolls: async () => ({ keyId: [rolls] }), onFail(meta, why), onFileStart(file, total) }
    async function readPages(jobs, opts) {
        const lock = (navigator.locks && navigator.locks.request) ? new Promise(r => { opts._unlock = r; }) : null;
        if (lock) navigator.locks.request('minerva-omr-reading', () => lock).catch(() => {});
        const guard = (e) => { e.preventDefault(); e.returnValue = 'Sheets are still being read.'; };
        window.addEventListener('beforeunload', guard);
        let pool = null;
        try {
            pool = await readerPool();
            if (pool) pool.forEach(x => x.w.postMessage({ t: 'reset' }));     // answer keys may have changed since the last run
            for (const j of jobs) {
                if (opts.onFileStart) await opts.onFileStart(j.file);
                if (pool) await readFileParallel(j, opts, pool); else await readFileSerial(j, opts);
            }
        } finally {
            window.removeEventListener('beforeunload', guard); if (opts._unlock) opts._unlock();
            if (pool && OCP.workers !== pool) pool.forEach(y => { try { y.w.terminate(); } catch (e) { } });   // a reader got stuck: this set is replaced
        }
    }

    async function readFileParallel(j, opts, pool) {
        const file = j.file;
        // answers to the workers' questions (answer key, rolls of this room)
        const rolls = () => { if (!opts._rolls) opts._rolls = opts.rolls ? opts.rolls().then(o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, [...v]]))) : Promise.resolve({}); return opts._rolls; };
        const pending = new Map(); let seq = 0;
        pool.forEach(x => {
            x.w.onmessage = async (e) => {
                const m = e.data;
                if (m.t === 'ask') {
                    if (m.what === 'rolls' && opts.onNote) opts.onNote('A sheet without a readable QR: finding the student by the roll number bubbles…');
                    let value = null;
                    try { if (m.what === 'key') { const k = await getKey(m.arg); value = k ? JSON.parse(JSON.stringify(k)) : null; } else if (m.what === 'rolls') value = await rolls(); } catch (err) { console.warn(err); }
                    x.w.postMessage({ t: 'answer', rid: m.rid, value });
                } else if (m.t === 'done' || m.t === 'fail') { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); x.busy--; p.r(m); } }
            };
        });
        // at most 2 pages per reader waiting; every waiting page drawer is woken when one finishes
        // (one shared "wake" used to lose a waiter when two PDF workers waited at once: its page never finished)
        const limit = pool.length * 2; let inflight = 0; const waiters = [];
        const gate = async () => { while (inflight >= limit) await new Promise(r => waiters.push(r)); };
        const released = () => { inflight--; waiters.splice(0).forEach(w => w()); };
        const tasks = [];
        const stuck = (x) => {
            for (const [id, p] of [...pending]) if (p.x === x) { pending.delete(id); clearTimeout(p.timer); p.r({ t: 'fail', why: 'Reading this page took too long — use "Retry failed"' }); }
            try { x.w.terminate(); } catch (e) { }
            x.busy = 1e9;                                        // not chosen again while another reader is alive
            if (OCP.workers === pool) OCP.workers = null;        // the next run starts new readers
        };
        const dispatch = (bmp, meta) => {
            inflight++;
            const x = pool.reduce((a, b) => (b.busy < a.busy ? b : a)); x.busy++;
            const id = ++seq;
            // a page never answered (reader stuck) fails after PAGE_LIMIT and the run goes on: "Retry failed" reads it again.
            // The stuck reader is closed (with the other pages it held) and fresh readers are made for the next run.
            tasks.push(new Promise(r => pending.set(id, { r, x, timer: setTimeout(() => stuck(x), PAGE_LIMIT) })).then(async (m) => {
                try { if (m.t === 'done') await opts.onSheet(meta, m.res, m.img); else opts.onFail(meta, m.why); }
                catch (e) { console.error(e); opts.onFail(meta, e.message); }
                finally { released(); }
            }));
            x.w.postMessage({ t: 'read', id, bmp, guess: opts.guess || null }, [bmp]);
        };
        if (!isPdf(file)) {
            try {
                await gate();
                let bmp = await createImageBitmap(file);
                const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height) * 1.414);   // ~200 DPI, shrink huge photos
                if (scale < 1) { const b2 = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * scale), resizeHeight: Math.round(bmp.height * scale), resizeQuality: 'high' }); bmp.close(); bmp = b2; }
                dispatch(bmp, { file, page: 1, label: file.name });
            } catch (e) { opts.onFail({ file, page: 1, label: file.name }, 'Picture could not be opened: ' + e.message); }
            await Promise.all(tasks); return;
        }
        let data;
        try { data = await file.arrayBuffer(); } catch (e) { opts.onFail({ file, page: 1, label: file.name }, 'File could not be opened: ' + e.message); return; }
        // several pdf.js workers draw pages at once; each holds its own copy of the file, so fewer for big files
        const nDocs = Math.max(1, Math.min(4, CORES - 1, Math.floor(700 * 1048576 / Math.max(1, data.byteLength))));
        const pdfWorkers = [], docs = [];
        try {
            for (let i = 0; i < nDocs; i++) {
                const pw = new window.pdfjsLib.PDFWorker();
                try { docs.push(await window.pdfjsLib.getDocument({ data: i === nDocs - 1 ? new Uint8Array(data) : new Uint8Array(data.slice(0)), worker: pw }).promise); pdfWorkers.push(pw); }
                catch (e) { pw.destroy(); if (!docs.length) throw e; break; }
            }
            data = null;
            const total = docs[0].numPages;
            const list = (j.pages || Array.from({ length: total }, (_, i) => i + 1)).filter(p => p >= 1 && p <= total);
            let next = 0;
            await Promise.all(docs.map(async (pdf) => {
                while (next < list.length) {
                    const p = list[next++];
                    const meta = { file, page: p, label: `${file.name} · page ${p}` };
                    await gate();
                    let c = null;
                    try {
                        const page = await pdf.getPage(p);
                        const vp0 = page.getViewport({ scale: 1 });
                        const vp = page.getViewport({ scale: 1654 / vp0.width });                // about 200 DPI for A4
                        c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
                        const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
                        await page.render({ canvasContext: ctx, viewport: vp }).promise;
                        page.cleanup();
                        const bmp = await createImageBitmap(c);
                        dispatch(bmp, meta);
                    } catch (e) { console.error(e); opts.onFail(meta, 'Page could not be opened: ' + e.message); }
                    if (c) c.width = c.height = 0;
                }
            }));
            await Promise.all(tasks);
        } catch (e) { console.error(e); opts.onFail({ file, page: 1, label: file.name }, 'File could not be opened: ' + e.message); await Promise.all(tasks); }
        finally { docs.forEach(d => { try { d.destroy(); } catch (e) { } }); pdfWorkers.forEach(w => { try { w.destroy(); } catch (e) { } }); }
    }

    // fallback: same steps on the page, one sheet at a time
    async function readFileSerial(j, opts) {
        let ro = null;
        const handle = async (img) => {
            await yieldNow();
            const meta = { file: img.file, page: img.page, label: img.label };
            try {
                let res = await MinervaOMRReader.readSheet(img.canvas, getKey, null);
                const g = opts.guess;
                if (!res.qr && !String(res.error || '').startsWith('Corner') && g && g.cands && g.cands.length) {
                    if (!ro) ro = opts.rolls ? await opts.rolls() : {};
                    res = await MinervaOMRReader.readSheet(res.canvas || img.canvas, getKey, { candidates: candTry(g.cands, g.rds || [g.rd]), matchRoll: (roll, keyId) => !!(ro[keyId] && ro[keyId].has(roll)) });
                    if (!res.layout && !res.error) res.error = 'QR could not be read';
                }
                const url = MinervaOMRReader.annotate(res, 1000);
                await opts.onSheet(meta, MinervaOMRReader.plain(res), url);
            } catch (e) { console.error(e); opts.onFail(meta, e.message); }
            img.canvas.width = img.canvas.height = 0;
        };
        try { await MinervaOMRReader.fileToImages(j.file, handle, j.pages); }
        catch (e) { console.error(e); opts.onFail({ file: j.file, page: 1, label: j.file.name }, 'File could not be opened: ' + e.message); }
    }
    // rolls of this room's students for each paper of the date (a sheet without QR only matches its own paper)
    function roomRolls(room, cands) {
        return async () => {
            const out = {};
            // all students at once (one at a time took minutes for a full-day direct upload: the run looked stuck)
            const keys = await Promise.all(cands.map(k => getKey(k)));
            for (let i = 0; i < cands.length; i++) {
                const key = keys[i], set = new Set();
                if (key) {
                    const fit = [];
                    for (let a = 0; a < room.students.length; a += 150) fit.push(...await Promise.all(room.students.slice(a, a + 150).map(st => groupFor(key, st).catch(() => null))));
                    room.students.forEach((st, j) => { if (fit[j]) set.add(digits(st.rollNo)); });
                }
                out[cands[i]] = set;
            }
            return out;
        };
    }

    async function readFiles(jobs) {
        if (curRoom().direct) return readDirect(jobs);          // direct upload: read + save page by page
        const room = curRoom(), R = OC.byRoom[room.id];
        const say = (t, pct) => { const p = document.getElementById('oc-progress'); if (p) p.innerHTML = t ? `<div class="oc-card p-3"><div class="flex justify-between text-xs font-black text-indigo-700 mb-1"><span>${esc(t)}</span><span>${pct != null ? pct + '%' : ''}</span></div><div class="h-2 bg-indigo-100 rounded-full overflow-hidden"><div class="h-2 bg-indigo-600 rounded-full transition-all" style="width:${pct || 0}%"></div></div><div class="text-[10px] font-bold text-slate-400 mt-1">You can switch tabs or minimise — keep this tab open.</div></div>` : ''; };
        const btns = document.querySelectorAll('#oc-room-actions button, #oc-room-actions label'); btns.forEach(b => b.classList.add('pointer-events-none', 'opacity-50'));
        try { say('Loading reader…', 0); await ensureLibs(); } catch (e) { alert('Could not load the PDF / QR reader. Check the internet connection.\n' + e.message); say(''); renderRoom(); return; }
        if (canEdit() && !room.direct && !R.progressMarked && !(OC.assign.status[room.id] && OC.assign.status[room.id].state === 'saved')) { R.progressMarked = true; setStatus(room.id, { state: 'progress', by: me().name, email: me().email, at: Date.now() }); }
        let expected = 0, done = 0; const t0 = Date.now();
        // count pages first so the progress bar is right
        for (const j of jobs) expected += j.pages ? j.pages.length : await pageCount(j.file);
        const cands = dateKeyIds();
        const rds = rollLengths(room);
        await readPages(jobs, {
            guess: cands.length ? { cands, rds } : null,
            rolls: roomRolls(room, cands),
            onSheet: async (meta, res, img) => {
                done++; say(`Reading sheet ${done} of ${expected} · ${meta.label}`, Math.round(done / expected * 100));
                await rescueOldQr(room, addSheet(R, meta, res, img));
            },
            onFail: (meta, why) => { done++; R.failed.push({ file: meta.file, page: meta.page, label: meta.label, why }); }
        });
        match(room);
        await resolveAmbiguous(room);
        const readOk = done - R.failed.length;
        R.lastRun = `${readOk} of ${expected} page(s) read in ${Math.round((Date.now() - t0) / 1000)} s` + (R.failed.length ? ` · ${R.failed.length} failed` : '');
        say('');
        renderRoom();
    }

    // =====================================================================================
    // BULK DIRECT UPLOAD — big PDFs (100–200 sheets each, any rooms, any order) from one PC.
    // Page by page: read -> find the student -> if everything is certain, SAVE at once (picture too)
    // and drop the picture from memory; otherwise keep it in the review list.
    //   Certain = QR read, student seated, present, no doubtful bubble, no other sheet for the student,
    //             the sheet's paper is the student's paper, and no result saved for the student yet.
    // Progress per file is kept in omr_inbox/{date} (branch collection) under a fingerprint of the file,
    // so choosing the same PDF again continues from the first page not done (nothing is saved twice).
    // =====================================================================================
    async function fileId(file) {
        const part = async (b) => new Uint8Array(await b.arrayBuffer());
        const head = await part(file.slice(0, 2 * 1048576)), tail = await part(file.slice(Math.max(0, file.size - 524288)));
        const all = new Uint8Array(head.length + tail.length + 16); all.set(head); all.set(tail, head.length);
        new DataView(all.buffer).setFloat64(head.length + tail.length, file.size);
        const h = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
        return 'f' + [...h.slice(0, 10)].map(b => b.toString(16).padStart(2, '0')).join('');
    }
    async function loadInbox() {
        try { const d = await getCollection('omr_inbox').doc(OC.date).get(); OC.inbox = d.exists ? (d.data().files || {}) : {}; } catch (e) { OC.inbox = OC.inbox || {}; }
        return OC.inbox;
    }
    async function saveInbox(fid) {
        const rec = OC.inbox[fid]; if (!rec) return;
        try { await getCollection('omr_inbox').doc(OC.date).set({ date: OC.date, center: activeCenter, files: { [fid]: rec } }, { merge: true }); } catch (e) { console.warn('inbox not saved', e); }
    }
    const pageCount = async (file) => {
        if (!((file.type === 'application/pdf') || /\.pdf$/i.test(file.name))) return 1;
        try { const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise; const n = pdf.numPages; pdf.destroy(); return n; } catch (e) { return 1; }
    };

    // students saved by an earlier run of this date (page closed since): shown as saved, counted, not read again
    function addEarlier() {
        const room = OC.directRoom, R = OC.byRoom.__ALL__; if (!room || !R) return;
        const have = new Set(R.sheets.filter(x => x.savedAt && x.stuId).map(x => x.stuId));
        Object.values(OC.inbox || {}).forEach(f => Object.values(f.sv || {}).forEach(id => {
            if (!id || have.has(id) || !room.students.some(x => x.id === id)) return;
            have.add(id);
            R.sheets.push({ id: 'E' + id, label: 'saved earlier', earlier: true, stuId: id, savedAt: f.at || 1, auto: true, keyId: '', answers: {}, doubts: [], notes: [], warnings: [], img: '' });
        }));
    }

    async function readDirect(jobs) {
        const room = curRoom(), R = OC.byRoom[room.id], who = me();
        const say = (t, pct) => { const p = document.getElementById('oc-progress'); if (p) p.innerHTML = t ? `<div class="oc-card p-3"><div class="flex justify-between text-xs font-black text-indigo-700 mb-1"><span>${esc(t)}</span><span>${pct != null ? pct + '%' : ''}</span></div><div class="h-2 bg-indigo-100 rounded-full overflow-hidden"><div class="h-2 bg-indigo-600 rounded-full transition-all" style="width:${pct || 0}%"></div></div><div class="text-[10px] font-bold text-slate-400 mt-1">You can switch tabs or minimise — keep this tab open.</div></div>` : ''; };
        try { say('Loading reader…', 0); await ensureLibs(); } catch (e) { alert('Could not load the PDF / QR reader. Check the internet connection.\n' + e.message); say(''); renderRoom(); return; }
        if (!canEdit()) return;
        OC.busy = true;
        await loadInbox(); addEarlier();
        const t0 = Date.now(); let read = 0, saved = 0, review = 0, skippedFiles = [];
        const cands = dateKeyIds(), rds = rollLengths(room);
        const ownRolls = roomRolls(room, cands);     // made once, the first time a sheet has no readable QR
        const pics = []; let picBusy = 0, picFail = 0, picsDone = null;
        const pumpPics = () => {
            while (picBusy < 4 && pics.length) {
                const it = pics.shift(); picBusy++;
                firebase.storage().ref(it.path).putString(it.img, 'data_url', { contentType: 'image/jpeg', customMetadata: { deleteAfter: shiftISO(todayISO(), KEEP_DAYS) } })
                    .catch(() => { picFail++; }).finally(() => { picBusy--; pumpPics(); if (picsDone && !pics.length && !picBusy) picsDone(); });
            }
        };
        // jobs: [{file, pages}] — pages given only by "Retry failed"
        for (const j of jobs) {
            const file = j.file;
            say(`Checking ${file.name}…`, 0);
            const fid = await fileId(file);
            const rec = OC.inbox[fid] || (OC.inbox[fid] = { name: file.name, size: file.size, pages: 0, st: {}, by: who.name, at: Date.now() });
            rec.pages = rec.pages || await pageCount(file);
            const todo = (j.pages || Array.from({ length: rec.pages }, (_, i) => i + 1)).filter(p => rec.st[p] !== 's');
            if (!todo.length) { skippedFiles.push(file.name); continue; }
            let sinceSave = 0, done = 0;
            await readPages([{ file, pages: j.pages || (todo.length === rec.pages ? null : todo) }], {
                guess: cands.length ? { cands, rds } : null,
                rolls: ownRolls,
                onNote: (t) => say(`${file.name}: ${done} of ${todo.length} sheets · ${t}`, Math.round(done / todo.length * 100)),
                onSheet: async (meta, res, imgUrl) => {
                    done++; read++;
                    let st = 'r';
                    try {
                        R.sheets = R.sheets.filter(x => !(x.fid === fid && x.page === meta.page));     // same page read again: replace, never duplicate
                        const sh = addSheet(R, meta, res, imgUrl);
                        sh.fid = fid;
                        await rescueOldQr(room, sh);
                        matchSheet(room, sh);
                        await resolveOne(room, sh);
                        await applySeries(sh);
                        if (await autoSave(room, R, sh, who, pics)) { st = 's'; saved++; pumpPics(); } else review++;
                        if (st === 's') (rec.sv = rec.sv || {})[meta.page] = sh.stuId;   // who it was (counts survive a closed page)
                    } catch (e) { console.error(e); st = 'f'; R.failed.push({ file, page: meta.page, label: meta.label, why: e.message }); }
                    rec.st[meta.page] = st;
                    say(`${file.name}: ${done} of ${todo.length} sheets · saved ${saved} · to review ${review}`, Math.round(done / todo.length * 100));
                    if (++sinceSave >= 10) { sinceSave = 0; rec.at = Date.now(); saveInbox(fid); }
                    if (read % 25 === 0) { renderRoom(); }
                },
                onFail: (meta, why) => { done++; read++; rec.st[meta.page] = 'f'; R.failed.push({ file, page: meta.page, label: meta.label, why }); }
            });
            rec.at = Date.now(); await saveInbox(fid);
        }
        // duplicates across the whole run: the second sheet of a student goes to review
        const count = {}; R.sheets.forEach(x => { if (x.stuId) count[x.stuId] = (count[x.stuId] || 0) + 1; });
        R.sheets.forEach(x => { if (x.stuId && count[x.stuId] > 1 && !(x.notes || []).includes('Same student has more than one sheet')) (x.notes = x.notes || []).push('Same student has more than one sheet'); });
        if (pics.length || picBusy) { say(`Saving sheet pictures… ${pics.length + picBusy} left`, 100); pumpPics(); await new Promise(r => { picsDone = r; if (!pics.length && !picBusy) r(); }); }   // no timer: hidden tabs slow timers
        // each room the sheets came from: saved (direct upload)
        const per = {};
        R.sheets.forEach(x => { if (!x.savedAt || !x.stuId) return; const st = room.students.find(y => y.id === x.stuId); if (st) per[st._roomId] = (per[st._roomId] || 0) + 1; });
        for (const rid of Object.keys(per)) await setStatus(rid, { state: 'saved', by: who.name + ' (direct upload)', email: who.email, at: Date.now(), saved: per[rid] });
        R.lastRun = `${read} page(s) read in ${Math.round((Date.now() - t0) / 1000)} s · ${saved} saved automatically · ${review} to review` + (R.failed.length ? ` · ${R.failed.length} failed` : '') + (picFail ? ` · ${picFail} picture(s) not stored` : '') + (skippedFiles.length ? ` · already done before: ${skippedFiles.join(', ')}` : '');
        OC.busy = false;
        say('');
        renderRoom();
    }

    // The same roll may exist in two branches. A result of another branch (or another student) is never replaced.
    function ownerClash(ex, stu) {
        if (!ex) return '';
        const C = String(activeCenter || '').trim().toUpperCase();
        if (ex.center && C && String(ex.center).trim().toUpperCase() !== C) return `This paper already has a result for roll ${ex.rollNo} of ${ex.center} branch — not replaced. Tell the admin.`;
        if (ex.studentId && stu && stu.id && ex.studentId !== stu.id) return `This paper already has a result for roll ${ex.rollNo} of another student — not replaced. Tell the admin.`;
        return '';
    }

    // save one certain sheet at once; false = keep it for review (with the reason in its notes)
    // direct upload: save sure sheets at once (default) or keep every sheet for review (this browser remembers it)
    function autoSaveOn() { try { return localStorage.getItem('ocAutoSave') !== 'off'; } catch (e) { return true; } }
    window.ocSetAutoSave = function (on) { try { localStorage.setItem('ocAutoSave', on ? 'on' : 'off'); } catch (e) { } ocRender(); };
    async function autoSave(room, R, sh, who, pics) {
        if (OC.mode !== 'admin' || !sh.stuId || !sh.keyId || sh.error) return false;
        if (!autoSaveOn()) return false;
        // a sheet without QR (reusable sheet, or a QR that could not be read) is saved by itself only when its roll
        // bubbles were read cleanly: the roll found the student and the sheet's layout is that student's paper
        if (!sh.qr && !sh.matchedByRoll) return false;
        if (sh.matchedByRoll && (sh.rollStatus !== 'ok' || (sh.warnings || []).some(w => /lightly/i.test(w)))) { sh.notes.push('Roll number bubbles filled lightly — check the student'); return false; }
        if ((sh.notes || []).length || sh.doubts.length) return false;
        const stu = room.students.find(x => x.id === sh.stuId); if (!stu) return false;
        if (attOf(stu) !== 'P') { sh.notes.push(attOf(stu) === 'A' ? 'Marked absent in the exam room, but a sheet was found' : 'No exam room attendance marked'); return false; }
        if (R.sheets.some(x => x !== sh && x.stuId === sh.stuId)) { sh.notes.push('Same student has more than one sheet'); return false; }
        const key = await getKey(sh.keyId); if (!key || !key.structure) return false;
        const groupId = await groupFor(key, stu);
        if (!groupId) { sh.notes.push(`This sheet's paper is not ${stu.name}'s paper`); return false; }
        const docId = `${groupId}_${ROLL(stu.rollNo)}`;
        try {
            const ex = await db.collection('omr_submissions').doc(docId).get();
            if (ex.exists && ownerClash(ex.data(), stu)) { sh.notes.push(ownerClash(ex.data(), stu)); return false; }
            if (ex.exists) { const x = ex.data(); sh.notes.push(`Already has a saved result (${x.source === 'omr-check' ? 'OMR · ' + (x.checkedBy || '') : (x.source || 'entered')}) — check, then save to replace`); return false; }
            const it = { sh, stu, key, groupId, docId, roomId: stu._roomId, roomName: stu._roomName, auto: true };
            const r = resultData(it, room, who, 'none');
            await db.collection('omr_submissions').doc(docId).set(r.data);
            if (r.scanPath && String(sh.img || '').startsWith('data:')) pics.push({ path: r.scanPath, img: sh.img });
            sh.savedAt = Date.now(); sh.scanPath = r.scanPath; sh.auto = true; sh.img = '';     // picture leaves memory once queued for upload
            return true;
        } catch (e) { console.warn('auto save failed', e); sh.notes.push('Could not save automatically: ' + e.message); return false; }
    }

    // Rule: more than one mark in a question, or a number with a gap between its digits, is WRONG
    // (negative marks of that paper) straight away — not a doubt to review. '?' never equals the key.
    // Only a very light mark stays a doubt. Admin can still change the answer in Review.
    const AUTO_WRONG = { multi: 'more than one mark', gap: 'digits with a gap' };
    function applyAutoWrong(sh) {
        const keep = [];
        sh.autoWrong = [];
        (sh.doubts || []).forEach(d => {
            if (AUTO_WRONG[d.reason]) { sh.answers[d.q] = '?'; sh.autoWrong.push({ q: d.q, reason: d.reason, suggestion: d.suggestion || '' }); }
            else keep.push(d);
        });
        sh.doubts = keep;
        return sh;
    }

    // meta {file, page, label}; res = what the reader found (plain data); imgUrl = review picture
    function addSheet(R, meta, res, imgUrl) {
        const sh = { id: 'S' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), label: meta.label, error: res.error || '', warnings: res.warnings || [],
            qr: res.qr, roll: res.roll || '', rollStatus: res.rollStatus, rollSuggestion: res.rollSuggestion || '', keyId: res.keyId || '', answers: { ...(res.answers || {}) }, doubts: (res.doubts || []).slice(), matchedByRoll: !!res.matchedByRoll,
            img: imgUrl || '', stuId: '', file: meta.file, page: meta.page,
            seriesRead: res.series || '', seriesStatus: res.seriesStatus || 'none', seriesSuggestion: res.seriesSuggestion || '', ...(res.printedAs ? { printedAs: res.printedAs, designDiff: res.designDiff || {} } : {}) };
        applyAutoWrong(sh);
        R.sheets.push(sh);
        return sh;
    }

    // QR read, but its answer key no longer exists (the paper was made again after the OMR sheets were printed):
    // the QR's roll / student id finds the student in this room and the sheet is read with that student's current key
    async function rescueOldQr(room, sh) {
        if (!sh || sh.keyId || !sh.qr || !sh.file || !/^Answer key .* not found/.test(sh.error || '')) return;
        const st = room.students.find(s => (sh.qr.studentId && s.id === sh.qr.studentId) || (digits(sh.qr.roll) && digits(s.rollNo) === digits(sh.qr.roll)));
        if (st) { try { await rereadFor(sh, st, true); } catch (e) { } }
    }
    // sheet -> student of this room (QR first, then the bubbled roll number)
    function matchSheet(room, sh) {
        if (sh.manual) return;
        sh.notes = []; sh.stuId = ''; sh.other = null;
        // old QR (paper made again after printing): fine when the printed sheet matches the corrected key's layout
        // (only answers changed) — a grey tag; otherwise the questions that differ are listed and must be checked
        if (sh.oldQr && (sh.layoutMiss || []).length) sh.notes.push(`Old QR: the printed sheet differs from the corrected answer key at Q${sh.layoutMiss.slice(0, 10).join(', Q')}${sh.layoutMiss.length > 10 ? '…' : ''} — read these in Review`);
        if (sh.error && !sh.keyId) return;
        let stu = null;
        if (sh.qr) {
            stu = room.students.find(s => s.id && s.id === sh.qr.studentId) || room.students.find(s => digits(s.rollNo) === digits(sh.qr.roll));
            if (sh.qr.branch && sh.qr.branch !== activeCenter) sh.notes.push(`Sheet is for ${sh.qr.branch}`);
            // a reused absent student's sheet: the bubbled roll belongs to another student of this room
            if (sh.roll && digits(sh.qr.roll) && sh.roll !== digits(sh.qr.roll)) {
                const bubbled = room.students.find(s => digits(s.rollNo) === sh.roll);
                if (bubbled) { sh.notes.push(`Printed for ${digits(sh.qr.roll)}, but roll ${sh.roll} is bubbled — given to ${bubbled.name}. Check in Review.`); stu = bubbled; }
                else sh.notes.push(`Bubbled roll ${sh.roll} ≠ printed ${digits(sh.qr.roll)}`);
            }
            if (!stu) {
                for (const r of OC.allRooms) {
                    if (r.id === room.id) continue;
                    const s = r.students.find(x => x.id === sh.qr.studentId || digits(x.rollNo) === digits(sh.qr.roll));
                    if (s) { sh.other = { stu: s, roomName: r.roomName, roomId: r.id }; break; }
                }
                sh.notes.push(sh.other ? `Student is seated in ${sh.other.roomName}` : `Roll ${digits(sh.qr.roll)} is not seated on this date`);
            }
        } else if (sh.roll) stu = room.students.find(s => digits(s.rollNo) === sh.roll);
        // the same roll number in two classes: decided later by the sheet's paper (resolveAmbiguous)
        const rollNo = sh.qr ? digits(sh.qr.roll) : sh.roll;
        const same = stu && !(sh.qr && sh.qr.studentId && stu.id === sh.qr.studentId) ? room.students.filter(x => digits(x.rollNo) === digits(stu.rollNo)) : [];
        if (same.length > 1) { sh.ambiguous = same.map(x => x.id); stu = null; sh.notes.push(`Roll ${rollNo} belongs to ${same.length} students — checking the paper`); }
        else sh.ambiguous = null;
        if (stu) sh.stuId = stu.id;
    }
    function match(room) {
        const R = OC.byRoom[room.id];
        R.sheets.forEach(sh => matchSheet(room, sh));
        const count = {}; R.sheets.forEach(s => { if (s.stuId) count[s.stuId] = (count[s.stuId] || 0) + 1; });
        R.sheets.forEach(s => { s.notes = s.notes || []; if (s.stuId && count[s.stuId] > 1 && !s.notes.includes('Same student has more than one sheet')) s.notes.push('Same student has more than one sheet'); });
    }
    async function resolveOne(room, sh) {
        if (!sh.ambiguous || sh.manual || sh.stuId) return;
        const key = await getKey(sh.keyId);
        const fits = [];
        for (const id of sh.ambiguous) { const st = room.students.find(x => x.id === id); if (st && key && await groupFor(key, st)) fits.push(st); }
        sh.notes = (sh.notes || []).filter(n => !/checking the paper$/.test(n));
        if (fits.length === 1) sh.stuId = fits[0].id;
        else sh.notes.push(`Roll ${digits(sh.qr ? sh.qr.roll : sh.roll)} fits ${fits.length || sh.ambiguous.length} students — choose the student in Review`);
    }

    async function resolveAmbiguous(room) {
        await resolveAmbiguous0(room);
        for (const sh of OC.byRoom[room.id].sheets) if (!sh.manual) await applySeries(sh);
    }
    async function resolveAmbiguous0(room) {
        const R = OC.byRoom[room.id];
        for (const sh of R.sheets) {
            if (!sh.ambiguous || sh.manual || sh.stuId) continue;
            const key = await getKey(sh.keyId);
            const fits = [];
            for (const id of sh.ambiguous) { const st = room.students.find(x => x.id === id); if (st && key && await groupFor(key, st)) fits.push(st); }
            sh.notes = (sh.notes || []).filter(n => !/checking the paper$/.test(n));
            if (fits.length === 1) sh.stuId = fits[0].id;
            else sh.notes.push(`Roll ${digits(sh.qr ? sh.qr.roll : sh.roll)} fits ${fits.length || sh.ambiguous.length} students — choose the student in Review`);
        }
        const count = {}; R.sheets.forEach(s => { if (s.stuId) count[s.stuId] = (count[s.stuId] || 0) + 1; });
        R.sheets.forEach(s => { if (s.stuId && count[s.stuId] > 1 && !(s.notes || []).includes('Same student has more than one sheet')) (s.notes = s.notes || []).push('Same student has more than one sheet'); });
    }

    function sheetScore(sh) {
        const key = OC.keys[sh.keyId]; if (!key || !key.structure) return null;
        return MinervaOMRReader.score(key, sh.answers, null, sh.overrides);
    }

    // Which of these students write none of the papers whose sheets were uploaded (worked out once per upload
    // state, in the background; the room is drawn again when it is known). Unknown yet = treated as before.
    // why a present student has no sheet here: Map id -> { kind, src? }. Missing from the map = a sheet is expected.
    //   saved      a result is already saved for their paper (OMR earlier, Excel or manual entry): nothing missing
    //   online     their paper is online (or the room print left them out as online): no OMR was printed
    //   optional   ticked 📝 Optional paper and writes that paper: its sheets come with that paper's upload
    //   other      writes a paper whose sheets are not in this upload
    //   nopaper    no paper of this date for their section (check Exam Mapping)
    //   notprinted the room's OMR print left them out (check before the exam: no sheet was made for them)
    // A student whose OMR was printed (room / one student / switched to paper) is always expected.
    function printLog() {
        if (OC._plogDate !== OC.date || !OC._plog) {
            OC._plogDate = OC.date;
            OC._plog = getCollection('omr_print_log').doc(OC.date).get().then(d => d.exists ? d.data() : null).catch(() => null);
        }
        return OC._plog;
    }
    function otherPaperOf(room, R, list) {
        if (!list.length) return new Map();
        const keyIds = [...new Set(R.sheets.map(sh => sh.keyId).filter(Boolean))].sort();
        // sheets saved by an earlier upload come back without their paper: work it out from who they belong to
        const blind = [...new Set(R.sheets.filter(sh => !sh.keyId && sh.stuId).map(sh => sh.stuId))].sort();
        const sig = OC.date + '|' + keyIds.join(',') + '|' + blind.join(',') + '|' + list.map(s => s.id).sort().join(',');
        if (R._otherSig === sig) return R._other || new Map();
        R._otherSig = sig; R._other = null;
        (async () => {
            const ids = new Set(keyIds);
            if (blind.length) {
                const owners = blind.map(id => room.students.find(x => x.id === id)).filter(Boolean);
                for (const k of dateKeyIds()) {
                    if (ids.has(k)) continue;
                    const key = await getKey(k).catch(() => null); if (!key) continue;
                    for (const st of owners) { if (await groupFor(key, st).catch(() => null)) { ids.add(k); break; } }
                }
            }
            const keys = (await Promise.all([...ids].map(id => getKey(id).catch(() => null)))).filter(Boolean);
            const upGroups = new Set(keys.flatMap(k => k.paperGroupIds || []));
            const [log, groups, ptypes] = await Promise.all([printLog(), dateGroups(), window.MinervaPaperType ? MinervaPaperType.load().catch(() => ({})) : {}]);
            const printed = (log && log.students) || {}, onl = (log && log.online) || {};
            // a written (subjective) paper has no OMR sheet: its marks are typed in the Evaluator
            const writtenG = (g) => window.MinervaPaperType ? MinervaPaperType.written(g, ptypes || {}) : String(g.paperType || '').toUpperCase() === 'SUBJECTIVE';
            // was this student's room printed at all? (prints from before this record existed: no judgement)
            const roomPrinted = (st) => room.students.some(x => x._roomId === st._roomId && (printed[x.id] || onl[x.id]));
            const out = new Map();
            for (const st of list) {
                // the student's own paper(s) today, by the same rule as marking
                const own = [];
                for (const g of groups) { if (await groupFor({ paperGroupIds: [g.id] }, st).catch(() => null)) own.push(g); }
                let saved = null;
                for (const g of own) {
                    try { const d = await db.collection('omr_submissions').doc(`${g.id}_${ROLL(st.rollNo)}`).get(); if (d.exists) { saved = d.data(); break; } } catch (e) { }
                }
                if (saved) { out.set(st.id, { kind: 'saved', src: saved.source === 'omr-check' ? 'OMR' : (saved.source || (saved.directScores ? 'Excel' : 'manual entry')), ...(await savedMarks(saved)) }); continue; }
                // every paper of the student today is written (e.g. ticked for a Subjective Test optional paper): no sheet expected
                if (own.length && own.every(writtenG)) { out.set(st.id, { kind: own.some(g => g.optionalSubject || g.isOptionalPaper) ? 'optwritten' : 'written' }); continue; }
                // on the optional paper this date (Students Manager tick, w.e.f.): no normal OMR expected, even if one was printed
                if (upGroups.size && !own.some(g => upGroups.has(g.id)) && own.some(g => g.optionalSubject || g.isOptionalPaper) && await tickOf(st)) { out.set(st.id, { kind: 'optional' }); continue; }
                if (printed[st.id]) continue;                                                   // OMR printed for them: sheet expected
                if (onl[st.id] || (own.length && own.every(g => g.mode === 'Online'))) { out.set(st.id, { kind: 'online' }); continue; }
                if (!own.length) { out.set(st.id, { kind: 'nopaper' }); continue; }
                if (upGroups.size && !own.some(g => upGroups.has(g.id))) {
                    out.set(st.id, { kind: own.some(g => g.optionalSubject) && await tickOf(st) ? 'optional' : 'other' }); continue;
                }
                if (roomPrinted(st)) out.set(st.id, { kind: 'notprinted' });
            }
            if (R._otherSig !== sig) return;
            R._other = out;
            if (out.size && curRoom() && curRoom().id === room.id) renderRoom();
        })().catch(e => console.warn('no-sheet check skipped', e));
        return new Map();
    }
    // marks of a result saved earlier, for the room list. An OMR result is marked again with the CURRENT key of
    // its series (the same live marking as the Evaluator), so a key corrected after saving shows here too;
    // Excel / manual entry: the saved marks as they are.
    async function savedMarks(ex) {
        try {
            if (ex.responses && ex.answerKeyId) {
                const key = await getKey(ex.answerKeyId);
                if (key && key.structure) { const sc = MinervaOMRReader.score(key, ex.responses, null, ex.marksOverride || null); return { marks: +sc.obt.toFixed(2), max: sc.max }; }
            }
            if (ex.omrStats && ex.omrStats.total) return { marks: ex.omrStats.total.marks, max: ex.omrStats.total.max };
            if (ex.totalScore != null && !isNaN(+ex.totalScore)) return { marks: +ex.totalScore };
            const v = Object.values(ex.directScores || {}).map(Number).filter(x => !isNaN(x));
            if (v.length) return { marks: +v.reduce((a, b) => a + b, 0).toFixed(2) };
        } catch (e) { }
        return {};
    }
    const WHY = {
        saved: (r) => [`<span class="oc-pill bg-emerald-600 text-white">💾 Result saved</span>`, `already saved (${esc(r.src)}) · nothing missing`, 'emerald'],
        online: () => ['<span class="oc-pill bg-sky-100 text-sky-700">💻 Online exam</span>', 'online paper · no OMR was printed', 'sky'],
        optwritten: () => ['<span class="oc-pill bg-indigo-100 text-indigo-700">📝 Optional paper · ✍️ written</span>', 'writes the optional paper (subjective) · no OMR · marks are typed in the Evaluator', 'indigo'],
        written: () => ['<span class="oc-pill bg-slate-100 text-slate-700">✍️ Written paper</span>', 'subjective paper · no OMR · marks are typed in the Evaluator', 'slate'],
        optional: () => ['<span class="oc-pill bg-indigo-100 text-indigo-700">📝 Optional paper</span>', 'ticked for the optional paper · sheet goes with that paper', 'indigo'],
        other: () => ['<span class="oc-pill bg-slate-100 text-slate-700">📄 Another paper</span>', "writes a paper whose sheets are not in this upload", 'slate'],
        nopaper: () => ['<span class="oc-pill bg-amber-100 text-amber-800">⚠️ No paper mapped</span>', 'no paper of this date for this section · check Exam Mapping', 'amber'],
        notprinted: () => ['<span class="oc-pill bg-amber-100 text-amber-800">⚠️ No OMR printed</span>', "left out of this room's OMR print · print one in Seating Plan if needed", 'amber']
    };

    // series the sheet is checked with: what the student bubbled, or what the checker chose by hand
    function serBadge(sh) {
        if (sh.seriesMissing) return ` <span class="oc-pill bg-rose-600 text-white">Series ?</span>`;
        if (!sh.series) return '';
        const how = sh.seriesSet ? (sh.savedAt && !sh.seriesRead ? '' : ' · by hand') : sh.seriesStatus === 'faint' ? ' · light' : '';
        return ` <span class="oc-pill ${how ? 'bg-amber-500' : 'bg-indigo-600'} text-white">Series ${esc(sh.series)}${how}</span>`;
    }
    function renderRoom() {
        const room = curRoom(), R = OC.byRoom[room.id];
        document.getElementById('oc-crumb').innerHTML = room.direct ? '' : `› <b class="text-white">${esc(room.roomName)}</b>`;
        const c = roomCounts(room);
        const sheetOf = {}; R.sheets.forEach(s => { if (s.stuId) (sheetOf[s.stuId] = sheetOf[s.stuId] || []).push(s); });
        // direct upload: only the rooms that sheets came from are checked for missing sheets
        const upRooms = new Set(room.direct ? room.students.filter(s => sheetOf[s.id]).map(s => s._roomId) : [room.id]);
        const inScope = (s) => !room.direct || upRooms.has(s._roomId);
        const issues = [];
        // present students who write ANOTHER paper on this date (e.g. a full optional paper): their sheets are not in
        // this upload, so they are not "missing" here (checked with the same rule as marking: groupFor)
        const otherPaper = otherPaperOf(room, R, room.students.filter(s => inScope(s) && attOf(s) === 'P' && !sheetOf[s.id]));
        const presentNoSheet = room.students.filter(s => inScope(s) && attOf(s) === 'P' && !sheetOf[s.id] && !otherPaper.has(s.id));
        const why = (k) => room.students.filter(s => inScope(s) && attOf(s) === 'P' && !sheetOf[s.id] && (otherPaper.get(s.id) || {}).kind === k);
        const absentWithSheet = room.students.filter(s => attOf(s) === 'A' && sheetOf[s.id]);
        const nmWithSheet = room.students.filter(s => attOf(s) === 'NM' && sheetOf[s.id]);
        const unassigned = R.sheets.filter(s => !s.stuId);
        const dup = room.students.filter(s => (sheetOf[s.id] || []).length > 1);
        const doubtSheets = R.sheets.filter(s => s.stuId && s.doubts.length);
        const nDoubts = doubtSheets.reduce((a, s) => a + s.doubts.length, 0);
        if (R.sheets.length) {
            if (presentNoSheet.length) issues.push(['rose', `${presentNoSheet.length} present but no sheet uploaded${room.direct ? ' (in the rooms uploaded)' : ''}`, presentNoSheet.map(s => `${s.rollNo} ${s.name}${room.direct ? ' · ' + s._roomName : ''}`)]);
            const who = (l) => l.map(s => `${s.rollNo} ${s.name}${room.direct ? ' · ' + s._roomName : ''}`);
            [['notprinted', 'amber', 'present but no OMR was printed for them (left out of the room print)'], ['nopaper', 'amber', 'present but no paper of this date is mapped for their section'],
             ['online', 'sky', 'present with an online exam: no OMR sheet'], ['optional', 'slate', 'write the optional paper: their sheets come with that paper'],
             ['other', 'slate', "write another paper: its sheets are not in this upload"], ['saved', 'emerald', 'already have a saved result (Excel / manual / earlier OMR)']]
                .forEach(([k, col, txt]) => { const l = why(k); if (l.length) issues.push([col, `${l.length} ${txt}`, who(l)]); });
            if (absentWithSheet.length) issues.push(['rose', `${absentWithSheet.length} marked absent but a sheet was found`, absentWithSheet.map(s => `${s.rollNo} ${s.name}`)]);
            if (nmWithSheet.length) issues.push(['amber', `${nmWithSheet.length} sheet(s) for students with no attendance marked`, nmWithSheet.map(s => `${s.rollNo} ${s.name}`)]);
            if (unassigned.length) issues.push(['rose', `${unassigned.length} sheet(s) not matched to a student ${room.direct ? 'seated on this date' : 'of this room'}`, unassigned.map(s => `${s.label}: ${s.error || (s.notes || []).join(', ') || 'no match'}`)]);
            if (dup.length) issues.push(['rose', `${dup.length} student(s) with more than one sheet`, dup.map(s => `${s.rollNo} ${s.name}`)]);
            const oldQ = R.sheets.filter(s => s.oldQr), oldBad = oldQ.filter(s => (s.layoutMiss || []).length);
            if (oldQ.length) issues.push([oldBad.length ? 'rose' : 'slate', `${oldQ.length} sheet(s) printed before the answer key was corrected (old QR): ${oldQ.length - oldBad.length} match the corrected key${oldBad.length ? `, ${oldBad.length} differ — check them in Review` : ' — nothing to check'}`,
                oldQ.map(s => `${s.label}: ${(s.layoutMiss || []).length ? 'differs at Q' + s.layoutMiss.slice(0, 10).join(', Q') : 'matches'}`)]);
            // SERIES CROSS-CHECK (Dec 2026): marks always use the series the student FILLED on the sheet. The seating plan's
            // series (what the room's papers and answer-key chits were printed with) is shown beside it: only the students
            // listed here need their question paper looked at, not every sheet.
            const seatMap = OC.seatSeries && OC.seatSeries._key === OC.date + '|' + activeCenter ? OC.seatSeries : null;
            if (!seatMap && !OC._seatLoading) { OC._seatLoading = true; seatSeriesOf('_').finally(() => { OC._seatLoading = false; if (curRoom()) renderRoom(); }); }
            if (seatMap) {
                const serDiff = R.sheets.filter(x => x.stuId && x.series && seatMap[x.stuId] && SER(seatMap[x.stuId]) !== SER(x.series));
                const stuOf = (id) => room.students.find(y => y.id === id) || {};
                if (serDiff.length) issues.push(['rose', `${serDiff.length} sheet(s): series filled on the sheet is NOT the series the seating plan gave (marks use the filled series) · look at only these students' question papers`,
                    serDiff.map(x => { const y = stuOf(x.stuId); return `${y.rollNo || ''} ${y.name || x.label}${room.direct ? ' · ' + (y._roomName || '') : ''}: filled ${SER(x.series)} · seating plan ${SER(seatMap[x.stuId])}`; })]);
                else if (R.sheets.some(x => x.stuId && x.series && seatMap[x.stuId])) R._serOk = true;
            }
            if (doubtSheets.length) issues.push(['amber', `${nDoubts} doubtful answer(s) on ${doubtSheets.length} sheet(s) to review`, doubtSheets.map(s => `${s.label}: ${s.doubts.length} doubt(s)`)]);
            const pIn = room.students.filter(s => inScope(s) && attOf(s) === 'P').length;
            const roomNames = [...new Set(room.students.filter(s => inScope(s)).map(s => s._roomName))].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
            if (!issues.length) issues.push(['emerald', room.direct ? `All clear: ${R.sheets.length} sheet(s) for the ${pIn} present student(s) of ${roomNames.length === 1 ? 'room ' + roomNames[0] : roomNames.length + ' rooms'} uploaded` : `All clear: ${R.sheets.length} sheets match the ${c.P} present students`, room.direct ? roomNames.map(String) : []]);
            if (room.direct) {
                const other = {}; room.students.forEach(s => { if (!inScope(s) && attOf(s) === 'P') other[s._roomName] = (other[s._roomName] || 0) + 1; });
                const ks = Object.keys(other).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
                if (ks.length) issues.push(['slate', `${c.P - pIn} present student(s) in ${ks.length} other room(s): sheets not uploaded yet`, ks.map(k => `${k}: ${other[k]} present`)]);
            }
        }
        if (R._serOk) { issues.push(['emerald', 'Series check: every sheet\'s filled series matches the seating plan', []]); R._serOk = false; }
        if (R.failed.length) issues.unshift(['rose', `${R.failed.length} page(s) could not be read — press Retry`, R.failed.map(f => `${f.label}: ${f.why || ''}`)]);
        const issueHtml = issues.map(([col, t, list]) => `<details class="mb-2 bg-${col}-50 border border-${col}-200 rounded-xl"><summary class="cursor-pointer p-2.5 text-xs font-black text-${col}-800">${esc(t)}</summary>${list.length ? `<div class="px-3 pb-2 text-[11px] font-bold text-slate-700">${list.map(esc).join('<br>')}</div>` : ''}</details>`).join('');
        const secs = {};
        room.students.forEach(s => { const k = classLabel(s); const o = secs[k] || (secs[k] = { n: 0, p: 0, sh: 0 }); o.n++; if (attOf(s) === 'P') o.p++; if (sheetOf[s.id]) o.sh++; });
        if (room.direct) {      // summary per room instead of per class
            Object.keys(secs).forEach(k => delete secs[k]);
            room.students.forEach(s => { const k = s._roomName; const o = secs[k] || (secs[k] = { n: 0, p: 0, sh: 0 }); o.n++; if (attOf(s) === 'P') o.p++; if (sheetOf[s.id]) o.sh++; });
        }
        const secHtml = Object.keys(secs).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(k => `<span class="inline-block bg-white border border-slate-200 rounded-lg px-2 py-1 mr-1 mb-1 text-[11px] font-bold">${esc(k)}: <b>${secs[k].sh}</b> sheets / ${secs[k].p} present / ${secs[k].n} seated</span>`).join('');
        const attBadge = (s) => ({ P: '<span class="oc-pill bg-emerald-100 text-emerald-700">P</span>', A: '<span class="oc-pill bg-rose-100 text-rose-700">A</span>', NM: '<span class="oc-pill bg-amber-100 text-amber-700">—</span>' })[attOf(s)];
        const needsLook = (s) => { const l = sheetOf[s.id] || []; return (l.length && (l.some(x => !x.savedAt) || l.length > 1)) || (attOf(s) === 'A' && l.length); };
        const isMissing = (s) => attOf(s) === 'P' && !(sheetOf[s.id] || []).length && !otherPaper.has(s.id);
        const dShow = OC.dShow || 'review';
        const rows = room.students.filter(s => inScope(s) && (!room.direct || R.sheets.length) && (!room.direct || dShow === 'all' || (dShow === 'missing' ? isMissing(s) : needsLook(s)))).map(s => {
            const list = sheetOf[s.id] || [];
            const sh = list[0];
            let sheetCell = '<span class="text-slate-300 font-bold">no sheet</span>', doubts = '', mark = '', btn = '', detail = '';
            if (!sh && otherPaper.has(s.id)) {
                const r = otherPaper.get(s.id), w = WHY[r.kind](r);
                sheetCell = `${w[0]}<div class="text-[10px] text-slate-400 font-bold">${w[1]}</div>`;
                if (r.kind === 'saved' && r.marks != null) mark = `<b>${r.marks}</b>${r.max ? `<span class="text-slate-400"> / ${r.max}</span>` : ''}`;
            } else if (sh && sh.earlier) {
                sheetCell = '<span class="oc-pill bg-emerald-600 text-white">💾 saved</span><div class="text-[10px] text-slate-400 font-bold">in an earlier upload · 📂 Saved results shows it</div>';
            } else if (sh) {
                const sc = sheetScore(sh);
                sheetCell = `${sh.savedAt ? '<span class="oc-pill bg-emerald-600 text-white">💾 saved</span>' : '<span class="text-emerald-700 font-black">✔ read</span>'}${serBadge(sh)}${sh.oldQr && !(sh.layoutMiss || []).length ? ' <span class="oc-pill bg-slate-200 text-slate-600" title="This sheet was printed before the answer key was corrected. The printed sheet matches the corrected key question by question, so it is checked with the corrected key.">old QR · checked with the corrected key</span>' : ''}${list.length > 1 ? ' <span class="text-rose-600 font-black">×' + list.length + '</span>' : ''}${(sh.notes || []).length ? `<div class="text-[10px] text-rose-600 font-bold">${esc(sh.notes.join('; '))}</div>` : ''}${sh.matchedByRoll ? '<div class="text-[10px] text-amber-600 font-bold">matched by roll bubbles (QR unreadable)</div>' : ''}`;
                doubts = sh.doubts.length ? `<span class="oc-pill bg-amber-100 text-amber-800">${sh.doubts.length}</span>` : '<span class="text-slate-300">0</span>';
                mark = sc ? `<b>${sh.doubts.length ? '≈' : ''}${+sc.obt.toFixed(2)}</b><span class="text-slate-400"> / ${sc.max}</span>` : '<span class="text-slate-300">key?</span>';
                btn = list.length > 1
                    ? list.map((x, i) => `<button onclick="ocReview('${x.id}')" title="${esc(x.label)}" class="oc-btn ${i ? 'bg-rose-600 hover:bg-rose-500' : 'bg-slate-800 hover:bg-indigo-600'} text-white !py-1 !px-2.5 mb-1">Sheet ${i + 1}</button>`).join(' ')
                    : `<button onclick="ocReview('${sh.id}')" class="oc-btn bg-slate-800 hover:bg-indigo-600 text-white !py-1 !px-2.5">Review</button>`;
                if (sc) detail = `<tr class="bg-slate-50/70 border-b border-slate-100"><td></td><td colspan="8" class="px-2 pb-2">${statsTable(sc)}</td></tr>`;
            }
            const warn = (attOf(s) === 'P' && !sh && R.sheets.length && !otherPaper.has(s.id)) || (attOf(s) === 'A' && sh);
            const soft = !sh && otherPaper.has(s.id) && ['nopaper', 'notprinted'].includes(otherPaper.get(s.id).kind);
            return `<tr class="border-b border-slate-100 ${warn ? 'bg-rose-50' : soft ? 'bg-amber-50' : ''}"><td class="p-2 text-slate-500 font-bold">${room.direct ? `<b class="text-slate-700">${esc(s._roomName)}</b> ` : ''}${esc(String(s.seatId).replace(/^.*-(R\d+-S\d+)$/, '$1'))}</td><td class="p-2 font-mono">${esc(s.rollNo)}</td><td class="p-2 font-bold">${esc(s.name)}</td><td class="p-2">${esc(classLabel(s))}</td><td class="p-2 text-center">${attBadge(s)}</td><td class="p-2">${sheetCell}</td><td class="p-2 text-center">${doubts}</td><td class="p-2 text-right whitespace-nowrap">${mark}</td><td class="p-2 text-right">${btn}</td></tr>${OC.showStats ? detail : ''}`;
        }).join('');
        const extra = unassigned.map(sh => `<tr class="border-b bg-amber-50"><td class="p-2" colspan="5"><b>${esc(sh.label)}</b><div class="text-[10px] text-rose-600 font-bold">${esc(sh.error || (sh.notes || []).join('; ') || 'Not matched')}</div></td><td class="p-2 text-amber-700 font-black">${sh.other ? 'other room' : 'unmatched'}</td><td class="p-2 text-center">${sh.doubts.length || ''}</td><td></td><td class="p-2 text-right whitespace-nowrap">${sh.keyId || sh.img ? `<button onclick="ocReview('${sh.id}')" class="oc-btn bg-amber-600 text-white !py-1 !px-2.5">Assign</button>` : ''} <button onclick="ocRemoveSheet('${sh.id}')" class="oc-btn bg-rose-100 text-rose-700 !py-1 !px-2">✕</button></td></tr>`).join('');
        const st = OC.assign.status[room.id];
        const matched = R.sheets.filter(s => s.stuId).length;
        document.getElementById('oc-body').innerHTML = `
          <div class="flex flex-wrap items-center gap-2 mb-3" id="oc-room-actions">
            ${room.direct ? `<div class="text-sm font-black text-slate-900 mr-2">⚡ Direct upload · ${esc(prettyDate(OC.date))}</div>` : `<button onclick="ocBack()" class="oc-btn bg-white border border-slate-200 text-slate-700">← Rooms</button>
            <div class="text-sm font-black text-slate-900 mr-2">${esc(room.roomName)}</div>`}
            <span class="text-xs font-black">Seated ${c.seated} · <span class="text-emerald-700">Present ${c.P}</span> · <span class="text-rose-600">Absent ${c.A}</span>${c.NM ? ` · <span class="text-amber-600">Not marked ${c.NM}</span>` : ''} · Sheets <b>${R.sheets.length}</b></span>
            <span class="ml-auto"></span>
            ${canEdit() ? `<label class="oc-btn bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer">⬆ Upload sheets (PDF / JPG)<input type="file" accept="application/pdf,image/*" multiple class="hidden" onchange="ocUpload(this)"></label>` : ''}
            ${R.failed.length ? `<button onclick="ocRetryFailed()" class="oc-btn bg-rose-600 text-white">↻ Retry ${R.failed.length} failed</button>` : ''}
            ${room.direct && canEdit() && OC.mode === 'admin' ? `<label class="oc-btn bg-white border border-slate-200 text-slate-700 cursor-pointer" title="On: a sheet with a clear QR / roll, a present student, no doubtful answer and no earlier result is saved as soon as it is read. Off: every sheet waits for you in To review; Save all results saves them."><input type="checkbox" class="mr-1 align-middle" ${autoSaveOn() ? 'checked' : ''} onchange="ocSetAutoSave(this.checked)">⚡ Save sure sheets automatically</label>` : ''}
            <button onclick="ocLoadSaved()" class="oc-btn bg-white border border-slate-200 text-slate-700" title="Show the results already saved for this room">📂 Saved results</button>
            ${!room.direct && OC.mode === 'admin' && st && st.state === 'saved' ? `<button onclick="ocDeleteRoomResults()" class="oc-btn bg-rose-50 border border-rose-200 text-rose-700" title="Delete every saved result of this room for this date">🗑 Delete room results</button>` : ''}
            ${R.sheets.length ? `<button onclick="OMRCheck.showStats=!OMRCheck.showStats;ocRender()" class="oc-btn bg-white border border-slate-200 text-slate-700">${OC.showStats ? '▾ Hide' : '▸ Show'} subject-wise</button>` : ''}
            ${canEdit() && R.sheets.length ? `<button onclick="ocClearRoom()" class="oc-btn bg-rose-50 border border-rose-200 text-rose-700">Clear</button>` : ''}
            ${canEdit() && matched ? `<button onclick="ocSaveOpen()" class="oc-btn bg-indigo-600 hover:bg-indigo-500 text-white shadow">💾 Save ${room.direct ? 'all' : 'room'} results</button>` : ''}
          </div>
          ${st && st.state === 'saved' ? `<div class="mb-2 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">🟢 Saved by ${esc(st.by)} · ${esc(timeOf(st.at))} · ${st.saved || 0} result(s). Uploading again and saving replaces those results.</div>` : ''}
          ${R.lastRun ? `<div class="mb-2 text-[11px] font-bold text-indigo-700">✓ ${esc(R.lastRun)}</div>` : ''}
          ${room.direct ? directPanel(room, R, sheetOf) : ''}
          <div id="oc-progress" class="mb-2"></div>
          ${issueHtml}
          ${room.direct ? '' : `<div class="mb-2">${secHtml}</div>`}
          ${room.direct && !R.sheets.length ? '' : `<div class="oc-card overflow-x-auto"><table class="oc-t w-full text-xs"><thead class="text-[10px] uppercase tracking-widest text-slate-500"><tr>
            <th class="p-2 text-left">${room.direct ? 'Room · Seat' : 'Seat'}</th><th class="p-2 text-left">Roll</th><th class="p-2 text-left">Name</th><th class="p-2 text-left">Class</th><th class="p-2">Att.</th><th class="p-2 text-left">Sheet</th><th class="p-2">Doubts</th><th class="p-2 text-right">Marks</th><th></th></tr></thead>
            <tbody>${rows}${extra}${!rows && !extra && room.direct ? `<tr><td colspan="8" class="p-6 text-center text-xs font-black text-slate-500">${(OC.dShow || 'review') === 'missing' ? 'No present student of the uploaded room(s) is without a sheet.' : 'Nothing to review.'} ${R.sheets.some(x => x.savedAt) ? `<button onclick="ocDShow('all')" class="ml-1 underline text-indigo-700">Show all ${R.sheets.filter(x => x.savedAt).length} saved sheet(s)</button>` : ''}</td></tr>` : ''}</tbody></table></div>`}
          ${room.direct ? '' : `<p class="text-[11px] text-slate-500 mt-3 font-bold">≈ marks change once doubts are fixed. Saved results go to the evaluator; a picture of each sheet is kept ${KEEP_DAYS} days.</p>`}`;
    }
    window.ocRender = () => renderRoom();
    window.ocDShow = (v) => { OC.dShow = v; renderRoom(); };
    // undo one uploaded file: delete the results it saved automatically (and their pictures), forget the file
    // admin: delete every saved result of this room for this date (OMR checked in the room or by direct upload),
    // with their sheet pictures; the room is "not started" again and its pages can be uploaded and read again
    window.ocDeleteRoomResults = async function () {
        const room = curRoom(); if (!room || room.direct || OC.mode !== 'admin') return;
        const rid = `${activeCenter}_${OC.date}_${room.id}`;
        let snap;
        try { snap = await db.collection('omr_submissions').where('omrRoomId', '==', rid).get(); } catch (e) { return alert('Could not read the saved results: ' + e.message); }
        if (snap.empty) return alert(`No saved results for ${room.roomName} on this date.`);
        const edited = snap.docs.filter(d => { const x = d.data(); return (x.editLog && x.editLog.length) || x.marksOverride; }).length;
        const typed = prompt(`DELETE all ${snap.size} saved result(s) of ${room.roomName} (${prettyDate(OC.date)})?${edited ? `\n\n${edited} of them were changed by hand — they are deleted too.` : ''}\n\nTheir sheet pictures are deleted. This cannot be undone. The sheets can be uploaded again afterwards.\n\nType DELETE to confirm:`);
        if (typed === null) return;
        if (String(typed).trim().toUpperCase() !== 'DELETE') return alert('Not deleted (DELETE was not typed).');
        try {
            const ids = new Set(snap.docs.map(d => d.data().studentId).filter(Boolean));
            for (let i = 0; i < snap.docs.length; i += 400) { const b = db.batch(); snap.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
            snap.docs.forEach(d => { const p = d.data().scanPath; if (p) { try { firebase.storage().ref(p).delete().catch(() => {}); } catch (e) { } } });
            await getCollection('omr_checkers').doc(OC.date).set({ status: { [room.id]: firebase.firestore.FieldValue.delete() } }, { merge: true }).catch(() => {});
            delete OC.assign.status[room.id];
            // direct upload files: those pages are "not read" again, so choosing the same PDF reads them again
            await loadInbox();
            for (const [fid, f] of Object.entries(OC.inbox || {})) {
                const pages = Object.keys(f.sv || {}).filter(pg => ids.has(f.sv[pg]));
                if (!pages.length) continue;
                pages.forEach(pg => { delete f.sv[pg]; if (f.st) delete f.st[pg]; });
                const FP = firebase.firestore.FieldPath, DEL = firebase.firestore.FieldValue.delete(), args = [];
                pages.forEach(pg => { args.push(new FP('files', fid, 'sv', String(pg)), DEL, new FP('files', fid, 'st', String(pg)), DEL); });
                await getCollection('omr_inbox').doc(OC.date).update(...args).catch(e => console.warn('inbox pages not reset', e));
            }
            const R = OC.byRoom[room.id]; if (R) { R.sheets = []; R.failed = []; R.lastRun = ''; R.progressMarked = false; }
            const A = OC.byRoom.__ALL__; if (A) A.sheets = A.sheets.filter(x => !ids.has(x.stuId));
            alert(`🗑 Deleted ${snap.size} result(s) of ${room.roomName}.`);
            renderRoom();
        } catch (e) { alert('Delete stopped: ' + e.message + '\nPress the button again to finish.'); }
    };
    window.ocRemoveFile = async function (fid) {
        const f = (OC.inbox || {})[fid]; if (!f || OC.mode !== 'admin') return;
        const ids = new Set(Object.values(f.sv || {}).filter(Boolean));
        if (!confirm(`Remove "${f.name}"?\n\n${ids.size} result(s) saved from this file will be DELETED (and their sheet pictures). Results saved or changed by hand are kept.\nThe file can be uploaded again afterwards.`)) return;
        try {
            const snap = ids.size ? await db.collection('omr_submissions').where('examDate', '==', OC.date).where('center', '==', activeCenter).get() : { docs: [] };
            const del = snap.docs.filter(d => { const x = d.data(); return x.autoSaved && ids.has(x.studentId) && !(x.editLog && x.editLog.length) && !x.marksOverride; });
            const rooms = new Set();
            for (let i = 0; i < del.length; i += 400) { const b = db.batch(); del.slice(i, i + 400).forEach(d => { b.delete(d.ref); rooms.add(d.data().omrRoomId); }); await b.commit(); }
            del.forEach(d => { const p = d.data().scanPath; if (p) { try { firebase.storage().ref(p).delete().catch(() => {}); } catch (e) { } } });   // a picture that cannot be deleted never blocks this
            // room status: saved count again (or not started)
            for (const rid of rooms) {
                const roomId = String(rid).replace(`${activeCenter}_${OC.date}_`, '');
                const left = await db.collection('omr_submissions').where('omrRoomId', '==', rid).get();
                if (left.empty) { await getCollection('omr_checkers').doc(OC.date).set({ status: { [roomId]: firebase.firestore.FieldValue.delete() } }, { merge: true }).catch(() => {}); delete OC.assign.status[roomId]; }
                else await setStatus(roomId, { ...(OC.assign.status[roomId] || {}), saved: left.size, at: Date.now() });
            }
            await getCollection('omr_inbox').doc(OC.date).set({ files: { [fid]: firebase.firestore.FieldValue.delete() } }, { merge: true });
            delete OC.inbox[fid];
            const R = OC.byRoom.__ALL__;
            if (R) R.sheets = R.sheets.filter(x => x.fid !== fid && !(x.earlier && ids.has(x.stuId)));
            alert(`✅ Removed. ${del.length} saved result(s) deleted.${ids.size - del.length ? `\n${ids.size - del.length} kept (changed by hand or already gone).` : ''}`);
            renderRoom();
        } catch (e) { alert('Could not remove: ' + e.message); }
    };
    window.ocDPanel = (v) => { OC.dPanel = OC.dPanel === v ? null : v; renderRoom(); };    // rooms / files list only when asked for
    // direct upload: files read so far (resume) + running count against the present students
    function directPanel(room, R, sheetOf) {
        const files = Object.entries(OC.inbox || {}).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
        const fileRows = files.map(([fid, f]) => {
            const v = Object.values(f.st || {}), nS = v.filter(x => x === 's').length, nR = v.filter(x => x === 'r').length, nF = v.filter(x => x === 'f').length, left = (f.pages || 0) - v.length;
            const done = left <= 0 && !nF;
            return `<tr class="border-t border-slate-100"><td class="p-2 font-bold">${esc(f.name)}</td><td class="p-2 text-center">${v.length} / ${f.pages || '?'}</td><td class="p-2 text-center text-emerald-700 font-black">${nS}</td><td class="p-2 text-center ${nR ? 'text-amber-700 font-black' : 'text-slate-300'}">${nR}</td>
              <td class="p-2 text-[11px] font-bold ${done ? 'text-emerald-700' : 'text-rose-600'}">${done ? '✓ finished' : `${left > 0 ? left + ' page(s) not read' : ''}${nF ? ' · ' + nF + ' failed' : ''} — choose this file again to continue`}</td><td class="p-2 text-[10px] text-slate-400">${esc(f.by || '')} · ${esc(timeOf(f.at))}</td>
              <td class="p-2 text-right">${OC.mode === 'admin' ? `<button onclick="ocRemoveFile('${fid}')" class="px-2 py-1 rounded-md bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-black" title="Delete the results this file saved, and forget the file">🗑 Remove</button>` : ''}</td></tr>`;
        }).join('');
        const present = room.students.filter(s => attOf(s) === 'P').length;
        const upRooms = new Set(room.students.filter(s => (sheetOf[s.id] || []).length).map(s => s._roomId));
        const missing = room.students.filter(s => upRooms.has(s._roomId) && attOf(s) === 'P' && !(sheetOf[s.id] || []).length).length;
        const savedStu = room.students.filter(s => (sheetOf[s.id] || []).some(x => x.savedAt)).length;
        const toReview = R.sheets.filter(x => !x.savedAt).length;
        const byRoom = {};
        room.students.forEach(s => { const o = byRoom[s._roomName] || (byRoom[s._roomName] = { p: 0, done: 0, miss: [] }); if (attOf(s) === 'P') { o.p++; if ((sheetOf[s.id] || []).length) o.done++; else o.miss.push(digits(s.rollNo)); } });
        const roomChips = Object.keys(byRoom).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(k => { const o = byRoom[k], ok = o.done >= o.p; return `<span class="inline-block mr-1 mb-1 px-2 py-1 rounded-lg border text-[11px] font-bold ${ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-white border-slate-200 text-slate-700'}" title="${ok ? '' : 'Missing: ' + esc(o.miss.join(', '))}">${esc(k)}: <b>${o.done}</b> / ${o.p}</span>`; }).join('');
        const unfinished = files.filter(([, f]) => (f.pages || 0) > Object.values(f.st || {}).filter(x => x !== 'f').length).length;
        const tab = (k, label) => `<button onclick="ocDPanel('${k}')" class="px-2.5 py-1 rounded-md text-[11px] font-black ${OC.dPanel === k ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">${label}</button>`;
        return `<div class="oc-card p-3 mb-3">
            <div class="flex flex-wrap items-center gap-2 text-sm font-black">
              <span class="text-slate-800">${savedStu} / ${present} done</span>
              ${toReview ? `<span class="text-amber-700">· ⚠ ${toReview} to review</span>` : ''}
              ${unfinished ? `<span class="text-rose-600 text-xs">· ${unfinished} file(s) not finished</span>` : ''}
              <span class="ml-auto flex gap-1">${tab('rooms', '🏫 Rooms')}${files.length ? tab('files', `📄 Files ${files.length}`) : ''}
                ${R.sheets.length ? `<span class="flex bg-slate-100 rounded-lg p-0.5 text-[11px] ml-1">${[['review', `To review ${toReview}`], ['missing', `Missing ${missing}`], ['all', 'All']].map(([k, l]) => `<button onclick="ocDShow('${k}')" class="px-2.5 py-1 rounded-md ${(OC.dShow || 'review') === k ? 'bg-white shadow text-slate-900' : 'text-slate-500'}">${l}</button>`).join('')}</span>` : ''}</span>
            </div>
            ${OC.dPanel === 'rooms' ? `<div class="mt-2">${roomChips}</div>` : ''}
            ${OC.dPanel === 'files' && files.length ? `<div class="overflow-x-auto mt-2"><table class="w-full text-xs"><thead class="text-[10px] uppercase text-slate-400"><tr><th class="p-2 text-left">File</th><th class="p-2">Pages read</th><th class="p-2">Saved</th><th class="p-2">Review</th><th class="p-2 text-left">State</th><th></th></tr></thead><tbody>${fileRows}</tbody></table></div>` : ''}
          </div>`;
    }
    // subject | attempted | correct | wrong | marks  + total
    function statsTable(sc) {
        const subs = Object.keys(sc.subjects);
        const t = subs.reduce((a, k) => { const s = sc.subjects[k]; a.att += s.attempted; a.c += s.correct; a.w += s.wrong; return a; }, { att: 0, c: 0, w: 0 });
        return `<table class="text-[11px] w-full max-w-xl border border-slate-200 rounded-lg overflow-hidden bg-white"><thead class="bg-slate-100 text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1 text-left">Subject</th><th class="px-2 py-1">Attempted</th><th class="px-2 py-1">Correct</th><th class="px-2 py-1">Wrong</th><th class="px-2 py-1 text-right">Marks</th></tr></thead><tbody>
          ${subs.map(k => { const s = sc.subjects[k]; return `<tr class="border-t border-slate-100"><td class="px-2 py-1 font-black">${esc(k)}</td><td class="px-2 py-1 text-center">${s.attempted}</td><td class="px-2 py-1 text-center text-emerald-700 font-bold">${s.correct}</td><td class="px-2 py-1 text-center text-rose-600 font-bold">${s.wrong}</td><td class="px-2 py-1 text-right font-black">${+s.obt.toFixed(2)} / ${s.max}</td></tr>`; }).join('')}
          <tr class="border-t-2 border-slate-300 bg-indigo-50/50 font-black"><td class="px-2 py-1">TOTAL</td><td class="px-2 py-1 text-center">${t.att}</td><td class="px-2 py-1 text-center text-emerald-700">${t.c}</td><td class="px-2 py-1 text-center text-rose-600">${t.w}</td><td class="px-2 py-1 text-right">${+sc.obt.toFixed(2)} / ${sc.max}</td></tr></tbody></table>`;
    }
    window.ocBack = function () { OC.roomId = null; showView(); };
    window.ocClearRoom = function () { if (!confirm(curRoom().direct ? 'Clear this screen only?\n\nResults already saved stay saved. To delete what a file saved, use 📄 Files → 🗑 Remove.' : 'Remove all sheets read for this room from this screen? (Saved results stay saved.)')) return; OC.byRoom[OC.roomId] = { sheets: [], failed: [], progressMarked: OC.byRoom[OC.roomId].progressMarked }; renderRoom(); };
    window.ocRemoveSheet = function (id) { const R = OC.byRoom[OC.roomId]; R.sheets = R.sheets.filter(s => s.id !== id); match(curRoom()); renderRoom(); resolveAmbiguous(curRoom()).then(renderRoom); };

    // ---------------- review one sheet ----------------
    window.ocReview = async function (id) {
        const room = curRoom(), R = OC.byRoom[room.id], sh = R.sheets.find(s => s.id === id); if (!sh) return;
        if (!sh.img && sh.scanPath) { try { sh.img = await firebase.storage().ref(sh.scanPath).getDownloadURL(); } catch (e) { sh.imgMissing = true; } }
        const key = OC.keys[sh.keyId] !== undefined ? OC.keys[sh.keyId] : await getKey(sh.keyId);
        const k0 = sh.keyId ? await getKey(baseKeyId(sh.keyId)) : null;
        const serHave = await seriesOfPaper(k0 && (k0.paperGroupIds || [])[0]);
        // a paper with more than one series and no series on this sheet yet: nothing is shown as chosen (A was shown
        // selected, so choosing A did nothing)
        const noSerYet = sh.seriesMissing || (serHave.length > 1 && !sh.series && !sh.seriesSet);
        const serRow = serHave.length > 1 || sh.series ? `<div class="mb-2 flex items-center gap-2 text-xs font-bold bg-indigo-50 border border-indigo-200 rounded p-2"><span class="text-indigo-800 font-black uppercase text-[10px]">Series</span>
            <select ${!canEdit() ? 'disabled' : ''} onchange="ocSetSeries('${sh.id}', this.value)" class="border rounded px-2 py-1 font-black ${sh.seriesMissing ? 'border-rose-500 bg-rose-50' : ''}">${noSerYet ? '<option value="" selected>— choose —</option>' : ''}${['A', 'B', 'C', 'D'].map(x => `<option value="${x}" ${!noSerYet && SER(sh.series) === x ? 'selected' : ''}>${x}${serHave.includes(x) ? '' : ' (no key)'}</option>`).join('')}</select>
            <span class="text-[10px] text-slate-500">${sh.seriesSet ? 'chosen by hand' : sh.seriesStatus === 'ok' ? 'read from the series box' : '<b class="text-rose-700">series not filled — choose it from the student\'s question paper</b>'} · marks use this series' answer key</span></div>` : '';
        const labels = key && key.omr && key.omr.mcqLabels === '1234' ? ['1', '2', '3', '4'] : ['A', 'B', 'C', 'D'];
        const numSet = new Set(((key && key.omr && key.omr.numericQuestions) || []).map(Number));
        const stu = room.students.find(s => s.id === sh.stuId);
        // the same student got more than one sheet (a mis-bubbled roll with no QR read, etc.): list them all so each can be opened and re-assigned
        const sameStu = sh.stuId ? R.sheets.filter(x => x.stuId === sh.stuId) : [];
        // the stored "more than one sheet" note can be stale after a re-assign: the live box above replaces it
        const notesNow = (sh.warnings || []).concat((sh.notes || []).filter(n => n !== 'Same student has more than one sheet'));
        const dupBox = sameStu.length > 1 ? `<div class="mb-2 text-[11px] font-bold text-rose-800 bg-rose-50 border border-rose-200 rounded p-2">
            ${sameStu.length} sheets are under ${esc(stu ? stu.rollNo + ' · ' + stu.name : 'this student')}. Open each one, read the name and seat printed at its top, and give the wrong one to its student with "Re-assign it" below.
            <div class="flex flex-wrap gap-1 mt-1.5">${sameStu.map((x, i) => x.id === sh.id
                ? `<span class="px-2 py-1 rounded bg-slate-800 text-white">Sheet ${i + 1} · ${esc(x.label)} (open now)</span>`
                : `<button onclick="document.getElementById('oc-review').remove(); ocReview('${x.id}')" class="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white">Open sheet ${i + 1} · ${esc(x.label)}</button>`).join('')}</div></div>` : '';
        const taken = new Set(R.sheets.filter(s => s.stuId && s.id !== sh.id).map(s => s.stuId));
        const opts = room.students.map(s => `<option value="${esc(s.id)}" ${s.id === sh.stuId ? 'selected' : ''}>${esc(s.rollNo)} · ${esc(s.name)} · ${esc(classLabel(s))}${taken.has(s.id) ? ' (has a sheet)' : ''}${attOf(s) === 'A' ? ' (absent)' : ''}</option>`).join('');
        const sheetByStu = {}; R.sheets.forEach(x => { if (x.stuId && !sheetByStu[x.stuId]) sheetByStu[x.stuId] = x; });
        const navOpts = (sh.stuId ? '' : `<option value="" selected>— this sheet (not matched) —</option>`) + room.students.map(st => `<option value="${esc(st.id)}" ${st.id === sh.stuId ? 'selected' : ''}>${esc(st.rollNo)} · ${esc(st.name)} · ${esc(classLabel(st))}${sheetByStu[st.id] ? '' : '  — no sheet'}</option>`).join('');
        const doubtRows = sh.doubts.map(d => {
            const why = { multi: 'more than one mark', faint: 'very light mark', gap: 'digits with a gap', blank: 'blank', written: '🔴 WRITTEN IN THE BOXES, NOT BUBBLED — read the boxes and type it', oldqr: '🔴 printed sheet differs from the corrected answer key here — read the sheet and type the answer', design: '🔴 sheet printed for another series — this question is of another kind: read what the student marked' }[d.reason] || d.reason;
            // a question of a pattern key (one or more correct / decimal / matrix): typed, e.g. ACD · -1.25 · A:PQ,B:R
            const pt = ((key && key.omr && key.omr.types) || {})[d.q];
            const input = pt ? `<input id="ocd-${d.q}" data-pt="${esc(pt.t)}" value="${esc(d.suggestion)}" class="w-28 border rounded px-2 py-1 text-xs font-mono" placeholder="${{ MULTI: 'e.g. ACD', MATRIX: 'e.g. A:PQ,B:R', DEC: 'e.g. -1.25', INT: 'e.g. 25' }[pt.t] || 'blank'}"> <span class="text-[10px] text-slate-400">empty = blank</span>`
                : numSet.has(d.q) || d.type === 'NUM'
                ? `<input id="ocd-${d.q}" value="${esc(d.suggestion)}" class="w-20 border rounded px-2 py-1 text-xs font-mono" inputmode="numeric" placeholder="blank">`
                : labels.map(l => `<label class="mr-1.5 whitespace-nowrap"><input type="radio" name="ocd-${d.q}" value="${l}" ${d.suggestion === l ? 'checked' : ''}> ${l}</label>`).join('') + `<label class="whitespace-nowrap"><input type="radio" name="ocd-${d.q}" value="" ${!d.suggestion ? 'checked' : ''}> blank</label>`;
            // admin / exam editors: give marks straight away (e.g. a double mark counted as wrong, 0, or any value)
            const stq = key && (key.structure || []).find(x => d.q >= +x.start && d.q <= +x.end);
            const neg = stq && stq.wrongMarks !== undefined ? +stq.wrongMarks : -1;
            const marksBox = OC.mode === 'admin' ? `<div class="flex items-center gap-1 mt-1 text-[10px] font-bold text-slate-500">or marks:
                <button type="button" onclick="document.getElementById('ocdm-${d.q}').value='${neg}'" class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">${neg} wrong</button>
                <button type="button" onclick="document.getElementById('ocdm-${d.q}').value='0'" class="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200">0</button>
                <input id="ocdm-${d.q}" value="${esc(sh.overrides && sh.overrides[d.q] !== undefined ? sh.overrides[d.q] : '')}" placeholder="any" class="w-14 border rounded px-1 py-0.5 font-mono"></div>` : '';
            return `<tr class="border-b"><td class="p-1.5 font-black align-top">Q${d.q}</td><td class="p-1.5 text-amber-700 text-[11px] font-bold align-top">${esc(why)}${d.suggestion ? ` (looks like <b>${esc(d.suggestion)}</b>)` : ''}</td><td class="p-1.5 text-xs">${input}${marksBox}</td></tr>`;
        }).join('');
        const sc = sheetScore(sh);
        const ansList = key ? Array.from({ length: key.omr.total }, (_, i) => i + 1).map(q => { const a = sh.answers[q]; const ok = a !== undefined && String(a) === String((key.answers || {})[q]); return `<span class="inline-block w-[4.6rem] text-[10px] font-mono ${a === undefined ? 'text-slate-300' : ok ? 'text-emerald-700' : 'text-rose-600'}">${q}:${a === undefined ? '–' : esc(a)}</span>`; }).join('') : '';
        const ro = !canEdit();
        const m = document.createElement('div'); m.id = 'oc-review';
        m.className = 'fixed inset-0 bg-slate-900/80 z-[320] flex items-center justify-center p-0 sm:p-2';
        m.innerHTML = `<div class="bg-white w-full max-w-6xl h-full sm:h-[94vh] sm:rounded-2xl overflow-hidden flex flex-col">
          <div class="bg-slate-800 text-white px-4 py-2 flex items-center gap-2"><b class="text-sm">${esc(sh.label)}</b><span class="text-xs text-slate-300">${stu ? esc(stu.rollNo + ' · ' + stu.name) : 'not matched'}</span><button onclick="document.getElementById('oc-review').remove()" class="ml-auto bg-white/10 hover:bg-rose-600 px-3 py-1 rounded font-black">✕</button></div>
          <div class="flex-1 overflow-hidden flex flex-col md:flex-row">
            <div class="md:w-1/2 h-1/2 md:h-auto overflow-auto bg-slate-200 p-2">${sh.img ? `<img src="${sh.img}" class="w-full shadow cursor-zoom-in" title="Click to zoom" onclick="this.style.width = this.style.width ? '' : '220%'; this.style.maxWidth = 'none';">` : `<div class="p-10 text-center text-slate-500 font-bold">${sh.imgMissing ? 'Picture no longer kept (older than ' + KEEP_DAYS + ' days)' : 'No picture'}</div>`}
              <div class="text-[10px] font-bold text-slate-600 mt-1">Green rings = marks the reader saw. Orange = doubtful question. Click the picture to zoom.</div></div>
            <div class="md:w-1/2 overflow-auto p-3 text-slate-800">
              ${sh.error ? `<div class="mb-2 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded p-2">${esc(sh.error)}</div>` : ''}
              ${serRow}
              ${dupBox}
              ${notesNow.length ? `<div class="mb-2 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">${notesNow.map(esc).join('<br>')}</div>` : ''}
              <label class="block text-[10px] font-black uppercase text-slate-500">Show the sheet of</label>
              <div class="flex gap-1 mb-1">
                <button onclick="ocReviewStep('${sh.id}', -1)" class="px-2 rounded border bg-slate-50 font-black" title="Previous student">◀</button>
                <select id="oc-nav-stu" onchange="ocReviewGo(this.value)" class="flex-1 border rounded px-2 py-1.5 text-xs font-bold">${navOpts}</select>
                <button onclick="ocReviewStep('${sh.id}', 1)" class="px-2 rounded border bg-slate-50 font-black" title="Next student">▶</button>
              </div>
              <details class="mb-1 text-[11px]" ${sh.stuId ? '' : 'open'}><summary class="cursor-pointer font-black text-slate-500">${sh.stuId ? 'Wrong student on this sheet? Re-assign it' : 'This sheet is not matched — give it to a student'}</summary>
                <select id="oc-assign-stu" ${ro ? 'disabled' : ''} class="w-full border rounded px-2 py-1.5 text-xs font-bold mt-1"><option value="">— not matched —</option>${opts}</select>
                <div class="text-[10px] text-slate-400 mt-0.5">Then press Apply. The marks stay those of the paper printed on this sheet.</div></details>
              <div id="oc-paper-check" class="hidden mb-2 text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded p-2"></div>
              <div class="text-[11px] text-slate-500 mb-3">Bubbled roll: <b class="font-mono">${esc(sh.roll || (sh.rollStatus ? (sh.rollSuggestion ? sh.rollSuggestion + '? ' : '') + '(' + sh.rollStatus + ')' : '—'))}</b>${sh.qr ? ` · Printed (QR) roll: <b class="font-mono">${esc(sh.qr.roll)}</b>` : ' · QR not read'}</div>
              ${sh.keyId ? '' : `<div class="text-xs font-bold text-rose-700 mb-2">This sheet could not be read (no answer key matched).${sh.file ? ' Choose the student above and press Apply: the sheet is read again with that student\'s paper.' : ' Check it by hand.'}</div>`}
              ${sh.doubts.length ? `<div class="text-xs font-black uppercase text-amber-700 mb-1">Doubtful answers — look at the picture and choose</div><table class="w-full mb-3">${doubtRows}</table>` : (sh.keyId ? '<div class="text-xs font-bold text-emerald-700 mb-3">No doubtful answers.</div>' : '')}
              ${(sh.autoWrong || []).length ? `<div class="text-xs font-black uppercase text-rose-700 mb-1">Counted wrong automatically (negative marks)</div>
                <div class="mb-3 text-[11px] font-bold text-slate-600 flex flex-wrap gap-1.5">${sh.autoWrong.map(a => `<span class="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700">Q${a.q}: ${esc(AUTO_WRONG[a.reason] || a.reason)}${a.suggestion ? ` (looks like ${esc(a.suggestion)})` : ''}</span>`).join('')}</div>
                <div class="-mt-2 mb-3 text-[10px] font-bold text-slate-400">To change one, type the answer in the question-wise table below.</div>` : ''}
              ${key ? `<div class="text-xs font-black uppercase text-slate-700 mb-1 mt-1">Question-wise ${sh.doubts.length ? '<span class="normal-case font-bold text-amber-700">(doubts count as wrong until fixed above)</span>' : ''}</div><div id="oc-qtable"></div>` : ''}
              ${ro ? '' : `<button onclick="ocReviewSave('${sh.id}')" class="mt-3 w-full bg-indigo-600 hover:bg-indigo-500 text-white py-2.5 rounded-lg text-xs font-black uppercase">Apply</button>`}
            </div></div></div>`;
        document.body.appendChild(m);
        if (key && window.MinervaQ) {
            const resp = { ...sh.answers }; sh.doubts.forEach(d => { resp[d.q] = '?'; });
            OC._qt = { init: { ...resp }, api: MinervaQ.table(document.getElementById('oc-qtable'), { key, resp, overrides: sh.overrides || {}, canEditAnswers: !ro, canOverride: OC.mode === 'admin' }) };
        } else OC._qt = null;
        // the chosen student must write this sheet's paper (checked when the review opens and when the student changes)
        const check = async () => {
            const box = document.getElementById('oc-paper-check'); if (!box) return;
            const sel = document.getElementById('oc-assign-stu').value;
            const st = room.students.find(x => x.id === sel);
            if (!st || !key) { box.classList.add('hidden'); return; }
            const gid = await groupFor(key, st);
            if (gid) { box.classList.add('hidden'); return; }
            box.textContent = `⚠️ This sheet is printed for a different paper than ${st.name}'s (${classLabel(st)}). The marks above are for the sheet's paper; it will not be saved to ${st.name}. Choose the right student, or collect a new sheet.`;
            box.classList.remove('hidden');
        };
        document.getElementById('oc-assign-stu').addEventListener('change', check);
        check();
    };
    // show another student's sheet (picture + result) in the review window
    window.ocReviewGo = function (stuId) {
        const R = OC.byRoom[OC.roomId]; if (!R) return;
        const target = R.sheets.find(x => x.stuId === stuId);
        if (!target) { const st = curRoom().students.find(x => x.id === stuId); alert(`No sheet uploaded for ${st ? st.name : 'this student'}.`); return; }
        const w = document.getElementById('oc-review'); if (w) w.remove();
        ocReview(target.id);
    };
    window.ocReviewStep = function (fromId, dir) {
        const room = curRoom(), R = OC.byRoom[room.id];
        const order = room.students.flatMap(st => R.sheets.filter(x => x.stuId === st.id)).concat(R.sheets.filter(x => !x.stuId));
        const i = order.findIndex(x => x.id === fromId);
        const next = order[(i + dir + order.length) % order.length];
        if (!next || next.id === fromId) return;
        const w = document.getElementById('oc-review'); if (w) w.remove();
        ocReview(next.id);
    };
    // a sheet nobody could read (no QR, roll not matched) given to a student by hand: read it again with
    // that student's paper (their roll length, their answer key) so the answers can be checked and marked
    // oldQr: the sheet's QR names a key that no longer exists (paper made again after the OMR was printed); the QR's roll
    // found the student, so the sheet is read with that student's current answer key — no messages, a note for Review
    async function rereadFor(sh, st, oldQr) {
        await ensureLibs();
        const keys = [];
        await loadPaperKeys();
        for (const k of dateKeyIds()) { const key = await getKey(k); if (key && await groupFor(key, st)) keys.push(k); }
        if (!keys.length) { if (!oldQr) alert(`No answer key of this date is for ${st.name}'s paper (${classLabel(st)}). Save the answer key first, or check the sheet by hand.`); return false; }
        let res = null;
        await MinervaOMRReader.fileToImages(sh.file, async (img) => {
            for (const k of (oldQr || sh.qr ? keys : [null])) {
                res = await MinervaOMRReader.readSheet(img.canvas, getKey, oldQr || sh.qr ? { qrKey: k } : { candidates: candTry(keys, [digits(st.rollNo).length || 10]), anyRoll: true });
                if (res && res.layout) break;
            }
            if (res && res.layout) sh.img = MinervaOMRReader.annotate(res, 1000) || sh.img;
            img.canvas.width = img.canvas.height = 0;
        }, [sh.page || 1]);
        if (!res || !res.layout) { if (!oldQr) alert('This sheet still cannot be read (corner markers not found). Check it by hand.'); return false; }
        if (oldQr) {
            Object.assign(sh, { error: '', keyId: res.keyId, seriesRead: res.series || '', seriesStatus: res.seriesStatus || 'none', seriesSuggestion: res.seriesSuggestion || '', answers: { ...res.answers }, doubts: (res.doubts || []).slice(), roll: res.roll || '', rollStatus: res.rollStatus,
                printedAs: res.printedAs || '', designDiff: res.designDiff || {}, oldQr: true, layoutMiss: (res.layoutMiss || []).slice(), warnings: (res.warnings || []).slice() });
            // questions printed differently from the corrected key's layout: each one is a doubt the checker reads by eye
            const ko = (res.key && res.key.omr) || {}, tK = ko.types || {}, numK = new Set((ko.numericQuestions || []).map(Number));
            const kindOf = (q) => tK[q] ? (tK[q].t === 'INT' || tK[q].t === 'DEC' ? 'NUM' : tK[q].t === 'MATRIX' ? 'MATRIX' : 'MCQ') : numK.has(q) ? 'NUM' : 'MCQ';
            sh.layoutMiss.forEach(q => { sh.doubts = sh.doubts.filter(d => d.q !== q); sh.doubts.push({ q, type: kindOf(q), reason: 'oldqr', suggestion: '' }); delete sh.answers[q]; });
            applyAutoWrong(sh);
            return true;
        }
        Object.assign(sh, { error: '', keyId: res.keyId, seriesRead: res.series || '', seriesStatus: res.seriesStatus || 'none', seriesSuggestion: res.seriesSuggestion || '', answers: { ...res.answers }, doubts: (res.doubts || []).slice(), roll: res.roll || '', rollStatus: res.rollStatus,
            printedAs: res.printedAs || '', designDiff: res.designDiff || {}, matchedByRoll: true, warnings: (res.warnings || []).filter(w => w !== 'QR could not be read').concat([`QR could not be read — read again with ${st.name}'s paper (student chosen by hand). Check the answers.`]) });
        applyAutoWrong(sh);
        return true;
    }
    window.ocReviewSave = function (id) {
        const room = curRoom(), R = OC.byRoom[room.id], sh = R.sheets.find(s => s.id === id); if (!sh) return;
        const sel = document.getElementById('oc-assign-stu').value;
        if (!sh.keyId && sel && sh.file && OC.mode !== 'viewer') {      // unread sheet + student chosen: read it again first, then show it
            const st = room.students.find(x => x.id === sel); if (!st) return;
            const btn = document.querySelector('#oc-review button[onclick^="ocReviewSave"]'); if (btn) { btn.disabled = true; btn.textContent = 'Reading the sheet again…'; }
            rereadFor(sh, st).then(async ok => {
                if (btn) { btn.disabled = false; btn.textContent = 'Apply'; }
                if (!ok) return;
                // the series of this sheet, like every other sheet (series box / blank = choose it): a sheet read again for
                // a student chosen by hand was saved as Series A with the QR paper's key
                sh.manual = false; sh.seriesSet = ''; try { await applySeries(sh); } catch (e) { }
                const other = R.sheets.find(s => s.id !== sh.id && s.stuId === sel);
                if (other && !confirm('This student already has a sheet. Give this sheet to them as well? (Remove the wrong one afterwards.)')) return;
                sh.stuId = sel; sh.manual = true; sh.other = null; sh.notes = []; sh.savedAt = null;
                document.getElementById('oc-review').remove();
                renderRoom();
                ocReview(sh.id);       // show the answers just read, to check and save
            }).catch(e => { if (btn) { btn.disabled = false; btn.textContent = 'Apply'; } alert('Could not read the sheet again: ' + e.message); });
            return;
        }
        if (sel !== sh.stuId) {
            const other = R.sheets.find(s => s.id !== sh.id && s.stuId === sel);
            if (sel && other && !confirm('This student already has a sheet. Give this sheet to them as well? (Remove the wrong one afterwards.)')) return;
            sh.stuId = sel; sh.manual = true; sh.other = null; sh.notes = [];      // the old matching notes no longer apply once a person chose the student
        }
        // marks typed for a doubtful question (admin / exam editors): kept as marks set by hand
        const doubtMarks = {};
        if (OC.mode === 'admin') sh.doubts.forEach(d => {
            const m = document.getElementById('ocdm-' + d.q); if (!m || String(m.value).trim() === '') return;
            if (isNaN(Number(m.value))) return;
            doubtMarks[d.q] = Number(m.value);
        });
        sh.doubts = sh.doubts.filter(d => {
            const inp = document.getElementById('ocd-' + d.q);
            let v;
            if (inp && inp.dataset.pt) {
                const t = inp.dataset.pt, raw = String(inp.value || '').trim().toUpperCase();
                if (t === 'MULTI') v = [...new Set(raw.replace(/[^A-D]/g, '').split(''))].sort().join('');
                else if (t === 'MATRIX') { const m = window.ExamScore ? ExamScore.matrixOf(raw) : {}; v = Object.keys(m).sort().map(r => r + ':' + m[r]).join(','); }
                else if (t === 'DEC') { const n = Number(raw.replace(/[^0-9.\-]/g, '')); v = raw === '' || !isFinite(n) ? '' : String(Math.round(n * 100) / 100); }
                else { const n = parseInt(raw.replace(/[^0-9\-]/g, ''), 10); v = isFinite(n) ? String(n) : ''; }
                if (v === '') delete sh.answers[d.q]; else sh.answers[d.q] = v;
                return false;
            }
            if (inp) v = digits(inp.value); else { const r = document.querySelector(`input[name="ocd-${d.q}"]:checked`); v = r ? r.value : null; }
            if (v === null) return true;
            if (v === '') delete sh.answers[d.q]; else sh.answers[d.q] = inp ? String(parseInt(v, 10)) : v;
            return false;
        });
        // answers changed in the question-wise table (they win over the doubt choices above) + marks set by hand
        if (OC._qt) {
            const t = OC._qt.api.get(), init = OC._qt.init;
            new Set([...Object.keys(init), ...Object.keys(t.resp)]).forEach(q => {
                if (String(init[q] == null ? '' : init[q]) === String(t.resp[q] == null ? '' : t.resp[q])) return;
                const v = t.resp[q];
                if (v === undefined || v === '' || v === '?') delete sh.answers[q]; else sh.answers[q] = v;
                sh.doubts = sh.doubts.filter(d => String(d.q) !== String(q));
                sh.autoWrong = (sh.autoWrong || []).filter(a => String(a.q) !== String(q) || sh.answers[q] === '?');
            });
            if (OC.mode === 'admin') sh.overrides = { ...t.overrides, ...doubtMarks };
        }
        sh.edited = true; sh.savedAt = null;
        if (!sh.manual) match(room); else { const keep = sh.notes; match(room); sh.notes = keep || []; }
        document.getElementById('oc-review').remove();
        renderRoom();
        resolveAmbiguous(room).then(renderRoom);
    };

    // =====================================================================================
    // SAVE
    // =====================================================================================
    window.ocSaveOpen = function () {
        const room = curRoom(), R = OC.byRoom[room.id];
        const ready = R.sheets.filter(s => s.stuId && s.keyId && !(s.auto && s.savedAt));
        const doubts = ready.reduce((a, s) => a + s.doubts.length, 0);
        const unmatched = R.sheets.filter(s => !s.stuId && !s.other);
        const others = R.sheets.filter(s => !s.stuId && s.other && s.keyId);
        const noKey = R.sheets.filter(s => s.stuId && !s.keyId);
        const noSer = ready.filter(s => s.seriesMissing);
        if (noSer.length) return alert(`${noSer.length} sheet(s) have no series filled (or two series filled):\n${noSer.slice(0, 15).map(s => '- ' + s.label).join('\n')}\n\nOpen each in Review, look at the student's question paper and choose the series first. Marks need the right series' answer key.`);
        const dupStu = Object.entries(ready.reduce((a, s) => { a[s.stuId] = (a[s.stuId] || 0) + 1; return a; }, {})).filter(([, n]) => n > 1);
        if (dupStu.length) return alert(`${dupStu.length} student(s) have more than one sheet. Open Review and remove or re-assign the wrong one first.`);
        // nothing new: the sheets were saved as they were read (⚡ Save sure sheets automatically)
        if (!ready.length && !others.length) {
            const saved = R.sheets.filter(s => s.savedAt).length;
            return alert(saved ? `✅ Nothing left to save: all ${saved} sheet(s) are already saved to the students' results.\n\nThey were saved as they were read. Open 📂 Saved results to see them.`
                : `Nothing to save yet.${unmatched.length ? `\n\n${unmatched.length} sheet(s) are not matched to a student: open them and choose the student first.` : ''}${noKey.length ? `\n\n${noKey.length} sheet(s) have no answer key: save the key in Manage Uploads first.` : ''}`);
        }
        const m = document.createElement('div'); m.id = 'oc-save';
        m.className = 'fixed inset-0 bg-slate-900/70 z-[330] flex items-center justify-center p-3';
        m.innerHTML = `<div class="bg-white w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"><div class="bg-indigo-700 text-white px-4 py-3 font-black text-sm uppercase tracking-widest">💾 Save results · ${esc(room.roomName)}</div>
          <div class="p-4 space-y-3 text-xs font-bold text-slate-700 overflow-y-auto">
            <div class="text-sm"><b>${ready.length}</b> sheet(s) will be saved to the students' results.</div>
            ${doubts ? `<div class="bg-amber-50 border border-amber-200 rounded-xl p-3"><div class="font-black text-amber-800 mb-1">⚠️ ${doubts} doubtful answer(s) on ${ready.filter(s => s.doubts.length).length} sheet(s) are not fixed yet</div>
              <div class="text-[11px] text-amber-900 mb-2">Saving is blocked until they are fixed in Review — or exempted below with a reason (recorded with your name, email, date and time).</div>
              <label class="block mb-1"><input type="radio" name="oc-dbt" value="fix" checked onchange="ocExemptShow()"> Fix them first (open Review) — <i>recommended</i></label>
              <label class="block"><input type="radio" name="oc-dbt" value="exempt" onchange="ocExemptShow()"> Exempt them and save anyway</label>
              <div id="oc-exempt" class="hidden mt-2 pl-5 space-y-1">
                <label class="block"><input type="radio" name="oc-exq" value="wrong" checked> count them as <b>wrong</b> (negative marking applies)</label>
                <label class="block"><input type="radio" name="oc-exq" value="zero"> count them as <b>not attempted</b> (0)</label>
                <textarea id="oc-exempt-why" rows="2" class="w-full border rounded-lg p-2 text-xs font-bold" placeholder="Reason (required) — e.g. student filled two bubbles on these questions, checked on the sheet"></textarea>
                <div class="text-[10px] text-slate-500">Recorded on each result: ${esc(exemptWho().name)} · ${esc(exemptWho().email)} · date and time of saving</div>
              </div></div>` : '<div class="text-emerald-700">✓ No doubtful answers left.</div>'}
            ${others.length ? `<div class="bg-sky-50 border border-sky-200 rounded-xl p-3"><div class="font-black text-sky-800 mb-1">Sheets of students seated in another room</div>${others.map(s => `<label class="block"><input type="checkbox" class="oc-other" value="${esc(s.id)}"> Save to <b>${esc(s.other.stu.name)}</b> (${esc(s.other.stu.rollNo)}, seated in ${esc(s.other.roomName)})</label>`).join('')}<div class="text-[10px] text-slate-500 mt-1">Unticked ones are not saved.</div></div>` : ''}
            ${unmatched.length ? `<div class="text-rose-700">${unmatched.length} unmatched / unreadable sheet(s) will NOT be saved.</div>` : ''}
            ${noKey.length ? `<div class="text-rose-700">${noKey.length} sheet(s) have no answer key and will NOT be saved.</div>` : ''}
            <div id="oc-save-msg" class="text-indigo-700"></div>
          </div>
          <div class="px-4 pb-4 flex gap-2"><button onclick="document.getElementById('oc-save').remove()" class="oc-btn bg-slate-100 text-slate-600">Cancel</button><button id="oc-save-go" onclick="ocSaveGo()" class="oc-btn bg-indigo-600 text-white ml-auto">💾 Save</button></div></div>`;
        document.body.appendChild(m);
    };

    async function paperGroup(id) {
        if (OC.groups[id] === undefined) { try { const d = await db.collection('admin_paper_groups').doc(id).get(); OC.groups[id] = d.exists ? { id, ...d.data() } : null; } catch (e) { OC.groups[id] = null; } }
        return OC.groups[id];
    }
    // the paper group of an uploaded paper that does not name it: same paper code, else its section and subject
    async function groupOfUpload(x) {
        const U = (v) => String(v || '').trim().toUpperCase(), all = await dateGroups();
        if (x.sharedGroupCode) { const c = all.find(g => U(g.combinedCode) === U(x.sharedGroupCode)); if (c) return c; }
        const sec = U(`${x.center || ''}|${x.className}|${x.section}`), secNoBr = U(`|${x.className}|${x.section}`), sub = U(x.subject);
        const hit = all.filter(g => !g.isExtra && !g.optionalSubject && !g.isOptionalPaper && (g.sectionKeys || []).some(k => U(k) === sec || (!x.center && U(k).endsWith(secNoBr))));
        return hit.find(g => (g.subjects || []).map(U).includes(sub)) || (sub === 'FULL PAPER' || !sub ? hit[0] : null) || null;
    }
    // every paper group of the date (one read per date): tells whether an optional-subject paper replaces the main paper
    async function dateGroups() {
        if (OC._dgDate !== OC.date || !OC._dg) {
            OC._dgDate = OC.date;
            OC._dg = db.collection('admin_paper_groups').where('date', '==', OC.date).get()
                .then(sn => sn.docs.map(d => ({ id: d.id, ...d.data() })).filter(g => !g.superseded)).catch(() => []);
        }
        return OC._dg;
    }
    // Students Manager "📝 Optional paper" tick: the live student record (read once per student, only when a paper
    // of the date depends on it); the seat copy when it cannot be read
    function liveOf(stu) {
        // the tick in force on this exam date (it has a w.e.f. date: optional-paper-rule.js tickedOn)
        const R = window.OptPaperRule;
        const on = (x) => R ? R.tickedOn(x, OC.date) : !!(x && x.optionalPaper === true);
        const seat = { optionalPaper: on(stu), optionalSubject: (stu && stu.optionalSubject) || '' };
        if (!stu || !stu.id) return Promise.resolve(seat);
        if (OC._tickDate !== OC.date) { OC._tick = {}; OC._tickDate = OC.date; }
        OC._tick = OC._tick || {};
        if (OC._tick[stu.id] === undefined) {
            OC._tick[stu.id] = getCollection('students').doc(stu.id).get()
                .then(d => d.exists ? { optionalPaper: on(d.data()), optionalSubject: d.data().optionalSubject || seat.optionalSubject } : seat).catch(() => seat);
        }
        return OC._tick[stu.id];
    }
    async function tickOf(stu) { return (await liveOf(stu)).optionalPaper; }
    // the evaluator's paper group of this student's section for this answer key
    async function groupFor(key, stu) {
        const ids = key.paperGroupIds || [];
        const gs = (await Promise.all(ids.map(paperGroup))).filter(Boolean);
        const want = [activeCenter, stu.className, stu.section].map(nm).join('|');
        // an extra paper for selected students (admin-exam → Exam Mapping) counts only for the students on its list
        const listedExtra = (g) => !g.isExtra || (stu.id && (g.onlyStudentIds || []).includes(stu.id)) || (g.onlyRolls || []).map(r => String(r).toUpperCase()).includes(`${String(activeCenter).toUpperCase()}|${digits(stu.rollNo)}`);
        // optional-subject papers (IT / P.ED ...): an extra paper counts for students with that optional subject; a FULL
        // optional paper (the main paper skips that subject) only for students ticked in Students Manager → 📝 Optional
        // paper with that subject — everyone else is checked against the main paper (as printed: optional-paper-rule.js)
        const secKey = [activeCenter, stu.className, stu.section].join('|');
        const R = window.OptPaperRule;
        let optSub = stu.optionalSubject;
        if (!optSub && gs.some(g => !g.isExtra && (g.optionalSubject || R.skipsAt(g, secKey).length))) optSub = (await liveOf(stu)).optionalSubject;   // seat copy may not carry it
        let needRule = gs.some(g => !g.isExtra && (g.optionalSubject ? R.optSubMatch(g.optionalSubject, optSub) : R.skipsAt(g, secKey).some(o => R.optSubMatch(o, optSub))));
        // a FULL optional paper of this section counts even when the main paper has no skip set
        let all = needRule ? await dateGroups() : null;
        if (!needRule && gs.some(g => !g.isExtra && !g.optionalSubject)) {
            all = await dateGroups();
            const full = all.filter(g => R.isFull(g) && !g.superseded && (g.sectionKeys || []).some(k => R.sameKey(k, secKey)));
            if (full.length) {
                if (!optSub) optSub = (await liveOf(stu)).optionalSubject;      // seat copy may not carry it
                needRule = full.some(g => R.optSubMatch(g.optionalSubject, optSub));
            }
        }
        const me = needRule ? { optionalSubject: optSub, optionalPaper: await tickOf(stu) } : stu;
        all = needRule ? all : [];
        const optOk = (g) => { if (g.isExtra) return true; if (!g.optionalSubject) return !R.skipsMain(me, g, secKey, all); return R.writesOptSubjectPaper(me, g, all, secKey); };
        const listed = (g) => listedExtra(g) && optOk(g);
        const hit = gs.find(g => (g.sectionKeys || []).some(sk => sk.split('|').map(nm).join('|') === want) && listed(g));
        if (hit) return hit.id;
        // one paper group without a section list (old data): use it; otherwise this sheet belongs to another paper
        return (gs.length === 1 && !(gs[0].sectionKeys || []).length) ? gs[0].id : null;
    }
    const isLocked = (ex) => {
        if (!ex || !ex.updatedAt) return false;
        const lim = Date.now() - LOCK_DAYS * 86400000;
        return ex.updatedAt < lim && !(ex.unlockedAt && ex.unlockedAt >= lim);
    };

    function resultData(it, room, who, dbt, exemption) {
        const responses = { ...it.sh.answers };
        if (dbt === 'wrong') it.sh.doubts.forEach(d => { responses[d.q] = '?'; });          // never equals the key -> wrong
        const ovr = it.sh.overrides || {};
        const sc = MinervaOMRReader.score(it.key, responses, null, ovr);
        const omrStats = { subjects: {}, total: { attempted: 0, correct: 0, wrong: 0, marks: +sc.obt.toFixed(2), max: sc.max } };
        Object.keys(sc.subjects).forEach(k => { const s = sc.subjects[k]; omrStats.subjects[k] = { attempted: s.attempted, correct: s.correct, wrong: s.wrong, marks: +s.obt.toFixed(2), max: s.max }; omrStats.total.attempted += s.attempted; omrStats.total.correct += s.correct; omrStats.total.wrong += s.wrong; });
        const roll = ROLL(it.stu.rollNo), date = OC.date, center = activeCenter;
        const scanPath = it.sh.img && String(it.sh.img).startsWith('data:') ? `omr_scans/${center}/${date}/${it.roomId}/${roll}.jpg` : (it.sh.scanPath || '');
        return { scanPath, data: {
            groupId: it.groupId, rollNo: roll, responses, source: 'omr-check', answerKeyId: it.sh.keyId, series: it.sh.series || '',
            studentId: it.stu.id || '', studentName: it.stu.name || '', className: it.stu.className || '', section: it.stu.section || '',
            center, examDate: date, omrRoomId: `${center}_${date}_${it.roomId}`, roomName: it.roomName, checkedInRoom: room.direct ? 'Direct upload' : room.roomName, seatId: it.stu.seatId || '',
            doubtsLeft: it.sh.doubts.length, doubtRule: it.sh.doubts.length ? dbt : '', omrStats, scanPath,
            // doubts saved without fixing them: who allowed it, why, when — and which questions / what was doubtful
            ...(exemption && it.sh.doubts.length ? { exemption: { ...exemption, questions: it.sh.doubts.map(d => ({ q: d.q, why: d.reason || '' })) } } : {}),
            autoWrong: (it.sh.autoWrong || []).filter(a => it.sh.answers[a.q] === '?'),
            ...(Object.keys(ovr).length ? { marksOverride: ovr, marksOverrideBy: who.name } : {}),
            ...(it.auto ? { autoSaved: true } : {}),
            ...(it.sh.matchedByRoll ? { matchedBy: 'roll' } : {}),     // no QR: student found from the bubbled roll number
            checkedBy: who.name, checkedByEmail: who.email, updatedAt: Date.now() } };
    }

    // who exempts doubts: the signed-in staff member, else the admin's sign-in email
    function exemptWho() {
        const w = me();
        let email = w.email;
        if (!email || email === 'admin') { try { const u = firebase.auth().currentUser; email = (u && u.email) || 'admin'; } catch (e) { email = 'admin'; } }
        return { name: w.name || 'Admin', email };
    }
    window.ocExemptShow = function () {
        const on = ((document.querySelector('input[name="oc-dbt"]:checked') || {}).value) === 'exempt';
        const box = document.getElementById('oc-exempt'); if (box) box.classList.toggle('hidden', !on);
    };
    window.ocSaveGo = async function () {
        const room = curRoom(), R = OC.byRoom[room.id];
        const msg = (t) => { const e = document.getElementById('oc-save-msg'); if (e) e.innerHTML = t; };
        const go = document.getElementById('oc-save-go');
        let dbt = (document.querySelector('input[name="oc-dbt"]:checked') || {}).value || 'none';
        if (dbt === 'fix') { document.getElementById('oc-save').remove(); return alert('Saving is blocked until the doubtful answers are fixed.\n\nOpen Review on the sheets with doubts (orange numbers) and choose the answers, then save again — or choose "Exempt them and save anyway" and give a reason.'); }
        // doubts left as they are: only with a reason, recorded on every result that has them (name, email, date, time)
        let exemption = null;
        if (dbt === 'exempt') {
            const why = String((document.getElementById('oc-exempt-why') || {}).value || '').trim();
            if (why.length < 10) { msg('<span class="text-rose-700">Write the reason for the exemption (at least 10 letters).</span>'); const t = document.getElementById('oc-exempt-why'); if (t) t.focus(); return; }
            dbt = (document.querySelector('input[name="oc-exq"]:checked') || {}).value || 'wrong';
            const w = exemptWho(), now = Date.now();
            exemption = { reason: why, treatment: dbt, byName: w.name, byEmail: w.email, at: now,
                atText: new Date(now).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) };
        }
        const otherIds = new Set([...document.querySelectorAll('.oc-other:checked')].map(x => x.value));
        const items = [];
        R.sheets.forEach(sh => {
            if (!sh.keyId) return;
            if (sh.auto && sh.savedAt) return;               // saved by the bulk upload and not changed since
            let stu = null, roomName = room.roomName, roomId = room.id;
            if (sh.stuId) { stu = room.students.find(s => s.id === sh.stuId); if (stu && room.direct) { roomName = stu._roomName; roomId = stu._roomId; } }
            else if (sh.other && otherIds.has(sh.id)) { stu = sh.other.stu; roomName = sh.other.roomName; roomId = sh.other.roomId; }
            if (stu) items.push({ sh, stu, roomName, roomId });
        });
        if (!items.length) return;
        go.disabled = true;
        const who = me();
        try {
            // 1. which paper group (evaluator) each result belongs to
            msg('Finding paper groups…');
            const noGroup = [], linked = {};
            for (const it of items) {
                let key = await getKey(it.sh.keyId);
                // a paper uploaded straight to sections (no mapping) has no paper group: give it one now (paper-publish.js)
                if (key && !(key.paperGroupIds || []).length && window.PaperPublish && PaperPublish.ensureUploadGroup) {
                    const up = String(key.__id || key.groupKey || it.sh.keyId).replace(/#S[A-D]$/, '');       // the upload's own key id
                    if (!linked[up]) {
                        msg('Linking the uploaded paper to a paper group…');
                        linked[up] = PaperPublish.ensureUploadGroup(db, { date: OC.date, branch: activeCenter, uploadKey: up, by: who.name || who.email || '' }).catch(e => { console.warn('paper group not made', e); return []; });
                    }
                    const ids = await linked[up];
                    if (ids.length) {
                        [it.sh.keyId, up, up + '#SA', up + '#SB', up + '#SC', up + '#SD'].forEach(k => { delete OC.keys[k]; });
                        ids.forEach(id => { delete OC.groups[id]; }); OC._dg = null;
                        key = await getKey(String(it.sh.keyId).length <= 8 ? up : it.sh.keyId);      // a short QR id: read by the full id
                    }
                }
                it.key = key;
                it.groupId = key ? await groupFor(key, it.stu) : null;
                if (!it.groupId) noGroup.push(`${it.stu.rollNo} ${it.stu.name}`);
                it.docId = it.groupId ? `${it.groupId}_${ROLL(it.stu.rollNo)}` : '';
            }
            const todo = items.filter(it => it.groupId);
            if (noGroup.length && !confirm(`${noGroup.length} sheet(s) cannot be saved — the sheet's paper is not this student's paper (wrong student chosen), or the answer key is not linked to a paper group:\n${noGroup.slice(0, 10).join('\n')}\n\nSave the others?`)) { go.disabled = false; msg(''); return; }
            // 2. results already there?
            msg('Checking results already saved…');
            const existing = {};
            for (let i = 0; i < todo.length; i += 20) {
                const part = todo.slice(i, i + 20);
                const snaps = await Promise.all(part.map(it => db.collection('omr_submissions').doc(it.docId).get()));
                snaps.forEach((s, k) => { if (s.exists) existing[part[k].docId] = s.data(); });
            }
            const foreign = todo.filter(it => existing[it.docId] && existing[it.docId].source !== 'omr-check');
            let skip = new Set();
            // another branch's / another student's result on the same paper + roll: never replaced
            const clashes = todo.filter(it => ownerClash(existing[it.docId], it.stu));
            if (clashes.length) {
                clashes.forEach(it => { skip.add(it.docId); it.sh.notes = it.sh.notes || []; if (!it.sh.notes.includes(ownerClash(existing[it.docId], it.stu))) it.sh.notes.push(ownerClash(existing[it.docId], it.stu)); });
                alert(`${clashes.length} sheet(s) will NOT be saved — the same roll of another branch or student already has a result on this paper:\n${clashes.slice(0, 10).map(it => `${it.stu.rollNo} ${it.stu.name}`).join('\n')}\n\nPlease tell the admin.`);
            }
            const locked = todo.filter(it => existing[it.docId] && !skip.has(it.docId) && isLocked(existing[it.docId]));
            if (locked.length) {
                if (who.isRealAdmin) { if (!confirm(`${locked.length} result(s) were saved more than ${LOCK_DAYS} days ago (locked for staff).\nReplace them? OK = replace, Cancel = keep the old ones.`)) locked.forEach(it => skip.add(it.docId)); }
                else { locked.forEach(it => skip.add(it.docId)); alert(`${locked.length} result(s) are locked (saved more than ${LOCK_DAYS} days ago) and will be skipped. Ask admin to change them.`); }
            }
            // a result saved by someone else (another checker, direct upload, manual / Excel): show it and let the user decide
            const others = todo.filter(it => existing[it.docId] && !skip.has(it.docId) && (existing[it.docId].source !== 'omr-check' || String(existing[it.docId].checkedByEmail || '').toLowerCase() !== who.email));
            if (others.length) {
                msg('');
                const keep = await askReplace(others, existing, dbt);
                if (keep === null) { go.disabled = false; return; }
                keep.forEach(id => skip.add(id));
            }
            const toSave = todo.filter(it => !skip.has(it.docId));
            // 3. write in batches (results first; pictures after)
            const date = OC.date, center = activeCenter;
            let savedN = 0;
            for (let i = 0; i < toSave.length; i += 100) {
                const part = toSave.slice(i, i + 100);
                msg(`Saving results ${i + 1}–${i + part.length} of ${toSave.length}…`);
                const batch = db.batch();
                part.forEach(it => {
                    const r = resultData(it, room, who, dbt, exemption);
                    it.scanPath = r.scanPath;
                    batch.set(db.collection('omr_submissions').doc(it.docId), r.data);
                });
                await batch.commit();
                part.forEach(it => { it.sh.savedAt = Date.now(); it.sh.scanPath = it.scanPath; });
                savedN += part.length;
            }
            // 4. pictures (kept KEEP_DAYS days); a failed picture never blocks the result
            let picFail = 0;
            const pics = toSave.filter(it => it.scanPath && String(it.sh.img || '').startsWith('data:'));
            for (let i = 0; i < pics.length; i += 4) {
                msg(`Saving sheet pictures ${Math.min(i + 4, pics.length)} of ${pics.length}…`);
                await Promise.all(pics.slice(i, i + 4).map(async it => {
                    for (let t = 0; t < 2; t++) {
                        try { await firebase.storage().ref(it.scanPath).putString(it.sh.img, 'data_url', { contentType: 'image/jpeg', customMetadata: { deleteAfter: shiftISO(todayISO(), KEEP_DAYS) } }); return; } catch (e) { if (t) picFail++; }
                    }
                }));
            }
            // 5. room status
            if (room.direct) {      // each room the sheets came from: saved (direct upload)
                const per = {};
                R.sheets.forEach(s => { if (!s.savedAt || !s.stuId) return; const st = room.students.find(x => x.id === s.stuId); if (st) per[st._roomId] = (per[st._roomId] || 0) + 1; });
                for (const rid of Object.keys(per)) await setStatus(rid, { state: 'saved', by: who.name + ' (direct upload)', email: who.email, at: Date.now(), saved: per[rid] });
            } else {
                const total = R.sheets.filter(s => s.savedAt && s.stuId).length;
                await setStatus(room.id, { state: 'saved', by: who.name, email: who.email, at: Date.now(), saved: total });
            }
            document.getElementById('oc-save').remove();
            alert(`✅ ${savedN} result(s) saved.${skip.size ? `\n${skip.size} kept as they were.` : ''}${picFail ? `\n${picFail} sheet picture(s) could not be stored (results are saved).` : ''}`);
            renderRoom();
        } catch (e) {
            console.error(e); go.disabled = false;
            msg(`<span class="text-rose-700">Stopped: ${esc(e.message)}. Results already saved stay saved — press Save again to continue.</span>`);
        }
    };

    // previous result vs this sheet, per student: Replace or Keep. Resolves to the set of docIds to keep (null = cancelled)
    function askReplace(list, existing, dbt) {
        return new Promise(done => {
            const direct = (ex) => { const v = Object.values(ex.directScores || {}).map(Number).filter(x => !isNaN(x)); return v.length ? +v.reduce((a, b) => a + b, 0).toFixed(2) : null; };
            const marks = (ex) => ex.omrStats && ex.omrStats.total ? `<b>${ex.omrStats.total.marks}</b> / ${ex.omrStats.total.max}` : (ex.totalScore != null ? `<b>${esc(ex.totalScore)}</b>` : direct(ex) != null ? `<b>${direct(ex)}</b> <span class="text-slate-400">(${Object.keys(ex.directScores).map(esc).join(', ')})</span>` : '<i>entered</i>');
            const rows = list.map((it, i) => {
                const ex = existing[it.docId];
                const resp = { ...it.sh.answers }; if (dbt === 'wrong') it.sh.doubts.forEach(d => { resp[d.q] = '?'; });
                const sc = it.key ? MinervaOMRReader.score(it.key, resp) : null;
                const how = ex.source === 'omr-check' ? `OMR · ${esc(ex.checkedBy || '')}${ex.checkedInRoom ? ' · ' + esc(ex.checkedInRoom) : ''}` : esc(ex.source || 'manual / Excel');
                return `<tr class="border-b border-slate-100"><td class="p-2"><b>${esc(it.stu.rollNo)}</b> ${esc(it.stu.name)}<div class="text-[10px] text-slate-400">${esc(classLabel(it.stu))}</div></td>
                  <td class="p-2">${marks(ex)}<div class="text-[10px] text-slate-500">${how}<br>${esc(timeOf(ex.updatedAt))}</div></td>
                  <td class="p-2">${sc ? `<b>${+sc.obt.toFixed(2)}</b> / ${sc.max}` : '—'}</td>
                  <td class="p-2 whitespace-nowrap"><label class="mr-2"><input type="radio" name="oc-rp-${i}" value="keep" checked> Keep old</label><label><input type="radio" name="oc-rp-${i}" value="replace"> Replace</label></td></tr>`;
            }).join('');
            const m = document.createElement('div'); m.id = 'oc-replace';
            m.className = 'fixed inset-0 bg-slate-900/70 z-[340] flex items-center justify-center p-3';
            m.innerHTML = `<div class="bg-white w-full max-w-3xl rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
              <div class="bg-amber-500 text-white px-4 py-3 font-black text-sm">⚠️ ${list.length} student(s) already have a saved result</div>
              <div class="px-4 pt-3 text-xs font-bold text-slate-600">Compare and choose for each student. "Keep old" leaves the saved result as it is.</div>
              <div class="px-4 py-2 flex gap-2 text-[11px] font-black"><button id="oc-rp-all-k" class="px-2 py-1 rounded bg-slate-100">All: keep old</button><button id="oc-rp-all-r" class="px-2 py-1 rounded bg-amber-100 text-amber-800">All: replace</button></div>
              <div class="overflow-y-auto px-4"><table class="w-full text-xs"><thead class="text-[10px] uppercase text-slate-500 sticky top-0 bg-white"><tr><th class="p-2 text-left">Student</th><th class="p-2 text-left">Saved result</th><th class="p-2 text-left">This sheet</th><th class="p-2 text-left">Decide</th></tr></thead><tbody>${rows}</tbody></table></div>
              <div class="p-4 flex gap-2 border-t"><button id="oc-rp-cancel" class="px-4 py-2 rounded-lg font-black text-xs uppercase bg-slate-100 text-slate-600 hover:bg-slate-200">Cancel saving</button><button id="oc-rp-go" class="px-5 py-2 rounded-lg font-black text-xs uppercase bg-indigo-600 hover:bg-indigo-500 text-white ml-auto">Save with these choices</button></div></div>`;
            document.body.appendChild(m);
            const setAll = (v) => list.forEach((_, i) => { const r = m.querySelector(`input[name="oc-rp-${i}"][value="${v}"]`); if (r) r.checked = true; });
            m.querySelector('#oc-rp-all-k').onclick = () => setAll('keep');
            m.querySelector('#oc-rp-all-r').onclick = () => setAll('replace');
            m.querySelector('#oc-rp-cancel').onclick = () => { m.remove(); done(null); };
            m.querySelector('#oc-rp-go').onclick = () => {
                const keep = new Set(list.filter((_, i) => (m.querySelector(`input[name="oc-rp-${i}"]:checked`) || {}).value !== 'replace').map(it => it.docId));
                m.remove(); done(keep);
            };
        });
    }

    // results saved earlier for this room (after a page reload, or by someone else)
    window.ocLoadSaved = async function () {
        const room = curRoom(), R = OC.byRoom[room.id];
        const p = document.getElementById('oc-progress'); if (p) p.innerHTML = '<div class="text-xs font-bold text-indigo-700">Loading saved results…</div>';
        try {
            const snap = room.direct
                ? await db.collection('omr_submissions').where('examDate', '==', OC.date).where('center', '==', activeCenter).get()
                : await db.collection('omr_submissions').where('omrRoomId', '==', `${activeCenter}_${OC.date}_${room.id}`).get();
            if (snap.empty) { if (p) p.innerHTML = '<div class="text-xs font-bold text-slate-500">No results saved for this room yet.</div>'; return; }
            const have = new Set(R.sheets.filter(s => !s.earlier).map(s => s.stuId));
            let added = 0;
            for (const d of snap.docs) {
                const x = d.data();
                if (!x.studentId || have.has(x.studentId)) continue;
                await getKey(x.answerKeyId);
                R.sheets = R.sheets.filter(s => !(s.earlier && s.stuId === x.studentId));      // full saved result replaces the "saved earlier" line
                const aw = new Set((x.autoWrong || []).map(a => String(a.q)));
                const answers = {}; Object.keys(x.responses || {}).forEach(q => { if (x.responses[q] !== '?' || aw.has(String(q))) answers[q] = x.responses[q]; });
                const doubts = Object.keys(x.responses || {}).filter(q => x.responses[q] === '?' && !aw.has(String(q))).map(q => ({ q: +q, type: 'MCQ', reason: 'saved as doubt', suggestion: '' }));
                R.sheets.push({ autoWrong: (x.autoWrong || []).slice(), id: 'V' + d.id, label: `Saved ${timeOf(x.updatedAt)} by ${x.checkedBy || ''}`, error: '', warnings: [], qr: null, roll: digits(x.rollNo), keyId: x.answerKeyId, series: x.series || '', seriesSet: x.series || '', answers, doubts, overrides: x.marksOverride || {}, stuId: x.studentId, manual: true, notes: [], savedAt: x.updatedAt, scanPath: x.scanPath || '', img: '' });
                added++;
            }
            if (p) p.innerHTML = `<div class="text-xs font-bold text-indigo-700">${added} saved result(s) loaded${snap.size - added ? `, ${snap.size - added} already on screen` : ''}.</div>`;
            renderRoom();
        } catch (e) { if (p) p.innerHTML = `<div class="text-xs font-bold text-rose-600">Could not load: ${esc(e.message)}</div>`; }
    };
})();
