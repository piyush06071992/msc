// print-guide.js — the right printer settings for every print file, so nobody has to remember them.
//   MinervaPrintGuide.setPrefs(pdfDoc, { duplex })  store the settings INSIDE a pdf-lib PDF
//        (Adobe Acrobat Reader fills its print window with them: both sides / one side, actual size,
//         tray chosen by page size)
//   MinervaPrintGuide.show(kind, info)              show a small box with the settings for this file
//        kind: 'qp' (question papers, info.paperSizes = { a3, a4 }), 'omr', 'ak' (answer key chits), 'att' (attendance)
(function (g) {
    function setPrefs(pdfDoc, o) {
        try {
            const L = g.PDFLib, vp = pdfDoc.catalog.getOrCreateViewerPreferences();
            vp.setPrintScaling(L.PrintScaling.None);
            vp.setDuplex(o && o.duplex ? L.Duplex.DuplexFlipLongEdge : L.Duplex.Simplex);
            vp.setPickTrayByPDFSize(true);
        } catch (e) { console.warn('print settings', e); }
    }

    function steps(kind, info) {
        const sz = (info && info.paperSizes) || {};
        if (kind === 'omr') return { title: 'OMR sheets', rows: [['Paper', 'A4'], ['Orientation', 'Portrait'], ['Sides', 'One side only'], ['Size', 'Actual size / 100% (never "Fit")']], note: 'The bubbles must keep their exact size, or the scanner cannot read them.' };
        if (kind === 'att') return { title: 'Attendance sheet', rows: [['Paper', 'A4'], ['Orientation', 'Portrait'], ['Sides', 'Both sides, flip on long edge'], ['Size', 'Actual size / 100%']] };
        if (kind === 'ak') return { title: 'Answer key chits', rows: [['Paper', 'A4'], ['Orientation', 'As in the file (landscape: 4 chits per sheet)'], ['Sides', 'One side only (they are cut along the dashed lines)'], ['Size', 'Actual size / 100%']] };
        if (kind === 'room') return {
            title: 'Room print: everything in one file', mixed: sz.a3 > 0 && sz.a4 > 0,
            rows: [['Paper', sz.a3 > 0 && sz.a4 > 0 ? 'Choose paper source by PDF page size (A4 tray + A3 tray, tray = Auto)' : (sz.a3 > 0 ? 'A3' : 'A4')], ['Orientation', 'Auto portrait / landscape'], ['Sides', 'Both sides, flip on long edge'], ['Size', 'Actual size / 100%']],
            note: [`${sz.a4 || 0} A4 page(s)${sz.a3 ? ` and ${sz.a3} A3 page(s)` : ''}. OMR sheets and answer key chits have an EMPTY back page on purpose, so the whole file is one both-sides print.`].concat((info && info.notes) || []).join(' ')
        };
        const a3 = sz.a3 > 0, a4 = sz.a4 > 0;
        if (a3 && a4) return {
            title: 'Question papers: A3 booklets + A4 papers (mixed)', mixed: true,
            rows: [['Paper', 'Choose paper source by PDF page size (A4 tray + A3 tray, tray = Auto)'], ['Orientation', 'Auto portrait / landscape'], ['Sides', 'Both sides, flip on long edge'], ['Size', 'Actual size / 100%']],
            note: `${sz.a3} A3 sheet side(s) and ${sz.a4} A4 page(s), in seat order. Print from Adobe Acrobat Reader: Chrome / Edge cannot switch trays inside one print.`
        };
        if (a3) return { title: 'Question papers: A3 booklets', rows: [['Paper', 'A3'], ['Orientation', 'Landscape'], ['Sides', 'Both sides, flip on long edge'], ['Size', 'Actual size / 100%']] };
        return { title: 'Question papers: A4', rows: [['Paper', 'A4'], ['Orientation', 'Portrait'], ['Sides', 'Both sides, flip on long edge'], ['Size', 'Actual size / 100%']] };
    }

    function show(kind, info) {
        const s = steps(kind, info);
        const old = document.getElementById('minerva-print-guide'); if (old) old.remove();
        const box = document.createElement('div');
        box.id = 'minerva-print-guide';
        box.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:100002;max-width:420px;width:calc(100% - 32px);background:#fff;color:#0f172a;border:2px solid ' + (s.mixed ? '#f59e0b' : '#4f46e5') + ';border-radius:16px;box-shadow:0 20px 50px rgba(0,0,0,.25);font:13px/1.45 system-ui,sans-serif;padding:16px';
        const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                <div><div style="font-size:10px;font-weight:900;letter-spacing:.12em;color:#64748b;text-transform:uppercase">🖨️ Print settings for this file</div>
                <div style="font-weight:900;font-size:15px;margin-top:2px">${esc(s.title)}</div></div>
                <button type="button" aria-label="Close" style="border:0;background:#f1f5f9;border-radius:8px;width:28px;height:28px;font-weight:900;cursor:pointer">✕</button>
            </div>
            <table style="width:100%;border-collapse:collapse;margin-top:10px">${s.rows.map(r => `<tr><td style="padding:5px 8px 5px 0;font-weight:800;color:#475569;white-space:nowrap;vertical-align:top">${esc(r[0])}</td><td style="padding:5px 0;font-weight:700">${esc(r[1])}</td></tr>`).join('')}</table>
            ${s.note ? `<div style="margin-top:8px;padding:8px 10px;border-radius:10px;background:${s.mixed ? '#fffbeb' : '#f8fafc'};font-weight:600;color:#334155">${esc(s.note)}</div>` : ''}
            <div style="margin-top:8px;font-size:11px;color:#64748b;font-weight:600">These settings are saved inside the PDF: download it (⬇) and open it in Adobe Acrobat Reader, they are filled in by themselves. In Chrome / Edge, choose them by hand.</div>`;
        box.querySelector('button').onclick = () => box.remove();
        document.body.appendChild(box);
    }

    g.MinervaPrintGuide = { setPrefs, show, steps };
})(window);
