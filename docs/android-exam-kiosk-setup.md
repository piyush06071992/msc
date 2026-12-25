# Full exam lock (kiosk) on an Android phone or tablet — one-time setup

Works on the student's own phone **without a factory reset**. Data, photos and apps stay. Takes about 5 minutes per phone.
After setup the phone is used normally. **Only during an exam** (Start Exam → until the exam end time) it is fully locked:
no unpin, no home, no recents, no notification panel, no split screen, no user switch, no safe mode.

## Once on the laptop
1. Download **Android SDK Platform-Tools** (official Google page: developer.android.com/tools/releases/platform-tools) and unzip it.
2. Open a command window **inside the unzipped `platform-tools` folder**.

## On each phone
1. Install / update the **Minerva app to 2.9.0 or newer** (the normal app link).
2. **Settings → About phone → Software information → tap "Build number" 7 times** → Developer options are on.
3. **Settings → Developer options → USB debugging → On.**
4. **Remove every account for now**: Settings → Accounts (Google, Samsung, Microsoft, Truecaller …). Write down which ones, to add them back.
   - Samsung: also delete **Secure Folder** and turn off **Dual Messenger** if used (they count as extra users).
   - Remove any **Guest / second user** (Settings → Accounts → Users).
5. Connect the phone with a USB cable → on the phone tap **Allow USB debugging**.
6. On the laptop run:
   ```
   adb devices
   adb shell dpm set-device-owner com.minervastudycircle.academy/.KioskAdmin
   ```
   It must say **Success: Device owner set to package …**
7. **Add the accounts back** (Settings → Accounts). Everything syncs again.
8. Turn **USB debugging off**.
9. Check: open the Minerva app → Upcoming exams shows **"🔒 This phone has the full exam lock"**. The live exam screen shows the seat as **🔒 full kiosk**.

## If step 6 fails
| Message | Fix |
|---|---|
| `already some accounts on the device` | An account is still there. `adb shell dumpsys account` lists them; remove it in Settings → Accounts and try again. |
| `already several users on the device` | Remove Guest / second user, Samsung Secure Folder, Dual Messenger / Dual apps, Work profile. |
| `device is already provisioned` / `not allowed` on some brands | That phone model does not allow it without a factory reset. Use it with the normal pinned app. |
| `no devices` | Cable / USB debugging / Allow prompt. Try another cable (data cable, not charge-only). |

## Removing it
Minerva app → Upcoming exams → **🔒 … Remove** (not possible during an exam). The phone is a normal phone again.
A factory reset also removes it.

Notes
- Android shows "This device is managed by your organization" in Settings. The app cannot read personal data; it only locks the screen during the exam.
- While it is set, the Minerva app cannot be uninstalled from Settings (use Remove first).
