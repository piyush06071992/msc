// =====================================================================================
// ONE-TIME FIX — papers uploaded by coordinators BEFORE the shared layout fix.
// They were saved as the plain A4 PDF although "A3 booklet" (or A5 booklet) was chosen,
// and A4 papers were not padded to an even page count.
//
// HOW TO RUN
//   1. Open admin-exam.html (logged in as owner / admin).
//   2. Press F12 → Console. If Chrome asks, type:  allow pasting
//   3. Paste ALL of this file and press Enter.  → DRY RUN: it only LISTS what it would fix.
//   4. To really fix, run:   await fixPaperLayouts({ apply: true })
//
// What it does (all branches, exam dates from today on; another start: { from: '2026-12-01' }):
//   • every uploaded paper whose file is NOT yet in its layout is converted with paper-layout.js
//     (exactly the same code as every upload now)
//   • the original file is kept next to it (…_ORIGINAL.pdf) as a backup
//   • the converted file is written at the SAME place, so answer keys stay linked
//   • every section that uses the file gets the new link
// Papers already in the right layout (all admin uploads) are never touched.
// =====================================================================================
window.fixPaperLayouts = async function ({ apply = false, from = null } = {}) {
    if (!window.MinervaPaperLayout || !window.PDFLib) { console.error('Open admin-exam.html first (paper-layout.js not loaded).'); return; }
    const today = from || new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const storage = firebase.storage();
    let branches = [];
    try { branches = await MinervaContext.loadBranches(db); } catch (e) { }
    if (!branches.length) branches = [{ code: 'GHUMARWIN' }, { code: 'DHARAMSHALA' }];

    // 1. all paper docs of every branch, grouped by file
    const files = {};      // storagePath -> { layout, docs: [ref, ...], url, label }
    for (const b of branches) {
        const code = MinervaContext.branchCode(b);
        const col = (ExamCtx.prefixOf ? ExamCtx.prefixOf(code) : MinervaContext.sessionDataPrefix(b, MinervaContext.currentSession(b).session)) + 'question_papers';
        const snap = await db.collection(col).where('date', '>=', today).get();
        snap.forEach(d => {
            const x = d.data();
            if (!x.storagePath || !x.url) return;
            const f = files[x.storagePath] = files[x.storagePath] || { layout: x.layout || 'A4_STANDARD', docs: [], url: x.url, label: '' };
            f.docs.push(d.ref);
            f.label = `${x.date} · ${x.uploadedBy || '?'} · ${x.layout || 'A4_STANDARD'} · ${x.className}-${x.section}${f.docs.length > 1 ? ' +' + (f.docs.length - 1) : ''} · ${x.fileName || ''}`;
        });
    }
    const all = Object.entries(files);
    console.log(`📄 ${all.length} paper file(s) from ${today} in ${branches.length} branch(es). Checking…`);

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
        console.log(`\nDRY RUN: ${todo.length} file(s) need fixing, ${all.length - todo.length - problems.length} already fine, ${problems.length} could not be read.`);
        problems.forEach(p => console.warn('⚠️', p));
        if (todo.length) console.log('To fix them now run:   await fixPaperLayouts({ apply: true' + (from ? `, from: '${from}'` : '') + ' })');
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
