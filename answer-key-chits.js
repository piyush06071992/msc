// answer-key-chits.js — answer key chits of ONE paper (Exam Manager → Manage Uploads → 🔑 Chits).
//
// Every chit of a paper is the same: the paper code on one line and the key of EVERY series of the paper,
// from the paper group's saved keys (exam_answer_keys/{pgId}, {pgId}__S{B|C|D}: the same keys OMR checking uses),
// so any student can take any chit. A4 landscape cut into 4 (A6); a key too big for A6 is printed A5 (2 per A4).
//   several series: a table  Q · S-A · S-B · S-C · S-D  (letter, "AC" for more than one correct, or the number)
//   one series:     a grid like the OMR (A B C D boxes, the right one(s) filled; "= value" for numbers)
// MinervaAKChits.pdf(PDFLib, { code, series: [{ L, answers, omr }], copies }) -> { bytes, perSheet, sheets, size, fontPt }
(function (g) {
    const MM = 72 / 25.4;
    const SHEETS = [{ W: 841.89, H: 595.28, nx: 2, ny: 2, size: 'A6' }, { W: 595.28, H: 841.89, nx: 1, ny: 2, size: 'A5' }];
    const PAD = 3 * MM, HEAD = 6.5 * MM;
    const safe = (s) => String(s == null ? '' : s).replace(/[−–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');

    // { qNum: answer } from a key's answers (flat { "1": "A" } or by subject { PHYSICS: { "1": "A" } })
    function qMap(answers) {
        const m = new Map(), first = Object.keys(answers || {})[0];
        if (!first) return m;
        if (isNaN(parseInt(first))) Object.keys(answers).forEach(sub => Object.keys(answers[sub] || {}).forEach(q => { const n = parseInt(q); if (!isNaN(n)) m.set(n, answers[sub][q]); }));
        else Object.keys(answers).forEach(q => { const n = parseInt(q); if (!isNaN(n)) m.set(n, answers[q]); });
        return m;
    }
    const isLetters = (a) => /^[A-D](\s*[,&/ ]?\s*[A-D])*$/i.test(a);
    const textOnlyOf = (omr) => { const num = new Set(((omr && omr.numericQuestions) || []).map(Number)), t = (omr && omr.types) || {};
        return (q) => num.has(q) || ['INT', 'DEC', 'MATRIX'].includes(t[q] && t[q].t); };

    // the questions of the chit: [{ q, a: [answer per series] }] and, for one series, the boxes to fill
    function rowsOf(series) {
        const maps = series.map(s => qMap(s.answers)), txt = series.map(s => textOnlyOf(s.omr));
        const nums = [...new Set(maps.flatMap(m => [...m.keys()]))].sort((a, b) => a - b);
        return nums.map(q => ({ q, a: maps.map((m, i) => {
            if (!m.has(q)) return { t: '—' };
            const v = safe(m.get(q)).trim();
            if (!txt[i](q) && isLetters(v)) { const L = v.toUpperCase().replace(/[^A-D]/g, ''); return { t: L, boxes: new Set(L.split('')) }; }
            return { t: v };
        }) }));
    }

    // biggest table that fits one chit (cw × ch points)
    function planTable(font, cw, ch, rows, nSer) {
        const qW = Math.max(4.6 * MM, font.widthOfTextAtSize(String(rows[rows.length - 1].q), 6) + 1.2 * MM);
        const wide = Math.max(0, ...rows.flatMap(r => r.a.map(x => font.widthOfTextAtSize(x.t, 6))));
        let best = null;
        for (let cols = 2; cols <= 9; cols++) {
            const perCol = Math.ceil(rows.length / cols), colW = (cw - 2 * PAD) / cols, cellW = (colW - qW - 1 * MM) / nSer;
            const row = Math.min(4.2 * MM, (ch - 2 * PAD - HEAD - 3 * MM) / perCol);
            if (row < 2.9 * MM || cellW < Math.max(4.4 * MM, wide + 1)) continue;
            if (!best || row > best.row + 0.01) best = { cols, perCol, colW, row, qW, cellW };
        }
        return best;
    }
    // biggest grid (one series) that fits
    function planGrid(font, cw, ch, rows) {
        const numW = font.widthOfTextAtSize(String(rows[rows.length - 1].q), 6) + 1.2 * MM;
        let best = null;
        for (let cols = 3; cols <= 9; cols++) {
            const perCol = Math.ceil(rows.length / cols), colW = (cw - 2 * PAD) / cols;
            const row = Math.min(4.2 * MM, (ch - 2 * PAD - HEAD - 3 * MM) / perCol);
            if (row < 2.8 * MM) continue;
            const box = row * 0.86, gapB = Math.max(0.45 * MM, row * 0.15);
            if (numW + 4 * box + 3 * gapB + 1 * MM > colW) continue;
            if (!best || row > best.row + 0.01) best = { cols, perCol, colW, row, box, gapB, numW };
        }
        return best;
    }

    async function pdf(PDFLib, o) {
        const { PDFDocument, StandardFonts, rgb } = PDFLib;
        const doc = await PDFDocument.create(), R = await doc.embedFont(StandardFonts.Helvetica), B = await doc.embedFont(StandardFonts.HelveticaBold);
        const series = (o.series || []).filter(s => s && s.answers && Object.keys(s.answers).length);
        if (!series.length) throw new Error('No answer key is saved for this paper.');
        const rows = rowsOf(series), table = series.length > 1;
        if (!rows.length) throw new Error('The answer key has no questions.');
        let sheet = null, P = null;
        for (const sh of SHEETS) { const cw = sh.W / sh.nx, ch = sh.H / sh.ny; P = table ? planTable(R, cw, ch, rows, series.length) : planGrid(R, cw, ch, rows); if (P) { sheet = sh; break; } }
        if (!sheet) throw new Error('This answer key is too long for half an A4 page.');
        const per = sheet.nx * sheet.ny, cw = sheet.W / sheet.nx, ch = sheet.H / sheet.ny, copies = Math.max(1, o.copies | 0);
        const head = safe(o.code) + (table ? '  ·  ALL SERIES' : series[0].L && series[0].L !== 'A' ? '  ·  SERIES ' + series[0].L : '');
        const fitHead = (t, w) => { let size = 8.5; while (size > 6 && B.widthOfTextAtSize(t, size) > w) size -= 0.25; while (t.length > 1 && B.widthOfTextAtSize(t, size) > w) t = t.slice(0, -2) + '…'; return { t, size }; };
        const fs = table ? Math.min(8, P.row / MM * 2.25) : 0;
        let page = null;
        for (let i = 0; i < copies; i++) {
            if (i % per === 0) {
                page = doc.addPage([sheet.W, sheet.H]);
                for (let k = 1; k < sheet.nx; k++) page.drawLine({ start: { x: k * cw, y: 0 }, end: { x: k * cw, y: sheet.H }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6), dashArray: [4, 3] });
                for (let k = 1; k < sheet.ny; k++) page.drawLine({ start: { x: 0, y: k * ch }, end: { x: sheet.W, y: k * ch }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6), dashArray: [4, 3] });
            }
            const n = i % per, ox = (n % sheet.nx) * cw + PAD, oy = sheet.H - Math.floor(n / sheet.nx) * ch - PAD;
            const h = fitHead(head, cw - 2 * PAD);
            page.drawText(h.t, { x: ox, y: oy - 3.2 * MM, font: B, size: h.size, color: rgb(0.05, 0.05, 0.2) });
            page.drawLine({ start: { x: ox, y: oy - 4.6 * MM }, end: { x: ox + cw - 2 * PAD, y: oy - 4.6 * MM }, thickness: 0.5, color: rgb(0.75, 0.75, 0.75) });
            for (let col = 0; col < P.cols; col++) {
                const x0 = ox + col * P.colW, yh = oy - HEAD - 3 * MM;
                if (table) {
                    page.drawText('Q', { x: x0 + 1, y: yh + 0.8 * MM, font: B, size: 6.5 });
                    series.forEach((s, j) => { const t = 'S-' + s.L; page.drawText(t, { x: x0 + P.qW + j * P.cellW + (P.cellW - B.widthOfTextAtSize(t, 5.5)) / 2, y: yh + 0.8 * MM, font: B, size: 5.5, color: rgb(0.1, 0.2, 0.6) }); });
                } else {
                    const bx = x0 + P.numW, fsL = Math.min(6.5, P.row / MM * 1.75);
                    'ABCD'.split('').forEach((L, j) => page.drawText(L, { x: bx + j * (P.box + P.gapB) + (P.box - B.widthOfTextAtSize(L, fsL)) / 2, y: yh + 0.6 * MM, font: B, size: fsL }));
                }
                for (let r = 0; r < P.perCol; r++) {
                    const row = rows[col * P.perCol + r]; if (!row) break;
                    const y = yh - (r + 1) * P.row;
                    if (table) {
                        if (r % 2 === 0) page.drawRectangle({ x: x0, y, width: P.qW + series.length * P.cellW, height: P.row, color: rgb(0.93, 0.93, 0.93) });
                        page.drawText(String(row.q), { x: x0 + 1, y: y + (P.row - fs * 0.7) / 2, font: R, size: fs * 0.9, color: rgb(0.25, 0.25, 0.25) });
                        row.a.forEach((x, j) => { let sz = fs; while (sz > 4.5 && B.widthOfTextAtSize(x.t, sz) > P.cellW - 1) sz -= 0.25;     // shrink a long answer, never cut it
                            page.drawText(x.t, { x: x0 + P.qW + j * P.cellW + (P.cellW - B.widthOfTextAtSize(x.t, sz)) / 2, y: y + (P.row - sz * 0.7) / 2, font: B, size: sz }); });
                    } else {
                        const fsNum = Math.min(7, P.row / MM * 1.9), bx = x0 + P.numW, x = row.a[0];
                        page.drawText(String(row.q), { x: x0, y: y + (P.row - fsNum * 0.7) / 2, font: R, size: fsNum, color: rgb(0.2, 0.2, 0.2) });
                        if (!x.boxes) {
                            const room = P.colW - P.numW - 1 * MM, t = '= ' + x.t; let sz = Math.min(7.5, fsNum + 0.5);
                            while (sz > 4.5 && B.widthOfTextAtSize(t, sz) > room) sz -= 0.25;
                            page.drawText(t, { x: bx, y: y + (P.row - sz * 0.7) / 2, font: B, size: sz });
                        } else 'ABCD'.split('').forEach((L, j) => page.drawRectangle({ x: bx + j * (P.box + P.gapB), y: y + (P.row - P.box) / 2, width: P.box, height: P.box,
                            borderColor: rgb(0, 0, 0), borderWidth: 0.45, ...(x.boxes.has(L) ? { color: rgb(0, 0, 0) } : {}) }));
                    }
                }
            }
        }
        if (g.MinervaPrintGuide && g.MinervaPrintGuide.setPrefs) g.MinervaPrintGuide.setPrefs(doc, { duplex: false });
        return { bytes: await doc.save(), perSheet: per, sheets: Math.ceil(copies / per), size: sheet.size, fontPt: table ? +fs.toFixed(1) : +(P.row / MM * 1.9).toFixed(1), table };
    }
    g.MinervaAKChits = { pdf, rowsOf, VERSION: 1 };
})(typeof window !== 'undefined' ? window : globalThis);
