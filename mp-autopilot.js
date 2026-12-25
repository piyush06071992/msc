// =====================================================================================================
// MINERVA APP: download a paper on mp.minerva.academy by itself (app 2.7+)
// The teacher's upload card (teacher-exam.html) hands this script and a plan to the Android app, which runs
// it on mp.minerva.academy while a paper is awaited. It does what the teacher would do by hand:
//   Exams -> search the paper code -> the row of the teacher's subject -> Download ->
//   sets (SET-A.., as many series as asked; "Generate SET-X" for a set not generated yet) -> Question Paper + Answer Key -> template (Classic for the first
//   subject: title page; Minimal for the others) ->
//   option style -> question start number -> 3-second countdown (Stop) -> Confirm & Download; then the next set
//   (mp makes one set per download).
// The app then catches the PDF / ZIP and takes the teacher back to the card (as before).
// Anything not found: a bar on top tells the teacher to go on by hand (the download is still caught).
// window.__mnPlan = { id, tail, subject, sets: ['A'..], start, style: 'A) B) C) D)', mustStyle (the exam's pattern set it: stop if it is not there), withKey }
//
// "questions" plan (online paper page, app 2.10.2+): { id, mode: 'questions', items: [{ subject, tail }] }
//   For each subject: search its exam name in Exams (the page's own list answer gives the exam number), then ask
//   mp for that exam's questions (/api/exam/<number>/questions), with the login the page itself uses (read from the
//   page's own requests, never kept). All subjects go back to the app in one JSON file.
// =====================================================================================================
(function () {
    'use strict';
    var plan = window.__mnPlan;
    if (!plan || window.__mnAuto === plan.id) return;
    try { if (sessionStorage.getItem('mnAutoDone') === String(plan.id)) return; } catch (e) { }
    window.__mnAuto = plan.id;
    var Q = plan.mode === 'questions';
    // questions plan: watch the page's own requests for its login header and its exam-list answers
    if (Q && !window.__mnNet) {
        window.__mnNet = { auth: '', lists: [] };
        var keep = function (url, text) {
            try { if (/\/api\/exam/i.test(url) && !/\/questions/i.test(url) && text && text.charAt(0) === '{') window.__mnNet.lists.push({ at: Date.now(), j: JSON.parse(text) }); } catch (e) { }
            if (window.__mnNet.lists.length > 30) window.__mnNet.lists.shift();
        };
        var sh = XMLHttpRequest.prototype.setRequestHeader, op = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (m, u) { this.__mnUrl = String(u || ''); return op.apply(this, arguments); };
        XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
            if (/^authorization$/i.test(k) && v) window.__mnNet.auth = String(v);
            if (!this.__mnWatch) { this.__mnWatch = 1; var x = this; x.addEventListener('load', function () { try { keep(x.__mnUrl, typeof x.response === 'string' ? x.response : JSON.stringify(x.response)); } catch (e) { } }); }
            return sh.apply(this, arguments);
        };
        var f0 = window.fetch;
        window.fetch = function (input, init) {
            try {
                var h = (init && init.headers) || (input && input.headers);
                var a = h && (typeof h.get === 'function' ? h.get('Authorization') : (h.Authorization || h.authorization));
                if (a) window.__mnNet.auth = String(a);
            } catch (e) { }
            var url = String((input && input.url) || input || '');
            return f0.apply(this, arguments).then(function (r) { try { r.clone().text().then(function (t) { keep(url, t); }); } catch (e) { } return r; });
        };
    }
    var stopped = false;
    // one count per file the page makes for a download (a PDF / ZIP blob, or a link with "download")
    if (!window.__mnCount) {
        window.__mnCount = 1;
        var mk = URL.createObjectURL;
        URL.createObjectURL = function (b) {
            try { if (b && b.size > 1000 && /pdf|zip|octet/i.test(b.type || 'pdf')) window.__mnMade = (window.__mnMade || 0) + 1; } catch (e) { }
            return mk.apply(URL, arguments);
        };
        document.addEventListener('click', function (e) { var a = e.target && e.target.closest && e.target.closest('a[download]'); if (a && !/^blob:/.test(a.href)) window.__mnMade = (window.__mnMade || 0) + 1; }, true);
    }

    // ---------- small helpers ----------
    var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var txt = function (el) { return String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim(); };
    var U = function (s) { return String(s || '').toUpperCase(); };
    var visible = function (el) { return !!(el && el.getClientRects().length); };
    function waitFor(fn, ms) {
        var end = Date.now() + ms;
        return new Promise(function (res, rej) {
            (function tick() {
                if (stopped) return rej(new Error('stopped'));
                var v = null; try { v = fn(); } catch (e) { }
                if (v) return res(v);
                if (Date.now() > end) return rej(new Error('timeout'));
                setTimeout(tick, 300);
            })();
        });
    }
    function press(el) {
        if (!el) return;
        try { el.scrollIntoView({ block: 'center' }); } catch (e) { }
        ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) {
            try { el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); } catch (e) { }
        });
    }
    // React keeps its own copy of an input's value: set it the way typing does
    function type(el, value) {
        var set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        el.focus();
        set.call(el, String(value));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function buttons(scope) { return Array.prototype.slice.call((scope || document).querySelectorAll('button,[role="button"],a')).filter(visible); }

    // ---------- the bar on top ----------
    var bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#4f46e5;color:#fff;font:700 14px/1.35 system-ui,sans-serif;padding:10px 12px;display:flex;gap:10px;align-items:center;box-shadow:0 2px 10px rgba(0,0,0,.3)';
    var msg = document.createElement('div'); msg.style.flex = '1';
    var stopBtn = document.createElement('button');
    stopBtn.textContent = 'Stop';
    stopBtn.style.cssText = 'background:#fff;color:#4f46e5;border:0;border-radius:8px;padding:6px 14px;font-weight:800';
    stopBtn.onclick = function () { stopped = true; tellApp(); say('Stopped. Do the rest by hand: the app still catches the paper when you press Download.', true); };
    bar.appendChild(msg); bar.appendChild(stopBtn);
    function say(t, end) {
        msg.textContent = '🤖 ' + t;
        if (!bar.isConnected) document.body.appendChild(bar);
        if (end) { stopBtn.textContent = 'Close'; stopBtn.onclick = function () { bar.remove(); }; bar.style.background = '#b45309'; }
    }
    // app 2.8: the app asks the teacher again (download the rest by hand, or go back with the papers caught)
    function tellApp() { try { if (window.AndroidKiosk && typeof window.AndroidKiosk.mpAutoStopped === 'function') window.AndroidKiosk.mpAutoStopped(); } catch (e) { } }
    function fail(t) { stopped = true; tellApp(); say(t + (Q ? ' Press the back button and try again, or crop the questions from the PDF.' : ' Please do this step by hand: the app still catches the paper when you press Download.'), true); }

    // ---------- the page parts ----------
    function searchBox() {
        return Array.prototype.slice.call(document.querySelectorAll('input')).filter(visible).find(function (i) {
            return /search exams/i.test(i.getAttribute('aria-label') || '') || /search exams/i.test(i.placeholder || '') || !!i.closest('.exams-toolbar');
        });
    }
    function examsLink() {
        // the link itself (a click on the list item around it does not open the page)
        var all = Array.prototype.slice.call(document.querySelectorAll('a,[role="link"],li')).filter(visible).filter(function (a) { return /^exams$/i.test(txt(a)); });
        var link = all.find(function (a) { return a.tagName === 'A' || a.getAttribute('role') === 'link'; }) || all[0];
        return link && link.tagName === 'LI' ? (link.querySelector('a,[role="link"],button') || link) : link;
    }
    function downloadButtons() {
        return Array.prototype.slice.call(document.querySelectorAll('button')).filter(visible).filter(function (b) {
            return /download exam/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')) ||
                !!b.querySelector('[aria-label*="Download" i]') || (!!b.closest('.actions-wrap') && /download/i.test(b.innerHTML));
        });
    }
    // the exam row holding a download button: the nearest box whose text has the paper code
    function rowOf(btn) {
        var el = btn, all = downloadButtons();
        for (var i = 0; i < 12 && el; i++) {
            el = el.parentElement;
            if (!el) return null;
            if (all.filter(function (b) { return el.contains(b); }).length > 1) return null;     // reached the list: not one row
            if (U(txt(el)).indexOf(U(plan.tail)) >= 0) return el;
        }
        return null;
    }
    // "MATH/D12J1/..." -> MATH; it belongs to MATHEMATICS
    function subjectFits(rowText) {
        var m = U(rowText).match(/([A-Z][A-Z .&-]{1,30})\/[A-Z0-9]/);
        if (!m) return false;
        var seg = m[1].trim().replace(/\s+/g, ''), sub = U(plan.subject).replace(/\s+/g, '');
        return sub.indexOf(seg) === 0 || seg.indexOf(sub) === 0 || (seg.length >= 3 && sub.indexOf(seg.slice(0, 3)) === 0);
    }
    // the Download window on screen (a closed one can stay in the page, hidden)
    function panel() { return Array.prototype.slice.call(document.querySelectorAll('.download-options-panel, .download-body')).find(visible) || null; }

    // ---------- the steps ----------
    async function run() {
        say('Opening Exams… (log in first if mp.minerva.academy asks; it goes on by itself)');
        await waitFor(function () { return searchBox() || examsLink(); }, 10 * 60 * 1000);
        if (!searchBox()) press(examsLink());
        var box = await waitFor(searchBox, 20000).catch(function () { return null; });
        if (!box) return fail('Could not find "Search exams".');

        say('Searching paper ' + plan.tail + ' …');
        type(box, plan.tail);
        await sleep(1500);
        var pick = await waitFor(function () {
            var rows = downloadButtons().map(function (b) { return { b: b, row: rowOf(b) }; }).filter(function (x) { return x.row; });
            if (!rows.length) return null;
            // the exact short code first (MATH/D12J1/…/2112), then the subject's row
            var exact = rows.filter(function (x) { return (' ' + U(txt(x.row)) + ' ').split(/\s+/).indexOf(U(plan.tail)) >= 0; });
            if (exact.length === 1) return exact[0];
            var mine = rows.filter(function (x) { return subjectFits(txt(x.row)); });
            if (mine.length === 1) return mine[0];
            if (rows.length === 1 && !mine.length) return rows[0];
            return { many: rows.length };
        }, 20000).catch(function () { return null; });
        if (!pick) return fail('Paper ' + plan.tail + ' was not found in Exams.');
        if (pick.many) return fail(pick.many + ' papers match ' + plan.tail + ': press Download on the ' + plan.subject + ' one.');

        var rowBtn = pick.b;
        var tplName = plan.title ? 'Classic' : 'Minimal';
        var letter = function (b) { return U(txt(b.querySelector('.series-sets__name'))).replace(/^SET-?/, '').charAt(0); };
        var setBtn = function (L) { return buttons(document).find(function (b) { return b.querySelector('.series-sets__name') && letter(b) === L; }); };

        // mp makes one set per download (each with its own template and question start): SET-A, then SET-B …
        for (var n = 0; n < plan.sets.length; n++) {
            var L = plan.sets[n], tag = plan.sets.length > 1 ? 'SET-' + L + ' (' + (n + 1) + ' of ' + plan.sets.length + '): ' : '';
            // the Download window (it may close after each download)
            if (!panel()) {
                say(tag + 'opening Download…');
                if (!rowBtn || !rowBtn.isConnected) {
                    var again = downloadButtons().map(function (b) { return { b: b, row: rowOf(b) }; }).filter(function (x) { return x.row && (' ' + U(txt(x.row)) + ' ').split(/\s+/).indexOf(U(plan.tail)) >= 0; });
                    rowBtn = again.length ? again[0].b : (downloadButtons().length === 1 ? downloadButtons()[0] : null);
                }
                if (!rowBtn) return fail('Could not find the Download button of ' + plan.tail + ' again.');
                press(rowBtn);
                if (!(await waitFor(panel, 20000).catch(function () { return null; }))) return fail('The Download window did not open.');
                await sleep(800);
            }

            // the set: generate it first when it is not generated yet (sets made before are kept as they are)
            // the sets appear a moment after the window opens
            var sb = await waitFor(function () { return setBtn(L); }, n === 0 ? 3000 : 8000).catch(function () { return null; });
            if (sb) {
                if (!sb.classList.contains('is-selected')) { press(sb); await sleep(500); sb = setBtn(L); }
                if (/not generated/i.test(txt(sb))) {
                    say(tag + 'generating…');
                    var genRe = new RegExp('generate\\s*set-?' + L + '\\b', 'i');
                    var gen = await waitFor(function () {
                        return buttons(document).find(function (b) { return genRe.test((b.getAttribute('aria-label') || '') + ' ' + txt(b)); });
                    }, 8000).catch(function () { return null; });
                    if (!gen) return fail('Could not find "Generate SET-' + L + '".');
                    press(gen);
                    var made = await waitFor(function () { var x = setBtn(L); return x && !/not generated/i.test(txt(x)); }, 180000).catch(function () { return false; });
                    if (!made) return fail('SET-' + L + ' did not finish generating.');
                    await sleep(800);
                    sb = setBtn(L);
                    if (!sb.classList.contains('is-selected')) { press(sb); await sleep(500); sb = setBtn(L); }
                }
                if (!sb || !sb.classList.contains('is-selected')) return fail('Could not choose SET-' + L + '.');
            } else if (L !== 'A' || plan.sets.length > 1) return fail('SET-' + L + ' is not on this paper.');

            // template: the first subject has the title page (Classic); the others continue the numbering (Minimal,
            // which has "Question start")
            var tpl = buttons(document).find(function (b) {
                return Array.prototype.slice.call(b.querySelectorAll('*')).some(function (e) { return !e.children.length && U(txt(e)) === U(tplName); });
            });
            if (!tpl) return fail('Could not find the "' + tplName + '" template.');
            if (!tpl.classList.contains('selected')) { press(tpl); await sleep(600); }

            // Question Paper + Answer Key
            if (plan.withKey) {
                var sel = Array.prototype.slice.call(document.querySelectorAll('.download-options-panel .ant-select, .download-body .ant-select')).filter(visible)
                    .find(function (x) { return /question paper/i.test(txt(x)); });
                if (sel && !/answer key/i.test(txt(sel))) {
                    press(sel.querySelector('.ant-select-selector') || sel);
                    var opt = await waitFor(function () {
                        var o = Array.prototype.slice.call(document.querySelectorAll('.ant-select-item-option')).filter(visible);
                        return o.find(function (x) { return /question/i.test(txt(x)) && /answer key/i.test(txt(x)); }) || o.find(function (x) { return /answer key/i.test(txt(x)); });
                    }, 8000).catch(function () { return null; });
                    if (!opt) return fail('Could not choose "Question Paper + Answer Key".');
                    press(opt); await sleep(500);
                }
            }

            // option style A) B) C) D) / 1) 2) 3) 4)
            var style = String(plan.style || 'A) B) C) D)').replace(/\s+/g, '');
            var radio = Array.prototype.slice.call(document.querySelectorAll('#optionsFormat label, .download-options-radio-group label')).filter(visible)
                .find(function (l) { return txt(l).replace(/\s+/g, '') === style; });
            // the exam's pattern set the options: never download in another style
            if (!radio && plan.mustStyle) return fail('Could not find the option style ' + plan.style + ' here.');
            if (radio && !radio.classList.contains('ant-radio-wrapper-checked')) { press(radio); await sleep(300); }
            if (radio && plan.mustStyle && !radio.classList.contains('ant-radio-wrapper-checked')) return fail('Could not choose the option style ' + plan.style + '.');

            // question start number
            if (!plan.title && Number(plan.start) > 0) {
                var qs = await waitFor(function () { return document.getElementById('questionStartNo'); }, 6000).catch(function () { return null; });
                if (!qs) return fail('Could not find "Question start".');
                if (String(qs.value) !== String(plan.start)) { type(qs, plan.start); qs.dispatchEvent(new Event('blur', { bubbles: true })); await sleep(400); }
                if (String(qs.value) !== String(plan.start)) return fail('Could not set "Question start" to ' + plan.start + '.');
            }
            // the set must still be the chosen one
            var still = setBtn(L);
            if (still && !still.classList.contains('is-selected')) return fail('SET-' + L + ' is no longer chosen.');

            // a short look, then download
            for (var c = (n === 0 ? 3 : 1); c > 0; c--) {
                say(tag + 'downloading in ' + c + ' s · ' + tplName + (plan.withKey ? ' · paper + key' : '') + (!plan.title && plan.start > 0 ? ' · starts at Q' + plan.start : '') + '. Press Stop to change something.');
                await sleep(1000);
                if (stopped) return;
            }
            var go = buttons(document).find(function (b) { return /confirm\s*&\s*download/i.test(txt(b)); });
            if (!go) return fail('Could not find "Confirm & Download".');
            var before = window.__mnMade || 0;
            press(go);
            say(tag + 'mp.minerva.academy is making the PDF… keep the app open.');
            // done when the page has made the file (or the window closed and nothing is loading any more)
            var done = await waitFor(function () {
                if ((window.__mnMade || 0) > before) return true;
                var g2 = buttons(document).find(function (b) { return /confirm\s*&\s*download/i.test(txt(b)); });
                var busy = document.querySelector('.ant-btn-loading, .ant-spin-spinning');
                return !panel() && !busy && !g2 ? 'closed' : false;
            }, 5 * 60 * 1000).catch(function () { return false; });
            if (!done) return fail('SET-' + L + ' took too long to make.');
            await sleep(2500);       // the app takes the file
        }
        try { sessionStorage.setItem('mnAutoDone', String(plan.id)); } catch (e) { }
        say((plan.sets.length > 1 ? 'All ' + plan.sets.length + ' sets downloaded' : 'Downloaded') + ': the app brings them back to your upload card.');
        stopBtn.style.display = 'none';
    }

    // ---------- questions plan ----------
    function loginHeader() {
        if (window.__mnNet && window.__mnNet.auth) return window.__mnNet.auth;
        // not seen yet: the login the page keeps (a JWT in its own storage)
        var jwt = /(eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})/, found = '';
        [localStorage, sessionStorage].forEach(function (st) {
            try { for (var i = 0; i < st.length && !found; i++) { var m = jwt.exec(String(st.getItem(st.key(i)) || '')); if (m) found = m[1]; } } catch (e) { }
        });
        return found;
    }
    // the exam number of the exam named <tail> in the list answers seen after <since>
    function examIdOf(tail, since) {
        var want = U(tail).replace(/\s+/g, ''), hits = {};
        (window.__mnNet.lists || []).filter(function (l) { return l.at >= since; }).forEach(function (l) {
            (function walk(o, d) {
                if (!o || typeof o !== 'object' || d > 6) return;
                if (Array.isArray(o)) { o.forEach(function (x) { walk(x, d + 1); }); return; }
                var id = o.id != null ? o.id : o.examId;
                if (id != null && /^\d+$/.test(String(id)) && Object.keys(o).some(function (k) { return typeof o[k] === 'string' && U(o[k]).replace(/\s+/g, '') === want; })) hits[String(id)] = 1;
                Object.keys(o).forEach(function (k) { if (o[k] && typeof o[k] === 'object') walk(o[k], d + 1); });
            })(l.j, 0);
        });
        return Object.keys(hits);
    }
    async function runQuestions() {
        var out = { minervaMp: 1, at: Date.now(), subjects: [] };
        say('Opening Exams… (log in first if mp.minerva.academy asks; it goes on by itself)');
        await waitFor(function () { return searchBox() || examsLink(); }, 10 * 60 * 1000);
        if (!searchBox()) press(examsLink());
        var box = await waitFor(searchBox, 20000).catch(function () { return null; });
        if (!box) return fail('Could not find "Search exams".');
        for (var i = 0; i < plan.items.length; i++) {
            if (stopped) return;
            var it = plan.items[i], rec = { subject: it.subject, tail: it.tail };
            out.subjects.push(rec);
            if (!it.tail) { rec.error = 'no mp exam name saved for this subject'; continue; }
            say('Questions ' + (i + 1) + ' of ' + plan.items.length + ': searching ' + it.tail + ' …');
            var since = Date.now();
            box = searchBox() || box;
            type(box, ''); await sleep(400); type(box, it.tail);
            var ids = await waitFor(function () { var x = examIdOf(it.tail, since); return x.length ? x : null; }, 15000).catch(function () { return []; });
            if (ids.length !== 1) { rec.error = ids.length ? ids.length + ' exams on mp are named ' + it.tail : 'exam ' + it.tail + ' was not found on mp'; continue; }
            rec.examId = ids[0];
            var auth = loginHeader();
            try {
                var r = await fetch(location.origin + '/api/exam/' + encodeURIComponent(rec.examId) + '/questions?groupBy=subject-section&sortByQuestionNumber=true',
                    { headers: auth ? { Accept: 'application/json, text/plain, */*', Authorization: auth } : { Accept: 'application/json, text/plain, */*' }, credentials: 'include' });
                if (!r.ok) throw new Error('mp answered ' + r.status);
                var j = await r.json();
                if (!j || !j.data || typeof j.data !== 'object') throw new Error('no questions in the answer');
                rec.data = j.data;
            } catch (e) { rec.error = String((e && e.message) || e); }
        }
        var ok = out.subjects.filter(function (x) { return x.data; }).length;
        if (!ok) return fail('No questions could be fetched (' + out.subjects.map(function (x) { return x.subject + ': ' + x.error; }).join('; ') + ').');
        try { sessionStorage.setItem('mnAutoDone', String(plan.id)); } catch (e) { }
        say('Questions of ' + ok + ' of ' + out.subjects.length + ' subjects fetched: taking you back…');
        stopBtn.style.display = 'none';
        var b64 = btoa(unescape(encodeURIComponent(JSON.stringify(out))));
        try { window.AndroidKiosk.mpPaperData('data:application/json;base64,' + b64, 'mp-questions-' + plan.id + '.json'); }
        catch (e) { fail('The app could not take the questions (' + (e && e.message) + '). Update the app.'); }
    }

    (function start() { if (document.body) (Q ? runQuestions() : run()).catch(function (e) { if (!stopped) fail('Something went wrong (' + (e && e.message) + ').'); }); else setTimeout(start, 300); })();
})();
