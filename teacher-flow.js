// teacher-flow.js — "what's next" suggestions for a teacher's class day.
//  • after attendance is saved on the server → suggest the lesson planner of the same class (and the reverse)
//  • each suggestion is shown once; "Later" moves it to the Today list on the teacher portal
//  • only around the class time (15 min before start → 60 min after end); otherwise → Today list
//  • after the last class of the day (both done) → suggest the day report
// What is done today is remembered on this device, so most checks need no server read.
(function (g) {
    const iso = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const N = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const key = (c, s, sub) => `${N(c)}_${N(s)}_${N(sub)}`;          // same as the attendance "marked today" key
    const nowMins = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
    // "09:30", "9:30 AM", "01:00 PM" → minutes
    const toMins = (t) => {
        const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])?/); if (!m) return null;
        let h = +m[1]; const mi = +m[2], ap = (m[3] || '').toUpperCase();
        if (ap === 'PM' && h < 12) h += 12; if (ap === 'AM' && h === 12) h = 0;
        return h * 60 + mi;
    };
    let who = 'me';
    const store = () => 'minerva_tflow_' + who;
    function load() {
        try { const x = JSON.parse(localStorage.getItem(store()) || '{}'); if (x && x.date === iso()) return x; } catch (e) { }
        return { date: iso(), items: {}, sessions: null, shown: {} };
    }
    function save(x) { try { localStorage.setItem(store(), JSON.stringify(x)); } catch (e) { } }

    const TF = {
        key, norm: N, today: iso, toMins, nowMins,
        init(staff) { who = N(staff && staff.email) || 'me'; return TF; },
        mark(kind, c, s, sub) { const x = load(), k = key(c, s, sub); (x.items[k] = x.items[k] || {})[kind] = 1; save(x); },
        has(kind, c, s, sub) { const it = load().items[key(c, s, sub)]; return !!(it && it[kind]); },
        // today's classes of this teacher: [{ c, s, sub, start, end }] (minutes)
        setSessions(list) {
            const x = load();
            x.sessions = (list || []).filter(t => t && t.c && t.sub && t.start != null && t.end != null)
                .map(t => ({ c: String(t.c), s: String(t.s || ''), sub: String(t.sub), start: +t.start, end: +t.end, sub_: !!t.isSub }));
            save(x);
        },
        sessions() { return load().sessions || []; },
        sessionFor(c, s, sub) {
            const k = key(c, s, sub), now = nowMins();
            const mine = TF.sessions().filter(t => key(t.c, t.s, t.sub) === k);
            if (!mine.length) return null;
            return mine.slice().sort((a, b) => Math.abs((a.start + a.end) / 2 - now) - Math.abs((b.start + b.end) / 2 - now))[0];
        },
        inWindow(sess) { const n = nowMins(); return !!sess && n >= sess.start - 15 && n <= sess.end + 60; },
        isLast(sess) { return !!sess && TF.sessions().every(t => t.end <= sess.end); },
        wasShown(id) { return !!load().shown[id]; },
        setShown(id) { const x = load(); x.shown[id] = 1; save(x); },

        // the card: { id, icon, title, text, go: { label, href }, waitFor: '#modal-id' }
        card(o) {
            if (!o || (o.id && TF.wasShown(o.id))) return;
            if (o.id) TF.setShown(o.id);
            const show = () => {
                const old = document.getElementById('tf-card'); if (old) old.remove();
                const esc = (x) => String(x || '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
                // a clear popup in the middle of the screen (dark background), big buttons for a phone
                const el = document.createElement('div');
                el.id = 'tf-card';
                el.setAttribute('role', 'dialog');
                el.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.72);display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit;';
                el.innerHTML = `<div style="background:#fff;border-radius:24px;width:min(420px,100%);box-shadow:0 25px 60px rgba(0,0,0,.45);overflow:hidden;text-align:center">
                        <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:22px 18px 18px">
                            <div style="font-size:46px;line-height:1">${esc(o.icon || '✅')}</div>
                            <div style="font-weight:900;font-size:18px;color:#fff;margin-top:10px;line-height:1.3">${esc(o.title)}</div>
                        </div>
                        <div style="padding:18px">
                            ${o.text ? `<div style="font-weight:800;font-size:15px;color:#1e293b;line-height:1.45">${esc(o.text)}</div>` : ''}
                            ${o.go ? `<a id="tf-go" href="${esc(o.go.href)}" style="display:block;margin-top:16px;background:#4f46e5;color:#fff;font-weight:900;font-size:16px;padding:16px;border-radius:16px;text-decoration:none;box-shadow:0 8px 20px rgba(79,70,229,.4)">${esc(o.go.label)}</a>` : ''}
                            <button id="tf-later" type="button" style="display:block;width:100%;margin-top:10px;background:#f1f5f9;color:#475569;font-weight:900;font-size:14px;padding:13px;border-radius:14px;border:0;cursor:pointer">${o.go ? 'Later' : 'OK'}</button>
                        </div></div>`;
                document.body.appendChild(el);
                el.querySelector('#tf-later').onclick = () => el.remove();
                el.addEventListener('click', (e) => { if (e.target === el) el.remove(); });
            };
            // wait until a "saved" popup on the page is closed, so the card is not hidden behind it
            const blocked = () => { const m = o.waitFor && document.querySelector(o.waitFor); if (!m) return false; const st = getComputedStyle(m); return st.display !== 'none' && !m.classList.contains('hidden'); };
            if (!blocked()) return show();
            const t = setInterval(() => { if (!blocked()) { clearInterval(t); show(); } }, 400);
            setTimeout(() => clearInterval(t), 10 * 60 * 1000);
        },

        // after one side (attendance / planner) is saved for today: decide the next suggestion
        // o = { from: 'att'|'plan', c, s, sub, otherDone: async () => bool, otherHref, waitFor }
        async next(o) {
            const { from, c, s, sub } = o;
            TF.mark(from, c, s, sub);
            const other = from === 'att' ? 'plan' : 'att';
            const sess = TF.sessionFor(c, s, sub);
            let otherDone = TF.has(other, c, s, sub) || !!o.noOther;
            if (!otherDone && o.otherDone) { try { otherDone = !!(await o.otherDone()); } catch (e) { otherDone = false; } if (otherDone) TF.mark(other, c, s, sub); }
            const label = `${c} ${s} · ${sub}`.replace(/\s+/g, ' ').trim();
            const thanks = from === 'att' ? 'Attendance saved — thanks!' : 'Lesson planner saved — thanks!';
            if (!otherDone) {          // always straight to the other page (attendance / planner) of this class
                const late = sess && !TF.inWindow(sess);
                return TF.card({ id: `${from}>${other}|${key(c, s, sub)}`, icon: '✅', title: thanks, waitFor: o.waitFor,
                    text: `Next: ${other === 'plan' ? 'fill the lesson planner' : 'mark attendance'} for ${label}${late ? ' (still pending)' : ''}.`,
                    go: { label: other === 'plan' ? '📘 Open lesson planner →' : '📋 Mark attendance →', href: o.otherHref } });
            }
            if (!(sess && TF.isLast(sess) && !TF.has('report', 'day', '', ''))) {
                return TF.card({ id: `both|${key(c, s, sub)}`, icon: '✅', title: thanks, waitFor: o.waitFor, text: `Attendance and lesson planner are both done for ${label}.` });
            }
            {
                return TF.card({ id: 'report|' + iso(), icon: '🌇', title: `${thanks} That was your last class today.`, waitFor: o.waitFor,
                    text: 'Your day report is ready — lesson planner entries and duties are already filled in. Add anything extra and save.',
                    go: { label: '📝 Open day report →', href: 'teacher-daily-report.html' } });
            }
        },

        // ?open=CLASS|SECTION|SUBJECT on the page link
        openParam() {
            try {
                const v = new URLSearchParams(location.search).get('open'); if (!v) return null;
                const [c, s, sub] = v.split('|'); return c && sub ? { c, s: s || '', sub } : null;
            } catch (e) { return null; }
        },
        clearOpenParam() { try { const u = new URL(location.href); u.searchParams.delete('open'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (e) { } },
        link(page, c, s, sub) { return `${page}?open=${encodeURIComponent([c, s, sub].join('|'))}`; }
    };
    g.TeacherFlow = TF;
})(window);
