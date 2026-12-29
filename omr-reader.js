// =====================================================================================
// MINERVA OMR READER (browser) — reads sheets drawn by omr-sheet.js
// 1. image -> one grey value per pixel (colour scans: red channel, so the red print disappears)
// 2. find the 4 black corner markers -> map page millimetres to image pixels (homography)
// 3. read the QR: MSC1|branch|answer key id|roll|student id|roll digits
// 4. rebuild that sheet's layout (MinervaOMR.layout) and measure every bubble against the
//    paper right around it; decide answers; anything unclear becomes a "doubt" (never guessed)
// Numeric answers and roll numbers are read whether the student filled from the left or right.
// =====================================================================================
(function (global) {
    const MM_MARK_CENTERS = [[11, 11], [199, 11], [11, 286], [199, 286]];   // centres of the 4 markers (omr-sheet.js)
    // a canvas in the page, or an OffscreenCanvas inside a background worker (omr-worker.js)
    const HAS_DOM = typeof document !== 'undefined';
    function mkCanvas(w, h) {
        if (HAS_DOM) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
        return new OffscreenCanvas(w, h);
    }

    // ---------- images ----------
    // onlyPages: optional list of page numbers to render again (retry of failed pages)
    async function fileToImages(file, onPage, onlyPages) {
        const name = (file.name || '').toLowerCase();
        const out = [];
        if (file.type === 'application/pdf' || name.endsWith('.pdf')) {
            const pdf = await global.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
            try {
            if (onPage && onPage.total) onPage.total(pdf.numPages);
            for (let p = 1; p <= pdf.numPages; p++) {
                if (onlyPages && !onlyPages.includes(p)) continue;
                const page = await pdf.getPage(p);
                const vp0 = page.getViewport({ scale: 1 });
                const scale = 1654 / vp0.width;                       // about 200 DPI for A4
                const vp = page.getViewport({ scale });
                const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
                const ctx = c.getContext('2d', { willReadFrequently: true });
                ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
                await page.render({ canvasContext: ctx, viewport: vp }).promise;
                const img = { canvas: c, label: `${file.name} · page ${p}`, file, page: p };
                page.cleanup();
                if (onPage) await onPage(img, p, pdf.numPages); else out.push(img);
            }
            } finally { pdf.destroy(); }
        } else {
            const bmp = await createImageBitmap(file);
            const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height) * 1.414);   // keep ~200 DPI, shrink huge photos
            const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(bmp, 0, 0, c.width, c.height);
            if (onPage && onPage.total) onPage.total(1);
            if (bmp.close) bmp.close();
            const img = { canvas: c, label: file.name, file, page: 1 };
            if (onPage) await onPage(img, 1, 1); else out.push(img);
        }
        return out;
    }

    function toGrey(canvas) {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const { width: W, height: H } = canvas;
        const rgba = ctx.getImageData(0, 0, W, H).data;
        // colour or grey scan?
        let colourful = 0, n = 0;
        for (let i = 0; i < rgba.length; i += 4 * 97) { const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]; if (r - Math.max(g, b) > 40) colourful++; n++; }
        const useRed = colourful / n > 0.002;                          // (only reported: a colour scan)
        // darkest colour channel of each pixel: black, blue AND red pen / pencil all count as marks.
        // (The old light-red print inside the bubbles is taken away later with the empty-bubble correction.)
        const grey = new Uint8Array(W * H);
        for (let i = 0, j = 0; j < grey.length; i += 4, j++) { const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]; grey[j] = r < g ? (r < b ? r : b) : (g < b ? g : b); }
        return { grey, W, H, rgba, useRed };
    }

    // ---------- corner markers ----------
    function findMarker(G, corner, T) {
        const { grey, W, H } = G;
        const wx = Math.round(W * 0.2), wy = Math.round(H * 0.15);
        const x0 = corner[0] ? W - wx : 0, y0 = corner[1] ? H - wy : 0;
        const pxmm = W / 210;
        const expect = 6 * pxmm;
        const seen = new Uint8Array(wx * wy);
        const found = [];
        T = T || 110;
        for (let yy = 0; yy < wy; yy++) for (let xx = 0; xx < wx; xx++) {
            const idx = yy * wx + xx;
            if (seen[idx] || grey[(y0 + yy) * W + x0 + xx] > T) continue;
            // flood fill this dark blob
            const stack = [idx]; seen[idx] = 1;
            let cnt = 0, sx = 0, sy = 0, minx = xx, maxx = xx, miny = yy, maxy = yy;
            while (stack.length) {
                const k = stack.pop(); const kx = k % wx, ky = (k - kx) / wx;
                cnt++; sx += kx; sy += ky;
                if (kx < minx) minx = kx; if (kx > maxx) maxx = kx; if (ky < miny) miny = ky; if (ky > maxy) maxy = ky;
                if (cnt > 40000) break;
                const nb = [k - 1, k + 1, k - wx, k + wx];
                for (let t = 0; t < 4; t++) {
                    const q = nb[t]; if (q < 0 || q >= seen.length) continue;
                    if ((t === 0 && kx === 0) || (t === 1 && kx === wx - 1)) continue;
                    if (seen[q]) continue;
                    const qx = q % wx, qy = (q - qx) / wx;
                    if (grey[(y0 + qy) * W + x0 + qx] > T) continue;
                    seen[q] = 1; stack.push(q);
                }
            }
            const bw = maxx - minx + 1, bh = maxy - miny + 1;
            if (cnt / (bw * bh) < 0.7) continue;
            // a marker cut by the edge of the scan (the scanner cropped the page): only its inner part is on the
            // picture. Its uncut side gives its size, and its inner edge gives where its centre really is.
            const cutY = corner[1] ? y0 + maxy >= H - 1 : y0 + miny <= 0, cutX = corner[0] ? x0 + maxx >= W - 1 : x0 + minx <= 0;
            let cx = x0 + sx / cnt, cy = y0 + sy / cnt, cut = false;
            if ((cutY || cutX) && !(cutY && cutX)) {
                const full = cutY ? bw : bh, part = cutY ? bh : bw;
                if (full < expect * 0.6 || full > expect * 1.6 || part < expect * 0.2 || part > full * 1.05) continue;
                if (cutY) cy = corner[1] ? y0 + miny + (full - 1) / 2 : y0 + maxy - (full - 1) / 2;
                else cx = corner[0] ? x0 + minx + (full - 1) / 2 : x0 + maxx - (full - 1) / 2;
                cut = true;
            } else {
                if (bw < expect * 0.45 || bh < expect * 0.45 || bw > expect * 2.4 || bh > expect * 2.4) continue;
                if (Math.abs(bw - bh) / Math.max(bw, bh) > 0.35) continue;
            }
            const dx = (corner[0] ? W - cx : cx), dy = (corner[1] ? H - cy : cy);
            const d = dx * dx + dy * dy;
            found.push({ x: cx, y: cy, d, size: cut ? Math.max(bw, bh) : (bw + bh) / 2, cut });
        }
        // a whole marker is preferred to a cut one, then the one nearest the corner. All of them are returned:
        // the caller drops a blob whose size does not match the other corners (e.g. the QR code's corner square
        // when the real marker is cut off by the page edge)
        found.sort((p, q) => (p.cut - q.cut) || (p.d - q.d));
        return found;
    }
    // one marker per corner: the 4 printed markers are the same size, so a blob far from the others' size is not one
    function pickMarkers(G) {
        // a light scan (low toner / contrast) prints the markers grey: a corner with no marker is looked at again
        // with a lighter limit (the size, square and filled checks still keep text and boxes out)
        const all = [[0, 0], [1, 0], [0, 1], [1, 1]].map(c => {
            for (const T of [110, 150, 185]) { const l = findMarker(G, c, T); if (l.length) return l; }
            return [];
        });
        if (!all.some(l => l.length)) return [null, null, null, null];
        // reference size: the size most corners agree on (any blob of any corner may set it; ties -> the larger)
        const sizes = all.flatMap(l => l.slice(0, 3).map(m => m.size));
        const votes = v => all.filter(l => l.some(m => Math.abs(m.size - v) <= v * 0.2)).length;
        let ref = 0, best = -1;
        sizes.forEach(v => { const n = votes(v); if (n > best || (n === best && v > ref)) { best = n; ref = v; } });
        return all.map(l => l.find(m => Math.abs(m.size - ref) <= ref * 0.2) || null);
    }

    // homography from 4 point pairs (page mm -> image px)
    function homography(src, dst) {
        const A = [], b = [];
        for (let i = 0; i < 4; i++) {
            const [x, y] = src[i], [u, v] = dst[i];
            A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
            A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
        }
        // Gaussian elimination
        for (let c = 0; c < 8; c++) {
            let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
            [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
            for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
        }
        const h = b.map((v, i) => v / A[i][i]);
        return (x, y) => { const w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
    }

    function readQR(G, map, lay) {
        if (typeof global.jsQR !== 'function') return null;
        const { rgba, W, H } = G;
        const tryRect = (x0, y0, x1, y1) => {
            x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
            const w = x1 - x0, h = y1 - y0; if (w < 20 || h < 20) return null;
            const data = new Uint8ClampedArray(w * h * 4);
            for (let y = 0; y < h; y++) data.set(rgba.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x1) * 4), y * w * 4);
            let r = global.jsQR(data, w, h, { inversionAttempts: 'dontInvert' });
            if (r && r.data) return r.data;
            // blurry / grey / bluish scan: clean black-and-white copy (Otsu threshold), then the same at 2x
            const bw = binarise(data, w, h);
            r = global.jsQR(bw, w, h, { inversionAttempts: 'attemptBoth' });
            if (r && r.data) return r.data;
            if (w * h < 700 * 700) { const up = upscale2(bw, w, h); r = global.jsQR(up, w * 2, h * 2, { inversionAttempts: 'dontInvert' }); if (r && r.data) return r.data; }
            // low-resolution scans (150 DPI): a smoothly enlarged copy often reads when the original does not
            for (const k of [1.5, 1.25, 2]) {
                if (w * h * k * k > 1600 * 1600) continue;
                const big = resample(data, w, h, k), W2 = Math.round(w * k), H2 = Math.round(h * k);
                r = global.jsQR(big, W2, H2, { inversionAttempts: 'attemptBoth' });
                if (r && r.data) return r.data;
            }
            return null;
        };
        const q = lay.qr, m = 4;
        const pts = [[q.x - m, q.y - m], [q.x + q.size + m, q.y - m], [q.x - m, q.y + q.size + m], [q.x + q.size + m, q.y + q.size + m]].map(([x, y]) => map(x, y));
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
        return tryRect(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
            || tryRect(W * 0.5, 0, W, H * 0.35);                         // wider look in the top-right area
    }

    // black-and-white copy of an RGBA crop (Otsu threshold on the darkest channel)
    function binarise(data, w, h) {
        const n = w * h, g = new Uint8Array(n), hist = new Array(256).fill(0);
        for (let i = 0, j = 0; j < n; i += 4, j++) { const v = Math.min(data[i], data[i + 1], data[i + 2]); g[j] = v; hist[v]++; }
        let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
        let sB = 0, wB = 0, best = 0, thr = 128;
        for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; thr = t; } }
        const out = new Uint8ClampedArray(n * 4);
        for (let j = 0, i = 0; j < n; j++, i += 4) { const v = g[j] <= thr ? 0 : 255; out[i] = out[i + 1] = out[i + 2] = v; out[i + 3] = 255; }
        return out;
    }
    // bilinear resize of an RGBA crop
    function resample(data, w, h, k) {
        const W2 = Math.round(w * k), H2 = Math.round(h * k), out = new Uint8ClampedArray(W2 * H2 * 4);
        for (let y = 0; y < H2; y++) {
            const sy = Math.min(h - 1.001, (y + 0.5) / k - 0.5), y0 = Math.max(0, Math.floor(sy)), fy = Math.max(0, sy - y0), y1 = Math.min(h - 1, y0 + 1);
            for (let x = 0; x < W2; x++) {
                const sx = Math.min(w - 1.001, (x + 0.5) / k - 0.5), x0 = Math.max(0, Math.floor(sx)), fx = Math.max(0, sx - x0), x1 = Math.min(w - 1, x0 + 1);
                const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4, o = (y * W2 + x) * 4;
                for (let ch = 0; ch < 3; ch++) out[o + ch] = (data[a + ch] * (1 - fx) + data[b + ch] * fx) * (1 - fy) + (data[c + ch] * (1 - fx) + data[d + ch] * fx) * fy;
                out[o + 3] = 255;
            }
        }
        return out;
    }
    function upscale2(data, w, h) {
        const W2 = w * 2, out = new Uint8ClampedArray(W2 * h * 2 * 4);
        for (let y = 0; y < h * 2; y++) for (let x = 0; x < W2; x++) { const s = ((y >> 1) * w + (x >> 1)) * 4, d = (y * W2 + x) * 4; out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = 255; }
        return out;
    }

    // darkness of a bubble compared with the paper just around it (0 = empty paper, 1 = black)
    function bubbleScore(G, map, pxmm, b) {
        const { grey, W, H } = G;
        const [cx, cy] = map(b.cx, b.cy);
        const r = b.r * pxmm;
        const rin = r * 0.62, ro1 = r * 1.3, ro2 = r * 1.75;
        let s = 0, n = 0; const ring = [];
        const R = Math.ceil(ro2);
        for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
            const d = Math.sqrt(dx * dx + dy * dy);
            const x = Math.round(cx + dx), y = Math.round(cy + dy);
            if (x < 0 || y < 0 || x >= W || y >= H) continue;
            const v = grey[y * W + x];
            if (d <= rin) { s += v; n++; }
            else if (d >= ro1 && d <= ro2) ring.push(v);
        }
        if (!n || !ring.length) return 0;
        ring.sort((a, c) => a - c);
        const paper = Math.max(60, ring[Math.floor(ring.length * 0.8)]);
        return Math.max(0, Math.min(1, 1 - (s / n) / paper));
    }

    // Is a numeric answer WRITTEN in its boxes? Ink inside the boxes (borders left out) of any digit column.
    function boxesWritten(G, map, pxmm, it) {
        const { grey, W, H } = G;
        const boxes = (it.boxes || []).filter(bx => !bx.sign);
        if (!boxes.length) return false;
        const px = (x, y) => { const [a, b] = map(x, y), ix = Math.round(a), iy = Math.round(b); return ix >= 0 && iy >= 0 && ix < W && iy < H ? grey[iy * W + ix] : 255; };
        // the scan can be a little off (crooked page, paper slip): find where the printed box borders really are — the
        // offset (up to ±1.2 mm) at which the box outlines are darkest — and look inside the boxes from there
        const edge = [];
        boxes.forEach(bx => {
            for (let t = 0.1; t <= 0.9; t += 0.1) {
                edge.push([bx.x + bx.w * t, bx.y], [bx.x + bx.w * t, bx.y + bx.h]);
                edge.push([bx.x, bx.y + bx.h * t], [bx.x + bx.w, bx.y + bx.h * t]);
            }
        });
        let best = { d: Infinity, dx: 0, dy: 0 };
        for (let dy = -1.2; dy <= 1.2001; dy += 0.15) for (let dx = -1.2; dx <= 1.2001; dx += 0.15) {
            let sum = 0; for (const [x, y] of edge) sum += px(x + dx, y + dy);
            if (sum < best.d) best = { d: sum, dx, dy };
        }
        return boxes.some(bx => {
            // inside the box, clear of its border (0.6 mm) and of the printed decimal point under it (0.9 mm)
            const vals = [];
            const x0 = bx.x + best.dx + 0.6, x1 = bx.x + best.dx + bx.w - 0.6, y0 = bx.y + best.dy + 0.6, y1 = bx.y + best.dy + bx.h - 0.9;
            for (let y = y0; y <= y1; y += 0.15) for (let x = x0; x <= x1; x += 0.15) vals.push(px(x, y));
            if (vals.length < 20) return false;
            const sorted = vals.slice().sort((a, b) => a - b), paper = Math.max(60, sorted[Math.floor(sorted.length * 0.9)]);
            const dark = vals.filter(v => v < paper * 0.55).length;
            return dark / vals.length > 0.06;
        });
    }
    // How well a layout fits the PRINTED circles of a sheet: the share of circle outlines that are inked where the
    // layout puts its bubbles (a wrong layout puts many of them on white paper or on text).
    function designScore(G, map, pxmm, lay, off) {
        const ox = (off && off.dx) || 0, oy = (off && off.dy) || 0;
        const { grey, W, H } = G;
        const all = []; (lay.items || []).forEach(it => it.bubbles.forEach(b => all.push(b)));
        if (!all.length) return 0;
        const stepN = Math.max(1, Math.floor(all.length / 500));
        let sum = 0, n = 0;
        const px = (x, y) => { const ix = Math.round(x), iy = Math.round(y); return ix >= 0 && iy >= 0 && ix < W && iy < H ? grey[iy * W + ix] : 255; };
        for (let i = 0; i < all.length; i += stepN) {
            const b = all[i], [cx, cy] = map(b.cx + ox, b.cy + oy), r = b.r * pxmm;
            const out = [], ring = [];
            for (let a = 0; a < 24; a++) {
                const c = Math.cos(a * Math.PI / 12), s = Math.sin(a * Math.PI / 12);
                ring.push(Math.min(px(cx + c * r * 0.88, cy + s * r * 0.88), px(cx + c * r, cy + s * r), px(cx + c * r * 1.12, cy + s * r * 1.12)));
                out.push(px(cx + c * r * 1.75, cy + s * r * 1.75));
            }
            out.sort((x, y) => x - y);
            const paper = Math.max(60, out[Math.floor(out.length * 0.8)]);
            sum += ring.filter(v => v < paper * 0.6).length / ring.length; n++;
        }
        return n ? sum / n : 0;
    }
    // questions whose bubbles are NOT printed on the sheet where this layout puts them (share of each bubble's
    // circle outline that is inked, as designScore; a printed question scores ~0.8+, an empty spot ~0)
    // The scan can be a little off in one part of the page (a corner marker cut off and worked out, a crooked
    // page): each column of questions is first lined up with its printed circles (one offset for the whole column,
    // up to ±1 mm, so a single question of another kind cannot pull it), then every question is scored there.
    function layoutMiss(G, map, pxmm, lay, scores) {
        const miss = [], cols = {};
        (lay.items || []).forEach(it => { const k = Math.round(it.x); (cols[k] = cols[k] || []).push(it); });
        Object.values(cols).forEach(items => {
            let best = { s: -1, dx: 0, dy: 0 };
            for (let dy = -1; dy <= 1.001; dy += 0.25) for (let dx = -1; dx <= 1.001; dx += 0.25) {
                const s = designScore(G, map, pxmm, { items }, { dx, dy });
                if (s > best.s + 1e-9 || (Math.abs(s - best.s) < 1e-9 && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy))) best = { s, dx, dy };
            }
            // a page a little stretched or bent (Dec 2026 Dharamshala scans): one offset for the whole column is then
            // off by a mm or more in its last rows. Each block of 8 rows is lined up again, up or down by up to ±1.25 mm from
            // the column's offset; a block is lined up by all its questions together, so one question of another kind
            // (no printed circles where this layout puts them) cannot pull it and is still listed.
            const byY = items.slice().sort((a, b) => a.y - b.y), blocks = [];
            for (let i = 0; i < byY.length; i += 8) blocks.push(byY.slice(i, i + 8));
            if (blocks.length > 1 && blocks[blocks.length - 1].length < 4) blocks[blocks.length - 2].push(...blocks.pop());
            blocks.forEach(bl => {
                let bb = { s: designScore(G, map, pxmm, { items: bl }, best), dx: best.dx, dy: best.dy };
                for (let dy = -1.25; dy <= 1.251; dy += 0.25) {      // up and down only: a stretched page moves rows, not columns
                    if (!dy) continue;
                    const s = designScore(G, map, pxmm, { items: bl }, { dx: best.dx, dy: best.dy + dy });
                    if (s > bb.s + 1e-9) bb = { s, dx: best.dx, dy: best.dy + dy };
                }
                // each question is then nudged on its own by up to 0.5 mm (well under the 4-5 mm between circles, so an
                // empty spot still scores ~0): in a block that mixes big numeric boxes with MCQ rows the boxes, with far more
                // circles, set the block's offset, and the MCQ rows can be ~0.75 mm off it (Dec 2026 LH-9 scans)
                const near = (it, o) => { let m = 0; for (let ey = -0.5; ey <= 0.501; ey += 0.25) for (let ex = -0.5; ex <= 0.501; ex += 0.25) m = Math.max(m, designScore(G, map, pxmm, { items: [it] }, { dx: o.dx + ex, dy: o.dy + ey })); return m; };
                bl.forEach(it => { const s = Math.max(near(it, best), near(it, bb)); if (scores) scores[it.q] = +s.toFixed(2); if (s < 0.45) miss.push(it.q); });
            });
        });
        return miss.sort((a, b) => a - b);
    }
    // the reader's layout of a saved OMR spec (same as readOnce makes it)
    function layoutOfSpec(spec, rollDigits, version) {
        return global.MinervaOMR.layout({ questions: questionsOfSpec(spec), numericDigits: spec.numericDigits, rollDigits, mcqLabels: spec.mcqLabels, version: version || 3 });
    }
    function questionsOfSpec(spec) {
        if (spec.types && global.MinervaOMR.questionsOf) return global.MinervaOMR.questionsOf(spec);
        const num = new Set((spec.numericQuestions || []).map(Number)), qs = [];
        for (let q = 1; q <= (spec.total || 0); q++) qs.push({ q, type: num.has(q) ? 'NUM' : 'MCQ' });
        return qs;
    }
    // question numbers whose kind (MCQ / one-or-more / numeric digits / matrix size) differs between two specs
    function qTypeDiff(a, b) {
        const sig = (spec) => { const m = {}; questionsOfSpec(spec).forEach(x => { m[x.q] = JSON.stringify([x.type, !!x.multi, x.digits || 0, x.decimals || 0, !!x.neg, x.rows || 0, x.cols || 0]); }); return m; };
        const A = sig(a), B = sig(b);
        return [...new Set(Object.keys(A).concat(Object.keys(B)))].map(Number).filter(q => A[q] !== B[q]).sort((x, y) => x - y);
    }

    // one choice from several bubbles; returns { value, status: 'ok' | 'blank' | 'multi' | 'faint', suggestion }
    function decide(scores, values, T) {
        const order = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]);
        const [s1, i1] = order[0], s2 = order[1] ? order[1][0] : 0;
        const filled = order.filter(([s]) => s >= T.filled);
        if (filled.length === 1) {
            if (s2 >= T.faint && s1 - s2 < 0.25) return { value: '', status: 'multi', suggestion: values[i1] };   // a second, rubbed-out looking mark
            return { value: values[i1], status: 'ok' };
        }
        if (filled.length > 1) return { value: '', status: 'multi', suggestion: s1 - s2 >= 0.3 ? values[i1] : '' };
        // one clear light mark (pencil / light pen) and every other bubble of the question empty: that is the answer
        if (s1 >= T.faint && s1 - s2 >= 0.12 && s2 < T.faint - 0.06) return { value: values[i1], status: 'ok', light: true };
        if (s1 >= T.faint) return { value: '', status: 'faint', suggestion: values[i1] };
        return { value: '', status: 'blank' };
    }

    // digit columns (numeric answers, roll numbers): filled from the left or the right both work
    function readDigits(cols, T) {
        const digits = cols.map(c => decide(c.scores, c.values, T));
        const doubtful = digits.find(d => d.status === 'multi' || d.status === 'faint');
        const used = digits.map((d, i) => d.status === 'ok' ? i : -1).filter(i => i >= 0);
        if (!used.length && !doubtful) return { value: '', status: 'blank' };
        if (doubtful) return { value: '', status: doubtful.status, suggestion: digits.map(d => d.value || d.suggestion || '').join('') };
        const gap = used[used.length - 1] - used[0] + 1 !== used.length;
        const joined = used.map(i => digits[i].value).join('');
        if (gap) return { value: '', status: 'gap', suggestion: joined };
        return { value: joined, status: 'ok' };
    }

    // MSC3|G|<short key>|<roll>|<digits>  (v3 sheets)   ·   MSC1|<branch>|<key id>|<roll>|<student id>|<digits>  (v2)
    function parseQR(text) {
        const p = String(text || '').split('|');
        if (p[0] === 'MSC3' && p.length >= 5) return { version: 3, branch: ({ G: 'GHUMARWIN', D: 'DHARAMSHALA' })[p[1]] || p[1], keyId: p[2], short: true, roll: p[3], studentId: '', rollDigits: parseInt(p[4], 10) || 10,
            series: /^[A-D]$/.test(p[5] || '') ? p[5] : '' };     // the series the sheet was printed for ('' on older sheets)
        if (p[0] === 'MSC1' && p.length >= 6) return { version: 2, branch: p[1], keyId: p[2], roll: p[3], studentId: p[4], rollDigits: parseInt(p[5], 10) || 10 };
        return null;
    }

    // ---------- one page ----------
    // getKey(keyId) -> answer key doc (with omr settings); guess -> optional fallback when the QR cannot be read:
    //   { candidates: [{ keyId, rollDigits }] } tried in turn, matched by the bubbled roll number.
    function rotate180(canvas) {
        const c = mkCanvas(canvas.width, canvas.height);
        const x = c.getContext('2d', { willReadFrequently: true }); x.translate(c.width, c.height); x.rotate(Math.PI); x.drawImage(canvas, 0, 0); return c;
    }

    async function readSheet(canvas, getKey, guess) {
        // landscape photo -> turn it upright first
        if (canvas.width > canvas.height * 1.15) {
            const c = mkCanvas(canvas.height, canvas.width);
            const x = c.getContext('2d', { willReadFrequently: true }); x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(canvas, 0, 0); canvas = c;
        }
        let res = await readOnce(canvas, getKey, guess);
        if (!res.qr) {                                                   // maybe fed upside down
            const flipped = rotate180(canvas);
            const res2 = await readOnce(flipped, getKey, guess);
            if (res2.qr) { res2.warnings.push('Sheet was upside down (turned automatically)'); res2.canvas = flipped; return res2; }
        }
        res.canvas = canvas;
        return res;
    }

    // ---- pattern questions (Exam Patterns): one or more correct, fixed-point numeric, matrix ----
    // one or more bubbles of one question / matrix row: every clearly filled one counts
    function decideMulti(scores, values, T) {
        const filled = [], faint = [];
        scores.forEach((s, i) => { if (s >= T.filled) filled.push(i); else if (s >= T.faint) faint.push(i); });
        if (filled.length) {
            if (faint.length) return { value: '', status: 'faint', suggestion: filled.concat(faint).sort((a, b) => a - b).map(i => values[i]).join('') };
            return { value: filled.map(i => values[i]).join(''), status: 'ok' };
        }
        const order = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]);
        const [s1, i1] = order[0], s2 = order[1] ? order[1][0] : 0;
        if (s1 >= T.faint && s1 - s2 >= 0.12 && s2 < T.faint - 0.06) return { value: values[i1], status: 'ok', light: true };
        if (s1 >= T.faint) return { value: '', status: 'faint', suggestion: faint.map(i => values[i]).join('') };
        return { value: '', status: 'blank' };
    }
    function readPatternItem(it, sc, labels, T) {
        if (it.type === 'MCQ') return decideMulti(sc, labels, T);
        if (it.type === 'MATRIX') {
            const parts = [], sugg = []; let doubt = '';
            for (let i = 0; i < it.rows; i++) {
                const idx = it.bubbles.map((b, j) => b.row === i ? j : -1).filter(j => j >= 0);
                const r = decideMulti(idx.map(j => sc[j]), idx.map(j => it.bubbles[j].value), T);
                const row = global.MinervaOMR.MATRIX_ROWS[i];
                if (r.status === 'ok') { parts.push(row + ':' + r.value); sugg.push(row + ':' + r.value); }
                else if (r.status !== 'blank') { doubt = r.status; if (r.suggestion) sugg.push(row + ':' + r.suggestion); }
            }
            if (doubt) return { value: '', status: doubt, suggestion: sugg.join(',') };
            return parts.length ? { value: parts.join(','), status: 'ok' } : { value: '', status: 'blank' };
        }
        // numeric in fixed point: columns 0..nd-1 (the last `dec` after the printed point), sign column -1
        const colOf = {};
        it.bubbles.forEach((b, i) => { (colOf[b.col] = colOf[b.col] || { scores: [], values: [] }); colOf[b.col].scores.push(sc[i]); colOf[b.col].values.push(b.value); });
        const dig = []; for (let d = 0; d < it.nd; d++) dig.push(decide(colOf[d].scores, colOf[d].values, T));
        let neg = false;
        if (it.neg) {
            const s = colOf[-1].scores[0];
            if (s >= T.filled) neg = true; else if (s >= T.faint) return { value: '', status: 'faint', suggestion: '-' + dig.map(x => x.value || x.suggestion || ' ').join('').trim() };
        }
        const bad = dig.find(x => x.status === 'multi' || x.status === 'faint');
        const ip = it.nd - it.dec, show = () => dig.map((x, i) => (i === ip && it.dec ? '.' : '') + (x.value || x.suggestion || '_')).join('');
        if (bad) return { value: '', status: bad.status, suggestion: (neg ? '-' : '') + show() };
        const used = dig.map((x, i) => x.status === 'ok' ? i : -1).filter(i => i >= 0);
        if (!used.length) return neg ? { value: '', status: 'faint', suggestion: '-' } : { value: '', status: 'blank' };
        const intUsed = used.filter(i => i < ip);
        if (intUsed.length && intUsed[intUsed.length - 1] - intUsed[0] + 1 !== intUsed.length) return { value: '', status: 'gap', suggestion: (neg ? '-' : '') + show() };
        // the whole number need not touch the printed point: "4 _ _ . 0 0" is 4.00 (Dec 2026: students write it both ways)
        const a = dig.slice(0, ip).map(x => x.value).join('') || '0', b = dig.slice(ip).map(x => x.value || '0').join('');
        const v = Number(a + (b ? '.' + b : ''));
        return { value: (neg && v !== 0 ? '-' : '') + String(v), status: 'ok' };
    }

    // force: { spec } = read again with another series' OMR settings (pattern papers: each series its own layout)
    async function readOnce(canvas, getKey, guess, force) {
        const G = toGrey(canvas);
        const res = { warnings: [], doubts: [], answers: {}, roll: '', qr: null, colourScan: G.useRed };
        const corners = pickMarkers(G);
        // one marker cut off by a crooked scan: a flat scan keeps the sheet a parallelogram, so it is where
        // the other three put it (TL + BR = TR + BL)
        const lost = corners.map((c, i) => c ? -1 : i).filter(i => i >= 0);
        if (lost.length === 1) {
            const [tl, tr, bl, br] = corners, i = lost[0];
            const est = (a, b, c) => ({ x: a.x + b.x - c.x, y: a.y + b.y - c.y, size: (a.size + b.size + c.size) / 3, estimated: true });
            corners[i] = i === 0 ? est(tr, bl, br) : i === 1 ? est(tl, br, bl) : i === 2 ? est(tl, br, tr) : est(tr, bl, tl);
            res.warnings.push('One corner marker is cut off in the scan — its position was worked out from the other three. Check the answers.');
        }
        if (corners.some(c => c && c.cut)) res.warnings.push('The scan cut off part of a corner marker (page edge) — its position was worked out from the part that is visible.');
        if (corners.some(c => !c)) { res.error = 'Corner markers not found (sheet cut, folded or not our OMR)'; return res; }
        const map = homography(MM_MARK_CENTERS, corners.map(c => [c.x, c.y]));
        const pxmm = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) / 188;
        res.map = map; res.pxmm = pxmm;
        // our corner markers are 6 mm squares 188 mm apart: a sheet whose corner dots are another size is not ours
        const real = corners.filter(c => !c.estimated && !c.cut).map(c => c.size / pxmm);
        const markersOk = real.length >= 2 && real.every(mm => mm > 4.8 && mm < 7.6);
        // QR position is the same on every sheet, so a temporary layout is enough to find it
        const probe = global.MinervaOMR.layout({ questions: [{ q: 1, type: 'MCQ' }], rollDigits: 10 });
        const qrText = readQR(G, map, probe);
        res.qr = parseQR(qrText);
        if (qrText && !res.qr) res.warnings.push('QR is not from a Minerva OMR sheet');
        let attempts = [];
        // qrKey: the QR's own key is gone (the paper was made again after the sheet was printed) — the student's current key
        if (res.qr) attempts = [{ keyId: (guess && guess.qrKey) || res.qr.keyId, rollDigits: res.qr.rollDigits, version: res.qr.version }];
        else {
            res.warnings.push('QR could not be read');
            if (!markersOk) { res.error = 'Not our OMR sheet (no QR and the corner marks do not match our sheet) — check the page'; res.notOurSheet = true; return res; }
            attempts = (guess && guess.candidates) || [];
        }
        for (const at of attempts) {
            const key = await getKey(at.keyId);
            if (!key || !key.omr) { res.error = `Answer key ${at.keyId.slice(0, 12)}… not found`; continue; }
            const spec = (force && force.spec) || key.omr;
            let qs;
            if (spec.types && global.MinervaOMR.questionsOf) qs = global.MinervaOMR.questionsOf(spec);      // a key made from an Exam Pattern
            else { const num = new Set((spec.numericQuestions || []).map(Number)); qs = []; for (let q = 1; q <= spec.total; q++) qs.push({ q, type: num.has(q) ? 'NUM' : 'MCQ' }); }
            const lay = global.MinervaOMR.layout({ questions: qs, numericDigits: spec.numericDigits, rollDigits: at.rollDigits, mcqLabels: spec.mcqLabels, version: at.version || 3 });
            res.specUsed = spec;
            // sheet-wide thresholds from how dark an empty bubble is on this scan
            const all = [];
            let itemScores = lay.items.map(it => it.bubbles.map(b => bubbleScore(G, map, pxmm, b)));
            let rollScores = lay.roll.bubbles.map(b => bubbleScore(G, map, pxmm, b));
            // printed letters / digits inside the bubbles (black print) make empty bubbles look a little dark:
            // learn how dark an EMPTY "A", "B", "7"… is on this sheet (median of that label) and take it away
            const labelOf = (it, b, i) => it.type === 'MCQ' ? 'M' + i : it.type === 'MATRIX' ? 'X' + b.value : b.value === '-' ? 'S-' : 'D' + b.value;
            const byLabel = {};
            lay.items.forEach((it, k) => it.bubbles.forEach((b, i) => (byLabel[labelOf(it, b, i)] = byLabel[labelOf(it, b, i)] || []).push(itemScores[k][i])));
            lay.roll.bubbles.forEach((b, i) => (byLabel['D' + b.value] = byLabel['D' + b.value] || []).push(rollScores[i]));
            const empty = {};
            // Few bubbles of a label (e.g. only the 4 roll columns hold a "2"): when the student's roll repeats that digit
            // (2627), the middle value was a FILLED bubble and the filled 2s were then taken as empty. Small groups use
            // their lightest bubble, never darker than a typical empty bubble of that kind (MCQ letters / digits).
            const typical = {};
            ['M', 'D'].forEach(t => { const v = Object.keys(byLabel).filter(k => k[0] === t).flatMap(k => byLabel[k]).sort((x, y) => x - y); typical[t] = v.length ? v[Math.floor(v.length * 0.5)] : 0; });
            if (lay.pattern) { typical.X = typical.M; typical.S = typical.D; }     // matrix letters / the "−" bubble (pattern sheets only)
            Object.keys(byLabel).forEach(k => {
                const v = byLabel[k].slice().sort((x, y) => x - y);
                // a quarter of the bubbles at most are filled overall (one per question), but ONE letter can be the
                // student's answer for most questions (all "C"): its middle value is then a filled bubble. Its middle
                // value is used only up to a little above a typical empty bubble of the whole sheet.
                empty[k] = v.length >= 12 ? Math.min(v[Math.floor(v.length * 0.5)], typical[k[0]] + 0.05) : Math.min(v[0], typical[k[0]]);
            });
            const adj = (s, k) => { const e = Math.min(0.6, empty[k] || 0); return e > 0.02 ? Math.max(0, (s - e) / (1 - e)) : s; };
            itemScores = lay.items.map((it, k) => it.bubbles.map((b, i) => adj(itemScores[k][i], labelOf(it, b, i))));
            rollScores = lay.roll.bubbles.map((b, i) => adj(rollScores[i], 'D' + b.value));
            itemScores.forEach(r => r.forEach(x => all.push(x)));
            const sorted = all.concat(rollScores).sort((a, b) => a - b);
            const base = sorted[Math.floor(sorted.length * 0.5)] || 0;
            const T = { faint: base + 0.16, filled: base + 0.32 };
            res.thresholds = T;
            // roll number
            const rollCols = [];
            for (let d = 0; d < lay.roll.digits; d++) rollCols.push({ scores: [], values: [] });
            lay.roll.bubbles.forEach((b, i) => { rollCols[b.col].scores.push(rollScores[i]); rollCols[b.col].values.push(b.value); });
            const roll = readDigits(rollCols, T);
            res.roll = roll.value; res.rollStatus = roll.status; res.rollSuggestion = roll.suggestion || '';
            if (!res.qr) {                                              // no QR: accept only if the bubbled roll belongs to this paper (anyRoll: student chosen by hand)
                // light ballpoint fills read as "faint": the darkest bubble of each column is used, but ONLY if that
                // exact roll belongs to a student who writes this paper (a random light pattern never matches one)
                const lightRoll = !roll.value && roll.status === 'faint' && /^\d+$/.test(roll.suggestion || '') ? roll.suggestion : '';
                // the full roll must be bubbled (a single stray digit is not a roll number)
                const okRoll = [roll.value, lightRoll].find(v => v && v.length === lay.roll.digits) || '';
                if (!guess.anyRoll && (!okRoll || !(guess.matchRoll && guess.matchRoll(okRoll, at.keyId)))) { res.error = 'QR could not be read and the roll number bubbles do not match a student of this room'; continue; }
                if (okRoll && okRoll !== roll.value) { res.roll = lightRoll; res.rollStatus = 'ok'; res.warnings.push(`Roll bubbles filled lightly — read as ${lightRoll}`); }
                res.error = null; res.matchedByRoll = true;
            }
            // series box (A B C D): '' when blank (old sheets have none: the seat's series is used then)
            res.series = ''; res.seriesStatus = 'none';
            if (lay.series) {
                const ss = lay.series.bubbles.map((b, i) => adj(bubbleScore(G, map, pxmm, b), 'M' + i));
                const r = decide(ss, lay.series.bubbles.map(b => b.value), T);
                res.series = r.status === 'ok' ? r.value : ''; res.seriesStatus = r.status; res.seriesSuggestion = r.suggestion || '';
                res._seriesFilled = lay.series.bubbles.filter((b, i) => ss[i] >= T.filled);
            }
            res.keyId = key.__id || at.keyId; res.layout = lay; res.key = key;
            res.filled = [];                                            // every bubble seen as filled (for the review picture)
            lay.items.forEach((it, k) => it.bubbles.forEach((b, i) => { if (itemScores[k][i] >= T.filled) res.filled.push(b); }));
            lay.roll.bubbles.forEach((b, i) => { if (rollScores[i] >= T.filled) res.filled.push(b); });
            (res._seriesFilled || []).forEach(b => res.filled.push(b)); delete res._seriesFilled;
            lay.items.forEach((it, k) => {
                const sc = itemScores[k];
                let r;
                if (it.multi || it.type === 'MATRIX' || (it.type === 'NUM' && it.nd !== undefined)) r = readPatternItem(it, sc, lay.labels, T);
                else if (it.type === 'MCQ') r = decide(sc, lay.labels, T);
                else {
                    const cols = []; for (let d = 0; d < lay.numericDigits; d++) cols.push({ scores: [], values: [] });
                    it.bubbles.forEach((b, i) => { cols[b.col].scores.push(sc[i]); cols[b.col].values.push(b.value); });
                    r = readDigits(cols, T);
                    if (r.value) r.value = String(parseInt(r.value, 10));
                }
                if (r.status === 'ok') {
                    res.answers[it.q] = r.value;
                    if (r.light) { (res.lightQs = res.lightQs || []).push(it.q); const b = it.bubbles[lay.labels.indexOf(r.value)]; if (b) res.filled.push(b); }   // ringed in the picture too
                }
                else if (r.status !== 'blank') res.doubts.push({ q: it.q, type: it.type, reason: r.status, suggestion: r.suggestion || '' });
                // numeric answer written in the boxes but no digit bubbled: the checker reads the boxes and types it
                else if (it.type === 'NUM' && boxesWritten(G, map, pxmm, it)) res.doubts.push({ q: it.q, type: 'NUM', reason: 'written', suggestion: '' });
            });
            if (res.lightQs && res.lightQs.length) res.warnings.push(`${res.lightQs.length} answer(s) filled lightly (pencil / light pen) were taken as marked: Q${res.lightQs.slice(0, 12).join(', Q')}${res.lightQs.length > 12 ? '…' : ''}`);
            break;
        }
        // a paper made from an Exam Pattern: each series can have its own OMR layout. The SERIES the student bubbled
        // decides the answer key (OMR Checking); the layout the sheet is PRINTED with decides where the answers are.
        // They differ on sheets printed for the wrong series (Dec 2026: Series A sheets given to Series B/C students),
        // so the printed design is found from where the printed circles really are, never from the series box.
        // read with another key than the QR's own (qrKey: the QR's key is gone — paper made again after printing):
        // every question's bubbles must be printed where this key's layout expects them; questions that are not are listed
        if (guess && guess.qrKey && res.layout && !res.error) res.layoutMiss = layoutMiss(G, map, pxmm, res.layout, (res.layoutScores = {}));
        const specs = !force && res.key && res.key.omr && res.key.omr.seriesSpecs;
        // the same layout? (a key's own omr also carries the list of every series' layout: left out of the comparison)
        const lay1 = (o) => { const c = { ...(o || {}) }; delete c.seriesSpecs; return JSON.stringify(c); };
        if (specs && res.layout && !res.error && Object.keys(specs).some(L => lay1(specs[L]) !== lay1(res.specUsed))) {
            const rd = res.layout.roll.digits, ver = res.layout.version || 3;
            const cur = { spec: res.specUsed, s: designScore(G, map, pxmm, res.layout) };
            let best = cur; const seen = new Set([lay1(res.specUsed)]);
            for (const L of Object.keys(specs).sort()) {
                const k = lay1(specs[L]); if (seen.has(k)) continue; seen.add(k);
                const lay = layoutOfSpec(specs[L], rd, ver); if (!lay.fits) continue;
                const s = designScore(G, map, pxmm, lay);
                if (s > best.s) best = { spec: specs[L], s };
            }
            let out = res;
            if (best !== cur && best.s - cur.s > 0.12) {
                const again = await readOnce(canvas, getKey, guess, { spec: best.spec });
                if (!again.error) out = again;
            }
            const printed = lay1(out.specUsed);
            out.printedAs = Object.keys(specs).sort().find(L => lay1(specs[L]) === printed) || 'A';
            if (out !== res) out.warnings.push(`Sheet printed with the Series ${out.printedAs} design — read with that design`);
            // questions whose kind differs between the printed design and each other series (checked once the series is known)
            out.designDiff = {};
            Object.keys(specs).forEach(L => { if (lay1(specs[L]) !== printed) { const d = qTypeDiff(out.specUsed, specs[L]); if (d.length) out.designDiff[L] = d; } });
            return out;
        }
        return res;
    }

    // small picture of the sheet for the review screen
    function thumbnail(canvas, width) {
        const w = width || 900, h = Math.round(canvas.height * w / canvas.width);
        const c = mkCanvas(w, h);
        c.getContext('2d').drawImage(canvas, 0, 0, w, h);
        return { url: c.toDataURL('image/jpeg', 0.7), w, h, scale: w / canvas.width };
    }

    // marks, same rules as the evaluator: per range correct / wrong / unattempted marks, bonus questions
    // (DROP = question removed: no marks, not in the total; overrides[q] = marks set by hand)
    function score(key, answers, bonusConfig, overrides) {
        const ans = key.answers || {}, bonus = bonusConfig || key.bonusConfig || {}, ovr = overrides || {};
        const out = { obt: 0, max: 0, right: 0, wrong: 0, blank: 0, subjects: {} };
        const cm = global.ExamScore ? global.ExamScore.choiceMap(bonusConfig ? { ...key, bonusConfig: bonus } : key, answers, ovr) : null;   // choice questions
        (key.structure || []).forEach(st => {
            const sub = (st.subject || 'PAPER').toUpperCase();
            const S = out.subjects[sub] || (out.subjects[sub] = { obt: 0, max: 0, attempted: 0, correct: 0, wrong: 0 });
            const pos = st.correctMarks !== undefined ? Number(st.correctMarks) : 4;
            const neg = st.wrongMarks !== undefined ? Number(st.wrongMarks) : -1;
            const un = st.unattemptedMarks !== undefined ? Number(st.unattemptedMarks) : 0;
            for (let q = st.start; q <= st.end; q++) {
                const pm = global.ExamScore && global.ExamScore.markOf ? global.ExamScore.markOf(st, ans[q], answers[q]) : null;   // pattern question types (null: as before)
                const r = answers[q], att = pm ? pm.at : r !== undefined && r !== '';
                const ok = pm ? pm.ok : att && String(r).trim() === String(ans[q]).trim();
                const b = bonus[q] || 'NONE';
                if (b === 'DROP') continue;
                let m;
                if (b === 'ALL') m = pos;
                else if (b === 'ATTEMPTED') m = att ? pos : un;
                else m = pm ? pm.m : !att ? un : (ok ? pos : neg);
                const ov = ovr[q];
                if (ov !== undefined && ov !== null && String(ov).trim() !== '' && !isNaN(Number(ov))) m = Number(ov);
                const ch = cm && cm[q];
                if (ch && !ch.count) { if (!att) out.blank++; else { S.attempted++; if (ok) { out.right++; S.correct++; } else { out.wrong++; S.wrong++; } } continue; }
                if (ch && ch.mark !== undefined) m = ch.mark;
                if (!att) out.blank++; else { S.attempted++; if (ok) { out.right++; S.correct++; } else { out.wrong++; S.wrong++; } }
                S.obt += m; S.max += pos; out.obt += m; out.max += pos;
            }
        });
        return out;
    }

    // draw what was read on a small copy of the sheet (green = read, orange = doubt)
    function annotate(res, width) {
        const c = annotateCanvas(res, width);
        return c ? c.toDataURL('image/jpeg', 0.72) : null;
    }
    // same picture inside a worker (OffscreenCanvas has no toDataURL)
    async function annotateAsync(res, width) {
        const c = annotateCanvas(res, width); if (!c) return null;
        if (c.toDataURL) return c.toDataURL('image/jpeg', 0.72);
        const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
        return new FileReaderSync().readAsDataURL(blob);
    }
    function annotateCanvas(res, width) {
        const src = res.canvas; if (!src) return null;
        const w = width || 1000, k = w / src.width, h = Math.round(src.height * k);
        const c = mkCanvas(w, h);
        const x = c.getContext('2d'); x.drawImage(src, 0, 0, w, h);
        if (res.layout && res.map) {
            const lay = res.layout, P = (b) => { const [u, v] = res.map(b.cx, b.cy); return [u * k, v * k]; }, rad = (b) => b.r * res.pxmm * k * 1.25;
            const ring = (b, col) => { const [u, v] = P(b); x.strokeStyle = col; x.lineWidth = Math.max(1.5, w / 600); x.beginPath(); x.arc(u, v, rad(b), 0, 7); x.stroke(); };
            const doubtQ = new Set(res.doubts.map(d => d.q));
            lay.items.forEach(it => {
                if (!doubtQ.has(it.q)) return;
                const xs = it.bubbles.map(b => P(b)), r0 = rad(it.bubbles[0]);
                const minx = Math.min(...xs.map(p => p[0])) - r0, maxx = Math.max(...xs.map(p => p[0])) + r0;
                const miny = Math.min(...xs.map(p => p[1])) - r0, maxy = Math.max(...xs.map(p => p[1])) + r0;
                x.fillStyle = 'rgba(245,158,11,0.30)'; x.fillRect(minx - r0 * 2.2, miny, maxx - minx + r0 * 2.2, maxy - miny);
            });
            (res.filled || []).forEach(b => ring(b, '#16a34a'));
        }
        return c;
    }

    // what a worker sends back: plain data only (no canvas, no functions)
    function plain(res) {
        return { error: res.error || '', warnings: res.warnings || [], doubts: res.doubts || [], answers: res.answers || {}, roll: res.roll || '',
            rollStatus: res.rollStatus, rollSuggestion: res.rollSuggestion || '', qr: res.qr || null, keyId: res.keyId || '',
            series: res.series || '', seriesStatus: res.seriesStatus || 'none', seriesSuggestion: res.seriesSuggestion || '',
            matchedByRoll: !!res.matchedByRoll, colourScan: !!res.colourScan, hasLayout: !!res.layout, ...(res.printedAs ? { printedAs: res.printedAs, designDiff: res.designDiff || {} } : {}), ...(res.layoutMiss ? { layoutMiss: res.layoutMiss } : {}) };
    }
    // a page picture (ImageBitmap) -> canvas the reader can use
    function bitmapCanvas(bmp) {
        const c = mkCanvas(bmp.width, bmp.height);
        const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0);
        return c;
    }

    global.MinervaOMRReader = { fileToImages, readSheet, thumbnail, parseQR, score, annotate, annotateAsync, plain, bitmapCanvas, mkCanvas, VERSION: 2 };
})(typeof window !== 'undefined' ? window : globalThis);
