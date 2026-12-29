// setup-check.js — "📱 Setup check": is this phone ready to get Minerva alerts? (student + teacher portals)
//
//   MinervaSetup.open({ docRef })     full-screen list with ticks; every red item has one "Fix" button
//   MinervaSetup.button(el, opts)     turns el into the "📱 Setup" button (red dot while this phone is not ready)
//   MinervaSetup.nudge(opts)          on portal open: saves this phone's state and shows a small card when not ready
//
// Android app : notifications · Do Not Disturb · test alert (battery and autostart (Xiaomi, Vivo, Oppo ...) are only recommended)
// iPhone/iPad : Home Screen icon · iOS 16.4+ · notifications · Focus · test alert
// Android Chrome: "use the Minerva app" (recommended) · notifications · test alert
// The state is saved on the person's record as appSetup.<this phone> = { ok, miss, plat, brand, at } — only when it
// changes or once in 3 days — so the office (Students Manager → 📱 App setup) sees who is not ready. No reads.
(function () {
    const ua = navigator.userAgent || "";
    const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const standalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    const iosVer = (() => { const m = ua.match(/OS (\d+)_(\d+)/); return m ? +m[1] + (+m[2]) / 100 : 0; })();
    const isComputer = () => !isNative() && !isIOS && !isAndroid && !/Mobi|Tablet|Silk|Kindle/i.test(ua);
    const TEST_URL = "https://asia-south1-shop-portal-bbbbb.cloudfunctions.net/pushTest";
    const AUTOSTART = /xiaomi|redmi|poco|oppo|realme|oneplus|vivo|iqoo|huawei|honor|tecno|infinix|itel|asus|lenovo|letv/i;
    const TEST_DAYS = 30;
    const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } } };

    // the alert link of the test brings "?setupTest=1": opening it proves the alert arrived
    try {
        const q = new URLSearchParams(location.search);
        if (q.get("setupTest") === "1") {
            ls.set("minervaTestOk", String(Date.now()));
            q.delete("setupTest");
            history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : "") + location.hash);
        }
    } catch (e) { }

    function devId() {
        let d = ls.get("minervaDevId");
        if (!d) { d = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); ls.set("minervaDevId", d); }
        return d.replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
    }
    function K() { return window.AndroidKiosk || null; }
    function brand() {
        let b = ""; try { b = K() && K().brand ? K().brand() : ""; } catch (e) { }
        return String(b || "").toLowerCase();
    }
    function brandGroup(b) {
        if (/samsung/.test(b)) return "samsung";
        if (/xiaomi|redmi|poco/.test(b)) return "xiaomi";
        if (/vivo|iqoo/.test(b)) return "vivo";
        if (/oppo|realme|oneplus/.test(b)) return "oppo";
        return "other";
    }
    function plat() {
        if (isNative()) return "android-app";
        if (isIOS) return standalone() ? "iphone" : "iphone-safari";
        if (isAndroid) return "android-web";
        return "computer";
    }
    const testOk = () => Date.now() - (+ls.get("minervaTestOk") || 0) < TEST_DAYS * 86400000;

    // ---------- the checks ----------
    // each: { id, hi, en, ok: true | false, need: true (counts for "ready") | false (recommended), fix }
    async function checks() {
        const out = [];
        const st = window.MinervaNotify ? await window.MinervaNotify.state().catch(() => "denied") : "denied";
        const notifOk = st === "granted";
        if (isNative()) {
            const k = K();
            out.push({ id: "notif", ok: notifOk, need: true, hi: "सूचनाएँ चालू", en: "Notifications allowed" });
            if (k && typeof k.batteryFree === "function") { let b = true; try { b = k.batteryFree(); } catch (e) { } out.push({ id: "battery", ok: !!b, need: false, hi: "बैटरी सेवर से छूट", en: "Battery saver: Unrestricted" }); }
            if (AUTOSTART.test(brand())) out.push({ id: "autostart", ok: !!(ls.get("minervaAutostartOk") || ls.get("minervaAutostartShown")), need: false, hi: "Autostart चालू", en: "Autostart switched on" });
            if (k && typeof k.dndOn === "function") { let d = false; try { d = k.dndOn(); } catch (e) { } out.push({ id: "dnd", ok: !d, need: true, hi: "Do Not Disturb बंद", en: "Do Not Disturb off" }); }
        } else if (isIOS) {
            out.push({ id: "home", ok: standalone(), need: true, hi: "Home Screen आइकन से खोला", en: "Opened from the Home Screen icon" });
            if (iosVer) out.push({ id: "ios", ok: iosVer >= 16.04, need: true, hi: "iOS 16.4 या नया", en: "iOS 16.4 or newer" });
            out.push({ id: "notif", ok: notifOk, need: true, hi: "सूचनाएँ चालू", en: "Notifications allowed" });
            out.push({ id: "focus", ok: !!ls.get("minervaFocusOk"), need: true, hi: "Focus / Do Not Disturb बंद", en: "Focus / Do Not Disturb off" });
        } else {
            if (isAndroid) out.push({ id: "app", ok: false, need: false, hi: "Minerva ऐप इस्तेमाल करें (बेहतर)", en: "Use the Minerva app (recommended)" });
            out.push({ id: "notif", ok: notifOk, need: true, hi: "सूचनाएँ चालू", en: "Notifications allowed" });
        }
        out.push({ id: "test", ok: testOk(), need: true, hi: "टेस्ट सूचना मिली", en: "Test alert received" });
        return out;
    }

    // brand-wise words for the battery / autostart fix (names differ a little between phone versions)
    const BAT = {
        samsung: ["Settings → Apps → Minerva → Battery → <b>Unrestricted</b>. और Settings → Battery → Background usage limits में Minerva <b>Sleeping apps</b> में न हो।", "Settings → Apps → Minerva → Battery → <b>Unrestricted</b>. Also make sure Minerva is not in <b>Sleeping apps</b> (Settings → Battery → Background usage limits)."],
        xiaomi: ["Settings → Apps → Manage apps → Minerva → Battery saver → <b>No restrictions</b>.", "Settings → Apps → Manage apps → Minerva → Battery saver → <b>No restrictions</b>."],
        vivo: ["Settings → Battery → Background power consumption → Minerva → <b>Allow</b>.", "Settings → Battery → Background power consumption → Minerva → <b>Allow</b>."],
        oppo: ["Settings → Apps → Minerva → Battery usage → <b>Allow background activity</b>.", "Settings → Apps → Minerva → Battery usage → <b>Allow background activity</b>."],
        other: ["Settings → Apps → Minerva → Battery → <b>Unrestricted</b> / <b>Don't optimise</b>.", "Settings → Apps → Minerva → Battery → <b>Unrestricted</b> / <b>Don't optimise</b>."]
    };
    const AUTO = {
        xiaomi: ["Security ऐप → Permissions → <b>Autostart</b> → Minerva चालू।", "Security app → Permissions → <b>Autostart</b> → switch Minerva on."],
        vivo: ["i Manager → App manager → <b>Autostart</b> → Minerva चालू।", "i Manager → App manager → <b>Autostart</b> → switch Minerva on."],
        oppo: ["Settings → Apps → Minerva → <b>Allow auto launch</b> / Auto startup चालू।", "Settings → Apps → Minerva → switch on <b>Allow auto launch</b> / Auto startup."],
        other: ["अगली स्क्रीन में Minerva का <b>Autostart / Background activity</b> चालू करें।", "In the next screen switch on <b>Autostart / Background activity</b> for Minerva."]
    };

    // ---------- save this phone's state on the record ----------
    let lastDoc = null;
    async function save(docRef, list) {
        if (!docRef || !window.firebase || !firebase.firestore) return;
        const miss = list.filter((x) => x.need && !x.ok).map((x) => x.id);
        const v = { ok: miss.length === 0, miss, plat: plat(), brand: brand().slice(0, 20), at: Date.now() };
        const sig = JSON.stringify([v.ok, miss, v.plat]);
        const key = "minervaSetupSaved:" + docRef.path;
        let prev = {}; try { prev = JSON.parse(ls.get(key) || "{}"); } catch (e) { }
        if (prev.sig === sig && Date.now() - (prev.at || 0) < 3 * 86400000) return;
        try {
            await docRef.update({ ["appSetup." + devId()]: v });
            ls.set(key, JSON.stringify({ sig, at: Date.now() }));
        } catch (e) { console.warn("[setup] save", e && e.message); }
    }
    const readyHere = (list) => list.every((x) => !x.need || x.ok);

    // ---------- test alert ----------
    async function sendTest(docRef) {
        let token = ls.get("minervaPushToken");
        if (!token && window.MinervaNotify) {
            const r = await window.MinervaNotify.gate({ soft: true });
            if (r && r.ok) { token = r.token; if (docRef) window.MinervaNotify.save(docRef, r).catch(() => { }); }
        }
        if (!token) throw new Error("पहले सूचनाएँ चालू करें। · Turn on notifications first.");
        const u = firebase.auth().currentUser;
        if (!u) throw new Error("दोबारा लॉग इन करें। · Please sign in again.");
        const idToken = await u.getIdToken();
        const res = await fetch(TEST_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken }, body: JSON.stringify({ token, page: location.pathname.replace(/^\//, "") || "student-portal.html" }) });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) throw new Error(j.message || "Could not send. Try again.");
    }

    // ---------- the screen ----------
    const CSS = `#mn-setup{position:fixed;inset:0;z-index:2147482000;background:rgba(15,23,42,.92);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Devanagari",sans-serif}
#mn-setup .bx{background:#fff;color:#0f172a;border-radius:22px;max-width:440px;width:100%;padding:18px 16px;box-shadow:0 20px 60px rgba(0,0,0,.4);max-height:94vh;overflow:auto}
#mn-setup h2{font-size:18px;font-weight:900;margin:0 0 2px;text-align:center}
#mn-setup .sub{font-size:12px;color:#64748b;text-align:center;margin:0 0 12px}
#mn-setup .row{border:2px solid #e2e8f0;border-radius:16px;padding:10px 12px;margin-bottom:8px}
#mn-setup .row.ok{border-color:#bbf7d0;background:#f0fdf4}#mn-setup .row.bad{border-color:#fecaca;background:#fef2f2}#mn-setup .row.rec{border-color:#fde68a;background:#fffbeb}
#mn-setup .top{display:flex;align-items:center;gap:10px}
#mn-setup .ic{font-size:20px;line-height:1}
#mn-setup .t{flex:1}#mn-setup .t b{display:block;font-size:14px}#mn-setup .t span{font-size:11.5px;color:#475569}
#mn-setup .fix{border:0;border-radius:12px;padding:9px 12px;font-weight:900;font-size:12.5px;background:#2563eb;color:#fff;cursor:pointer;white-space:nowrap}
#mn-setup .help{font-size:12.5px;color:#1e293b;margin:8px 0 0;line-height:1.5}
#mn-setup .help .en{color:#475569;font-size:11.5px;display:block;margin-top:2px}
#mn-setup .sm{border:0;border-radius:10px;padding:8px 10px;font-weight:800;font-size:12px;background:#e0e7ff;color:#3730a3;cursor:pointer;margin:8px 6px 0 0}
#mn-setup .btn{display:block;width:100%;border:0;border-radius:14px;padding:13px;font-size:14.5px;font-weight:900;cursor:pointer;margin-top:8px}
#mn-setup .go{background:#16a34a;color:#fff}#mn-setup .alt{background:#f1f5f9;color:#334155}
#mn-setup .msg{font-size:12.5px;font-weight:700;border-radius:12px;padding:10px 12px;margin-top:8px;display:none;line-height:1.5}
#mn-setup .msg.e{background:#fef2f2;color:#b91c1c}#mn-setup .msg.i{background:#eff6ff;color:#1e3a8a}
#mn-setup .all{background:#dcfce7;color:#166534;border-radius:14px;padding:10px;text-align:center;font-weight:900;font-size:14px;margin-bottom:10px}
#mn-setup a{color:#2563eb;font-weight:800}
#mn-setup-nudge{position:fixed;left:10px;right:10px;bottom:12px;z-index:2147481000;background:#1e1b4b;color:#fff;border-radius:16px;padding:12px 14px;box-shadow:0 12px 30px rgba(0,0,0,.35);display:flex;gap:10px;align-items:center;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Devanagari",sans-serif;max-width:520px;margin:0 auto}
#mn-setup-nudge .t{flex:1;font-size:13px;font-weight:800;line-height:1.35}#mn-setup-nudge .t span{display:block;font-size:11px;font-weight:600;opacity:.8}
#mn-setup-nudge button{border:0;border-radius:10px;padding:9px 12px;font-weight:900;font-size:12.5px;cursor:pointer}
#mn-setup-nudge .o{background:#f59e0b;color:#1e1b4b}#mn-setup-nudge .x{background:transparent;color:#c7d2fe;padding:9px 6px}`;
    function css() { if (!document.getElementById("mn-setup-css")) { const s = document.createElement("style"); s.id = "mn-setup-css"; s.textContent = CSS; document.head.appendChild(s); } }
    const L = (hi, en) => `${hi}<span class="en">${en}</span>`;

    let opened = null;
    async function open(opts) {
        opts = opts || {};
        css();
        const nd = document.getElementById("mn-setup-nudge"); if (nd) nd.remove();
        let el = document.getElementById("mn-setup");
        if (!el) { el = document.createElement("div"); el.id = "mn-setup"; document.body.appendChild(el); }
        el.innerHTML = `<div class="bx"><h2>📱 सेटअप जाँच · Setup check</h2><p class="sub">Checking this phone…</p></div>`;
        const bx = el.querySelector(".bx");
        const helpOpen = {};
        let busy = false;
        const onVis = () => { if (!document.hidden && document.getElementById("mn-setup")) setTimeout(draw, 500); };
        document.addEventListener("visibilitychange", onVis);
        const close = () => { document.removeEventListener("visibilitychange", onVis); el.remove(); opened = null; refreshButtons(); };

        async function draw() {
            if (busy) return;
            const list = await checks();
            list.forEach((x) => { if (x.ok && x.id !== "test") helpOpen[x.id] = ""; });
            save(opts.docRef, list);
            const ready = readyHere(list);
            const g = brandGroup(brand());
            bx.innerHTML = `<h2>📱 सेटअप जाँच · Setup check</h2>
                <p class="sub">${ready ? "" : "जो लाल है उस पर <b>ठीक करें</b> दबाएँ · Tap <b>Fix</b> on anything red"}</p>
                ${ready ? `<div class="all">✅ यह फ़ोन तैयार है! · This phone is ready!</div>` : ""}
                ${list.map((x) => `<div class="row ${x.ok ? "ok" : (x.need ? "bad" : "rec")}" data-id="${x.id}">
                    <div class="top"><div class="ic">${x.ok ? "✅" : (x.need ? "❌" : "⚠️")}</div>
                    <div class="t"><b>${x.hi}</b><span>${x.en}</span></div>
                    ${x.ok ? (x.id === "test" ? `<button class="fix" data-f="test" style="background:#64748b">Again</button>` : "") : `<button class="fix" data-f="${x.id}">${x.id === "test" ? "Send" : "ठीक करें · Fix"}</button>`}</div>
                    <div class="hl">${helpOpen[x.id] || ""}</div></div>`).join("")}
                <div class="msg"></div>
                <button class="btn alt" data-a="close">${ready ? "बंद करें · Close" : "बाद में · Later"}</button>
                <p class="sub" style="margin:10px 0 0">Install help: <a href="/install.html" target="_blank">install guide / इंस्टॉल गाइड</a></p>`;
            const msg = bx.querySelector(".msg");
            const say = (t, kind) => { msg.className = "msg " + (kind || "i"); msg.innerHTML = t; msg.style.display = "block"; };
            const setHelp = (id, html) => { helpOpen[id] = html; const r = bx.querySelector(`.row[data-id="${id}"] .hl`); if (r) r.innerHTML = html; wire(); };
            bx.querySelector("[data-a=close]").onclick = close;

            function wire() {
                bx.querySelectorAll("[data-f]").forEach((b) => b.onclick = () => fix(b.dataset.f, b));
                bx.querySelectorAll("[data-h]").forEach((b) => b.onclick = () => helper(b.dataset.h));
            }
            function helper(h) {
                const k = K();
                if (h === "appset") { try { k.openAppSettings(); } catch (e) { } }
                if (h === "autodone") { ls.set("minervaAutostartOk", "1"); helpOpen.autostart = ""; draw(); }
                if (h === "focusdone") { ls.set("minervaFocusOk", "1"); helpOpen.focus = ""; draw(); }
                if (h === "testyes") { ls.set("minervaTestOk", String(Date.now())); helpOpen.test = ""; draw(); }
                if (h === "testno") setHelp("test", `<p class="help">${L("ये जाँचें: इंटरनेट चालू है, ऊपर की सभी लाइनें ✅ हैं, फ़ोन की तारीख-समय अपने आप (Automatic) पर है। फिर ऐप बंद करके दोबारा खोलें और फिर भेजें।",
                    "Check: internet is on, every line above is ✅, phone date & time is set to Automatic. Then close and reopen the app and send again.")}</p>`);
            }
            async function fix(id, btn) {
                const k = K();
                if (id === "notif") {
                    busy = true;
                    try { const r = await window.MinervaNotify.gate({ soft: true }); if (r && r.ok && opts.docRef) window.MinervaNotify.save(opts.docRef, r).catch(() => { }); }
                    catch (e) { } finally { busy = false; }
                    return draw();
                }
                if (id === "battery") {
                    try { k.askBatteryFree(); } catch (e) { }
                    return setHelp("battery", `<p class="help">${L("अगली स्क्रीन में <b>Allow</b> दबाएँ। न खुले तो: " + BAT[g][0], "Tap <b>Allow</b> on the next screen. If it doesn't open: " + BAT[g][1])}</p><button class="sm" data-h="appset">⚙️ App settings</button>`);
                }
                if (id === "autostart") {
                    try { k.openAutostart(); } catch (e) { }
                    const a = AUTO[g] || AUTO.other;
                    return setHelp("autostart", `<p class="help">${L(a[0], a[1])}</p><button class="sm" data-h="autodone">✅ चालू कर दिया · I switched it on</button>`);
                }
                if (id === "dnd") {
                    try { k.openDndSettings(); } catch (e) { }
                    return setHelp("dnd", `<p class="help">${L("<b>Do Not Disturb</b> बंद करें और वापस आएँ।", "Switch <b>Do Not Disturb</b> off and come back.")}</p>`);
                }
                if (id === "home") return setHelp("home", `<p class="help">${L("Safari में नीचे <b>Share ⬆︎</b> → <b>Add to Home Screen</b> → <b>Add</b>. फिर Safari बंद करके Home Screen के <b>Minerva</b> आइकन से खोलें और दोबारा लॉग इन करें।",
                    "In Safari tap <b>Share ⬆︎</b> → <b>Add to Home Screen</b> → <b>Add</b>. Then close Safari, open <b>Minerva</b> from the Home Screen icon and sign in again.")} <a href="/install.html#ios" target="_blank">Guide</a></p>`);
                if (id === "ios") return setHelp("ios", `<p class="help">${L("iPhone अपडेट करें: <b>Settings → General → Software Update</b>. पुराने iOS पर सूचनाएँ नहीं आ सकतीं।", "Update the iPhone: <b>Settings → General → Software Update</b>. Older iOS cannot get web alerts.")}</p>`);
                if (id === "focus") return setHelp("focus", `<p class="help">${L("Control Centre में 🌙 <b>Focus</b> बंद करें, या <b>Settings → Focus</b> में Minerva को <b>Allowed Apps</b> में जोड़ें। <b>Settings → Notifications → Minerva</b> में Allow Notifications, Lock Screen और Banners चालू रखें।",
                    "Switch 🌙 <b>Focus</b> off in Control Centre, or add Minerva to <b>Allowed Apps</b> in <b>Settings → Focus</b>. In <b>Settings → Notifications → Minerva</b> keep Allow Notifications, Lock Screen and Banners on.")}</p><button class="sm" data-h="focusdone">✅ हो गया · Done</button>`);
                if (id === "app") { location.href = "/install.html#android"; return; }
                if (id === "test") {
                    btn.disabled = true; btn.textContent = "…";
                    try {
                        await sendTest(opts.docRef);
                        btn.textContent = "Again"; setTimeout(() => { btn.disabled = false; }, 15000);
                        setHelp("test", `<p class="help">${L("भेज दी! अब <b>फ़ोन लॉक करें या Home Screen पर जाएँ</b>। लगभग 10 सेकंड में सूचना आएगी। उस पर टैप करें, या वापस आकर बताएँ:",
                            "Sent! Now <b>lock the phone or go to the Home Screen</b>. The alert comes in about 10 seconds. Tap it, or come back and tell us:")}</p>
                            <button class="sm" data-h="testyes">✅ सूचना आई · I got it</button><button class="sm" data-h="testno">❌ नहीं आई · Didn't come</button>`);
                    } catch (e) { say(String(e.message || e), "e"); btn.disabled = false; btn.textContent = "Send"; }
                }
            }
            wire();
        }
        opened = draw;
        await draw();
    }

    // ---------- button + nudge ----------
    const buttons = new Set();
    async function refreshButtons() {
        if (!buttons.size) return;
        const ready = readyHere(await checks());
        buttons.forEach((b) => { const d = b.querySelector(".mn-dot"); if (d) d.style.display = ready ? "none" : "block"; });
    }
    function button(el, opts) {
        if (!el) return;
        el.style.position = el.style.position || "relative";
        if (!el.querySelector(".mn-dot")) {
            const d = document.createElement("span"); d.className = "mn-dot";
            d.style.cssText = "display:none;position:absolute;top:-2px;right:-2px;width:11px;height:11px;border-radius:50%;background:#ef4444;border:2px solid #fff";
            el.appendChild(d);
        }
        el.onclick = (e) => { e.preventDefault(); open(opts); };
        buttons.add(el);
        refreshButtons();
    }
    // after the notification check of the portal: save this phone's state; small card if not ready (Later = 1 day)
    async function nudge(opts) {
        opts = opts || {};
        if (isComputer()) return;
        const list = await checks();
        await save(opts.docRef, list);
        refreshButtons();
        if (readyHere(list) || document.getElementById("mn-setup") || document.getElementById("mn-gate")) return;
        if (Date.now() - (+ls.get("minervaSetupLater") || 0) < 86400000) return;
        css();
        if (document.getElementById("mn-setup-nudge")) return;
        const n = document.createElement("div"); n.id = "mn-setup-nudge";
        const left = list.filter((x) => x.need && !x.ok).length;
        n.innerHTML = `<div class="t">📱 फ़ोन सेटअप अधूरा है (${left} बाकी)<span>Phone setup is not complete — alerts may not arrive</span></div><button class="o">Open</button><button class="x" aria-label="Later">✕</button>`;
        n.querySelector(".o").onclick = () => { n.remove(); open(opts); };
        n.querySelector(".x").onclick = () => { ls.set("minervaSetupLater", String(Date.now())); n.remove(); };
        document.body.appendChild(n);
    }

    window.MinervaSetup = { open, button, nudge, checks, _brandGroup: brandGroup };
})();
