importScripts('https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging-compat.js');

// 1. INITIALIZE FIREBASE
firebase.initializeApp({
    apiKey: "AIzaSyCSXjpko1RN6D4a3yYqFYdsZOfdxord-MQ",
    authDomain: "shop-portal-bbbbb.firebaseapp.com",
    projectId: "shop-portal-bbbbb",
    storageBucket: "shop-portal-bbbbb.firebasestorage.app",
    messagingSenderId: "701377739976",
    appId: "1:701377739976:web:99998220272090e56e79fd"
});

const messaging = firebase.messaging();

// 2. FIREBASE BACKGROUND NOTIFICATION LISTENER
messaging.onBackgroundMessage(function(payload) {
    // Messages with a "notification" part are already shown by Firebase itself (a second one here showed it twice).
    if (payload.notification) return;

    const notificationTitle = (payload.data && payload.data.title) || "Minerva Alert";
    
    // Dynamically capture URL from payload data or FCM options, with a safe fallback
    const targetUrl = (payload.data && payload.data.url) || 
                      (payload.fcmOptions && payload.fcmOptions.link) || 
                      "https://minervaacademy.web.app/teacher-portal.html";

    const notificationOptions = {
        body: (payload.data && payload.data.body) || "",
        icon: '/logo.png',
        vibrate: [300, 100, 300, 100, 300, 100, 500],
        requireInteraction: true,
        data: { 
            url: targetUrl 
        }
    };

    return self.registration.showNotification(notificationTitle, notificationOptions);
});

// 3. NOTIFICATION CLICK HANDLER
self.addEventListener('notificationclick', function(event) {
    event.notification.close();
    const destinationUrl = (event.notification.data && (event.notification.data.url || (event.notification.data.FCM_MSG && event.notification.data.FCM_MSG.fcmOptions && event.notification.data.FCM_MSG.fcmOptions.link))) || "https://minervaacademy.web.app/teacher-portal.html";
    event.waitUntil(
        clients.openWindow(destinationUrl)
    );
});

// =========================================================
// 4. FAST OPEN: the app's own files are kept on the phone / computer
// =========================================================
// Only the design and code files (pages, scripts, styles, logo, Firebase code) are kept.
// DATA IS NEVER KEPT: Firestore, cloud functions, app-version.json and everything else always go to the internet.
//   pages (.html)               : internet first; if it is slower than 3 s and a saved copy exists, the saved copy opens
//                                 and the new one is saved for the next open. No internet + nothing saved -> "No internet" screen.
//   files with ?v=..., pinned CDN libraries (Firebase 10.7.1, xlsx 0.18.5 ...): saved once, never change
//   other own files (tailwind-engine.js, style.css, logo ...): the saved copy opens, the new one is fetched in the background
const SHELL = "minerva-shell-v2";   // raise to make every phone / computer drop its saved copies once
const OFFLINE_URL = "/offline.html";
const PAGE_WAIT_MS = 3000;

self.addEventListener("install", (e) => {
    e.waitUntil(caches.open(SHELL).then((c) => c.addAll([OFFLINE_URL, "/logo.png"])).catch(() => { }).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
    e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const PINNED = /^https:\/\/(www\.gstatic\.com\/firebasejs\/\d+\.\d+\.\d+\/|cdnjs\.cloudflare\.com\/ajax\/libs\/[^/]+\/\d+\.\d+(\.\d+)?\/|(cdn\.jsdelivr\.net\/npm|unpkg\.com)\/(@[^/]+\/)?[^/@]+@\d+\.\d+(\.\d+)?\/)/;
const NEVER = /^\/(__\/|app-version\.json|firebase-messaging-sw\.js|manifest\.json)|\.apk$/;

self.addEventListener("fetch", (e) => {
    const req = e.request;
    if (req.method !== "GET" || req.headers.has("range")) return;
    const url = new URL(req.url);
    if (url.origin === self.location.origin) {
        if (NEVER.test(url.pathname)) return;
        if (req.mode === "navigate" || /\.html$/.test(url.pathname) || url.pathname === "/") return e.respondWith(page(req, url));
        if (/[?&]v=/.test(url.search)) return e.respondWith(saved(req, url));
        if (/\.(js|css|png|jpe?g|svg|webp|ico|woff2?)$/.test(url.pathname)) return e.respondWith(fresh(req, e));
        return;
    }
    if (PINNED.test(url.href)) return e.respondWith(saved(req, url));
    // everything else (Firestore, functions, other sites) is not touched
});

const okToKeep = (res) => res && (res.ok || res.type === "opaque");

async function page(req, url) {
    const c = await caches.open(SHELL);
    const key = url.origin + (url.pathname === "/" ? "/index.html" : url.pathname);
    const net = fetch(req).then((res) => { if (res.ok && res.type === "basic") c.put(key, res.clone()); return res; });
    const old = await c.match(key);
    try {
        if (!old) return await net;
        net.catch(() => { });
        return await Promise.race([net, new Promise((r) => setTimeout(() => r(old), PAGE_WAIT_MS))]);
    } catch (err) {
        if (old) return old;
        if (req.mode === "navigate") return (await c.match(OFFLINE_URL)) || Response.error();
        return Response.error();
    }
}

async function saved(req, url) {
    const c = await caches.open(SHELL);
    const hit = await c.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (okToKeep(res)) {
        c.put(req, res.clone());
        // drop older versions of the same file (?v=1 when ?v=2 arrives)
        if (url.origin === self.location.origin) c.keys().then((ks) => ks.forEach((k) => { const u = new URL(k.url); if (u.pathname === url.pathname && u.search !== url.search) c.delete(k); }));
    }
    return res;
}

async function fresh(req, e) {
    const c = await caches.open(SHELL);
    const hit = await c.match(req, { ignoreSearch: false });
    const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; });
    if (hit) { e.waitUntil(net.catch(() => { })); return hit; }
    return net;
}
