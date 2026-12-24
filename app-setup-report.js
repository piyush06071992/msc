// app-setup-report.js — Students Manager → "📱 App setup": which parents' phones are ready for alerts.
// Uses only the students the page has already loaded (no extra database reads).
//   MinervaSetupReport.open(students)
// A student is
//   ✅ Ready      — at least one phone passed the full Setup check (setup-check.js) in the last 60 days
//   ⚠️ Not complete — a phone has alerts on / opened the check, but something is still red
//   ❌ Not set up — no phone has alerts on
(function () {
    const DAYS = 60;
    const MISS = { notif: "Notifications", battery: "Battery", autostart: "Autostart", dnd: "Do Not Disturb", home: "Not on Home Screen", ios: "Old iOS", focus: "Focus", test: "Test alert" };
    const PLAT = { "android-app": "Android app", "android-web": "Android Chrome", iphone: "iPhone", "iphone-safari": "iPhone Safari", computer: "Computer" };
    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

    function statusOf(s) {
        const now = Date.now();
        const ents = Object.values((s && s.appSetup) || {}).filter((e) => e && typeof e === "object" && now - (+e.at || 0) < DAYS * 86400000)
            .sort((a, b) => (b.at || 0) - (a.at || 0));
        const hasToken = (Array.isArray(s.fcmTokens) && s.fcmTokens.length > 0) || !!s.fcmToken;
        if (ents.some((e) => e.ok)) return { k: "ready", ents };
        if (ents.length || hasToken) return { k: "part", ents };
        return { k: "none", ents };
    }
    const groupKey = (s) => `${s.className || "-"}|${s.section || "-"}`;
    const phone = (s) => s.whatsapp1 || s.fMobile || s.mMobile || "";

    let all = [];
    function open(students) {
        all = (students || []).filter((s) => s && s.isActive !== false && s.admissionStatus !== "PENDING");
        const groups = new Map();
        all.forEach((s) => {
            const k = groupKey(s);
            if (!groups.has(k)) groups.set(k, { cls: s.className || "-", sec: s.section || "-", ready: 0, part: 0, none: 0, list: [] });
            const g = groups.get(k), st = statusOf(s);
            g[st.k]++; g.list.push(s);
        });
        const rows = [...groups.values()].sort((a, b) => String(a.cls).localeCompare(String(b.cls), undefined, { numeric: true }) || String(a.sec).localeCompare(String(b.sec)));
        const tot = rows.reduce((t, g) => ({ ready: t.ready + g.ready, part: t.part + g.part, none: t.none + g.none }), { ready: 0, part: 0, none: 0 });

        let el = document.getElementById("mn-setup-report");
        if (!el) { el = document.createElement("div"); el.id = "mn-setup-report"; document.body.appendChild(el); }
        el.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.75);display:flex;align-items:center;justify-content:center;padding:12px";
        el.innerHTML = `<div style="background:#fff;border-radius:20px;max-width:760px;width:100%;max-height:92vh;overflow:auto;padding:18px;font-family:inherit">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px">
                <h3 style="margin:0;font-weight:900;font-size:18px;color:#1e293b">📱 App setup · alerts ready?</h3>
                <button data-a="x" style="border:0;background:#f1f5f9;border-radius:10px;padding:8px 12px;font-weight:900;cursor:pointer">✕</button></div>
            <p style="margin:0 0 12px;font-size:12px;color:#64748b">From the phones' own Setup check (last ${DAYS} days). Click a class to see who to call.</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
                <span style="background:#dcfce7;color:#166534;border-radius:10px;padding:8px 12px;font-weight:900;font-size:13px">✅ Ready ${tot.ready}</span>
                <span style="background:#fef3c7;color:#92400e;border-radius:10px;padding:8px 12px;font-weight:900;font-size:13px">⚠️ Not complete ${tot.part}</span>
                <span style="background:#fee2e2;color:#991b1b;border-radius:10px;padding:8px 12px;font-weight:900;font-size:13px">❌ Not set up ${tot.none}</span></div>
            <table style="width:100%;border-collapse:collapse;font-size:13px">
                <thead><tr style="text-align:left;color:#64748b;font-size:11px;text-transform:uppercase"><th style="padding:6px">Class</th><th>Section</th><th>✅</th><th>⚠️</th><th>❌</th><th></th></tr></thead>
                <tbody>${rows.map((g, i) => `<tr data-g="${i}" style="border-top:1px solid #e2e8f0;cursor:pointer">
                    <td style="padding:8px 6px;font-weight:800">${esc(g.cls)}</td><td>${esc(g.sec)}</td>
                    <td style="color:#166534;font-weight:900">${g.ready}</td><td style="color:#92400e;font-weight:900">${g.part}</td><td style="color:#991b1b;font-weight:900">${g.none}</td>
                    <td style="text-align:right;color:#2563eb;font-weight:800">View ›</td></tr><tr class="det" data-d="${i}" style="display:none"><td colspan="6"></td></tr>`).join("")}</tbody>
            </table>
            ${rows.length ? "" : `<p style="text-align:center;color:#94a3b8;font-weight:700;padding:30px">No students loaded.</p>`}
        </div>`;
        el.querySelector("[data-a=x]").onclick = () => el.remove();
        el.onclick = (e) => { if (e.target === el) el.remove(); };
        el.querySelectorAll("tr[data-g]").forEach((tr) => tr.onclick = () => {
            const i = +tr.dataset.g, det = el.querySelector(`tr[data-d="${i}"]`);
            if (det.style.display !== "none") { det.style.display = "none"; return; }
            det.style.display = ""; det.firstElementChild.innerHTML = detail(rows[i]);
            const cp = det.querySelector("[data-a=copy]");
            if (cp) cp.onclick = async (e) => {
                e.stopPropagation();
                const nums = rows[i].list.filter((s) => statusOf(s).k !== "ready").map(phone).filter(Boolean).join("\n");
                try { await navigator.clipboard.writeText(nums); cp.textContent = "✅ Copied"; } catch (x) { prompt("Numbers:", nums); }
            };
        });
    }
    function detail(g) {
        const order = { none: 0, part: 1, ready: 2 };
        const list = g.list.map((s) => ({ s, st: statusOf(s) })).sort((a, b) => order[a.st.k] - order[b.st.k] || String(a.s.rollNo || "").localeCompare(String(b.s.rollNo || ""), undefined, { numeric: true }));
        const badge = { ready: "✅", part: "⚠️", none: "❌" };
        return `<div style="background:#f8fafc;border-radius:12px;padding:8px;margin:4px 0 8px">
            <button data-a="copy" style="border:0;background:#e0e7ff;color:#3730a3;border-radius:10px;padding:7px 10px;font-weight:800;font-size:12px;cursor:pointer;margin-bottom:6px">📋 Copy numbers of ⚠️ + ❌</button>
            ${list.map(({ s, st }) => {
                const e = st.ents[0];
                const what = st.k === "ready" ? (PLAT[(st.ents.find((x) => x.ok) || {}).plat] || "")
                    : e ? `${PLAT[e.plat] || ""}: missing ${(e.miss || []).map((m) => MISS[m] || m).join(", ")}`
                    : (st.k === "part" ? "Alerts on, Setup check not done" : "No phone with alerts");
                return `<div style="display:flex;gap:8px;align-items:center;padding:6px 4px;border-top:1px solid #e2e8f0;font-size:12.5px">
                    <span>${badge[st.k]}</span><b style="min-width:52px">${esc(s.rollNo || "")}</b><span style="flex:1">${esc(s.name || "")}<br><span style="color:#64748b;font-size:11.5px">${esc(what)}</span></span>
                    <span style="color:#334155;font-weight:700">${esc(phone(s))}</span></div>`;
            }).join("")}</div>`;
    }

    window.MinervaSetupReport = { open, statusOf };
})();
