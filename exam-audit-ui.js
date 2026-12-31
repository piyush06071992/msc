// exam-audit-ui.js — "🤖 Check this date" (seating page → ☰ → Check). Asks the server bot (functions/exam-audit.js,
// read only) to check every branch, room and student of the date, and shows its report: problems (fix before the
// exam), warnings (look at them), info. Nothing is changed by the check.
(function (g) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const URL_ = 'https://asia-south1-shop-portal-bbbbb.cloudfunctions.net/examAudit';
    let last = null;
    function shell(inner) {
        let m = document.getElementById('xa-modal');
        if (!m) {
            m = document.createElement('div'); m.id = 'xa-modal';
            m.className = 'fixed inset-0 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-3'; m.style.zIndex = '100002';
            document.body.appendChild(m);
        }
        m.innerHTML = `<div class="bg-white w-full max-w-3xl rounded-3xl shadow-2xl flex flex-col max-h-[92vh]">
            <div class="p-5 bg-gradient-to-r from-indigo-800 to-slate-900 text-white rounded-t-3xl flex items-center gap-3">
                <div class="flex-1"><div class="font-black text-lg uppercase tracking-tight">🤖 Exam-day check</div>
                <div class="text-[10px] font-bold text-indigo-200 uppercase tracking-widest">Every branch · every room · every student · read only</div></div>
                <button onclick="MinervaExamAudit.close()" class="w-10 h-10 bg-white/10 hover:bg-rose-600 rounded-full font-black">✕</button></div>
            <div id="xa-body" class="p-5 overflow-y-auto text-sm">${inner}</div></div>`;
    }
    function close() { const m = document.getElementById('xa-modal'); if (m) m.remove(); }
    async function open(date) {
        if (!date) return alert('Choose the exam date at the top first.');
        shell(`<div class="text-slate-700 font-bold">Checking <b>${esc(date)}</b>…</div>
            <div class="mt-2 text-[12px] text-slate-500">The server runs the room print for every room of every branch (no PDF is made, nothing is saved or changed) and checks each student's paper, series and answer key, the joined papers, the Set printed on each paper, the answer key chits and your prints. A big date takes a few minutes: keep this page open.</div>
            <div class="mt-4 flex items-center gap-3"><div class="flex-1 h-3 bg-slate-200 rounded-full overflow-hidden"><div id="xa-bar" class="h-full bg-indigo-600 rounded-full transition-all duration-500" style="width:2%"></div></div><b id="xa-pct" class="text-indigo-700 font-black w-12 text-right">0 %</b></div>
            <div id="xa-step" class="mt-2 text-[12px] font-bold text-slate-600">Starting…</div>`);
        const t0 = Date.now(), tick = setInterval(() => { const el = document.getElementById('xa-step'); if (el) el.dataset.s = Math.round((Date.now() - t0) / 1000); }, 1000);
        try {
            const r = await fetch(URL_, { method: 'POST', headers: await roomPrintHeaders(), body: JSON.stringify({ date }) });
            if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `server answered ${r.status}`); }
            // the server sends one line per step: {p, t} progress, the last {success, report} or {error}
            const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', end = null;
            const take = (ln) => { if (!ln.trim()) return; let o; try { o = JSON.parse(ln); } catch (e) { return; }
                if (o.report || o.error) { end = o; return; }
                const bar = document.getElementById('xa-bar'), pc = document.getElementById('xa-pct'), st = document.getElementById('xa-step');
                if (bar) bar.style.width = Math.max(2, o.p) + '%'; if (pc) pc.textContent = o.p + ' %';
                if (st) st.textContent = `${o.t} · ${Math.round((Date.now() - t0) / 1000)} s`; };
            for (;;) { const { value, done } = await rd.read(); if (value) { buf += dec.decode(value, { stream: true }); const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(take); } if (done) break; }
            take(buf);
            if (!end) throw new Error('the check stopped before it finished (connection lost): run it again');
            if (!end.report) throw new Error(end.error || 'no report');
            clearInterval(tick); last = end.report; draw(end.report);
        } catch (e) {
            clearInterval(tick);
            shell(`<div class="text-rose-700 font-black">The check could not run: ${esc(e.message)}</div><div class="mt-2 text-[12px] text-slate-500">Try again in a minute. If it keeps failing, send a screenshot of this message.</div>`);
        }
    }
    const list = (items, cls, icon) => items.length ? `<ul class="mt-1 space-y-1">${items.map((t) => `<li class="${cls} rounded-lg px-2.5 py-1.5 text-[12px] font-bold">${icon} ${esc(t)}</li>`).join('')}</ul>` : '';
    function draw(rep) {
        const P = rep.centers.reduce((a, c) => a + c.problems.length, 0), W = rep.centers.reduce((a, c) => a + c.warnings.length, 0);
        const head = !rep.centers.length ? `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 font-black text-amber-800">No seating saved for ${esc(rep.date)} in any branch.</div>`
            : P ? `<div class="p-3 rounded-xl bg-rose-50 border-2 border-rose-300 font-black text-rose-700">🚨 ${P} problem(s) to fix before the exam${W ? ` · ${W} warning(s)` : ''}</div>`
            : `<div class="p-3 rounded-xl bg-emerald-50 border-2 border-emerald-300 font-black text-emerald-700">✅ No problems found${W ? ` · ${W} warning(s) to look at` : ''}</div>`;
        const t = new Date(rep.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        shell(`${head}
            <div class="mt-2 text-[11px] font-bold text-slate-500">${esc(rep.date)} · checked ${esc(t)} in ${Math.round((rep.ms || 0) / 1000)} s · series used: ${esc(rep.seriesUsed || 'ABCD')} · MP's Set label read on ${rep.paperChecks.setRead} paper file(s)${rep.paperChecks.setNoText ? `, ${rep.paperChecks.setNoText} without a readable label (check those by hand)` : ''}${rep.paperChecks.seriesCompared ? ` · ${rep.paperChecks.seriesCompared} series compared with Series A (same questions, other order)` : ''}</div>
            ${rep.centers.map((c) => `<div class="mt-4 border border-slate-200 rounded-2xl p-3">
                <div class="font-black text-slate-800 uppercase tracking-wide">📍 ${esc(c.center)} <span class="text-[11px] text-slate-500 normal-case font-bold">· ${c.rooms} room(s) · ${c.seats} seat(s)</span></div>
                ${c.problems.length ? `<div class="mt-2 text-[11px] font-black text-rose-700 uppercase">Problems: fix before the exam</div>${list(c.problems, 'bg-rose-50 text-rose-800 border border-rose-200', '🚨')}` : ''}
                ${c.warnings.length ? `<div class="mt-2 text-[11px] font-black text-amber-700 uppercase">Warnings</div>${list(c.warnings, 'bg-amber-50 text-amber-900 border border-amber-200', '⚠️')}` : ''}
                ${list(c.ok, 'bg-emerald-50 text-emerald-800 border border-emerald-200', '✅')}
                ${c.info.length ? `<div class="mt-2 text-[11px] font-black text-slate-500 uppercase">Info</div>${list(c.info, 'bg-slate-50 text-slate-600 border border-slate-200', 'ℹ️')}` : ''}
            </div>`).join('')}
            <div class="mt-4 text-[11px] text-slate-500 font-semibold">The bot checks the files and records. It cannot see the printed stack: keep the quick hand check of a few students per room on exam morning.</div>
            <div class="mt-3 flex gap-2"><button onclick="MinervaExamAudit.open('${esc(rep.date)}')" class="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-[12px] uppercase">🔄 Check again</button>
            <button onclick="MinervaExamAudit.copy()" class="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 font-black text-[12px] uppercase">📋 Copy report</button></div>`);
    }
    function copy() {
        if (!last) return;
        const txt = [`Exam-day check ${last.date}`].concat(...last.centers.map((c) => [`\n${c.center} (${c.rooms} rooms, ${c.seats} seats)`, ...c.problems.map((x) => 'PROBLEM: ' + x), ...c.warnings.map((x) => 'WARNING: ' + x), ...c.info.map((x) => 'INFO: ' + x)])).join('\n');
        navigator.clipboard.writeText(txt).then(() => alert('Report copied.'), () => alert('Could not copy.'));
    }
    g.MinervaExamAudit = { open, close, copy };
})(window);
