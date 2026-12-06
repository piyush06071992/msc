// applicant-record.js — "Download full record (PDF)" for one recruitment application (staff-pending.html).
// Builds a clean, print-ready A4 page with every step of the applicant's process and opens the
// browser's print dialog, where the user picks "Save as PDF" (works on Android Chrome and computers).
// Nothing is uploaded or saved: the page is made in the browser from the application already loaded.
//   MinervaApplicantRecord.buildHtml(app, ctx) -> full HTML document (string, every value escaped)
//   MinervaApplicantRecord.open(app, ctx)      -> opens it in a new window (or a hidden frame) and prints
// ctx: { instituteName, logo, formFields, applicantName, generatedBy, criteria }
(function (g) {
    'use strict';

    const DEFAULT_CRITERIA = ['Intro to Topic', 'Explanation Ability', 'Subject Knowledge', 'Voice Modulation', 'Attitude', 'Confidence', 'Speed of Teaching'];

    function esc(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    // Firestore Timestamp, {seconds}, millis, ISO text or YYYY-MM-DD -> Date (or null)
    function toDate(v) {
        if (v === undefined || v === null || v === '') return null;
        if (v instanceof Date) return isNaN(v) ? null : v;
        if (typeof v.toDate === 'function') { try { return v.toDate(); } catch (e) { return null; } }
        if (typeof v === 'object' && typeof v.seconds === 'number') return new Date(v.seconds * 1000);
        if (typeof v === 'number') return new Date(v);
        const s = String(v).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s + 'T12:00:00');
        const d = new Date(s);
        return isNaN(d) ? null : d;
    }
    function fmtDate(v, withTime) {
        const d = toDate(v);
        if (!d) return '';
        const opt = { day: '2-digit', month: 'short', year: 'numeric' };
        if (withTime !== false && !/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim())) { opt.hour = '2-digit'; opt.minute = '2-digit'; }
        try { return d.toLocaleString('en-IN', opt); } catch (e) { return d.toISOString(); }
    }
    const isFileObj = (v) => v && typeof v === 'object' && !Array.isArray(v) && typeof v.url === 'string';
    const isUrl = (v) => typeof v === 'string' && /^https?:\/\//i.test(v.trim());
    function plain(v) {
        if (v === undefined || v === null) return '';
        if (Array.isArray(v)) return v.map(x => String(x ?? '').trim()).filter(Boolean).join(', ');
        if (typeof v === 'object') return toDate(v) && (v.toDate || typeof v.seconds === 'number') ? fmtDate(v) : '';
        return String(v).trim();
    }
    // a safe link (http/https only) or plain text
    function link(url, text) {
        const u = String(url || '').trim();
        if (!/^https?:\/\//i.test(u)) return esc(text || u);
        return `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(text || u)}</a>`;
    }
    const dash = (v) => (v === undefined || v === null || String(v).trim() === '') ? '—' : esc(v);
    function kvTable(rows) {
        const body = rows.filter(r => r).map(([k, vHtml]) => `<tr><th>${esc(k)}</th><td>${vHtml}</td></tr>`).join('');
        return body ? `<table class="kv">${body}</table>` : '<p class="empty">No details recorded.</p>';
    }
    function gridTable(headers, rows, cls) {
        if (!rows.length) return '<p class="empty">Nothing recorded.</p>';
        return `<table class="grid ${cls || ''}"><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
            rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('') + '</tbody></table>';
    }
    function interviewerOf(e) {
        return String(e.evaluator || e.interviewerName || '').trim() || String(e.evaluatorEmail || e.interviewerEmail || '').trim() || '—';
    }
    // what the interviewer decided at the end of a round (stored on new entries; found in the history for old ones)
    function recommendationOf(entry, history) {
        if (entry.recommendation) return String(entry.recommendation);
        const t = toDate(entry.at); if (!t) return '';
        let best = null, bestGap = Infinity;
        (history || []).forEach(h => {
            const a = String(h.action || '');
            if (!/Interview Completed|Academic Round|Reassigned/i.test(a)) return;
            if (entry.evaluatorEmail && h.actorEmail && String(h.actorEmail).toLowerCase() !== String(entry.evaluatorEmail).toLowerCase()) return;
            const ht = toDate(h.at); if (!ht) return;
            const gap = Math.abs(ht - t);
            if (gap <= 5 * 60 * 1000 && gap < bestGap) { best = a; bestGap = gap; }
        });
        return best || '';
    }
    function scoreEntries(app) {
        if (Array.isArray(app.scoreHistory) && app.scoreHistory.length) return app.scoreHistory;
        if (Array.isArray(app.demoScores) && app.demoScores.length) {
            return [{ evaluator: app.lastEvaluatedBy || '', evaluatorEmail: app.lastEvaluatedByEmail || '', at: app.lastEvaluatedAt || '', mode: app.demoMode || '',
                scores: app.demoScores, total: app.demoTotal, remarks: app.demoRemarks || '' }];
        }
        return [];
    }

    function buildHtml(app, ctx) {
        app = app || {}; ctx = ctx || {};
        const det = app.details || {};
        const fields = Array.isArray(ctx.formFields) ? ctx.formFields : [];
        const criteria = Array.isArray(ctx.criteria) && ctx.criteria.length ? ctx.criteria : DEFAULT_CRITERIA;
        const name = ctx.applicantName || app.email || 'Applicant';
        const cvId = app.cvId || app.id || '';
        const institute = ctx.instituteName || 'Minerva Study Circle';
        const history = Array.isArray(app.history) ? app.history : [];
        const generated = fmtDate(new Date());
        const title = `Applicant record - ${name} - ${cvId}`;

        // ---- 1. application details (form answers, in the form's order) + documents ----
        const fieldType = {};
        fields.forEach(f => { if (f && f.label) fieldType[f.label] = String(f.type || '').toLowerCase(); });
        const order = [];
        fields.forEach(f => { if (f && f.label && Object.prototype.hasOwnProperty.call(det, f.label) && !order.includes(f.label)) order.push(f.label); });
        Object.keys(det).forEach(k => { if (!order.includes(k)) order.push(k); });
        const answerRows = [['Email', dash(app.email)], ['Mobile', dash(app.mobile)]];
        if (app.appliedOn || app.createdAtMs) answerRows.push(['Applied on', dash(fmtDate(app.appliedOn || app.createdAtMs))]);
        const docs = [];
        order.forEach(k => {
            const v = det[k];
            if (isFileObj(v)) { docs.push([k, v.name || v.fileName || v.originalName || '', v.format || '', v.url]); return; }
            if (isUrl(v) && (fieldType[k] === 'file' || /resume|cv|photo|document|certificate|upload|file/i.test(k))) { docs.push([k, '', '', v.trim()]); return; }
            if (Array.isArray(v) && v.some(isFileObj)) { v.filter(isFileObj).forEach((f, i) => docs.push([`${k} (${i + 1})`, f.name || f.fileName || '', f.format || '', f.url])); return; }
            answerRows.push([k, isUrl(v) ? link(v) : dash(plain(v))]);
        });
        const docsHtml = docs.length
            ? gridTable(['Document', 'File name', 'Type', 'Link'], docs.map(([k, fn, fmt, url]) => [esc(k), dash(fn), dash(fmt), link(url, 'Open file')]))
            : '<p class="empty">No documents attached.</p>';

        // ---- 2. routing / delegation ----
        let routing = Array.isArray(app.delegationHistory) && app.delegationHistory.length ? app.delegationHistory.slice() : history.filter(h => h.delegatedToEmail || /delegat|sent|exempt|reassign|routed/i.test(String(h.action || '')));
        routing.sort((a, b) => (toDate(a.at) || 0) - (toDate(b.at) || 0));
        const routingHtml = gridTable(['When', 'Action', 'By', 'Sent to', 'Round / branch', 'Note'], routing.map(h => [
            dash(fmtDate(h.at)), dash(h.action), dash(h.actor || h.actorEmail), dash(h.delegatedToName || h.delegatedToEmail),
            dash([h.round, h.branch, h.dept].filter(Boolean).join(' · ')), `<span class="pre">${dash(h.remarks)}</span>`
        ]));
        const sentToAdmin = app.assignedAdminName || app.assignedAdminEmail
            ? `<p class="note">Sent directly to admin: <b>${esc(app.assignedAdminName || app.assignedAdminEmail)}</b></p>` : '';

        // ---- 3. interview / demo rounds ----
        const entries = scoreEntries(app);
        const roundsHtml = entries.length ? entries.map((e, i) => {
            const sc = Array.isArray(e.scores) ? e.scores : [];
            const total = e.total ?? sc.reduce((a, b) => a + (Number(b) || 0), 0);
            const crit = criteria.map((c, j) => `<tr><td>${esc(c)}</td><td class="num">${esc(sc[j] ?? 0)} / 10</td></tr>`).join('');
            const rec = recommendationOf(e, history);
            return `<div class="round">
                <h3>Round ${i + 1} — Interviewed by ${esc(interviewerOf(e))}${e.at ? ' on ' + esc(fmtDate(e.at)) : ''}</h3>
                ${kvTable([
                    ['Interviewer', dash(interviewerOf(e)) + (e.evaluatorEmail && e.evaluator ? ` <span class="muted">(${esc(e.evaluatorEmail)})</span>` : '')],
                    ['Date & time', dash(fmtDate(e.at))],
                    ['Mode', dash(e.mode)],
                    e.lastEditedAt ? ['Last edited', dash(fmtDate(e.lastEditedAt)) + (e.editCount ? ` (${esc(e.editCount)} edit(s))` : '')] : null
                ])}
                <table class="grid crit"><thead><tr><th>Criterion</th><th class="num">Score</th></tr></thead><tbody>${crit}
                    <tr class="total"><td>Total</td><td class="num">${esc(total)} / ${criteria.length * 10}</td></tr></tbody></table>
                ${kvTable([['Remarks', `<span class="pre">${dash(e.remarks)}</span>`], ['Recommendation', dash(rec)]])}
            </div>`;
        }).join('') : '<p class="empty">No interview / demo round has been scored yet.</p>';
        const scheduled = app.scheduledDate ? `<p class="note">Interview / demo scheduled for: <b>${esc(fmtDate(app.scheduledDate, false))}</b></p>` : '';

        // ---- 4. HR / offer ----
        const o = app.offer || {};
        const inr = (n) => { const x = Number(n); return x ? '₹' + x.toLocaleString('en-IN') : ''; };
        const offerStatus = { SENT: 'Offer sent', ACCEPTED: 'Accepted', CHANGE_REQUESTED: 'Change requested', DECLINED: 'Declined', JOINED: 'Joined', NOT_JOINED: 'Did not join' };
        const hrRows = [
            ['Departments / post', dash(o.post || app.post || (Array.isArray(app.departments) ? app.departments.join(', ') : ''))],
            ['Allotted branch', dash(o.branch || app.allottedBranch || app.assignedBranch)],
            ['Monthly salary', dash(inr(o.monthlySalary || app.monthlySalary))],
            ['Annual package', dash(inr(o.annualPackage || app.annualPackage) || app.package)],
            ['Date of joining', dash(fmtDate(o.joiningDate || app.joiningDate, false))],
            ['Offer status', dash(offerStatus[o.status] || o.status || app.offerOutcome || (app.offerStatus ? String(app.offerStatus) : ''))],
            o.sentAt ? ['Offer sent', dash(fmtDate(o.sentAt)) + (o.sentBy ? ' by ' + esc(o.sentBy) : '')] : null,
            o.viewedAt ? ['Candidate opened the offer', dash(fmtDate(o.viewedAt))] : null,
            o.response ? ['Candidate response', esc(o.response.kind || '') + (o.response.comment ? ' — ' + esc(o.response.comment) : '') + (o.response.at ? ' (' + esc(fmtDate(o.response.at)) + ')' : '')] : null,
            o.pdfUrl ? ['Offer letter', link(o.pdfUrl, 'Offer letter PDF')] : null,
            app.roundsSkipped ? ['Rounds skipped', esc(`${app.roundsSkipped.exemptedStep ? app.roundsSkipped.exemptedStep + ' — ' : ''}by ${app.roundsSkipped.by || '—'}: ${app.roundsSkipped.reason || ''}`)] : null,
            app.hrRemarks ? ['HR remarks', `<span class="pre">${esc(app.hrRemarks)}</span>`] : null
        ];
        const otl = (Array.isArray(app.offerTimeline) ? app.offerTimeline.slice() : []).sort((a, b) => (toDate(a.at) || 0) - (toDate(b.at) || 0));
        const offerTl = otl.length ? '<h3>Offer follow-up</h3>' + gridTable(['When', 'By', 'Note'], otl.map(t => [dash(fmtDate(t.at)), dash(t.by), `<span class="pre">${dash(t.text)}</span>`])) : '';

        // ---- 5. final decision ----
        const st = String(app.status || '').toLowerCase();
        let finalRows;
        if (st === 'approved') {
            finalRows = [['Decision', '<b class="ok">Approved — added to the staff list</b>'], ['Approved by', dash(app.approvedByName || app.approvedBy)],
                ['Approved on', dash(fmtDate(app.approvedOn))], ['Remarks', `<span class="pre">${dash(app.hrRemarks)}</span>`]];
        } else if (st === 'rejected' || st === 'offer_declined') {
            const last = history.slice().reverse().find(h => /reject|did not join|declin/i.test(String(h.action || ''))) || {};
            finalRows = [['Decision', `<b class="bad">${st === 'offer_declined' ? 'Offer declined' : 'Rejected'}</b>`], ['By', dash(last.actor || last.actorEmail)],
                ['When', dash(fmtDate(last.at))], ['Remarks', `<span class="pre">${dash(last.remarks || app.hrRemarks)}</span>`]];
        } else {
            finalRows = [['Decision', 'No final decision yet'], ['Current status', dash(String(app.status || 'pending').replace(/_/g, ' '))], ['Current stage', dash(app.stage)]];
        }

        // ---- 6. full timeline ----
        const tl = history.slice().sort((a, b) => (toDate(a.at) || 0) - (toDate(b.at) || 0));
        const timelineHtml = gridTable(['When', 'Action', 'By', 'Details'], tl.map(h => [
            dash(fmtDate(h.at)), dash(h.action), dash(h.actor || h.actorEmail) + (h.role ? ` <span class="muted">(${esc(h.role)})</span>` : ''), `<span class="pre">${dash(h.remarks)}</span>`
        ]), 'timeline');

        const logo = typeof ctx.logo === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(ctx.logo) ? ctx.logo : '';

        return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
@page { size: A4; margin: 12mm; }
* { box-sizing: border-box; }
html, body { background: #fff; }
body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 11.5px; line-height: 1.45; }
.page { max-width: 186mm; margin: 0 auto; padding: 12px; }
.toolbar { position: sticky; top: 0; background: #1e1b4b; color: #fff; padding: 10px 12px; display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; z-index: 5; }
.toolbar button { background: #fff; color: #1e1b4b; border: 0; border-radius: 8px; padding: 9px 14px; font-weight: 800; font-size: 13px; cursor: pointer; }
.toolbar span { font-size: 12px; font-weight: 700; }
header.doc { border-bottom: 2.5px solid #1e1b4b; padding-bottom: 8px; margin-bottom: 12px; }
header.doc img { display: block; max-width: 100%; max-height: 70px; object-fit: contain; margin-bottom: 6px; }
header.doc .inst { font-size: 18px; font-weight: 800; letter-spacing: .5px; color: #1e1b4b; text-transform: uppercase; }
header.doc .who { font-size: 16px; font-weight: 800; margin-top: 4px; }
header.doc .meta { color: #475569; font-size: 11px; margin-top: 2px; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .6px; color: #fff; background: #1e1b4b; padding: 5px 8px; border-radius: 4px; margin: 16px 0 8px; break-after: avoid; page-break-after: avoid; }
h3 { font-size: 12px; margin: 10px 0 6px; color: #1e1b4b; break-after: avoid; page-break-after: avoid; }
table { width: 100%; border-collapse: collapse; margin: 0 0 8px; }
th, td { border: 1px solid #cbd5e1; padding: 4px 6px; text-align: left; vertical-align: top; overflow-wrap: break-word; }
table.kv th { width: 34%; background: #f1f5f9; font-weight: 700; color: #334155; }
table.grid thead th { background: #e2e8f0; font-size: 10.5px; text-transform: uppercase; letter-spacing: .3px; }
table.grid thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
table.crit { width: 60%; }
td.num, th.num { text-align: right; white-space: nowrap; }
tr.total td { font-weight: 800; background: #eef2ff; }
.round { border: 1px solid #c7d2fe; border-radius: 6px; padding: 6px 8px 2px; margin-bottom: 10px; break-inside: avoid; page-break-inside: avoid; }
.pre { white-space: pre-wrap; }
.muted { color: #64748b; font-size: 10.5px; }
.empty { color: #64748b; font-style: italic; margin: 4px 0 8px; }
.note { margin: 4px 0 8px; }
.ok { color: #047857; } .bad { color: #b91c1c; }
a { color: #1d4ed8; }
footer.doc { margin-top: 16px; border-top: 1px solid #cbd5e1; padding-top: 6px; color: #64748b; font-size: 10px; }
@media (max-width: 640px) { table.crit { width: 100%; } table.kv th { width: 40%; } body { font-size: 12px; } }
@media print { .toolbar { display: none !important; } .page { padding: 0; max-width: none; } a { color: #0f172a; } }
</style></head><body>
<div class="toolbar"><span>Applicant record — use “Save as PDF” in the print window</span><button type="button" onclick="window.print()">🖨 Print / Save as PDF</button></div>
<div class="page">
<header class="doc">
  ${logo ? `<img src="${logo}" alt="">` : ''}
  <div class="inst">${esc(institute)}</div>
  <div class="who">Applicant record: ${esc(name)}</div>
  <div class="meta">CV ID: <b>${esc(cvId)}</b> · Generated: ${esc(generated)}${ctx.generatedBy ? ' by ' + esc(ctx.generatedBy) : ''}</div>
</header>
<section id="sec-application"><h2>1. Application details</h2>${kvTable(answerRows)}</section>
<section id="sec-documents"><h2>2. Documents</h2>${docsHtml}</section>
<section id="sec-routing"><h2>3. Routing &amp; delegation</h2>${sentToAdmin}${routingHtml}</section>
<section id="sec-rounds"><h2>4. Interview / demo rounds</h2>${scheduled}${roundsHtml}</section>
<section id="sec-hr"><h2>5. HR &amp; offer</h2>${kvTable(hrRows)}${offerTl}</section>
<section id="sec-final"><h2>6. Final decision</h2>${kvTable(finalRows)}</section>
<section id="sec-timeline"><h2>7. Full timeline</h2>${timelineHtml}</section>
<footer class="doc">${esc(institute)} · ${esc(title)} · Confidential — for recruitment records only.</footer>
</div></body></html>`;
    }

    // Opens the record and the print dialog. Must be called straight from a click (pop-up rules).
    function open(app, ctx) {
        const html = buildHtml(app, ctx);
        const title = `Applicant record - ${(ctx && ctx.applicantName) || ''} - ${(app && (app.cvId || app.id)) || ''}`;
        let w = null;
        try { w = g.open('', '_blank'); } catch (e) { w = null; }
        if (w && w.document) {
            w.document.open(); w.document.write(html); w.document.close();
            try { w.document.title = title; } catch (e) { }
            w.focus();
            setTimeout(() => { try { w.print(); } catch (e) { } }, 600);
            return { mode: 'window', win: w, html };
        }
        // pop-up blocked: print from a hidden frame (the saved file takes this page's title)
        const fr = document.createElement('iframe');
        fr.setAttribute('aria-hidden', 'true');
        fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
        document.body.appendChild(fr);
        const d = fr.contentWindow.document; d.open(); d.write(html); d.close();
        const oldTitle = document.title; document.title = title;
        setTimeout(() => {
            try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { }
            setTimeout(() => { document.title = oldTitle; fr.remove(); }, 1500);
        }, 600);
        return { mode: 'frame', frame: fr, html };
    }

    g.MinervaApplicantRecord = { buildHtml, open, DEFAULT_CRITERIA, _fmtDate: fmtDate };
})(window);
