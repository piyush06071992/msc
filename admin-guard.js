// admin-guard.js — owner / sub admin rules on the admin pages (load it in <head>, before the page's own scripts).
//  • who is logged in is decided at Admin login (Cloud Function adminAccess → owner or active sub admin)
//  • a sub admin sees only the branches the owner gave them (branch switch + selected branch)
//  • Manage Branches and Manage Sub Admins: owner only
//  • an old admin session (from before owners / sub admins) is sent back to the Admin login
//  • every 10 minutes the server is asked again, so a revoked sub admin is logged out
// Teachers who open an admin screen through their own delegated access (no admin role) are not touched.
(function (g) {
    const URL_FN = g.ADMIN_ACCESS_URL || 'https://asia-south1-shop-portal-bbbbb.cloudfunctions.net/adminAccess';
    const OWNER_ONLY = ['admin-branches.html', 'admin-subadmins.html'];
    const SS = g.sessionStorage;
    const get = (k) => { try { return SS.getItem(k); } catch (e) { return null; } };
    const set = (k, v) => { try { SS.setItem(k, v); } catch (e) { } };
    const code = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const page = (location.pathname.split('/').pop() || '').toLowerCase();

    const role = get('minervaAdminRole');
    const adminSession = get('minervaAdminAuth') === 'true';
    // a teacher who opened an admin screen through their own access (attendance / exam pages set this flag)
    const delegated = !!get('minervaDelegatedAdmin');

    function toLogin(msg) {
        try { SS.clear(); } catch (e) { }
        if (msg) try { alert(msg); } catch (e) { }
        location.replace('admin-login.html');
    }
    // a teacher with delegated access (no admin role) may open only the screens of that access, never the admin dashboard
    //   exam access ('exam', teacher-exam.html): the exam manager + seating plan;  attendance access ('true'): no admin page
    //   the Master Duty Chart checks the teacher's own duty-chart permission itself, so it is open with any delegated access
    //   the Master Timetable (Edit Master Schedule) checks the teacher's own timetable permission (canEditTimetable) itself too
    const DELEGATED_PAGES = (get('minervaDelegatedAdmin') === 'exam' ? ['admin-exam.html', 'admin-seating-plan.html', 'online-paper.html'] : []).concat(['admin-duty-chart.html', 'admin-timetable.html']);
    if (adminSession && delegated && !role && !DELEGATED_PAGES.includes(page)) {
        location.replace(get('minervaDelegatedAdmin') === 'exam' ? 'teacher-exam.html' : 'teacher-portal.html');
        return;
    }
    // old admin session (no owner / sub admin role)
    if (adminSession && !role && !delegated) { toLogin(''); return; }

    let branches = [];
    try { branches = JSON.parse(get('minervaAdminBranches') || '[]').map(code); } catch (e) { }
    const allBranches = !role || branches.includes('ALL');
    const allowed = (b) => allBranches || branches.includes(code(b));

    if (role) {
        // selected branch must be one of theirs
        if (!allBranches && branches.length && !allowed(get('minervaAdminCenter'))) set('minervaAdminCenter', branches[0]);
        if (OWNER_ONLY.includes(page) && role !== 'owner') {
            alert('Only the owner can open this page.');
            location.replace('admin.html');
            return;
        }
    }

    // ---------- page ----------
    function filterSelect(sel) {
        if (allBranches || !sel) return;
        [...sel.options].forEach(o => { if (o.value && !allowed(o.value)) o.remove(); });
        if (sel.options.length <= 1) sel.disabled = true;
    }
    function applyPage() {
        if (!role) return;
        const owner = role === 'owner';
        document.querySelectorAll('[data-owner-only]').forEach(el => { el.style.display = owner ? '' : 'none'; });
        if (!owner) document.querySelectorAll('a[href^="admin-branches.html"], a[href^="admin-subadmins.html"]').forEach(a => { a.style.display = 'none'; });
        filterSelect(document.getElementById('global-center-switch'));
    }
    if (role) {
        const start = () => {
            applyPage();
            // pages fill the branch list later from Firestore: filter again whenever it changes
            new MutationObserver(() => { const s = document.getElementById('global-center-switch'); if (s && [...s.options].some(o => o.value && !allowed(o.value))) filterSelect(s); })
                .observe(document.body, { childList: true, subtree: true });
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
    }

    // ---------- server ----------
    function loadAuth() {
        return new Promise((res, rej) => {
            if (!g.firebase) return rej(new Error('Firebase not loaded'));
            if (g.firebase.auth) return res();
            const app = document.querySelector('script[src*="firebase-app-compat"]');
            const s = document.createElement('script');
            s.src = app ? app.src.replace('firebase-app-compat', 'firebase-auth-compat') : 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth-compat.js';
            s.onload = () => res(); s.onerror = rej;
            document.head.appendChild(s);
        });
    }
    function currentUser() {
        return new Promise((res) => {
            const a = g.firebase.auth();
            if (a.currentUser) return res(a.currentUser);
            const off = a.onAuthStateChanged(u => { off(); res(u); });
        });
    }
    async function call(action, body) {
        await loadAuth();
        const u = await currentUser();
        if (!u) return { ok: false, code: 'NOT_SIGNED_IN', message: 'Please log in again on the Admin login page.' };
        const token = await u.getIdToken();
        const r = await fetch(URL_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ ...(body || {}), action }) });
        let j = {}; try { j = await r.json(); } catch (e) { }
        if (!r.ok && j.ok === undefined) j = { ok: false, code: 'ERROR', message: 'Server error ' + r.status };
        return j;
    }
    function saveWho(w) {
        set('minervaAdminRole', w.role);
        set('minervaAdminBranches', JSON.stringify(w.branches || []));
        set('minervaAdminName', w.name || w.email || 'Admin');
        set('minervaAdminEmail', w.email || '');
        set('minervaAdminCheckedAt', String(Date.now()));
    }
    async function recheck() {
        try {
            const w = await call('whoami');
            if (w.ok) {
                const changed = w.role !== role || JSON.stringify((w.branches || []).map(code)) !== JSON.stringify(branches);
                saveWho(w);
                if (changed) location.reload();
            } else if (['NO_ACCESS', 'NOT_SIGNED_IN'].includes(w.code)) {
                toLogin(w.code === 'NO_ACCESS' ? w.message : 'Your admin session has ended (your access may have been changed). Please log in again.');
            }
        } catch (e) { /* offline: try again next time */ }
    }
    // the database answers this page only while the admin is still signed in on this browser
    // (a staff / student login in the same browser replaces it): check once when the page opens
    if (role) {
        g.addEventListener('load', async () => {
            try {
                await loadAuth();
                const u = await currentUser();
                const claims = u ? ((await u.getIdTokenResult()).claims || {}) : {};
                if (!u || claims.staff || claims.student) toLogin('Your admin login on this browser has ended (another login was used here). Please log in again.');
            } catch (e) { /* offline: the 10-minute check covers it */ }
        });
    }
    if (role) {
        const last = +get('minervaAdminCheckedAt') || 0;
        if (Date.now() - last > 10 * 60 * 1000) g.addEventListener('load', () => setTimeout(recheck, 500));
    }

    g.MinervaAdminAccess = { role, branches, isOwner: role === 'owner', allowed, call, saveWho, URL: URL_FN, code };
})(window);
