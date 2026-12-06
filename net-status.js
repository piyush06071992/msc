// net-status.js — on every page:
//  1. keeps the app's own files on the device so pages open fast (firebase-messaging-sw.js; data is never kept)
//  2. shows a bar when the internet drops ("No internet — reconnecting…") and "Back online" when it returns.
//     The page is NOT reloaded by itself, so nothing typed on it is lost.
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
})();
