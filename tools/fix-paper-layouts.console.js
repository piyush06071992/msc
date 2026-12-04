// =====================================================================================
// ONE-TIME FIX — coordinator papers uploaded BEFORE the shared layout fix.
// A coordinator who chose "A3 booklet" (or A5 booklet) got the plain A4 PDF saved.
//
// SAFE BY DESIGN
//   • ONLY papers uploaded with "A3 booklet" / "A5 booklet" chosen are looked at
//   • papers uploaded with "A4 standard" / "A4 half split" are NEVER changed
//   • a paper that is already an A3/A5 booklet (all admin uploads, papers already fixed) is skipped
//   • the original file is kept (…_ORIGINAL.pdf); the converted file goes to the same place,
//     so answer keys stay linked; every section using it (all branches) gets the new link
//
// HOW TO RUN (admin-exam.html → F12 → Console; if Chrome asks, type: allow pasting)
//   1. load + DRY RUN (only lists):
//        s=document.createElement('script');s.src='/tools/fix-paper-layouts.console.js?'+Date.now();document.head.appendChild(s)
//   2. fix them:          await fixPaperLayouts({ apply: true })
//   Earlier dates too:    await fixPaperLayouts({ apply: true, from: '2026-12-01' })
//   Only one date:        await fixPaperLayouts({ apply: true, from: '2026-12-07', to: '2026-12-07' })
// =====================================================================================
window.fixPaperLayouts = async function ({ apply = false, from = null, to = null } = {}) {
    if (!window.MinervaPaperLayout || !window.PDFLib) { console.error('Open admin-exam.html first (paper-layout.js not loaded).'); return; }
    const today = from || new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const storage = firebase.storage();
    let branches = [];
    try { branches = await MinervaContext.loadBranches(db); } catch (e) { }
    if (!branches.length) branches = [{ code: 'GHUMARWIN' }, { code: 'DHARAMSHALA' }];

    // 1. all paper docs of every branch, grouped by file
    const files = {};      // storagePath -> { layout, docs: [ref, ...], url, label }
    const skippedA4 = new Set();
    for (const b of branches) {
        const code = MinervaContext.branchCode(b);
        const col = (ExamCtx.prefixOf ? ExamCtx.prefixOf(code) : MinervaContext.sessionDataPrefix(b, MinervaContext.currentSession(b).session)) + 'question_papers';
        const snap = await db.collection(col).where('date', '>=', today).get();
        snap.forEach(d => {
            const x = d.data();
            if (!x.storagePath || !x.url) return;
            if (to && x.date > to) return;
            if (!MinervaPaperLayout.BOOKLETS.includes(x.layout)) { skippedA4.add(x.storagePath); return; }   // A4 standard / half split: never touched
            const f = files[x.storagePath] = files[x.storagePath] || { layout: x.layout || 'A4_STANDARD', docs: [], url: x.url, label: '' };
            f.docs.push(d.ref);
            f.label = `${x.date} · ${x.uploadedBy || '?'} · ${x.layout || 'A4_STANDARD'} · ${x.className}-${x.section}${f.docs.length > 1 ? ' +' + (f.docs.length - 1) : ''} · ${x.fileName || ''}`;
        });
    }
    const all = Object.entries(files);
    skippedA4.forEach(p => { if (files[p]) skippedA4.delete(p); });
    console.log(`📄 ${all.length} A3/A5 booklet paper file(s) from ${today}${to ? ' to ' + to : ''} in ${branches.length} branch(es) to check. ${skippedA4.size} A4 paper file(s) left as they are.`);

    const todo = [], problems = [];
    for (const [path, f] of all) {
        try {
            const bytes = new Uint8Array(await (await fetch(f.url)).arrayBuffer());
            if (await MinervaPaperLayout.isPrepared(bytes, f.layout)) continue;
            todo.push({ path, f, bytes });
            console.log('🔧 needs fixing:', f.label);
        } catch (e) { problems.push(`${f.label}: ${e.message}`); }
    }
    if (!apply) {
        console.log(`\nDRY RUN: ${todo.length} booklet file(s) are still plain A4 and need converting, ${all.length - todo.length - problems.length} already correct booklets, ${problems.length} could not be read. A4 papers: not touched.`);
        problems.forEach(p => console.warn('⚠️', p));
        if (todo.length) console.log('To fix them now run:   await fixPaperLayouts({ apply: true' + (from ? `, from: '${from}'` : '') + (to ? `, to: '${to}'` : '') + ' })');
        return { todo: todo.length, problems };
    }

    let done = 0;
    for (const { path, f, bytes } of todo) {
        try {
            const ref = storage.ref(path);
            // backup of the original
            await storage.ref(path.replace(/(\.pdf)?$/i, '_ORIGINAL.pdf')).put(new Blob([bytes], { type: 'application/pdf' }));
            // converted file at the same place (answer keys are linked to this path)
            const out = await MinervaPaperLayout.prepare(bytes, f.layout);
            await ref.put(new Blob([out], { type: 'application/pdf' }));
            const url = await ref.getDownloadURL();
            for (let i = 0; i < f.docs.length; i += 400) {
                const batch = db.batch();
                f.docs.slice(i, i + 400).forEach(r => batch.update(r, { url, layoutFixedAt: Date.now() }));
                await batch.commit();
            }
            done++;
            console.log('✅ fixed:', f.label);
        } catch (e) { problems.push(`${f.label}: ${e.message}`); console.error('❌', f.label, e); }
    }
    console.log(`\nDONE: ${done} of ${todo.length} fixed. ${problems.length} problem(s).`);
    problems.forEach(p => console.warn('⚠️', p));
    return { fixed: done, problems };
};
fixPaperLayouts();
