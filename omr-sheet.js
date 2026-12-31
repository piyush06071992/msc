// =====================================================================================
// MINERVA OMR SHEET (one A4 page) — layout + drawing
// The SAME layout() is used to draw the sheet and (later) to read scanned sheets, so the
// positions of every bubble are known exactly (all sizes in millimetres, page 210 x 297).
//
// layout({ questions: [{ q, type: 'MCQ' | 'NUM' }], numericDigits, rollDigits, mcqLabels: 'ABCD' | '1234' })
//   -> { fits, pitch, items: [{ q, type, x, y, w, h, bubbles: [{ cx, cy, r, value, col }], boxes }],
//        roll: { boxes, bubbles }, qr: { x, y, size }, markers: [...] }
// render(lay, data, fill) -> SVG string
//   data: { name, rollNo, className, section, classLabel, room "Lh1 [08:50 - 12:00]", seat, date, dateISO, paperCode, qrText, branchName }
//         printed by copy: { blank: true, paperType 'NORMAL' | 'OPTIONAL (PE)', copy '3 / 10' } (no name / roll / seat / QR)
// toPdf(sheets [{layout,data,fill?}], onProgress) -> PDF bytes (fixed part drawn once per paper, so files stay small;
//   a sheet with fill (the key drawn in) has its own fixed part)
//   fill: { answers: { q: 'A' | '25' } } to show a filled key, or null for a blank sheet
// =====================================================================================
(function (global) {
    const PAGE = { w: 210, h: 297 };
    const MARK = 6;                          // corner marker size
    const MARKERS = [[8, 8], [PAGE.w - 8 - MARK, 8], [8, PAGE.h - 8 - MARK], [PAGE.w - 8 - MARK, PAGE.h - 8 - MARK]];
    const LEFT = 16, RIGHT = PAGE.w - 16;   // usable width between the markers
    const QLABEL = 7.5;                      // width of the question number
    // Sheet geometry by version. v2 = sheets printed until Nov 2026 (kept so they can still be read);
    // v3 = one top strip, compact header, taller answer area, bigger bubbles, short QR.
    const GEO = {
        2: { areaTop: 92, areaBottom: 268, pitches: [4.6, 4.3, 4.0, 3.8], rr: 0.36, roll: { x: 100, y: 30, p: 4.2 }, qr: { y: 27, size: 28 } },
        3: { areaTop: 76, areaBottom: 280, pitches: [5.2, 4.9, 4.6, 4.3, 4.0, 3.8], rr: 0.38, roll: { x: 100, y: 24, p: 3.9 }, qr: { y: 22, size: 25 } }
    };
    const CURRENT = 3;
    const SERIES_X = 143;                    // left edge of the series box (a roll grid of up to 10 digits ends at 139)

    // pattern question types (Exam Patterns): only when a question asks for them. A sheet without them is laid out
    // exactly as before (layoutQuestions below), so every sheet printed or read earlier stays the same.
    //   { q, type: 'MCQ', multi: true }                        one or more correct: the same 4 bubbles, every right one filled
    //   { q, type: 'NUM', digits, decimals, neg }              own number of digit columns; a printed decimal point before the
    //                                                          last `decimals` columns; neg: a sign column with one "−" bubble
    //   { q, type: 'MATRIX', rows, cols }                      rows A B C D … × columns P Q R S T …, any number per row
    const MATRIX_COLS = 'PQRSTUVW', MATRIX_ROWS = 'ABCDEF';
    const isPatternQ = (qq) => !!(qq && (qq.multi || qq.type === 'MATRIX' || (qq.type === 'NUM' && (qq.digits || qq.decimals || qq.neg))));
    // varW (only tried when no sheet with equal columns fits): each column as wide as its own widest question, so a
    // few wide answers (many digit boxes, a − sign) do not widen every column. Sheets that fit with equal columns are
    // laid out exactly as before.
    function layoutPattern(questions, nd, nOpt, pitch, G, varW) {
        const colGap = 3, r = pitch * G.rr, numUnits = 12;
        const ndOf = (qq) => Math.max(1, Math.min(8, parseInt(qq.digits, 10) || nd));
        const widthOf = (qq) => qq.type === 'MATRIX' ? QLABEL + 3 + (qq.cols || 5) * pitch * 1.05
            : qq.type === 'NUM' ? QLABEL + (ndOf(qq) + (qq.neg ? 1 : 0)) * pitch : QLABEL + nOpt * pitch * 1.05;
        const colW = Math.max(...questions.map(widthOf)) + colGap;
        const nCols = Math.max(1, Math.floor((RIGHT - LEFT + colGap) / colW));
        const rows = Math.floor((G.areaBottom - G.areaTop) / pitch);
        const needOf = (qq) => qq.type === 'NUM' ? numUnits : qq.type === 'MATRIX' ? Math.min(6, Math.max(2, parseInt(qq.rows, 10) || 4)) + 1 : 1;
        let colX = null;          // varW: left edge of every column
        if (varW) {
            const widths = []; let c = 0, rw = 0;
            for (const qq of questions) { const nd2 = needOf(qq); if (rw + nd2 > rows) { c++; rw = 0; } widths[c] = Math.max(widths[c] || 0, widthOf(qq) + colGap); rw += nd2; }
            colX = []; let x0 = LEFT;
            widths.forEach((w, i) => { colX[i] = x0; x0 += w; });
            if (x0 - colGap > RIGHT) return { fits: false };
        }
        let col = 0, row = 0;
        const items = [];
        for (const qq of questions) {
            const mr = Math.min(6, Math.max(2, parseInt(qq.rows, 10) || 4)), mc = Math.min(8, Math.max(2, parseInt(qq.cols, 10) || 5));
            const need = needOf(qq);
            if (row + need > rows) { col++; row = 0; }
            if (!colX && col >= nCols) return { fits: false };
            const x = colX ? colX[col] : LEFT + col * colW, y = G.areaTop + row * pitch;
            const it = { q: qq.q, type: qq.type === 'NUM' ? 'NUM' : qq.type === 'MATRIX' ? 'MATRIX' : 'MCQ', x, y, bubbles: [], boxes: [] };
            if (it.type === 'MCQ') {
                if (qq.multi) it.multi = true;
                for (let k = 0; k < nOpt; k++) it.bubbles.push({ cx: x + QLABEL + pitch * 1.05 * k + pitch / 2, cy: y + pitch / 2, r, k });
                it.w = QLABEL + nOpt * pitch * 1.05; it.h = pitch;
            } else if (it.type === 'NUM') {
                const n = ndOf(qq), sg = qq.neg ? 1 : 0;
                it.nd = n; it.dec = Math.max(0, Math.min(n - 1, parseInt(qq.decimals, 10) || 0)); it.neg = !!qq.neg;
                if (sg) {                                   // sign column: one "−" bubble on the 0 row (filled only for a negative answer)
                    it.boxes.push({ x: x + QLABEL + 0.25, y: y + 0.2, w: pitch - 0.5, h: pitch * 1.1, col: -1, sign: true });
                    it.bubbles.push({ cx: x + QLABEL + pitch / 2, cy: y + pitch * 1.25 + pitch / 2, r, col: -1, value: '-' });
                }
                const decAt = n - (Math.max(0, Math.min(n - 1, parseInt(qq.decimals, 10) || 0)));   // first column after the point
                for (let d = 0; d < n; d++) {
                    const cx0 = x + QLABEL + (d + sg) * pitch;
                    // the two boxes beside the decimal point leave a gap for a clear printed point: "4 2 . 2 5"
                    const gl = decAt < n && d === decAt ? 0.7 : 0, gr = decAt < n && d === decAt - 1 ? 0.7 : 0;
                    it.boxes.push({ x: cx0 + 0.25 + gl, y: y + 0.2, w: pitch - 0.5 - gl - gr, h: pitch * 1.1, col: d });
                    for (let v = 0; v <= 9; v++) it.bubbles.push({ cx: cx0 + pitch / 2, cy: y + pitch * 1.25 + pitch * v + pitch / 2, r, col: d, value: String(v) });
                }
                if (it.dec) it.point = { cx: x + QLABEL + (n - it.dec + sg) * pitch, cy: y + 0.2 + pitch * 1.1 - 0.9 };    // printed decimal point, in the gap between the boxes
                it.w = QLABEL + (n + sg) * pitch; it.h = pitch * 11.3;
            } else {
                it.rows = mr; it.cols = mc;
                for (let i = 0; i < mr; i++) for (let k = 0; k < mc; k++)
                    it.bubbles.push({ cx: x + QLABEL + 3 + pitch * 1.05 * k + pitch / 2, cy: y + pitch * (i + 1) + pitch / 2, r, row: i, k, value: MATRIX_COLS[k] });
                it.w = QLABEL + 3 + mc * pitch * 1.05; it.h = pitch * (mr + 1);
            }
            items.push(it);
            row += need;
        }
        return { fits: true, items, cols: colX ? colX.length : nCols, colW, pattern: true, ...(colX ? { varW: true } : {}) };
    }

    function layoutQuestions(questions, nd, nOpt, pitch, G) {
        if (questions.some(isPatternQ)) return layoutPattern(questions, nd, nOpt, pitch, G);
        const colGap = 3;
        const mcqW = QLABEL + nOpt * pitch * 1.05;
        const numW = QLABEL + nd * pitch;
        const hasNum = questions.some(q => q.type === 'NUM'), hasMcq = questions.some(q => q.type !== 'NUM');
        const colW = Math.max(hasMcq ? mcqW : 0, hasNum ? numW : 0) + colGap;
        const nCols = Math.max(1, Math.floor((RIGHT - LEFT + colGap) / colW));
        const rows = Math.floor((G.areaBottom - G.areaTop) / pitch);
        const numUnits = 12;                 // write row + 10 digit rows + a little space
        const r = pitch * G.rr;
        let col = 0, row = 0;
        const items = [];
        for (const qq of questions) {
            const need = qq.type === 'NUM' ? numUnits : 1;
            if (row + need > rows) { col++; row = 0; }
            if (col >= nCols) return { fits: false };
            const x = LEFT + col * colW, y = G.areaTop + row * pitch;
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
        const version = GEO[o.version] ? +o.version : CURRENT, G = GEO[version];
        for (const p of G.pitches) { qs = layoutQuestions(questions, nd, labels.length, p, G); pitch = p; if (qs.fits) break; }   // biggest bubbles that fit
        // pattern sheet that does not fit with equal columns: columns of their own width (biggest bubbles that fit)
        if (!qs.fits && questions.some(isPatternQ)) for (const p of G.pitches) { const v = layoutPattern(questions, nd, labels.length, p, G, true); if (v.fits) { qs = v; pitch = p; break; } }
        // roll number: written boxes + 0-9 bubbles per digit
        const rp = G.roll.p, rx = G.roll.x, ry = G.roll.y, rr = rp * 0.36;
        const roll = { boxes: [], bubbles: [], x: rx, y: ry, digits: rd, pitch: rp };
        for (let d = 0; d < rd; d++) {
            roll.boxes.push({ x: rx + d * rp + 0.2, y: ry, w: rp - 0.4, h: rp * 1.1 });
            for (let v = 0; v <= 9; v++) roll.bubbles.push({ cx: rx + d * rp + rp / 2, cy: ry + rp * 1.3 + v * rp + rp / 2, r: rr, col: d, value: String(v) });
        }
        const qrSize = G.qr.size;
        const qr = { x: RIGHT - qrSize, y: G.qr.y, size: qrSize };
        // SERIES box (v3, between the roll grid and the QR): the student fills the series printed on the question
        // paper (A B C D, like the Test Booklet Code). Old sheets without it read as blank there.
        let series = null;
        // only for a paper with more than one series (seriesBox: false = Series A only: no box)
        if (version >= 3 && o.seriesBox !== false && rx + rd * rp + 3 <= SERIES_X) {
            const sp = 4.4, sr = 1.55;
            series = { x: SERIES_X, y: ry, bubbles: ['A', 'B', 'C', 'D'].map((v, k) => ({ cx: SERIES_X + sp * k + sp / 2, cy: ry + 4.6, r: sr, value: v })) };
        }
        const lay = { version, page: PAGE, fits: !!qs.fits, ...(qs.pattern ? { pattern: true } : {}), pitch, numericDigits: nd, labels, roll, qr, series, markers: MARKERS.map(([x, y]) => ({ x, y, size: MARK })), items: qs.fits ? qs.items : [],
            choiceNotes: (opts.choiceNotes || []).slice(0, 4), ...(series && /^[A-D]$/.test(opts.seriesLabel || '') ? { seriesLabel: opts.seriesLabel } : {}) };      // "Q21–30: attempt any 6" lines (printed under the paper code; bubbles do not move)
        if (!qs.fits) lay.reason = `${questions.length} questions do not fit on one A4 sheet with ${nd}-digit numeric grids`;
        if (rx + rd * rp > qr.x - 3) { lay.fits = false; lay.reason = `Roll number of ${rd} digits does not fit in the header`; }
        return lay;
    }

    const esc = (v) => String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const f = (n) => Math.round(n * 100) / 100;
    const INK = '#000';      // black print (the reader compares each bubble with the empty ones on the same sheet)

    // ---------------------------------------------------------------------------------
    // The sheet as a list of drawing steps (mm). "fixed" steps are the same for every
    // student of a paper; "own" steps carry that student's details. The SVG preview draws
    // both; the PDF draws the fixed part ONCE per paper and re-uses it on every page,
    // which keeps a room's PDF small (fast to save and to print).
    //   { t:'rect', x,y,w,h, fill, stroke, sw }  { t:'circle', cx,cy,r, fill, stroke, sw }
    //   { t:'line', x1,y1,x2,y2, stroke, sw }    { t:'text', x,y, s, size, bold, fill, anchor, maxW }
    //   { t:'qr', x,y,size, text }
    // ---------------------------------------------------------------------------------
    function splitRoom(room) {                 // "Lh1 [08:50 - 12:00]" -> ["Lh1", "08:50 - 12:00"]
        const m = String(room || '').match(/^(.*?)\s*\[(.*)\]\s*$/);
        return m ? [m[1], m[2]] : [String(room || ''), ''];
    }
    function dateDigits(d) {                   // any date text -> "DDMMYYYY" or ""
        const s = String(d || '').trim();
        let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (m) return m[3] + m[2] + m[1];
        const t = Date.parse(s); if (!isNaN(t)) { const x = new Date(t); return String(x.getDate()).padStart(2, '0') + String(x.getMonth() + 1).padStart(2, '0') + x.getFullYear(); }
        return '';
    }
    function steps(lay, data, fill) {
        const d = data || {}, answers = (fill && fill.answers) || {};
        const fixed = [], own = [];
        fixed.push({ t: 'rect', x: 0, y: 0, w: 210, h: 297, fill: '#fff' });
        lay.markers.forEach(m => fixed.push({ t: 'rect', x: m.x, y: m.y, w: m.size, h: m.size, fill: '#000' }));
        const [roomName, timing] = splitRoom(d.room);
        // one strip at the top: room, timing, seat (name / class / section / date are in their boxes,
        // the paper code is under the QR)
        const strip = (y, parts) => {
            fixed.push({ t: 'rect', x: LEFT, y, w: RIGHT - LEFT, h: 8, fill: '#f3f4f6', stroke: '#111', sw: 0.25 });
            let x = LEFT + 2;
            parts.forEach(([k, v, wdt], i) => {
                fixed.push({ t: 'text', x, y: y + 3, s: k, size: 1.9, bold: true, fill: '#555' });
                own.push({ t: 'text', x, y: y + 6.6, s: String(v || ''), size: 3.2, bold: true, fill: '#000', maxW: wdt - (i === parts.length - 1 ? 4 : 2) });
                x += wdt;
            });
        };
        if (d.copy) strip(9, [['ROOM', roomName, 40], ['TIMING', timing, 36], [d.paperType ? 'PAPER' : '', d.paperType || '', 74], ['COPY', d.copy, 28]]);     // printed by copy: no seat / roll
        else strip(9, [['ROOM', roomName, 56], ['TIMING', timing, 46], ['SEAT', d.seat, 36], ['ROLL NO.', d.rollNo, 40]]);
        // a thin frame of small light-grey text around the page, between the paper edge and the
        // black corner squares (inside the printable margin; light grey, so the reader ignores it)
        // frame: the same words evenly spaced along each side, the top / bottom lines running exactly
        // between the two side lines, a dot where the lines meet, so the text flows round the page
        const brandText = 'MINERVA STUDY CIRCLE' + (d.branchName ? ', ' + String(d.branchName).toUpperCase() : '');
        const BS = 1.6, unitW = brandText.length * BS * 0.62 + 6;      // one copy + its gap (mm)
        const SX0 = 4.4, SX1 = 205.6, SY0 = 5.6, SY1 = 293.0;          // the four lines
        const run = (from, to, at, rot) => {
            const len = to - from, n = Math.max(1, Math.floor(len / unitW)), slot = len / n;
            for (let k = 0; k < n; k++) {
                const c = from + slot * (k + 0.5);
                fixed.push(rot ? { t: 'text', x: at, y: c, s: brandText, size: BS, bold: true, fill: '#000', anchor: 'middle', maxW: slot - 4, rot }
                               : { t: 'text', x: c, y: at, s: brandText, size: BS, bold: true, fill: '#000', anchor: 'middle', maxW: slot - 4 });
                if (k < n - 1) { const dot = from + slot * (k + 1); fixed.push(rot ? { t: 'circle', cx: at - (rot < 0 ? 0.55 : -0.55), cy: dot, r: 0.35, fill: '#000' } : { t: 'circle', cx: dot, cy: at - 0.55, r: 0.35, fill: '#000' }); }
            }
        };
        // left side only, ONCE, in the middle (reads bottom to top)
        if (!d.blank) fixed.push({ t: 'text', x: SX0, y: (SY0 + SY1) / 2, s: brandText, size: BS * 1.25, bold: true, fill: '#000', anchor: 'middle', maxW: SY1 - SY0 - 20, rot: -90 });   // sheets by copy: the name is in the top-right box
        // written fields, pre-printed with the student's details
        const field = (label, x, y, w, h, val) => {
            fixed.push({ t: 'text', x, y: y - 0.8, s: label, size: 2.1, bold: true, fill: '#333' });
            fixed.push({ t: 'rect', x, y, w, h, stroke: '#111', sw: 0.25 });
            if (val) own.push({ t: 'text', x: x + 1.5, y: y + h * 0.68, s: String(val), size: 3.4, bold: true, fill: '#000', maxW: w - 3 });
        };
        field("STUDENT'S NAME", LEFT, 23, 80, 7, d.name);
        field('CLASS', LEFT, 35, 24, 7, d.className);
        field('SECTION', LEFT + 28, 35, 24, 7, d.classLabel || d.section);
        fixed.push({ t: 'text', x: LEFT + 56, y: 34.2, s: 'DATE', size: 2.1, bold: true, fill: '#333' });
        const dd = dateDigits(d.dateISO || d.date);
        for (let i = 0; i < 8; i++) {
            const bx = LEFT + 56 + i * 3.1 + (i >= 2 ? 1 : 0) + (i >= 4 ? 1 : 0);
            fixed.push({ t: 'rect', x: bx, y: 35, w: 2.8, h: 7, stroke: '#111', sw: 0.25 });
            if (dd[i]) own.push({ t: 'text', x: bx + 1.4, y: 40.2, s: dd[i], size: 3.4, bold: true, fill: '#000', anchor: 'middle' });
        }
        fixed.push({ t: 'text', x: LEFT + 56, y: 44.4, s: 'D D  M M  Y Y Y Y', size: 1.6, fill: '#777' });
        field("STUDENT'S SIGNATURE", LEFT, 50, 39, 10);
        field("INVIGILATOR'S SIGNATURE", LEFT + 41, 50, 39, 10);
        // roll number: the student writes it and fills the bubbles
        const R = lay.roll;
        fixed.push({ t: 'text', x: R.x, y: R.y - 1.5, s: 'ROLL NUMBER (write and fill)', size: 2.1, bold: true, fill: '#333' });
        R.boxes.forEach(b => fixed.push({ t: 'rect', x: b.x, y: b.y, w: b.w, h: b.h, stroke: '#111', sw: 0.25 }));
        R.bubbles.forEach(b => {
            fixed.push({ t: 'circle', cx: b.cx, cy: b.cy, r: b.r, fill: '#fff', stroke: INK, sw: 0.25 });
            fixed.push({ t: 'text', x: b.cx, y: b.cy + b.r * 0.42, s: b.value, size: b.r * 1.15, fill: INK, anchor: 'middle' });
        });
        if (lay.series) {
            const S = lay.series;
            fixed.push({ t: 'text', x: S.x, y: S.y - 1.5, s: 'SERIES (fill)', size: 2.1, bold: true, fill: '#333' });
            // only the series used on the date are printed (data.seriesCount, e.g. 3 = A B C). The bubbles keep their
            // places, so the reader is unchanged: the space of an unused series is left blank and never reads as filled.
            const nUse = Math.min(4, Math.max(1, Math.round(+d.seriesCount) || 4)), shown = S.bubbles.slice(0, nUse);
            fixed.push({ t: 'rect', x: S.x - 0.6, y: S.y, w: 4.4 * nUse + 1.2, h: 7.6, stroke: '#111', sw: 0.25 });
            shown.forEach(b => {
                fixed.push({ t: 'circle', cx: b.cx, cy: b.cy, r: b.r, fill: '#fff', stroke: INK, sw: 0.25 });
                fixed.push({ t: 'text', x: b.cx, y: b.cy + b.r * 0.42, s: b.value, size: b.r * 1.15, fill: INK, anchor: 'middle' });
            });
            // a sheet with the student's name: the seat's series is filled in already (data.seriesFill, from the seating plan)
            const pre = /^[A-D]$/.test(d.seriesFill || '') ? shown.find(b => b.value === d.seriesFill) : null;
            if (pre) own.push({ t: 'circle', cx: pre.cx, cy: pre.cy, r: pre.r, fill: INK, stroke: INK, sw: 0.25 });
            if (lay.seriesLabel) {        // a pattern paper whose series have their own layouts: this sheet is for one series only
                fixed.push({ t: 'text', x: S.x, y: S.y + 10.4, s: 'SHEET FOR SERIES ' + lay.seriesLabel, size: 1.9, bold: true, fill: '#000', maxW: 19 });
                fixed.push({ t: 'text', x: S.x, y: S.y + 12.6, s: 'fill ' + lay.seriesLabel + ' above', size: 1.7, fill: '#555', maxW: 19 });
            } else {
            fixed.push({ t: 'text', x: S.x, y: S.y + 10.2, s: 'as printed on your', size: 1.7, fill: '#555', maxW: 19 });
            fixed.push({ t: 'text', x: S.x, y: S.y + 12.4, s: 'question paper', size: 1.7, fill: '#555', maxW: 19 });
            }
        }
        if (d.blank) {
            // REUSABLE sheet (no QR, no paper code, no name): only the branch. OMR Checking finds the student
            // from the bubbled roll number (in the branch it is uploaded under), then the paper of their section.
            // the school's name and branch in the QR place: double frame, MINERVA large, STUDY CIRCLE spaced, branch on a dark band
            const Q = lay.qr, cx = Q.x + Q.size / 2, W = Q.size;
            fixed.push({ t: 'rect', x: Q.x, y: Q.y, w: W, h: W, stroke: '#111', sw: 0.5 });
            fixed.push({ t: 'rect', x: Q.x + 1, y: Q.y + 1, w: W - 2, h: W - 2, stroke: '#111', sw: 0.2 });
            fixed.push({ t: 'text', x: cx, y: Q.y + W * 0.30, s: 'MINERVA', size: W * 0.17, bold: true, fill: '#000', anchor: 'middle', maxW: W - 4 });
            fixed.push({ t: 'text', x: cx, y: Q.y + W * 0.44, s: 'S T U D Y \u00a0 \u00a0 C I R C L E', size: W * 0.072, bold: true, fill: '#222', anchor: 'middle', maxW: W - 4 });
            fixed.push({ t: 'line', x1: Q.x + 4, y1: Q.y + W * 0.51, x2: Q.x + W - 4, y2: Q.y + W * 0.51, stroke: '#111', sw: 0.25 });
            fixed.push({ t: 'rect', x: Q.x + 2.5, y: Q.y + W * 0.56, w: W - 5, h: W * 0.2, fill: '#111' });
            fixed.push({ t: 'text', x: cx, y: Q.y + W * 0.56 + W * 0.145, s: String(d.branchName || '').toUpperCase(), size: W * 0.1, bold: true, fill: '#fff', anchor: 'middle', maxW: W - 7 });
            fixed.push({ t: 'text', x: cx, y: Q.y + W * 0.9, s: 'FILL ROLL NO. CAREFULLY', size: W * 0.062, bold: true, fill: '#333', anchor: 'middle', maxW: W - 4 });
        } else {
            own.push({ t: 'qr', x: lay.qr.x, y: lay.qr.y, size: lay.qr.size, text: d.qrText || '' });
            // the paper code is not printed (Dec 2026): the QR carries the paper, OMR checking finds the student by roll number
        }
        (lay.choiceNotes || []).forEach((t, i) => {             // choice questions, same on every sheet of the paper
            if (!i) fixed.push({ t: 'text', x: RIGHT - 24, y: lay.qr.y + lay.qr.size + 8, s: 'CHOICE QUESTIONS', size: 2.1, bold: true, fill: '#111', anchor: 'middle', maxW: 44 });
            fixed.push({ t: 'text', x: RIGHT - 24, y: lay.qr.y + lay.qr.size + 11.4 + i * 3.4, s: t, size: 2.2, bold: true, fill: '#111', anchor: 'middle', maxW: 44 });   // right of the roll grid
        });
        fixed.push({ t: 'text', x: LEFT, y: lay.version >= 3 ? 72 : 85.5, s: lay.pattern
            ? 'Black or blue ball pen only. Fill circles completely. Single correct: one circle. One or more correct: every correct circle. Numeric: one digit per column, the decimal point is printed, fill − for a negative answer. Matrix: every match in each row.'
            : 'Use a black or blue ball pen only (no pencil). Fill each circle completely. MCQ: fill one circle. Numeric: write the number in the boxes and fill one digit in each column.', size: 2.2, bold: true, fill: INK, maxW: RIGHT - LEFT });
        fixed.push({ t: 'line', x1: LEFT, y1: lay.version >= 3 ? 74 : 88, x2: RIGHT, y2: lay.version >= 3 ? 74 : 88, stroke: '#111', sw: 0.3 });
        // questions
        lay.items.forEach(it => {
            const ans = answers[it.q] !== undefined ? String(answers[it.q]).trim().toUpperCase() : '';
            fixed.push({ t: 'text', x: it.x, y: it.y + lay.pitch * 0.68, s: String(it.q), size: lay.pitch * 0.62, bold: true, fill: '#000' });
            if (it.multi || it.type === 'MATRIX' || (it.type === 'NUM' && it.nd !== undefined)) { drawPatternItem(fixed, lay, it, ans); return; }
            if (it.type === 'MCQ') {
                it.bubbles.forEach(b => {
                    const lab = lay.labels[b.k], on = ans !== '' && ans === lab;
                    fixed.push({ t: 'circle', cx: b.cx, cy: b.cy, r: b.r, fill: on ? '#000' : '#fff', stroke: INK, sw: 0.25 });
                    if (!on) fixed.push({ t: 'text', x: b.cx, y: b.cy + b.r * 0.42, s: lab, size: b.r * 1.15, fill: INK, anchor: 'middle' });
                });
            } else {
                const nd = lay.numericDigits;
                const digits = /^\d+$/.test(ans) ? ans.padStart(nd, ' ').slice(-nd) : '';
                it.boxes.forEach(b => {
                    fixed.push({ t: 'rect', x: b.x, y: b.y, w: b.w, h: b.h, stroke: '#111', sw: 0.25 });
                    const ch = digits[b.col];
                    if (ch && ch !== ' ') fixed.push({ t: 'text', x: b.x + b.w / 2, y: b.y + b.h * 0.78, s: ch, size: b.h * 0.8, bold: true, fill: '#000', anchor: 'middle' });
                });
                it.bubbles.forEach(b => {
                    const on = digits !== '' && digits[b.col] === b.value;
                    fixed.push({ t: 'circle', cx: b.cx, cy: b.cy, r: b.r, fill: on ? '#000' : '#fff', stroke: INK, sw: 0.25 });
                    if (!on) fixed.push({ t: 'text', x: b.cx, y: b.cy + b.r * 0.42, s: b.value, size: b.r * 1.15, fill: INK, anchor: 'middle' });
                });
            }
        });
        if (!lay.fits) fixed.push({ t: 'text', x: 105, y: 180, s: lay.reason || 'Does not fit', size: 5, bold: true, fill: INK, anchor: 'middle' });
        return { fixed, own };
    }

    // a pattern question (multi / own numeric / matrix); ans = the key when a filled sheet is drawn
    function drawPatternItem(fixed, lay, it, ans) {
        const bubble = (b, lab, on) => {
            fixed.push({ t: 'circle', cx: b.cx, cy: b.cy, r: b.r, fill: on ? '#000' : '#fff', stroke: INK, sw: 0.25 });
            if (!on) fixed.push({ t: 'text', x: b.cx, y: b.cy + b.r * 0.42, s: lab, size: b.r * 1.15, fill: INK, anchor: 'middle' });
        };
        if (it.type === 'MCQ') { it.bubbles.forEach(b => { const lab = lay.labels[b.k]; bubble(b, lab, ans !== '' && ans.includes(lab)); }); return; }
        if (it.type === 'MATRIX') {
            const want = parseMatrix(ans);
            for (let k = 0; k < it.cols; k++) fixed.push({ t: 'text', x: it.x + QLABEL + 3 + lay.pitch * 1.05 * k + lay.pitch / 2, y: it.y + lay.pitch * 0.7, s: MATRIX_COLS[k], size: lay.pitch * 0.5, bold: true, fill: INK, anchor: 'middle' });
            for (let i = 0; i < it.rows; i++) fixed.push({ t: 'text', x: it.x + QLABEL + 1.2, y: it.y + lay.pitch * (i + 1) + lay.pitch * 0.68, s: MATRIX_ROWS[i], size: lay.pitch * 0.5, bold: true, fill: INK, anchor: 'middle' });
            it.bubbles.forEach(b => bubble(b, b.value, (want[MATRIX_ROWS[b.row]] || '').includes(b.value)));
            return;
        }
        // numeric with its own columns: the key drawn as digits in fixed point
        const cols = numCols(ans, it.nd, it.dec);
        const neg = /^-/.test(ans);
        it.boxes.forEach(b => {
            fixed.push({ t: 'rect', x: b.x, y: b.y, w: b.w, h: b.h, stroke: '#111', sw: 0.25 });
            const ch = b.sign ? (neg ? '−' : '') : (cols ? cols[b.col] : '');
            if (ch && ch !== ' ') fixed.push({ t: 'text', x: b.x + b.w / 2, y: b.y + b.h * 0.78, s: ch, size: b.h * 0.8, bold: true, fill: '#000', anchor: 'middle' });
        });
        if (it.point) fixed.push({ t: 'circle', cx: it.point.cx, cy: it.point.cy, r: 0.7, fill: '#000' });
        it.bubbles.forEach(b => bubble(b, b.value === '-' ? '−' : b.value, b.value === '-' ? neg : !!(cols && cols[b.col] === b.value)));
    }
    // "A:PQ,B:R" -> { A: 'PQ', B: 'R' }
    function parseMatrix(s) {
        const out = {};
        String(s || '').toUpperCase().split(/[,;\s]+/).forEach(p => { const m = p.match(/^([A-F])[:=-]?([P-W]*)$/); if (m && m[2]) out[m[1]] = m[2].split('').sort().join(''); });
        return out;
    }
    // a number -> its digit columns in fixed point (nd columns, dec of them after the point); null when it does not fit
    function numCols(v, nd, dec) {
        const s = String(v == null ? '' : v).trim().replace(/^[-+]/, '');
        if (!/^\d*\.?\d*$/.test(s) || !/\d/.test(s)) return null;
        const [a, b = ''] = s.split('.');
        const ip = String(parseInt(a || '0', 10)), fp = (b + '0'.repeat(dec)).slice(0, dec);
        if (b.replace(/0+$/, '').length > dec || ip.length > nd - dec) return null;
        return (ip.padStart(nd - dec, ' ') + fp).split('');
    }

    function qrModules(text) {
        if (!text || typeof global.qrcode !== 'function') return null;
        const qr = global.qrcode(0, 'M'); qr.addData(String(text)); qr.make();
        const n = qr.getModuleCount(), m = [];
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) m.push([r, c]);
        return { n, m };
    }

    function svgStep(o) {
        switch (o.t) {
            case 'rect': return `<rect x="${f(o.x)}" y="${f(o.y)}" width="${f(o.w)}" height="${f(o.h)}" fill="${o.fill || 'none'}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.sw}"` : ''}/>`;
            case 'circle': return `<circle cx="${f(o.cx)}" cy="${f(o.cy)}" r="${f(o.r)}" fill="${o.fill || 'none'}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.sw}"` : ''}/>`;
            case 'line': return `<line x1="${f(o.x1)}" y1="${f(o.y1)}" x2="${f(o.x2)}" y2="${f(o.y2)}" stroke="${o.stroke}" stroke-width="${o.sw}"/>`;
            case 'text': {
                if (!o.s) return '';
                const sq = o.maxW && o.s.length * o.size * 0.58 > o.maxW ? ` textLength="${f(o.maxW)}" lengthAdjust="spacingAndGlyphs"` : '';
                return `<text x="${f(o.x)}" y="${f(o.y)}" font-size="${f(o.size)}"${o.bold ? ' font-weight="bold"' : ''}${o.anchor === 'middle' ? ' text-anchor="middle"' : ''}${o.rot ? ` transform="rotate(${o.rot} ${f(o.x)} ${f(o.y)})"` : ''} fill="${o.fill || '#000'}"${sq}>${esc(o.s)}</text>`;
            }
            case 'qr': {
                const q = qrModules(o.text);
                if (!q) return `<rect x="${f(o.x)}" y="${f(o.y)}" width="${o.size}" height="${o.size}" fill="none" stroke="#999" stroke-width="0.3" stroke-dasharray="1 1"/><text x="${f(o.x + o.size / 2)}" y="${f(o.y + o.size / 2)}" font-size="2.4" text-anchor="middle" fill="#999">QR</text>`;
                const cell = o.size / q.n;
                return `<path d="${q.m.map(([r, c]) => `M${f(o.x + c * cell)} ${f(o.y + r * cell)}h${f(cell)}v${f(cell)}h${f(-cell)}z`).join('')}" fill="#000"/>`;
            }
        }
        return '';
    }

    function render(lay, data, fill) {
        const st = steps(lay, data, fill);
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297" width="210mm" height="297mm" font-family="Arial, Helvetica, sans-serif" style="background:#fff">`
            + st.fixed.map(svgStep).join('') + st.own.map(svgStep).join('') + `</svg>`;
    }

    // ---------------------------------------------------------------------------------
    // PDF of many sheets (needs pdf-lib as PDFLib). sheets: [{ layout, data }]
    // Returns Uint8Array. onProgress(done, total) is called while building.
    // ---------------------------------------------------------------------------------
    async function toPdf(sheets, onProgress) {
        const L = global.PDFLib; if (!L) throw new Error('pdf-lib not loaded');
        const K = 72 / 25.4, PH = 297 * K;
        const doc = await L.PDFDocument.create();
        const fonts = { r: await doc.embedFont(L.StandardFonts.Helvetica), b: await doc.embedFont(L.StandardFonts.HelveticaBold) };
        const col = (hex) => { const h = (hex || '#000').replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16); return L.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
        const safe = (font, s) => { let out = ''; for (const ch of String(s)) { try { font.encodeText(ch); out += ch; } catch (e) { out += '?'; } } return out; };
        const draw = (page, o) => {
            if (o.t === 'rect') page.drawRectangle({ x: o.x * K, y: PH - (o.y + o.h) * K, width: o.w * K, height: o.h * K, color: o.fill ? col(o.fill) : undefined, borderColor: o.stroke ? col(o.stroke) : undefined, borderWidth: o.stroke ? o.sw * K : 0 });
            else if (o.t === 'circle') page.drawCircle({ x: o.cx * K, y: PH - o.cy * K, size: o.r * K, color: o.fill ? col(o.fill) : undefined, borderColor: o.stroke ? col(o.stroke) : undefined, borderWidth: o.stroke ? o.sw * K : 0 });
            else if (o.t === 'line') page.drawLine({ start: { x: o.x1 * K, y: PH - o.y1 * K }, end: { x: o.x2 * K, y: PH - o.y2 * K }, thickness: o.sw * K, color: col(o.stroke) });
            else if (o.t === 'text') {
                if (!o.s) return;
                const font = o.bold ? fonts.b : fonts.r, s = safe(font, o.s);
                let size = o.size * K;
                if (o.maxW) { const w = font.widthOfTextAtSize(s, size); if (w > o.maxW * K) size = size * (o.maxW * K) / w; }
                const w = font.widthOfTextAtSize(s, size);
                if (o.rot) {   // SVG rot is clockwise (y down); PDF rotation is anticlockwise (y up)
                    const a = -o.rot * Math.PI / 180, half = o.anchor === 'middle' ? w / 2 : 0;
                    page.drawText(s, { x: o.x * K - Math.cos(a) * half, y: PH - o.y * K - Math.sin(a) * half, size, font, color: col(o.fill), rotate: L.degrees(-o.rot) });
                } else page.drawText(s, { x: o.x * K - (o.anchor === 'middle' ? w / 2 : 0), y: PH - o.y * K, size, font, color: col(o.fill) });
            } else if (o.t === 'qr') {
                const q = qrModules(o.text); if (!q) return;
                const cell = o.size / q.n * K, dark = new Set(q.m.map(([r, c]) => r * q.n + c));
                for (let r = 0; r < q.n; r++) {          // one rectangle per run of dark modules
                    let c = 0;
                    while (c < q.n) {
                        if (!dark.has(r * q.n + c)) { c++; continue; }
                        let e = c; while (e + 1 < q.n && dark.has(r * q.n + e + 1)) e++;
                        page.drawRectangle({ x: o.x * K + c * cell, y: PH - o.y * K - (r + 1) * cell, width: (e - c + 1) * cell + 0.05, height: cell + 0.05, color: col('#000') });
                        c = e + 1;
                    }
                }
            }
        };
        const templates = new Map();             // layout -> embedded fixed part
        for (let i = 0; i < sheets.length; i++) {
            const sh = sheets[i];
            const st = steps(sh.layout, sh.data, sh.fill || null);
            let tpl = sh.fill ? null : templates.get(sh.layout);
            if (!tpl) {
                const tdoc = await L.PDFDocument.create();
                const tf = { r: await tdoc.embedFont(L.StandardFonts.Helvetica), b: await tdoc.embedFont(L.StandardFonts.HelveticaBold) };
                const tp = tdoc.addPage([210 * K, PH]);
                const save = fonts.r, saveB = fonts.b; fonts.r = tf.r; fonts.b = tf.b;
                st.fixed.forEach(o => draw(tp, o));
                fonts.r = save; fonts.b = saveB;
                [tpl] = await doc.embedPdf(await tdoc.save(), [0]);
                if (!sh.fill) templates.set(sh.layout, tpl);
            }
            const page = doc.addPage([210 * K, PH]);
            page.drawPage(tpl, { x: 0, y: 0, width: 210 * K, height: PH });
            st.own.forEach(o => draw(page, o));
            if (onProgress && (i % 5 === 4 || i === sheets.length - 1)) { onProgress(i + 1, sheets.length); await new Promise(r => setTimeout(r, 0)); }
        }
        if (global.MinervaPrintGuide) global.MinervaPrintGuide.setPrefs(doc, { duplex: false });   // A4, one side, actual size
        return doc.save();
    }

    // Short code of an answer key id (6 letters/digits) so the QR stays small and easy to read.
    function shortKey(id) {
        let h = 0x811c9dc5; const s = String(id || '');
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
        return h.toString(36).toUpperCase().padStart(7, '0').slice(-6);
    }
    // QR of a v3 sheet: MSC3|<branch letter>|<short key>|<roll>|<roll digits>[|<series printed>]   (read only by OMR Checking)
    // The series (A-D) is added from Dec 2026, so a sheet printed for another series is caught; older readers ignore it.
    function qrText(o) {
        const b = String(o.center || '').toUpperCase().charAt(0) || 'G';
        const p = ['MSC3', b, shortKey(o.keyId), String(o.roll || ''), o.rollDigits || ''];
        if (/^[A-D]$/.test(String(o.series || ''))) p.push(String(o.series));
        return p.join('|');
    }

    // questions of a saved key's OMR settings (omr.types: pattern question types, only on keys made from an Exam Pattern)
    function questionsOf(omr) {
        const num = new Set(((omr && omr.numericQuestions) || []).map(Number)), types = (omr && omr.types) || {}, out = [];
        for (let q = 1; q <= ((omr && omr.total) || 0); q++) {
            const t = types[q];
            if (!t) { out.push({ q, type: num.has(q) ? 'NUM' : 'MCQ' }); continue; }
            if (t.t === 'MULTI') out.push({ q, type: 'MCQ', multi: true });
            else if (t.t === 'MATRIX') out.push({ q, type: 'MATRIX', rows: t.rows, cols: t.cols });
            else if (t.t === 'INT' || t.t === 'DEC') out.push({ q, type: 'NUM', digits: t.digits, decimals: t.t === 'DEC' ? (t.decimals || 2) : 0, neg: !!t.neg });
            else out.push({ q, type: num.has(q) ? 'NUM' : 'MCQ' });
        }
        return out;
    }

    global.MinervaOMR = { layout, render, toPdf, steps, shortKey, qrText, PAGE, VERSION: 3, questionsOf, parseMatrix, numCols, MATRIX_COLS, MATRIX_ROWS };
})(typeof window !== 'undefined' ? window : globalThis);
