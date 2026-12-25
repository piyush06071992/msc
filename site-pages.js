// site-pages.js — public website pages (Privacy Policy, Terms, Refund policy, any page the admin adds) and branch contacts.
//  • text lives in Firestore site_pages/{id}: { title, body, order, hidden, updatedAt, updatedBy }  (public read; owner / sub admin write)
//  • until the admin saves a page, the default text below is shown; "Delete" on a default page hides it (hidden: true)
//  • body format: blank line = new paragraph, "## " = heading, "- " = bullet point; no HTML (everything is escaped)
//  • branches (name, address, contact numbers) come from Manage Branches (the branches list is public)
(function (g) {
    const BASE = 'https://firestore.googleapis.com/v1/projects/shop-portal-bbbbb/databases/(default)/documents/';
    const KEY = 'key=AIzaSyCSXjpko1RN6D4a3yYqFYdsZOfdxord-MQ';
    const NAME = 'Minerva Study Circle';
    const DEFAULTS = {
        privacy: { title: 'Privacy Policy', order: 1, body: `This Privacy Policy explains how ${NAME} ("we", "us", "the institute") collects, uses and protects information when students, parents, staff and job applicants use this website and the Minerva app.

## Information we collect
- Student details given at admission: name, roll number, class, section, branch and the contact numbers of the student and parents.
- Academic records: attendance, timetables, exam answers, marks, results and reports.
- Staff and job applicant details given in the staff registration form, including documents uploaded with the application.
- Basic technical information needed to run the service, such as login records and app notification settings.

## How we use it
- To run classes, exams, attendance and results, and to share them with the student and parents.
- To send notices and exam alerts through the website and the app.
- To process job applications and manage staff work.
- To keep the service secure and to fix problems.

## Sharing
We do not sell personal information. It is shared only with the institute's own staff who need it for their work, with service providers who host the website for us, or when the law requires it.

## Security
Logins are required for student, staff and admin areas, and each person sees only what their role allows. No method of storage is completely secure, but we take reasonable steps to protect the information.

## Your choices
Students, parents and staff can ask their branch office to see or correct their information. Notifications can be turned off in the device settings.

## Changes
We may update this policy. The date of the last update is shown on this page.

## Contact
For any question about this policy, please contact your branch office (see Contact).` },
        terms: { title: 'Terms & Conditions', order: 2, body: `By using this website and the Minerva app you agree to these terms.

## Accounts
- Logins are given by the institute to its students, staff and administrators. Keep your password private and do not share your account.
- You are responsible for what is done with your login. Tell your branch office at once if you think someone else has used it.

## Use of the service
- Use the website only for study and institute work.
- Do not try to get into areas or information you are not allowed to see, or disturb the service for others.
- Online exams must be written honestly by the student alone. Breaking exam rules may lead to the result being cancelled.

## Content
Study material, question papers and other content on this website belong to the institute and are for the personal study of its students only. They may not be copied, shared or sold.

## Results and information
We try to keep results, timetables and notices correct and up to date. If you find a mistake, please tell your branch office. The institute's official records are final.

## Availability
The service may sometimes be unavailable for maintenance or because of problems outside our control.

## Changes
We may change these terms. Continuing to use the service means you accept the changed terms.

## Contact
For any question about these terms, please contact your branch office (see Contact).` },
        refund: { title: 'Refund & Cancellation Policy', order: 3, body: `Fees, refunds and cancellations follow the admission terms given to the student at the time of admission at their branch.

## Requests
- A request for cancellation or refund must be made in writing at the branch office where the admission was taken.
- The branch will explain what can be refunded under the admission terms and how long it will take.

## Contact
For any question about fees or refunds, please contact your branch office (see Contact).` }
    };
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const val = (v) => !v ? undefined : 'stringValue' in v ? v.stringValue : 'integerValue' in v ? +v.integerValue : 'doubleValue' in v ? +v.doubleValue
        : 'booleanValue' in v ? v.booleanValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(val) : 'mapValue' in v ? obj(v.mapValue.fields) : undefined;
    const obj = (f) => { const o = {}; Object.keys(f || {}).forEach(k => { o[k] = val(f[k]); }); return o; };
    async function list(path, mask) {
        const r = await fetch(BASE + path + '?pageSize=100' + (mask || []).map(m => '&mask.fieldPaths=' + m).join('') + '&' + KEY);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        return (j.documents || []).map(d => ({ id: d.name.split('/').pop(), ...obj(d.fields) }));
    }
    // all pages to show: saved ones over the defaults; hidden ones left out; in order
    async function pages() {
        let saved = [];
        try { saved = await list('site_pages'); } catch (e) { }
        const map = {};
        Object.keys(DEFAULTS).forEach(id => { map[id] = { id, ...DEFAULTS[id], isDefault: true }; });
        saved.forEach(p => { map[p.id] = { ...(map[p.id] || {}), ...p, id: p.id }; });
        return Object.values(map).filter(p => !p.hidden && p.title).sort((a, b) => (a.order || 99) - (b.order || 99) || String(a.title).localeCompare(b.title));
    }
    function render(body) {
        const out = []; let ul = null;
        String(body || '').replace(/\r/g, '').split(/\n/).forEach(line => {
            const t = line.trim();
            if (/^- /.test(t)) { if (!ul) { ul = []; } ul.push('<li>' + esc(t.slice(2)) + '</li>'); return; }
            if (ul) { out.push('<ul>' + ul.join('') + '</ul>'); ul = null; }
            if (!t) return;
            if (/^## /.test(t)) out.push('<h2>' + esc(t.slice(3)) + '</h2>');
            else out.push('<p>' + esc(t) + '</p>');
        });
        if (ul) out.push('<ul>' + ul.join('') + '</ul>');
        return out.join('');
    }
    // branches with their address and numbers (Manage Branches); inactive ones left out
    async function branches() {
        const KEYC = 'minervaSiteBranches';
        let list0 = [];
        try { list0 = await list('branches', ['name', 'status', 'stage', 'address', 'contacts']); localStorage.setItem(KEYC, JSON.stringify(list0)); }
        catch (e) { try { list0 = JSON.parse(localStorage.getItem(KEYC) || '[]'); } catch (x) { } }
        const nice = (n) => String(n || '').trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
        return list0.filter(b => b.status !== 'INACTIVE' && b.name).map(b => ({
            name: nice(b.name), upcoming: b.stage === 'UPCOMING', address: String(b.address || '').trim(),
            contacts: (Array.isArray(b.contacts) ? b.contacts : []).filter(c => c && String(c.phone || '').trim()).map(c => ({ label: String(c.label || '').trim(), phone: String(c.phone).trim() }))
        })).sort((a, b) => (a.upcoming - b.upcoming) || a.name.localeCompare(b.name));
    }
    const tel = (p) => 'tel:' + String(p).replace(/[^\d+]/g, '');
    g.MinervaSite = { DEFAULTS, pages, render, branches, esc, tel, NAME };
})(window);
