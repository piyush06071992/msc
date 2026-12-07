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
// =====================================================================================
(function (root) {
    const N = (x) => String(x == null ? '' : x).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const optSubMatch = (a, b) => { const x = N(a), y = N(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
    const keyN = (k) => String(k || '').split('|').map(N).join('|');
    const sameKey = (a, b) => keyN(a) === keyN(b);
    const isTicked = (stu) => !!stu && stu.optionalPaper === true;
    const isMain = (g) => !!g && !g.optionalSubject && !g.isExtra && !g.isOptionalPaper && !g.superseded;

    // optional subjects whose students do not write this main paper in section secKey ("BRANCH|CLASS|SEC")
    function skipsAt(main, secKey) {
        const by = (main && main.skipBySection) || {};
        if (!Object.keys(by).length) return (main && main.skipOptional) || [];
        const k = Object.keys(by).find(x => sameKey(x, secKey));
        return k ? (by[k] || []) : [];
    }
    // does optional-subject group g REPLACE the main paper (full optional paper) in section secKey?
    // secKey omitted: in any of its sections.
    function replaces(g, groups, secKey) {
        if (!g || !g.optionalSubject || g.isExtra) return false;
        const keys = (g.sectionKeys || []).filter(k => !secKey || sameKey(k, secKey));
        return (groups || []).some(m => isMain(m) && (!g.date || !m.date || m.date === g.date) && (m.sectionKeys || []).some(mk => keys.some(k => sameKey(k, mk)) && skipsAt(m, mk).some(o => optSubMatch(o, g.optionalSubject))));
    }
    // a REPLACING optional-subject paper (or a seating "fullOptional" entry): does this student write it?
    function writesFullOptional(stu, g) {
        return isTicked(stu) && !!g && optSubMatch(g.optionalSubject, stu.optionalSubject);
    }
    // main paper: is this student left out of it (writes the full optional paper instead)?
    function skipsMain(stu, main, secKey) {
        return isTicked(stu) && skipsAt(main, secKey).some(o => optSubMatch(o, stu.optionalSubject));
    }
    // optional-subject paper g in section secKey: does this student write it?
    //  replacing -> ticked + subject; extra (appended) paper -> by optional subject only
    function writesOptSubjectPaper(stu, g, groups, secKey) {
        if (!stu || !g || !g.optionalSubject) return false;
        if (!optSubMatch(g.optionalSubject, stu.optionalSubject)) return false;
        return replaces(g, groups, secKey) ? isTicked(stu) : true;
    }

    const api = { N, optSubMatch, sameKey, isTicked, skipsAt, replaces, writesFullOptional, skipsMain, writesOptSubjectPaper };
    root.OptPaperRule = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
