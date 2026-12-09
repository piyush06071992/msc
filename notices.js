// =====================================================================================
// NOTICE BOARD — meetings + announcements, shared by admin-meetings.html, teacher-portal.html, student-portal.html
// -------------------------------------------------------------------------------------
// One collection "notices" (all branches, not per session). Each notice keeps a list `keys` naming who
// receives it, so a portal finds its notices with ONE query (array-contains-any, no extra index):
//   staff  : ST|ALL|<BRANCH>   whole staff of a branch      ST|D|<BRANCH>|<DEPT>   a department
//            ST|P|<email>      one person (also the meeting host and everyone given an action item)
//   student: SU|ALL|<BRANCH>   whole branch   SU|C|<BRANCH>|<CLASS>   a class   SU|S|<BRANCH>|<CLASS>|<SEC>   a section
// Expiry: a notice is shown until the end of `expiresOn`; one week later the server deletes it and its files
// (functions/notices.js). Meetings with minutes / action items keep their text (files removed, keys emptied).
// Seen / attending: notices/<id>/acks/<who>  — the person's own answer is also kept in this browser.
// =====================================================================================
(function (g) {
    const COLL = 'notices';
    const WEEK = 7 * 86400000;
    const up = (x) => String(x == null ? '' : x).toUpperCase().trim();
    const code = (x) => up(x).replace(/[^A-Z0-9_]/g, '_');
    const low = (x) => String(x == null ? '' : x).toLowerCase().trim();
    const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const localIso = (d) => { const x = d || new Date(); return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const depts = (s) => String(s || '').split(',').map(up).filter(Boolean);
    // class / section in a tolerant form ("Class 12th" = "12", "S-27 (+2-JEE Adv)" = "S272JEEADV"), so a small spelling
    // difference between Class & Section and the student's record still delivers the notice
    const nCls = (x) => { const v = up(x).replace(/[^A-Z0-9]/g, '').replace(/^CLASS/, ''); const m = v.match(/^(\d+)(TH|ST|ND|RD)?$/); return m ? m[1] : v; };
    const nSec = (x) => up(x).replace(/[^A-Z0-9]/g, '');

    // ---------- who receives it ----------
    // audience: { branches:[..], staff:{ mode:'NONE'|'ALL'|'CHOOSE', depts:[..], persons:[{email,name}] },
    //             students:{ mode:'NONE'|'ALL'|'CHOOSE', classes:['BR|11'], sections:['BR|11|A'] } }
    function keysFor(a, extraEmails) {
        const k = new Set(), br = (a.branches || []).map(code);
        const st = a.staff || {}, su = a.students || {};
        if (st.mode === 'ALL') br.forEach(b => k.add('ST|ALL|' + b));
        if (st.mode === 'CHOOSE') {
            (st.depts || []).forEach(d => br.forEach(b => k.add('ST|D|' + b + '|' + up(d))));
            (st.persons || []).forEach(p => p && p.email && k.add('ST|P|' + low(p.email)));
        }
        if (su.mode === 'ALL') br.forEach(b => k.add('SU|ALL|' + b));
        if (su.mode === 'CHOOSE') {
            (su.classes || []).forEach(c => { const [b, cl] = String(c).split('|'); k.add('SU|C|' + code(b) + '|' + up(cl)); k.add('SU|c|' + code(b) + '|' + nCls(cl)); });
            (su.sections || []).forEach(s => { const [b, cl, se] = String(s).split('|'); k.add('SU|S|' + code(b) + '|' + up(cl) + '|' + up(se)); k.add('SU|s|' + code(b) + '|' + nCls(cl) + '|' + nSec(se)); });
        }
        (extraEmails || []).forEach(e => e && k.add('ST|P|' + low(e)));
        return [...k];
    }
    // a teacher: { center, dept, email }   (a staff member with no branch gets the notices of every branch they are named in)
    function staffKeys(s, allBranches) {
        const brs = s.center ? [code(s.center)] : (allBranches || []).map(code);
        const k = new Set(['ST|P|' + low(s.email)]);
        brs.forEach(b => { k.add('ST|ALL|' + b); depts(s.dept).forEach(d => k.add('ST|D|' + b + '|' + d)); });
        return [...k].slice(0, 30);
    }
    // a student: { center, className, section, additionalSections:[..] }
    function studentKeys(s) {
        const b = code(s.center || 'GHUMARWIN'), k = new Set(['SU|ALL|' + b]);
        const add = (cl, se) => { if (!cl) return; k.add('SU|c|' + b + '|' + nCls(cl)); if (se) k.add('SU|s|' + b + '|' + nCls(cl) + '|' + nSec(se));
            k.add('SU|C|' + b + '|' + up(cl)); if (se) k.add('SU|S|' + b + '|' + up(cl) + '|' + up(se)); };
        add(s.className, s.section);
        // extra sections are section names of the student's own class ("CLASS|SECTION" also accepted)
        (s.additionalSections || []).forEach(x => { if (typeof x === 'string') { const p = x.split('|'); add(p.length > 1 ? p[0] : s.className, p.length > 1 ? p[1] : x); } else if (x) add(x.className || s.className, x.section || x.sectionName); });
        return [...k].slice(0, 30);
    }

    // ---------- dates ----------
    // end of the day `iso` in India (the server uses the same rule)
    const endOfDay = (iso) => Date.parse(iso + 'T23:59:59+05:30');
    const isExpired = (n, now) => !!n.expiresOn && (now || Date.now()) > endOfDay(n.expiresOn);
    // a meeting leaves the portals the day after it is held (its notice stays on the admin page till it expires),
    // unless one of its action items is still due
    const meetingOver = (n) => n.kind === 'MEETING' && !!n.date && n.date < localIso() && !(n.actions || []).some(a => a.due && a.due >= localIso() && !a.done);
    const isLive = (n, now) => !n.archived && !isExpired(n, now) && !meetingOver(n) && (!n.showFrom || n.showFrom <= localIso());
    // meetings: from the day after the meeting (or after the last action item's due date)
    function defaultExpiry(n) {
        const d = n.kind === 'MEETING' && n.date ? n.date : localIso();
        const plus = (iso, days) => { const x = new Date(iso + 'T12:00:00'); x.setDate(x.getDate() + days); return localIso(x); };
        let e = n.kind === 'MEETING' ? plus(d, 1) : plus(d, 7);
        (n.actions || []).forEach(a => { if (a.due && a.due > e) e = a.due; });
        return e;
    }
    const RANK = { URGENT: 0, IMPORTANT: 1, NORMAL: 2 };
    // urgent first, then a meeting today / soon, then newest
    function sort(list) {
        const today = localIso();
        return list.slice().sort((a, b) => (RANK[a.priority] ?? 2) - (RANK[b.priority] ?? 2)
            || ((b.kind === 'MEETING' && b.date >= today) - (a.kind === 'MEETING' && a.date >= today))
            || ((a.kind === 'MEETING' && b.kind === 'MEETING' && a.date >= today && b.date >= today) ? String(a.date + a.startTime).localeCompare(b.date + b.startTime) : 0)
            || (b.createdAt || 0) - (a.createdAt || 0));
    }

    // ---------- portal: my notices (one query, kept 5 minutes in this tab) ----------
    async function forMe(db, keys, opts) {
        const o = opts || {}, ck = 'minervaNotices|' + keys.join(',');
        if (!o.force) { try { const c = JSON.parse(sessionStorage.getItem(ck) || 'null'); if (c && Date.now() - c.at < 2 * 60000) return c.list; } catch (e) { } }
        const snap = await db.collection(COLL).where('keys', 'array-contains-any', keys.slice(0, 30)).get();
        const list = sort(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(n => isLive(n)));
        try { sessionStorage.setItem(ck, JSON.stringify({ at: Date.now(), list })); } catch (e) { }
        return list;
    }
    function forget() { try { Object.keys(sessionStorage).filter(k => k.startsWith('minervaNotices|')).forEach(k => sessionStorage.removeItem(k)); } catch (e) { } }

    // ---------- seen / attending ----------
    const ACK_LS = 'minervaNoticeAcks';
    const ackMap = () => { try { return JSON.parse(localStorage.getItem(ACK_LS) || '{}'); } catch (e) { return {}; } };
    function localAck(id, who) { return ackMap()[id + '|' + who] || null; }
    function keepAck(id, who, v) {
        const m = ackMap(); m[id + '|' + who] = v;
        const ks = Object.keys(m); if (ks.length > 400) ks.slice(0, ks.length - 400).forEach(k => delete m[k]);
        try { localStorage.setItem(ACK_LS, JSON.stringify(m)); } catch (e) { }
    }
    // who: 'st_<email>' / 'su_<studentId>';  info: { name, kind:'staff'|'student', branch, dept, cls, sec }
    async function ack(db, id, who, info, status, reason) {
        const v = { status: status || 'SEEN', reason: reason || '', at: Date.now() };
        await db.collection(COLL).doc(id).collection('acks').doc(who).set({ ...info, ...v }, { merge: true });
        keepAck(id, who, v);
        return v;
    }
    // my answer: from this browser, or one read (then kept)
    async function myAck(db, id, who) {
        const l = localAck(id, who); if (l) return l;
        try { const d = await db.collection(COLL).doc(id).collection('acks').doc(who).get(); if (d.exists) { const v = { status: d.data().status, reason: d.data().reason || '', at: d.data().at }; keepAck(id, who, v); return v; } } catch (e) { }
        return null;
    }
    // mark an action item done (or not done) — the notice's list is changed in a transaction
    async function setActionDone(db, id, actionId, done, byName) {
        const ref = db.collection(COLL).doc(id);
        await db.runTransaction(async (t) => {
            const d = await t.get(ref); if (!d.exists) throw new Error('Notice not found');
            const actions = (d.data().actions || []).map(a => a.id === actionId ? { ...a, done: !!done, doneAt: done ? Date.now() : null, doneBy: done ? (byName || '') : '' } : a);
            t.update(ref, { actions });
        });
        forget();
    }
    // open action items given to this email
    function myActions(list, email) {
        const e = low(email), out = [];
        (list || []).forEach(n => (n.actions || []).forEach(a => { if (low(a.email) === e && !a.done) out.push({ notice: n, action: a }); }));
        return out.sort((x, y) => String(x.action.due || '9').localeCompare(String(y.action.due || '9')));
    }

    // ---------- display ----------
    const PRI = {
        URGENT: { label: '🚨 Urgent', chip: 'bg-rose-600 text-white border-rose-600', card: 'border-rose-300 bg-rose-50', bar: 'bg-rose-500' },
        IMPORTANT: { label: '⭐ Important', chip: 'bg-amber-100 text-amber-800 border-amber-300', card: 'border-amber-300 bg-amber-50', bar: 'bg-amber-500' },
        NORMAL: { label: '', chip: '', card: '', bar: '' }
    };
    const KIND = {
        MEETING: { icon: '📅', label: 'Meeting', chip: 'bg-sky-100 text-sky-800 border-sky-300', card: 'border-sky-200 bg-sky-50', bar: 'bg-sky-500' },
        ANNOUNCEMENT: { icon: '📢', label: 'Announcement', chip: 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-300', card: 'border-fuchsia-200 bg-fuchsia-50', bar: 'bg-fuchsia-500' }
    };
    function t12(t) { if (!t) return ''; const [h, m] = String(t).split(':').map(Number); return `${(h % 12) || 12}:${String(m || 0).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; }
    function niceDate(iso) {
        if (!iso) return ''; const today = localIso(), d = new Date(iso + 'T12:00:00');
        const tm = new Date(); tm.setDate(tm.getDate() + 1);
        if (iso === today) return 'Today'; if (iso === localIso(tm)) return 'Tomorrow';
        return d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });
    }
    function whenText(n) {
        if (n.kind !== 'MEETING') return 'Till ' + niceDate(n.expiresOn);
        return `${niceDate(n.date)} · ${t12(n.startTime)}${n.endTime ? ' – ' + t12(n.endTime) : ''}`;
    }
    const placeText = (n) => n.room && n.room.name ? n.room.name + (n.room.branch && (n.branches || []).length > 1 ? ' (' + n.room.branch + ')' : '') : (n.place || '');
    const isImage = (a) => /^image\//.test(a.type || '') || /\.(jpe?g|png|webp|gif)$/i.test(a.name || '');

    // shrink a photo before upload (long side 1600 px, JPEG) — a 4 MB phone photo becomes ~200 KB
    async function shrinkImage(file, max) {
        if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
        const M = max || 1600;
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
        const r = Math.min(1, M / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
        const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.8));
        if (!blob || blob.size >= file.size) return file;
        return new File([blob], file.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg', { type: 'image/jpeg' });
    }

    // meeting points: 'ALL' = everyone sees them before the meeting; 'LIVE' = the admin shows them one by one during
    // the meeting (pointsShown = how many are shown so far). After the meeting day all are shown.
    function visiblePoints(n) {
        const pts = n.points || [];
        if (n.pointsMode !== 'LIVE' || (n.date && n.date < localIso())) return { list: pts, hidden: 0, live: false };
        const k = Math.max(0, Math.min(pts.length, Number(n.pointsShown) || 0));
        return { list: pts.slice(0, k), hidden: pts.length - k, live: true };
    }
    g.MinervaNotices = { COLL, visiblePoints, WEEK, keysFor, staffKeys, studentKeys, endOfDay, isExpired, isLive, defaultExpiry, sort, forMe, forget,
        ack, myAck, localAck, setActionDone, myActions, PRI, KIND, t12, niceDate, whenText, placeText, isImage, shrinkImage, esc, up, code, low, localIso, depts };
})(typeof window !== 'undefined' ? window : globalThis);
