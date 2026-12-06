// =====================================================================================
// TEACHER & STUDENT PAGES — branch + academic session from Manage Branches (admin-branches.html)
// Every teacher / student page used "Ghumarwin = no prefix, others = <branch>_", which only fits the
// 2026-27 data. This reads the branches (with their sessions and data prefixes) like the exam pages do:
//   MinervaStaffCtx.prefix(center)     -> data prefix of the branch's CURRENT session ("" / "dharamshala_" / "ghumarwin_2027_28_")
//   MinervaStaffCtx.coll(name, center) -> collection name (rooms: branch prefix; everything else: session prefix)
//   MinervaStaffCtx.label(center)      -> { branch: "Ghumarwin", session: "2026-27" } for display
// Synchronous: uses the branches saved in this browser (minerva-context.js cache). In the background the
// branches are read again (2–3 small docs, at most every 30 minutes); if the current session changed,
// the page reloads once so it shows the new session's data.
// Needs: minerva-context.js (loaded before this file), firebase (for the background refresh).
// =====================================================================================
(function (g) {
    const CACHE_KEY = 'minervaContextBranches_v1', LAST_KEY = 'minervaStaffCtxCheckedAt', RELOAD_KEY = 'minervaStaffCtxReloaded';
    const EVERY_MS = 30 * 60 * 1000;
    const used = {};                       // center -> prefix this page has used

    const up = (c) => String(c || 'GHUMARWIN').toUpperCase().trim();
    const legacy = (c) => up(c) === 'GHUMARWIN' ? '' : up(c).toLowerCase() + '_';
    function cached() { try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); return Array.isArray(c) ? c : []; } catch (e) { return []; } }
    function branchOf(center, list) { return g.MinervaContext ? MinervaContext.findBranch(list || cached(), up(center)) : null; }

    function compute(center, list) {
        const M = g.MinervaContext, b = branchOf(center, list);
        if (!M || !b) return legacy(center);
        const s = M.currentSession(b).session;
        return s ? M.sessionDataPrefix(b, s) : legacy(center);
    }
    function prefix(center) {
        const p = compute(center);
        used[up(center)] = p;
        return p;
    }
    function coll(name, center) {
        if (name === 'infrastructure_rooms') {
            const b = branchOf(center);
            return (b && g.MinervaContext ? MinervaContext.branchDataPrefix(b) : legacy(center)) + name;
        }
        return prefix(center) + name;
    }
    function label(center) {
        const b = branchOf(center), M = g.MinervaContext;
        const cur = b && M ? M.currentSession(b) : null;
        return { branch: (b && (b.name || b.code)) || up(center), session: (cur && cur.session && cur.session.name) || '', warning: (cur && cur.warning) || '' };
    }

    // background: read the branches again; reload once when this page used an old session
    async function refresh(force) {
        try {
            if (!g.firebase || !firebase.apps || !firebase.apps.length || !g.MinervaContext) return;
            const last = Number(localStorage.getItem(LAST_KEY) || 0);
            if (!force && cached().length && Date.now() - last < EVERY_MS) return;
            const list = await MinervaContext.loadBranches(firebase.firestore());   // also saves the cache
            localStorage.setItem(LAST_KEY, String(Date.now()));
            const changed = Object.keys(used).some(c => compute(c, list) !== used[c]);
            if (changed && !sessionStorage.getItem(RELOAD_KEY)) { sessionStorage.setItem(RELOAD_KEY, '1'); location.reload(); }
        } catch (e) { console.warn('branches not refreshed', e); }
    }
    // before a first query that must be right (login): read the branches if this browser has none / old ones
    async function ready() {
        try {
            if (!g.firebase || !firebase.apps || !firebase.apps.length || !g.MinervaContext) return;
            const last = Number(localStorage.getItem(LAST_KEY) || 0);
            if (cached().length && Date.now() - last < EVERY_MS) return;
            await MinervaContext.loadBranches(firebase.firestore());
            localStorage.setItem(LAST_KEY, String(Date.now()));
        } catch (e) { console.warn('branches not loaded', e); }
    }
    // holidays / events that have not ended (one small query; shared by the teacher pages for 10 minutes in this tab)
    async function holidays(db, center) {
        const today = g.MinervaDateRules ? MinervaDateRules.localIso(new Date()) : new Date().toISOString().slice(0, 10);
        const key = 'minervaHolidays|' + prefix(center) + '|' + today;
        try { const c = JSON.parse(sessionStorage.getItem(key) || 'null'); if (c && Date.now() - c.at < 10 * 60 * 1000) return c.list; } catch (e) { }
        const snap = await db.collection(coll('school_holidays', center)).where('endDate', '>=', today).get();
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(h => h.status !== 'CANCELLED');
        try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), list })); } catch (e) { }
        return list;
    }
    if (typeof window !== 'undefined') window.addEventListener('load', () => setTimeout(() => refresh(false), 1500));

    g.MinervaStaffCtx = { prefix, coll, label, refresh, ready, holidays };
})(typeof window !== 'undefined' ? window : globalThis);
