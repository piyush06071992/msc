// =====================================================================================
// STUDENT PAGES: the database only answers a signed-in student (studentAuth sign-in pass,
// made at the student login). A student session from before that change has no sign-in:
// such a student is sent back to the login page once, with a short note.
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
        const off = firebase.auth().onAuthStateChanged(u => {
            off();
            if (u) return;                                   // signed in: all good
            if (!window.MINERVA_REQUIRE_STUDENT_SIGNIN) return;   // switched on together with the database lock
            try {
                sessionStorage.removeItem("minervaStudentAuth");
                sessionStorage.removeItem("minervaStudentData");
                sessionStorage.removeItem("minervaSessionToken");
            } catch (e) { }
            try { alert("For security, please log in again once."); } catch (e) { }
            location.replace("student-login.html");
        });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => check(0));
    else check(0);
})();
