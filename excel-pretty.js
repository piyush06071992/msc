/* excel-pretty.js — one look for every Excel download.
 *
 *   XLPretty.download({
 *     fileName: 'Results.xlsx', sheetName: 'Results',
 *     titles:   ['EXAM RESULTS — NEET DROPPER', 'Branch: … | Class: … | Date: …'],   // merged rows on top
 *     columns:  [ { header: 'Roll No', width: 12 },
 *                 { header: 'Attempted', group: 'PHYSICS', width: 6 }, … ],         // same group → one merged cell above
 *     rows:     [[…], …],
 *     landscape: true,          // default true; fitted to one A4 page wide
 *     freezeCols: 4             // columns kept in view when scrolling sideways
 *   })
 *
 * Only header cells are coloured; data cells get thin borders, wrapped text and narrow widths.
 * Several sheets: XLPretty.download({ fileName, sheets: [ {sheetName, titles, columns, rows, …}, … ] })
 */
(function (g) {
    const EXCELJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.3.0/exceljs.min.js';
    const TITLE = 'FF1E3A8A', TITLE_TXT = 'FFFFFFFF', SUBTITLE = 'FFDBEAFE', HEAD = 'FFE2E8F0', BORDER = 'FF94A3B8';
    // light colours for subject groups (header only), the darker one for the group cell
    const GROUPS = [['FFC7D2FE', 'FFE0E7FF'], ['FFBBF7D0', 'FFDCFCE7'], ['FFFDE68A', 'FFFEF3C7'], ['FFFBCFE8', 'FFFCE7F3'],
                    ['FFA5F3FC', 'FFCFFAFE'], ['FFFED7AA', 'FFFFEDD5'], ['FFDDD6FE', 'FFEDE9FE'], ['FFD9F99D', 'FFECFCCB']];

    let loading = null;
    function lib() {
        if (g.ExcelJS) return Promise.resolve(g.ExcelJS);
        if (!loading) loading = new Promise((res, rej) => {
            const s = document.createElement('script');
            s.src = EXCELJS_URL; s.onload = () => res(g.ExcelJS); s.onerror = () => { loading = null; rej(new Error('Could not load the Excel library — check the internet.')); };
            document.head.appendChild(s);
        });
        return loading;
    }

    const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
    const thin = { style: 'thin', color: { argb: BORDER } };
    const box = { top: thin, left: thin, bottom: thin, right: thin };

    function addSheet(wb, o) {
        // shortcuts: aoa = [[header…], [row…], …]  or  objects = [{Header: value, …}, …]  (widths: optional list)
        if (!o.columns && o.objects) {
            const keys = [];
            o.objects.forEach(x => Object.keys(x).forEach(k => { if (!keys.includes(k)) keys.push(k); }));
            o = { ...o, aoa: [keys, ...o.objects.map(x => keys.map(k => x[k]))] };
        }
        if (!o.columns && o.aoa) {
            const [head = [], ...body] = o.aoa;
            const widths = o.widths || [];
            const est = i => Math.max(String(head[i] ?? '').length, ...body.slice(0, 200).map(r => String(r[i] ?? '').length)) + 2;
            o = { ...o, columns: head.map((h, i) => { const w = widths[i] || Math.max(6, Math.min(28, est(i))); return { header: h, width: w, left: w >= 16 }; }), rows: body };
        }
        const cols = o.columns || [], n = Math.max(1, cols.length);
        const landscape = o.landscape !== false;
        const ws = wb.addWorksheet(String(o.sheetName || 'Sheet1').replace(/[\\\/\?\*\[\]:]/g, '-').slice(0, 31), {
            pageSetup: { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
                         horizontalCentered: true, margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
            headerFooter: { oddFooter: '&L&8&F&R&8Page &P of &N' }
        });
        ws.columns = cols.map(c => ({ width: c.width || Math.max(6, Math.min(16, String(c.header || '').length + 2)) }));

        let r = 0;
        // title rows, merged across the sheet
        (o.titles || []).filter(t => t !== undefined && t !== null && t !== '').forEach((t, i) => {
            r++;
            const row = ws.getRow(r);
            row.getCell(1).value = String(t);
            if (n > 1) ws.mergeCells(r, 1, r, n);
            const c = row.getCell(1);
            c.font = i === 0 ? { bold: true, size: 14, color: { argb: TITLE_TXT } } : { bold: true, size: 10, color: { argb: 'FF1E293B' } };
            c.fill = fill(i === 0 ? TITLE : SUBTITLE);
            c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            row.height = i === 0 ? 24 : 18;
        });

        // header: one row, or two when any column has a group (group cell merged over its columns)
        const grouped = cols.some(c => c.group);
        const h1 = r + 1, h2 = grouped ? r + 2 : r + 1;
        const groupColour = {};
        let gi = 0;
        cols.forEach(c => { if (c.group && !groupColour[c.group]) groupColour[c.group] = GROUPS[gi++ % GROUPS.length]; });
        const styleHead = (cell, argb, bold) => {
            cell.font = { bold: true, size: bold ? 10 : 9, color: { argb: 'FF0F172A' } };
            cell.fill = fill(argb);
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = box;
        };
        for (let i = 0; i < cols.length; i++) {
            const c = cols[i], col = i + 1;
            if (!grouped) { ws.getCell(h1, col).value = c.header; styleHead(ws.getCell(h1, col), c.fill || HEAD, true); continue; }
            if (!c.group) {
                ws.getCell(h1, col).value = c.header;
                ws.mergeCells(h1, col, h2, col);
                styleHead(ws.getCell(h1, col), c.fill || HEAD, true);
                continue;
            }
            let j = i;
            while (j + 1 < cols.length && cols[j + 1].group === c.group) j++;
            const [dark, light] = groupColour[c.group];
            ws.getCell(h1, col).value = c.group;
            if (j > i) ws.mergeCells(h1, col, h1, j + 1);
            styleHead(ws.getCell(h1, col), dark, true);
            for (let k = i; k <= j; k++) { ws.getCell(h2, k + 1).value = cols[k].header; styleHead(ws.getCell(h2, k + 1), light, false); }
            i = j;
        }
        // header height from the longest header (its own line breaks + wrapping in its width)
        const linesOf = (txt, w) => String(txt || '').split('\n').reduce((a, part) => a + Math.max(1, Math.ceil(part.length / Math.max(4, (w || 10) - 1))), 0);
        const hh = Math.max(2, ...cols.map(c => linesOf(c.header, c.width)));
        ws.getRow(h1).height = grouped ? 18 : hh * 12 + 6;
        if (grouped) ws.getRow(h2).height = hh * 12 + 6;

        // data: borders, wrapped, numbers centred, no colour
        (o.rows || []).forEach((vals, ri) => {
            const row = ws.getRow(h2 + 1 + ri);
            vals.forEach((v, ci) => {
                const cell = row.getCell(ci + 1), c = cols[ci] || {};
                cell.value = (v === undefined || v === null) ? '' : v;
                const isNum = typeof v === 'number';
                cell.alignment = { horizontal: c.align || (isNum ? 'center' : (c.left ? 'left' : 'center')), vertical: 'middle', wrapText: true };
                cell.font = { size: 9, bold: !!c.bold };
                cell.border = box;
                if (c.numFmt && isNum) cell.numFmt = c.numFmt;
            });
        });

        ws.views = [{ state: 'frozen', xSplit: o.freezeCols || 0, ySplit: h2 }];
        ws.pageSetup.printTitlesRow = `${h1}:${h2}`;
        if ((o.rows || []).length) ws.autoFilter = { from: { row: h2, column: 1 }, to: { row: h2 + o.rows.length, column: n } };
        return ws;
    }

    async function download(o) {
        const ExcelJS = await lib();
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Minerva'; wb.created = new Date();
        (o.sheets || [o]).forEach(s => addSheet(wb, s));
        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = String(o.fileName || 'export.xlsx').replace(/[\\\/\?\*\[\]:"<>|]/g, '-').replace(/\.xls$/i, '.xlsx').replace(/(\.xlsx)?$/i, '.xlsx');
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }

    // "Branch: X | Class: Y" from pairs, skipping empty ones
    const line = (pairs) => pairs.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v]) => `${k}: ${v}`).join('   |   ');

    g.XLPretty = { download, addSheet, lib, line };
})(window);
