// Meeting reminder (Notice Board, admin-meetings.html → collection "notices", one collection for every branch/session).
//
//   remindMeetings: runs every 5 minutes. Finds meetings that start in the next 20 minutes and have not been
//   reminded yet, sends ONE phone alert per meeting to the people it was sent to, and marks it reminderSent: true.
//   The page saves `startAt` (ms, India time) on every meeting save; meetings saved before that have no startAt
//   and are never reminded. Changing the date / time on the page clears reminderSent, so the new time is reminded.
//
//   Who gets it (cheapest way, no student reads at all):
//     whole staff of a branch     → group st_<BRANCH>                     (no reads)
//     departments / persons / host / action items → remindEmails saved by the page (one read per person)
//     all students of a branch    → group su_<BRANCH>                     (no reads)
//     classes / sections          → groups su_<BRANCH>_c_<CLASS>[_s_<SEC>] (no reads)
//
//   Reads per run: 1 for the query (even when empty) + 1 per meeting in the 20-minute window
//   (a meeting is seen in about 4 runs) + 1 per person named in remindEmails, once per meeting.
const WINDOW_MS = 20 * 60 * 1000;

const up = (x) => String(x == null ? "" : x).toUpperCase().trim();
const low = (x) => String(x == null ? "" : x).toLowerCase().trim();
const code = (x) => up(x).replace(/[^A-Z0-9_]/g, "_") || "MAIN";
// same group names as push-send.js (MinervaPush.staffTopic / branchTopic / classTopic)
const nCls = (x) => { const v = up(x).replace(/[^A-Z0-9]/g, "").replace(/^CLASS/, ""); const m = v.match(/^(\d+)(TH|ST|ND|RD)?$/); return m ? m[1] : v; };
const nSec = (x) => up(x).replace(/[^A-Z0-9]/g, "");
const clip = (t) => t.slice(0, 100);
const staffTopic = (b) => clip("st_" + code(b));
const branchTopic = (b) => clip("su_" + code(b));
function classTopic(b, cls, sec) {
    const c = nCls(cls); if (!c) return "";
    return clip("su_" + code(b) + "_c_" + c + (sec ? "_s_" + nSec(sec) : ""));
}

function t12(t) { if (!t) return ""; const [h, m] = String(t).split(":").map(Number); return `${(h % 12) || 12}:${String(m || 0).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`; }
// "2026-12-06" + "15:30" → ms (India time)
const startAtOf = (date, time) => (date && time ? Date.parse(`${date}T${time}:00+05:30`) : NaN);

// cancelled / archived / expired / deleted-in-spirit meetings are never reminded
function isCancelled(n) {
    return !!(n.cancelled || n.archived || /CANCEL/i.test(String(n.status || "")) || /\bcancell?ed\b/i.test(String(n.title || "")));
}
function shouldRemind(n, now) {
    if (!n || n.kind !== "MEETING" || n.reminderSent || isCancelled(n)) return false;
    const at = Number(n.startAt);
    if (!at || at <= now || at > now + WINDOW_MS) return false;
    if (n.expiresOn && now > Date.parse(n.expiresOn + "T23:59:59+05:30")) return false;
    return true;
}

// audience → { staffTopics, studentTopics, emails }
function targetsOf(n) {
    const a = n.audience || {}, st = a.staff || {}, su = a.students || {};
    const brs = (a.branches || []).map(code);
    const staffTopics = st.mode === "ALL" ? brs.map(staffTopic) : [];
    const studentTopics = [];
    if (su.mode === "ALL") brs.forEach((b) => studentTopics.push(branchTopic(b)));
    if (su.mode === "CHOOSE") {
        (su.classes || []).forEach((c) => { const [b, cl] = String(c).split("|"); studentTopics.push(classTopic(b, cl)); });
        (su.sections || []).forEach((s) => { const [b, cl, se] = String(s).split("|"); studentTopics.push(classTopic(b, cl, se)); });
    }
    // remindEmails: staff reached by department / person / host / action item and not already in a whole-staff group.
    // If the page did not save it, fall back to the people named on the meeting.
    let emails = Array.isArray(n.remindEmails) ? n.remindEmails : null;
    if (!emails) {
        emails = [];
        if (st.mode === "CHOOSE") (st.persons || []).forEach((p) => p && p.email && emails.push(p.email));
        if (st.mode !== "ALL") { if (n.host && n.host.email) emails.push(n.host.email); (n.actions || []).forEach((x) => x && x.email && emails.push(x.email)); }
    }
    return {
        staffTopics: [...new Set(staffTopics)],
        studentTopics: [...new Set(studentTopics.filter(Boolean))],
        emails: [...new Set(emails.map(low).filter((e) => e.includes("@")))]
    };
}

function placeOf(n) { return n.room && n.room.name ? String(n.room.name) : String(n.place || ""); }
function textOf(n, now) {
    const mins = Math.max(1, Math.round((Number(n.startAt) - now) / 60000));
    const title = `⏰ Meeting in ${mins} min: ${String(n.title || "Meeting").trim()}`;
    const parts = ["Starts at " + t12(n.startTime)];
    const place = placeOf(n); if (place) parts.push(place);
    if (n.host && n.host.name) parts.push("Host: " + n.host.name);
    return { title, body: parts.join(" · ") };
}

// sendOutbox: functions/push.js (passed in so the test can use a fake)
async function remindMeetings(admin, sendOutbox, now = Date.now()) {
    const fs = admin.firestore();
    const snap = await fs.collection("notices").where("startAt", ">", now).where("startAt", "<=", now + WINDOW_MS).get();
    const out = [];
    for (const d of snap.docs) {
        const n = d.data();
        if (!shouldRemind(n, now)) continue;
        // mark first (only if nobody changed the meeting meanwhile), so two runs never send it twice
        const mark = { reminderSent: true, reminderAt: now };
        try { await (d.updateTime ? d.ref.update(mark, { lastUpdateTime: d.updateTime }) : d.ref.update(mark)); }
        catch (e) { console.warn("[meeting-reminder] skip", d.id, e.message); continue; }
        const t = targetsOf(n), { title, body } = textOf(n, now);
        const r = { id: d.id, staff: null, students: null };
        try {
            // push.js takes at most 100 emails per call: bigger lists go in parts (each person still gets one alert)
            if (t.staffTopics.length || t.emails.length) {
                r.staff = [];
                for (let i = 0; i === 0 || i < t.emails.length; i += 100)
                    r.staff.push(await sendOutbox(admin, { kind: "MEETING_REMINDER", title, body, link: "teacher-portal.html#notices", emails: t.emails.slice(i, i + 100), topics: i === 0 ? t.staffTopics : [] }));
            }
            if (t.studentTopics.length)
                r.students = await sendOutbox(admin, { kind: "MEETING_REMINDER", title, body, link: "student-portal.html", topics: t.studentTopics });
        } catch (e) { console.error("[meeting-reminder] send", d.id, e); }
        out.push(r);
    }
    return { found: snap.size, reminded: out };
}

module.exports = { remindMeetings, shouldRemind, targetsOf, textOf, startAtOf, isCancelled, WINDOW_MS };
