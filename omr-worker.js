// =====================================================================================
// OMR READER WORKER — reads one sheet picture off the page's main thread (omr-check.js starts
// a few of these, one per spare CPU core). Same reader code as the page (omr-reader.js), so the
// results are exactly the same; it only runs in parallel and keeps running in a hidden tab.
//
// page -> worker  { t: 'init', jsqr }                       load the libraries
//                 { t: 'read', id, bmp, guess: { cands, rds: [roll lengths] } | null }
// worker -> page  { t: 'ask', rid, what: 'key' | 'rolls', arg }   (answer key / rolls of this room)
// page -> worker  { t: 'answer', rid, value }
// worker -> page  { t: 'done', id, res, img } | { t: 'fail', id, why }
// =====================================================================================
/* global importScripts, MinervaOMRReader */
let ready = null, rid = 0;
const waiting = new Map(), keys = new Map();
let rollsP = null;

function ask(what, arg) {
    return new Promise(res => { const n = ++rid; waiting.set(n, res); postMessage({ t: 'ask', rid: n, what, arg }); });
}
const getKey = (id) => { if (!keys.has(id)) keys.set(id, ask('key', id)); return keys.get(id); };

async function read(m) {
    const canvas = MinervaOMRReader.bitmapCanvas(m.bmp);
    if (m.bmp.close) m.bmp.close();
    let res = await MinervaOMRReader.readSheet(canvas, getKey, null);
    // no readable QR: try this date's papers, matched by the bubbled roll number of a student here
    if (!res.qr && !String(res.error || '').startsWith('Corner') && m.guess && m.guess.cands && m.guess.cands.length) {
        if (!rollsP) rollsP = ask('rolls').then(o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, new Set(v)])));
        const ro = await rollsP;
        const cands = m.guess.cands, rds = m.guess.rds || [m.guess.rd];
        res = await MinervaOMRReader.readSheet(res.canvas || canvas, getKey, {
            candidates: cands.flatMap(k => rds.flatMap(rd => [{ keyId: k, rollDigits: rd, version: 3 }, { keyId: k, rollDigits: rd, version: 2 }])),
            matchRoll: (roll, keyId) => !!(ro[keyId] && ro[keyId].has(roll))
        });
        if (!res.layout && !res.error) res.error = 'QR could not be read';
    }
    const img = await MinervaOMRReader.annotateAsync(res, 1000);
    const out = MinervaOMRReader.plain(res);
    res.canvas = null;
    return { out, img };
}

onmessage = async (e) => {
    const m = e.data || {};
    if (m.t === 'init') {
        ready = (async () => {
            importScripts(m.jsqr, 'omr-sheet.js?v=' + (m.v || 1), 'exam-score.js?v=' + (m.v || 1), 'omr-reader.js?v=' + (m.v || 1));
            if (typeof OffscreenCanvas === 'undefined') throw new Error('OffscreenCanvas not supported');
        })();
        try { await ready; postMessage({ t: 'ready' }); } catch (err) { postMessage({ t: 'broken', why: String(err && err.message || err) }); }
        return;
    }
    if (m.t === 'answer') { const f = waiting.get(m.rid); if (f) { waiting.delete(m.rid); f(m.value); } return; }
    if (m.t === 'reset') { keys.clear(); rollsP = null; return; }
    if (m.t === 'read') {
        try { await ready; const { out, img } = await read(m); postMessage({ t: 'done', id: m.id, res: out, img }); }
        catch (err) { postMessage({ t: 'fail', id: m.id, why: String(err && err.message || err) }); }
    }
};
