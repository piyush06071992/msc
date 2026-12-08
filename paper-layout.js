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
    const A4W = 595.28, A4H = 841.89;

    // A PDF saved again with "Print → Save as PDF" (e.g. downloaded from another site) can come back as Letter size,
    // with mixed page sizes, a page /Rotate flag or a crop box. Every page is put on an A4 portrait page, scaled to
    // fit and centred, turned the way it is shown on screen, so printing and booklets always get the same size.
    // A PDF whose pages are already A4 portrait is left exactly as it is.
    async function normalizeA4(doc) {
        const { PDFDocument, degrees } = g.PDFLib;
        const pages = doc.getPages();
        const rotOf = (p) => (((p.getRotation().angle || 0) % 360) + 360) % 360;
        const isA4 = (p) => { const { width, height } = p.getSize(); return rotOf(p) === 0 && Math.abs(width - A4W) < 2 && Math.abs(height - A4H) < 2; };
        if (!pages.length || pages.every(isA4)) return doc;
        const out = await PDFDocument.create();
        const emb = await out.embedPages(pages);
        pages.forEach((p, i) => {
            const e = emb[i], r = rotOf(p), w = e.width, h = e.height;
            const side = r === 90 || r === 270;
            const rw = side ? h : w, rh = side ? w : h;                    // size as shown on screen
            const k = Math.min(A4W / rw, A4H / rh), dw = rw * k, dh = rh * k;
            const ox = (A4W - dw) / 2, oy = (A4H - dh) / 2;
            const pg = out.addPage([A4W, A4H]);
            const o = { width: w * k, height: h * k };
            if (r === 90) pg.drawPage(e, { ...o, x: ox, y: oy + dh, rotate: degrees(-90) });         // shown turned clockwise
            else if (r === 180) pg.drawPage(e, { ...o, x: ox + dw, y: oy + dh, rotate: degrees(180) });
            else if (r === 270) pg.drawPage(e, { ...o, x: ox + dw, y: oy, rotate: degrees(90) });
            else pg.drawPage(e, { ...o, x: ox, y: oy });
        });
        return out;
    }

    async function prepare(input, layout) {
        const { PDFDocument, rgb, degrees } = g.PDFLib;
        const bytes = input instanceof ArrayBuffer || ArrayBuffer.isView(input) ? input : await input.arrayBuffer();
        const pdfDoc = await normalizeA4(await PDFDocument.load(bytes, { ignoreEncryption: true }));
        const mergedPdf = await PDFDocument.create();

        // every page is A4 portrait now (normalizeA4), whatever the PDF was saved as
        const sourceWidth = A4W, sourceHeight = A4H;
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

    // ---------- one uploaded paper file, in EVERY branch ----------
    // A coordinator's combined paper has one record per section, in each section's own branch;
    // all point to the same file (storagePath). Delete / replace must handle all of them.
    const DB = () => (typeof db !== 'undefined' ? db : g.firebase.firestore());     // the page's Firestore
    function allPrefixes() {
        const C = g.ExamCtx, M = g.MinervaContext;
        const list = (C && C.branches && C.branches.length) ? C.branches.map(b => M.branchCode(b)) : ['GHUMARWIN', 'DHARAMSHALA'];
        const out = new Set(list.map(code => C && C.prefixOf ? C.prefixOf(code) : (code === 'GHUMARWIN' ? '' : code.toLowerCase() + '_')));
        if (C && C.prefix) out.add(C.prefix());
        return [...out];
    }
    async function recordsOfFile(storagePath) {
        const refs = [];
        for (const p of allPrefixes()) {
            try { (await DB().collection(p + 'question_papers').where('storagePath', '==', storagePath).get()).forEach(d => refs.push(d)); } catch (e) { console.warn('read', p, e); }
        }
        return refs;
    }
    async function commitInChunks(docs, fn) {
        for (let i = 0; i < docs.length; i += 400) { const b = DB().batch(); docs.slice(i, i + 400).forEach(d => fn(b, d)); await b.commit(); }
    }
    // delete every record of this file (all branches), then the file(s). The answer key is kept.
    async function deleteEverywhere(storagePath) {
        const docs = await recordsOfFile(storagePath);
        const omr = new Set(docs.map(d => d.data().omrStoragePath).filter(Boolean));
        await commitInChunks(docs, (b, d) => b.delete(d.ref));
        try { await g.firebase.storage().ref(storagePath).delete(); } catch (e) { console.warn('file', e); }
        for (const o of omr) { try { await g.firebase.storage().ref(o).delete(); } catch (e) { } }
        return docs.length;
    }
    // put a NEW PDF in place of the old one (same file place → the answer key stays linked)
    async function replaceEverywhere(storagePath, file, layout) {
        const bytes = await prepare(file, layout);
        const ref = g.firebase.storage().ref(storagePath);
        await ref.put(new Blob([bytes], { type: 'application/pdf' }));
        const url = await ref.getDownloadURL();
        const docs = await recordsOfFile(storagePath);
        await commitInChunks(docs, (b, d) => b.update(d.ref, { url, layout, fileName: file.name, replacedAt: Date.now() }));
        return docs.length;
    }

    g.MinervaPaperLayout = { normalizeA4, prepare, isPrepared, BOOKLETS, allPrefixes, recordsOfFile, deleteEverywhere, replaceEverywhere };
})(window);
