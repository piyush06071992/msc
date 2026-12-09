# Minerva Student Sync v2.1 — academic structure upgrade

Upgrade the working v2.0 pull connector; this is not a replacement for ERP Core or MSC. Keep your already-deployed Node 22 entry point and your audited Firebase Admin 14.5.1 / Functions 7.4.0 dependencies and lockfile. No API key is included. WordPress option names, HMAC protocol, REST route, source UUID and secret name are unchanged. The current shared key need not be changed for this upgrade, but rotate any exposed key before enabling real data export.

## What changes

- ERP add-on adds a signed `masters` operation for session 21 and branches 19/83. It exports active class-section pairs based on existing ERP master relations (including multi-valued class/session/course relations). Inactive or other-session masters are excluded. Unbound/ambiguous sections are reported rather than expanded arbitrarily. This does not export subjects, fees or personal data.
- MSC has `master_preview` (reads academic structure only; no student reads or profile writes), `masters` (creates missing valid structures and adds ownership metadata to unique existing matching structures), `preview` (master and student simulation), `apply` (master synchronization before existing student synchronization), and `health` (unchanged). Each mode except health requires the new class/section export flag. Student modes additionally require student export enabled.
- Existing MSC class/section names and IDs, subjects and teacher assignments are preserved; newly created sections have stable IDs and empty subject lists. MSC represents classes by their section documents; classes without a valid section cannot appear independently. Renames/deactivations/deletions of managed masters are flagged for review rather than destructive writes. Class counts are branch-scoped, so a shared class can count twice.
- Session 2027-2028 must already exist in both MSC branches with the correct unique saved dataPrefix. No new session is activated, no legacy collections are written. `masters` can prepare an inactive future session; student `apply` requires both target sessions active. Actual prefix and security rules need verification.

## Safe installation (current Cloud Shell setup)

1. In ERP Student Sync v2, disable student export; back up the add-on and DB. Install `minerva-student-sync-v2.1-plugin.zip` over the existing **Minerva Student Sync — Pull Connector** (same directory `minerva-student-sync`). Do not delete plugin settings or regenerate the key just for the upgrade. Check title v2.1 and saved key. Do not touch ERP Core. Keep old connectors disabled.
2. In Cloud Shell, back up the existing worker and env file:

```bash
mkdir -p ~/msc-v2-pre-master-backup
cp ~/msc/functions/minerva-student-sync.js ~/msc/functions/.env.shop-portal-bbbbb ~/msc-v2-pre-master-backup/
```

3. Extract `msc-student-pull-v2.1-patch.zip` locally. Upload the two JS files in its `functions/` folder to `~/msc/functions/`, replacing `minerva-student-sync.js` and adding `master-sync.js`. Do not overwrite `index.js`, `package.json`, `package-lock.json`, existing MSC GitHub repository, or other Firebase codebases. No npm installation necessary for this patch (uses Node built-ins only). Use Node 22.
4. Validate worker syntax / load and configure master preview:

```bash
cd ~/msc/functions
node --check master-sync.js
node --check minerva-student-sync.js
node -e "console.log(Object.keys(require('./index.js')))"
sed -i 's/^MPS2_MODE=.*/MPS2_MODE=master_preview/; s/^MPS2_WRITE_GATE=.*/MPS2_WRITE_GATE=NO/' .env.shop-portal-bbbbb
grep '^MPS2_\(MODE\|WRITE_GATE\)=' .env.shop-portal-bbbbb
```

Expected mode master_preview and gate NO. If either is missing, edit the two variables manually, without deleting other env settings. Expected export: minervaStudentPullV2. Do not print the secret. In ERP click Enable class/section export; leave student export disabled.

```bash
cd ~/msc
firebase deploy --only functions:minerva-student-pull-v2 --project shop-portal-bbbbb
```

Cancel any prompt to delete unrelated functions. Check latest worker logs and ERP Last worker report. Mode should be master_preview, counts.scanned=0, reasons.master_erp_pairs and master_new/master_linked/master_unchanged etc. No class or student profile writes occur in preview. Errors such as master_export_disabled, session_missing_or_duplicate, unsafe_session_prefix require fixing the indicated settings. Unmapped sections need explicit ERP relationships, not guessed mappings.

## Enable academic structure creation only after verification

Verify preview, exact target session/prefix, deployed Firestore rules/IAM for the target collections and control documents, test in staging with synthetic data, and back up target collections. The gate is an explicit operator attestation, not an automated proof of security. Once actually verified, change only these two variables and redeploy as above:

```
MPS2_MODE=masters
MPS2_WRITE_GATE=VERIFIED_STRUCTURE_RULES
```

The worker will create missing class/section documents automatically each scheduled run, and report matching/conflicts. Open MSC Class & Section Management for the selected 2027-2028 session (refresh the page; the source uses a one-time query). Student export remains disabled. Do not set student apply mode until the known session-incompatible admin-students.html page, legacy student authentication, missing roll numbers, actual rules and end-to-end test cases are resolved. New sections have no subjects/teacher assignments: review or configure academic metadata in MSC. No password creation. Student provision/withdrawal test logic is still gated and is not live verified.

## Rollback

Disable both exports in ERP. Set mode health, gate NO and redeploy; this stops master/student changes. Restore original worker file from backup if needed (and restore matching prior add-on version); do not delete any classes automatically. Previously created structures remain for review. Health works with both exports disabled.

## Verification

Local PHP tests and JS fixture/mock transaction tests included in the complete upgrade bundle. No live deployment or live Firestore write was performed. Current full-scan architecture still has bounded scan/transaction limits; large cohorts need incremental optimization. No claim of full production readiness.
