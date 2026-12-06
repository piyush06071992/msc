// net-status.js — on every page:
//  1. keeps the app's own files on the device so pages open fast (firebase-messaging-sw.js; data is never kept)
//  2. shows a bar when the internet drops ("No internet — reconnecting…") and "Back online" when it returns.
//     The page is NOT reloaded by itself, so nothing typed on it is lost.
//  3. Android app: an alert that arrives while the app is open on screen is shown as a banner at the top
//     (Android does not put it in the notification bar then); tapping an alert opens its page.
(function () {
    if ("serviceWorker" in navigator && window.isSecureContext) {
        window.addEventListener("load", () => { navigator.serviceWorker.register("/firebase-messaging-sw.js").catch(() => { }); });
    }
    let bar = null, hideT = null;
    function show(off) {
        if (!document.body) return;
        if (!bar) {
            bar = document.createElement("div");
            bar.setAttribute("role", "status");
            bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);top:10px;z-index:2147483600;padding:10px 16px;border-radius:999px;font:800 13px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25);max-width:calc(100% - 32px);text-align:center;transition:opacity .3s";
            document.body.appendChild(bar);
        }
        clearTimeout(hideT);
        bar.style.opacity = "1";
        bar.style.display = "block";
        if (off) { bar.style.background = "#b91c1c"; bar.style.color = "#fff"; bar.textContent = "📶 No internet — reconnecting… (don't close this page, your work stays here)"; }
        else { bar.style.background = "#047857"; bar.style.color = "#fff"; bar.textContent = "✅ Back online — you can save now"; hideT = setTimeout(() => { bar.style.opacity = "0"; setTimeout(() => { bar.style.display = "none"; }, 300); }, 3000); }
    }
    window.addEventListener("offline", () => show(true));
    window.addEventListener("online", () => show(false));
    document.addEventListener("DOMContentLoaded", () => { if (navigator.onLine === false) show(true); });

    // ---------- 3. alerts while the app is open ----------
    const SITE = "https://minervaacademy.web.app/";
    function go(link) { if (link && String(link).startsWith(SITE)) location.href = link; }
    function banner(n) {
        if (!document.body) return;
        const old = document.getElementById("mn-alert"); if (old) old.remove();
        const el = document.createElement("div");
        el.id = "mn-alert";
        el.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);top:12px;z-index:2147483601;width:calc(100% - 24px);max-width:440px;background:#0f172a;color:#fff;border-radius:18px;padding:14px 16px 14px 14px;box-shadow:0 12px 32px rgba(0,0,0,.35);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;gap:12px;align-items:flex-start;cursor:pointer";
        const t = document.createElement("div"); t.style.cssText = "flex:1;min-width:0";
        const h = document.createElement("div"); h.style.cssText = "font-weight:900;font-size:14px;margin-bottom:3px"; h.textContent = n.title || "Minerva";
        const b = document.createElement("div"); b.style.cssText = "font-size:13px;color:#cbd5e1;line-height:1.4"; b.textContent = n.body || "";
        const x = document.createElement("button"); x.textContent = "✕"; x.setAttribute("aria-label", "Close");
        x.style.cssText = "background:none;border:0;color:#94a3b8;font-size:16px;font-weight:900;cursor:pointer;padding:0 2px";
        const icon = document.createElement("div"); icon.textContent = "🔔"; icon.style.fontSize = "22px";
        t.append(h, b); el.append(icon, t, x); document.body.appendChild(el);
        const link = (n.data && n.data.link) || "";
        el.onclick = (e) => { if (e.target === x) { el.remove(); return; } el.remove(); go(link); };
        try { navigator.vibrate && navigator.vibrate([200, 80, 200]); } catch (e) { }
        setTimeout(() => { if (el.isConnected) el.remove(); }, 12000);
    }
    function nativeAlerts() {
        const C = window.Capacitor;
        if (!C || !C.isNativePlatform || !C.isNativePlatform() || !C.Plugins || !C.Plugins.PushNotifications) return;
        const P = C.Plugins.PushNotifications;
        try {
            P.addListener("pushNotificationReceived", (n) => banner(n || {}));
            P.addListener("pushNotificationActionPerformed", (a) => { const n = (a && a.notification) || {}; go(n.data && n.data.link); });
        } catch (e) { }
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", nativeAlerts); else nativeAlerts();
})();
