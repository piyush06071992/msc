// =====================================================================================
// MINERVA OMR SHEET (one A4 page) — layout + drawing
// The SAME layout() is used to draw the sheet and (later) to read scanned sheets, so the
// positions of every bubble are known exactly (all sizes in millimetres, page 210 x 297).
//
// layout({ questions: [{ q, type: 'MCQ' | 'NUM' }], numericDigits, rollDigits, mcqLabels: 'ABCD' | '1234' })
//   -> { fits, pitch, items: [{ q, type, x, y, w, h, bubbles: [{ cx, cy, r, value, col }], boxes }],
//        roll: { boxes, bubbles }, qr: { x, y, size }, markers: [...] }
// render(lay, data, fill) -> SVG string
//   data: { name, rollNo, classLabel | className + section, room, seat, date, paperCode, qrText }   (pre-printed parts)
//   fill: { answers: { q: 'A' | '25' } } to show a filled key, or null for a blank sheet
// =====================================================================================
(function (global) {
    const PAGE = { w: 210, h: 297 };
    const MARK = 6;                          // corner marker size
    const MARKERS = [[8, 8], [PAGE.w - 8 - MARK, 8], [8, PAGE.h - 8 - MARK], [PAGE.w - 8 - MARK, PAGE.h - 8 - MARK]];
    const LEFT = 16, RIGHT = PAGE.w - 16;   // usable width between the markers
    const AREA_TOP = 92, AREA_BOTTOM = 268; // question area
    const QLABEL = 7.5;                      // width of the question number

    function layoutQuestions(questions, nd, nOpt, pitch) {
        const colGap = 3;
        const mcqW = QLABEL + nOpt * pitch * 1.05;
        const numW = QLABEL + nd * pitch;
        const hasNum = questions.some(q => q.type === 'NUM'), hasMcq = questions.some(q => q.type !== 'NUM');
        const colW = Math.max(hasMcq ? mcqW : 0, hasNum ? numW : 0) + colGap;
        const nCols = Math.max(1, Math.floor((RIGHT - LEFT + colGap) / colW));
        const rows = Math.floor((AREA_TOP > 0 ? AREA_BOTTOM - AREA_TOP : 0) / pitch);
        const numUnits = 12;                 // write row + 10 digit rows + a little space
        const r = pitch * 0.36;
        let col = 0, row = 0;
        const items = [];
        for (const qq of questions) {
            const need = qq.type === 'NUM' ? numUnits : 1;
            if (row + need > rows) { col++; row = 0; }
            if (col >= nCols) return { fits: false };
            const x = LEFT + col * colW, y = AREA_TOP + row * pitch;
            const it = { q: qq.q, type: qq.type === 'NUM' ? 'NUM' : 'MCQ', x, y, bubbles: [], boxes: [] };
            if (it.type === 'MCQ') {
                for (let k = 0; k < nOpt; k++) it.bubbles.push({ cx: x + QLABEL + pitch * 1.05 * k + pitch / 2, cy: y + pitch / 2, r, k });
                it.w = mcqW; it.h = pitch;
            } else {
                for (let d = 0; d < nd; d++) {
                    it.boxes.push({ x: x + QLABEL + d * pitch + 0.25, y: y + 0.2, w: pitch - 0.5, h: pitch * 1.1, col: d });
                    for (let v = 0; v <= 9; v++) it.bubbles.push({ cx: x + QLABEL + d * pitch + pitch / 2, cy: y + pitch * 1.25 + pitch * v + pitch / 2, r, col: d, value: String(v) });
                }
                it.w = numW; it.h = pitch * 11.3;
            }
            items.push(it);
            row += need;
        }
        return { fits: true, items, cols: nCols, colW };
    }

    function layout(opts) {
        const o = opts || {};
        const questions = (o.questions || []).slice().sort((a, b) => a.q - b.q);
        const nd = Math.max(1, Math.min(8, parseInt(o.numericDigits, 10) || 3));
        const rd = Math.max(1, Math.min(14, parseInt(o.rollDigits, 10) || 10));
        const labels = (o.mcqLabels === '1234') ? ['1', '2', '3', '4'] : ['A', 'B', 'C', 'D'];
        let qs = null, pitch = 0;
        for (const p of [4.6, 4.3, 4.0, 3.8]) { qs = layoutQuestions(questions, nd, labels.length, p); pitch = p; if (qs.fits) break; }
        // roll number: written boxes + 0-9 bubbles per digit
        const rp = 4.2, rx = 100, ry = 30, rr = rp * 0.36;
        const roll = { boxes: [], bubbles: [], x: rx, y: ry, digits: rd, pitch: rp };
        for (let d = 0; d < rd; d++) {
            roll.boxes.push({ x: rx + d * rp + 0.2, y: ry, w: rp - 0.4, h: rp * 1.1 });
            for (let v = 0; v <= 9; v++) roll.bubbles.push({ cx: rx + d * rp + rp / 2, cy: ry + rp * 1.3 + v * rp + rp / 2, r: rr, col: d, value: String(v) });
        }
        const qrSize = 28;
        const qr = { x: RIGHT - qrSize, y: 27, size: qrSize };
        const lay = { version: 2, page: PAGE, fits: !!qs.fits, pitch, numericDigits: nd, labels, roll, qr, markers: MARKERS.map(([x, y]) => ({ x, y, size: MARK })), items: qs.fits ? qs.items : [] };
        if (!qs.fits) lay.reason = `${questions.length} questions do not fit on one A4 sheet with ${nd}-digit numeric grids`;
        if (rx + rd * rp > qr.x - 3) { lay.fits = false; lay.reason = `Roll number of ${rd} digits does not fit in the header`; }
        return lay;
    }

    const esc = (v) => String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const f = (n) => Math.round(n * 100) / 100;

    function qrSvg(text, x, y, size) {
        if (!text || typeof global.qrcode !== 'function') {
            return `<rect x="${f(x)}" y="${f(y)}" width="${size}" height="${size}" fill="none" stroke="#999" stroke-width="0.3" stroke-dasharray="1 1"/><text x="${f(x + size / 2)}" y="${f(y + size / 2)}" font-size="2.4" text-anchor="middle" fill="#999">QR</text>`;
        }
        const qr = global.qrcode(0, 'M'); qr.addData(String(text)); qr.make();
        const n = qr.getModuleCount(), cell = size / n;
        let d = '';
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${f(x + c * cell)} ${f(y + r * cell)}h${f(cell)}v${f(cell)}h${f(-cell)}z`;
        return `<path d="${d}" fill="#000"/>`;
    }

    function render(lay, data, fill) {
        const d = data || {}, answers = (fill && fill.answers) || {};
        const out = [];
        out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297" width="210mm" height="297mm" font-family="Arial, Helvetica, sans-serif" style="background:#fff">`);
        out.push(`<rect x="0" y="0" width="210" height="297" fill="#fff"/>`);
        lay.markers.forEach(m => out.push(`<rect x="${m.x}" y="${m.y}" width="${m.size}" height="${m.size}" fill="#000"/>`));
        // pre-printed strips (top and bottom), as on the current sheets
        // pre-printed details: half on the top strip, half on the bottom strip
        const strip = (y, parts) => {
            out.push(`<rect x="${LEFT}" y="${y}" width="${RIGHT - LEFT}" height="8" fill="#f3f4f6" stroke="#111" stroke-width="0.25"/>`);
            let x = LEFT + 2;
            parts.forEach(([k, v, wdt], i) => {
                const txt = String(v || ''), room = wdt - (i === parts.length - 1 ? 4 : 2);
                const squeeze = txt.length * 2.9 * 0.58 > room ? ` textLength="${room}" lengthAdjust="spacingAndGlyphs"` : '';   // long values are narrowed to fit their box
                out.push(`<text x="${f(x)}" y="${y + 3}" font-size="1.9" fill="#555" font-weight="bold">${k}</text><text x="${f(x)}" y="${y + 6.6}" font-size="2.9" font-weight="bold" fill="#000"${squeeze}>${esc(txt)}</text>`);
                x += wdt;
            });
        };
        const classText = d.classLabel || [d.className, d.section].filter(Boolean).join(' - ');
        strip(9, [['NAME', d.name, 92], ['ROLL', d.rollNo, 40], ['CLASS', classText, 46]]);
        strip(272, [['ROOM', d.room, 52], ['SEAT', d.seat, 30], ['DATE', d.date, 30], ['PAPER', d.paperCode, 66]]);
        // header: written fields
        const field = (label, x, y, w, h) => { out.push(`<text x="${x}" y="${y - 0.8}" font-size="2.1" font-weight="bold" fill="#333">${label}</text><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#111" stroke-width="0.25"/>`); };
        field("STUDENT'S NAME", LEFT, 24, 80, 7);
        field('CLASS', LEFT, 37, 24, 7); field('SECTION', LEFT + 28, 37, 24, 7);
        out.push(`<text x="${LEFT + 56}" y="36.2" font-size="2.1" font-weight="bold" fill="#333">DATE</text>`);
        for (let i = 0; i < 8; i++) { const bx = LEFT + 56 + i * 3.1 + (i >= 2 ? 1 : 0) + (i >= 4 ? 1 : 0); out.push(`<rect x="${f(bx)}" y="37" width="2.8" height="7" fill="none" stroke="#111" stroke-width="0.25"/>`); }
        out.push(`<text x="${LEFT + 56}" y="46.5" font-size="1.6" fill="#777">D D  M M  Y Y Y Y</text>`);
        field("STUDENT'S SIGNATURE", LEFT, 52, 80, 9);
        field("INVIGILATOR'S SIGNATURE", LEFT, 66, 80, 9);
        // roll number
        const R = lay.roll;
        out.push(`<text x="${R.x}" y="${R.y - 1.5}" font-size="2.1" font-weight="bold" fill="#333">ROLL NUMBER (write and fill)</text>`);
        R.boxes.forEach(b => out.push(`<rect x="${f(b.x)}" y="${f(b.y)}" width="${f(b.w)}" height="${f(b.h)}" fill="none" stroke="#111" stroke-width="0.25"/>`));
        R.bubbles.forEach(b => out.push(`<circle cx="${f(b.cx)}" cy="${f(b.cy)}" r="${f(b.r)}" fill="#fff" stroke="#c0182f" stroke-width="0.2"/><text x="${f(b.cx)}" y="${f(b.cy + b.r * 0.42)}" font-size="${f(b.r * 1.15)}" text-anchor="middle" fill="#c0182f">${b.value}</text>`));
        // QR + code
        out.push(qrSvg(d.qrText, lay.qr.x, lay.qr.y, lay.qr.size));
        out.push(`<text x="${f(lay.qr.x + lay.qr.size / 2)}" y="${f(lay.qr.y + lay.qr.size + 3.2)}" font-size="2" text-anchor="middle" fill="#333">${esc(d.paperCode || '')}</text>`);
        // instructions
        out.push(`<text x="${LEFT}" y="85.5" font-size="2.2" fill="#c0182f" font-weight="bold">Use a dark pen or pencil. Fill each circle completely. MCQ: fill one circle. Numeric: write the number in the boxes and fill one digit in each column.</text>`);
        out.push(`<line x1="${LEFT}" y1="88" x2="${RIGHT}" y2="88" stroke="#111" stroke-width="0.3"/>`);
        // questions
        const ink = '#c0182f';
        lay.items.forEach(it => {
            const ans = answers[it.q] !== undefined ? String(answers[it.q]).trim().toUpperCase() : '';
            out.push(`<text x="${f(it.x)}" y="${f(it.y + lay.pitch * 0.68)}" font-size="${f(lay.pitch * 0.62)}" font-weight="bold" fill="#000">${it.q}</text>`);
            if (it.type === 'MCQ') {
                it.bubbles.forEach(b => {
                    const lab = lay.labels[b.k];
                    const on = ans !== '' && ans === lab;
                    out.push(`<circle cx="${f(b.cx)}" cy="${f(b.cy)}" r="${f(b.r)}" fill="${on ? '#000' : '#fff'}" stroke="${ink}" stroke-width="0.2"/>`);
                    if (!on) out.push(`<text x="${f(b.cx)}" y="${f(b.cy + b.r * 0.42)}" font-size="${f(b.r * 1.15)}" text-anchor="middle" fill="${ink}">${lab}</text>`);
                });
            } else {
                const nd = lay.numericDigits;
                const digits = /^\d+$/.test(ans) ? ans.padStart(nd, ' ').slice(-nd) : '';
                it.boxes.forEach(b => {
                    out.push(`<rect x="${f(b.x)}" y="${f(b.y)}" width="${f(b.w)}" height="${f(b.h)}" fill="none" stroke="#111" stroke-width="0.25"/>`);
                    const ch = digits[b.col];
                    if (ch && ch !== ' ') out.push(`<text x="${f(b.x + b.w / 2)}" y="${f(b.y + b.h * 0.78)}" font-size="${f(b.h * 0.8)}" text-anchor="middle" font-weight="bold" fill="#000">${ch}</text>`);
                });
                it.bubbles.forEach(b => {
                    const on = digits !== '' && digits[b.col] === b.value;
                    out.push(`<circle cx="${f(b.cx)}" cy="${f(b.cy)}" r="${f(b.r)}" fill="${on ? '#000' : '#fff'}" stroke="${ink}" stroke-width="0.2"/>`);
                    if (!on) out.push(`<text x="${f(b.cx)}" y="${f(b.cy + b.r * 0.42)}" font-size="${f(b.r * 1.15)}" text-anchor="middle" fill="${ink}">${b.value}</text>`);
                });
            }
        });
        if (!lay.fits) out.push(`<text x="105" y="180" font-size="5" text-anchor="middle" fill="#c0182f" font-weight="bold">${esc(lay.reason || 'Does not fit')}</text>`);
        out.push(`</svg>`);
        return out.join('');
    }

    global.MinervaOMR = { layout, render, PAGE, VERSION: 2 };
})(typeof window !== 'undefined' ? window : globalThis);
