# Exam Kiosk App (Windows)

Electron-based exam UI with:

- Candidate login (`roll number` + access code `EEEQUIZ`)
- Login -> Instructions -> Start -> Exam flow
- `Save & Next` button stores progress to Atlas on every question step
- Question and option order shuffle per attempt
- Timer with auto-submit on timeout
- Manual submit (no confirmation popup; immediate submit flow)
- Attempt logs (login, navigation, answers, blur/visibility, submit)
- Result calculation and save to MongoDB (for admin dashboard use later)

## 1. Prerequisites

- Windows 10/11
- Node.js 18+ (required only for development/build machine)
- MongoDB Atlas or MongoDB server

## 2. Setup

```bash
npm install
```

Copy `.env.example` to `.env` and adjust if needed:

```env
MONGO_URI=mongodb+srv://<username>:<password>@<cluster-url>/
EXAM_DB_NAME=exam_portal
MONGO_CONNECT_TIMEOUT_MS=8000
MONGO_WRITE_TIMEOUT_MS=8000
ACCESS_CODE=EEEQUIZ
EXAM_DURATION_MINUTES=30
WINDOW_TITLE=EEE Competitive Quiz
```

## 3. Run

```bash
npm start
```

## 3A. Build Windows Installer / EXE

Install dependencies (includes `electron-builder`):

```bash
npm install
```

Create Windows installer (`.exe`):

```bash
npm run dist:win
```

Optional portable EXE build:

```bash
npm run dist:portable
```

Build output will be in `dist/`:

- NSIS installer: `EEE Competitive Quiz-<version>-x64.exe`
- Portable EXE: `EEE Competitive Quiz-Portable-<version>-x64.exe`

Use unpacked test build (no installer):

```bash
npm run pack:win
```

Installer creates desktop shortcut automatically (`EEE Competitive Quiz`).

Packaged app `.env` lookup order:

1. `.env` in current working directory
2. `.env` next to installed `.exe`
3. `.env` in app resources folder

## 4. Data Stored in MongoDB

Collection: `attempts`

Each attempt stores:

- `attemptId`, `rollNumber`
- `status` (`submitted` / `auto_submitted`)
- `examStartedAt`, `examSubmittedAt`, `timeTakenSeconds`
- summary (`totalQuestions`, `correct`, `wrong`, `score`, etc.)
- `answers` (selected + correct option per question)
- `logs` (attempt activity events)

This is ready for your upcoming admin dashboard/web to fetch from the same MongoDB.

Collection: `attemptprogresses`

- Stores in-progress answer snapshots for each `Save & Next` click
- Also updated during emergency close handling

## 5. Question Source

Questions are loaded directly from MongoDB Atlas collection: `questions` (active only).

Required fields per question document:

- `id`, `question`, `options[]`, `isActive`
- In `options[]`: `id`, `text`, `isCorrect`

No local JSON fallback is used in runtime.

## 6. Lockdown Notes

This app enables:

- Kiosk mode after clicking Start
- Always-on-top during exam
- Blocks common shortcuts (`Alt+F4`, `F5`, `Ctrl+R`, devtools shortcuts, etc.)
- Prevents closing while exam is running
- No modal popups in exam flow (to avoid UI freeze in kiosk mode)

Important:

- Windows reserves some keys (for example `Ctrl+Alt+Del`) and app-level code cannot block everything.
- For strict invigilation, run exam PCs in Windows kiosk policy / managed lab mode.

## 7. If Submit Seems Stuck

- The app now times out submit calls and shows an error instead of hanging.
- If you see timeout errors, verify Atlas network allowlist and internet on exam PCs.


