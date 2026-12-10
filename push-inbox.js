// 🔔 Notification history in the teacher and student portals: the phone alerts of the last 3 days.
// The server keeps one copy of every alert in "push_log" ({ at, title, body, link, kind, to: [emails, group names] })
// and deletes it after 3 days (functions/push.js). Here:
//   MinervaInbox.mount(button, { keys: [my email, my groups], badge: true })
// Reads: nothing until needed. With badge: ONE read (a count) when the portal opens. Opening the list reads the
// alerts only when that count changed since last time; otherwise the list saved on this device is shown.
(function (g) {
    'use strict';
    const DAYS = 3, MAX_KEYS = 30;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const when = (t) => {
        const d = new Date(t), now = new Date(), mins = Math.round((now - d) / 60000);
        if (mins < 1) return 'just now'; if (mins < 60) return mins + ' min ago';
        const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = Math.round((day(now) - day(d)) / 86400000);
        const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        return diff === 0 ? 'Today ' + hm : diff === 1 ? 'Yesterday ' + hm : d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }) + ' ' + hm;
    };

    let st = null;   // { db, keys, badge, button, cacheKey }
    const fresh = (items) => (items || []).filter(x => x.at >= Date.now() - DAYS * 86400000).sort((a, b) => b.at - a.at);
    const load = () => { try { const c = JSON.parse(localStorage.getItem(st.cacheKey) || 'null'); if (c && Array.isArray(c.items)) return c; } catch (e) { } return { items: [], count: -1, seenAt: 0 }; };
    const keep = (c) => { try { localStorage.setItem(st.cacheKey, JSON.stringify(c)); } catch (e) { } };
    const query = () => st.db.collection('push_log').where('to', 'array-contains-any', st.keys);

    function setBadge(n) {
        if (!st || !st.badge || !st.button) return;
        let b = st.button.querySelector('[data-inbox-n]');
        if (!b) { b = document.createElement('span'); b.dataset.inboxN = '1'; b.className = 'absolute -top-1.5 -right-1.5 min-w-[1.25rem] h-5 px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center shadow'; st.button.appendChild(b); }
        b.textContent = n > 9 ? '9+' : String(n);
        b.style.display = n > 0 ? '' : 'none';
    }
    const unread = (c) => fresh(c.items).filter(x => x.at > (c.seenAt || 0)).length;

    // the alerts: from this device when nothing changed on the server, else read again (only this person's alerts)
    let lastCount = null, lastCountAt = 0;     // the count read in the last minute is reused (no second read)
    async function countNow() {
        if (lastCount !== null && Date.now() - lastCountAt < 60000) return lastCount;
        lastCount = (await query().count().get()).data().count; lastCountAt = Date.now(); return lastCount;
    }
    async function items(force) {
        const c = load();
        let count = null;
        try { count = await countNow(); } catch (e) { console.warn('[inbox] count', e); }
        // same count and read in the last 6 hours (old alerts are deleted every 6 hours): the saved list is current
        if (!force && count !== null && count === c.count && Date.now() - (c.readAt || 0) < 6 * 3600000) return { c, list: fresh(c.items) };
        try {
            const snap = await query().get();
            c.items = fresh(snap.docs.map(d => { const x = d.data(); return { id: d.id, at: x.at || 0, title: x.title || '', body: x.body || '', link: x.link || '' }; }));
            c.count = count !== null ? count : snap.size; c.readAt = Date.now();
            keep(c);
        } catch (e) { console.warn('[inbox] read', e); if (!c.items.length) throw e; }
        return { c, list: fresh(c.items) };
    }

    // badge: one count read when the portal opens; the list itself is read only when the count changed
    async function check() {
        if (!st || !st.badge) return;
        const c = load();
        setBadge(unread(c));
        try {
            const n = await countNow();
            if (n !== c.count || Date.now() - (c.readAt || 0) >= 6 * 3600000) { const r = await items(true); setBadge(unread(r.c)); }
        } catch (e) { console.warn('[inbox] badge', e); }
    }

    async function open() {
        if (!st) return;
        const old = document.getElementById('inbox-modal'); if (old) old.remove();
        const m = document.createElement('div'); m.id = 'inbox-modal';
        m.className = 'fixed inset-0 bg-slate-900/70 backdrop-blur-sm z-[9000] flex items-start sm:items-center justify-center p-3 sm:p-4';
        m.innerHTML = `<div class="bg-white w-full max-w-lg rounded-3xl shadow-2xl flex flex-col max-h-[88vh] mt-10 sm:mt-0">
            <div class="p-4 sm:p-5 border-b border-slate-100 flex items-start justify-between gap-3">
              <div><div class="text-[10px] font-black uppercase tracking-widest text-indigo-600">Last ${DAYS} days</div>
              <h3 class="text-lg font-black text-slate-900">🔔 Notifications</h3></div>
              <button type="button" data-x class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 hover:bg-rose-100 font-black">✕</button></div>
            <div data-body class="p-3 sm:p-4 overflow-y-auto flex-1 text-sm font-bold text-slate-400">Loading…</div></div>`;
        document.body.appendChild(m);
        m.querySelector('[data-x]').onclick = () => m.remove();
        m.onclick = (e) => { if (e.target === m) m.remove(); };
        const body = m.querySelector('[data-body]');
        let r;
        try { r = await items(false); }
        catch (e) { body.innerHTML = `<div class="text-rose-700 p-2">Could not load notifications. Check the internet and try again.</div>`; return; }
        const seenAt = r.c.seenAt || 0;
        body.innerHTML = r.list.length ? r.list.map(x => `
            <a ${x.link ? `href="${esc(x.link)}"` : ''} class="block rounded-2xl border ${x.at > seenAt ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-100 bg-white'} p-3 mb-2 ${x.link ? 'hover:border-indigo-400 cursor-pointer' : ''}">
              <div class="flex items-start justify-between gap-2">
                <div class="text-[13px] font-black text-slate-900">${x.at > seenAt ? '<span class="inline-block w-2 h-2 rounded-full bg-indigo-600 mr-1.5 align-middle"></span>' : ''}${esc(x.title)}</div>
                <div class="text-[10px] font-black text-slate-400 whitespace-nowrap">${when(x.at)}</div></div>
              ${x.body ? `<div class="text-[12px] font-semibold text-slate-600 mt-1 leading-snug">${esc(x.body)}</div>` : ''}
              ${x.link ? '<div class="text-[10px] font-black text-indigo-600 mt-1">Open ›</div>' : ''}
            </a>`).join('') : `<div class="text-center py-10"><div class="text-3xl">🔕</div><div class="text-xs font-black uppercase tracking-widest text-slate-400 mt-2">No notifications in the last ${DAYS} days</div></div>`;
        // everything shown counts as seen
        r.c.seenAt = Math.max(seenAt, ...r.list.map(x => x.at), Date.now()); keep(r.c); setBadge(0);
    }

    // button: the 🔔 element; o.keys: the email and group names this person's alerts are sent to
    function mount(button, o) {
        if (!button || !o || !o.db) return;
        const keys = [...new Set((o.keys || []).filter(Boolean).map(k => String(k).includes('@') ? String(k).toLowerCase().trim() : String(k)))].slice(0, MAX_KEYS);
        if (!keys.length) return;
        st = { db: o.db, keys, badge: !!o.badge, button, cacheKey: 'minervaInbox:' + keys.slice().sort().join('|') };
        button.style.position = button.style.position || 'relative';
        button.onclick = open;
        button.classList.remove('hidden');
        check();
    }

    g.MinervaInbox = { mount, open, check };
})(window);
