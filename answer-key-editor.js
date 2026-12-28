// =====================================================================================
// ANSWER KEY EDITOR — one editor for admin-exam (Manage Uploads → 🔑 Answer Key) and for paper
// coordinators in teacher-exam (their merged paper → Paper & Key).
//   Excel / edited answers -> MCQ / numeric, marking, subject ranges, bonus / drop, choice questions,
//   OMR preview -> answer_keys (every branch of the paper) + exam_answer_keys (the evaluator's key),
//   saved results worked out again.
//   akOpen(group, savedKey, { readOnly, readOnlyText, onSaved })  ·  openAnswerKeyModal(groupKey) (admin list)
// Needs page globals: db, activeCenter, getCollection (admin) or ExamCtx (both), MinervaOMR, XLSX.
// =====================================================================================
(function () {
    const html = `   <!-- ANSWER KEY MODAL -->
    <div id="omr-preview-modal" class="fixed inset-0 bg-slate-900/85 backdrop-blur-sm z-[470] hidden items-center justify-center p-2 sm:p-4">
        <div class="bg-white rounded-2xl w-full max-w-4xl max-h-[96vh] overflow-hidden flex flex-col shadow-2xl">
            <div class="p-3 bg-slate-900 text-white flex items-center justify-between gap-2">
                <h3 id="omr-preview-title" class="text-xs font-black uppercase tracking-widest">OMR preview</h3>
                <div class="flex gap-2"><button type="button" onclick="akPrintPreview()" class="px-3 py-2 rounded-lg bg-white text-slate-900 font-black text-[10px] uppercase tracking-widest">🖨 Print</button>
                <button type="button" onclick="document.getElementById('omr-preview-modal').classList.replace('flex','hidden')" class="w-9 h-9 rounded-full bg-white/15 hover:bg-rose-500 font-black">✕</button></div>
            </div>
            <div class="overflow-auto custom-scroll bg-slate-300 p-3"><div id="omr-preview-body" class="mx-auto bg-white shadow-lg" style="width:min(100%, 820px);"></div></div>
        </div>
    </div>

    <div id="answer-key-modal" class="fixed inset-0 bg-slate-900/85 backdrop-blur-md z-[450] hidden items-center justify-center p-2 sm:p-4">
        <div class="bg-white rounded-[2rem] w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col max-h-[96vh]">
            <div class="p-4 sm:p-5 bg-amber-500 border-b border-amber-600 flex justify-between items-center shrink-0 text-white">
                <div>
                    <h3 class="font-black text-lg uppercase tracking-tighter">Upload Excel Answer Key</h3>
                    <p class="text-[9px] font-bold text-amber-100 uppercase tracking-widest mt-0.5">Map sheet name, start rows, and columns for automated import</p>
                </div>
                <button onclick="closeAnswerKeyModal()" class="bg-amber-600 text-amber-100 hover:bg-rose-500 hover:text-white w-8 h-8 rounded-full font-black text-base transition-colors flex items-center justify-center">✕</button>
            </div>
            
            <div class="flex-1 overflow-y-auto custom-scroll flex flex-col p-6 space-y-5 bg-slate-50">
                <!-- File Selector -->
                <div id="ak-pattern-banner" class="hidden"></div>
                <div id="ak-ro-note" class="hidden bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold rounded-2xl p-3"></div>
                <div id="ak-file-step" class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                    <label class="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">1. Select Answer Key Excel File (.xlsx / .xls)</label>
                    <input type="file" id="ak-excel-file" accept=".xlsx, .xls" onchange="handleExcelFileSelect(event)" class="w-full text-xs file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-[10px] file:font-black file:uppercase file:bg-amber-50 file:text-amber-700 hover:file:bg-amber-100 cursor-pointer border border-slate-300 bg-slate-50 p-1.5 rounded-xl">
                </div>

                <!-- Sheet & Row Mapping Config -->
                <div id="ak-excel-config" class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4 hidden">
                    <h4 class="font-black text-slate-800 text-xs uppercase tracking-widest border-b pb-2">2. Map Table Coordinates</h4>
                    
                   <div class="grid grid-cols-1 gap-4">
                        <div>
                            <label class="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Subsheet / Tab Name</label>
                            <select id="ak-sheet-select" onchange="akSheetChanged()" class="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold outline-none cursor-pointer"></select>
                            <p id="ak-sheet-hint" class="text-[11px] font-bold mt-1.5 hidden"></p>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                        <div>
                            <label class="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Start Row Number (e.g. 5)</label>
                            <input type="number" id="ak-start-row" value="1" min="1" class="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-center outline-none">
                        </div>
                        <div>
                            <label class="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Q.No Column (e.g. A)</label>
                            <input type="text" id="ak-q-col" value="A" class="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-center uppercase outline-none">
                        </div>
                        <div>
                            <label class="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Answer Column (e.g. B)</label>
                            <input type="text" id="ak-ans-col" value="B" class="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-center uppercase outline-none">
                        </div>
                    </div>

                    <button onclick="parseExcelAnswerKey()" class="w-full bg-indigo-600 hover:bg-indigo-700 text-white py-3 rounded-xl font-black uppercase text-xs tracking-widest shadow-md transition-colors mt-2">📥 Extract & Preview Answers</button>
                </div>

                <!-- Preview Box -->
                <div id="ak-preview-box" class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm hidden">
                    <h4 class="font-black text-emerald-700 text-xs uppercase tracking-widest mb-3 border-b pb-2">3. Extracted Answers Preview</h4>
                    <div id="ak-preview-content" class="max-h-48 overflow-y-auto custom-scroll text-xs font-bold text-slate-700 space-y-1 p-2 bg-slate-50 rounded-xl"></div>
                </div>
                <!-- OMR settings: types come from the key (A-D = MCQ, numbers = Numeric) -->
                <div id="ak-omr-box" class="bg-white p-5 rounded-2xl border-2 border-rose-200 shadow-sm space-y-4 hidden">
                    <h4 class="font-black text-rose-800 text-xs uppercase tracking-widest border-b pb-2">4. OMR sheet &amp; marking</h4>
                    <div id="ak-omr-summary" class="text-xs font-bold text-slate-700"></div>
                    <details id="ak-edit-wrap" class="bg-slate-50 border border-slate-200 rounded-xl p-3">
                        <summary class="text-[11px] font-black text-slate-800 uppercase tracking-widest cursor-pointer">✏️ Edit answers <span id="ak-edit-count" class="normal-case tracking-normal font-bold text-amber-700"></span></summary>
                        <p class="text-[10px] font-bold text-slate-500 mt-2">Type A–D (or 1–4 for older keys) or a whole number. Changes are checked at once and saved with Save.</p>
                        <div id="ak-edit-grid" class="mt-2 grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-1.5"></div>
                    </details>
                    <label class="flex items-start gap-2 text-[11px] font-bold text-slate-700 cursor-pointer"><input type="checkbox" id="ak-legacy-1234" onchange="akToggleLegacy()" class="mt-0.5 w-4 h-4 accent-rose-600">
                        <span>MCQ answers in this key are written as <b>1 2 3 4</b> (older keys). Then list the numeric questions below.</span></label>
                    <div id="ak-legacy-wrap" class="hidden">
                        <label class="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Numeric questions (e.g. 21-25, 46-50, 71-75)</label>
                        <input type="text" id="ak-num-ranges" oninput="akRefresh()" placeholder="leave empty if all are MCQ" class="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold">
                    </div>
                    <div class="flex flex-wrap items-end gap-4">
                        <div><label class="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Highest numeric digits</label>
                            <input type="number" id="ak-num-digits" min="4" max="8" oninput="akRefresh()" class="w-24 p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-center"></div>
                        <p class="text-[10px] font-bold text-slate-400 flex-1 min-w-[180px]">Every numeric question on the sheet gets this many digit columns (at least 4, same for all, so the grid gives no hint). Longer answers get more columns.</p>
                    </div>
                    <div class="space-y-2">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Marking for the whole paper</p>
                        <div class="flex flex-wrap gap-4 text-[11px] font-bold text-slate-700">
                            <span>MCQ: + <input id="ak-mcq-c" type="number" step="any" value="4" oninput="akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> wrong <input id="ak-mcq-w" type="number" step="any" value="-1" oninput="akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> blank <input id="ak-mcq-u" type="number" step="any" value="0" oninput="akRefresh()" class="w-12 p-1 border border-slate-300 rounded"></span>
                            <span>Numeric: + <input id="ak-num-c" type="number" step="any" value="4" oninput="akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> wrong <input id="ak-num-w" type="number" step="any" value="-1" oninput="akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> blank <input id="ak-num-u" type="number" step="any" value="0" oninput="akRefresh()" class="w-12 p-1 border border-slate-300 rounded"></span>
                        </div>
                        <div id="ak-mark-rules" class="space-y-1.5"></div>
                        <button type="button" onclick="akAddRule()" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-black text-[10px] uppercase tracking-widest">+ Different marking for a question range</button>
                    </div>
                    <div class="space-y-2">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Subjects by question range <span class="normal-case tracking-normal font-bold text-slate-400">(for subject-wise results only, not printed on the OMR)</span></p>
                        <div id="ak-subj-rows" class="space-y-1.5"></div>
                        <button type="button" onclick="akAddSubject()" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-black text-[10px] uppercase tracking-widest">+ Add subject range</button>
                    </div>
                    <div class="space-y-2">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Bonus / dropped questions <span class="normal-case tracking-normal font-bold text-slate-400">(for everyone; can be changed after the exam — saved results are worked out again)</span></p>
                        <div class="grid sm:grid-cols-3 gap-2 text-[11px] font-bold text-slate-700">
                            <label>★ Bonus to everyone<input id="ak-bonus-all" oninput="akRefresh()" placeholder="e.g. 12, 40-41" class="mt-1 w-full p-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold"></label>
                            <label>★ Bonus if attempted<input id="ak-bonus-att" oninput="akRefresh()" placeholder="e.g. 7" class="mt-1 w-full p-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold"></label>
                            <label>⨯ Drop (no marks, not in total)<input id="ak-drop" oninput="akRefresh()" placeholder="e.g. 30" class="mt-1 w-full p-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold"></label>
                        </div>
                        <div id="ak-bonus-pick" class="border border-slate-200 rounded-xl p-2 bg-slate-50/60"></div>
                    </div>
                    <div class="space-y-2">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Choice questions <span class="normal-case tracking-normal font-bold text-slate-400">(e.g. Q21–30: attempt any 6 — printed on the OMR sheet)</span></p>
                        <div id="ak-choice-rows" class="space-y-1.5"></div>
                        <button type="button" onclick="akAddChoice()" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-black text-[10px] uppercase tracking-widest">+ Choice: attempt N of a question range</button>
                    </div>
                    <div class="flex flex-wrap gap-2 pt-1">
                        <button type="button" onclick="akPreviewOmr(true)" class="px-4 py-2.5 rounded-xl bg-slate-900 text-white font-black text-[10px] uppercase tracking-widest">👁 Answer-key OMR (filled)</button>
                        <button type="button" onclick="akPreviewOmr(false)" class="px-4 py-2.5 rounded-xl bg-white border-2 border-slate-300 text-slate-800 font-black text-[10px] uppercase tracking-widest">👁 Blank student OMR</button>
                        <button type="button" onclick="akBlankOmrOpen()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[10px] uppercase tracking-widest">⬇️ Reusable OMR (no name, no QR)</button>
                    </div>
                </div>
            </div>
            <div class="p-4 bg-white border-t border-slate-200 shrink-0">
                <button type="button" onclick="akDownloadExcel()" id="btn-ak-excel" class="w-full mb-2 py-3 bg-white border-2 border-emerald-500 text-emerald-700 hover:bg-emerald-50 rounded-xl font-black uppercase text-xs tracking-widest hidden">⬇️ Download answer key (Excel)</button>
                <button onclick="saveAnswerKey()" id="btn-save-ak" class="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black uppercase text-xs tracking-widest shadow-md transition-all active:scale-95 hidden">💾 Save Answer Key to Database</button>
            </div>
        </div>
    </div>`;
    const mount = () => { if (!document.getElementById('answer-key-modal')) document.body.insertAdjacentHTML('beforeend', html); };
    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();

// the paper's exam date: from the group, else the admin page's date list
function akDate() {
    const g = window._currentAkGroup || {};
    const el = document.getElementById('manage-uploads-date');
    return g.date || (g.targets && g.targets[0] && g.targets[0].date) || (el ? el.value : '') || '';
}
// refresh the admin "Manage Uploads" list when this page has it
function akRefreshList() { if (typeof fetchMasterUploadsForDate === 'function' && document.getElementById('manage-uploads-date')) fetchMasterUploadsForDate(); }
// a branch collection: the open branch -> its selected session; another branch -> its current session
function akColl(name, branch) {
    const cur = String(activeCenter || '').toUpperCase(), b = String(branch || cur).toUpperCase();
    if (b === cur && typeof getCollection === 'function') return getCollection(name);
    if (window.ExamCtx) return db.collection(ExamCtx.prefixOf(b) + name);
    return db.collection((b === 'GHUMARWIN' ? '' : b.toLowerCase() + '_') + name);
}
// branches of the paper (a merged paper of two branches gets its key in both)
function akBranches(group) {
    const list = [...new Set((group.targets || []).map(t => String(t.branch || activeCenter || '').toUpperCase()).filter(Boolean))];
    return list.length ? list : [String(activeCenter || 'GHUMARWIN').toUpperCase()];
}

async function viewAnswerKeyModal(groupKey) {
    let akData = window._loadedAnswerKeys ? window._loadedAnswerKeys[groupKey] : null;
    // one key per paper group: what the evaluator uses (exam_answer_keys) is laid over this upload's copy
    if (akData && window.PaperPublish) try { akData = await PaperPublish.withMaster(db, akData, ((window._masterUploadGroups || {})[groupKey] || {}).series); } catch (e) { }
    if (!akData || !akData.answers) return alert("No answer key found for this batch.");

    let uniqueMap = new Map();
    
    // Check if the data is flat { "1": "A" } or nested by subject { "PHYSICS": { "1": "A" } }
    const firstKey = Object.keys(akData.answers)[0];
    const isNested = isNaN(parseInt(firstKey));

    if (isNested) {
        // Legacy Support: Nested by subject
        Object.keys(akData.answers).forEach(sub => {
            const qMap = akData.answers[sub];
            Object.keys(qMap).forEach(qNum => {
                const qInt = parseInt(qNum);
                uniqueMap.set(qInt, { qNum: qInt, ans: qMap[qNum] });
            });
        });
    } else {
        // New Unified Support: Flat dictionary
        Object.keys(akData.answers).forEach(qNum => {
            const qInt = parseInt(qNum);
            uniqueMap.set(qInt, { qNum: qInt, ans: akData.answers[qNum] });
        });
    }

    let allQuestions = Array.from(uniqueMap.values()).sort((a, b) => a.qNum - b.qNum);

    let gridHtml = '<div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">';
    allQuestions.forEach(item => {
        gridHtml += `
            <div class="bg-white border border-slate-200 p-2.5 rounded-xl shadow-2xs flex flex-col items-center justify-center">
                <span class="text-[9px] font-black text-slate-400 uppercase">Q${item.qNum}</span>
                <span class="font-black text-teal-700 text-sm mt-0.5">${item.ans}</span>
            </div>
        `;
    });
    gridHtml += '</div>';

    let viewer = document.getElementById('ak-viewer-modal');
    if (!viewer) {
        viewer = document.createElement('div');
        viewer.id = 'ak-viewer-modal';
        viewer.className = 'fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[500] flex items-center justify-center p-4';
        document.body.appendChild(viewer);
    }
    viewer.innerHTML = `
        <div class="bg-white rounded-[2rem] w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div class="p-4 bg-amber-500 text-white font-black uppercase text-sm flex justify-between items-center shrink-0">
                <span>View Saved Answer Key (Question Number-Wise)</span>
                <button onclick="akViewExcel('${groupKey}')" class="ml-auto bg-white text-emerald-700 hover:bg-emerald-50 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest">⬇️ Excel</button>
                <button onclick="document.getElementById('ak-viewer-modal').remove(); openAnswerKeyModal('${groupKey}'); setTimeout(() => { const w = document.getElementById('ak-edit-wrap'); if (w) { w.open = true; w.scrollIntoView({ block: 'start' }); } }, 300);" class="ml-2 mr-2 bg-white text-amber-700 hover:bg-amber-50 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest">✏️ Edit</button>
                <button onclick="document.getElementById('ak-viewer-modal').remove()" class="bg-amber-600 hover:bg-rose-500 w-8 h-8 rounded-full text-white font-black flex items-center justify-center">✕</button>
            </div>
            <div class="p-6 overflow-y-auto custom-scroll bg-slate-50 flex-1">
                ${gridHtml}
            </div>
        </div>
    `;
}

async function akViewExcel(groupKey) {
    let k = window._loadedAnswerKeys ? window._loadedAnswerKeys[groupKey] : null;
    if (!k || !window.MinervaParts) return alert('No answer key found for this batch.');
    if (window.PaperPublish) try { k = await PaperPublish.withMaster(db, k, ((window._masterUploadGroups || {})[groupKey] || {}).series); } catch (e) { }
    const g = (window._masterUploadGroups || {})[groupKey] || {};
    const ranges = (k.subjectRanges || []).map(r => ({ subject: r.subject, start: r.from ?? r.start, end: r.to ?? r.end }));
    if (!ranges.length && g.parts && g.parts.b && g.parts.b.order) g.parts.b.order.forEach(o => ranges.push({ subject: o.subject, start: o.start, end: o.end }));
    const name = [g.sharedGroupCode || [...new Set((g.targets || []).map(t => t.sub))].join(' '), (typeof mdSeriesLabel === 'function' ? mdSeriesLabel(g) : 'Series ' + (g.series || 'A')), akDate()].filter(Boolean).join(' ');
    MinervaParts.keyExcel('Answer key ' + name, [{ name: 'Answer key', answers: k.answers, ranges }]);
}

async function deleteAnswerKey(groupKey) {
    if (!confirm("Are you sure you want to delete the Answer Key for this batch?")) return;
    try {
        await getCollection("answer_keys").doc(groupKey).delete();
        alert("🗑️ Answer Key deleted successfully!");
        if (akDate()) akRefreshList();
    } catch (e) {
        alert("Failed to delete answer key: " + e.message);
    }
}        
// upload history (paper-publish.js): who deleted / replaced which paper
function akLogPaper(action, group, extra) {
    if (!window.PaperPublish || !PaperPublish.log || !group) return Promise.resolve();
    const t0 = (group.targets || [])[0] || {};
    return PaperPublish.log(db, Object.assign({ action, date: group.date || t0.date || (typeof akDate === 'function' ? akDate() : ''), series: group.series || '', code: group.code || group.sharedGroupCode || '',
        paperGroupId: '', kind: group.optional || group.optSub ? 'optional' : 'normal', fileName: group.qpName || '',
        sections: [...new Set((group.targets || []).map(t => `${t.cls}-${t.sec}` + (t.branch ? ` (${String(t.branch).toUpperCase()})` : '')))],
        subjects: [...new Set((group.targets || []).map(t => t.sub).filter(Boolean))],
        replaced: [{ fileName: group.qpName || '', by: group.uploadedBy || '', at: Number(group.uploadedAt) || 0, sections: [] }] }, extra || {}));
}
async function deleteMasterUploadBatch(groupKey) {
    const group = window._masterUploadGroups[groupKey];
    if (!group) return;

    if (!confirm(`Are you sure you want to delete this ENTIRE batch?\n\nThis will remove the PDF mapping for ALL ${group.targets.length} linked subjects, and permanently delete the physical file(s) from Firebase.`)) return;

    try {
        const batch = db.batch();
        group.targets.forEach(t => {
            batch.delete(getCollection("question_papers").doc(t.docId));
        });
        await batch.commit();

        // a shared (coordinator) paper also has records in the other branches: delete them too, then the file
        if (group.qpPath && window.MinervaPaperLayout && MinervaPaperLayout.deleteEverywhere) await MinervaPaperLayout.deleteEverywhere(group.qpPath);
        else if (group.qpPath) await firebase.storage().ref(group.qpPath).delete().catch(e => console.log("Storage QP delete error:", e));
        if (group.omrPath) await firebase.storage().ref(group.omrPath).delete().catch(e => console.log("Storage OMR delete error:", e));

        await akLogPaper('delete', group);
        alert("✅ Master batch and physical files successfully deleted.");
        akRefreshList(); 
    } catch (e) {
        alert("Delete failed: " + e.message);
    }
}

// new PDF in place of a batch's paper (all branches); the answer key stays linked
function replaceMasterUploadPdf(groupKey) {
    const group = window._masterUploadGroups[groupKey];
    if (!group || !group.qpPath) return alert('This batch has no question paper file.');
    const sel = document.getElementById('rep-layout-' + groupKey);
    const layout = (sel && sel.value) || group.layout || 'A4_STANDARD';
    const name = sel && sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : layout;
    if (!confirm(`Replace this paper with a new PDF?\n\nPrint format: ${name}\n\nThe answer key and all linked sections (every branch) stay as they are.`)) return;
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf';
    inp.onchange = async () => {
        const file = inp.files[0]; if (!file) return;
        if (file.type !== 'application/pdf') return alert('Only PDF files are allowed.');
        try {
            const n = await MinervaPaperLayout.replaceEverywhere(group.qpPath, file, layout);
            await akLogPaper('replace-pdf', group, { fileName: file.name });
            alert(`✅ Paper replaced (${name}) for ${n} section record(s). The answer key is kept.`);
        } catch (e) { console.error(e); alert('Replace failed: ' + e.message); }
        akRefreshList();
    };
    inp.click();
}

async function removeSingleTargetFromMaster(groupKey, docId) {
    const group = window._masterUploadGroups[groupKey];
    const targetInfo = group.targets.find(t => t.docId === docId);

    if (!confirm(`Remove ${targetInfo.sub} (${targetInfo.cls} Sec ${targetInfo.sec}) from this package? \n\nThe physical PDF will remain available for the other subjects.`)) return;

    try {
        await getCollection("question_papers").doc(docId).delete();
        await akLogPaper('unlink', Object.assign({}, group, { targets: [targetInfo] }));
        alert("✅ Subject unlinked from Master PDF.");
        akRefreshList(); 
    } catch (e) {
        alert("Failed to remove target: " + e.message);
    }
}

// --- EXCEL ANSWER KEY ENGINE ---
window._currentAkGroup = null;
window._loadedWorkbook = null;
window._tempGlobalAnswers = null;

async function openAnswerKeyModal(groupKey) {
    const group = window._masterUploadGroups[groupKey];
    if (!group) return;
    return akOpen(group, window._loadedAnswerKeys ? window._loadedAnswerKeys[groupKey] : null, {});
}
// group: { groupKey, date, targets: [{ cls, sec, sub, date, branch }], subjects?, paperGroupIds? }
// opts.readOnly -> view only (a coordinator once a key is saved); opts.onSaved -> called after saving
async function akOpen(group, saved, opts) {
    opts = opts || {};
    window._currentAkGroup = group;
    window._akOnSaved = opts.onSaved || null;
    // one key per paper group: the group's saved key is THE key of every upload of that paper
    let fromMaster = false;
    window._akDefaultSubjects = null;
    try { window._akDefaultSubjects = await akSubjectsFromPaperGroup(); } catch (e) { console.warn('paper group subjects not read', e); }
    if (window.PaperPublish) try {
        const pgs = await akFindPaperGroups();
        const ids = (saved && saved.paperGroupIds && saved.paperGroupIds.length) ? saved.paperGroupIds : pgs.map(p => p.id);
        if (ids.length) {
            const m = await PaperPublish.withMaster(db, { ...(saved || {}), paperGroupIds: ids }, group.series);
            if (m && m.answers) { fromMaster = !saved; saved = m; }
        }
    } catch (e) { console.warn('paper group key not read', e); }
    if (fromMaster && opts.lockIfMaster) { opts = { ...opts, readOnly: true }; }

    // Reset UI state cleanly so a new file forces a fresh read
    document.getElementById('ak-excel-file').value = '';
    document.getElementById('ak-excel-config').classList.add('hidden');
    document.getElementById('ak-preview-box').classList.add('hidden');
    document.getElementById('btn-save-ak').classList.add('hidden');
    document.getElementById('btn-ak-excel').classList.add('hidden');
    window._loadedWorkbook = null;
    window._tempGlobalAnswers = null;
    document.getElementById('ak-omr-box').classList.add('hidden');
    const ro = !!opts.readOnly;
    document.getElementById('ak-file-step').classList.toggle('hidden', ro);
    const note = document.getElementById('ak-ro-note');
    note.classList.toggle('hidden', !ro);
    note.textContent = ro ? (opts.readOnlyText || 'The answer key is saved. Changes, bonus and dropped questions are made by the exam office (admin).') : '';
    window._akReadOnly = ro;

    document.getElementById('answer-key-modal').classList.replace('hidden', 'flex');
    // a paper staged with an Exam Pattern: banner + the pattern key form (pattern-key.js); nothing changes for other papers
    delete document.getElementById('btn-save-ak').dataset.patternLock;
    if (window.MinervaPatternKey) MinervaPatternKey.offer(group, saved, opts).catch(e => console.warn('pattern key form', e));
    // a key saved earlier: open its OMR settings straight away (no new upload needed)
    if (saved && saved.answers) {
        const flat = {};
        const firstKey = Object.keys(saved.answers)[0];
        if (firstKey !== undefined && isNaN(parseInt(firstKey))) Object.values(saved.answers).forEach(m => Object.keys(m || {}).forEach(q => { flat[parseInt(q)] = String(m[q]).trim().toUpperCase(); }));
        else Object.keys(saved.answers).forEach(q => { flat[parseInt(q)] = String(saved.answers[q]).trim().toUpperCase(); });
        window._tempGlobalAnswers = flat;
        akAfterParse(flat, saved);
        document.getElementById('btn-ak-excel').classList.remove('hidden');
        if (!ro) document.getElementById('btn-save-ak').classList.remove('hidden');
    }
}

// the key as it stands in the window (saved key, or the Excel / edits not saved yet) as an Excel file
function akDownloadExcel() {
    const ans = window._tempGlobalAnswers || {};
    if (!Object.keys(ans).length || !window.MinervaParts) return alert('No answer key to download.');
    const notes = {};
    const mark = (id, txt) => { const el = document.getElementById(id); if (el && el.value.trim()) akParseRanges(el.value).forEach(q => { notes[q] = notes[q] ? notes[q] + ', ' + txt : txt; }); };
    try { mark('ak-bonus-all', 'Bonus to everyone'); mark('ak-bonus-att', 'Bonus if attempted'); mark('ak-drop', 'Dropped'); } catch (e) { }
    const g = window._currentAkGroup || {};
    const name = [g.sharedGroupCode || (g.subjects || []).join(' ') || ((g.targets || [])[0] || {}).sub || '', akDate()].filter(Boolean).join(' ');
    MinervaParts.keyExcel('Answer key ' + name, [{ name: 'Answer key', answers: ans, ranges: akSubjRows.map(r => ({ subject: r.subject, start: r.from, end: r.to })), notes: Object.keys(notes).length ? notes : null }]);
}

function closeAnswerKeyModal() {
    document.getElementById('answer-key-modal').classList.replace('flex', 'hidden');
}

function handleExcelFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(evt) {
        try {
            const data = new Uint8Array(evt.target.result);
            window._loadedWorkbook = XLSX.read(data, { type: 'array' });
            
            // Populate sheet select options
            // every tab, with its exact Excel name; the tab that looks most like an answer key is picked
            const sheetNames = window._loadedWorkbook.SheetNames;
            const sheetSelect = document.getElementById('ak-sheet-select');
            const escA = (x) => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
            sheetSelect.innerHTML = sheetNames.map((s, i) => `<option value="${escA(s)}">${i + 1}. ${escA(s)}</option>`).join('');
            let best = null;
            sheetNames.forEach(name => { const g = akGuessLayout(name); if (g && (!best || g.count > best.count)) best = { ...g, name }; });
            if (best) sheetSelect.value = best.name;
            akSheetChanged(true);

            document.getElementById('ak-excel-config').classList.remove('hidden');
            document.getElementById('ak-preview-box').classList.add('hidden');
            document.getElementById('btn-save-ak').classList.add('hidden');
        } catch (err) {
            alert("Error reading Excel file: " + err.message);
        }
    };
    reader.readAsArrayBuffer(file);
}

// ---- find the answer key inside a tab: a column 1, 2, 3 … with the answer (1–6 / A–F) in the next column ----
const AK_OPTION = /^([1-6]|[A-Fa-f])$/;
const AK_ANSWER = /^([A-Fa-f]|-?\d{1,5}(\.\d+)?)$/;          // an option, or a numeric answer (not a phone number)
// all cells from Excel row 1 / column A, so rows[r] is Excel row r+1 even when the sheet starts with empty rows
function akRows(ws) {
    const ref = ws && ws['!ref'];
    if (!ref) return [];
    const r = XLSX.utils.decode_range(ref); r.s.r = 0; r.s.c = 0;
    return XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', range: XLSX.utils.encode_range(r) });
}
function akColLetter(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function akGuessLayout(sheetName) {
    const ws = window._loadedWorkbook && window._loadedWorkbook.Sheets[sheetName];
    if (!ws) return null;
    const rows = akRows(ws);
    let best = null;
    const width = Math.min(60, rows.reduce((m, r) => Math.max(m, (r || []).length), 0));
    for (let c = 0; c + 1 < width; c++) {
        for (let r = 0; r < rows.length; r++) {
            const q = parseInt((rows[r] || [])[c]);
            if (q !== 1) continue;                               // a key starts at question 1
            let n = 0;
            while (r + n < rows.length) {
                const row = rows[r + n] || [];
                if (parseInt(row[c]) !== n + 1 || !AK_ANSWER.test(String(row[c + 1]).trim())) break;
                n++;
            }
            if (n >= 5 && (!best || n > best.count)) best = { startRow: r + 1, qCol: akColLetter(c), ansCol: akColLetter(c + 1), count: n };
        }
    }
    return best;
}
function akSheetChanged(auto) {
    const name = document.getElementById('ak-sheet-select').value;
    const hint = document.getElementById('ak-sheet-hint');
    const g = akGuessLayout(name);
    if (g) {
        document.getElementById('ak-start-row').value = g.startRow;
        document.getElementById('ak-q-col').value = g.qCol;
        document.getElementById('ak-ans-col').value = g.ansCol;
        hint.className = 'text-[11px] font-bold mt-1.5 text-emerald-700';
        hint.innerText = `✅ Answer key found here: ${g.count} questions (Q.No in column ${g.qCol}, answers in ${g.ansCol}, from row ${g.startRow}). Check and click Extract.`;
    } else {
        hint.className = 'text-[11px] font-bold mt-1.5 text-amber-700';
        hint.innerText = auto ? '⚠️ No tab looks like an answer key (Q.No 1, 2, 3… with answers A–D / 1–4 / numbers). Choose the tab and enter the row and columns yourself.'
                              : '⚠️ This tab does not look like an answer key. Check the tab, or enter the row and columns yourself.';
    }
    hint.classList.remove('hidden');
    document.getElementById('ak-preview-box').classList.add('hidden');
    document.getElementById('btn-save-ak').classList.add('hidden');
}

// Convert Excel column letter to 0-based index (e.g. 'A' -> 0, 'B' -> 1)
function colLetterToIndex(letter) {
    let col = 0;
    const l = letter.toUpperCase().trim();
    for (let i = 0; i < l.length; i++) {
        col = col * 26 + (l.charCodeAt(i) - 64);
    }
    return col - 1;
}

function parseExcelAnswerKey() {
    if (!window._loadedWorkbook) return alert("Please upload an Excel file first.");

    const sheetName = document.getElementById('ak-sheet-select').value;
    const startRow = parseInt(document.getElementById('ak-start-row').value) || 1;
    const qColLetter = document.getElementById('ak-q-col').value;
    const ansColLetter = document.getElementById('ak-ans-col').value;

    const qColIdx = colLetterToIndex(qColLetter);
    const ansColIdx = colLetterToIndex(ansColLetter);

    const worksheet = window._loadedWorkbook.Sheets[sheetName];
    const rows = akRows(worksheet);

    let globalAnswers = {};
    let count = 0;

    for (let r = startRow - 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row) continue;

        const qVal = row[qColIdx];
        const ansVal = row[ansColIdx];

        if (qVal !== undefined && qVal !== '' && ansVal !== undefined && ansVal !== '') {
            const cleanQ = parseInt(qVal);
            const cleanAns = String(ansVal).trim().toUpperCase();

            if (!isNaN(cleanQ) && cleanAns !== '') {
                globalAnswers[cleanQ] = cleanAns;
                count++;
            }
        }
    }

    if (count === 0) {
        return alert("No valid answers found using these coordinates. Please check your start row and column letters.");
    }
    // names, phone numbers… instead of options → most likely the wrong tab or column
    const notOption = Object.values(globalAnswers).filter(a => !AK_ANSWER.test(a)).length;
    if (notOption > count * 0.2 && !confirm(`${notOption} of ${count} answers are not options like 1–4 or A–D (for example "${Object.values(globalAnswers).find(a => !AK_ANSWER.test(a))}").\n\nThis may be the wrong tab or column. Continue anyway?`)) return;

    // Build Preview HTML numerically
    let previewHtml = '';
    Object.keys(globalAnswers).map(Number).sort((a,b)=>a-b).forEach(q => {
        previewHtml += `<div class="flex justify-between border-b border-slate-100 py-1 px-2"><span class="font-black text-slate-500">Q${q}:</span> <span class="font-black text-teal-700">${globalAnswers[q]}</span></div>`;
    });

    // Save exactly as a flat dictionary, totally ignoring subjects
    window._tempGlobalAnswers = globalAnswers;

    document.getElementById('ak-preview-content').innerHTML = previewHtml;
    document.getElementById('ak-preview-box').classList.remove('hidden');
    document.getElementById('btn-save-ak').classList.remove('hidden');
    akAfterParse(globalAnswers, null);
    alert(`✅ Successfully parsed ${count} total answers!\nCheck the OMR settings below and click Save.`);
}

// ======================================================================
// OMR FROM THE ANSWER KEY
// A-D answers = MCQ, whole numbers = Numeric (or, for older keys written 1-4, the numeric
// questions are listed). Marking, digit columns and subject ranges are chosen here; the
// sheet itself is drawn by omr-sheet.js (same layout later used to read scans).
// ======================================================================
let akRuleRows = [], akSubjRows = [], akRollCache = {}, akChoiceRows = [];
// choice questions: Q from–to, attempt N, which N are counted
const AK_CHOICE_RULES = [['FIRST', 'First N attempted are checked (JEE style)'], ['BEST', 'Best N count (a wrong answer can count)'], ['BEST_POS', 'Best N count, wrong answers no minus']];
function akRenderChoices() {
    const el = document.getElementById('ak-choice-rows'); if (!el) return;
    el.innerHTML = akChoiceRows.map((r, i) => `<div class="flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2">
        Q <input type="number" min="1" value="${akEsc(r.from)}" oninput="akChoiceRows[${i}].from=+this.value;akRefresh()" class="w-16 p-1 border border-slate-300 rounded">
        – <input type="number" min="1" value="${akEsc(r.to)}" oninput="akChoiceRows[${i}].to=+this.value;akRefresh()" class="w-16 p-1 border border-slate-300 rounded">
        · attempt any <input type="number" min="1" value="${akEsc(r.attempt)}" oninput="akChoiceRows[${i}].attempt=+this.value;akRefresh()" class="w-14 p-1 border border-slate-300 rounded">
        <select onchange="akChoiceRows[${i}].rule=this.value;akRefresh()" class="p-1 border border-slate-300 rounded bg-white">${AK_CHOICE_RULES.map(([v, l]) => `<option value="${v}" ${r.rule === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button type="button" onclick="akChoiceRows.splice(${i},1);akRenderChoices();akRefresh()" class="ml-auto text-rose-600 font-black px-1">✕</button></div>`).join('');
}
function akAddChoice() { akChoiceRows.push({ from: 1, to: 10, attempt: 6, rule: 'FIRST' }); akRenderChoices(); akRefresh(); }
const akEsc = (v) => String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function akParseRanges(text) {
    const set = new Set();
    String(text || '').split(/[,;\s]+/).filter(Boolean).forEach(part => {
        const m = part.match(/^(\d+)(?:-(\d+))?$/); if (!m) return;
        const a = +m[1], b = m[2] ? +m[2] : a;
        for (let q = Math.min(a, b); q <= Math.max(a, b); q++) set.add(q);
    });
    return set;
}
function akSubjectsOfGroup() {
    const g = window._currentAkGroup || { targets: [] };
    if (Array.isArray(g.subjects) && g.subjects.length) return g.subjects.slice();      // the paper group's subjects, in order
    const own = [...new Set(g.targets.map(t => String(t.sub || '').trim()).filter(Boolean))];
    // a FULL PAPER upload (coordinator / older uploads): the subjects of its paper group, in the saved order
    if (own.every(x => /^FULL\s*PAPER$/i.test(x)) && window._akDefaultSubjects && window._akDefaultSubjects.length) return window._akDefaultSubjects.slice();
    return own;
}
// subjects of this upload's paper group, in the admin's saved order (Exam Mapping → 📐, section → class → other class);
// with no saved order: Physics, Chemistry, Mathematics / Biology first, the rest as they come
const AK_USUAL_ORDER = ['PHYSICS', 'CHEMISTRY', 'MATHEMATICS', 'MATHS', 'BIOLOGY', 'BOTANY', 'ZOOLOGY'];
async function akSubjectsFromPaperGroup() {
    const g = window._currentAkGroup || { targets: [] };
    const pg = (await akFindPaperGroups())[0]; if (!pg || !(pg.subjects || []).length) return null;
    const subs = [...new Set(pg.subjects.map(x => String(x).trim().toUpperCase()))];
    let order = [];
    if (typeof MinervaParts !== 'undefined') try {
        const cls = String(pg.className || (g.targets[0] || {}).cls || '');
        // NEET / JEE Mains …: the exam pattern's order; else the order saved for the class
        const ex = MinervaParts.examOrderOf && MinervaParts.examOrderOf(await MinervaParts.examPatterns(), pg.examType, pg.combinedCode, subs);
        const pat = ex || await MinervaParts.loadPattern(cls, subs, MinervaParts.sectionsOf(cls, pg.sectionKeys || []));
        order = ((pat && pat.order) || []).map(x => String(x).toUpperCase()).filter(x => subs.includes(x));
    } catch (e) { console.warn('subject order not read', e); }
    const rank = (x) => { const i = AK_USUAL_ORDER.indexOf(x); return i < 0 ? 99 : i; };
    subs.slice().sort((a, b) => rank(a) - rank(b)).forEach(x => { if (!order.includes(x)) order.push(x); });
    return order;
}
function akAfterParse(answers, saved) {
    const qs = Object.keys(answers).map(Number).filter(n => !isNaN(n)).sort((a, b) => a - b);
    const total = qs.length ? qs[qs.length - 1] : 0;
    const vals = qs.map(q => String(answers[q]));
    const hasLetters = vals.some(v => /^[A-D]$/.test(v));
    const o = (saved && saved.omr) || null;
    document.getElementById('ak-legacy-1234').checked = o ? o.mcqLabels === '1234' : (!hasLetters && vals.length > 0 && vals.filter(v => /^[1-4]$/.test(v)).length >= vals.length / 2);
    document.getElementById('ak-num-ranges').value = o && o.numericQuestions && o.mcqLabels === '1234' ? akCompactRanges(o.numericQuestions) : '';
    document.getElementById('ak-legacy-wrap').classList.toggle('hidden', !document.getElementById('ak-legacy-1234').checked);
    // marks: saved ones, else those of the key's own question layout (a key joined from parts)
    const st = (saved && Array.isArray(saved.structure)) ? saved.structure : [], sM = st.find(x => x.type === 'MCQ'), sN = st.find(x => x.type !== 'MCQ');
    const m = (saved && saved.marking) || (st.length ? { mcq: sM ? { c: sM.correctMarks, w: sM.wrongMarks, u: sM.unattemptedMarks || 0 } : undefined, num: sN ? { c: sN.correctMarks, w: sN.wrongMarks, u: sN.unattemptedMarks || 0 } : undefined } : null);
    const setv = (id, v, d) => { document.getElementById(id).value = (v !== undefined && v !== null) ? v : d; };
    setv('ak-mcq-c', m && m.mcq && m.mcq.c, 4); setv('ak-mcq-w', m && m.mcq && m.mcq.w, -1); setv('ak-mcq-u', m && m.mcq && m.mcq.u, 0);
    setv('ak-num-c', m && m.num && m.num.c, 4); setv('ak-num-w', m && m.num && m.num.w, -1); setv('ak-num-u', m && m.num && m.num.u, 0);
    akRuleRows = m && Array.isArray(m.rules) ? m.rules.map(r => ({ ...r })) : [];
    const subs = akSubjectsOfGroup();
    // a key joined from parts has no subject ranges of its own: they come from its question layout (structure)
    const fromStructure = saved && Array.isArray(saved.structure) && saved.structure.length && !(saved.subjectRanges || []).length
        ? saved.structure.reduce((out, x) => { const l = out[out.length - 1]; if (l && l.subject === x.subject && l.to === x.start - 1) l.to = x.end; else out.push({ subject: x.subject, from: x.start, to: x.end }); return out; }, []) : null;
    if (saved && Array.isArray(saved.subjectRanges) && saved.subjectRanges.length) akSubjRows = saved.subjectRanges.map(r => ({ ...r }));
    else if (fromStructure && fromStructure.length) akSubjRows = fromStructure;
    else if (subs.length <= 1) akSubjRows = [{ subject: subs[0] || 'GENERAL', from: 1, to: total }];
    else {
        // a first guess the admin checks: equal parts, Biology counts double next to Physics + Chemistry (NEET: 45 / 45 / 90)
        const w = subs.map(su => /^BIOLOGY$/i.test(su) && subs.some(x => /^PHYSICS$/i.test(x)) && subs.some(x => /^CHEMISTRY$/i.test(x)) ? 2 : 1);
        const W = w.reduce((a, b) => a + b, 0); let at = 1;
        akSubjRows = subs.map((su, i) => { const n = i === subs.length - 1 ? total - at + 1 : Math.round(total * w[i] / W); const r = { subject: su, from: at, to: Math.min(total, at + n - 1) }; at += n; return r; });
    }
    // digits: saved value, else the longest numeric answer
    const numLens = vals.filter(v => AK_NUM_RE.test(v) && !/^[1-4]$/.test(v)).map(v => v.replace(/[^0-9]/g, '').length);
    // at least 4 boxes, so a short answer (e.g. 25) cannot be guessed from the number of boxes
    window._akSavedDigits = (o && o.numericDigits) || 0;
    document.getElementById('ak-num-digits').value = (o && o.numericDigits) || Math.max(AK_MIN_DIGITS, ...numLens);
    document.getElementById('ak-omr-box').classList.remove('hidden');
    const bc = (saved && saved.bonusConfig) || {}, qsOf = (r) => Object.keys(bc).filter(q => bc[q] === r).map(Number);
    document.getElementById('ak-bonus-all').value = akCompactRanges(qsOf('ALL'));
    document.getElementById('ak-bonus-att').value = akCompactRanges(qsOf('ATTEMPTED'));
    document.getElementById('ak-drop').value = akCompactRanges(qsOf('DROP'));
    akChoiceRows = saved && Array.isArray(saved.choiceRules) ? saved.choiceRules.map(r => ({ ...r })) : [];
    akRenderChoices();
    akOriginalAnswers = { ...answers };
    akRenderRules(); akRenderSubjects(); akRenderEditGrid(); akRefresh();
}
function akCompactRanges(list) {
    const a = [...new Set(list)].sort((x, y) => x - y); const out = [];
    for (let i = 0; i < a.length; i++) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(i === j ? `${a[i]}` : `${a[i]}-${a[j]}`); i = j; }
    return out.join(', ');
}
// ---------- edit single answers after upload ----------
let akOriginalAnswers = {};
function akRenderEditGrid() {
    const a = window._tempGlobalAnswers || {};
    const qs = Object.keys(a).map(Number).filter(n => n > 0);
    const total = qs.length ? Math.max(...qs) : 0;
    let html = '';
    for (let q = 1; q <= total; q++) {
        const v = a[q] !== undefined ? String(a[q]) : '';
        const changed = String(akOriginalAnswers[q] !== undefined ? akOriginalAnswers[q] : '') !== v;
        html += `<label class="flex items-center gap-1 bg-white border ${changed ? 'border-amber-400 bg-amber-50' : 'border-slate-200'} rounded-lg px-1.5 py-1"><span class="text-[10px] font-black text-slate-500 w-7 shrink-0">Q${q}</span><input value="${akEsc(v)}" oninput="akEditAnswer(${q}, this)" class="w-full min-w-0 p-0.5 text-xs font-black text-slate-900 uppercase outline-none bg-transparent"></label>`;
    }
    document.getElementById('ak-edit-grid').innerHTML = html;
    const n = Object.keys(a).filter(q => String(akOriginalAnswers[q] !== undefined ? akOriginalAnswers[q] : '') !== String(a[q])).length;
    document.getElementById('ak-edit-count').textContent = n ? `(${n} changed)` : '';
}
function akEditAnswer(q, input) {
    const v = String(input.value || '').trim().toUpperCase();
    if (!window._tempGlobalAnswers) return;
    window._tempGlobalAnswers[q] = v;
    const lab = input.closest('label');
    const changed = String(akOriginalAnswers[q] !== undefined ? akOriginalAnswers[q] : '') !== v;
    lab.classList.toggle('border-amber-400', changed); lab.classList.toggle('bg-amber-50', changed); lab.classList.toggle('border-slate-200', !changed); lab.classList.toggle('bg-white', !changed);
    const n = Object.keys(window._tempGlobalAnswers).filter(k => String(akOriginalAnswers[k] !== undefined ? akOriginalAnswers[k] : '') !== String(window._tempGlobalAnswers[k])).length;
    document.getElementById('ak-edit-count').textContent = n ? `(${n} changed)` : '';
    akRefresh();
}

function akToggleLegacy() { document.getElementById('ak-legacy-wrap').classList.toggle('hidden', !document.getElementById('ak-legacy-1234').checked); akRefresh(); }
function akRenderRules() {
    document.getElementById('ak-mark-rules').innerHTML = akRuleRows.map((r, i) => `<div class="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5">
        Q <input type="number" value="${akEsc(r.from)}" oninput="akRuleRows[${i}].from=+this.value;akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> to <input type="number" value="${akEsc(r.to)}" oninput="akRuleRows[${i}].to=+this.value;akRefresh()" class="w-14 p-1 border border-slate-300 rounded">
        + <input type="number" step="any" value="${akEsc(r.c)}" oninput="akRuleRows[${i}].c=+this.value;akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> wrong <input type="number" step="any" value="${akEsc(r.w)}" oninput="akRuleRows[${i}].w=+this.value;akRefresh()" class="w-14 p-1 border border-slate-300 rounded"> blank <input type="number" step="any" value="${akEsc(r.u)}" oninput="akRuleRows[${i}].u=+this.value;akRefresh()" class="w-12 p-1 border border-slate-300 rounded">
        <button type="button" onclick="akRuleRows.splice(${i},1);akRenderRules();akRefresh()" class="text-rose-600 font-black px-1">✕</button></div>`).join('');
}
function akAddRule() { akRuleRows.push({ from: 1, to: 1, c: 4, w: 0, u: 0 }); akRenderRules(); akRefresh(); }
// Subject ranges follow each other: each range starts right after the one above and the last one
// ends at the last question, so there are never gaps or overlaps. Only the "to" boxes are typed.
function akTotalQ() { const qs = Object.keys(window._tempGlobalAnswers || {}).map(Number).filter(n => n > 0); return qs.length ? Math.max(...qs) : 0; }
function akSubjNormalize() {
    const total = akTotalQ();
    akSubjRows.forEach((r, i) => {
        r.from = i === 0 ? 1 : akSubjRows[i - 1].to + 1;
        if (i === akSubjRows.length - 1) r.to = Math.max(r.from, total);
        else r.to = Math.max(r.from, Math.min(parseInt(r.to, 10) || r.from, total ? total - (akSubjRows.length - 1 - i) : 1e9));
    });
}
function akSubjTyped(i, v) {
    akSubjRows[i].to = parseInt(v, 10) || akSubjRows[i].from;
    akSubjNormalize();
    akSubjRows.forEach((r, k) => { const f = document.getElementById('ak-sr-from-' + k), t = document.getElementById('ak-sr-to-' + k); if (f) f.textContent = r.from; if (t && k !== i) t.value = r.to; });
    akRefresh();
}
function akRenderSubjects() {
    akSubjNormalize();
    const subs = akSubjectsOfGroup(); const opts = (cur) => [...new Set([...subs, cur].filter(Boolean))].map(su => `<option value="${akEsc(su)}" ${su === cur ? 'selected' : ''}>${akEsc(su)}</option>`).join('');
    const last = akSubjRows.length - 1;
    document.getElementById('ak-subj-rows').innerHTML = akSubjRows.map((r, i) => `<div class="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5">
        <select onchange="akSubjRows[${i}].subject=this.value;akRefresh()" class="p-1 border border-slate-300 rounded font-bold">${opts(r.subject)}</select>
        Q <span id="ak-sr-from-${i}" class="inline-block w-12 p-1 text-center bg-white border border-slate-200 rounded text-slate-500">${akEsc(r.from)}</span> to
        ${i === last ? `<span id="ak-sr-to-${i}" class="inline-block w-14 p-1 text-center bg-white border border-slate-200 rounded text-slate-500" title="The last subject always ends at the last question">${akEsc(r.to)}</span>`
                     : `<input id="ak-sr-to-${i}" type="number" value="${akEsc(r.to)}" oninput="akSubjTyped(${i}, this.value)" onchange="akRenderSubjects()" class="w-14 p-1 border border-slate-300 rounded">`}
        <span class="text-slate-400 font-bold">(${r.to - r.from + 1} Q)</span>
        ${akSubjRows.length > 1 ? `<button type="button" onclick="akSubjRemove(${i})" class="text-rose-600 font-black px-1">✕</button>` : ''}</div>`).join('');
}
// removing a range gives its questions to the range above (or below for the first one)
function akSubjRemove(i) { if (i > 0) akSubjRows[i - 1].to = akSubjRows[i].to; akSubjRows.splice(i, 1); akRenderSubjects(); akRefresh(); }
// a new range takes the second half of the last range
function akAddSubject() {
    const subs = akSubjectsOfGroup(), total = akTotalQ();
    const last = akSubjRows[akSubjRows.length - 1];
    if (last && total && last.to - last.from < 1) return alert('The last subject has only one question left to split.');
    if (last) last.to = Math.floor((last.from + (total || last.to)) / 2);
    const used = new Set(akSubjRows.map(r => r.subject));
    akSubjRows.push({ subject: subs.find(x => !used.has(x)) || subs[0] || 'GENERAL', from: 0, to: total });
    akRenderSubjects(); akRefresh();
}

const AK_MIN_DIGITS = 4;                        // numeric answers: never fewer boxes than this on the OMR sheet
const AK_NUM_RE = /^-?(\d+\.?\d*|\.\d+)$/;     // 25, 2.5, 0.25, .5, -3
function akCompute() {
    const raw = window._tempGlobalAnswers || {};
    const qs = Object.keys(raw).map(Number).filter(n => !isNaN(n) && n > 0).sort((a, b) => a - b);
    const total = qs.length ? qs[qs.length - 1] : 0;
    const errors = [], warnings = [];
    const legacy = document.getElementById('ak-legacy-1234').checked;
    const numSet = legacy ? akParseRanges(document.getElementById('ak-num-ranges').value) : null;
    const nd = parseInt(document.getElementById('ak-num-digits').value, 10) || 0;
    const missing = []; for (let q = 1; q <= total; q++) if (raw[q] === undefined || String(raw[q]).trim() === '') missing.push(q);
    if (missing.length) errors.push(`No answer for Q${akCompactRanges(missing)}`);
    const questions = [], answers = {}, decimals = [];
    for (let q = 1; q <= total; q++) {
        if (raw[q] === undefined) continue;
        const v = String(raw[q]).trim().toUpperCase();
        let type;
        if (legacy) {
            type = numSet.has(q) ? 'NUM' : 'MCQ';
            if (type === 'MCQ' && !/^[1-4]$/.test(v)) errors.push(`Q${q}: "${v}" is not 1–4 (or list Q${q} as numeric)`);
        } else if (/^[A-D]$/.test(v)) type = 'MCQ';
        else if (AK_NUM_RE.test(v)) type = 'NUM';
        else { errors.push(`Q${q}: "${v}" is neither A–D nor a number`); continue; }
        if (type === 'NUM') {
            if (!AK_NUM_RE.test(v)) { errors.push(`Q${q}: numeric answer "${v}" is not a number`); continue; }
            // whole numbers as before ("007" -> "7"); decimals / negatives kept as typed in a clean form ("2.50" -> "2.5")
            const clean = /^\d+$/.test(v) ? String(parseInt(v, 10)) : String(Number(v));
            const nDig = clean.replace(/[^0-9]/g, '').length;
            if (nd && nDig > nd) errors.push(`Q${q}: answer ${clean} has more than ${nd} digits (raise "Highest numeric digits")`);
            if (!/^\d+$/.test(clean)) decimals.push(q);
            answers[q] = clean;
        } else answers[q] = v;
        questions.push({ q, type });
    }
    if (!nd || nd < 1 || nd > 8) { if (questions.some(x => x.type === 'NUM')) errors.push('Set "Highest numeric digits" (4–8)'); }
    else if (nd < AK_MIN_DIGITS && questions.some(x => x.type === 'NUM')) {
        // keys saved before the 4-box rule: OMR sheets may already be printed with fewer boxes, so only a warning
        if (window._akSavedDigits && nd === window._akSavedDigits) warnings.push(`Numeric questions have only ${nd} digit box${nd === 1 ? '' : 'es'}: students can guess the answer length. If the OMR sheets are NOT printed yet, set "Highest numeric digits" to ${AK_MIN_DIGITS} and save. If they are already printed, keep ${nd}.`);
        else errors.push(`Use at least ${AK_MIN_DIGITS} digit boxes for numeric questions, so students cannot guess the answer length`);
    }
    if (decimals.length) warnings.push(`Q${akCompactRanges(decimals)}: decimal / negative answer. The OMR sheet has only digit bubbles (no "." or "−"), so OMR checking will mark these wrong — check them by hand or correct later in Student result.`);
    const num = (id) => Number(document.getElementById(id).value);
    const marking = { mcq: { c: num('ak-mcq-c'), w: num('ak-mcq-w'), u: num('ak-mcq-u') }, num: { c: num('ak-num-c'), w: num('ak-num-w'), u: num('ak-num-u') }, rules: akRuleRows.map(r => ({ from: +r.from, to: +r.to, c: +r.c, w: +r.w, u: +r.u })) };
    marking.rules.forEach(r => { if (!(r.from >= 1 && r.to >= r.from && r.to <= total)) errors.push(`Marking rule Q${r.from}–${r.to} is outside Q1–${total}`); });
    akSubjNormalize();
    const subjectRanges = akSubjRows.map(r => ({ subject: r.subject, from: +r.from, to: +r.to }));
    const subjOf = {}; subjectRanges.forEach(r => { if (!(r.from >= 1 && r.to >= r.from && r.to <= total)) errors.push(`Subject range ${r.subject} Q${r.from}–${r.to} is outside Q1–${total}`); for (let q = r.from; q <= r.to; q++) { if (subjOf[q]) errors.push(`Q${q} is in two subject ranges`); subjOf[q] = r.subject; } });
    const noSubj = []; for (let q = 1; q <= total; q++) if (!subjOf[q]) noSubj.push(q);
    if (noSubj.length) errors.push(`No subject for Q${akCompactRanges(noSubj)}`);
    // per-question marks, then contiguous blocks for the evaluator structure
    const markOf = (q, type) => { const rule = marking.rules.slice().reverse().find(r => q >= r.from && q <= r.to); const base = type === 'NUM' ? marking.num : marking.mcq; return rule ? { c: rule.c, w: rule.w, u: rule.u } : base; };
    const structure = [];
    questions.forEach(({ q, type }) => {
        const mk = markOf(q, type), subject = subjOf[q] || 'GENERAL', t = type === 'NUM' ? 'Numeric' : 'MCQ';
        const last = structure[structure.length - 1];
        if (last && last.end === q - 1 && last.type === t && last.subject === subject && last.correctMarks === mk.c && last.wrongMarks === mk.w && last.unattemptedMarks === mk.u) last.end = q;
        else structure.push({ subject, start: q, end: q, type: t, correctMarks: mk.c, wrongMarks: mk.w, unattemptedMarks: mk.u, ...(t === 'Numeric' ? { digits: nd } : { options: 4, labels: legacy ? '1,2,3,4' : 'A,B,C,D' }) });
    });
    const bonusConfig = {};
    [['ak-bonus-all', 'ALL'], ['ak-bonus-att', 'ATTEMPTED'], ['ak-drop', 'DROP']].forEach(([id, rule]) => {
        const el = document.getElementById(id); if (!el) return;
        akParseRanges(el.value).forEach(q => {
            if (q < 1 || q > total) errors.push(`${rule === 'DROP' ? 'Drop' : 'Bonus'}: Q${q} is outside Q1–${total}`);
            else if (bonusConfig[q]) errors.push(`Q${q} is in two bonus / drop lists`);
            else bonusConfig[q] = rule;
        });
    });
    const choiceRules = akChoiceRows.map(r => ({ from: +r.from, to: +r.to, attempt: +r.attempt, rule: r.rule || 'FIRST' }));
    choiceRules.forEach((r, i) => {
        const tag = `Choice Q${r.from}–${r.to}`;
        if (!(r.from >= 1 && r.to > r.from && r.to <= total)) errors.push(`${tag}: range must be inside Q1–${total}`);
        else if (!(r.attempt >= 1 && r.attempt < r.to - r.from + 1)) errors.push(`${tag}: "attempt" must be less than the ${r.to - r.from + 1} questions in the range`);
        choiceRules.forEach((o, j) => { if (j > i && r.from <= o.to && o.from <= r.to) errors.push(`${tag} overlaps choice Q${o.from}–${o.to}`); });
    });
    if (choiceRules.length) warnings.push('Choice: ' + choiceRules.map(r => `Q${r.from}–${r.to} attempt any ${r.attempt} (${(AK_CHOICE_RULES.find(x => x[0] === r.rule) || ['', ''])[1].toLowerCase()})`).join(' · ') + ' — printed on the OMR sheet.');
    const nB = Object.values(bonusConfig).filter(r => r !== 'DROP').length, nD = Object.values(bonusConfig).filter(r => r === 'DROP').length;
    if (nB || nD) warnings.push(`${nB ? nB + ' bonus question(s)' : ''}${nB && nD ? ' · ' : ''}${nD ? nD + ' dropped question(s)' : ''} — applied to every student's result.`);
    return { total, questions, answers, bonusConfig, choiceRules, errors: [...new Set(errors)], warnings, mcqLabels: legacy ? '1234' : 'ABCD', numericDigits: nd || 1, marking, subjectRanges, structure };
}
// ---- tick questions for bonus / drop: subject first, then the question (writes into the three boxes above) ----
let akPickMode = 'ALL', akPickSub = 0;
const AK_PICK = { ALL: { lab: '★ Bonus to everyone', box: 'ak-bonus-all', on: 'bg-emerald-600 text-white border-emerald-700' },
    ATTEMPTED: { lab: '★ Bonus if attempted', box: 'ak-bonus-att', on: 'bg-sky-600 text-white border-sky-700' },
    DROP: { lab: '⨯ Drop', box: 'ak-drop', on: 'bg-rose-600 text-white border-rose-700' } };
function akRenderBonusPick(c) {
    const el = document.getElementById('ak-bonus-pick'); if (!el) return;
    if (!c.total) { el.innerHTML = ''; return; }
    const subs = (akSubjRows.length ? akSubjRows : [{ subject: 'ALL QUESTIONS', from: 1, to: c.total }]).filter(r => +r.to >= +r.from);
    if (akPickSub >= subs.length) akPickSub = 0;
    const cur = subs[akPickSub] || { from: 1, to: c.total }, bc = c.bonusConfig || {}, ro = !!window._akReadOnly;
    const nOf = (r) => { let n = 0; for (let q = +r.from; q <= +r.to; q++) if (bc[q]) n++; return n; };
    const qs = []; for (let q = +cur.from; q <= Math.min(+cur.to, c.total); q++) qs.push(q);
    el.innerHTML = `<div class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1.5">Or tick the questions: 1. subject · 2. what to give · 3. tap the question (tap again to undo)</div>
        <div class="flex flex-wrap gap-1 mb-1.5">${subs.map((r, i) => `<button type="button" onclick="akPickSub=${i};akRefresh()" class="px-2.5 py-1 rounded-lg border text-[10px] font-black uppercase ${i === akPickSub ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-700 border-slate-300'}">${akEsc(r.subject)} <span class="opacity-70">Q${r.from}–${r.to}</span>${nOf(r) ? ` · ${nOf(r)}` : ''}</button>`).join('')}</div>
        <div class="flex flex-wrap gap-1 mb-2">${Object.entries(AK_PICK).map(([k, v]) => `<button type="button" onclick="akPickMode='${k}';akRefresh()" class="px-2.5 py-1 rounded-lg border text-[10px] font-black ${akPickMode === k ? v.on : 'bg-white text-slate-700 border-slate-300'}">${v.lab}</button>`).join('')}</div>
        <div class="grid grid-cols-6 sm:grid-cols-10 gap-1">${qs.map(q => { const r = bc[q], a = (c.answers || {})[q];
            return `<button type="button" ${ro ? 'disabled' : ''} onclick="akPickQ(${q})" title="${r ? AK_PICK[r].lab : 'normal'}" class="rounded-lg border py-1 leading-tight ${r ? AK_PICK[r].on : 'bg-white border-slate-300 text-slate-800 hover:bg-amber-50'}">
                <div class="text-[11px] font-black">${r === 'DROP' ? '<s>' + q + '</s>' : q}</div><div class="text-[9px] font-bold ${r ? 'opacity-80' : 'text-slate-400'}">${akEsc(a == null ? '–' : a)}</div></button>`; }).join('')}</div>`;
}
function akPickQ(q) {
    if (window._akReadOnly) return;
    const lists = {}; Object.entries(AK_PICK).forEach(([k, v]) => { lists[k] = [...akParseRanges((document.getElementById(v.box) || {}).value || '')].filter(x => x !== q); });
    const was = Object.entries(AK_PICK).find(([k, v]) => akParseRanges((document.getElementById(v.box) || {}).value || '').has(q));
    if (!was || was[0] !== akPickMode) lists[akPickMode].push(q);          // same choice again = back to normal
    Object.entries(AK_PICK).forEach(([k, v]) => { const e = document.getElementById(v.box); if (e) e.value = akCompactRanges(lists[k].sort((a, b) => a - b)); });
    akRefresh();
}

function akRefresh() {
    const c = akCompute();
    try { akRenderBonusPick(c); } catch (e) { console.warn('bonus picker', e); }
    const nMcq = c.questions.filter(q => q.type === 'MCQ').length, nNum = c.questions.length - nMcq;
    const posOf = (q) => { const s = c.structure.find(x => q >= x.start && q <= x.end); return s ? +s.correctMarks : 0; };
    let maxMarks = c.structure.reduce((a, s) => { let m = 0; for (let q = s.start; q <= s.end; q++) if ((c.bonusConfig || {})[q] !== 'DROP') m += s.correctMarks; return a + m; }, 0);
    (c.choiceRules || []).forEach(r => {      // a choice range counts only N questions
        const qs = []; for (let q = r.from; q <= r.to; q++) if ((c.bonusConfig || {})[q] !== 'DROP') qs.push(posOf(q));
        qs.sort((a, b) => a - b).slice(0, Math.max(0, qs.length - r.attempt)).forEach(p => { maxMarks -= p; });
    });
    let fit = '';
    try { const L = MinervaOMR.layout({ questions: c.questions, numericDigits: c.numericDigits, rollDigits: 10, mcqLabels: c.mcqLabels }); fit = L.fits ? '<span class="text-emerald-700">✓ fits one A4 sheet</span>' : `<span class="text-rose-600">✗ ${akEsc(L.reason)}</span>`; if (!L.fits) c.errors.push(L.reason); } catch (e) {}
    document.getElementById('ak-omr-summary').innerHTML = `<div class="flex flex-wrap gap-2 items-center">
        <span class="bg-slate-100 border border-slate-200 px-2 py-1 rounded-lg">${c.total} questions</span>
        <span class="bg-indigo-50 border border-indigo-200 text-indigo-800 px-2 py-1 rounded-lg">${nMcq} MCQ (${c.mcqLabels === '1234' ? '1–4' : 'A–D'})</span>
        <span class="bg-amber-50 border border-amber-200 text-amber-800 px-2 py-1 rounded-lg">${nNum} Numeric${nNum ? ` · ${c.numericDigits} digit${c.numericDigits === 1 ? '' : 's'}` : ''}</span>
        <span class="bg-emerald-50 border border-emerald-200 text-emerald-800 px-2 py-1 rounded-lg">Max marks ${maxMarks}</span> ${fit}</div>
        ${c.warnings.length ? `<ul class="mt-2 list-disc pl-5 text-amber-700 text-[11px]">${c.warnings.map(w => `<li>${akEsc(w)}</li>`).join('')}</ul>` : ''}
        ${c.errors.length ? `<ul class="mt-2 list-disc pl-5 text-rose-700 text-[11px]">${c.errors.slice(0, 10).map(e => `<li>${akEsc(e)}</li>`).join('')}</ul>` : ''}`;
    const btn = document.getElementById('btn-save-ak');
    btn.disabled = c.errors.length > 0; btn.classList.toggle('opacity-50', c.errors.length > 0);
}

// admin_paper_groups (Paper Group Engine) that this upload belongs to: same date, a section + subject in common
async function akFindPaperGroups() {
    const g = window._currentAkGroup; if (!g) return [];
    const date = akDate();
    const n = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const want = g.targets.map(t => ({ key: `${n(t.branch || activeCenter)}|${n(t.cls)}|${n(t.sec)}`, sub: n(t.sub) }));
    if (Array.isArray(g.paperGroupIds) && g.paperGroupIds.length) {          // the coordinator's own paper group(s)
        const docs = await Promise.all(g.paperGroupIds.map(id => db.collection('admin_paper_groups').doc(id).get().catch(() => null)));
        return docs.filter(d => d && d.exists).map(d => ({ id: d.id, ...d.data() }));
    }
    try {
        const snap = await db.collection('admin_paper_groups').where('date', '==', date).get();
        // a coordinator's upload (paper code) belongs to its own paper group(s) only — e.g. an optional subject's paper
        // (a coordinator's FULL PAPER upload, an optional subject's paper, an extra paper): its paper code IS the link
        if (g.sharedGroupCode) {
            const own = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(pg => !pg.superseded).filter(pg => n(pg.combinedCode) === n(g.sharedGroupCode));
            if (own.length) return own;
        }
        return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(pg => !pg.superseded).filter(pg => {
            // an optional-subject paper (own PDF, e.g. PCM + P.ED) is linked only through its own paper code
            if (pg.optionalSubject && !pg.isExtra) return !!g.sharedGroupCode && n(pg.combinedCode) === n(g.sharedGroupCode);
            // an optional paper for a student list (isOptionalPaper) too: never takes the normal paper's key
            if (pg.isOptionalPaper) return !!g.sharedGroupCode && n(pg.combinedCode) === n(g.sharedGroupCode);
            // an extra paper for selected students shares sections + subject with the normal paper:
            // it belongs only to its own upload (same paper code), and never takes the normal paper's key
            if (pg.isExtra || g.sharedGroupCode) {
                const own = g.sharedGroupCode && n(pg.combinedCode) === n(g.sharedGroupCode);
                if (pg.isExtra) return own;
                if (snap.docs.some(d => d.data().isExtra && n(d.data().combinedCode) === n(g.sharedGroupCode))) return false;
            }
            const keys = (pg.sectionKeys || []).map(k => String(k).split('|').map(n).join('|'));
            const subs = (pg.subjects || []).map(n);
            // a FULL PAPER upload covers every subject of its sections' paper group
            return want.some(w => keys.includes(w.key) && (!subs.length || w.sub === 'FULLPAPER' || subs.includes(w.sub)));
        });
    } catch (e) { console.warn(e); return []; }
}
// students of this paper's sections (current branch): longest roll number and a sample student
async function akStudentsInfo() {
    const g = window._currentAkGroup; if (!g) return { digits: 10, sample: null };
    if (akRollCache[g.groupKey]) return akRollCache[g.groupKey];
    const seen = new Set(); let digits = 0, sample = null;
    for (const t of g.targets) {
        const k = `${t.cls}|${t.sec}`; if (seen.has(k)) continue; seen.add(k);
        try {
            const snap = await akColl('students', t.branch).where('className', '==', t.cls).where('section', '==', t.sec).get();
            snap.forEach(d => { const s = d.data(); const r = String(s.rollNo || '').replace(/\D/g, ''); if (r.length > digits) digits = r.length; if (!sample && s.isActive !== false) sample = { id: d.id, ...s }; });
        } catch (e) { console.warn(e); }
    }
    return (akRollCache[g.groupKey] = { digits: digits || 10, sample, fromDb: digits > 0 });
}
let akPreviewSvg = '', akPreviewSheet = null;     // the sheet in the preview: { layout, data, fill } (🖨 Print makes an A4 PDF of it)
async function akPreviewOmr(filled) {
    const c = akCompute();
    if (!c.questions.length) return alert('No questions to show.');
    const info = await akStudentsInfo();
    const pgs = await akFindPaperGroups();
    const code = (pgs[0] && (pgs[0].combinedCode || pgs[0].groupKey)) || (window._currentAkGroup && window._currentAkGroup.qpName) || '';
    const date = akDate();
    const prettyDate = date ? new Date(date + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
    const multi = await akMultiSeries(pgs, (window._currentAkGroup || {}).series);
    const L = MinervaOMR.layout({ questions: c.questions, numericDigits: c.numericDigits, rollDigits: info.digits, mcqLabels: c.mcqLabels, seriesBox: multi, choiceNotes: window.ExamScore ? ExamScore.choiceNotes(c.choiceRules) : [] });
    const s = info.sample;
    const data = filled ? { name: 'ANSWER KEY', rollNo: '', className: s ? s.className : '', section: '', date: prettyDate, paperCode: code, qrText: '' }
        : { name: s ? (s.name || '') : 'STUDENT NAME', rollNo: s ? String(s.rollNo || '') : '', className: s ? s.className : '', section: s ? s.section : '', seat: '', date: prettyDate, paperCode: code,
            room: 'ROOM [TIMING]', seat: 'R1-S01', dateISO: date, branchName: (window.ExamCtx && ExamCtx.branch && ExamCtx.branch.name) || activeCenter,
            qrText: MinervaOMR.qrText({ center: activeCenter, keyId: (window._currentAkGroup && window._currentAkGroup.groupKey) || '', roll: s ? String(s.rollNo || '').replace(/[^0-9]/g, '') : '', rollDigits: info.digits }) };
    akPreviewSheet = { layout: L, data, fill: filled ? { answers: c.answers } : null };
    akPreviewSvg = MinervaOMR.render(L, data, akPreviewSheet.fill);
    document.getElementById('omr-preview-title').textContent = `${filled ? 'Answer-key OMR' : 'Blank student OMR (sample: ' + (s ? (s.name || s.rollNo) : 'no student found') + ')'} · roll grid ${info.digits} digits${info.fromDb ? '' : ' (default)'}`;
    document.getElementById('omr-preview-body').innerHTML = akPreviewSvg.replace('width="210mm" height="297mm"', 'width="100%" style="display:block"');
    document.getElementById('omr-preview-modal').classList.replace('hidden', 'flex');
    if (!L.fits) alert(L.reason);
}
// REUSABLE OMR: same layout as this paper's answer key, but no QR, no paper code, no student details — only the
// branch. Print or photocopy as many as needed. OMR Checking reads the bubbled roll, finds the student in the
// branch the sheets are uploaded under, and takes the paper of that student's section on the chosen date.
async function akBlankOmrOpen() {
    const c = akCompute();
    if (!c.questions.length) return alert('No questions in the answer key yet.');
    const info = await akStudentsInfo();
    const g = window._currentAkGroup || {};
    const brs = [...new Set((g.targets || []).map(t => String(t.branch || '').toUpperCase()).filter(Boolean))];
    if (!brs.length) brs.push(String(activeCenter || 'GHUMARWIN').toUpperCase());
    const old = document.getElementById('ak-blank-modal'); if (old) old.remove();
    const m = document.createElement('div'); m.id = 'ak-blank-modal';
    m.className = 'fixed inset-0 bg-slate-900/80 backdrop-blur-sm z-[480] flex items-center justify-center p-4';
    m.innerHTML = `<div class="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden">
        <div class="bg-emerald-600 text-white px-5 py-4 flex items-start justify-between gap-2">
            <div><div class="font-black uppercase tracking-tight">⬇️ Reusable OMR sheet</div>
            <div class="text-[10px] font-bold text-emerald-100 uppercase tracking-widest mt-0.5">No name · no QR · no paper code · only the branch</div></div>
            <button type="button" onclick="document.getElementById('ak-blank-modal').remove()" class="w-8 h-8 rounded-full bg-white/20 hover:bg-rose-500 font-black">✕</button></div>
        <div class="p-5 space-y-3 text-xs font-bold text-slate-700">
            <label class="block"><span class="block text-[10px] font-black uppercase text-slate-500 mb-1">Branch printed on the sheet</span>
                <select id="akb-br" class="w-full p-2.5 border border-slate-300 rounded-xl font-black">${brs.map(b => `<option value="${akEsc(b)}">${akEsc(b)}</option>`).join('')}</select></label>
            <label class="block"><span class="block text-[10px] font-black uppercase text-slate-500 mb-1">Roll number digits</span>
                <input id="akb-rd" type="number" min="1" max="14" value="${info.digits}" class="w-full p-2.5 border border-slate-300 rounded-xl font-black">
                <span class="text-[10px] font-bold text-slate-500">${info.fromDb ? `Students of this paper have rolls of up to ${info.digits} digits.` : 'No students found — 10 digits by default.'} Use the same number of digits as the roll numbers.</span></label>
            <label class="block"><span class="block text-[10px] font-black uppercase text-slate-500 mb-1">Pages in the PDF</span>
                <input id="akb-n" type="number" min="1" max="300" value="1" class="w-full p-2.5 border border-slate-300 rounded-xl font-black">
                <span class="text-[10px] font-bold text-slate-500">1 page is enough to photocopy; or make as many as you will print.</span></label>
            <div class="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">How it is read: upload the filled sheets in <b>OMR Checking → Bulk direct upload</b> of the <b>same branch</b> and the <b>exam date</b>. The bubbled roll number finds the student, the student's section finds the paper of that date. A roll that does not fit goes to Review.</div>
            <div class="text-[10px] font-bold text-amber-700">The layout is this answer key as it is now — save the key before printing if you changed it.</div>
            <button type="button" id="akb-go" onclick="akBlankOmrPdf()" class="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black uppercase tracking-widest text-[11px]">Make PDF</button>
        </div></div>`;
    document.body.appendChild(m);
}
async function akBlankOmrPdf() {
    const c = akCompute(), btn = document.getElementById('akb-go');
    const br = document.getElementById('akb-br').value, rd = Math.max(1, Math.min(14, parseInt(document.getElementById('akb-rd').value, 10) || 10));
    const n = Math.max(1, Math.min(300, parseInt(document.getElementById('akb-n').value, 10) || 1));
    const multi = await akMultiSeries(await akFindPaperGroups(), (window._currentAkGroup || {}).series);
    const L = MinervaOMR.layout({ questions: c.questions, numericDigits: c.numericDigits, rollDigits: rd, mcqLabels: c.mcqLabels, seriesBox: multi, choiceNotes: window.ExamScore ? ExamScore.choiceNotes(c.choiceRules) : [] });
    if (!L.fits) return alert(L.reason);
    let brName = br;
    try { const b = (window.ExamCtx && ExamCtx.branches || []).find(x => String(MinervaContext.branchCode(x)).toUpperCase() === br); if (b && b.name) brName = b.name; } catch (e) { }
    const data = { blank: true, name: '', rollNo: '', className: '', section: '', room: '', seat: '', date: '', dateISO: '', paperCode: '', branchName: brName, qrText: '' };
    btn.disabled = true; btn.textContent = 'Making PDF…';
    try {
        const bytes = await MinervaOMR.toPdf(Array.from({ length: n }, () => ({ layout: L, data })));
        const g = window._currentAkGroup || {};
        const name = `Reusable OMR ${brName} ${g.qpName || g.groupKey || ''} ${rd}-digit roll`.replace(/[^a-zA-Z0-9_\- ]+/g, '_').trim() + '.pdf';
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 600000);
        if (window.MinervaPrintGuide) MinervaPrintGuide.show('omr');
        document.getElementById('ak-blank-modal').remove();
    } catch (e) { alert('Could not make the PDF: ' + e.message); btn.disabled = false; btn.textContent = 'Make PDF'; }
}
// 🖨 Print (Dec 2026): the sheet as an A4 PDF, made like the room's OMR sheets (exact A4, "actual size" saved inside).
// Printing the SVG web page let the browser / printer add its own margins, so the sheet slid right and down and a
// full-width sheet (JEE Advanced) went off the page. The web page is printed only if the PDF cannot be made.
async function akPrintPreview() {
    if (!akPreviewSvg) return;
    const w = window.open('', '_blank'); if (!w) return alert('Please allow pop-ups to print.');
    if (akPreviewSheet && window.PDFLib && MinervaOMR.toPdf) {
        try {
            w.document.write('<p style="font:600 14px system-ui,sans-serif;padding:16px">Making the A4 PDF…</p>');
            const bytes = await MinervaOMR.toPdf([akPreviewSheet]);
            w.location.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
            if (window.MinervaPrintGuide) MinervaPrintGuide.show('omr');
            return;
        } catch (e) { console.warn('OMR preview PDF', e); }
    }
    w.document.open();
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>OMR</title><style>@page{size:A4;margin:0}html,body{margin:0;padding:0}svg{display:block}</style></head><body>${akPreviewSvg}</body></html>`);
    w.document.close(); w.focus(); setTimeout(() => w.print(), 400);
}

// saved results of these paper groups: subject-wise marks worked out again with the new key / bonus / drop
// (the evaluator always works marks out from the saved answers; this keeps the stored summary in step)
async function akRescoreSaved(groupIds, omr, who, series) {
    if (!window.MinervaQ) return 0;
    const key = { structure: omr.structure, answers: omr.answers, bonusConfig: omr.bonusConfig, choiceRules: omr.choiceRules };
    let n = 0;
    for (let i = 0; i < groupIds.length; i += 10) {
        const snap = await db.collection('omr_submissions').where('groupId', 'in', groupIds.slice(i, i + 10)).get();
        const docs = snap.docs.filter(d => { const x = d.data(); return !x.isDirectImport && x.responses && Object.keys(x.responses).length && akSeriesOf(x.series) === akSeriesOf(series); });   // only this series' students
        for (let j = 0; j < docs.length; j += 400) {
            const batch = db.batch();
            docs.slice(j, j + 400).forEach(d => {
                const x = d.data();
                const st = MinervaQ.stats(MinervaQ.score(key, x.responses, x.marksOverride || {}));
                batch.update(d.ref, { omrStats: st, keyRescoredAt: Date.now(), keyRescoredBy: who });
            });
            await batch.commit(); n += Math.min(400, docs.length - j);
        }
    }
    return n;
}

// series helpers (same rule as exam-score.js / paper-publish.js)
function akSeriesOf(x) { const s = String(x == null ? '' : x).toUpperCase().replace(/SERIES|SET|[^A-Z]/g, ''); return /^[B-D]$/.test(s) ? s : 'A'; }
// true when this paper has Series B / C / D too (then the OMR gets the SERIES box and names say the series)
async function akMultiSeries(pgs, series) {
    if (akSeriesOf(series) !== 'A') return true;
    if (!window.PaperPublish || !PaperPublish.seriesList) return true;
    try { for (const pg of (pgs || [])) if ((await PaperPublish.seriesList(db, pg.id || pg)).length > 1) return true; return false; } catch (e) { return true; }
}
function akMasterId(pgId, series) { return akSeriesOf(series) === 'A' ? pgId : `${pgId}__S${akSeriesOf(series)}`; }
// other series of these paper groups whose saved answers are exactly these
async function akSameAsOtherSeries(pgs, ser, answers) {
    const flat = (a) => { const o = {}; Object.keys(a || {}).forEach(q => { const v = a[q]; if (v && typeof v === 'object') Object.keys(v).forEach(k => { o[k] = String(v[k]).trim().toUpperCase(); }); else o[q] = String(v).trim().toUpperCase(); }); return JSON.stringify(Object.keys(o).sort((x, y) => x - y).map(q => [q, o[q]])); };
    const mine = flat(answers), out = new Set();
    for (const pg of pgs) for (const other of ['A', 'B', 'C', 'D'].filter(x => x !== ser)) {
        try { const d = await db.collection('exam_answer_keys').doc(akMasterId(pg.id, other)).get(); if (d.exists && d.data().answers && flat(d.data().answers) === mine) out.add(other); } catch (e) { }
    }
    return [...out];
}

function akFlat(a) {
    const out = {}; a = a || {}; const f = Object.keys(a)[0];
    if (f !== undefined && isNaN(parseInt(f, 10))) Object.values(a).forEach(m => Object.keys(m || {}).forEach(q => { out[parseInt(q, 10)] = String(m[q]).trim().toUpperCase(); }));
    else Object.keys(a).forEach(q => { out[parseInt(q, 10)] = String(a[q]).trim().toUpperCase(); });
    return out;
}
async function saveAnswerKey() {
    if (window._akReadOnly) return alert('This answer key can only be changed by the exam office (admin).');
    if (document.getElementById('btn-save-ak').dataset.patternLock) return alert('This paper follows an Exam Pattern with question types the Excel key cannot hold: type its key in the 📐 pattern key form (top of this window).');
    const answerData = window._tempGlobalAnswers;
    if (!answerData) return alert("No parsed answers to save.");
    const omr = akCompute();
    if (omr.errors.length) return alert("Please fix these first:\n• " + omr.errors.slice(0, 12).join("\n• "));

    const btn = document.getElementById('btn-save-ak');
    const orig = btn.innerText;
    btn.innerText = "⏳ Saving Key..."; 
    btn.disabled = true;

    try {
        const group = window._currentAkGroup;

        const who = typeof activeStaff !== 'undefined' && activeStaff ? (activeStaff.name || activeStaff.email) : "Admin";
        const examDate = akDate();
        // the same key for the evaluator / report cards (exam_answer_keys of the matching paper group(s))
        const pgs = await akFindPaperGroups();
        // one key per paper group AND series: saving here is saving THE key of this series (evaluator, report cards,
        // OMR checking, every upload of this paper). Series A = exam_answer_keys/{pgId}, B/C/D = {pgId}__SB …
        const ser = akSeriesOf(group.series);
        for (const pg of pgs) { pg._masterId = akMasterId(pg.id, ser); const k = await db.collection("exam_answer_keys").doc(pg._masterId).get(); pg._keyExists = k.exists; pg._key = k.exists ? k.data() : null; }
        // a paper joined from parts for sections of two branches has the same copy in each branch: all are written
        const parts = pgs.some(pg => pg._key && pg._key.source === 'parts');
        const brs = new Set(akBranches(group));
        if (parts) pgs.forEach(pg => (pg.sectionKeys || []).forEach(k => { const b = String(k).split('|')[0].toUpperCase(); if (b) brs.add(b); }));
        const keyColls = [...brs].map(b => akColl("answer_keys", b));
        // a key joined from parts keeps its own question layout and marks (subjects, +/− per question type): only the
        // answers change here. (Saving used to replace them with a first guess: equal subject parts, +4 / −1.)
        const keep = pgs.map(pg => pg._key).find(k => k && k.source === 'parts' && Array.isArray(k.structure) && k.structure.length && Number((k.omr || {}).total) === Number(omr.total));
        if (keep) omr.structure = keep.structure;
        // what changes, subject by subject, before anything is saved (an Excel of another subject / series replaces the
        // whole key otherwise without a word)
        const old = (pgs.map(pg => pg._key).find(k => k && k.answers)) || null;
        if (old) {
            const was = akFlat(old.answers), oldTotal = Number((old.omr || {}).total) || Math.max(0, ...Object.keys(was).map(Number));
            const subjOf = (q) => { const r = (old.structure || omr.structure || []).find(x => q >= x.start && q <= x.end); return r ? r.subject : 'Q'; };
            const diff = {}; let n = 0;
            Object.keys(omr.answers).forEach(q => { const v = String(omr.answers[q]).toUpperCase(); if (was[q] !== undefined && v !== String(was[q]).toUpperCase()) { n++; const su = subjOf(+q); diff[su] = (diff[su] || 0) + 1; } });
            const lines = Object.keys(diff).map(su => `• ${su}: ${diff[su]} answer(s)`);
            const totalTxt = oldTotal && oldTotal !== Number(omr.total) ? `\n\n⚠️ The number of questions changes: ${oldTotal} → ${omr.total}.` : '';
            if ((n || totalTxt) && !confirm(`Series ${ser}: ${n} answer(s) of the saved key change:\n${lines.join('\n') || '–'}${totalTxt}\n\nThe results of this paper are worked out again with the new key.\nSave?`)) { btn.innerText = orig; btn.disabled = false; return; }
        }
        const mirror = true;
        // the series are the same questions shuffled: the same answers as another series is usually a wrong file
        const same = await akSameAsOtherSeries(pgs, ser, omr.answers);
        if (same.length && !confirm(`The answers are exactly the same as Series ${same.join(', ')} of this paper.\n\nEach series usually has its questions in a different order, so its answers differ. Did you choose the right file?\n\nOK = save anyway (the series really are the same)\nCancel = do not save`)) return;

        const keyDoc = {
            groupKey: group.groupKey,
            date: examDate,
            answers: omr.answers, // Flat dictionary of { "1": "A", "21": "25" }
            omr: { version: 2, total: omr.total, mcqLabels: omr.mcqLabels, numericDigits: omr.numericDigits, numericQuestions: omr.questions.filter(q => q.type === 'NUM').map(q => q.q) },
            marking: omr.marking, subjectRanges: omr.subjectRanges, structure: omr.structure, bonusConfig: omr.bonusConfig, choiceRules: omr.choiceRules,
            paperGroupIds: pgs.map(p => p.id),
            series: ser,
            updatedAt: Date.now(),
            updatedBy: who
        };
        for (const coll of keyColls) await coll.doc(group.groupKey).set(keyDoc);
        // a paper uploaded straight to sections (no mapping) gets its own paper group, so its OMR results can be saved
        if (!pgs.length && window.PaperPublish && PaperPublish.ensureUploadGroup) {
            try { await PaperPublish.ensureUploadGroup(db, { date: examDate, branch: akBranches(group)[0] || activeCenter, uploadKey: group.groupKey, by: who }); }
            catch (e) { console.warn('paper group not made for this upload', e); }
        }
        if (mirror) {
            for (const pg of pgs) {
                const ref = db.collection("exam_answer_keys").doc(pg._masterId);
                const payload = { groupKey: pg.groupKey || '', combinedCode: pg.combinedCode || '', date: pg.date || examDate, series: ser, paperGroupId: pg.id, structure: omr.structure, answers: omr.answers, bonusConfig: omr.bonusConfig, choiceRules: omr.choiceRules,
                    omr: keyDoc.omr, marking: omr.marking || null, subjectRanges: omr.subjectRanges || null,
                    omrVersion: 2, source: 'manage-uploads', answerKeyId: group.groupKey, updatedAt: Date.now(), updatedBy: who };
                // a paper joined from teacher parts stays "joined from parts": each answer changed here is kept as the exam
                // office's correction (answerOverrides), and bonus / drop / choice rules stay when the server joins it again
                if (pg._key && pg._key.source === 'parts') {
                    const was = akFlat(pg._key.answers), over = { ...(pg._key.answerOverrides || {}) };
                    // when each correction was made: a teacher's newer upload / key edit of that question wins over it
                    const legacyAt = Number(pg._key.overridesAt || pg._key.updatedAt) || 0, at = {};
                    Object.keys(over).forEach(q => { at[q] = Number((pg._key.answerOverridesAt || {})[q]) || legacyAt; });
                    Object.keys(omr.answers).forEach(q => { const v = String(omr.answers[q]).toUpperCase(); if (was[q] !== undefined && v !== was[q]) { over[q] = v; at[q] = Date.now(); } });
                    Object.assign(payload, { source: 'parts', answerKeyId: pg._key.answerKeyId || pg._masterId, answerOverrides: over, answerOverridesAt: at, updatedBy: who + ' (exam office)' });
                }
                if (pg._keyExists) await ref.update(payload); else await ref.set(payload);
            }
        }

        if (window.PaperPublish) PaperPublish.clearCache();
        const rescored = mirror && pgs.length ? await akRescoreSaved(pgs.map(p => p.id), omr, who, ser) : 0;
        alert("✅ Answer Key Saved Successfully!" + (rescored ? `\n${rescored} saved result(s) worked out again with this key.` : '') + (pgs.length ? (mirror ? `\nAlso used by the evaluator for ${pgs.length} paper group(s).` : '\nThe evaluator keeps its old key.') : "\n(No matching paper group found in the Paper Group Engine, so the evaluator was not updated.)"));
        closeAnswerKeyModal();
        akRefreshList(); // Refresh UI to show the View AK button instantly
        if (typeof window._akOnSaved === 'function') window._akOnSaved();
    } catch(e) {
        console.error(e);
        alert("Error saving answer key: " + e.message);
    } finally {
        btn.innerText = orig; 
        btn.disabled = false;
    }
}
