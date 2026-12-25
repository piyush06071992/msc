// Import an online paper from mp.minerva.academy. In the Minerva app (2.10.2+) the app fetches every subject's
// questions by itself (mp-autopilot.js "questions" plan) and hands them back here; on a laptop the "questions?groupBy=…"
// answer of Exam review can be pasted (F12 → Network → right-click the row → Copy → Copy response). No login or token is kept here.
// Each question (text + formulas + options + pictures) is drawn into one picture, the same kind of picture a PDF crop
// makes, and saved through the page's own save (online-paper.html). Questions are matched by subject and order.
// The text from mp is cleaned first: only plain formatting tags and https pictures are kept (no scripts, no links).
(function () {
    const KATEX = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/';
    const H2I = 'https://cdn.jsdelivr.net/npm/html-to-image@1.11.11/dist/html-to-image.js';
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const OPT = ['A', 'B', 'C', 'D'];

    let libs = null;
    function loadLibs() {
        if (libs) return libs;
        const js = (src) => new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load ' + src)); document.head.appendChild(s); });
        const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = KATEX + 'katex.min.css'; css.crossOrigin = 'anonymous'; document.head.appendChild(css);
        libs = js(KATEX + 'katex.min.js').then(() => Promise.all([js(KATEX + 'contrib/auto-render.min.js'), js(H2I)]))
            .then(() => document.fonts && document.fonts.ready);
        libs.catch(() => { libs = null; });
        return libs;
    }

    // ---------- read the copied answer ----------
    const TYPE_OK = { MCQ: ['SINGLE'], SCQ: ['SINGLE'], SINGLE: ['SINGLE'], MSQ: ['MULTI'], MULTI: ['MULTI'], MULTIPLE: ['MULTI'],
        NUMERIC: ['INTEGER', 'DECIMAL'], INTEGER: ['INTEGER', 'DECIMAL'], DECIMAL: ['DECIMAL', 'INTEGER'] };
    function parse(text) {
        let j; try { j = JSON.parse(String(text || '').trim()); } catch (e) { throw new Error('This is not the copied answer (not JSON). Copy the response of the "questions?groupBy=…" row again.'); }
        const notes = [];
        let data = j && (j.data || j);
        // fetched by the app: { minervaMp, subjects: [{ subject, tail, examId, data | error }] }
        if (j && j.minervaMp && Array.isArray(j.subjects)) {
            data = {};
            j.subjects.forEach(r => {
                if (r && r.data && typeof r.data === 'object') Object.keys(r.data).forEach(k => { data[k] = Object.assign(data[k] || {}, r.data[k]); });
                else if (r) notes.push(`❌ ${esc(r.subject)}${r.tail ? ' (' + esc(r.tail) + ')' : ''}: ${esc(r.error || 'not fetched')}. Crop it from the PDF.`);
            });
        }
        if (!data || typeof data !== 'object') throw new Error('No questions found in the copied answer.');
        const bySubject = {};
        Object.defineProperty(bySubject, '_notes', { value: notes, enumerable: false });
        Object.keys(data).forEach(subj => {
            const secs = data[subj]; if (!secs || typeof secs !== 'object') return;
            const list = [];
            Object.keys(secs).forEach(sec => { (Array.isArray(secs[sec]) ? secs[sec] : []).forEach(q => { if (q && typeof q === 'object' && q.questionText != null) list.push(q); }); });
            list.sort((a, b) => (a.sectionOrder || 0) - (b.sectionOrder || 0) || (a.questionNumber || a.seq || 0) - (b.questionNumber || b.seq || 0));
            if (list.length) bySubject[subj] = list;
        });
        if (!Object.keys(bySubject).length) throw new Error('No questions found.' + (notes.length ? ' ' + notes.join(' ').replace(/<[^>]+>/g, '') : ''));
        return bySubject;
    }

    // match: i-th question of a subject on mp -> i-th question of that subject in this paper
    function match(bySubject, qs, SK) {
        const out = [], notes = (bySubject._notes || []).slice();
        Object.keys(bySubject).forEach(subj => {
            const mine = qs.filter(q => SK(q.subject) === SK(subj));
            const theirs = bySubject[subj];
            if (!mine.length) { notes.push(`⚠️ ${esc(subj)}: this paper has no ${esc(subj)} questions, skipped.`); return; }
            if (mine.length !== theirs.length) notes.push(`⚠️ ${esc(subj)}: mp has ${theirs.length} questions, this paper expects ${mine.length}. Only the first ${Math.min(mine.length, theirs.length)} are matched: check them.`);
            for (let i = 0; i < Math.min(mine.length, theirs.length); i++) {
                const q = mine[i], m = theirs[i], t = String(m.type || '').toUpperCase().replace(/[^A-Z]/g, '');
                const ok = !TYPE_OK[t] || TYPE_OK[t].includes(q.type);
                out.push({ n: q.n, q, m, problem: ok ? '' : `type on mp is ${m.type}, this paper expects ${q.type}` });
            }
        });
        return { list: out, notes };
    }

    // the key on mp, in this site's form (A–D for single correct, the number for numeric)
    function keyOf(m) {
        const v = String(m.correctOption == null ? '' : m.correctOption).trim();
        return /^[A-D](\s*,\s*[A-D])*$/i.test(v) ? v.toUpperCase().replace(/\s+/g, '') : v;
    }

    // ---------- clean the text: plain formatting and https pictures only ----------
    const KEEP = new Set(['BR', 'B', 'STRONG', 'I', 'EM', 'U', 'SUB', 'SUP', 'P', 'DIV', 'SPAN', 'IMG', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'UL', 'OL', 'LI']);
    function clean(html) {
        const doc = new DOMParser().parseFromString('<div>' + String(html || '') + '</div>', 'text/html');
        const root = doc.body.firstChild;
        (function walk(el) {
            [...el.childNodes].forEach(n => {
                if (n.nodeType === 3) return;
                if (n.nodeType !== 1 || ['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META'].includes(n.tagName)) { n.remove(); return; }
                walk(n);
                if (!KEEP.has(n.tagName)) { while (n.firstChild) n.parentNode.insertBefore(n.firstChild, n); n.remove(); return; }
                const src = n.tagName === 'IMG' ? n.getAttribute('src') || '' : '';
                const w = n.getAttribute('width') || '';
                [...n.attributes].forEach(a => n.removeAttribute(a.name));
                if (n.tagName === 'IMG') {
                    if (!/^https:\/\//i.test(src)) { n.remove(); return; }
                    n.setAttribute('src', src); n.setAttribute('crossorigin', 'anonymous');
                    const px = parseInt(w, 10); n.style.maxWidth = '100%'; n.style.display = 'block'; n.style.margin = '6px 0'; if (px > 0) n.style.width = Math.min(px, 800) + 'px';
                }
            });
        })(root);
        return root.innerHTML;
    }
    const imgTag = (u) => /^https:\/\//i.test(String(u || '')) ? `<img src="${esc(u)}" crossorigin="anonymous" style="max-width:100%;display:block;margin:6px 0">` : '';
    // a question number typed into the text on mp ("11. If …") is not part of the question
    const noNumber = (h) => String(h || '').replace(/^\s*(Q\.?\s*)?\d{1,3}\s*[.)]\s+/i, '');

    // ---------- draw one question into a picture ----------
    const W = 860, FONT = 20;                // css px; drawn at 2x. FONT px is taken as 12 pt for the exam screen's text size
    async function render(m) {
        await loadLibs();
        // drawn off screen inside a holder: the captured box itself keeps a normal position
        const holder = document.createElement('div');
        holder.style.cssText = 'position:fixed;left:-20000px;top:0;';
        const box = document.createElement('div');
        box.style.cssText = `display:inline-block;max-width:${W}px;padding:14px 18px;background:#fff;color:#000;font:${FONT}px/1.55 "Times New Roman",Times,serif;`;
        const o = m.options || {};
        const opts = OPT.map(k => ({ k, t: o['option' + k], img: o['option' + k + 'Img'] })).filter(x => (x.t != null && String(x.t).trim() !== '') || x.img);
        box.innerHTML = `<div>${clean(noNumber(m.questionText))}${imgTag(m.questionImg || m.questionTextImg)}</div>` +
            (opts.length ? `<div style="margin-top:10px">${opts.map(x => `<div style="display:flex;gap:10px;margin:6px 0"><b style="min-width:34px">(${x.k})</b><div style="flex:1">${clean(x.t || '')}${imgTag(x.img)}</div></div>`).join('')}</div>` : '');
        holder.appendChild(box); document.body.appendChild(holder);
        try {
            window.renderMathInElement(box, { throwOnError: false, strict: 'ignore',
                delimiters: [{ left: '$$', right: '$$', display: false }, { left: '\\(', right: '\\)', display: false }, { left: '\\[', right: '\\]', display: true }, { left: '$', right: '$', display: false }] });
            // every picture must load (and be allowed to be copied); otherwise this question is cropped by hand
            const bad = [];
            await Promise.all([...box.querySelectorAll('img')].map(im => im.complete && im.naturalWidth ? null : new Promise(r => {
                const t = setTimeout(() => { bad.push(im.src); r(); }, 15000);
                im.onload = () => { clearTimeout(t); r(); }; im.onerror = () => { clearTimeout(t); bad.push(im.src); r(); };
            })));
            if (bad.length) throw new Error('a picture in this question could not be loaded');
            const c = await window.htmlToImage.toCanvas(box, { pixelRatio: 2, backgroundColor: '#ffffff', cacheBust: false });
            c._ppt = 2 * FONT / 12;
            return c;
        } finally { holder.remove(); }
    }

    // ---------- the window ----------
    // preset: the questions the app fetched (JSON text): no paste box, checked at once
    function open(ctx, preset) {
        let el = document.getElementById('mp-import');
        if (!el) {
            el = document.createElement('div'); el.id = 'mp-import';
            el.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.75);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
            document.body.appendChild(el);
        }
        el.innerHTML = `<div style="background:#fff;border-radius:18px;max-width:640px;width:100%;max-height:92vh;overflow:auto;padding:18px;font-family:system-ui,sans-serif">
            <div style="font-weight:900;font-size:16px;color:#1e1b4b">📥 Questions from mp.minerva.academy</div>
            <ol style="font-size:13px;font-weight:600;color:#334155;padding-left:18px;line-height:1.6">
                <li>In Chrome, open the test on mp.minerva.academy → <b>Exam review</b>.</li>
                <li>Press <b>F12</b> → <b>Network</b> → <b>Fetch/XHR</b>, then reload the page.</li>
                <li>Right-click the row <b>questions?groupBy=…</b> → <b>Copy</b> → <b>Copy response</b>.</li>
                <li>Paste it below (or open a saved .json file) → <b>Check</b>.</li>
            </ol>
            <textarea id="mpi-text" placeholder="Paste here" style="width:100%;height:120px;border:2px solid #c7d2fe;border-radius:10px;padding:8px;font:12px monospace"></textarea>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
                <label style="cursor:pointer;background:#e0e7ff;color:#3730a3;border-radius:10px;padding:8px 12px;font-weight:900;font-size:12px">📂 Open .json file<input type="file" id="mpi-file" accept=".json,application/json,text/plain" hidden></label>
                <button id="mpi-check" style="border:0;background:#4338ca;color:#fff;border-radius:10px;padding:8px 14px;font-weight:900;font-size:12px;cursor:pointer">Check</button>
                <button id="mpi-close" style="border:0;background:#f1f5f9;color:#334155;border-radius:10px;padding:8px 14px;font-weight:900;font-size:12px;cursor:pointer;margin-left:auto">Close</button>
            </div>
            <div id="mpi-out" style="margin-top:12px;font-size:13px;font-weight:600;color:#334155"></div></div>`;
        const $ = (id) => document.getElementById(id), out = $('mpi-out');
        if (preset) {
            el.querySelector('ol').outerHTML = '<div style="font-size:13px;font-weight:700;color:#15803d;margin:8px 0">✅ The app fetched the questions from mp.minerva.academy. Check below, then save.</div>';
            $('mpi-text').value = preset; $('mpi-text').style.display = 'none'; $('mpi-file').parentNode.style.display = 'none'; $('mpi-check').style.display = 'none';
        }
        let busy = false;
        $('mpi-close').onclick = () => { if (!busy) el.remove(); };
        $('mpi-file').onchange = async (e) => { const f = e.target.files[0]; if (f) $('mpi-text').value = await f.text(); };
        $('mpi-check').onclick = () => {
            let r; try { r = match(parse($('mpi-text').value), ctx.qs, ctx.SK); } catch (e) { out.innerHTML = `<div style="color:#b91c1c">❌ ${esc(e.message)}</div>`; return; }
            const usable = r.list.filter(x => !x.problem);
            const had = usable.filter(x => ctx.doc()[x.n]).length;
            const keyDiff = usable.filter(x => { const k = ctx.key()[x.n]; return k != null && String(k).toUpperCase().replace(/\s+/g, '') !== keyOf(x.m).toUpperCase(); }).map(x => 'Q' + x.n);
            const noKey = usable.filter(x => ctx.key()[x.n] == null).length;
            out.innerHTML = `<div>✅ ${usable.length} question${usable.length === 1 ? '' : 's'} matched: ${[...new Set(usable.map(x => x.q.subject))].map(esc).join(', ')} (Q${usable.length ? usable[0].n : '–'}–Q${usable.length ? usable[usable.length - 1].n : '–'}).</div>
                ${r.notes.map(t => `<div style="color:#b45309">${t}</div>`).join('')}
                ${r.list.filter(x => x.problem).map(x => `<div style="color:#b45309">⚠️ Q${x.n}: ${esc(x.problem)}, skipped.</div>`).join('')}
                ${keyDiff.length ? `<div style="color:#b91c1c">🔑 The saved answer key differs from mp at ${keyDiff.join(', ')}. Check the key.</div>` : ''}
                ${noKey ? `<div style="color:#b45309">🔑 ${noKey} of these questions have no saved answer key yet.</div>` : ''}
                ${had ? `<label style="display:block;margin-top:6px"><input type="checkbox" id="mpi-over"> Replace the ${had} question${had === 1 ? '' : 's'} already saved</label>` : ''}
                <button id="mpi-go" ${usable.length ? '' : 'disabled'} style="margin-top:10px;border:0;background:#15803d;color:#fff;border-radius:10px;padding:10px 16px;font-weight:900;font-size:13px;cursor:pointer">📥 Make the pictures and save</button>
                <div id="mpi-prog" style="margin-top:8px"></div>`;
            const go = $('mpi-go'); if (!go) return;
            go.onclick = async () => {
                const over = !!($('mpi-over') && $('mpi-over').checked);
                const todo = usable.filter(x => over || !ctx.doc()[x.n]);
                if (!todo.length) { $('mpi-prog').textContent = 'Nothing to do: all these questions are already saved.'; return; }
                busy = true; go.disabled = true; $('mpi-check').disabled = true;
                const prog = $('mpi-prog'), bad = [];
                let ok = 0;
                try { prog.textContent = '⏳ Loading the formula tools…'; await loadLibs(); }
                catch (e) { prog.innerHTML = `<span style="color:#b91c1c">❌ ${esc(e.message)}</span>`; busy = false; go.disabled = false; $('mpi-check').disabled = false; return; }
                for (const x of todo) {
                    prog.textContent = `⏳ Q${x.n} (${ok + bad.length + 1} of ${todo.length})…`;
                    try {
                        const c = await render(x.m);
                        await ctx.save(x.n, c, { quesId: x.m.quesId || null, id: x.m.id || null, examId: x.m.examId || null });
                        ok++;
                    } catch (e) { console.error('[mp-import] Q' + x.n, e); bad.push(`Q${x.n} (${e.message})`); }
                }
                busy = false;
                prog.innerHTML = `✅ Saved ${ok} picture${ok === 1 ? '' : 's'}.` + (bad.length ? `<div style="color:#b91c1c">❌ Not saved, crop these from the PDF: ${bad.map(esc).join(', ')}</div>` : '') +
                    `<div style="color:#475569;margin-top:4px">Look through the saved questions on the right before the exam.</div>`;
                if (ctx.done) ctx.done();
            };
        };
        if (preset) $('mpi-check').click();
    }

    window.MinervaMpImport = { open, parse, match, keyOf, clean, render };
})();
