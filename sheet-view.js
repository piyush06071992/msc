// SHEET VIEW (admin-exam: exam dates, one date's sections, Manage Exams papers, Manage Uploads)
// One spreadsheet look for every list: a border round every cell, text wrapped inside its column, the header rows and
// the first columns frozen while scrolling, every header sorts (▲ ▼ off), a filter box under every header, ⬇️ Excel of
// the rows on screen. Display only: cells may hold the page's own buttons / dropdowns (col.html), sorting and
// filtering use the plain value (row[col.k]).
//   MinervaSheet.render(el, { id, cols: [{ k, t, w, num, html(row), tone(row), noSort }], rows, frozen, excel, toolbar, empty, collapse: [ids], after() })
// The sheet is as tall as the screen allows (down to the bottom of the window). collapse: the page's upper parts
// (title, filters) that ▴ Hide top folds away for more room (remembered on this computer).
//   tone: 'bad' (red) · 'warn' (amber) · 'ok' (green) · 'muted' (grey) · '' (normal)
(function (g) {
    'use strict';
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ST = g._msSheets = g._msSheets || {};          // per sheet: { k, dir, f: {col: text} } (kept while the page is open)
    const CFG = {};
    const TONE = { bad: 'background:#fff1f2;color:#be123c;font-weight:900', warn: 'background:#fffbeb;color:#b45309;font-weight:900',
        ok: 'color:#047857;font-weight:900', muted: 'color:#94a3b8' };
    let css = false;
    function addCss() {
        if (css) return; css = true;
        const s = document.createElement('style');
        s.textContent = `.ms-wrap{overflow:auto;border:1px solid #94a3b8;border-radius:10px;background:#fff}
.ms-t{border-collapse:separate;border-spacing:0;font-size:11px;min-width:100%}
.ms-t th,.ms-t td{border-right:1px solid #cbd5e1;border-bottom:1px solid #cbd5e1;padding:5px 7px;vertical-align:top;white-space:normal;overflow-wrap:anywhere;word-break:normal;text-align:left;line-height:1.35}
.ms-t th{background:#1e293b;color:#fff;font-size:9px;font-weight:900;text-transform:uppercase;letter-spacing:.06em;position:sticky;top:0;z-index:3;border-color:#475569}
.ms-t th.ms-sort{cursor:pointer;user-select:none}.ms-t th.ms-sort:hover{background:#334155}
.ms-t tr.ms-f th{background:#e2e8f0;padding:3px;border-color:#cbd5e1}
.ms-t tr.ms-f input{width:100%;box-sizing:border-box;padding:3px 5px;border:1px solid #94a3b8;border-radius:4px;font-size:10px;font-weight:700;color:#0f172a;background:#fff;text-transform:none;letter-spacing:0}
.ms-t td{background:#fff;color:#1e293b;font-weight:700}
.ms-t tbody tr:nth-child(even) td{background:#f8fafc}
.ms-t tbody tr:hover td{background:#eef2ff!important}
.ms-t .ms-fz{position:sticky;z-index:1}.ms-t th.ms-fz{z-index:5}
.ms-t .ms-last{box-shadow:inset -2px 0 0 #64748b}
.ms-t select{max-width:100%}`;
        document.head.appendChild(s);
    }
    function state(id) { return ST[id] || (ST[id] = { k: null, dir: 1, f: {} }); }
    function visible(id) {
        const c = CFG[id]; if (!c) return [];
        const S = state(id);
        const fs = Object.entries(S.f).map(([k, v]) => [k, String(v || '').trim().toUpperCase()]).filter(([, v]) => v);
        const out = c.rows.filter(r => fs.every(([k, v]) => String(r[k] == null ? '' : r[k]).toUpperCase().includes(v)));
        if (S.k) {
            const col = c.cols.find(x => x.k === S.k) || {};
            out.sort((a, b) => S.dir * (col.num ? (+a[S.k] || 0) - (+b[S.k] || 0) : String(a[S.k] == null ? '' : a[S.k]).localeCompare(String(b[S.k] == null ? '' : b[S.k]), undefined, { numeric: true })) || ((a._n || 0) - (b._n || 0)));
        }
        return out;
    }
    function lefts(c) { const L = []; let x = 0; c.cols.forEach((col, i) => { L[i] = i < c.frozen ? x : null; if (i < c.frozen) x += col.w || 100; }); return L; }
    function cellStyle(col, i, L, c) {
        const w = col.w || 100;
        return 'min-width:' + w + 'px;' + (i < c.frozen ? 'width:' + w + 'px;max-width:' + w + 'px;box-sizing:border-box;left:' + L[i] + 'px;' : '');
    }
    function body(id) {
        const c = CFG[id], tb = document.getElementById('ms-b-' + id); if (!c || !tb) return;
        const L = lefts(c), vis = visible(id);
        tb.innerHTML = vis.map(r => '<tr' + (c.rowAttr ? ' ' + c.rowAttr(r) : '') + '>' + c.cols.map((col, i) => {
            const tone = col.tone ? col.tone(r) : '';
            const html = col.html ? col.html(r) : esc(r[col.k]);
            return '<td class="' + (i < c.frozen ? 'ms-fz' : '') + (i === c.frozen - 1 ? ' ms-last' : '') + '" style="' + cellStyle(col, i, L, c) + (TONE[tone] || '') + '">' + html + '</td>';
        }).join('') + '</tr>').join('') || '<tr><td colspan="' + c.cols.length + '" style="text-align:center;padding:18px;color:#94a3b8;font-weight:900">' + esc(c.rows.length ? 'No rows match the filters' : (c.empty || 'Nothing to show')) + '</td></tr>';
        const n = document.getElementById('ms-n-' + id); if (n) n.textContent = vis.length + ' of ' + c.rows.length + ' row(s)';
        if (c.after) { try { c.after(); } catch (e) { console.warn('sheet after', e); } }
    }
    const topHidden = (id) => { try { return localStorage.getItem('msTop_' + id) === '1'; } catch (e) { return false; } };
    function applyTop(id) {
        const c = CFG[id]; if (!c || !c.collapse) return;
        const hide = topHidden(id);
        c.collapse.forEach(x => { const e = document.getElementById(x); if (e) e.style.display = hide ? 'none' : ''; });
        const b = document.getElementById('ms-top-' + id); if (b) b.textContent = hide ? '▾ Show top' : '▴ Hide top';
    }
    function toggleTop(id) { try { localStorage.setItem('msTop_' + id, topHidden(id) ? '0' : '1'); } catch (e) { } applyTop(id); fitAll(); }
    // the sheet reaches down to the bottom of the window (its own scroll bars; the frozen header stays in view)
    function fit(id) {
        const tb = document.getElementById('ms-b-' + id); if (!tb) return;
        const w = tb.closest('.ms-wrap'); if (!w || !w.offsetParent) return;
        w.style.maxHeight = Math.max(280, Math.floor(window.innerHeight - w.getBoundingClientRect().top - 14)) + 'px';
    }
    function fitAll() { Object.keys(CFG).forEach(fit); }
    window.addEventListener('resize', fitAll);
    function render(el, cfg) {
        if (!el) return; addCss();
        const id = cfg.id;
        cfg.frozen = cfg.frozen == null ? 1 : cfg.frozen;
        cfg.rows = (cfg.rows || []).map((r, i) => (r._n = r._n || i + 1, r));
        CFG[id] = cfg;
        const S = state(id), L = lefts(cfg);
        const hdr = cfg.cols.map((col, i) => '<th class="' + (col.noSort ? '' : 'ms-sort') + (i < cfg.frozen ? ' ms-fz' : '') + (i === cfg.frozen - 1 ? ' ms-last' : '') + '" style="' + cellStyle(col, i, L, cfg) + '"'
            + (col.noSort ? '' : ' onclick="MinervaSheet.sort(\'' + id + '\',\'' + col.k + '\')"') + '>' + esc(col.t) + (col.noSort ? '' : S.k === col.k ? (S.dir > 0 ? ' ▲' : ' ▼') : ' <span style="opacity:.35">↕</span>') + '</th>').join('');
        const flt = cfg.cols.map((col, i) => '<th class="' + (i < cfg.frozen ? 'ms-fz' : '') + (i === cfg.frozen - 1 ? ' ms-last' : '') + '" style="' + cellStyle(col, i, L, cfg) + '">'
            + (col.noSort ? '' : '<input data-msf="' + esc(col.k) + '" value="' + esc(S.f[col.k] || '') + '" placeholder="filter">') + '</th>').join('');
        el.innerHTML = '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px">' + (cfg.toolbar || '')
            + (cfg.excel ? '<button type="button" onclick="MinervaSheet.excel(\'' + id + '\')" style="font-size:10px;font-weight:900;text-transform:uppercase;background:#059669;color:#fff;border-radius:8px;padding:4px 10px">⬇️ Excel</button>' : '')
            + '<button type="button" onclick="MinervaSheet.clear(\'' + id + '\')" style="font-size:10px;font-weight:900;text-transform:uppercase;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 10px">✕ Clear filters</button>'
            + (cfg.collapse ? '<button type="button" id="ms-top-' + id + '" onclick="MinervaSheet.toggleTop(\'' + id + '\')" style="font-size:10px;font-weight:900;text-transform:uppercase;background:#eef2ff;color:#3730a3;border:1px solid #c7d2fe;border-radius:8px;padding:4px 10px" title="Fold away the title and filters above, for more room">▴ Hide top</button>' : '')
            + '<span id="ms-n-' + id + '" style="font-size:10px;font-weight:900;color:#64748b"></span></div>'
            + '<div class="ms-wrap custom-scroll" style="max-height:75vh"><table class="ms-t"><thead><tr class="ms-h">' + hdr + '</tr><tr class="ms-f">' + flt + '</tr></thead><tbody id="ms-b-' + id + '"></tbody></table></div>';
        el.querySelectorAll('input[data-msf]').forEach(inp => inp.oninput = () => { S.f[inp.dataset.msf] = inp.value; body(id); });
        body(id);
        // the filter row sits right under the header row, whatever its height
        const h = el.querySelector('tr.ms-h'); if (h) { const top = h.getBoundingClientRect().height; el.querySelectorAll('tr.ms-f th').forEach(th => { th.style.top = top + 'px'; th.style.zIndex = th.classList.contains('ms-fz') ? 5 : 3; }); }
        applyTop(id); fit(id);
        setTimeout(() => fit(id), 60);           // after a window opening finishes its layout
    }
    function sort(id, k) {
        const S = state(id);
        if (S.k === k) { if (S.dir > 0) S.dir = -1; else { S.k = null; S.dir = 1; } } else { S.k = k; S.dir = 1; }
        const c = CFG[id], el = c && document.getElementById('ms-b-' + id) && document.getElementById('ms-b-' + id).closest('.ms-wrap').parentElement;
        if (el) render(el, c);
    }
    function clear(id) {
        ST[id] = { k: null, dir: 1, f: {} };
        const c = CFG[id], tb = document.getElementById('ms-b-' + id);
        if (c && tb) render(tb.closest('.ms-wrap').parentElement, c);
    }
    function excel(id) {
        const c = CFG[id]; if (!c) return;
        if (typeof XLSX === 'undefined') return alert('Excel library not loaded. Refresh the page and try again.');
        const cols = c.cols.filter(x => !x.noSort);
        const data = [cols.map(x => x.t)].concat(visible(id).map(r => cols.map(x => r[x.k] == null ? '' : r[x.k])));
        const ws = XLSX.utils.aoa_to_sheet(data); ws['!cols'] = cols.map(x => ({ wch: Math.max(6, Math.round((x.w || 100) / 7)) }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
        XLSX.writeFile(wb, (c.excel || 'Sheet').replace(/[\\/:*?"<>|]/g, '-') + '.xlsx');
    }
    // a small window for a row's buttons (keeps the sheet narrow): html, or a node moved in and put back on close
    function popup(title, html, node) {
        const old = document.getElementById('ms-pop'); if (old && old._close) old._close();
        const m = document.createElement('div'); m.id = 'ms-pop';
        m.className = 'fixed inset-0 bg-slate-900/70 z-[450] flex items-center justify-center p-4';
        m.innerHTML = '<div class="bg-white w-full max-w-lg rounded-3xl shadow-2xl p-5 max-h-[90vh] overflow-y-auto"><div class="flex items-start justify-between gap-2 mb-3"><div class="font-black text-slate-800 text-sm uppercase">' + title + '</div><button type="button" class="ms-x w-9 h-9 rounded-full bg-slate-100 font-black shrink-0">✕</button></div><div class="ms-pop-b"></div></div>';
        const box = m.querySelector('.ms-pop-b');
        let home = null;
        if (node) { home = document.createElement('span'); home.style.display = 'none'; node.parentNode.insertBefore(home, node); box.appendChild(node); node.classList.remove('hidden'); }
        else box.innerHTML = html;
        m._close = () => { if (node && home && home.parentNode) { node.classList.add('hidden'); home.parentNode.insertBefore(node, home); home.remove(); } m.remove(); };
        m.onclick = (e) => { if (e.target === m || e.target.closest('.ms-x')) m._close(); };
        document.body.appendChild(m);
        return m;
    }
    function closePopup() { const m = document.getElementById('ms-pop'); if (m && m._close) m._close(); }
        // an old (non-sheet) view: its page top is always shown (it has no Hide top button)
    function showTop(ids) { (ids || []).forEach(x => { const e = document.getElementById(x); if (e) e.style.display = ''; }); }
    g.MinervaSheet = { render, sort, clear, excel, popup, closePopup, visible, esc, toggleTop, fitAll, showTop };
})(window);
