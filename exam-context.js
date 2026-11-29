// =====================================================================================
// EXAM PAGES — branch & session (from admin-branches.html, via minerva-context.js)
// Fills the branch list (📍) with every branch from admin-branches and adds a session list next
// to it. Admin can switch both (kept for this tab); delegated staff and teachers stay on their own
// branch and its current session. A branch / session with no data yet simply shows empty pages.
//   ExamCtx.coll(name)    -> collection name for the selected branch + session
//   ExamCtx.prefix()      -> data prefix of the selected branch + session ("" / "dharamshala_" / "ghumarwin_2027_28_")
//   ExamCtx.prefixOf(code)-> data prefix of another branch's current session (cross-branch views)
// Needs: minerva-context.js, db, activeCenter (page global).
// =====================================================================================
(function () {
    const C = { ready: false, branches: [], branch: null, session: null };
    window.ExamCtx = C;
    const legacy = (name) => (typeof activeCenter === 'undefined' || activeCenter === 'GHUMARWIN') ? name : activeCenter.toLowerCase() + '_' + name;

    C.coll = function (name) {
        if (!C.ready || !window.MinervaContext) return legacy(name);
        return MinervaContext.collectionName(name, C.branch, C.session);
    };
    C.prefix = function () { const n = C.coll('x'); return n.slice(0, -1); };
    C.prefixOf = function (code) {
        if (!C.ready) return String(code).toUpperCase() === 'GHUMARWIN' ? '' : String(code).toLowerCase() + '_';
        const b = MinervaContext.findBranch(C.branches, code);
        const s = MinervaContext.currentSession(b).session;
        return MinervaContext.sessionDataPrefix(b, s);
    };

    // canSwitch: admin (branch + session); otherwise fixed to own branch, current session
    C.init = async function (opts) {
        opts = opts || {};
        try {
            C.branches = await MinervaContext.loadBranches(db);
        } catch (e) { C.branches = []; }
        const code = String(activeCenter || 'GHUMARWIN').toUpperCase();
        C.branch = MinervaContext.findBranch(C.branches, code);
        const pick = opts.canSwitch ? MinervaContext.adminSelectedSession(C.branch) : MinervaContext.currentSession(C.branch);
        C.session = pick.session || null;
        C.warning = pick.warning || '';
        C.ready = !!(C.branch && C.session);
        fillSelects(opts);
        return C;
    };

    function fillSelects(opts) {
        const sel = document.getElementById(opts.branchSelectId || 'global-center-switch');
        if (sel) {
            const list = C.branches.length ? C.branches : [{ code: 'GHUMARWIN', name: 'Ghumarwin' }, { code: 'DHARAMSHALA', name: 'Dharamshala' }];
            const cur = String(activeCenter || '').toUpperCase();
            sel.innerHTML = list.map(b => {
                const code = MinervaContext.branchCode(b);
                const off = b.status && String(b.status).toUpperCase() === 'INACTIVE';
                return `<option value="${code}" ${code === cur ? 'selected' : ''}>📍 ${String(b.name || code)}${off ? ' (inactive)' : ''}</option>`;
            }).join('');
            if (!list.some(b => MinervaContext.branchCode(b) === cur)) sel.insertAdjacentHTML('afterbegin', `<option value="${cur}" selected>📍 ${cur}</option>`);
            if (!opts.canSwitch) sel.disabled = true;
        }
        // session list next to the branch list
        if (!sel) return;
        let ss = document.getElementById('global-session-switch');
        if (!ss) {
            ss = document.createElement('select');
            ss.id = 'global-session-switch';
            ss.className = sel.className.replace(/\bw-\S+/g, '') + ' ml-1';
            ss.title = 'Academic session';
            ss.onchange = () => { MinervaContext.setAdminSelectedSession(ss.value); window.location.reload(); };
            sel.insertAdjacentElement('afterend', ss);
        }
        const sessions = C.branch ? MinervaContext.sessionsForSwitcher(C.branch) : [];
        const curId = C.session && C.session.id;
        const nowId = C.branch ? ((MinervaContext.currentSession(C.branch).session || {}).id) : null;
        ss.innerHTML = sessions.length ? sessions.map(s => `<option value="${s.id}" ${s.id === curId ? 'selected' : ''}>🗓 ${s.name}${s.id === nowId ? ' (current)' : ''}</option>`).join('') : '<option>🗓 —</option>';
        ss.disabled = !opts.canSwitch || sessions.length < 2;
        if (curId && nowId && curId !== nowId) {
            ss.classList.add('ring-2', 'ring-amber-400');
            ss.title = 'You are viewing a session that is not the current one';
        }
    }

    // admin changing the branch: open the new branch on its current session
    C.switchBranch = function (code) {
        sessionStorage.setItem('minervaAdminCenter', code);
        if (window.MinervaContext) MinervaContext.setAdminSelectedSession(null);
        window.location.reload();
    };
})();
