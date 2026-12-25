// OnlineExamPlan: the questions of an online paper, made from its 📐 Exam Pattern (Series A numbers = answer key numbers).
//   OnlineExamPlan.questionsOf(pattern, group) -> [{ n, subject, sec, secName, type, secCount, attempt, digits, decimals,
//                                                    neg, rows, cols, perRow, marks: {c, w, p} }]
//   OnlineExamPlan.meta(pattern, group)        -> { questions, title, sub, durationMin, instructions }
// Used by the exam screen's admin preview (online-exam.html) and by Exam security when it saves a date that uses
// our own exam screen (it stores meta on online_papers/{paper}; the server sends it to the students).
(function () {
    function questionsOf(pattern, g) {
        const subjects = MinervaPatterns.isOpen(pattern) ? ((g && g.subjects) || []).map(x => String(x).trim().toUpperCase()) : null;
        const plan = MinervaPatterns.seriesPlan(pattern, 'A', subjects), out = [];
        plan.sections.forEach((sx, i) => {
            const st = plan.structure[i] || {}, tp = (plan.omr.types || {})[sx.start] || {};
            for (let n = sx.start; n <= sx.end; n++) out.push({
                n, subject: sx.subject, sec: 's' + i, secName: sx.name || '', type: sx.type, secCount: sx.count,
                attempt: sx.attempt && sx.attempt < sx.count ? sx.attempt : 0,
                digits: st.digits || tp.digits || 4, decimals: st.decimals || tp.decimals || 2, neg: !!(st.negative || tp.neg),
                rows: st.rows || tp.rows || 0, cols: st.cols || tp.cols || 0, perRow: !!st.perRow,
                marks: { c: st.rowMarks || st.correctMarks || 0, w: st.wrongMarks || 0, p: st.partialMarks || 0 }
            });
        });
        return out;
    }
    function meta(pattern, g) {
        const questions = questionsOf(pattern, g);
        return { questions, title: String((g && (g.combinedCode || g.groupKey)) || ''), sub: `${pattern.name} · ${questions.length} questions`,
            durationMin: +pattern.duration || 0, instructions: String(pattern.instructions || '').slice(0, 4000) };
    }
    // A question picture's width on the printed page, in points (for one text size on every question of the exam screen).
    // New crops store img.ppt (picture pixels per printed point). Older crops: drawn at 3 px per point (an A4 page), and
    // pictures wider than 1600 px were shrunk to 1600: then the widest piece (a share of the page width) × 595 points.
    function ptWidth(e) {
        const im = e && e.img; if (!im || !im.w) return 0;
        if (im.ppt > 0) return Math.round(im.w / im.ppt);
        if (im.w < 1599) return Math.round(im.w / 3);
        const pm = Math.max(0, ...((e.pieces || []).map(p => +p.w || 0)));
        return Math.round(pm ? pm * 595 : im.w / 3);
    }
    window.OnlineExamPlan = { questionsOf, meta, ptWidth };
})();
