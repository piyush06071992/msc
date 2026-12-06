// =====================================================================================
// NOTICE BOARD on the teacher / student portal (uses notices.js)
//   MinervaNoticeUI.mount({ db, el, list, who, info, isStaff, email, name, onChange })
//     el     : container element          list : notices from MinervaNotices.forMe
//     who    : 'st_<email>' / 'su_<studentId>'   info : saved with "seen" (name, kind, branch, dept / cls, sec)
//   Shows the newest 3; "Show all" lists every notice that has not expired.
//   Buttons: Got it / I'll attend / Can't attend (+ reason) and, for staff, "Mark done" on their action items.
// =====================================================================================
(function (g) {
    const N = g.MinervaNotices, esc = N.esc;
    let S = null;          // { opts, list, all, answers:{id: ack} }

    function needsAnswer(n, a) { return n.ackMode && n.ackMode !== 'NONE' && !a; }
    function answerText(n, a) {
        if (!a) return '';
        if (a.status === 'ATTEND') return '✅ You will attend';
        if (a.status === 'NOT_ATTEND') return '🚫 You can\'t attend' + (a.reason ? ' – ' + a.reason : '');
        return '👍 Seen';
    }
    function card(n) {
        const o = S.opts, a = S.answers[n.id];
        const K = N.KIND[n.kind] || N.KIND.ANNOUNCEMENT, P = N.PRI[n.priority] || N.PRI.NORMAL, meet = n.kind === 'MEETING';
        const isNew = !a && (Date.now() - (n.createdAt || 0)) < 3 * 86400000;
        const imgs = (n.attachments || []).filter(N.isImage), docs = (n.attachments || []).filter(x => !N.isImage(x));
        const myActs = o.isStaff ? (n.actions || []).filter(x => N.low(x.email) === N.low(o.email)) : [];
        const pts = n.points || [];
        let buttons = '';
        if (n.ackMode === 'SEEN' && !a) buttons = `<button data-ack="SEEN" data-id="${n.id}" class="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shadow-sm">👍 Got it</button>`;
        if (n.ackMode === 'RSVP' && o.isStaff) buttons = `<button data-ack="ATTEND" data-id="${n.id}" class="${a && a.status === 'ATTEND' ? 'bg-emerald-600 text-white' : 'bg-white text-emerald-700 border border-emerald-300'} px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shadow-sm">✅ I'll attend</button>
            <button data-ack="NOT_ATTEND" data-id="${n.id}" class="${a && a.status === 'NOT_ATTEND' ? 'bg-rose-600 text-white' : 'bg-white text-rose-700 border border-rose-300'} px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shadow-sm">🚫 Can't attend</button>`;
        if (n.ackMode === 'RSVP' && !o.isStaff && !a) buttons = `<button data-ack="SEEN" data-id="${n.id}" class="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shadow-sm">👍 Got it</button>`;
        return `<div class="relative bg-white border ${P.card || K.card} rounded-2xl p-3.5 pl-4 overflow-hidden">
            <span class="absolute left-0 top-0 bottom-0 w-1.5 ${P.bar || K.bar}"></span>
            <div class="flex flex-wrap items-center gap-1.5">
                <span class="${K.chip} border px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase">${K.icon} ${K.label}</span>
                ${P.label ? `<span class="${P.chip} border px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase">${P.label}</span>` : ''}
                ${isNew ? '<span class="bg-indigo-600 text-white px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase">New</span>' : ''}
                ${n.edited ? '<span class="bg-white border border-slate-300 text-slate-500 px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase">✏️ Updated</span>' : ''}
            </div>
            <div class="font-black text-slate-900 text-sm uppercase leading-tight mt-1">${esc(n.title)}</div>
            <div class="text-[11px] font-bold text-slate-600 mt-0.5">${meet ? '🕒 ' : ''}${esc(N.whenText(n))}${N.placeText(n) ? ' · 📍 ' + esc(N.placeText(n)) : ''}${n.host && n.host.name ? ' · 🎤 ' + esc(n.host.name) : ''}</div>
            ${n.body ? `<p class="text-[12px] font-semibold text-slate-700 mt-1.5 whitespace-pre-line">${esc(n.body)}</p>` : ''}
            ${pts.length ? `<details class="mt-1.5" ${pts.length <= 3 ? 'open' : ''}><summary class="text-[10px] font-black uppercase text-sky-700 cursor-pointer">📝 ${pts.length} point(s)</summary><ol class="list-decimal pl-5 mt-1 space-y-0.5 text-[12px] font-bold text-slate-800">${pts.map(p => `<li>${esc(p)}</li>`).join('')}</ol></details>` : ''}
            ${imgs.length ? `<div class="grid grid-cols-3 gap-1.5 mt-2">${imgs.map(x => `<a href="${esc(x.url)}" target="_blank"><img src="${esc(x.url)}" loading="lazy" alt="" class="h-20 w-full object-cover rounded-lg border border-slate-200"></a>`).join('')}</div>` : ''}
            ${docs.length ? `<div class="flex flex-wrap gap-1.5 mt-2">${docs.map(x => `<a href="${esc(x.url)}" target="_blank" class="bg-rose-50 border border-rose-200 text-rose-700 px-2 py-1 rounded-lg text-[10px] font-black">📄 ${esc(x.name)}</a>`).join('')}</div>` : ''}
            ${n.minutes ? `<div class="mt-2 bg-amber-50 border border-amber-200 rounded-xl p-2"><div class="text-[9px] font-black uppercase text-amber-700">Minutes</div><p class="text-[12px] font-semibold text-slate-700 whitespace-pre-line">${esc(n.minutes)}</p></div>` : ''}
            ${myActs.map(x => `<div class="mt-2 flex items-center justify-between gap-2 ${x.done ? 'bg-emerald-50 border-emerald-200' : 'bg-orange-50 border-orange-200'} border rounded-xl p-2">
                <div class="min-w-0"><div class="text-[9px] font-black uppercase ${x.done ? 'text-emerald-700' : 'text-orange-700'}">Your action${x.due ? ' · due ' + esc(N.niceDate(x.due)) : ''}</div><div class="text-[12px] font-black text-slate-800 ${x.done ? 'line-through' : ''}">${esc(x.text)}</div></div>
                <button data-act="${esc(x.id)}" data-id="${n.id}" data-done="${x.done ? 0 : 1}" class="${x.done ? 'bg-white border border-slate-300 text-slate-600' : 'bg-orange-600 text-white'} px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0">${x.done ? 'Undo' : '✔ Mark done'}</button></div>`).join('')}
            ${buttons || a ? `<div class="flex flex-wrap items-center gap-1.5 mt-2.5">${buttons}${a ? `<span class="text-[10px] font-black text-slate-500 uppercase">${esc(answerText(n, a))}</span>` : ''}</div>` : ''}
        </div>`;
    }
    function render() {
        const { el } = S.opts, list = S.list;
        if (!el) return;
        const shown = S.all ? list : list.slice(0, 3);
        const waiting = list.filter(n => needsAnswer(n, S.answers[n.id])).length;
        el.innerHTML = `<div class="bg-white border border-slate-200 rounded-3xl p-4 sm:p-5 shadow-sm">
            <div class="flex items-center justify-between gap-2 border-b border-slate-100 pb-3 mb-3">
                <h3 class="font-black text-slate-900 text-xs sm:text-sm uppercase tracking-widest flex items-center gap-2"><span class="text-base">📣</span> Notice board
                    <span class="${list.length ? 'bg-sky-600' : 'bg-slate-400'} text-white rounded-full px-2 py-0.5 text-[10px]">${list.length}</span>
                    ${waiting ? `<span class="bg-rose-600 text-white rounded-full px-2 py-0.5 text-[10px]">${waiting} to reply</span>` : ''}</h3>
                <button data-refresh="1" class="text-[10px] font-black uppercase text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">🔄</button>
            </div>
            <div class="grid grid-cols-1 ${shown.length > 1 ? 'lg:grid-cols-2' : ''} gap-2.5">${shown.map(card).join('') || '<div class="text-center py-6 text-slate-400 font-black text-[11px] uppercase tracking-widest">No notices right now</div>'}</div>
            ${list.length > 3 ? `<div class="text-center mt-3"><button data-all="1" class="bg-slate-900 text-white px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest">${S.all ? 'Show recent only' : `Show all ${list.length} (not expired)`}</button></div>` : ''}
        </div>`;
        el.querySelectorAll('[data-ack]').forEach(b => b.onclick = () => answer(b.dataset.id, b.dataset.ack));
        el.querySelectorAll('[data-act]').forEach(b => b.onclick = () => actionDone(b.dataset.id, b.dataset.act, b.dataset.done === '1', b));
        el.querySelectorAll('[data-all]').forEach(b => b.onclick = () => { S.all = !S.all; render(); });
        el.querySelectorAll('[data-refresh]').forEach(b => b.onclick = () => S.opts.reload && S.opts.reload());
    }
    async function answer(id, status) {
        const o = S.opts;
        let reason = '';
        if (status === 'NOT_ATTEND') { reason = prompt('Reason (the admin sees it):', '') ; if (reason === null) return; }
        try { S.answers[id] = await N.ack(o.db, id, o.who, o.info, status, reason); render(); o.onChange && o.onChange(); }
        catch (e) { alert('Not saved: ' + e.message); }
    }
    async function actionDone(id, actId, done, btn) {
        const o = S.opts; btn.disabled = true;
        try {
            await N.setActionDone(o.db, id, actId, done, o.name);
            const n = S.list.find(x => x.id === id);
            if (n) n.actions = (n.actions || []).map(a => a.id === actId ? { ...a, done } : a);
            render(); o.onChange && o.onChange();
        } catch (e) { alert('Not saved: ' + e.message); btn.disabled = false; }
    }
    // answers I gave: from this browser; one read each only for notices that ask and are not known here
    async function loadAnswers(db, list, who) {
        const ans = {};
        await Promise.all(list.map(async n => {
            if (!n.ackMode || n.ackMode === 'NONE') { const l = N.localAck(n.id, who); if (l) ans[n.id] = l; return; }
            const a = await N.myAck(db, n.id, who); if (a) ans[n.id] = a;
        }));
        return ans;
    }
    async function mount(opts) {
        S = { opts, list: opts.list || [], all: !!opts.showAll, answers: {} };
        render();
        S.answers = await loadAnswers(opts.db, S.list, opts.who);
        render();
        return S;
    }
    function showAll() { if (!S) return; S.all = true; render(); S.opts.el && S.opts.el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    const answers = () => (S ? S.answers : {});

    g.MinervaNoticeUI = { mount, showAll, answers, needsAnswer };
})(typeof window !== 'undefined' ? window : globalThis);
