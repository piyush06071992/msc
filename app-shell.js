// app-shell.js — everything about the Android app, shared by the main page, the login pages and the portals.
//
//   MinervaApp.isNative()            true inside the Android app
//   MinervaApp.info()                -> Promise<{ version, build }>  ("old" for app builds without the App plugin)
//   MinervaApp.remember / recall / forget(kind, data)   login details kept ONLY inside the app (never in a browser)
//   MinervaApp.updateCheck()         in the app: big "Update the app" screen when a newer APK is out (app-version.json)
//   MinervaApp.installBanner()       Android browser: big "Get the app" screen (Later = 12 hours); opens the app if installed
(function () {
    const PKG = "com.minervastudycircle.academy";   // the app (the first app, com.minervastudycircle.app, is replaced by it)
    const ua = navigator.userAgent || "";
    const isAndroid = /Android/i.test(ua);
    const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }, del(k) { try { localStorage.removeItem(k); } catch (e) { } } };

    // ---------- version ----------
    let infoP = null;
    function info() {
        if (infoP) return infoP;
        infoP = (async () => {
            if (!isNative()) return { version: "", build: "" };
            const P = window.Capacitor.Plugins || {};
            if (!P.App || !P.App.getInfo) return { version: "old", build: "" };   // APKs built before Dec 2026
            try { const i = await P.App.getInfo(); return { version: String(i.version || ""), build: String(i.build || "") }; }
            catch (e) { return { version: "old", build: "" }; }
        })();
        return infoP;
    }
    const cmp = (a, b) => {   // "2.1.0" vs "2.0.3"; "old" is older than everything
        if (a === b) return 0; if (a === "old") return -1; if (b === "old") return 1;
        const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
        for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
        return 0;
    };
    let cfgP = null;
    // "latest" = the version of the APK file that is REALLY on the download link (the build stamps it on the file
    // when it uploads it, ~15 min after the website changes); app-version.json alone would ask phones to update
    // before the new file exists, and they would download the old one again
    const apkVersion = (apkUrl) => {
        const meta = String(apkUrl || "").replace(/[?&]alt=media/, "");
        if (!/^https:\/\/firebasestorage\.googleapis\.com\//.test(meta)) return Promise.resolve("");
        return Promise.race([
            fetch(meta + (meta.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" }).then(r => r.ok ? r.json() : null)
                .then(m => (m && m.metadata && m.metadata.version) || "").catch(() => ""),
            new Promise(r => setTimeout(() => r(""), 6000))
        ]);
    };
    const config = () => cfgP || (cfgP = fetch("/app-version.json?t=" + Date.now(), { cache: "no-store" }).then(r => r.json())
        .then(async c => { if (c && c.apkUrl) { const v = await apkVersion(c.apkUrl); if (v) c.latest = v; } return c; })
        .catch(() => null));

    // ---------- remembered login (app only) ----------
    // kept in the app's own private storage on that phone; a browser (lab PC) never keeps a password here —
    // Chrome's own "Save password?" handles browsers.
    const KEY = (kind) => "minervaAppLogin:" + kind;
    function remember(kind, data) { if (isNative()) store.set(KEY(kind), btoa(unescape(encodeURIComponent(JSON.stringify(data || {}))))); }
    function recall(kind) {
        if (!isNative()) return null;
        const v = store.get(KEY(kind)); if (!v) return null;
        try { return JSON.parse(decodeURIComponent(escape(atob(v)))); } catch (e) { return null; }
    }
    function forget(kind) { store.del(KEY(kind)); }

    // ---------- big screens ----------
    const CSS = `#mn-app{position:fixed;inset:0;z-index:2147482000;background:rgba(15,23,42,.9);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
#mn-app .bx{background:#fff;color:#0f172a;border-radius:26px;max-width:430px;width:100%;padding:26px 22px;box-shadow:0 20px 60px rgba(0,0,0,.45);text-align:center;max-height:92vh;overflow:auto}
#mn-app img{width:76px;height:76px;object-fit:contain;border-radius:18px;background:#fff;box-shadow:0 4px 14px rgba(0,0,0,.12);padding:6px}
#mn-app h2{font-size:22px;font-weight:900;margin:14px 0 6px;line-height:1.2}
#mn-app p{font-size:14px;color:#475569;margin:0 0 12px;line-height:1.5}
#mn-app ul{text-align:left;font-size:14px;color:#1e293b;margin:0 0 16px;padding-left:4px;list-style:none;line-height:1.9}
#mn-app .btn{display:block;width:100%;border:0;border-radius:16px;padding:16px;font-size:16px;font-weight:900;cursor:pointer;margin-top:10px;text-decoration:none}
#mn-app .go{background:linear-gradient(135deg,#059669,#047857);color:#fff;box-shadow:0 8px 20px rgba(5,150,105,.35)}
#mn-app .blue{background:#2563eb;color:#fff}
#mn-app .later{background:#f1f5f9;color:#475569;font-size:14px}
#mn-app .small{font-size:12px;color:#64748b;margin-top:12px}
#mn-app .tag{display:inline-block;background:#fef3c7;color:#92400e;border-radius:999px;padding:3px 12px;font-size:12px;font-weight:800}`;
    function sheet(html) {
        if (!document.getElementById("mn-app-css")) { const s = document.createElement("style"); s.id = "mn-app-css"; s.textContent = CSS; document.head.appendChild(s); }
        let el = document.getElementById("mn-app");
        if (!el) { el = document.createElement("div"); el.id = "mn-app"; document.body.appendChild(el); }
        el.innerHTML = `<div class="bx">${html}</div>`;
        return el;
    }
    const close = () => { const el = document.getElementById("mn-app"); if (el) el.remove(); };
    const LATER_MS = 12 * 3600 * 1000;
    const snoozed = (k) => (+store.get(k) || 0) > Date.now();
    const snooze = (k) => store.set(k, String(Date.now() + LATER_MS));

    // Opens the app when it is installed (APKs from Dec 2026 answer the minervaapp:// link); otherwise Chrome
    // goes to the download link by itself.
    function openOrInstall(apkUrl) {
        const path = location.pathname + location.search;
        location.href = "intent://open" + path + "#Intent;scheme=minervaapp;package=" + PKG + ";S.browser_fallback_url=" + encodeURIComponent(apkUrl) + ";end";
    }
    async function installedHere() {
        try { if (navigator.getInstalledRelatedApps) return (await navigator.getInstalledRelatedApps()).some(a => a.id === PKG); } catch (e) { }
        return null;   // cannot tell
    }

    // ---------- Android browser: get the app ----------
    // resolves when the screen is closed with Later (or at once when it is not shown), so a login page can
    // show the notification check only after it
    async function installBanner() {
        if (!isAndroid || isNative()) return false;
        if (snoozed("minervaAppBannerLater")) return false;
        const cfg = await config(); if (!cfg || !cfg.apkUrl) return false;
        const have = await installedHere();
        const later = `<button class="btn later" data-a="later">Later</button>`;
        const el = have === true
            ? sheet(`<img src="/logo.png?v=2" alt=""><h2>Open the Minerva app</h2><p>The app is already on this phone. Use it for alerts and faster loading.</p>
                <button class="btn go" data-a="open">📱 Open the app</button>${later}`)
            : sheet(`<img src="/logo.png?v=2" alt=""><h2>Get the Minerva app</h2>
                <ul><li>🔔 Exam, timetable and notice alerts</li><li>🔑 Remembers your login</li><li>⚡ Opens straight into your portal</li></ul>
                <button class="btn go" data-a="open">⬇️ ${have === false ? "Install the app" : "Open / Install the app"}</button>${later}
                <p class="small">After the download, tap the file and then <b>Install</b>. If the phone asks, allow <b>Install unknown apps</b> for Chrome.<br><a href="/install.html#android" style="color:#2563eb;font-weight:800">Step-by-step help for your phone · इंस्टॉल गाइड</a></p>`);
        el.querySelector("[data-a=open]").onclick = () => { have === false ? (location.href = cfg.apkUrl) : openOrInstall(cfg.apkUrl); };
        return new Promise((res) => { el.querySelector("[data-a=later]").onclick = () => { snooze("minervaAppBannerLater"); close(); res(true); }; });
    }

    // ---------- inside the app: update ----------
    // first app (old name, cannot be updated): move to the new app. Download, Install, then "Open the new app";
    // the new app then removes this one with one OK.
    function moveToNewApp(cfg) {
        const el = sheet(`<img src="/logo.png?v=2" alt=""><h2>New Minerva app</h2>
            <p>Minerva has a new app with your password saved, faster loading and reliable alerts.</p>
            <ul><li>1️⃣ Tap <b>Get the new app</b>, then tap <b>Install</b></li><li>2️⃣ Come back here and tap <b>Open the new app</b></li><li>3️⃣ The new app removes this old one: just tap <b>OK</b></li></ul>
            <button class="btn go" data-a="get">⬇️ Get the new app</button>
            <button class="btn blue" data-a="open">📱 Open the new app</button>
            <p class="small">If the phone asks, allow <b>Install unknown apps</b>.</p>`);
        el.querySelector("[data-a=get]").onclick = () => { location.href = cfg.apkUrl; };
        el.querySelector("[data-a=open]").onclick = () => { location.href = "minervaapp://open" + location.pathname; };
    }

    // new app: the old app is still on the phone -> ask Android to remove it (one OK)
    function removeOld() {
        const K = window.AndroidKiosk;
        if (!K || typeof K.hasOldApp !== "function" || !K.hasOldApp()) return;
        if (sessionStorage.getItem("minervaOldAppNotNow")) return;
        const el = sheet(`<img src="/logo.png?v=2" alt=""><h2>Finishing setup</h2>
            <p>The old Minerva app is still on this phone. Remove it so you have only this one.</p>
            <button class="btn go" data-a="rm">✅ Remove old app</button>
            <p class="small">The phone asks <b>"Do you want to uninstall this app?"</b> — tap <b>OK</b>.</p>
            <button class="btn later" data-a="nn">Not now</button>`);
        el.querySelector("[data-a=rm]").onclick = () => {
            K.removeOldApp();
            // Android's "uninstall?" popup does not hide this page, so look every second until the old app is gone
            let n = 0;
            const t = setInterval(() => { n++; if (!K.hasOldApp()) { clearInterval(t); close(); } else if (n > 120) clearInterval(t); }, 1000);
        };
        el.querySelector("[data-a=nn]").onclick = () => { try { sessionStorage.setItem("minervaOldAppNotNow", "1"); } catch (e) { } close(); };
        const recheck = () => { if (!K.hasOldApp()) { close(); document.removeEventListener("visibilitychange", recheck); window.removeEventListener("focus", recheck); } };
        document.addEventListener("visibilitychange", recheck);
        window.addEventListener("focus", recheck);
    }

    async function updateCheck() {
        if (!isNative()) return;
        const [cfg, me] = await Promise.all([config(), info()]);
        if (me.version !== "old") removeOld();
        if (!cfg || !cfg.latest || !cfg.apkUrl) return;
        if (me.version === "old") return moveToNewApp(cfg);
        // the "Update the Minerva app" screen is switched off: the Play Store brings updates
        if (!cfg.showUpdateScreen) return;
        if (cmp(me.version, cfg.latest) >= 0) return;
        // installed from Google Play: Play brings the updates. Never send it to the APK link (a different signature:
        // "App not installed", and uninstalling would take a tester out of the Play test)
        const K = window.AndroidKiosk;
        let src = null; try { src = K && typeof K.installer === "function" ? String(K.installer() || "") : null; } catch (e) { }
        if (src === "com.android.vending") return;
        const must = src !== null && cfg.minimum && cmp(me.version, cfg.minimum) < 0;   // never forced when the source is unknown
        if (!must && snoozed("minervaAppUpdateLater:" + cfg.latest)) return;
        const el = sheet(`<img src="/logo.png?v=2" alt=""><h2>Update the Minerva app</h2>
            <p><span class="tag">Your version: ${me.version === "old" ? "old" : me.version} → new: ${cfg.latest}</span></p>
            <p>${cfg.notes || "The new version keeps your login and gets alerts more reliably."}</p>
            ${src === null ? `<p><b>Installed from the Google Play Store?</b> Then do NOT download here: update from Play (or wait, Play updates it by itself).</p>
            <button class="btn go" data-a="play">▶️ Open in Play Store</button>` : ""}
            <button class="btn ${src === null ? "later" : "go"}" data-a="get">⬇️ ${src === null ? "Not from Play: download update" : "Download update"}</button>
            ${must ? "" : `<button class="btn later" data-a="later">Later</button>`}
            <p class="small">Open the downloaded file and tap <b>Update</b>.${src === null ? "" : " If it says <b>App not installed</b>, uninstall the old Minerva app once, then install the new one."}</p>`);
        const pb = el.querySelector("[data-a=play]"); if (pb) pb.onclick = () => { location.href = "market://details?id=" + PKG; };
        // links outside the website open in the phone's browser, which downloads the file
        el.querySelector("[data-a=get]").onclick = () => { location.href = cfg.apkUrl; };
        const l = el.querySelector("[data-a=later]"); if (l) l.onclick = () => { snooze("minervaAppUpdateLater:" + cfg.latest); close(); };
    }

    window.MinervaApp = { isNative, info, remember, recall, forget, updateCheck, installBanner, config, cmp };
    document.addEventListener("DOMContentLoaded", () => {
        if (!isNative()) return;
        setTimeout(() => updateCheck().catch(() => { }), 1500);
        // "Open the app" from the browser arrives as minervaapp://open/<page>: show that page here
        try {
            const P = window.Capacitor.Plugins || {};
            if (P.App && P.App.addListener) P.App.addListener("appUrlOpen", (e) => {
                const m = String((e && e.url) || "").match(/^minervaapp:\/\/open(\/[^#]*)?/);
                if (m) location.href = location.origin + (m[1] && m[1] !== "/" ? m[1] : "/");
            });
        } catch (e) { }
    });
})();
