// =====================================================================================
// OPTIONAL PAPER vs OPTIONAL SUBJECT — one rule for every page that decides a student's paper
// (seating / room print, OMR checking, evaluator, copy counts). functions/index.js keeps its own
// copy of the same rule (the cloud cannot load this file): change both together.
//
//   OPTIONAL SUBJECT = the student's 5th subject (students.optionalSubject: IT, Physical Education ...)
//   OPTIONAL PAPER   = the easier full paper, written ONLY by students ticked in Students Manager
//                      (📝 Optional paper: students.optionalPaper === true)
//
// Paper groups (admin_paper_groups) of a date:
//   main paper            no optionalSubject; skipOptional / skipBySection {secKey: [optional subjects]}
//   optional-subject paper optionalSubject set:
//       REPLACES the main paper in a section when that section's main paper skips its subject
//       (a full paper, e.g. PCM + P.ED) -> written ONLY by ticked students (optionalPaper === true)
//       whose optional subject matches; everyone else writes the normal main paper.
//       Otherwise it is an extra paper after the common paper -> by optional subject (as before).
//   isOptionalPaper / isExtra with onlyStudentIds -> unchanged (paper-extra.js)
//
// The tick has a w.e.f. date (tickedOn): students.optionalPaperLog [{from:'YYYY-MM-DD', on, at, by}] — the entry in
// force on an exam date decides. Ticks saved before the log existed count from the day they were ticked
// (optionalPaperAt, IST); a tick with no time counts for every date. An object carrying only optionalPaper
// (already worked out for one date) is taken as it is.
// =====================================================================================
(function (root) {
    const N = (x) => String(x == null ? '' : x).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const optSubMatch = (a, b) => { const x = N(a), y = N(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
    const keyN = (k) => String(k || '').split('|').map(N).join('|');
    const sameKey = (a, b) => keyN(a) === keyN(b);
    const istDate = (ms) => new Date(Number(ms) + 5.5 * 3600000).toISOString().slice(0, 10);
    const today = () => istDate(Date.now());
    const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    // the tick history of a student: the log, or the old single tick turned into its first entry
    function tickLog(stu) {
        if (!stu) return [];
        const log = Array.isArray(stu.optionalPaperLog) ? stu.optionalPaperLog.filter(e => e && isDay(e.from)) : [];
        if (log.length) return log.slice().sort((a, b) => a.from.localeCompare(b.from) || ((a.at || 0) - (b.at || 0)));
        if (stu.optionalPaper !== true) return [];
        return [{ from: stu.optionalPaperAt ? istDate(stu.optionalPaperAt) : '2000-01-01', on: true, at: Number(stu.optionalPaperAt) || 0, by: stu.optionalPaperBy || '', legacy: true }];
    }
    // ticked for the optional paper on this exam date? (no date: today)
    function tickedOn(stu, date) {
        if (!stu) return false;
        const d = isDay(date) ? String(date) : today();
        const past = tickLog(stu).filter(e => e.from <= d);
        return past.length ? past[past.length - 1].on === true : false;
    }
    const isTicked = (stu, date) => tickedOn(stu, date);
    const dateOf = (g, groups) => (g && g.date) || ((groups || []).find(x => x && x.date) || {}).date || '';
    const isMain = (g) => !!g && !g.optionalSubject && !g.isExtra && !g.isOptionalPaper && !g.superseded;

    // optional subjects whose students do not write this main paper in section secKey ("BRANCH|CLASS|SEC")
    function skipsAt(main, secKey) {
        const by = (main && main.skipBySection) || {};
        if (!Object.keys(by).length) return (main && main.skipOptional) || [];
        const k = Object.keys(by).find(x => sameKey(x, secKey));
        return k ? (by[k] || []) : [];
    }
    // a FULL optional paper: it has subjects besides its optional subject (e.g. PCB + P.ED). It always replaces
    // the main paper for ticked students, even when the main paper was made before it and has no skip set.
    function isFull(g) {
        return !!g && !!g.optionalSubject && !g.isExtra && (g.subjects || []).some(s => !optSubMatch(s, g.optionalSubject));
    }
    // does optional-subject group g REPLACE the main paper (full optional paper) in section secKey?
    // secKey omitted: in any of its sections.
    function replaces(g, groups, secKey) {
        if (!g || !g.optionalSubject || g.isExtra) return false;
        if (isFull(g) && (g.sectionKeys || []).some(k => !secKey || sameKey(k, secKey))) return true;
        const keys = (g.sectionKeys || []).filter(k => !secKey || sameKey(k, secKey));
        return (groups || []).some(m => isMain(m) && (!g.date || !m.date || m.date === g.date) && (m.sectionKeys || []).some(mk => keys.some(k => sameKey(k, mk)) && skipsAt(m, mk).some(o => optSubMatch(o, g.optionalSubject))));
    }
    // a REPLACING optional-subject paper (or a seating "fullOptional" entry): does this student write it?
    function writesFullOptional(stu, g, date) {
        return isTicked(stu, date || dateOf(g)) && !!g && optSubMatch(g.optionalSubject, stu.optionalSubject);
    }
    // main paper: is this student left out of it (writes the full optional paper instead)?
    // groups: the date's paper groups (a full optional paper of the section counts even without a skip)
    function skipsMain(stu, main, secKey, groups) {
        if (!isTicked(stu, dateOf(main, groups))) return false;
        if (skipsAt(main, secKey).some(o => optSubMatch(o, stu.optionalSubject))) return true;
        return (groups || []).some(g => isFull(g) && !g.superseded && (!main || !main.date || !g.date || g.date === main.date)
            && (g.sectionKeys || []).some(k => sameKey(k, secKey)) && optSubMatch(g.optionalSubject, stu.optionalSubject));
    }
    // optional-subject paper g in section secKey: does this student write it?
    //  replacing -> ticked + subject; extra (appended) paper -> by optional subject only
    function writesOptSubjectPaper(stu, g, groups, secKey) {
        if (!stu || !g || !g.optionalSubject) return false;
        if (!optSubMatch(g.optionalSubject, stu.optionalSubject)) return false;
        return replaces(g, groups, secKey) ? isTicked(stu, dateOf(g, groups)) : true;
    }

    const api = { N, optSubMatch, sameKey, isTicked, tickedOn, tickLog, istDate, today, skipsAt, isFull, replaces, writesFullOptional, skipsMain, writesOptSubjectPaper };
    root.OptPaperRule = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
