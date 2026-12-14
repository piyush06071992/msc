MINERVA EXAM GUARD - for students' own Windows laptops
=======================================================

What it does (until the exam end time you type in):
  - Safe Exam Browser (SEB) opens with the exam file and keeps opening:
    if SEB is closed, or the laptop is restarted, SEB comes back at sign-in.
  - Power button, sleep button and closing the lid do nothing.
  - Task Manager is switched off for the student's account.
  - At the end time everything is removed by itself (laptop back to normal).

BEFORE THE EXAM (invigilator, a few minutes before start)
  1. Safe Exam Browser must be installed on the laptop.
  2. Copy this folder to the laptop (USB or download) and EXTRACT it.
  3. Double-click START-EXAM-GUARD.bat -> Yes (the student types the laptop's
     admin password if Windows asks).
  4. Type the exam end time (e.g. 12:00) and your invigilator PIN (4-8 digits).
  5. SEB opens. The student starts the exam.

IF SEB CLOSES OR THE LAPTOP RESTARTS
  A red full-screen "EXAM IN PROGRESS" cover appears and SEB opens again in
  5 seconds. The invigilator can stop the guard by typing the PIN on that cover.

AFTER THE EXAM
  Nothing to do: it removes itself at the end time. To remove it earlier,
  quit SEB (SEB quit password), type the PIN on the red cover, then run
  REMOVE-EXAM-GUARD.bat.

LIMITS
  Holding the power button for 5+ seconds always switches a laptop off
  (hardware). The guard makes SEB return right after the restart.
  Set in the .seb file: quit password ON, "Allow user to quit" OFF, no quit
  link after submit, Registry tab: Shut down / Log off / Task Manager OFF.
