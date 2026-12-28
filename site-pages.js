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
        privacy: { title: 'Privacy Policy', order: 1, body: `Last updated: 28 December 2026

This Privacy Policy explains how ${NAME} ("we", "us", "the institute") collects, uses and protects information when students, parents, staff and job applicants use this website (minervaacademy.web.app) and the Minerva Academy Android app. The app opens this same website, so this policy covers both.

## Who we are
${NAME} is a coaching institute. Our branches, addresses and phone numbers are listed on the Contact page. For privacy questions you can also write to info@minerva.academy.

## Information we collect
- Student details given at admission: name, roll number, class, section, branch, date of birth, photo, and the contact numbers of the student and parents.
- Academic records: attendance, leave, timetables, study material use, exam answers (online answers and scanned OMR answer sheets), marks, results and report cards.
- Staff details: name, contact details, subjects, duties, attendance and leave.
- Job applicant details given in the staff registration form, including the documents uploaded with the application.
- Login details: your login ID and the phone number used for a one-time code (OTP) where that is used.
- App and device information: a notification token so we can send you notices, and, only while an online exam is running, the exam lock status of the device (for example "exam started", "app pinned", "submitted"). We do not read your contacts, photos, files, location, camera or microphone.

## How we use it
- To run classes, exams, attendance and results, and to share them with the student and parents.
- To keep online exams fair: during an exam the app keeps the exam screen in front and reports its lock status to the invigilator.
- To send notices, reminders and exam alerts through the website and the app.
- To process job applications and manage staff work.
- To keep the service secure and to fix problems.

## Services we use
- Google Firebase (Google LLC) hosts the website and stores the data, and provides login, file storage and app notifications.
- Supabase is used to store and sync attendance records.
- Google reCAPTCHA protects the phone login from misuse.
- When you choose to share something on WhatsApp, it opens the WhatsApp app; what you send there follows WhatsApp's own policy.
These providers process the data only to run the service for us. We do not use advertising, and we do not sell, rent or trade personal information.

## Who can see your information
Each person sees only what their role allows. Students and parents see the student's own records. Teachers and office staff see the records they need for their work. Results may be shown to the class only if the institute publishes a merit list. We share information outside the institute only when the law requires it.

## Children
Most of our students are under 18. Their information is given to us by the student and parents at admission, for the purpose of the student's studies. Parents can ask to see, correct or delete their child's information (see "Delete your account").

## How long we keep information
- Student and staff records are kept while the person is with the institute and for up to 3 years after they leave, so that results, certificates and records can be confirmed.
- Job applications that are not accepted are deleted within 1 year.
- A notification token stops working when the app is uninstalled; exam lock status is kept only with that exam's records.

## Security
Logins are required for student, staff and admin areas, data is sent over encrypted (HTTPS) connections, and access is limited by role. No method of storage is completely secure, but we take reasonable steps to protect the information.

## Your choices and rights
- You can ask your branch office, or write to info@minerva.academy, to see or correct your information.
- You can ask for your account and data to be deleted. See the page "Delete your account".
- You can turn off app notifications in your phone settings.

## Changes
We may update this policy. The date of the last update is shown at the top of this page.

## Contact
${NAME}: see the Contact page for branch addresses and phone numbers, or write to info@minerva.academy.` },
        'delete-account': { title: 'Delete your account', order: 4, body: `This page explains how to ask ${NAME} to delete your Minerva Academy account (website and Android app) and your data.

## How to ask
- Write to info@minerva.academy from your registered email, or give a written request at your branch office.
- Write your name, your login ID or roll number, your branch, and "Please delete my account". A parent can ask for a student's account.
- We may call the registered phone number to confirm that the request is really from you.

## What we delete
- Your login (you can no longer sign in to the website or the app).
- Your profile details, photo, contact numbers, app notification tokens and uploaded documents.
- For job applicants: the application and all documents uploaded with it.

## What we keep, and for how long
- Marks, results and attendance needed for the institute's official academic records and for certificates are kept for up to 3 years after you leave, and then deleted.
- Fee and payment records are kept as long as the law requires.
- Anything we keep is kept only for these purposes and is not used for anything else.

## How long it takes
We complete the request within 30 days and tell you when it is done.

## Delete only some data
You can also ask us to delete only some data (for example your photo or an uploaded document) without deleting the account. Use the same steps above.` },
        terms: { title: 'Terms & Conditions', order: 2, body: `By using this website and the Minerva app you agree to these terms.

## Accounts
- Logins are given by the institute to its students, staff and administrators. Keep your password private and do not share your account.
- You are responsible for what is done with your login. Tell your branch office at once if you think someone else has used it.

## Use of the service
- Use the website only for study and institute work.
- Do not try to get into areas or information you are not allowed to see, or disturb the service for others.
- Online exams must be written honestly by the student alone. Breaking exam rules may lead to the result being cancelled.
- During an online exam in the app, the exam screen stays locked in front until the exam ends or the invigilator unlocks it, and the lock status is shown to the invigilator.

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
