// syllabus-master.js — the institute's syllabus, kept in the database (admin page: admin-syllabus-master.html).
// It was first copied from the published Google Sheet; the column names are the sheet's own (Class, Subject,
// Chapter, Topic, Subtopic, ...), so every page can use a row exactly like a sheet row.
//
//   syllabus_master/__meta        { columns:[...], classCol, subjectCol, parts:{ <partId>:{cls, sub, rows} },
//                                   sourceUrl, importedAt, importedBy, updatedAt, updatedBy }
//   syllabus_master/<partId>      { className, subject, columns, rows:[{<column>: value}], rev, updatedAt, updatedBy }
//   syllabus_master_history/<partId>__<n>  an old copy of a part, kept on every save / import / delete (undo)
//
// One part = one class + one subject, so a page reads only the parts it needs. Always read from the
// server (fresh), never from the browser cache.
(function (g) {
    const COLL = 'syllabus_master', HIST = 'syllabus_master_history', META = '__meta';
    const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
    const partId = (cls, sub) => ('p_' + (norm(cls) || 'noclass') + '__' + (norm(sub) || 'nosubject')).slice(0, 140);
    // same loose match the teacher pages always used ("Maths" = "Mathematics", "10" = "Class 10")
    const loose = (a, b) => { a = norm(a); b = norm(b); return !!a && !!b && (a === b || a.includes(b) || b.includes(a)); };
    const server = { source: 'server' };

    async function meta(db) {
        const d = await db.collection(COLL).doc(META).get(server);
        return d.exists ? d.data() : null;
    }
    async function part(db, id) {
        const d = await db.collection(COLL).doc(id).get(server);
        return d.exists ? d.data() : null;
    }
    // every row of the parts that match (subject required, classes optional), in the saved order.
    // null = the Syllabus Master was never imported (the page may fall back to the Google Sheet)
    async function rowsFor(db, subject, classes) {
        const m = await meta(db);
        if (!m || !m.parts) return null;
        const cls = (Array.isArray(classes) ? classes : classes ? [classes] : []).filter(Boolean);
        const ids = Object.keys(m.parts).filter(id => {
            const p = m.parts[id];
            return (!subject || loose(p.sub, subject)) && (!cls.length || cls.some(c => loose(p.cls, c)));
        });
        const docs = await Promise.all(ids.map(id => part(db, id)));
        const out = [];
        docs.forEach(d => { if (d && Array.isArray(d.rows)) d.rows.forEach(r => out.push(r)); });
        return out;
    }
    // a value of a row by column name, not caring about case / spaces (as the sheet pages did)
    function col(row, name) {
        const want = String(name).trim().toLowerCase();
        const k = Object.keys(row || {}).find(x => x.trim().toLowerCase() === want);
        return k ? String(row[k] == null ? '' : row[k]).trim() : '';
    }
    g.MinervaSyllabus = { COLL, HIST, META, norm, partId, loose, meta, part, rowsFor, col };
})(window);
