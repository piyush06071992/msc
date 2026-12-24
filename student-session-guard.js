// =====================================================================================
// STUDENT PAGES: the database only answers a signed-in student (studentAuth sign-in pass,
// made at the student login). A student session from before that change has no sign-in:
// such a student is sent back to the login page once, with a short note. Also when this browser's sign-in is no
// longer the student's (a teacher / admin logged in or out in another tab).
// Load after the Firebase scripts on every student page.
// =====================================================================================
(function () {
    let isStudent = false;
    try { isStudent = sessionStorage.getItem("minervaStudentAuth") === "true"; } catch (e) { }
    if (!isStudent) return;                                  // the page's own check sends them to the login

    function check(tries) {
        if (!window.firebase || !firebase.apps || !firebase.apps.length || !firebase.auth) {
            if ((tries || 0) < 50) setTimeout(() => check((tries || 0) + 1), 200);   // page still starting Firebase
            return;
        }
        const off = firebase.auth().onAuthStateChanged(async u => {
            off();
            // signed in AS A STUDENT: all good. One browser holds one database sign-in for all its tabs, so a teacher /
            // admin login (or logout) in another tab replaces it: the page still shows the student but every read fails.
            if (u) {
                try { const t = await u.getIdTokenResult(); if (t.claims && t.claims.student === true) return; }
                catch (e) { return; }                        // offline: keep the page, nothing to decide
            }
            try {
                sessionStorage.removeItem("minervaStudentAuth");
                sessionStorage.removeItem("minervaStudentData");
                sessionStorage.removeItem("minervaSessionToken");
                sessionStorage.removeItem("minervaLoginAs");
            } catch (e) { }
            try { alert("For security, please log in again once."); } catch (e) { }
            location.replace("student-login.html");
        });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => check(0));
    else check(0);
})();
