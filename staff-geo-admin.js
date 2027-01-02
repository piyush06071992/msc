// =====================================================================================
// STAFF GEO ATTENDANCE: admin screen inside admin-staff-leaves.html (tab 📍 Geo Attendance)
//   Report    markings of a day / period: check in, visits, check out, inside / outside, distance,
//             face result, refused tries, selfies, map links, Excel; staff with no marking on a single day
//   Settings  mode + face per DEPARTMENT, then changes for single staff ("As department" = no change)
//   Faces     registered faces: photo, approve, reset
// Everything goes through the server (functions/staff-geo.js): the records are closed to pages.
// =====================================================================================
(function () {
    const API = 'https://asia-south1-shop-portal-bbbbb.cloudfunctions.net/staffGeo';
    const MODES = { off: 'Off', campus: '🏫 Campus', field: '🚗 Field', both: '🔀 Both' };
    const TYPE = { in: 'In', out: 'Out', visit: 'Visit' };
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const $ = (id) => document.getElementById(id);
    const km = (m) => m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m';
    const tm = (ms) => ms ? new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
    const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const map = (p) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;
    let CFG = null, REPORT = null, sub = 'report';

    async function api(body) {
        const u = firebase.auth().currentUser;
        if (!u) throw new Error('Not signed in to the database. Log in again as admin.');
        const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + await u.getIdToken() }, body: JSON.stringify(body) });
        let j = {}; try { j = await r.json(); } catch (e) { }
        if (!j.ok) throw new Error(j.message || ('Error ' + r.status));
        return j;
    }
    const center = () => String(window.activeCenter || sessionStorage.getItem('minervaAdminCenter') || 'GHUMARWIN').toUpperCase();
    const btnCls = (on) => `px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest border ${on ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`;

    function shell() {
        const v = $('view-geo');
        if (v.dataset.ready) return;
        v.dataset.ready = '1';
        v.innerHTML = `<div class="bg-white p-4 sm:p-6 rounded-[2rem] border border-slate-200 shadow-sm space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <h3 class="font-black text-indigo-700 uppercase text-sm sm:text-lg">📍 Geo attendance <span class="text-slate-400 text-xs">· ${esc(center())}</span></h3>
                <div class="flex gap-2 flex-wrap">
                    <button id="geo-sub-report" onclick="StaffGeoAdmin.sub('report')">Report</button>
                    <button id="geo-sub-settings" onclick="StaffGeoAdmin.sub('settings')">Settings</button>
                    <button id="geo-sub-faces" onclick="StaffGeoAdmin.sub('faces')">Faces</button>
                </div>
            </div>
            <div id="geo-msg" class="hidden text-xs font-bold rounded-xl p-3"></div>
            <div id="geo-body"></div>
        </div>
        <div id="geo-photo" class="hidden fixed inset-0 bg-slate-900/70 z-[90] flex items-center justify-center p-4" onclick="this.classList.add('hidden')">
            <div class="bg-white rounded-2xl p-3 max-w-xs w-full text-center" onclick="event.stopPropagation()"><img id="geo-photo-img" class="w-full rounded-xl" alt="selfie"><div id="geo-photo-cap" class="text-[11px] font-bold text-slate-500 mt-2"></div>
            <button onclick="document.getElementById('geo-photo').classList.add('hidden')" class="mt-2 bg-slate-100 px-4 py-2 rounded-xl text-xs font-black">Close</button></div>
        </div>`;
    }
    function msg(t, kind) {
        const m = $('geo-msg'); if (!t) return m.classList.add('hidden');
        m.className = 'text-xs font-bold rounded-xl p-3 ' + (kind === 'ok' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : kind === 'info' ? 'bg-sky-50 text-sky-800 border border-sky-200' : 'bg-rose-50 text-rose-800 border border-rose-200');
        m.textContent = t;
    }
    const loading = () => { $('geo-body').innerHTML = '<div class="text-center py-10 text-xs font-black text-slate-400 uppercase tracking-widest">Loading…</div>'; };

    async function open() { shell(); await showSub(sub); }
    async function showSub(s) {
        sub = s; msg('');
        ['report', 'settings', 'faces'].forEach(k => { const b = $('geo-sub-' + k); if (b) b.className = btnCls(k === s); });
        try {
            if (!CFG || s !== 'report') { loading(); CFG = await api({ action: 'config' }); }
            if (s === 'report') renderReportForm();
            else if (s === 'settings') renderSettings();
            else renderFaces();
        } catch (e) { $('geo-body').innerHTML = ''; msg(e.message); }
    }
    const branchStaff = () => (CFG.staff || []).filter(s => s.center === center());

    // ---------------- report ----------------
    function renderReportForm() {
        const t = todayIST();
        $('geo-body').innerHTML = `<div class="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-2">
                <label class="text-[10px] font-black uppercase text-slate-500">From <input type="date" id="geo-from" value="${t}" class="border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-bold bg-white"></label>
                <label class="text-[10px] font-black uppercase text-slate-500">To <input type="date" id="geo-to" value="${t}" class="border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-bold bg-white"></label>
                <button onclick="StaffGeoAdmin.report()" class="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest">Show</button>
                <button id="geo-xls" onclick="StaffGeoAdmin.excel()" class="hidden bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest">📥 Excel</button>
            </div><div id="geo-report" class="mt-3"></div>`;
        report();
    }
    async function report() {
        const from = $('geo-from').value, to = $('geo-to').value;
        $('geo-report').innerHTML = '<div class="text-center py-8 text-xs font-black text-slate-400 uppercase">Loading…</div>';
        try {
            const r = await api({ action: 'report', from, to, center: center() });
            REPORT = r;
            const rows = r.rows;
            // a single day: also the staff who should mark (mode on) but have not
            let missing = [];
            if (from === to) {
                const seen = new Set(rows.map(x => x.staffId));
                missing = branchStaff().filter(s => s.setting && s.setting.mode !== 'off' && !seen.has(s.id));
            }
            REPORT.missing = missing;
            $('geo-xls').classList.toggle('hidden', !rows.length && !missing.length);
            if (!rows.length && !missing.length) { $('geo-report').innerHTML = '<div class="text-center py-8 text-xs font-black text-slate-400 uppercase">No markings in this period.</div>'; return; }
            const pCell = (p) => p ? `<div class="whitespace-nowrap"><b>${tm(p.atMs)}</b> ${p.outside ? '<span class="text-amber-600 font-black">outside</span>' : p.inside ? '<span class="text-emerald-600 font-black">inside</span>' : ''}</div>
                <div class="text-[10px] text-slate-500">${p.distM != null ? km(p.distM) + ' · ' : ''}± ${p.accM} m · <a class="text-indigo-600 underline" target="_blank" rel="noopener" href="${map(p)}">map</a>${p.photoId ? ` · <a href="#" class="text-indigo-600 underline" onclick="StaffGeoAdmin.photo('${esc(p.photoId)}', '${tm(p.atMs)}');return false;">selfie</a>` : ''}${p.face ? (p.face.approved ? ' · 😊' : ' · 😊 <span class="text-amber-600">(face not approved)</span>') : ''}</div>` : '<span class="text-slate-300">—</span>';
            let html = `<div class="overflow-x-auto"><table class="w-full text-left text-xs"><thead><tr class="bg-slate-100 text-slate-600 font-black text-[10px] uppercase tracking-widest">
                <th class="p-3">Date</th><th class="p-3">Staff</th><th class="p-3">Mode</th><th class="p-3">Check in</th><th class="p-3">Visits</th><th class="p-3">Check out</th><th class="p-3">Hours</th><th class="p-3">Refused tries</th></tr></thead><tbody>`;
            rows.forEach(x => {
                const ins = x.punches.filter(p => p.type === 'in'), outs = x.punches.filter(p => p.type === 'out'), vis = x.punches.filter(p => p.type === 'visit');
                let ms = 0, open = null; x.punches.forEach(p => { if (p.type === 'in') open = p.atMs; else if (p.type === 'out' && open) { ms += p.atMs - open; open = null; } });
                const hrs = ms ? (ms / 3600e3).toFixed(1) : (open ? 'still in' : '');
                const visits = vis.map(p => `<div class="whitespace-nowrap">${tm(p.atMs)} ${esc(p.note || '')} · <a class="text-indigo-600 underline" target="_blank" rel="noopener" href="${map(p)}">map</a>${p.photoId ? ` · <a href="#" class="text-indigo-600 underline" onclick="StaffGeoAdmin.photo('${esc(p.photoId)}', '${tm(p.atMs)}');return false;">selfie</a>` : ''}</div>`).join('');
                const tries = (x.attempts || []).map(a => `<div class="whitespace-nowrap text-rose-600">${tm(a.atMs)} ${a.why === 'face' ? 'face did not match' : `outside (${a.distM} m)`}</div>`).join('');
                const more = ins.length > 1 ? `<div class="text-[10px] text-slate-400">${ins.length} check-ins</div>` : '';
                html += `<tr class="border-b border-slate-100 align-top"><td class="p-3 font-bold whitespace-nowrap">${esc(x.date)}</td>
                    <td class="p-3"><div class="font-black uppercase">${esc(x.name)}</div><div class="text-[10px] text-slate-500 uppercase">${esc(x.dept)}</div></td>
                    <td class="p-3 whitespace-nowrap">${MODES[x.mode] || esc(x.mode)}${x.faceOn ? ' 😊' : ''}</td>
                    <td class="p-3">${pCell(ins[0])}${more}</td><td class="p-3">${visits || '<span class="text-slate-300">—</span>'}</td>
                    <td class="p-3">${pCell(outs[outs.length - 1])}</td><td class="p-3 font-black">${hrs}</td><td class="p-3">${tries || '<span class="text-slate-300">—</span>'}</td></tr>`;
            });
            missing.forEach(s => {
                html += `<tr class="border-b border-slate-100 bg-rose-50/40"><td class="p-3 font-bold">${esc(from)}</td><td class="p-3"><div class="font-black uppercase">${esc(s.name)}</div><div class="text-[10px] text-slate-500 uppercase">${esc(s.depts.join(', '))}</div></td>
                    <td class="p-3">${MODES[s.setting.mode]}</td><td class="p-3 font-black text-rose-600 uppercase" colspan="5">Not marked</td></tr>`;
            });
            $('geo-report').innerHTML = html + '</tbody></table></div>';
        } catch (e) { $('geo-report').innerHTML = ''; msg(e.message); }
    }
    async function photo(id, cap) {
        try {
            const r = await api({ action: 'photo', id });
            $('geo-photo-img').src = 'data:image/jpeg;base64,' + r.jpeg; $('geo-photo-cap').textContent = cap || '';
            $('geo-photo').classList.remove('hidden');
        } catch (e) { alert(e.message); }
    }
    function excel() {
        if (!REPORT) return;
        const e = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const pl = (p) => p ? `${tm(p.atMs)}${p.outside ? ' (outside)' : ''}${p.distM != null ? ' · ' + p.distM + ' m' : ''} · ${p.lat},${p.lng}` : '';
        let t = `<table border="1"><tr><th colspan="9" style="background:#4f46e5;color:#fff;font-weight:bold;">GEO ATTENDANCE · ${e(center())} · ${e(REPORT.from)} – ${e(REPORT.to)}</th></tr><tr>${['Date', 'Staff', 'Department', 'Mode', 'Check in', 'Visits', 'Check out', 'Hours', 'Refused tries'].map(h => `<th style="background:#e0e7ff;font-weight:bold;">${h}</th>`).join('')}</tr>`;
        REPORT.rows.forEach(x => {
            const ins = x.punches.filter(p => p.type === 'in'), outs = x.punches.filter(p => p.type === 'out');
            let ms = 0, o = null; x.punches.forEach(p => { if (p.type === 'in') o = p.atMs; else if (p.type === 'out' && o) { ms += p.atMs - o; o = null; } });
            t += `<tr><td>${e(x.date)}</td><td>${e(x.name)}</td><td>${e(x.dept)}</td><td>${e(x.mode)}</td><td>${e(pl(ins[0]))}</td><td>${e(x.punches.filter(p => p.type === 'visit').map(p => `${tm(p.atMs)} ${p.note || ''} (${p.lat},${p.lng})`).join('; '))}</td><td>${e(pl(outs[outs.length - 1]))}</td><td>${ms ? (ms / 3600e3).toFixed(1) : ''}</td><td>${e((x.attempts || []).map(a => `${tm(a.atMs)} ${a.why}`).join('; '))}</td></tr>`;
        });
        (REPORT.missing || []).forEach(s => { t += `<tr><td>${e(REPORT.from)}</td><td>${e(s.name)}</td><td>${e(s.depts.join(', '))}</td><td>${e(s.setting.mode)}</td><td colspan="5">Not marked</td></tr>`; });
        t += '</table>';
        const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"></head><body>${t}</body></html>`;
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel' }));
        a.download = `Geo_Attendance_${center()}_${REPORT.from}_to_${REPORT.to}.xls`; document.body.appendChild(a); a.click(); a.remove();
    }

    // ---------------- settings ----------------
    // Departments, each with its staff of this branch (opens when a mode is chosen). Ticked staff follow the
    // department's mode; unticked staff are Off. A person can still get their own mode / face (the small selects).
    // A person in two departments is one row in each: ticking / changing one changes both.
    function renderSettings() {
        const staff = branchStaff();
        const depts = {}; (CFG.staff || []).forEach(s => s.depts.forEach(d => { depts[d] = depts[d] || { all: 0, here: [] }; depts[d].all++; if (s.center === center()) depts[d].here.push(s); }));
        const D = CFG.departments || {}, O = CFG.overrides || {};
        const br = (CFG.branches || []).find(b => b.code === center());
        const opt = (cur) => Object.entries(MODES).map(([k, t]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${t}</option>`).join('');
        const geoLine = br && br.geo ? `✅ Branch location saved: ${br.geo.lat.toFixed(5)}, ${br.geo.lng.toFixed(5)} · radius ${br.geo.radiusM} m · <a class="underline" target="_blank" rel="noopener" href="${map(br.geo)}">map</a>`
            : '⚠️ This branch has no location yet: Campus staff cannot mark. Set it in Manage Branches → edit the branch → Location (owner).';
        const personRow = (s, dept) => {
            const o = O[s.id] || {}, on = s.setting.mode !== 'off';
            const ownMode = o.mode && o.mode !== 'off' ? o.mode : '';
            return `<tr class="geo-srow border-b border-slate-100" data-name="${esc((s.name + ' ' + s.depts.join(' ')).toLowerCase())}">
                <td class="p-2 w-8"><input type="checkbox" class="geo-tick w-4 h-4" data-sid="${esc(s.id)}" data-dept="${esc(dept)}" ${on ? 'checked' : ''} onchange="StaffGeoAdmin.sync(this)"></td>
                <td class="p-2"><div class="font-black uppercase">${esc(s.name)}</div>${s.depts.length > 1 ? `<div class="text-[10px] text-slate-500 uppercase">${esc(s.depts.join(', '))}</div>` : ''}</td>
                <td class="p-2 text-center whitespace-nowrap text-[10px] text-slate-500">now: ${MODES[s.setting.mode]}${s.setting.face ? ' 😊' : ''}</td>
                <td class="p-2 text-center"><select data-sid="${esc(s.id)}" class="geo-smode border border-slate-300 rounded-lg px-2 py-1 text-[11px] font-bold" onchange="StaffGeoAdmin.sync(this)"><option value="">Mode: as department</option>${['campus', 'field', 'both'].map(k => `<option value="${k}" ${ownMode === k ? 'selected' : ''}>Own: ${MODES[k]}</option>`).join('')}</select></td>
                <td class="p-2 text-center"><select data-sid="${esc(s.id)}" class="geo-sface border border-slate-300 rounded-lg px-2 py-1 text-[11px] font-bold" onchange="StaffGeoAdmin.sync(this)"><option value="">😊 as department</option><option value="on" ${o.face === true ? 'selected' : ''}>😊 On</option><option value="off" ${o.face === false ? 'selected' : ''}>😊 Off</option></select></td></tr>`;
        };
        $('geo-body').innerHTML = `<div class="text-[11px] font-bold rounded-xl p-3 ${br && br.geo ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}">${geoLine}</div>
            <div class="text-[11px] font-bold text-slate-500 mt-3">🏫 Campus: only inside the branch · 🚗 Field: anywhere, the place is saved · 🔀 Both: outside markings are allowed and shown as "outside" · 😊 Face: selfie + blink, checked against the registered face.<br>
            Choose a department's mode: its staff open below it, all ticked. Untick the ones who should not use it (they stay Off). Department modes apply to all branches; the staff lists are this branch (${esc(center())}).</div>
            <input id="geo-find" oninput="StaffGeoAdmin.filter()" placeholder="Search staff…" class="border border-slate-300 rounded-lg px-3 py-2 text-xs font-bold mt-3 w-full sm:w-64">
            <div class="mt-3 space-y-2">
            ${Object.keys(depts).sort().map(d => { const c = D[d] || { mode: 'off' }, here = depts[d].here; const onCount = here.filter(s => s.setting.mode !== 'off').length;
                return `<div class="geo-dept border border-slate-200 rounded-2xl overflow-hidden" data-dept="${esc(d)}">
                <div class="flex flex-wrap items-center gap-2 p-3 bg-slate-50">
                    <button onclick="StaffGeoAdmin.toggle(this)" class="text-slate-500 font-black w-6">${c.mode !== 'off' ? '▾' : '▸'}</button>
                    <div class="flex-1 min-w-[140px]"><div class="font-black uppercase text-xs">${esc(d)}</div><div class="text-[10px] font-bold text-slate-500">${here.length} here / ${depts[d].all} all · <span class="geo-oncount">${onCount}</span> on</div></div>
                    <select data-dept="${esc(d)}" class="geo-dmode border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold" onchange="StaffGeoAdmin.deptMode(this)">${opt(c.mode)}</select>
                    <label class="text-[11px] font-black text-slate-600 flex items-center gap-1">😊 <input type="checkbox" data-dept="${esc(d)}" class="geo-dface w-4 h-4" ${c.face ? 'checked' : ''}> Face</label>
                </div>
                <div class="geo-dlist ${c.mode !== 'off' ? '' : 'hidden'} p-2">
                    ${here.length ? `<div class="flex gap-2 mb-2"><button onclick="StaffGeoAdmin.all(this, true)" class="bg-white border border-slate-300 px-3 py-1 rounded-lg text-[10px] font-black uppercase">☑ Select all</button><button onclick="StaffGeoAdmin.all(this, false)" class="bg-white border border-slate-300 px-3 py-1 rounded-lg text-[10px] font-black uppercase">☐ Deselect all</button></div>
                    <div class="overflow-x-auto"><table class="w-full text-xs"><tbody>${here.map(s => personRow(s, d)).join('')}</tbody></table></div>`
                    : '<div class="text-[11px] font-bold text-slate-400 p-2">No staff of this department in this branch.</div>'}
                </div></div>`; }).join('')}
            </div>
            <button onclick="StaffGeoAdmin.save()" class="mt-4 w-full sm:w-auto bg-indigo-600 hover:bg-indigo-700 text-white px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest">💾 Save settings</button>`;
    }
    const box = (el) => el.closest('.geo-dept');
    function countOn(b) { const c = b.querySelector('.geo-oncount'); if (c) c.textContent = b.querySelectorAll('.geo-tick:checked').length; }
    function toggle(btn) { const l = box(btn).querySelector('.geo-dlist'); l.classList.toggle('hidden'); btn.textContent = l.classList.contains('hidden') ? '▸' : '▾'; }
    // a department gets a mode: open its staff, all ticked; Off: untick them
    function deptMode(sel) {
        const b = box(sel), on = sel.value !== 'off';
        b.querySelector('.geo-dlist').classList.toggle('hidden', !on);
        b.querySelector('button').textContent = on ? '▾' : '▸';
        b.querySelectorAll('.geo-tick').forEach(t => { t.checked = on; sync(t); });
        countOn(b);
    }
    function all(btn, on) { const b = box(btn); b.querySelectorAll('.geo-tick').forEach(t => { if (t.closest('tr').style.display !== 'none') { t.checked = on; sync(t); } }); countOn(b); }
    // the same person in another department: same tick / selects
    function sync(el) {
        const sid = el.dataset.sid, cls = el.classList.contains('geo-tick') ? 'geo-tick' : el.classList.contains('geo-smode') ? 'geo-smode' : 'geo-sface';
        document.querySelectorAll(`.${cls}[data-sid="${CSS.escape(sid)}"]`).forEach(x => { if (x === el) return; if (cls === 'geo-tick') { x.checked = el.checked; x.dataset.from = el.dataset.dept; } else x.value = el.value; });
        if (cls === 'geo-tick') el.dataset.from = el.dataset.dept;
        document.querySelectorAll('.geo-dept').forEach(countOn);
    }
    function filter() {
        const q = ($('geo-find').value || '').toLowerCase().trim();
        document.querySelectorAll('.geo-srow').forEach(r => { r.style.display = !q || r.dataset.name.includes(q) ? '' : 'none'; });
        if (q) document.querySelectorAll('.geo-dept').forEach(b => { const any = [...b.querySelectorAll('.geo-srow')].some(r => r.style.display !== 'none'); b.style.display = any ? '' : 'none'; if (any) b.querySelector('.geo-dlist').classList.remove('hidden'); });
        else document.querySelectorAll('.geo-dept').forEach(b => { b.style.display = ''; });
    }
    async function save() {
        const departments = {};
        document.querySelectorAll('.geo-dmode').forEach(s => { departments[s.dataset.dept] = { mode: s.value, face: false }; });
        document.querySelectorAll('.geo-dface').forEach(c => { if (departments[c.dataset.dept]) departments[c.dataset.dept].face = c.checked; });
        Object.keys(departments).forEach(k => { if (departments[k].mode === 'off' && !departments[k].face) delete departments[k]; });
        // the department setting a person would follow (first of their departments with a mode), same as the server
        const deptFor = (s) => { const d = s.depts.map(x => departments[x]).find(x => x && x.mode); return d || { mode: 'off', face: false }; };
        // staff of other branches keep their own settings
        const staff = {};
        Object.entries(CFG.overrides || {}).forEach(([id, v]) => { if (!branchStaff().some(s => s.id === id)) staff[id] = v; });
        const first = (cls, sid) => document.querySelector(`.${cls}[data-sid="${CSS.escape(sid)}"]`);
        branchStaff().forEach(s => {
            const tick = first('geo-tick', s.id); if (!tick) return;
            const own = first('geo-smode', s.id).value, face = first('geo-sface', s.id).value;
            const dep = deptFor(s), o = {};
            if (!tick.checked) { if (dep.mode !== 'off') o.mode = 'off'; }      // unticked: Off (nothing to save when the department is Off too)
            else if (own) o.mode = own;
            else if (dep.mode === 'off') {
                // ticked under a department whose mode comes second for this person: that department's mode
                const from = departments[tick.dataset.from || tick.dataset.dept];
                o.mode = from && from.mode !== 'off' ? from.mode : 'off';
            } else if (tick.dataset.from && departments[tick.dataset.from] && departments[tick.dataset.from].mode !== dep.mode && departments[tick.dataset.from].mode !== 'off') o.mode = departments[tick.dataset.from].mode;
            if (face) o.face = face === 'on';
            if (Object.keys(o).length) staff[s.id] = o;
        });
        try {
            const r = await api({ action: 'saveConfig', departments, staff });
            CFG = await api({ action: 'config' });
            renderSettings();
            const on = branchStaff().filter(s => s.setting.mode !== 'off').length;
            msg((r.departmentsSaved ? '✅ Saved.' : '✅ Saved for your branch staff. Department settings are changed by the owner only.') + ` ${on} staff of ${center()} now use geo attendance.`, 'ok');
        } catch (e) { msg(e.message); }
    }

    // ---------------- faces ----------------
    function renderFaces() {
        const list = branchStaff().filter(s => s.face);
        const pending = list.filter(s => s.face.status === 'pending').length;
        $('geo-body').innerHTML = `<div class="text-[11px] font-bold text-slate-500 mb-3">A staff member registers their face once in "My Attendance". Check the photo is really that person, then approve. Reset deletes the face: they register again.${pending ? ` <b class="text-amber-600">${pending} waiting.</b>` : ''}</div>
            ${list.length ? `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">${list.map(s => `<div class="border border-slate-200 rounded-2xl p-3 flex gap-3 items-center">
                <button onclick="StaffGeoAdmin.photo('${esc(s.face.photoId || '')}', '${esc(s.name).replace(/'/g, '')}')" class="w-14 h-14 rounded-xl bg-slate-100 text-2xl shrink-0" title="Show photo">🖼️</button>
                <div class="flex-1 min-w-0"><div class="font-black uppercase text-xs truncate">${esc(s.name)}</div><div class="text-[10px] text-slate-500 uppercase truncate">${esc(s.depts.join(', '))}</div>
                <div class="text-[10px] font-black uppercase mt-1 ${s.face.status === 'approved' ? 'text-emerald-600' : 'text-amber-600'}">${s.face.status === 'approved' ? '✅ Approved' : '⏳ Waiting'}</div></div>
                <div class="flex flex-col gap-1">${s.face.status !== 'approved' ? `<button onclick="StaffGeoAdmin.face('${esc(s.id)}', true)" class="bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase">Approve</button>` : ''}
                <button onclick="StaffGeoAdmin.face('${esc(s.id)}', false)" class="bg-rose-50 text-rose-600 border border-rose-200 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase">Reset</button></div></div>`).join('')}</div>`
                : '<div class="text-center py-8 text-xs font-black text-slate-400 uppercase">No face registered in this branch yet.</div>'}`;
    }
    async function face(staffId, approve) {
        if (!approve && !confirm('Delete this registered face? The staff member must register again.')) return;
        try { await api({ action: approve ? 'faceApprove' : 'faceReset', staffId }); CFG = await api({ action: 'config' }); renderFaces(); msg(approve ? '✅ Approved.' : 'Face deleted.', 'ok'); }
        catch (e) { msg(e.message); }
    }

    window.StaffGeoAdmin = { open, sub: showSub, report, excel, photo, save, filter, face, toggle, deptMode, all, sync };
})();
