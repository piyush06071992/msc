// =====================================================================================
// QUESTION-WISE REPORT + MARKS RULES (shared by OMR checking review and Student result)
//
//   MinervaQ.score(key, responses, overrides) -> totals, per subject and per question
//     key       = { structure: [{subject,start,end,correctMarks,wrongMarks,unattemptedMarks}], answers, bonusConfig }
//     bonusConfig[q]: 'ALL' (full marks to everyone) | 'ATTEMPTED' (full marks if attempted) | 'DROP' (question removed: no marks, not in the total)
//     overrides[q]  : marks typed by admin / exam editor for this student (wins over everything except DROP)
//   MinervaQ.stats(sc)  -> the omrStats object saved with a result
//   MinervaQ.timeReport(sc, time, paper, info) -> HTML: online exam time per subject + question, short analysis
//     time[q] = ms on the question (online answer sheet: online.time); paper[q] = { cp: % right, ct: average seconds }
//   MinervaQ.table(el, opts) -> Q | Subject | Student | Key | Result | Marks table with filters,
//     editable answers (opts.canEditAnswers) and marks (opts.canOverride); opts.onChange(resp, overrides)
// The evaluator applies the same rules when it works results out from the saved answers.
// =====================================================================================
(function (global) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
    const num = (v) => has(v) && !isNaN(Number(v)) ? Number(v) : null;
    const r2 = (x) => +Number(x).toFixed(2);

    function score(key, resp, overrides) {
        key = key || {}; resp = resp || {}; overrides = overrides || {};
        const ans = key.answers || {}, bonus = key.bonusConfig || {};
        const out = { obt: 0, max: 0, attempted: 0, correct: 0, wrong: 0, blank: 0, subjects: {}, rows: [] };
        const cm = global.ExamScore ? global.ExamScore.choiceMap(key, resp, overrides) : null;   // choice questions
        (key.structure || []).forEach(st => {
            const sub = String(st.subject || 'PAPER').toUpperCase();
            const S = out.subjects[sub] || (out.subjects[sub] = { obt: 0, max: 0, attempted: 0, correct: 0, wrong: 0 });
            const pos = has(st.correctMarks) ? +st.correctMarks : 4, neg = has(st.wrongMarks) ? +st.wrongMarks : -1, un = has(st.unattemptedMarks) ? +st.unattemptedMarks : 0;
            for (let q = Number(st.start); q <= Number(st.end); q++) {
                const pm = global.ExamScore && global.ExamScore.markOf ? global.ExamScore.markOf(st, ans[q], resp[q]) : null;   // pattern question types (null: as before)
                const r = resp[q], at = pm ? (pm.at || String(r).trim() === '?') : has(r);              // '?' = a doubt saved as wrong
                const ok = pm ? pm.ok : at && String(r).trim() === String(ans[q]).trim();
                const b = bonus[q] || 'NONE', ov = num(overrides[q]);
                let m, status;
                if (b === 'DROP') { out.rows.push({ q, subject: sub, resp: has(r) ? r : '', key: ans[q], status: 'drop', marks: 0, max: 0 }); continue; }
                if (b === 'ALL') { m = pos; status = 'bonus'; }
                else if (b === 'ATTEMPTED') { m = at ? pos : un; status = at ? 'bonus' : 'blank'; }
                else if (pm) { m = pm.m; status = r === '?' ? 'doubt' : !at ? 'blank' : pm.partial ? 'partial' : ok ? 'right' : 'wrong'; }
                else { m = !at ? un : ok ? pos : neg; status = r === '?' ? 'doubt' : !at ? 'blank' : ok ? 'right' : 'wrong'; }
                if (ov !== null) { m = ov; status = 'manual'; }
                const ch = cm && cm[q];
                if (ch && !ch.count) {           // choice: attempted beyond N (or not needed) -> not counted
                    if (at) { S.attempted++; out.attempted++; if (ok) { S.correct++; out.correct++; } else { S.wrong++; out.wrong++; } } else out.blank++;
                    out.rows.push({ q, subject: sub, resp: has(r) ? r : '', key: ans[q], status: 'notcounted', marks: 0, max: 0, at, ok });
                    continue;
                }
                if (ch && ch.mark !== undefined) m = ch.mark;
                if (at) { S.attempted++; out.attempted++; if (ok) { S.correct++; out.correct++; } else { S.wrong++; out.wrong++; } } else out.blank++;
                S.obt += m; S.max += pos; out.obt += m; out.max += pos;
                out.rows.push({ q, subject: sub, resp: has(r) ? r : '', key: ans[q], status, marks: m, max: pos, at, ok, auto: ov !== null ? (b === 'ALL' ? pos : b === 'ATTEMPTED' ? (at ? pos : un) : pm ? pm.m : (!at ? un : ok ? pos : neg)) : null });
            }
        });
        out.rows.sort((a, b) => a.q - b.q);
        return out;
    }
    function stats(sc) {
        const subjects = {};
        Object.keys(sc.subjects).forEach(k => { const t = sc.subjects[k]; subjects[k] = { attempted: t.attempted, correct: t.correct, wrong: t.wrong, marks: r2(t.obt), max: t.max }; });
        return { subjects, total: { attempted: sc.attempted, correct: sc.correct, wrong: sc.wrong, marks: r2(sc.obt), max: sc.max } };
    }

    // ---------------- the table ----------------
    const LABEL = { partial: '◐ partly correct', right: '✓ correct', wrong: '✗ wrong', blank: '— blank', bonus: '★ bonus', drop: 'dropped', manual: '✎ marks set', doubt: '✗ wrong (unclear / double mark)', notcounted: 'not counted (choice)' };
    function css() {
        if (document.getElementById('mq-css')) return;
        const s = document.createElement('style'); s.id = 'mq-css';
        s.textContent = `.mq-t{width:100%;border-collapse:collapse;font-size:12px}.mq-t th{position:sticky;top:0;background:#f8fafc;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#64748b;text-align:left;padding:6px 8px;border-bottom:1px solid #e2e8f0;z-index:1}
        .mq-t td{padding:4px 8px;border-bottom:1px solid #f1f5f9;vertical-align:middle}.mq-t tr.mq-wrong td{background:#fff1f2}.mq-t tr.mq-right td:nth-child(5){color:#047857}.mq-t tr.mq-wrong td:nth-child(5){color:#be123c}
        .mq-t tr.mq-manual td{background:#f5f3ff}.mq-t tr.mq-drop td{color:#94a3b8;text-decoration:line-through}.mq-t tr.mq-notcounted td{color:#94a3b8;background:#f8fafc}.mq-t tr.mq-doubt td{background:#fffbeb}
        .mq-in{width:4.2rem;border:1px solid #cbd5e1;border-radius:6px;padding:2px 6px;font-weight:700;font-family:ui-monospace,monospace;text-transform:uppercase}.mq-in:focus{outline:2px solid #6366f1;border-color:#6366f1}
        .mq-f{font-size:11px;font-weight:800;padding:3px 10px;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:#475569}.mq-f.on{background:#1e293b;color:#fff;border-color:#1e293b}
        .mq-sum{width:100%;border-collapse:collapse;font-size:11px;margin-top:8px}.mq-sum td,.mq-sum th{padding:4px 8px;border:1px solid #e2e8f0;text-align:center}.mq-sum th{background:#f8fafc;font-size:10px;text-transform:uppercase;color:#64748b}`;
        document.head.appendChild(s);
    }
    // opts: { key, resp, overrides, canEditAnswers, canOverride, onChange(resp, overrides), filter }
    function table(el, opts) {
        css();
        const st = { resp: { ...(opts.resp || {}) }, ov: { ...(opts.overrides || {}) }, filter: opts.filter || 'all' };
        el._mq = st;
        const draw = () => {
            const sc = score(opts.key, st.resp, st.ov);
            const n = (f) => sc.rows.filter(r => f === 'all' || r.status === f || (f === 'wrong' && r.status === 'wrong')).length;
            const filters = [['all', 'All'], ['wrong', 'Wrong'], ['blank', 'Blank'], ['doubt', 'Doubts'], ['manual', 'Marks set'], ['bonus', 'Bonus'], ['drop', 'Dropped'], ['notcounted', 'Not counted']].filter(([f]) => f === 'all' || n(f));
            const rows = sc.rows.filter(r => st.filter === 'all' || r.status === st.filter).map(r => {
                const ansCell = opts.canEditAnswers && r.status !== 'drop' ? `<input class="mq-in mq-a" data-q="${r.q}" value="${esc(r.resp === '?' ? '' : r.resp)}" placeholder="—">` : `<b class="font-mono">${esc(r.resp || '—')}</b>`;
                const mk = opts.canOverride && r.status !== 'drop' && r.status !== 'notcounted'
                    ? `<input class="mq-in mq-m" data-q="${r.q}" value="${esc(has(st.ov[r.q]) ? st.ov[r.q] : '')}" placeholder="${esc(r2(r.status === 'manual' ? r.auto : r.marks))}" title="Type marks to set them by hand; leave empty for automatic">`
                    : `<b>${r.status === 'drop' || r.status === 'notcounted' ? '—' : (r.marks > 0 ? '+' : '') + r2(r.marks)}</b>`;
                return `<tr class="mq-${r.status}"><td><b>${r.q}</b></td><td class="text-[11px]">${esc(r.subject)}</td><td>${ansCell}</td><td class="font-mono font-bold">${esc(r.key == null ? '' : r.key)}</td><td class="text-[11px] font-bold whitespace-nowrap">${LABEL[r.status] || ''}</td><td class="text-right whitespace-nowrap">${mk}${opts.canOverride && r.status !== 'drop' && r.status !== 'notcounted' ? `<span class="text-[10px] text-slate-400 ml-1">/ ${r.max}</span>` : ''}</td></tr>`;
            }).join('');
            const subs = Object.keys(sc.subjects);
            el.innerHTML = `<div class="flex flex-wrap gap-1.5 mb-2">${filters.map(([f, l]) => `<button type="button" class="mq-f ${st.filter === f ? 'on' : ''}" data-f="${f}">${l} ${f === 'all' ? sc.rows.length : n(f)}</button>`).join('')}</div>
                <div class="max-h-[46vh] overflow-y-auto border border-slate-200 rounded-lg"><table class="mq-t"><thead><tr><th>Q</th><th>Subject</th><th>Student</th><th>Key</th><th>Result</th><th class="text-right">Marks</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="text-center text-slate-400 py-4">Nothing here</td></tr>'}</tbody></table></div>
                <table class="mq-sum"><thead><tr><th style="text-align:left">Subject</th><th>Attempted</th><th>Correct</th><th>Wrong</th><th>Marks</th></tr></thead><tbody>
                ${subs.map(k => { const t = sc.subjects[k]; return `<tr><td style="text-align:left;font-weight:700">${esc(k)}</td><td>${t.attempted}</td><td>${t.correct}</td><td>${t.wrong}</td><td><b>${r2(t.obt)}</b> / ${t.max}</td></tr>`; }).join('')}
                <tr style="font-weight:900"><td style="text-align:left">TOTAL</td><td>${sc.attempted}</td><td>${sc.correct}</td><td>${sc.wrong}</td><td>${r2(sc.obt)} / ${sc.max}</td></tr></tbody></table>
                ${opts.canOverride ? '<div class="text-[10px] font-bold text-slate-400 mt-1">Marks: type a number to set them by hand (e.g. grace or a decimal answer); clear it to go back to automatic.</div>' : ''}`;
            el.querySelectorAll('.mq-f').forEach(b => b.onclick = () => { st.filter = b.dataset.f; draw(); });
            el.querySelectorAll('.mq-a').forEach(inp => inp.onchange = () => {
                const v = inp.value.trim().toUpperCase();
                if (!v) delete st.resp[inp.dataset.q]; else st.resp[inp.dataset.q] = /^\d+$/.test(v) ? String(parseInt(v, 10)) : v;
                changed();
            });
            el.querySelectorAll('.mq-m').forEach(inp => inp.onchange = () => {
                const v = inp.value.trim();
                if (v === '') delete st.ov[inp.dataset.q];
                else if (isNaN(Number(v))) { alert('Marks must be a number (e.g. 4, 2.5, -1).'); inp.value = ''; delete st.ov[inp.dataset.q]; }
                else st.ov[inp.dataset.q] = Number(v);
                changed();
            });
        };
        const changed = () => { draw(); if (opts.onChange) opts.onChange({ ...st.resp }, { ...st.ov }, score(opts.key, st.resp, st.ov)); };
        draw();
        return { get: () => ({ resp: { ...st.resp }, overrides: { ...st.ov } }), score: () => score(opts.key, st.resp, st.ov) };
    }

    // ---------------- online exam: time and analysis (read only) ----------------
    const mmss = (sec) => { sec = Math.round(+sec || 0); return sec >= 60 ? Math.floor(sec / 60) + 'm ' + String(sec % 60).padStart(2, '0') + 's' : sec + 's'; };
    function timeReport(sc, time, paper, info) {
        css(); time = time || {}; paper = paper || {}; info = info || {};
        const sec = (q) => Math.round((+time[q] || 0) / 1000);
        const rows = sc.rows.filter(r => r.status !== 'drop' && r.status !== 'notcounted');
        const good = (r) => r.status === 'right' || r.status === 'bonus' || r.status === 'partial' || (r.status === 'manual' && r.marks > 0);
        const att = (r) => r.at;
        const tot = rows.reduce((t, r) => t + sec(r.q), 0);
        const subs = [...new Set(rows.map(r => r.subject))];
        const line = (name, list, bold) => { const t = list.reduce((a, r) => a + sec(r.q), 0), a = list.filter(att), w = a.filter(r => !good(r));
            return `<tr${bold ? ' style="font-weight:900;background:#f8fafc"' : ''}><td style="text-align:left;font-weight:700">${esc(name)}</td><td>${mmss(t)}${tot && !bold ? ` <span style="color:#94a3b8">(${Math.round(t / tot * 100)}%)</span>` : ''}</td><td>${a.length}/${list.length}</td><td style="color:#047857">${list.filter(good).length}</td><td style="color:#be123c">${w.length}</td><td>${a.length ? mmss(a.reduce((x, r) => x + sec(r.q), 0) / a.length) : '—'}</td><td style="color:#be123c">${mmss(w.reduce((x, r) => x + sec(r.q), 0))}</td></tr>`; };
        const tips = [];
        const sinks = rows.filter(r => att(r) && !good(r) && sec(r.q) >= 120).sort((a, b) => sec(b.q) - sec(a.q)).slice(0, 3);
        if (sinks.length) tips.push(`⏳ Long time but wrong: ${sinks.map(r => `Q${r.q} (${mmss(sec(r.q))})`).join(', ')}`);
        const easy = rows.filter(r => !good(r) && paper[r.q] && paper[r.q].cp >= 60).sort((a, b) => paper[b.q].cp - paper[a.q].cp).slice(0, 5);
        if (easy.length) tips.push(`🎯 Most of the paper got these right, this student did not: ${easy.map(r => `Q${r.q} (${paper[r.q].cp}%)`).join(', ')}`);
        const fast = rows.filter(r => good(r) && paper[r.q] && paper[r.q].ct && sec(r.q) && sec(r.q) < paper[r.q].ct / 2).length;
        if (fast) tips.push(`⚡ ${fast} right in less than half the average time`);
        const unseen = rows.filter(r => !sec(r.q)).length;
        if (unseen) tips.push(`👁 ${unseen} question${unseen > 1 ? 's' : ''} never opened`);
        const t = (ms) => ms ? new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
        const head = `<div style="font-size:11px;font-weight:700;color:#475569;margin-bottom:6px">Started ${t(info.startedAt)} · submitted ${t(info.submittedAt)}${info.by === 'server' ? ' <b style="color:#b45309">(by the server at the end time: the device did not submit)</b>' : ''}${info.late ? ' <b style="color:#be123c">· late</b>' : ''}${info.code ? ` · check code <b style="font-family:ui-monospace,monospace">${esc(info.code)}</b>` : ''}</div>`;
        return head + `<div style="overflow-x:auto"><table class="mq-sum" style="white-space:nowrap"><thead><tr><th style="text-align:left">Subject</th><th>Time spent</th><th>Attempted</th><th>Right</th><th>Wrong</th><th>Avg per attempt</th><th>Time on wrong</th></tr></thead><tbody>
            ${subs.map(x => line(x, rows.filter(r => r.subject === x))).join('')}${subs.length > 1 ? line('TOTAL', rows, true) : ''}</tbody></table></div>
            ${tips.length ? `<div style="background:#eef2ff;border:1px solid #c7d2fe;border-radius:10px;padding:8px 10px;margin:8px 0;font-size:12px;font-weight:700;color:#312e81">${tips.map(x => `<div>${x}</div>`).join('')}</div>` : ''}
            <div style="max-height:46vh;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;margin-top:8px"><table class="mq-t" style="white-space:nowrap"><thead><tr><th>Q</th><th>Subject</th><th>Student</th><th>Key</th><th>Result</th><th style="text-align:right">Marks</th><th>Time</th><th title="Students of this paper who got it right">Paper ✓</th><th title="Average time of the students who wrote online">Avg time</th></tr></thead><tbody>
            ${sc.rows.map(r => { const p = paper[r.q] || {}; return `<tr class="mq-${r.status}"><td><b>${r.q}</b></td><td class="text-[11px]">${esc(r.subject)}</td><td><b class="font-mono">${esc(r.resp || '—')}</b></td><td class="font-mono font-bold">${esc(r.key == null ? '' : r.key)}</td><td class="text-[11px] font-bold whitespace-nowrap">${LABEL[r.status] || ''}</td><td style="text-align:right"><b>${r.status === 'drop' || r.status === 'notcounted' ? '—' : (r.marks > 0 ? '+' : '') + r2(r.marks)}</b></td><td class="font-mono">${sec(r.q) ? mmss(sec(r.q)) : '—'}</td><td style="color:#64748b">${p.cp === undefined ? '' : p.cp + '%'}</td><td class="font-mono" style="color:#64748b">${p.ct ? mmss(p.ct) : '—'}</td></tr>`; }).join('')}
            </tbody></table></div>`;
    }

    global.MinervaQ = { score, stats, table, timeReport };
})(typeof window !== 'undefined' ? window : globalThis);
