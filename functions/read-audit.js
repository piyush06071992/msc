// read-audit.js — SERVER read counter (temporary, switches itself off after AUDIT_UNTIL, like read-audit.js of the pages).
// Counts the database reads every Cloud Function makes, by collection, and adds them to the same daily list the pages
// use (read_audit/{date}_fn_{function}_{shard}, shown on admin-read-audit.html as "⚙ server: <function>").
// Only function names, collection names and counts are saved; no student or staff data.
// Counted like Firestore bills them: a query = the documents it returns (an empty query = 1), getAll / doc get = 1 per
// document. Counts are saved at most every 20 s per server copy (and on its next run if it went to sleep), so the last
// few seconds of a day can land on the next day.
const AUDIT_UNTIL = "2027-01-10";
const IST = 5.5 * 3600e3;
const day = () => new Date(Date.now() + IST).toISOString().slice(0, 10);

function install(admin) {
    if (day() > AUDIT_UNTIL) return;
    let F;
    try { F = require("@google-cloud/firestore"); } catch (e) { return; }
    if (!F || !F.Query || F.Query.prototype.__readAudit) return;
    F.Query.prototype.__readAudit = true;
    const fn = String(process.env.FUNCTION_TARGET || process.env.K_SERVICE || "unknown").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
    const shard = Math.floor(Math.random() * 10);
    let pending = {}, total = 0, last = Date.now(), saving = false;
    const collOfQuery = (q) => { try { return (q._queryOptions.allDescendants ? "group:" : "") + q._queryOptions.collectionId; } catch (e) { return "?"; } };
    const collOfRef = (r) => { try { return r.parent.id; } catch (e) { return "?"; } };
    const add = (coll, n, how) => {
        if (day() > AUDIT_UNTIL) return;
        const k = `${String(coll).slice(0, 80)} [${how}]`;
        pending[k] = (pending[k] || 0) + n; total += n;
        if (Date.now() - last > 20000) save();
    };
    function save() {
        if (saving || !total) return;
        saving = true; last = Date.now();
        const counts = {}, inc = admin.firestore.FieldValue.increment, n = total;
        Object.keys(pending).forEach((k) => { counts[k] = inc(pending[k]); });
        pending = {}; total = 0;
        admin.firestore().collection("read_audit").doc(`${day()}_fn_${fn}_${shard}`)
            .set({ page: "⚙ server: " + fn, server: true, date: day(), counts, reads: inc(n), visits: inc(1), at: Date.now() }, { merge: true })
            .catch((e) => console.warn("[read audit] not saved", e.message))
            .finally(() => { saving = false; });
    }
    const t = setInterval(save, 30000); if (t.unref) t.unref();
    // queries (collections are queries too)
    const qGet = F.Query.prototype.get;
    F.Query.prototype.get = function () {
        const c = collOfQuery(this);
        return qGet.apply(this, arguments).then((s) => { try { add(c, Math.max(1, s.size), "query"); } catch (e) { } return s; });
    };
    // single documents (doc.get() goes through getAll) and getAll
    const all = F.Firestore.prototype.getAll;
    F.Firestore.prototype.getAll = function (...args) {
        const refs = args.filter((a) => a && a.path && a.parent);
        return all.apply(this, args).then((docs) => { try { const by = {}; refs.forEach((r) => { const c = collOfRef(r); by[c] = (by[c] || 0) + 1; }); Object.keys(by).forEach((c) => add(c, by[c], "doc")); } catch (e) { } return docs; });
    };
    // reads inside transactions
    const tGet = F.Transaction.prototype.get;
    F.Transaction.prototype.get = function (x) {
        return tGet.apply(this, arguments).then((s) => { try { if (s && typeof s.size === "number") add(collOfQuery(x), Math.max(1, s.size), "query"); else add(collOfRef(x), 1, "doc"); } catch (e) { } return s; });
    };
    const tAll = F.Transaction.prototype.getAll;
    F.Transaction.prototype.getAll = function (...args) {
        const refs = args.filter((a) => a && a.path && a.parent);
        return tAll.apply(this, args).then((docs) => { try { refs.forEach((r) => add(collOfRef(r), 1, "doc")); } catch (e) { } return docs; });
    };
}
module.exports = { install };
