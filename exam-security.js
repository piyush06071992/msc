// Online exam security helpers shared by Exam Manager (admin-exam.html) and the live room screen (exam-live.html).
//   ExamSec.secKey(cls, sec)                  -> "CLASS|SEC" key (letters + digits only, same as the server)
//   ExamSec.onlineSections(db, date, branch, schedColl) -> { key: {className, section} } sections writing Online (paper group, else staging)
//   ExamSec.onlineDates(db, branch, schedColl, from) -> ['YYYY-MM-DD', ...] dates (from 'from' on) that have an Online section
//   ExamSec.examTimings(getCollection, date, keys) -> { key: {start:'HH:MM', end:'HH:MM'} } from the timetable exam slot
//   ExamSec.randomPin() / randomPassword()    -> 8-digit invigilator PIN / 12-character SEB quit password
//   ExamSec.hashPin(pin)                      -> {pinSalt, pinHash, pinIter} (PBKDF2-SHA256; devices only ever get these)
//   ExamSec.sebWithQuitPassword(buf, pass, {startUrl}) -> plain XML .seb (Uint8Array, .warnings) made from the uploaded template
(function () {
    const N = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const secKey = (cls, sec) => `${N(cls)}|${N(sec)}`;
    const hex = (buf) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    const unhex = (h) => new Uint8Array((String(h).match(/../g) || []).map(x => parseInt(x, 16)));
    const PIN_ITER = 150000;

    // Online sections of the date. The exam staging (Exam Manager → staging: Online / Offline) decides; a paper group's
    // own mode counts only for a section that is not staged (same rule as the seating plan and the room prints).
    // schedColl: the branch's exam_schedules collection (optional; without it only paper groups count).
    async function onlineSections(db, date, branch, schedColl) {
        const out = {}, staged = new Set();
        const [snap, sched] = await Promise.all([
            db.collection('admin_paper_groups').where('date', '==', date).get(),
            schedColl ? schedColl.where('date', '==', date).get().catch(() => null) : Promise.resolve(null)
        ]);
        if (sched) sched.forEach(d => {
            const x = d.data();
            if (x.isLegacyImport) return;
            const online = String(x.mode || '').trim().toUpperCase() === 'ONLINE';
            const add = (c, s) => { const k = secKey(c, s); if (!N(c) || !N(s)) return; staged.add(k); if (online) out[k] = { className: String(c || '').trim(), section: String(s || '').trim() }; };
            if (x.targets && x.targets.length) x.targets.forEach(t => (t.sections || []).forEach(sec => add(t.className, typeof sec === 'object' ? sec.section : sec)));
            else add(x.className, x.section);
        });
        snap.forEach(d => {
            const g = d.data();
            if (g.superseded || String(g.mode || '').toUpperCase() !== 'ONLINE') return;
            (g.sectionKeys || []).forEach(k => {
                const [b, c, s] = String(k).split('|');
                if (branch && N(b) !== N(branch)) return;
                if (!staged.has(secKey(c, s))) out[secKey(c, s)] = { className: String(c || '').trim(), section: String(s || '').trim() };
            });
        });
        return out;
    }

    // Dates that have at least one Online section for the branch (same rule as onlineSections, checked per date).
    async function onlineDates(db, branch, schedColl, from) {
        const MODES = ['Online', 'ONLINE', 'online'], cand = new Set();
        const [g, sc] = await Promise.all([
            db.collection('admin_paper_groups').where('mode', 'in', MODES).get(),
            schedColl ? schedColl.where('mode', 'in', MODES).get().catch(() => null) : Promise.resolve(null)]);
        g.forEach(d => { const x = d.data(); if (x.date && !x.superseded && (!branch || (x.sectionKeys || []).some(k => N(String(k).split('|')[0]) === N(branch)))) cand.add(x.date); });
        if (sc) sc.forEach(d => { const x = d.data(); if (x.date && !x.isLegacyImport) cand.add(x.date); });
        const list = [...cand].filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && (!from || d >= from)).sort();
        const ok = await Promise.all(list.map(d => onlineSections(db, d, branch, schedColl).then(o => Object.keys(o).length > 0).catch(() => true)));
        return list.filter((d, i) => ok[i]);
    }

    // same source order as the seating plan: date override -> newest future master -> weekly timetable
    async function examTimings(getCollection, date, keys) {
        const dayName = new Date(date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' });
        let slots = [];
        const hist = await getCollection('timetable_history').doc(date).get();
        if (hist.exists && ['DAILY_OVERRIDE', 'EXAM_OVERRIDE'].includes(hist.data().type)) {
            slots = (hist.data().schedule || []).filter(s => s.day === dayName);
        } else {
            const fut = await getCollection('timetable_history').where('type', '==', 'FUTURE_MASTER').get();
            const masters = fut.docs.filter(d => d.id <= date).map(d => d.data()).sort((a, b) => String(b.date).localeCompare(String(a.date)));
            if (masters.length) slots = (masters[0].schedule || []).filter(s => s.day === dayName);
            else slots = (await getCollection('timetable').where('day', '==', dayName).get()).docs.map(d => d.data());
        }
        if (window.MinervaExamNames) await MinervaExamNames.load();   // exam pattern names (JEE MAINS, NEET …) are exams too
        const isExam = (s) => { const sub = String(s.subject || '').toUpperCase(); return window.MinervaExamNames ? MinervaExamNames.isExam(sub) : (['EXAM', 'UT', 'OT', 'TERMINAL EXAMS', 'PREBOARD', 'BOARD EXAM'].includes(sub) || sub.includes('EXAM')); };
        const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
        const out = {};
        slots.forEach(s => {
            if (!s.className || !s.section || !isExam(s)) return;
            const k = secKey(s.className, s.section);
            if (keys && !keys.includes(k)) return;
            let a, b;
            if (s.start24 && s.end24) { a = s.start24; b = s.end24; }
            else if (s.sMins !== undefined) { a = hm(s.sMins); b = hm(s.eMins); }
            if (!a || !b || b <= a) return;
            // several exam slots on one day: from the first start to the last end
            const cur = out[k];
            out[k] = cur ? { start: a < cur.start ? a : cur.start, end: b > cur.end ? b : cur.end } : { start: a, end: b };
        });
        return out;
    }

    function randomPin() {
        const r = crypto.getRandomValues(new Uint32Array(1))[0] % 90000000;
        return String(10000000 + r);
    }
    function randomPassword() {
        const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
        return Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => abc[b % abc.length]).join('');
    }
    async function pbkdf2(pin, saltHex, iter) {
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
        return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: iter }, key, 256));
    }
    async function hashPin(pin) {
        const pinSalt = hex(crypto.getRandomValues(new Uint8Array(16)));
        return { pinSalt, pinHash: await pbkdf2(pin, pinSalt, PIN_ITER), pinIter: PIN_ITER };
    }
    async function sha256hex(text) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)))); }

    async function gunzip(bytes) {
        if (!window.DecompressionStream) throw new Error('This browser cannot open the .seb file. Use Chrome or Edge.');
        const ds = new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')));
        return new Uint8Array(await ds.arrayBuffer());
    }
    const isGz = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
    const head = (b) => String.fromCharCode(...b.slice(0, 4));

    // .seb file = XML, or gzip( "plnd" + gzip(XML) ). Password / key encrypted files cannot be changed here.
    async function sebXml(buf) {
        let b = new Uint8Array(buf);
        if (isGz(b)) b = await gunzip(b);
        const p = head(b);
        if (p.toLowerCase() === '<?xm' || p.startsWith('<')) return new TextDecoder().decode(b);
        if (p === 'plnd') { let rest = b.slice(4); if (isGz(rest)) rest = await gunzip(rest); return new TextDecoder().decode(rest); }
        if (['pswd', 'pwcc', 'pkhs', 'phsk'].includes(p)) throw new Error('The uploaded .seb file is encrypted with a password. In the SEB configuration tool save it again with no settings password ("Use SEB settings file for: starting an exam", no password), then upload it again.');
        throw new Error('This does not look like a Safe Exam Browser settings file.');
    }

    // opts.startUrl: SEB opens this page first (our student login -> Start exam -> counted on the live screen)
    async function sebWithQuitPassword(buf, quitPassword, opts) {
        let xml = await sebXml(buf);
        const warnings = [];
        if (opts && opts.startUrl) {
            const su = /<key>startURL<\/key>\s*(<string>[^<]*<\/string>|<string\s*\/>)/;
            const val = `<key>startURL</key>\n    <string>${opts.startUrl.replace(/&/g, '&amp;')}</string>`;
            const host = new URL(opts.startUrl).host;
            const filtered = /<key>URLFilterEnable<\/key>\s*<true\s*\/>/.test(xml) && !xml.includes(host);
            if (su.test(xml)) xml = xml.replace(su, val);
            else { const at = xml.lastIndexOf('</dict>'); xml = xml.slice(0, at) + '    ' + val + '\n' + xml.slice(at); }
            if (filtered)
                warnings.push('This SEB file uses a URL filter: allow ' + new URL(opts.startUrl).host + ' (and the Google sign-in addresses) in it, or students cannot open the login page.');
        }
        const h = await sha256hex(quitPassword);
        const re = /<key>hashedQuitPassword<\/key>\s*(<string>[^<]*<\/string>|<string\s*\/>)/;
        if (re.test(xml)) xml = xml.replace(re, `<key>hashedQuitPassword</key>\n    <string>${h}</string>`);
        else {
            const at = xml.lastIndexOf('</dict>');
            if (at < 0) throw new Error('The .seb file has no settings list.');
            xml = xml.slice(0, at) + `    <key>hashedQuitPassword</key>\n    <string>${h}</string>\n` + xml.slice(at);
        }
        const ar = /<key>allowQuit<\/key>\s*<(true|false)\s*\/>/;
        if (ar.test(xml)) xml = xml.replace(ar, '<key>allowQuit</key>\n    <true/>');
        const bytes = new TextEncoder().encode(xml);
        bytes.warnings = warnings;
        return bytes;
    }

    window.ExamSec = { N, secKey, onlineSections, onlineDates, examTimings, randomPin, randomPassword, hashPin, pbkdf2, sha256hex, sebXml, sebWithQuitPassword, PIN_ITER };
})();
