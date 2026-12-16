// notify-gate.js — "notifications must be ON" check for the login pages and the portals.
// Works the same in the Android app (Capacitor) and in any browser (Chrome on Android, Safari home-screen app on iPhone/iPad, computers).
//
//   MinervaNotify.gate({ soft })      -> Promise<{ ok, token, platform, warning? }>
//       shows a full-screen card until notifications are on for this device (soft: a "Skip for now" link too).
//       Devices that cannot do notifications at all (old iPhone, Firefox on iPhone, ...) get a red warning and go through.
//   MinervaNotify.save(docRef)        -> stores this device's token on the person's record (keeps every device)
//   MinervaNotify.guard(docRef, opts) -> portals: runs gate() on every open and saves the token if it changed
(function () {
    const VAPID_KEY = "BNRj05AzoopGwYm3ruRhIu7x3xn0SrSPGKELJ7ruSZwyvx33WqQPAav0HUPi8GmbI4LbRemlxgzoWgX9EcadgW4";
    const PUSH_CFG = { apiKey: "AIzaSyCSXjpko1RN6D4a3yYqFYdsZOfdxord-MQ", authDomain: "shop-portal-bbbbb.firebaseapp.com", projectId: "shop-portal-bbbbb", storageBucket: "shop-portal-bbbbb.firebasestorage.app", messagingSenderId: "701377739976", appId: "1:701377739976:web:99998220272090e56e79fd" };
    const MSG_SDK = "https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging-compat.js";
    const ua = navigator.userAgent || "";
    const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const standalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    const inApp = /FBAN|FBAV|Instagram|WhatsApp|Line\/|Snapchat|; wv\)|GSA\//i.test(ua);
    const iosVer = (() => { const m = ua.match(/OS (\d+)_(\d+)/); return m ? +m[1] + (+m[2]) / 100 : 0; })();
    let token = null, platform = "";

    // ---------- what kind of device is this ----------
    function kind() {
        if (isNative()) return "app";
        if (isIOS) {
            if (inApp) return "inapp";
            if (iosVer && iosVer < 16.04) return "unsupported";          // Apple added web notifications in iOS 16.4
            if (!/Safari/i.test(ua) || /CriOS|FxiOS|EdgiOS/i.test(ua)) return standalone() ? "web" : "ios-browser";
            return standalone() ? "web" : "ios-safari";
        }
        if (inApp) return "inapp";
        if (!("Notification" in window) || !("serviceWorker" in navigator) || !window.isSecureContext) return "unsupported";
        return "web";
    }

    function loadSdk() {
        if (firebase.messaging) return Promise.resolve();
        return new Promise((res, rej) => { const s = document.createElement("script"); s.src = MSG_SDK; s.onload = res; s.onerror = () => rej(new Error("Could not load the notification service. Check the internet.")); document.head.appendChild(s); });
    }

    // ---------- browser ----------
    async function webToken() {
        await loadSdk();
        const reg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
        await navigator.serviceWorker.ready;
        // own Firebase app with the full settings (some pages start Firebase without appId / sender id)
        const app = firebase.apps.find((x) => x.name === "minerva-push") || firebase.initializeApp(PUSH_CFG, "minerva-push");
        const t = await firebase.messaging(app).getToken({ vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
        if (!t) throw new Error("This browser did not give a notification address. Try again.");
        return t;
    }

    // ---------- Android app ----------
    function nativePush() { return window.Capacitor.Plugins.PushNotifications; }
    function nativeToken() {
        const P = nativePush();
        return new Promise(async (res, rej) => {
            const t = setTimeout(() => rej(new Error("The app did not register for notifications. Check the internet and try again.")), 15000);
            try {
                await P.addListener("registration", (x) => { clearTimeout(t); res(x.value); });
                await P.addListener("registrationError", (e) => { clearTimeout(t); rej(new Error((e && e.error) || "Registration failed")); });
                await P.register();
            } catch (e) { clearTimeout(t); rej(e); }
        });
    }
    async function nativeState() { try { return (await nativePush().checkPermissions()).receive; } catch (e) { return "denied"; } }

    // state: 'granted' | 'prompt' | 'denied'
    async function state() {
        const k = kind();
        if (k === "app") { const s = await nativeState(); return s === "granted" ? "granted" : (s === "denied" ? "denied" : "prompt"); }
        if (k !== "web") return k;
        return Notification.permission === "granted" ? "granted" : (Notification.permission === "denied" ? "denied" : "prompt");
    }

    async function getToken() {
        if (token) return token;
        if (kind() === "app") { token = await nativeToken(); platform = "Android App"; }
        else { token = await webToken(); platform = (isIOS ? "iPhone/iPad" : isAndroid ? "Android" : "Computer") + " browser" + (standalone() ? " (home screen)" : ""); }
        try { localStorage.setItem("minervaPushToken", token); } catch (e) { }
        return token;
    }

    // ---------- the full-screen card ----------
    const CSS = `#mn-gate{position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.92);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
#mn-gate .bx{background:#fff;color:#0f172a;border-radius:22px;max-width:420px;width:100%;padding:24px 22px;box-shadow:0 20px 60px rgba(0,0,0,.4);max-height:92vh;overflow:auto}
#mn-gate .ic{font-size:44px;text-align:center;line-height:1}
#mn-gate h2{font-size:19px;font-weight:900;text-align:center;margin:10px 0 6px}
#mn-gate p{font-size:14px;color:#475569;text-align:center;margin:0 0 14px;line-height:1.45}
#mn-gate ol{font-size:14px;color:#1e293b;margin:0 0 16px;padding-left:22px;line-height:1.6}
#mn-gate ol li{margin-bottom:6px}#mn-gate b{color:#0f172a}
#mn-gate .btn{display:block;width:100%;border:0;border-radius:14px;padding:14px;font-size:15px;font-weight:900;cursor:pointer;margin-top:8px}
#mn-gate .go{background:#2563eb;color:#fff}#mn-gate .go:disabled{opacity:.6}
#mn-gate .alt{background:#f1f5f9;color:#334155}
#mn-gate .skip{background:none;color:#64748b;font-size:12px;font-weight:700;text-decoration:underline;padding:8px}
#mn-gate .err{background:#fef2f2;color:#b91c1c;border-radius:12px;padding:10px 12px;font-size:13px;font-weight:700;margin-top:10px;display:none}
#mn-gate .warn{background:#fef2f2;border:2px solid #fecaca}
#mn-gate .k{display:inline-block;background:#e2e8f0;border-radius:6px;padding:0 6px;font-weight:800}`;

    function steps(k) {
        if (k === "ios-safari") return { ic: "📲", t: "Add Minerva to your Home Screen", p: "On iPhone and iPad, notifications work only from the Home Screen icon.",
            ol: ["Tap the <b>Share</b> button <span class='k'>⬆︎</span> (bottom of Safari, or top on iPad).", "Scroll and tap <b>Add to Home Screen</b>, then <b>Add</b>.", "Close Safari and open <b>Minerva</b> from the new icon on your Home Screen.", "Sign in there and tap <b>Allow</b> when asked."] };
        if (k === "ios-browser") return { ic: "🧭", t: "Open this page in Safari", p: "On iPhone and iPad only Safari can add Minerva to the Home Screen.",
            ol: ["Tap <b>Copy link</b> below.", "Open <b>Safari</b>, paste the link and open it.", "Then tap Share <span class='k'>⬆︎</span> → <b>Add to Home Screen</b>."], copy: true };
        if (k === "inapp") return { ic: "🌐", t: "Open in " + (isIOS ? "Safari" : "Chrome"), p: "This page was opened inside another app (WhatsApp, Instagram…). Notifications do not work there.",
            ol: isIOS ? ["Tap <b>Copy link</b> below.", "Open <b>Safari</b> and paste the link."] : ["Tap <b>Open in Chrome</b> below.", "If nothing happens: tap the <b>⋮</b> menu → <b>Open in Chrome</b>."], copy: true, chrome: !isIOS };
        if (k === "denied-app") return { ic: "🔕", t: "Notifications are blocked", p: "Turn them on in the phone settings, then come back.",
            ol: ["Open phone <b>Settings</b> → <b>Apps</b> → <b>Minerva</b>.", "Tap <b>Notifications</b> and switch it <b>On</b>.", "Come back here and tap <b>Check again</b>."] };
        if (k === "denied") return { ic: "🔕", t: "Notifications are blocked", p: "This browser was told to block Minerva. It cannot ask again, so please switch it on yourself.",
            ol: isIOS ? ["Open iPhone <b>Settings</b> → <b>Notifications</b> → <b>Minerva</b>.", "Switch on <b>Allow Notifications</b>.", "Come back and tap <b>Check again</b>."]
                : isAndroid ? ["Tap the <b>🔒</b> (or <b>⚙︎</b>) left of the web address at the top.", "Tap <b>Permissions</b> → <b>Notifications</b> → <b>Allow</b>.", "If you don't see it: Chrome <b>⋮</b> → Settings → Site settings → Notifications → Minerva → Allow.", "Tap <b>Check again</b>."]
                : ["Click the <b>🔒</b> left of the web address.", "Set <b>Notifications</b> to <b>Allow</b>.", "Click <b>Check again</b>."] };
        if (isComputer()) return { ic: "🔔", t: "Get alerts on this computer too?", p: "Optional. Your phone keeps getting all alerts either way. On a shared or lab computer, choose <b>Not now</b>.", ol: [] };
        return { ic: "🔔", t: "Turn on notifications", p: "Minerva sends exam, timetable and notice alerts to this device. Tap the button, then tap <b>Allow</b>.", ol: [] };
    }

    function open(k, soft) {
        let el = document.getElementById("mn-gate");
        if (!document.getElementById("mn-gate-css")) { const s = document.createElement("style"); s.id = "mn-gate-css"; s.textContent = CSS; document.head.appendChild(s); }
        if (!el) { el = document.createElement("div"); el.id = "mn-gate"; document.body.appendChild(el); }
        const s = steps(k), ask = k === "prompt";
        el.innerHTML = `<div class="bx"><div class="ic">${s.ic}</div><h2>${s.t}</h2><p>${s.p}</p>${s.ol.length ? `<ol>${s.ol.map(x => `<li>${x}</li>`).join("")}</ol>` : ""}
            ${ask ? `<button class="btn go" data-a="allow">🔔 Turn on notifications</button>` : ""}
            ${s.chrome ? `<button class="btn go" data-a="chrome">Open in Chrome</button>` : ""}
            ${s.copy ? `<button class="btn alt" data-a="copy">📋 Copy link</button>` : ""}
            ${(k === "denied" || k === "denied-app") ? `<button class="btn go" data-a="check">🔄 Check again</button>` : ""}
            <div class="err"></div>
            ${soft ? `<button class="btn skip" data-a="skip">${isComputer() ? "Not now" : "Skip for now"}</button>` : ""}</div>`;
        return el;
    }
    function close() { const el = document.getElementById("mn-gate"); if (el) el.remove(); }

    function warnUnsupported() {
        return new Promise((res) => {
            const el = open("prompt", false);
            el.querySelector(".bx").classList.add("warn");
            el.querySelector(".bx").innerHTML = `<div class="ic">⚠️</div><h2>This device cannot get notifications</h2>
                <p>${isIOS ? "Please update the iPhone/iPad to iOS 16.4 or newer and open Minerva in Safari." : "Please use <b>Chrome</b> (Android / computer) for alerts."}<br><br>You can still sign in, but <b>you will miss exam, timetable and notice alerts</b> on this device.</p>
                <button class="btn alt" data-a="ok">I understand — continue</button>`;
            el.querySelector("[data-a=ok]").onclick = () => { close(); res(); };
        });
    }

    // ---------- main ----------
    // computers (Windows / Mac / Linux browsers): alerts are optional — "Not now" is offered and remembered for a week.
    // Phones and tablets (app or browser): compulsory, as before.
    const isComputer = () => !isNative() && !isIOS && !isAndroid && !/Mobi|Tablet|Silk|Kindle/i.test(ua);
    const SKIP_KEY = "minervaPushComputerSkip";
    let running = null;
    function gate(opts) { return running || (running = run(opts || {}).finally(() => { running = null; })); }
    async function run(opts) {
        let soft = !!opts.soft;
        if (isComputer()) {
            soft = true;
            let at = 0; try { at = +localStorage.getItem(SKIP_KEY) || 0; } catch (e) { }
            if (Date.now() - at < 7 * 86400000 && await state() !== "granted") return { ok: false, skipped: true };
            if (await state() === "denied") return { ok: false, skipped: true };   // blocked on purpose on this computer: don't nag
        }
        // Android phone with the Minerva app installed: alerts go to the app only (no double alerts, no Chrome "Unsubscribe")
        if (await appOnThisPhone()) { await dropBrowserAlerts(); await appNote(); return { ok: false, viaApp: true }; }
        const r = await ask(soft);
        if (r.skipped && isComputer()) { try { localStorage.setItem(SKIP_KEY, String(Date.now())); } catch (e) { } }
        if (r.ok && kind() === "app") await battery(soft);
        return r;
    }
    async function ask(soft) {
        const k0 = kind();
        if (k0 === "unsupported") { await warnUnsupported(); return { ok: false, warning: "unsupported" }; }
        let st = await state();
        if (st === "granted") {
            try { return { ok: true, token: await getToken(), platform }; }
            catch (e) { console.warn("[notify] token", e); st = "prompt"; }
        }
        return new Promise((resolve) => {
            const draw = (k) => {
                const el = open(k === "denied" && k0 === "app" ? "denied-app" : k, soft);
                const err = el.querySelector(".err");
                const say = (m) => { err.textContent = m; err.style.display = "block"; };
                const done = async () => {
                    try { const t = await getToken(); close(); resolve({ ok: true, token: t, platform }); }
                    catch (e) { tokenFailed(el, e, say, resolve); }
                };
                el.querySelectorAll("[data-a]").forEach((b) => b.onclick = async () => {
                    const a = b.dataset.a;
                    if (a === "skip") { close(); return resolve({ ok: false, skipped: true }); }
                    if (a === "copy") { try { await navigator.clipboard.writeText(location.href); b.textContent = "✅ Link copied"; } catch (e) { prompt("Copy this link:", location.href); } return; }
                    if (a === "chrome") { location.href = "intent://" + location.host + location.pathname + location.search + "#Intent;scheme=https;package=com.android.chrome;end"; return; }
                    b.disabled = true;
                    if (a === "allow") {
                        let r;
                        if (k0 === "app") { try { r = (await nativePush().requestPermissions()).receive; } catch (e) { r = "denied"; } }
                        else { try { r = await Notification.requestPermission(); } catch (e) { r = Notification.permission; } }
                        if (r === "granted") { b.textContent = "Saving…"; return done(); }
                        b.disabled = false;
                        return draw(r === "denied" ? "denied" : "prompt");
                    }
                    if (a === "check") {
                        const s = await state();
                        if (s === "granted") { b.textContent = "Saving…"; return done(); }
                        b.disabled = false;
                        if (k0 === "web" && s === "denied") return say("Still blocked. If you have switched it on, the page will reload now.") || setTimeout(() => location.reload(), 1500);
                        return draw(s);
                    }
                });
            };
            draw(st);
        });
    }

    // notifications are allowed, but the phone could not get its alert address (no internet, Wi-Fi blocking Google's
    // notification service, Google Play services old / off, phone without Google services, wrong date and time):
    // say why in plain words and never lock the person out. Tried again on the next open.
    function tokenFailed(el, e, say, resolve) {
        const raw = String((e && e.message) || e || "");
        const svc = /SERVICE_NOT_AVAILABLE|AUTHENTICATION_FAILED|MISSING_INSTANCEID_SERVICE|TOO_MANY_REGISTRATIONS|TIMEOUT|INTERNAL_SERVER_ERROR|IOException|did not register/i.test(raw);
        say(svc ? "This phone could not reach Google's notification service right now. Check: internet / mobile data is on (some Wi-Fi blocks it), Google Play services is updated, phone date & time is set to automatic." : raw);
        const go = el.querySelector("[data-a=allow], [data-a=check]");
        if (go) { go.disabled = false; go.textContent = "🔄 Try again"; }
        if (!el.querySelector("[data-a=later]")) {
            const b = document.createElement("button");
            b.className = "btn alt"; b.dataset.a = "later"; b.textContent = "Continue for now (try again later)";
            b.onclick = () => { close(); resolve({ ok: false, warning: "token", error: raw }); };
            el.querySelector(".err").after(b);
        }
    }

    // ---------- Android app: battery saver must not hold back alerts ----------
    // App 2.1+ has AndroidKiosk.batteryFree() / askBatteryFree(). Older apps skip this (their update screen brings 2.1).
    const AUTOSTART = /xiaomi|redmi|poco|oppo|realme|oneplus|vivo|iqoo|huawei|honor|tecno|infinix|itel|asus|lenovo|letv/i;
    function battery(soft) {
        const K = window.AndroidKiosk;
        if (!K || typeof K.batteryFree !== "function") return Promise.resolve();
        if (K.batteryFree()) return autostart(K);
        return new Promise((resolve) => {
            const el = open("prompt", soft);
            const bx = el.querySelector(".bx");
            bx.innerHTML = `<div class="ic">🔋</div><h2>Allow Minerva in the background</h2>
                <p>Battery saver can delay or block your alerts. Tap the button, then tap <b>Allow</b>.</p>
                <button class="btn go" data-a="bat">🔋 Allow</button>
                <ol style="display:none" id="mn-bat-steps"><li>Open phone <b>Settings</b> → <b>Apps</b> → <b>Minerva</b> → <b>Battery</b>.</li><li>Choose <b>Unrestricted</b> / <b>No restrictions</b> / <b>Don't optimise</b>.</li><li>Come back and tap <b>Check again</b>.</li></ol>
                <button class="btn alt" data-a="set" style="display:none">⚙️ Open app settings</button>
                <button class="btn go" data-a="chk" style="display:none">🔄 Check again</button>
                ${soft ? `<button class="btn skip" data-a="skip">Skip for now</button>` : ""}`;
            let tries = 0;
            const finish = () => { cleanup(); close(); autostart(K).then(resolve); };
            const recheck = () => { try { if (K.batteryFree()) finish(); } catch (e) { } };
            const onVis = () => { if (!document.hidden) setTimeout(recheck, 400); };
            const cleanup = () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", onVis); };
            document.addEventListener("visibilitychange", onVis); window.addEventListener("focus", onVis);
            const steps = () => { ["#mn-bat-steps", "[data-a=set]", "[data-a=chk]"].forEach((q) => { const x = bx.querySelector(q); if (x) x.style.display = "block"; }); };
            bx.querySelector("[data-a=bat]").onclick = () => { tries++; try { K.askBatteryFree(); } catch (e) { } if (tries > 1) steps(); };
            bx.querySelector("[data-a=set]").onclick = () => { try { K.openAppSettings(); } catch (e) { } };
            bx.querySelector("[data-a=chk]").onclick = () => { if (K.batteryFree()) finish(); else steps(); };
            const sk = bx.querySelector("[data-a=skip]"); if (sk) sk.onclick = () => { cleanup(); close(); resolve(); };
        });
    }
    // Xiaomi, Oppo, Vivo, Realme ... have one more switch ("Autostart" / "Background activity") that apps cannot check:
    // shown once, with a button that opens that screen when the phone has it.
    function autostart(K) {
        let brand = ""; try { brand = K.brand ? K.brand() : ""; } catch (e) { }
        if (!AUTOSTART.test(brand)) return Promise.resolve();
        try { if (localStorage.getItem("minervaAutostartShown")) return Promise.resolve(); } catch (e) { }
        return new Promise((resolve) => {
            const el = open("prompt", false);
            const b = brand.charAt(0).toUpperCase() + brand.slice(1).toLowerCase();
            el.querySelector(".bx").innerHTML = `<div class="ic">📱</div><h2>One more switch for ${b} phones</h2>
                <p>${b} phones can stop apps in the background. Switch <b>Minerva</b> on in the next screen.</p>
                <ol><li>Tap <b>Open the setting</b>.</li><li>Find <b>Minerva</b> and switch it <b>On</b> (Autostart / Background activity / Allow background).</li><li>Come back and tap <b>Done</b>.</li></ol>
                <button class="btn go" data-a="auto">⚙️ Open the setting</button>
                <button class="btn alt" data-a="done">✅ Done</button>`;
            el.querySelector("[data-a=auto]").onclick = () => { try { K.openAutostart(); } catch (e) { } };
            el.querySelector("[data-a=done]").onclick = () => { try { localStorage.setItem("minervaAutostartShown", "1"); } catch (e) { } close(); resolve(); };
        });
    }

    // ---------- Chrome on a phone that has the Minerva app ----------
    const APP_ID = "com.minervastudycircle.academy";
    async function appOnThisPhone() {
        if (!isAndroid || isNative() || !navigator.getInstalledRelatedApps) return false;
        try { return (await navigator.getInstalledRelatedApps()).some((a) => a.id === APP_ID); } catch (e) { return false; }
    }
    // this browser's alert address is taken off every record it was saved on, leaves its groups and is deleted
    async function dropBrowserAlerts() {
        let t = null; try { t = localStorage.getItem("minervaPushToken"); } catch (e) { }
        const paths = [];
        try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith("minervaPushSaved:")) paths.push(k.slice(17)); } } catch (e) { }
        if (!t && !paths.length) return;
        try {
            const F = firebase.firestore.FieldValue;
            for (const p of paths) {
                let pt = t; try { pt = localStorage.getItem("minervaPushSaved:" + p) || t; } catch (e) { }
                if (!pt) continue;
                const ref = firebase.firestore().doc(p), upd = { fcmTokens: F.arrayRemove(pt) };
                const d = await ref.get().catch(() => null);
                if (d && d.exists && d.data().fcmToken === pt) upd.fcmToken = F.delete();
                await ref.update(upd).catch(() => { });
            }
        } catch (e) { }
        try {
            const prev = JSON.parse(localStorage.getItem("minervaPushTopics") || "{}");
            if (prev.token && (prev.topics || []).length) await fetch(TOPICS_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: prev.token, topics: [], old: prev.topics }) }).catch(() => { });
        } catch (e) { }
        try {
            if (Notification.permission === "granted") {
                await loadSdk();
                const reg = await navigator.serviceWorker.getRegistration("/");
                const app = firebase.apps.find((x) => x.name === "minerva-push") || firebase.initializeApp(PUSH_CFG, "minerva-push");
                if (reg) await firebase.messaging(app).deleteToken().catch(() => { });
            }
        } catch (e) { }
        try {
            paths.forEach((p) => { localStorage.removeItem("minervaPushSaved:" + p); localStorage.removeItem("minervaPushSavedAt:" + p); });
            ["minervaPushToken", "minervaPushTopics"].forEach((k) => localStorage.removeItem(k));
        } catch (e) { }
        token = null;
    }
    // once per phone: say where alerts come now
    function appNote() {
        try { if (localStorage.getItem("minervaAppAlertsNote")) return Promise.resolve(); } catch (e) { }
        return new Promise((resolve) => {
            const el = open("prompt", false);
            el.querySelector(".bx").innerHTML = `<div class="ic">📱</div><h2>Alerts now come to the Minerva app</h2>
                <p>This phone has the Minerva app, so alerts go there (not to Chrome). Open the app and log in once if you haven't.</p>
                <button class="btn go" data-a="app">📱 Open the app</button>
                <button class="btn alt" data-a="ok">OK, continue here</button>`;
            const done = () => { try { localStorage.setItem("minervaAppAlertsNote", "1"); } catch (e) { } close(); resolve(); };
            el.querySelector("[data-a=app]").onclick = () => { try { localStorage.setItem("minervaAppAlertsNote", "1"); } catch (e) { } location.href = "intent://open" + location.pathname + location.search + "#Intent;scheme=minervaapp;package=" + APP_ID + ";end"; };
            el.querySelector("[data-a=ok]").onclick = done;
        });
    }

    // keep every device: fcmTokens (list) + fcmToken (latest one, for older code)
    async function save(docRef, r) {
        r = r || { token, platform };
        if (!docRef || !r || !r.token) return;
        const F = firebase.firestore.FieldValue;
        const extra = {};
        if (isNative() && window.MinervaApp) { try { const i = await window.MinervaApp.info(); extra.appVersion = i.version || "old"; extra.appCheckedAt = Date.now(); } catch (e) { } }
        await docRef.update(Object.assign({ fcmTokens: F.arrayUnion(r.token), fcmToken: r.token, tokenUpdatedAt: Date.now(), pushPlatform: r.platform || "" }, extra));
        try { localStorage.setItem("minervaPushSaved:" + docRef.path, r.token); } catch (e) { }
    }

    // groups (class / section / branch): the phone joins them so a whole class can be reached without reading any records.
    // Asked again only when the address or the groups change, or once a week.
    const TOPICS_URL = "https://asia-south1-shop-portal-bbbbb.cloudfunctions.net/pushTopics";
    async function topics(list, r) {
        const t = (r && r.token) || token || (() => { try { return localStorage.getItem("minervaPushToken"); } catch (e) { return null; } })();
        list = [...new Set((list || []).filter(Boolean))].sort();
        if (!t || !list.length) return;
        let prev = {}; try { prev = JSON.parse(localStorage.getItem("minervaPushTopics") || "{}"); } catch (e) { }
        if (prev.token === t && (prev.topics || []).join(",") === list.join(",") && Date.now() - (prev.at || 0) < 7 * 86400000) return;
        const res = await fetch(TOPICS_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: t, topics: list, old: prev.token === t ? (prev.topics || []) : [] }) });
        if (res.ok) try { localStorage.setItem("minervaPushTopics", JSON.stringify({ token: t, topics: list, at: Date.now() })); } catch (e) { }
    }

    // portals: check on every open; save only when the token is new for this person
    //   opts.topics: the groups this phone should be in (see push-send.js)
    async function guard(docRef, opts) {
        const r = await gate(opts);
        if (r.ok && opts && opts.topics) topics(opts.topics, r).catch((e) => console.warn("[notify] topics", e));
        if (r.ok && docRef) {
            let last = null; try { last = localStorage.getItem("minervaPushSaved:" + docRef.path); } catch (e) { }
            const key = "minervaPushSavedAt:" + docRef.path; let at = 0; try { at = +localStorage.getItem(key) || 0; } catch (e) { }
            if (last !== r.token || Date.now() - at > 86400000) save(docRef, r).then(() => { try { localStorage.setItem(key, String(Date.now())); } catch (e) { } }).catch((e) => console.warn("[notify] save", e));
        }
        return r;
    }

    window.MinervaNotify = { gate, save, guard, topics, kind, state };
})();
