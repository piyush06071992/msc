// syllabus-view.js — read-only syllabus of a paper (single or clubbed), for the admin and HOD mapping views.
// Each section's teacher sets the syllabus of their own section; this only shows it.
// SyllabusView.open({ title, sub, items: [{ subject, label, text }] })
//   Sections of the same subject with the same syllabus are shown once, together.
(function () {
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const norm = (t) => String(t || '').toUpperCase().split(/[\n,;|•]+/).map(x => x.replace(/[^A-Z0-9]+/g, ' ').trim()).filter(Boolean).sort().join('|');

    function modal() {
        let m = document.getElementById('sv-modal');
        if (m) return m;
        m = document.createElement('div');
        m.id = 'sv-modal';
        m.style.cssText = 'position:fixed;inset:0;z-index:400;background:rgba(15,23,42,.75);display:none;align-items:center;justify-content:center;padding:16px';
        m.innerHTML = `<div style="background:#fff;border-radius:24px;width:100%;max-width:720px;max-height:90vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 25px 50px -12px rgba(0,0,0,.4)">
            <div style="background:#0f766e;color:#fff;padding:16px 20px;display:flex;gap:12px;align-items:flex-start;justify-content:space-between">
                <div style="min-width:0"><div id="sv-title" style="font-size:14px;font-weight:900;text-transform:uppercase;letter-spacing:.08em"></div>
                <div id="sv-sub" style="font-size:10px;font-weight:700;opacity:.85;text-transform:uppercase;letter-spacing:.08em;margin-top:4px;word-break:break-all"></div></div>
                <button type="button" id="sv-x" style="width:36px;height:36px;border-radius:999px;background:rgba(255,255,255,.15);color:#fff;font-weight:900;border:0;cursor:pointer;flex-shrink:0">✕</button>
            </div>
            <div id="sv-body" style="padding:16px 20px;overflow-y:auto"></div>
        </div>`;
        document.body.appendChild(m);
        const close = () => { m.style.display = 'none'; };
        m.addEventListener('click', (e) => { if (e.target === m) close(); });
        m.querySelector('#sv-x').onclick = close;
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && m.style.display !== 'none') close(); });
        return m;
    }

    function open(o) {
        const m = modal();
        m.querySelector('#sv-title').textContent = o.title || '📖 Syllabus';
        m.querySelector('#sv-sub').textContent = o.sub || '';
        const bySubject = new Map();
        (o.items || []).forEach(it => { const s = String(it.subject || '').toUpperCase(); if (!bySubject.has(s)) bySubject.set(s, []); bySubject.get(s).push(it); });
        let html = '';
        bySubject.forEach((items, subject) => {
            const groups = new Map();      // same syllabus → one block
            items.forEach(it => { const k = norm(it.text); if (!groups.has(k)) groups.set(k, { text: it.text, labels: [] }); groups.get(k).labels.push(it.label + (k && it.by ? ' · ✍ ' + it.by : '')); });   // who filled it, per section
            const set = [...groups.entries()].filter(([k]) => k), unset = groups.get('');
            const differs = set.length > 1;
            html += `<div style="margin-bottom:16px">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:8px">
                    <span style="font-size:13px;font-weight:900;color:#0f172a;text-transform:uppercase">${esc(subject)}</span>
                    <span style="font-size:10px;font-weight:800;color:#64748b;text-transform:uppercase">${items.length} section${items.length === 1 ? '' : 's'}</span>
                    ${differs ? '<span style="font-size:10px;font-weight:900;color:#b45309;background:#fef3c7;border:1px solid #fde68a;border-radius:8px;padding:2px 8px;text-transform:uppercase">⚠ Different syllabus in this paper</span>'
                        : (set.length === 1 && items.length > 1 && !unset ? '<span style="font-size:10px;font-weight:900;color:#047857;background:#d1fae5;border:1px solid #a7f3d0;border-radius:8px;padding:2px 8px;text-transform:uppercase">✓ Same for all</span>' : '')}
                </div>`;
            set.forEach(([, g]) => {
                html += `<div style="border:1px solid #e2e8f0;border-radius:14px;padding:12px;margin-bottom:8px;background:#f8fafc">
                    <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px">${g.labels.map(l => `<span style="font-size:10px;font-weight:800;background:#eef2ff;color:#3730a3;border:1px solid #e0e7ff;border-radius:999px;padding:1px 8px">${esc(l)}</span>`).join('')}</div>
                    <div style="white-space:pre-wrap;font-size:13px;font-weight:600;color:#1e293b;line-height:1.5">${esc(String(g.text).trim())}</div>
                </div>`;
            });
            if (unset) html += `<div style="border:1px dashed #fda4af;border-radius:14px;padding:10px 12px;background:#fff1f2">
                    <div style="font-size:10px;font-weight:900;color:#be123c;text-transform:uppercase;margin-bottom:6px">${esc(o.unsetTitle || '⏳ Syllabus not set yet')}</div>${o.unsetHint ? `<div style="font-size:11px;font-weight:700;color:#9f1239;margin-bottom:6px">${esc(o.unsetHint)}</div>` : ''}
                    <div style="display:flex;flex-wrap:wrap;gap:4px">${unset.labels.map(l => `<span style="font-size:10px;font-weight:800;background:#fff;color:#9f1239;border:1px solid #fecdd3;border-radius:999px;padding:1px 8px">${esc(l)}</span>`).join('')}</div>
                </div>`;
            html += '</div>';
        });
        m.querySelector('#sv-body').innerHTML = html || '<p style="font-size:12px;font-weight:700;color:#94a3b8;text-align:center;padding:24px">No sections.</p>';
        m.style.display = 'flex';
    }

    window.SyllabusView = { open };
})();
