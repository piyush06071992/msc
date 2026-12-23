// =====================================================================================
// IT SECURITY: study-hours lock for the institute PCs (Safe Exam Browser), one setting per branch
//
// Records (server only; the database rules keep every page out of both):
//   it_security/{BRANCH}         enabled, windows [{days:[0-6], start:"17:00", end:"18:15", from, to}],
//                                extra [{date, start, end}], skip [date], manual {mode:'on'|'off', until},
//                                sites [host], includePortal, startUrl, baseSeb (XML, optional),
//                                pcKey, version (raises when the .seb changes), delegates {staffId: {...}}, log,
//                                shutdownAfter (PCs switch off after the day's last study hours)
//   it_security_secret/{BRANCH}  quitPassword, adminPassword (plain: the admin must be able to see them)
//                                adminPassword = SEB's settings password: our .seb cannot be opened / changed in the
//                                SEB Configuration Tool without it
//
// POST (header Authorization: Bearer <Firebase ID token>), JSON { action, branch, ... }:
//   mine                      -> { role: 'admin' | 'staff', branches: [{branch, rights}] (staff) }
//   load      {branch}        -> settings + my rights (+ quit password, delegates when allowed)
//   save      {branch, ...}   -> fields by right: schedule / sites / password; newKey (admin only)
//   delegate  {branch, staffId, rights:{schedule, sites, password, delegate}}
//   revoke    {branch, staffId}
// Admin = owner, or an active sub admin with that branch. A delegated staff member gets only the rights
// the admin (or a delegate with the "delegate" right) gave, and can pass on only rights they have.
//
// GET for the PCs (no login, the branch's PC key):  ?b=BRANCH&k=KEY        -> live state (JSON)
//                                                    ?b=BRANCH&k=KEY&seb=1  -> the .seb file
// =====================================================================================
"use strict";
const crypto = require("crypto");

const RIGHTS = ["schedule", "sites", "password", "delegate"];
// Pages the study browser may open besides the admin's websites. In SEB a plain "googleapis.com" would allow
// EVERY address ending in it (storage.googleapis.com hosts anyone's web pages), so Google addresses are exact
// (leading ".") and limited to our own file store. Scripts/data the portal loads in the background are not
// page openings and are not affected by this list.
const BUCKET = "shop-portal-bbbbb.firebasestorage.app";
const PORTAL_HOSTS = ["minervaacademy.web.app", "shop-portal-bbbbb.firebaseapp.com",
    `.firebasestorage.googleapis.com/v0/b/${BUCKET}/*`, `.storage.googleapis.com/${BUCKET}/*`];
const IST = 5.5 * 3600e3;
const DAY = 86400e3;
const code = (x) => String(x || "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 60);
const clean = (x, n = 200) => String(x == null ? "" : x).trim().slice(0, n);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || "");
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const istDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const istMs = (date, hhmm) => Date.parse(`${date}T${hhmm}:00+05:30`);
const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sha = (s) => crypto.createHash("sha256").update(String(s), "utf8").digest("hex");

// ---------------------------------- cleaning what the page sends ----------------------------------
function cleanHost(x) {
    let h = String(x || "").trim().toLowerCase();
    h = h.replace(/^[a-z]+:\/\//, "").split(/[\/?#]/)[0].split("@").pop().replace(/:\d+$/, "").replace(/\.$/, "");
    if (h.startsWith("*.")) h = h.slice(2);
    if (h.startsWith(".")) h = h.slice(1);
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) && h.length <= 120 ? h : "";
}
function cleanWindows(list) {
    return (Array.isArray(list) ? list : []).slice(0, 20).map(w => {
        const days = [...new Set((Array.isArray(w && w.days) ? w.days : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
        const start = clean(w && w.start, 5), end = clean(w && w.end, 5);
        if (!days.length || !isTime(start) || !isTime(end) || mins(end) <= mins(start)) return null;
        const from = isDate(w.from) ? w.from : "", to = isDate(w.to) ? w.to : "";
        return { days, start, end, from, to };
    }).filter(Boolean);
}
function cleanExtra(list) {
    return (Array.isArray(list) ? list : []).slice(0, 100).map(x => {
        const date = clean(x && x.date, 10), start = clean(x && x.start, 5), end = clean(x && x.end, 5);
        return isDate(date) && isTime(start) && isTime(end) && mins(end) > mins(start) ? { date, start, end } : null;
    }).filter(Boolean).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}
const cleanSkip = (list) => [...new Set((Array.isArray(list) ? list : []).map(d => clean(d, 10)).filter(isDate))].sort().slice(-200);
function cleanRights(r, cap) {
    const out = {};
    RIGHTS.forEach(k => { out[k] = !!(r && r[k]) && (!cap || !!cap[k]); });
    return out;
}

// ---------------------------------- the schedule ----------------------------------
// lock periods of one India date (ms), from the weekly windows and the extra dates; none on a skipped date
function periodsOn(cfg, date) {
    if ((cfg.skip || []).includes(date)) return [];
    const wd = new Date(date + "T00:00:00Z").getUTCDay();
    const out = [];
    (cfg.windows || []).forEach(w => {
        if (!w.days.includes(wd) || (w.from && date < w.from) || (w.to && date > w.to)) return;
        out.push([istMs(date, w.start), istMs(date, w.end)]);
    });
    (cfg.extra || []).forEach(x => { if (x.date === date) out.push([istMs(date, x.start), istMs(date, x.end)]); });
    return out.sort((a, b) => a[0] - b[0]);
}
// { active, until, next, manual }   until: when the current lock ends; next: when the next lock starts (7 days ahead)
function liveState(cfg, now) {
    // only the daily timings, extra dates and no-lock dates (no "lock now" / "unlock now")
    if (!cfg || cfg.enabled !== true) return { active: false, until: 0, next: 0, manual: "" };
    const today = istDate(now);
    let active = false, until = 0, next = 0;
    for (let i = -1; i <= 7 && !next; i++) {
        const date = istDate(Date.parse(today + "T12:00:00+05:30") + i * DAY);
        for (const [s, e] of periodsOn(cfg, date)) {
            if (e <= now) continue;
            if (s <= now) { active = true; until = Math.max(until, e); continue; }
            if (!next) next = s;
        }
    }
    return { active, until: active ? until : 0, next, manual: "" };
}
// the end of today's last study period (India date of now), or 0 when today has none
function dayEndOf(cfg, now) {
    if (!cfg || cfg.enabled !== true) return 0;
    const per = periodsOn(cfg, istDate(now));
    return per.length ? Math.max(...per.map(p => p[1])) : 0;
}

// ---------------------------------- the .seb file ----------------------------------
// two or more websites: the study browser starts on a page with one button per website; each opens in its own
// window (SEB shows the windows in its taskbar), so all the websites can be open at the same time
const START_PAGE = "minervaacademy.web.app/study-start.html";
const sitesOf = (cfg) => [...new Set((cfg.sites || []).map(cleanHost).filter(Boolean))];
function allowList(cfg) {
    const set = new Set(sitesOf(cfg));
    if (cfg.includePortal !== false) PORTAL_HOSTS.forEach(h => set.add(h));
    if (sitesOf(cfg).length > 1 && !customStart(cfg)) set.add(START_PAGE);
    return [...set];
}
const customStart = (cfg) => { const u = clean(cfg.startUrl, 500); return /^https?:\/\/[^\s<>"]+$/i.test(u) ? u : ""; };
function startUrlOf(cfg) {
    const u = customStart(cfg);
    if (u) return u;
    const list = sitesOf(cfg);
    if (list.length > 1) return "https://" + START_PAGE + "?s=" + encodeURIComponent(list.join(","));
    return list.length ? "https://" + list[0] : "https://minervaacademy.web.app";
}
const rulesXml = (hosts) => "<array>\n" + hosts.map(h =>
    `        <dict>\n            <key>action</key>\n            <integer>1</integer>\n            <key>active</key>\n            <true/>\n` +
    `            <key>expression</key>\n            <string>${xmlEsc(h)}</string>\n            <key>regex</key>\n            <false/>\n        </dict>\n`).join("") + "    </array>";
// set one top-level key of the settings list (replaces the old value: string / integer / true / false / array / dict)
function setKey(xml, key, valueXml) {
    const re = new RegExp(`<key>${key}</key>\\s*(<string>[^<]*</string>|<string\\s*/>|<integer>[^<]*</integer>|<(true|false)\\s*/>|<array>[\\s\\S]*?</array>|<array\\s*/>)`);
    const val = `<key>${key}</key>\n    ${valueXml}`;
    if (re.test(xml)) return xml.replace(re, () => val);
    const at = xml.lastIndexOf("</dict>");
    if (at < 0) throw new Error("The .seb file has no settings list.");
    return xml.slice(0, at) + "    " + val + "\n" + xml.slice(at);
}
const TEMPLATE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>sebConfigPurpose</key>
    <integer>0</integer>
    <key>browserWindowAllowAddressBar</key>
    <true/>
    <key>newBrowserWindowAllowAddressBar</key>
    <true/>
    <key>allowBrowsingBackForward</key>
    <true/>
    <key>showReloadButton</key>
    <true/>
    <key>newBrowserWindowByLinkPolicy</key>
    <integer>2</integer>
    <key>allowDownUploads</key>
    <true/>
</dict>
</plist>
`;
// SEB's built-in "not allowed" apps (seb-win DataValues.LoadDefaultSettings), as executable|originalName.
// Study lock: remote / IT-admin tools may keep running (they often run as a Windows service, SEB cannot close
// them and would stop); every other app on the list is closed by SEB silently instead of asking the student.
const SEB_REMOTE_TOOLS = ("aa.exe AA_v3.exe AeroAdmin.exe AnyDesk.exe barrier.exe beamyourscreen-host.exe chromoting.exe " +
    "connectwisecontrol.client.exe dwagent.exe g2ax_user.exe g2mcomm.exe g2mlauncher.exe g2mstart.exe islalwayson.exe isllight.exe " +
    "logmein.exe Mikogo-host.exe moonlight.exe MouseWithoutBorders.exe MouseWithoutBordersHelper.exe mstsc.exe ninjarmmagent.exe " +
    "nxclient.exe nxplayer.exe parsecd.exe PCMonitorSrv.exe pcmontask.exe quickassist.exe radmin.exe " +
    "remote_assistance_host.exe|remote_assistance_host.exe remote_assistance_host.exe|remoting_native_messaging_host.exe " +
    "RemotePCDesktop.exe remoting_host.exe RPCService.exe RPCSuite.exe rfusclient.exe rserver3.exe rustdesk.exe rutserv.exe " +
    "screenconnect.client.exe screenconnect.service.exe splashtopstreamer.exe SRServer.exe strwinclt.exe supremo.exe " +
    "supremohelper.exe supremoservice.exe synergyc.exe TeamViewer.exe TeamViewer_Desktop.exe TeamViewer_Service.exe ToDesk.exe " +
    "tv_w32.exe tv_x64.exe tvnserver.exe tvnviewer.exe UltraViewer_Desktop.exe UltraViewer_Service.exe vncserver.exe vncviewer.exe " +
    "vncserverui.exe winvnc.exe").split(" ");
const SEB_CLOSE_APPS = ("CamPlay.exe Camtasia.exe CamtasiaStudio.exe Camtasia_Studio.exe CamRecorder.exe CamtasiaUtl.exe " +
    "CiscoCollabHost.exe CiscoWebExStart.exe Discord.exe DiscordPTB.exe DiscordCanary.exe Element.exe GotoMeetingWinStore.exe " +
    "Guilded.exe join.me.exe join.me.sentinel.exe loom.exe Microsoft.Media.player.exe MS-teams.exe|MS-Teams.exe obs32.exe obs64.exe " +
    "ptoneclk.exe sethc.exe Skype.exe SkypeApp.exe SkypeHost.exe slack.exe spotify.exe Teams.exe Telegram.exe VLC.exe webexmta.exe " +
    "Zoom.exe SafeExamBrowser.ResetUtility.exe").split(" ");     // the Reset Utility comes with SEB: not during study hours
const procXml = (entry, active) => {
    const [exe, orig] = entry.includes("|") ? entry.split("|") : [entry, entry];
    return `        <dict>
            <key>active</key>
            <${active ? "true" : "false"}/>
            <key>currentUser</key>
            <true/>
            <key>description</key>
            <string></string>
            <key>executable</key>
            <string>${xmlEsc(exe)}</string>
            <key>identifier</key>
            <string></string>
            <key>originalName</key>
            <string>${xmlEsc(orig)}</string>
            <key>os</key>
            <integer>1</integer>
            <key>strongKill</key>
            <true/>
        </dict>
`;
};
const prohibitedXml = () => "<array>\n" + SEB_REMOTE_TOOLS.map(e => procXml(e, false)).join("") + SEB_CLOSE_APPS.map(e => procXml(e, true)).join("") + "    </array>";

function buildSeb(cfg, quitPassword, adminPassword) {
    let xml = cfg.baseSeb && /<plist[\s>]/.test(cfg.baseSeb) && cfg.baseSeb.includes("</dict>") ? cfg.baseSeb : TEMPLATE;
    xml = setKey(xml, "startURL", `<string>${xmlEsc(startUrlOf(cfg))}</string>`);
    xml = setKey(xml, "URLFilterEnable", "<true/>");
    xml = setKey(xml, "URLFilterEnableContentFilter", "<false/>");
    xml = setKey(xml, "URLFilterRules", rulesXml(allowList(cfg)));
    xml = setKey(xml, "allowQuit", "<true/>");
    // links may open new windows (the start page opens each website in its own window), also to other websites
    xml = setKey(xml, "newBrowserWindowByLinkPolicy", "<integer>2</integer>");
    xml = setKey(xml, "newBrowserWindowByLinkBlockForeign", "<false/>");
    if (quitPassword) xml = setKey(xml, "hashedQuitPassword", `<string>${sha(quitPassword)}</string>`);
    // settings password: needed to open / change these settings in the SEB Configuration Tool (starting SEB never asks it)
    if (adminPassword) xml = setKey(xml, "hashedAdminPassword", `<string>${sha(adminPassword)}</string>`);
    // the PC agent closes SEB when study time ends: no red "last session was not terminated properly" screen
    xml = setKey(xml, "enableSessionVerification", "<false/>");
    // use the SEB Windows service so Ctrl+Alt+Del offers no Task Manager / lock / switch user / sign out
    xml = setKey(xml, "sebServiceIgnore", "<false/>");
    xml = setKey(xml, "sebServicePolicy", "<integer>2</integer>");
    for (const k of ["insideSebEnableStartTaskManager", "insideSebEnableLockThisComputer", "insideSebEnableChangeAPassword",
        "insideSebEnableSwitchUser", "insideSebEnableLogOff", "insideSebEnableShutDown", "insideSebEnableEaseOfAccess",
        "insideSebEnableVmWareClientShade", "insideSebEnableNetworkConnectionSelector"]) xml = setKey(xml, k, "<false/>");
    // speed on slower lab PCs: write only warnings/errors to SEB's log (default writes everything),
    // and keep the browser's file cache between sessions so pages (e.g. YouTube) do not download
    // everything again at each start. Cookies are still cleared at start and end, so no one stays signed in.
    xml = setKey(xml, "logLevel", "<integer>1</integer>");
    xml = setKey(xml, "removeBrowserProfile", "<false/>");
    // run on the NORMAL desktop (taskbar hidden) instead of a separate desktop: lighter on 4 GB PCs and no
    // frozen screen when the lock closes SEB (the PC agent starts the taskbar again afterwards)
    xml = setKey(xml, "createNewDesktop", "<false/>");
    xml = setKey(xml, "killExplorerShell", "<true/>");
    // Wi-Fi button in the study browser's taskbar (pick / reconnect a network without the quit password)
    xml = setKey(xml, "allowWlan", "<true/>");
    // some lab PCs report 0 screens (old graphics driver, VGA cable, screen splitter): SEB then stopped with
    // "Prohibited Display Configuration". It carries on when the count fails; a second screen it can see is still refused
    xml = setKey(xml, "allowedDisplaysMaxNumber", "<integer>1</integer>");
    xml = setKey(xml, "allowedDisplaysIgnoreFailure", "<true/>");
    // apps: no "please close AnyDesk…" question (an own uploaded .seb keeps its own list)
    if (!/<key>prohibitedProcesses<\/key>/.test(xml)) xml = setKey(xml, "prohibitedProcesses", prohibitedXml());
    return xml;
}

// ---------------------------------- the server ----------------------------------
function createItSecurity({ admin, now = () => Date.now() }) {
    const db = admin.firestore();
    const cfgRef = (b) => db.collection("it_security").doc(b);
    const secRef = (b) => db.collection("it_security_secret").doc(b);
    const ok = (json) => ({ status: 200, json: { ok: true, ...(json || {}) } });
    const fail = (message, status = 400) => ({ status, json: { ok: false, message } });

    async function caller(idToken) {
        if (!idToken) return null;
        let t;
        try { t = await admin.auth().verifyIdToken(idToken, true); } catch (e) { return null; }
        if (t.student) return null;
        if (t.staff) {
            const staffId = clean(t.staffId, 128);
            let email = clean(t.email, 200).toLowerCase();
            if (!email && staffId) {
                try { const s = await db.collection("staff_applications").doc(staffId).get(); email = clean(s.exists && s.data().email, 200).toLowerCase(); } catch (e) { }
            }
            return { kind: "staff", uid: t.uid, staffId, email };
        }
        if (((t.firebase || {}).sign_in_provider) !== "password") return null;
        const o = await db.collection("owners").doc(t.uid).get();
        if (o.exists) return { kind: "admin", uid: t.uid, email: clean(t.email, 200), branches: ["ALL"] };
        const s = await db.collection("sub_admins").doc(t.uid).get();
        if (s.exists && s.data().active === true) {
            const br = (Array.isArray(s.data().branches) ? s.data().branches : []).map(code);
            return { kind: "admin", uid: t.uid, email: clean(t.email, 200), branches: br.includes("ALL") ? ["ALL"] : br };
        }
        return null;
    }
    const delegateOf = (cfg, me) => Object.values((cfg && cfg.delegates) || {}).find(d =>
        (d.uid && d.uid === me.uid) || (me.staffId && d.staffId === me.staffId) || (me.email && d.email && d.email === me.email)) || null;
    // { admin: bool, rights } or null
    function accessOf(me, branch, cfg) {
        if (me.kind === "admin") return me.branches.includes("ALL") || me.branches.includes(branch) ? { admin: true, rights: cleanRights({ schedule: 1, sites: 1, password: 1, delegate: 1 }) } : null;
        const d = delegateOf(cfg, me);
        return d ? { admin: false, rights: cleanRights(d.rights), entry: d } : null;
    }
    const by = (me) => me.email || me.uid;
    const logLine = (me, what) => ({ at: now(), by: by(me), what: clean(what, 200) });

    // the staff record's list of IT Security branches (the teacher portal shows the button from it)
    async function markStaff(staffId, branch, on) {
        if (!staffId) return;
        try {
            await db.collection("staff_applications").doc(staffId).update({
                itSecurityBranches: on ? admin.firestore.FieldValue.arrayUnion(branch) : admin.firestore.FieldValue.arrayRemove(branch)
            });
        } catch (e) { console.warn("[it-security] staff mark", e.message); }
    }

    function publicCfg(cfg, acc) {
        const out = {
            enabled: cfg.enabled === true, windows: cfg.windows || [], extra: cfg.extra || [], skip: cfg.skip || [],
            manual: cfg.manual || null, shutdownAfter: cfg.shutdownAfter === true, sites: cfg.sites || [], includePortal: cfg.includePortal !== false, portalHosts: PORTAL_HOSTS,
            startUrl: cfg.startUrl || "", hasBaseSeb: !!cfg.baseSeb, pcKey: cfg.pcKey || "", version: cfg.version || 0,
            updatedAt: cfg.updatedAt || 0, updatedBy: cfg.updatedBy || "", log: (cfg.log || []).slice(-30),
            // PCs that reported a problem in the last 24 hours (e.g. Safe Exam Browser missing)
            alerts: Object.values(cfg.alerts || {}).filter(a => a && a.at > now() - DAY).sort((a, b) => b.at - a.at).slice(0, 50)
        };
        if (acc.admin || acc.rights.delegate) out.delegates = Object.values(cfg.delegates || {}).map(d => ({
            staffId: d.staffId, name: d.name, email: d.email, dept: d.dept || "", rights: cleanRights(d.rights), grantedBy: d.grantedBy || "", at: d.at || 0
        }));
        return out;
    }

    async function post(idToken, body) {
        const me = await caller(idToken);
        if (!me) return fail("Please sign in again (admin, or staff given IT Security).", 401);
        const action = clean(body.action, 20);

        if (action === "mine") {
            if (me.kind === "admin") return ok({ role: "admin", branches: me.branches });
            const snap = await db.collection("it_security").get();
            const list = [];
            snap.forEach(d => { const e = delegateOf(d.data(), me); if (e) list.push({ branch: d.id, rights: cleanRights(e.rights) }); });
            return ok({ role: "staff", branches: list });
        }

        const branch = code(body.branch);
        if (!branch) return fail("Choose a branch.");
        const snap = await cfgRef(branch).get();
        const cfg = snap.exists ? snap.data() : {};
        const acc = accessOf(me, branch, cfg);
        if (!acc) return fail("You have no IT Security access for this branch.", 403);

        if (action === "load") {
            const out = { config: publicCfg(cfg, acc), rights: acc.rights, isAdmin: acc.admin, state: liveState(cfg, now()), serverTime: now() };
            if (acc.rights.password) { const s = await secRef(branch).get(); out.quitPassword = s.exists ? (s.data().quitPassword || "") : ""; out.adminPassword = s.exists ? (s.data().adminPassword || "") : ""; }
            return ok(out);
        }

        if (action === "save") {
            const upd = {}, notes = [];
            let sebChanged = false;
            const want = (k) => Object.prototype.hasOwnProperty.call(body, k);
            if (["enabled", "windows", "extra", "skip", "manual", "shutdownAfter"].some(want)) {
                if (!acc.rights.schedule) return fail("You may not change the timings.", 403);
                if (want("enabled")) { upd.enabled = body.enabled === true; notes.push(upd.enabled ? "switched ON" : "switched OFF"); }
                if (want("shutdownAfter")) { upd.shutdownAfter = body.shutdownAfter === true; notes.push(upd.shutdownAfter ? "auto switch-off ON" : "auto switch-off OFF"); }
                if (want("windows")) { upd.windows = cleanWindows(body.windows); notes.push("weekly timings"); }
                if (want("extra")) { upd.extra = cleanExtra(body.extra); notes.push("extra dates"); }
                if (want("skip")) { upd.skip = cleanSkip(body.skip); notes.push("no-lock dates"); }
                // "lock now" / "unlock now" are gone: the PCs follow only the timings; an old one is cleared
                if (want("manual")) upd.manual = admin.firestore.FieldValue.delete();
            }
            if (["sites", "includePortal", "startUrl", "baseSeb"].some(want)) {
                if (!acc.rights.sites) return fail("You may not change the websites.", 403);
                if (want("sites")) upd.sites = [...new Set((Array.isArray(body.sites) ? body.sites : []).map(cleanHost).filter(Boolean))].slice(0, 200);
                if (want("includePortal")) upd.includePortal = body.includePortal !== false;
                if (want("startUrl")) {
                    const u = clean(body.startUrl, 500);
                    if (u && !/^https?:\/\/[^\s<>"]+$/i.test(u)) return fail("The start page must begin with https://");
                    upd.startUrl = u;
                }
                if (want("baseSeb")) {
                    const x = String(body.baseSeb || "");
                    if (x && (x.length > 400000 || !/<plist[\s>]/.test(x) || !x.includes("</dict>"))) return fail("That .seb file could not be read (it must be an unencrypted SEB settings file).");
                    upd.baseSeb = x || admin.firestore.FieldValue.delete();
                }
                sebChanged = true; notes.push("websites / SEB settings");
            }
            if (want("quitPassword")) {
                if (!acc.rights.password) return fail("You may not change the quit password.", 403);
                const pw = String(body.quitPassword || "");
                if (pw.length < 4 || pw.length > 64) return fail("The quit password needs 4 to 64 characters.");
                await secRef(branch).set({ quitPassword: pw, updatedAt: now(), updatedBy: by(me) }, { merge: true });
                sebChanged = true; notes.push("quit password");
            }
            if (want("adminPassword")) {
                if (!acc.rights.password) return fail("You may not change the settings password.", 403);
                const pw = String(body.adminPassword || "");
                if (pw && (pw.length < 6 || pw.length > 64)) return fail("The settings password needs 6 to 64 characters.");
                await secRef(branch).set({ adminPassword: pw || admin.firestore.FieldValue.delete(), updatedAt: now(), updatedBy: by(me) }, { merge: true });
                sebChanged = true; notes.push(pw ? "settings password" : "settings password removed");
            }
            if (body.newKey === true) {
                if (!acc.admin) return fail("Only the admin can make a new PC key.", 403);
                upd.pcKey = crypto.randomBytes(16).toString("hex"); notes.push("new PC key (old PCs must be set up again)");
            }
            if (!notes.length) return fail("Nothing to save.");
            if (!cfg.pcKey && !upd.pcKey) upd.pcKey = crypto.randomBytes(16).toString("hex");
            if (sebChanged) upd.version = (cfg.version || 0) + 1;
            upd.updatedAt = now(); upd.updatedBy = by(me);
            upd.log = [...(cfg.log || []), logLine(me, notes.join(", "))].slice(-60);
            await cfgRef(branch).set(upd, { merge: true });
            const fresh = (await cfgRef(branch).get()).data() || {};
            return ok({ config: publicCfg(fresh, acc), state: liveState(fresh, now()) });
        }

        if (action === "delegate") {
            if (!acc.rights.delegate) return fail("You may not give IT Security to others.", 403);
            const staffId = clean(body.staffId, 128);
            if (!staffId || staffId.includes("/")) return fail("Choose a staff member.");
            const s = await db.collection("staff_applications").doc(staffId).get();
            if (!s.exists) return fail("Staff member not found.");
            const x = s.data() || {}, det = x.details || {};
            const find = (re) => { const k = Object.keys(det).find(k => re.test(k.toLowerCase())); return k ? clean(det[k], 120) : ""; };
            const rights = cleanRights(body.rights, acc.admin ? null : acc.rights);
            if (!RIGHTS.some(k => rights[k])) return fail("Tick at least one right.");
            const entry = {
                staffId, uid: clean(x.authUid, 128), email: clean(x.email, 200).toLowerCase(),
                name: find(/name/) || clean(x.name, 120) || clean(x.email, 120), dept: find(/department|subject/),
                rights, grantedBy: by(me), grantedByUid: me.uid, at: now()
            };
            if (!acc.admin) {
                const old = (cfg.delegates || {})[staffId];
                if (old && old.grantedByUid !== me.uid) return fail("This person's access was given by someone else; only they or the admin can change it.", 403);
            }
            await cfgRef(branch).set({
                delegates: { [staffId]: entry }, pcKey: cfg.pcKey || crypto.randomBytes(16).toString("hex"),
                log: [...(cfg.log || []), logLine(me, "gave access to " + entry.name + " (" + RIGHTS.filter(k => rights[k]).join(", ") + ")")].slice(-60)
            }, { merge: true });
            await markStaff(staffId, branch, true);
            const fresh = (await cfgRef(branch).get()).data() || {};
            return ok({ config: publicCfg(fresh, acc) });
        }

        if (action === "revoke") {
            const staffId = clean(body.staffId, 128);
            const d = (cfg.delegates || {})[staffId];
            if (!d) return fail("Not found.");
            const self = d === acc.entry;
            if (!acc.admin && !self && !(acc.rights.delegate && d.grantedByUid === me.uid)) return fail("Only the admin, or the person who gave this access, can remove it.", 403);
            await cfgRef(branch).update({
                ["delegates." + staffId]: admin.firestore.FieldValue.delete(),
                log: [...(cfg.log || []), logLine(me, "removed access of " + (d.name || staffId))].slice(-60)
            });
            await markStaff(staffId, branch, false);
            const fresh = (await cfgRef(branch).get()).data() || {};
            return ok({ config: acc.admin || !self ? publicCfg(fresh, acc) : null });
        }
        return fail("Unknown action.");
    }

    // the PCs: live state / the .seb file (branch + PC key, no login)
    async function get(q) {
        const branch = code(q.b), key = clean(q.k, 64);
        if (!branch || !/^[a-f0-9]{32}$/.test(key)) return { status: 400, json: { ok: false, message: "Bad request." } };
        const snap = await cfgRef(branch).get();
        const cfg = snap.exists ? snap.data() : null;
        const good = !!(cfg && cfg.pcKey && cfg.pcKey.length === key.length && crypto.timingSafeEqual(Buffer.from(cfg.pcKey), Buffer.from(key)));
        if (!good) return { status: 403, json: { ok: false, message: "Wrong PC key." } };
        // a PC reports a problem (the agent sends this at most every 30 minutes): shown on the admin page
        if (q.alert === "noseb") {
            const pc = clean(q.pc, 40).replace(/[^A-Za-z0-9_-]/g, "_") || "PC";
            try { await cfgRef(branch).set({ alerts: { [pc]: { pc, problem: "Safe Exam Browser missing", at: now() } } }, { merge: true }); } catch (e) { }
        }
        if (q.seb) {
            const s = await secRef(branch).get();
            const pw = s.exists ? s.data().quitPassword : "";
            if (!pw) return { status: 409, json: { ok: false, message: "Set the quit password first." } };
            return { status: 200, seb: buildSeb(cfg, pw, s.data().adminPassword || ""), version: cfg.version || 0 };
        }
        const st = liveState(cfg, now());
        const sec = await secRef(branch).get();
        const pw = sec.exists ? sec.data().quitPassword : "";
        return {
            status: 200, json: {
                ok: true, branch, enabled: cfg.enabled === true, active: st.active, until: st.until, next: st.next, manual: st.manual,
                version: cfg.version || 0, serverTime: now(),
                // switch the PC off after the day's last study hours (the PC agent decides; only PCs that were on before then)
                shutdown: cfg.enabled === true && cfg.shutdownAfter === true, dayEnd: dayEndOf(cfg, now()),
                // the PC's red screen checks the quit password against this (the .seb file carries the same hash)
                quitHash: pw ? sha(pw) : "",
                // for a PC that loses the internet: it keeps following the weekly timings it saw last
                windows: cfg.windows || [], extra: cfg.extra || [], skip: cfg.skip || []
            }
        };
    }

    return { post, get };
}

module.exports = { createItSecurity, liveState, dayEndOf, buildSeb, cleanHost, cleanWindows, cleanExtra, periodsOn, PORTAL_HOSTS };
