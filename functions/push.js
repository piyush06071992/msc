// Phone alerts for ERP events (leave, substitution, duty, exam, syllabus, holiday, results ...).
//
// sendOutbox(admin, data)  — a page saves one small doc in "push_outbox"; this sends it and deletes the doc.
//     {
//       kind:      "LEAVE_NEW" | "SUB_REQUEST" | ...   (only for the log)
//       title, body, link                              (link = page path, e.g. "teacher-leave.html")
//       emails:    ["a@x.com", ...]                    staff, by the email on their staff record
//       incharges: "GHUMARWIN"                         leave incharges of that branch ("*" = every branch)
//       topics:    ["su_GHUMARWIN_c_10", ...]           whole groups (students of a class, staff of a branch) — no reads at all
//       except:    "me@x.com"                          never send to the person who caused it
//     }
//   Reads: one per staff member reached (+ one per leave incharge when incharges is set). Groups cost nothing.
//
// setTopics(admin, body)   — a phone joins its groups (students: branch / class / section, staff: branch).
//   Called by notify-gate.js when the groups or the phone address change. No database use.
//
// Notification history: every alert sent is also kept ONCE in "push_log" for LOG_DAYS days (one doc per alert, not
// per person): { at, title, body, link, kind, to: [lower-case emails reached, group names] }. The teacher and
// student portals list their own with one array-contains-any query (push-inbox.js); cleanLog() deletes old ones.
const SITE = "https://minervaacademy.web.app/";
const LOG_DAYS = 3;
const TOPIC_RE = /^(st|su)_[A-Za-z0-9_]{1,100}$/;
// alerts of these kinds go to the quieter "General updates" type; everything else is "Important alerts"
const GENERAL_RE = /^(HOLIDAY|EVENT|SYLLABUS|NOTICE_GENERAL)/;
const up = (x) => String(x == null ? "" : x).toUpperCase().trim();
const low = (x) => String(x == null ? "" : x).toLowerCase().trim();
const code = (x) => up(x).replace(/[^A-Z0-9_]/g, "_");
const cut = (x, n) => String(x == null ? "" : x).replace(/\s+/g, " ").trim().slice(0, n);

const tokensOf = (s) => (Array.isArray(s.fcmTokens) ? s.fcmTokens : []).concat(s.fcmToken ? [s.fcmToken] : []).filter(Boolean);
function centerOf(s) {
    const det = s.details || {};
    const k = Object.keys(det).find((k) => /cent|branch/.test(k.toLowerCase()));
    return code((k && det[k]) || s.center || "");
}
function linkOf(l) {
    l = String(l || "").trim();
    if (l.startsWith(SITE)) return l;
    if (/^[a-z0-9\-]+\.html([?#][^\s"'<>]*)?$/i.test(l)) return SITE + l;
    return SITE + "teacher-portal.html";
}

async function sendOutbox(admin, d) {
    const fs = admin.firestore(), F = admin.firestore.FieldValue;
    const title = cut(d.title, 90), body = cut(d.body, 240);
    if (!title) return { sent: 0, why: "no title" };
    const except = low(d.except);
    const link = linkOf(d.link);
    const owner = new Map(), tokens = new Set(), reached = new Set();
    const take = (doc) => {
        const s = doc.data();
        if (s.status && s.status !== "approved") return;
        if (except && low(s.email) === except) return;
        if (s.email) reached.add(low(s.email));
        tokensOf(s).forEach((t) => { tokens.add(t); owner.set(t, { ref: doc.ref, single: s.fcmToken === t }); });
    };

    // staff by email (both as typed and lower case, max 100 people)
    const emails = [...new Set((Array.isArray(d.emails) ? d.emails : []).map((e) => String(e || "").trim()).filter((e) => e.includes("@")).slice(0, 100))];
    const look = [...new Set(emails.concat(emails.map(low)))];
    const seen = new Set();
    for (let i = 0; i < look.length; i += 30) {
        const snap = await fs.collection("staff_applications").where("email", "in", look.slice(i, i + 30))
            .select("email", "status", "fcmToken", "fcmTokens").get();
        snap.forEach((doc) => { if (!seen.has(doc.id)) { seen.add(doc.id); take(doc); } });
    }

    // leave incharges of a branch
    if (d.incharges) {
        const want = d.incharges === "*" ? "*" : code(d.incharges);
        const snap = await fs.collection("staff_applications").where("isLeaveIncharge", "==", true)
            .select("email", "status", "details", "center", "fcmToken", "fcmTokens").get();
        snap.forEach((doc) => {
            if (seen.has(doc.id)) return;
            const c = centerOf(doc.data());
            if (want === "*" || !c || c === want) { seen.add(doc.id); take(doc); }
        });
    }

    // Look: Minerva figure (white, tinted indigo) and an alert type — "Important" pops up on screen, "General" is quieter.
    // Phones on app 2.2 or older do not have these yet and simply show the plain alert.
    const channelId = GENERAL_RE.test(String(d.kind || "")) ? "minerva_general" : "minerva_important";
    const msg = (extra) => Object.assign({
        notification: { title, body },
        webpush: { headers: { Urgency: "high" }, fcmOptions: { link }, notification: { icon: SITE + "logo.png", badge: SITE + "notification-icon.png" } },
        android: { priority: "high", notification: { sound: "default", icon: "ic_stat_minerva", color: "#4F46E5", channelId } },
        data: { link, kind: cut(d.kind, 40) }
    }, extra);

    let sent = 0;
    const list = [...tokens];
    for (let i = 0; i < list.length; i += 500) {
        const part = list.slice(i, i + 500);
        const res = await admin.messaging().sendEachForMulticast(msg({ tokens: part })).catch((e) => { console.error("[push] send", e.message); return null; });
        if (!res) continue;
        sent += res.successCount;
        // phones that uninstalled / cleared the browser: take the dead address off the record
        res.responses.forEach((r, j) => {
            const c = r.error && r.error.code;
            if (c === "messaging/registration-token-not-registered" || c === "messaging/invalid-registration-token") {
                const o = owner.get(part[j]);
                if (o) o.ref.update(Object.assign({ fcmTokens: F.arrayRemove(part[j]) }, o.single ? { fcmToken: F.delete() } : {})).catch(() => { });
            }
        });
    }

    // groups: up to 5 per message, a phone in two of them still gets it once
    const topics = [...new Set((Array.isArray(d.topics) ? d.topics : []).filter((t) => TOPIC_RE.test(t)))].slice(0, 40);
    for (let i = 0; i < topics.length; i += 5) {
        const condition = topics.slice(i, i + 5).map((t) => `'${t}' in topics`).join(" || ");
        await admin.messaging().send(msg({ condition })).then(() => { sent++; }).catch((e) => console.error("[push] topic", e.message));
    }
    // history: one copy of the alert for the people and groups it was meant for (also when a phone was off)
    const to = [...reached].concat(topics).slice(0, 200);
    if (to.length) await fs.collection("push_log").add({ at: Date.now(), title, body, link, kind: cut(d.kind, 40), to })
        .catch((e) => console.error("[push] log", e.message));
    return { sent, staff: seen.size, topics: topics.length };
}

// delete history older than LOG_DAYS (run by a schedule)
async function cleanLog(admin) {
    const fs = admin.firestore(), before = Date.now() - LOG_DAYS * 86400000;
    let gone = 0;
    for (let round = 0; round < 20; round++) {
        const snap = await fs.collection("push_log").where("at", "<", before).limit(400).get();
        if (snap.empty) break;
        const b = fs.batch(); snap.forEach((d) => b.delete(d.ref)); await b.commit(); gone += snap.size;
        if (snap.size < 400) break;
    }
    return gone;
}

async function setTopics(admin, b) {
    const token = String((b && b.token) || "");
    if (token.length < 20 || token.length > 4096 || /\s/.test(token)) return { status: 400, json: { ok: false, message: "bad token" } };
    const clean = (a) => [...new Set((Array.isArray(a) ? a : []).filter((t) => TOPIC_RE.test(t)))].slice(0, 12);
    const now = clean(b.topics), old = clean(b.old).filter((t) => !now.includes(t));
    for (const t of old) await admin.messaging().unsubscribeFromTopic([token], t).catch(() => { });
    for (const t of now) await admin.messaging().subscribeToTopic([token], t).catch((e) => console.error("[push] subscribe", e.message));
    return { status: 200, json: { ok: true, topics: now } };
}

module.exports = { sendOutbox, setTopics, cleanLog, linkOf, TOPIC_RE, LOG_DAYS };
