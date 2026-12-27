// READ AUDIT (temporary, switches itself off after AUDIT_UNTIL): counts the database reads every page makes, by
// collection, so the admin can see which pages / collections use the most reads without testing page by page.
// Only page names, collection names and counts are saved (read_audit/{date}_{page}_{shard}); no student or staff data.
// Loaded right after firebase-firestore-compat.js. Remove this file and its script tags when the audit is done.
(function () {
    "use strict";
    var AUDIT_UNTIL = "2027-01-10";          // last day (India time) of the audit; after it this file does nothing
    var IST = 5.5 * 3600e3;
    var day = function () { return new Date(Date.now() + IST).toISOString().slice(0, 10); };
    if (day() > AUDIT_UNTIL) return;
    if (!window.firebase || !firebase.firestore || !firebase.firestore.Query) return;
    var F = firebase.firestore, Q = F.Query.prototype, D = F.DocumentReference.prototype;
    if (Q.__readAudit) return; Q.__readAudit = true;
    var page = (location.pathname.split("/").pop() || "index.html").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60);
    var pending = {}, any = false, firstSend = true;
    var path = function (r) { try { return r.path || r._delegate._query.path.canonicalString(); } catch (e) { return "?"; } };
    // collection names only ("ghumarwin_students/abc" -> "ghumarwin_students")
    var coll = function (p) { return String(p).split("/").filter(function (_, i) { return i % 2 === 0; }).join("/").slice(0, 80) || "?"; };
    // which line of the website made the read ("student-attendance.html:1313"): file name + line number only
    var site = function () {
        try {
            var lines = String(new Error().stack || "").split("\n");
            for (var i = 0; i < lines.length; i++) {
                var m = /\/([A-Za-z0-9_.-]+\.(?:html|js)):(\d+):\d+/.exec(lines[i]);
                if (m && m[1] !== "read-audit.js" && !/firebase/i.test(m[1])) return m[1] + ":" + m[2];
            }
        } catch (e) { }
        return "";
    };
    var add = function (p, n, kind, at) { var k = coll(p) + " [" + kind + "]" + (at ? " @ " + at : ""); pending[k] = (pending[k] || 0) + n; any = true; };
    var qGet = Q.get; Q.get = function () { var p = path(this), at = site(); return qGet.apply(this, arguments).then(function (s) { add(p, Math.max(1, s.size), s.metadata && s.metadata.fromCache ? "cache" : "get", at); return s; }); };
    var dGet = D.get; D.get = function () { var p = this.path, at = site(); return dGet.apply(this, arguments).then(function (s) { add(p, 1, s.metadata && s.metadata.fromCache ? "cache" : "get", at); return s; }); };
    function wrapLive(proto, isQuery) {
        var orig = proto.onSnapshot;
        proto.onSnapshot = function () {
            var p = isQuery ? path(this) : this.path, at = site();
            var count = function (s) { if (s.metadata && s.metadata.fromCache) return; add(p, isQuery ? Math.max(1, s.docChanges().length) : 1, "live", at); };
            var a = Array.prototype.map.call(arguments, function (x) {
                if (typeof x === "function") return function (s) { try { count(s); } catch (e) { } return x(s); };
                if (x && typeof x.next === "function") { var o = {}; for (var k in x) o[k] = x[k]; o.next = function (s) { try { count(s); } catch (e) { } return x.next(s); }; return o; }
                return x;
            });
            return orig.apply(this, a);
        };
    }
    wrapLive(Q, true); wrapLive(D, false);
    // one small write per page visit (when the page is hidden / closed, and every 5 minutes while open)
    var shard = Math.floor(Math.random() * 10);
    function send() {
        if (!any) return;
        var u = firebase.auth && firebase.auth().currentUser; if (!u) return;       // not signed in: nothing saved
        var inc = F.FieldValue.increment, counts = {}, total = 0;
        Object.keys(pending).forEach(function (k) { counts[k] = inc(pending[k]); if (!/\[cache\]/.test(k)) total += pending[k]; });   // cache: not billed
        var data = { page: page, date: day(), counts: counts, reads: inc(total), at: Date.now() };
        if (firstSend) data.visits = inc(1);
        pending = {}; any = false; firstSend = false;
        try { firebase.firestore().collection("read_audit").doc(day() + "_" + page + "_" + shard).set(data, { merge: true }).catch(function () { }); } catch (e) { }
    }
    setInterval(send, 5 * 60000);
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") send(); });
    window.addEventListener("pagehide", send);
})();
