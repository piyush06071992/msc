// push-send.js — phone alerts for ERP events (MinervaPush). Never blocks or breaks the page: errors are only logged.
//
//   MinervaPush.send({ kind, title, body, link, emails:[...], incharges: center, topics:[...], except: myEmail })
//       saves one small doc in "push_outbox"; the cloud function (functions/push.js) sends it and deletes it.
//   Group names (phones join them in notify-gate.js, sending to a group costs no database reads):
//       MinervaPush.staffTopic(center)                 every staff phone of a branch
//       MinervaPush.branchTopic(center)                every student phone of a branch
//       MinervaPush.classTopic(center, cls, sec?)      students of a class (or one section of it)
//       MinervaPush.studentTopic(center, studentId)    one student's own phones (e.g. "marked absent")
//       MinervaPush.studentTopics(student)             the groups a student's phone joins
(function () {
    const up = (x) => String(x == null ? "" : x).toUpperCase().trim();
    const code = (x) => up(x).replace(/[^A-Z0-9_]/g, "_") || "MAIN";
    const nCls = (x) => { const v = up(x).replace(/[^A-Z0-9]/g, "").replace(/^CLASS/, ""); const m = v.match(/^(\d+)(TH|ST|ND|RD)?$/); return m ? m[1] : v; };
    const nSec = (x) => up(x).replace(/[^A-Z0-9]/g, "");
    const clip = (t) => t.slice(0, 100);

    const staffTopic = (center) => clip("st_" + code(center));
    const branchTopic = (center) => clip("su_" + code(center));
    function classTopic(center, cls, sec) {
        const c = nCls(cls); if (!c) return "";
        return clip("su_" + code(center) + "_c_" + c + (sec ? "_s_" + nSec(sec) : ""));
    }
    // one student's own group. The id keeps its letter case (database ids are case-sensitive).
    function studentTopic(center, id) {
        const v = String(id == null ? "" : id).trim().replace(/[^A-Za-z0-9_]/g, "_");
        return v ? clip("su_" + code(center) + "_id_" + v) : "";
    }
    function studentTopics(s) {
        s = s || {};
        const center = s.center || s.branch || "";
        const out = [branchTopic(center), studentTopic(center, s.id || s.uid || s.docId)];
        const add = (cl, se) => { if (!cl) return; out.push(classTopic(center, cl)); if (se) out.push(classTopic(center, cl, se)); };
        add(s.className, s.section || s.sectionName);
        (s.additionalSections || []).forEach((x) => { if (typeof x === "string") { const p = x.split("|"); add(p.length > 1 ? p[0] : s.className, p.length > 1 ? p[1] : x); } });
        return [...new Set(out.filter(Boolean))].slice(0, 12);
    }

    const fmtDate = (iso) => {
        if (!iso) return "";
        const d = new Date(String(iso).slice(0, 10) + "T00:00:00");
        return isNaN(d) ? String(iso) : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    };

    async function send(p) {
        try {
            p = p || {};
            const emails = [...new Set((p.emails || []).map((e) => String(e || "").trim()).filter((e) => e.includes("@")))];
            const topics = [...new Set((p.topics || []).filter(Boolean))];
            if (!p.title || (!emails.length && !topics.length && !p.incharges)) return false;
            const doc = { kind: p.kind || "", title: String(p.title).slice(0, 90), body: String(p.body || "").slice(0, 240), link: p.link || "", emails, topics, createdAt: Date.now() };
            if (p.incharges) doc.incharges = p.incharges === "*" ? "*" : code(p.incharges);
            if (p.except) doc.except = String(p.except).toLowerCase().trim();
            await (p.db || firebase.firestore()).collection("push_outbox").add(doc);
            return true;
        } catch (e) { console.warn("[push]", e && e.message); return false; }
    }

    window.MinervaPush = { send, staffTopic, branchTopic, classTopic, studentTopic, studentTopics, code, nCls, nSec, fmtDate };
})();
