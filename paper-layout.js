// paper-layout.js — ONE place that prepares a question paper PDF for its print layout.
// Used by every paper upload (admin-exam single + master upload, teacher-exam coordinator upload)
// and by the one-time fix of papers uploaded before (see PAPER_LAYOUT_FIX in the PR notes).
//
//   A3_BOOKLET   : A4 pages → A3 landscape sheets, 2 pages per side, folded-booklet order,
//                  back side turned 180° for duplex; padded with blank pages to a multiple of 4
//   A5_BOOKLET   : same on A4 landscape (2 × A5)
//   A4_STANDARD  : unchanged, padded to an even page count
//   A4_HALF_SPLIT: unchanged, padded to an even page count
// Needs pdf-lib (window.PDFLib).
(function (g) {
    const BOOKLETS = ['A3_BOOKLET', 'A5_BOOKLET'];

    async function prepare(input, layout) {
        const { PDFDocument, rgb, degrees } = g.PDFLib;
        const bytes = input instanceof ArrayBuffer || ArrayBuffer.isView(input) ? input : await input.arrayBuffer();
        const pdfDoc = await PDFDocument.load(bytes);
        const mergedPdf = await PDFDocument.create();

        let sourceWidth = 595.28, sourceHeight = 841.89;
        pdfDoc.getPages().forEach(p => {
            p.setRotation(degrees(0));
            const { width, height } = p.getSize();
            sourceWidth = width; sourceHeight = height;
        });
        const blank = () => { const b = pdfDoc.addPage([sourceWidth, sourceHeight]); b.drawRectangle({ x: 0, y: 0, width: 1, height: 1, color: rgb(1, 1, 1) }); };

        if (!BOOKLETS.includes(layout)) {
            // A4 Standard & A4 Half Split -> even page count
            if (pdfDoc.getPageCount() % 2) blank();
            return await pdfDoc.save();
        }

        const remainder = pdfDoc.getPageCount() % 4;
        if (remainder) for (let p = 0; p < 4 - remainder; p++) blank();
        const paddedCount = pdfDoc.getPageCount();
        const embeddedPages = await mergedPdf.embedPdf(await pdfDoc.save(), pdfDoc.getPageIndices());

        let canvasWidth, canvasHeight, printWidth, printHeight;
        if (layout === 'A3_BOOKLET') {
            canvasWidth = sourceWidth * 2; canvasHeight = sourceHeight;
            printWidth = sourceWidth; printHeight = sourceHeight;
        } else {
            canvasWidth = sourceHeight; canvasHeight = sourceWidth;
            printWidth = canvasWidth / 2; printHeight = canvasHeight;
        }
        const margin = 20;                                   // ~7mm printer grip margin
        const scale = Math.min((printWidth - 2 * margin) / sourceWidth, (printHeight - 2 * margin) / sourceHeight);
        const scaledW = sourceWidth * scale, scaledH = sourceHeight * scale;
        const offsetX = (printWidth - scaledW) / 2, offsetY = (printHeight - scaledH) / 2;

        for (let i = 0; i < paddedCount / 2; i++) {
            const sheet = mergedPdf.addPage([canvasWidth, canvasHeight]);
            const leftIndex = paddedCount - 1 - i, rightIndex = i;
            if (i % 2 === 0) {          // front: upright
                sheet.drawPage(embeddedPages[leftIndex], { x: offsetX, y: offsetY, width: scaledW, height: scaledH });
                sheet.drawPage(embeddedPages[rightIndex], { x: printWidth + offsetX, y: offsetY, width: scaledW, height: scaledH });
            } else {                    // back: turned 180° for the duplex flip
                sheet.drawPage(embeddedPages[leftIndex], { x: printWidth - offsetX, y: canvasHeight - offsetY, width: scaledW, height: scaledH, rotate: degrees(180) });
                sheet.drawPage(embeddedPages[rightIndex], { x: canvasWidth - offsetX, y: canvasHeight - offsetY, width: scaledW, height: scaledH, rotate: degrees(180) });
            }
        }
        return await mergedPdf.save();
    }

    // is this PDF already in its layout? (booklet = landscape sheets; others = even page count)
    async function isPrepared(input, layout) {
        const bytes = input instanceof ArrayBuffer || ArrayBuffer.isView(input) ? input : await input.arrayBuffer();
        const doc = await g.PDFLib.PDFDocument.load(bytes);
        const pages = doc.getPages();
        if (!pages.length) return true;
        if (BOOKLETS.includes(layout)) {
            const p = pages[0], { width, height } = p.getSize();
            const rot = (p.getRotation().angle || 0) % 180 !== 0;
            return rot ? height > width : width > height;
        }
        return pages.length % 2 === 0;
    }

    g.MinervaPaperLayout = { prepare, isPrepared, BOOKLETS };
})(window);
