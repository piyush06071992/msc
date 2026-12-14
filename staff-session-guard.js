// =====================================================================================
// ONE DEVICE AT A TIME (staff logins)
// staff-login.html saves a new session id on the staff record (currentSessionId) at every login,
// and the same id on this device (localStorage "minervaActiveStaff".sessionId).
// Every staff page watches the staff record live; when another device logs in with the same
// account the id changes and this device is logged out at once with a notice.
// Not used for admin logins (sessionStorage minervaAdminAuth) while the system is in testing.
// =====================================================================================
(function () {
    function isAdminSession() { try { return sessionStorage.getItem("minervaAdminAuth") === "true"; } catch (e) { return false; } }
    function localStaff() { try { return JSON.parse(localStorage.getItem("minervaActiveStaff") || "null"); } catch (e) { return null; } }

    let done = false;
    function logoutHere() {
        if (done) return; done = true;
        try { localStorage.removeItem("minervaActiveStaff"); } catch (e) {}
        try { if (firebase.auth) firebase.auth().signOut(); } catch (e) {}   // leave the database too
        try { alert("⚠️ Your account was just logged in on another device.\n\nYou have been logged out here. Only one device can use an account at a time.\nIf this was not you, log in again and change your password."); } catch (e) {}
        window.location.replace("staff-login.html");
    }

    function start(tries) {
        if (isAdminSession()) return;                       // admins: not yet
        const me = localStaff();
        if (!me || !me.uid) return;                         // not a staff login on this page
        if (!window.firebase || !firebase.apps || !firebase.apps.length || !firebase.firestore) {
            if ((tries || 0) < 50) setTimeout(() => start((tries || 0) + 1), 200);   // page still starting Firebase
            return;
        }
        let ref;
        try { ref = firebase.firestore().collection("staff_applications").doc(me.uid); } catch (e) { return; }
        ref.onSnapshot(snap => {
            // ignore answers from this device's offline copy: they can be older than the login
            if (snap.metadata && snap.metadata.fromCache) return;
            if (!snap.exists) return;
            const current = (snap.data() || {}).currentSessionId;
            if (!current) return;                           // nobody holds a session (e.g. after a logout)
            if (current !== me.sessionId) logoutHere();     // another device logged in (or an old login without an id)
        }, err => console.warn("Session check skipped:", err && err.message));
    }

    // ---------- database sign-in ----------
    // Every staff page talks to the database signed in as this staff member (main Firebase app).
    // Logins made before this change were signed in on a separate 'staff' app: move them once,
    // quietly (the server checks that older sign-in and hands back a pass for the main app).
    const STAFF_AUTH_URL = window.STAFF_AUTH_URL || "https://asia-south1-shop-portal-bbbbb.cloudfunctions.net/staffAuth";
    const firstUser = (a) => new Promise(res => { const off = a.onAuthStateChanged(u => { off(); res(u); }); });
    async function moveOldSignIn(me) {
        const main = firebase.auth();
        if (await firstUser(main)) return;                  // already signed in (this staff member, or someone else: left as it is)
        let old = null;
        try {
            old = firebase.apps.find(x => x.name === "staff") || firebase.initializeApp(firebase.app().options, "staff");
            const u = await firstUser(old.auth());
            if (!u) return;                                 // no older sign-in: the next login signs in properly
            const claims = (await u.getIdTokenResult()).claims || {};
            if (!claims.staff || claims.staffId !== me.uid) return;
            const res = await fetch(STAFF_AUTH_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + await u.getIdToken() }, body: JSON.stringify({ action: "session" }) });
            const j = await res.json().catch(() => null);
            if (!j || !j.ok || !j.customToken) return;
            if (main.currentUser) return;                   // signed in meanwhile (another tab)
            await main.signInWithCustomToken(j.customToken);
            await old.auth().signOut();                     // the older sign-in is no longer needed
        } catch (e) { console.warn("Database sign-in move skipped:", e && (e.code || e.message)); }
    }
    function startSignIn(tries) {
        let delegated = false; try { delegated = !!sessionStorage.getItem("minervaDelegatedAdmin"); } catch (e) {}
        if (isAdminSession() && !delegated) return;        // a real admin login: nothing to move
        const me = localStaff();
        if (!me || !me.uid) return;
        if (!window.firebase || !firebase.apps || !firebase.apps.length || !firebase.auth) {
            if ((tries || 0) < 50) setTimeout(() => startSignIn((tries || 0) + 1), 200);
            return;
        }
        moveOldSignIn(me).then(() => {
            if (firebase.auth().currentUser) return;
            // still not signed in (a very old login): the database will not answer, so log in once more
            try { localStorage.removeItem("minervaActiveStaff"); } catch (e) {}
            try { alert("For security, please log in again once."); } catch (e) {}
            window.location.replace("staff-login.html");
        });
    }

    // ---------- admins on shared pages (attendance, lesson planner, timetable, evaluator ...) ----------
    // These pages do not load admin-guard.js. If a teacher / student login was used in this browser
    // after the admin logged in, the database sign-in is no longer the admin's and every request is
    // refused ("Missing or insufficient permissions"). Send the admin to log in again instead.
    function checkAdminSignIn(tries) {
        let delegated = false; try { delegated = !!sessionStorage.getItem("minervaDelegatedAdmin"); } catch (e) {}
        if (!isAdminSession() || delegated) return;         // teachers with admin access are staff sign-ins
        if (!window.firebase || !firebase.apps || !firebase.apps.length || !firebase.auth) {
            if ((tries || 0) < 50) setTimeout(() => checkAdminSignIn((tries || 0) + 1), 200);
            return;
        }
        firstUser(firebase.auth()).then(async (u) => {
            let bad = !u;
            if (u) {
                try {
                    const c = (await u.getIdTokenResult()).claims || {};
                    bad = !!(c.staff || c.student) || ((c.firebase || {}).sign_in_provider !== "password");
                } catch (e) { return; }                     // offline: nothing to decide now
            }
            if (!bad) return;
            ["minervaAdminAuth", "minervaAdminRole", "minervaAdminBranches", "minervaAdminName", "minervaAdminEmail", "minervaAdminCheckedAt"]
                .forEach(k => { try { sessionStorage.removeItem(k); } catch (e) {} });
            try { alert("Your admin login on this browser has ended (a teacher or student login was used here).\n\nPlease log in again as admin."); } catch (e) {}
            window.location.replace("admin-login.html");
        });
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { checkAdminSignIn(0); });
    else checkAdminSignIn(0);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { startSignIn(0); });
    else startSignIn(0);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => start(0));
    else start(0);
})();
