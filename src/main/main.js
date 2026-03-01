const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { app, BrowserWindow, globalShortcut, ipcMain } = require("electron");
const dotenv = require("dotenv");
const { connectToDatabase, loadActiveQuestions, saveAttemptResult, upsertAttemptProgress } = require("./db");
const { loadQuestionBankFromDb, buildShuffledExam, evaluateAnswers } = require("./examService");

function loadEnvConfig() {
  const execDir = path.dirname(process.execPath);
  const portableExecutableDir = String(process.env.PORTABLE_EXECUTABLE_DIR || "").trim();
  const portableExecutableFile = String(process.env.PORTABLE_EXECUTABLE_FILE || "").trim();
  const portableExecutableFileDir = portableExecutableFile ? path.dirname(portableExecutableFile) : "";

  const candidateDirs = [
    process.cwd(),
    portableExecutableDir,
    portableExecutableFileDir,
    execDir,
    path.join(execDir, ".."),
    path.join(execDir, "..", ".."),
    process.resourcesPath || ""
  ].filter(Boolean);

  const candidatePaths = [...new Set(candidateDirs.map((dirPath) => path.join(dirPath, ".env")))];

  for (const envPath of candidatePaths) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      return envPath;
    }
  }

  dotenv.config();
  return "";
}

const ENV_FILE_USED = loadEnvConfig();

const APP_CONFIG = {
  accessCode: process.env.ACCESS_CODE || "EEEQUIZ",
  examDurationMinutes: Number(process.env.EXAM_DURATION_MINUTES || "30"),
  windowTitle: process.env.WINDOW_TITLE || "EEE Competitive Quiz",
  mongoUri: process.env.MONGO_URI || "mongodb://127.0.0.1:27017/exam_portal",
  dbName: process.env.EXAM_DB_NAME || "exam_portal"
};

const EXAM_DURATION_SECONDS = APP_CONFIG.examDurationMinutes * 60;
const BLOCKED_SHORTCUTS = [
  "Alt+F4",
  "Alt+Space",
  "CommandOrControl+R",
  "F5",
  "CommandOrControl+Shift+I",
  "F11",
  "CommandOrControl+W",
  "CommandOrControl+N",
  "CommandOrControl+T",
  "CommandOrControl+L",
  "CommandOrControl+P"
];

let mainWindow = null;
let questionBank = [];
let examRunning = false;
let currentAttemptId = null;
let lockEnforceHandle = null;
const attemptCache = new Map();

function normalizeRollNumber(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function isValidRollNumber(value) {
  return normalizeRollNumber(value).length === 10;
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  BLOCKED_SHORTCUTS.forEach((shortcut) => {
    try {
      globalShortcut.register(shortcut, () => {});
    } catch (_) {
      // Ignore unsupported shortcut registrations on host OS.
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    title: APP_CONFIG.windowTitle,
    autoHideMenuBar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      backgroundThrottling: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("before-input-event", (event, input) => {
    const key = String(input.key || "").toLowerCase();
    const isRefresh = input.key === "F5" || (input.control && input.key.toLowerCase() === "r");
    const isDevtools =
      input.key === "F12" || (input.control && input.shift && input.key.toLowerCase() === "i");
    const isAltF4 = input.alt && key === "f4";
    const isAltSpace = input.alt && (key === " " || key === "space");
    const isEscape = key === "escape";
    if (isRefresh || isDevtools || (examRunning && (isAltF4 || isAltSpace || isEscape))) {
      event.preventDefault();
    }
  });

  mainWindow.on("close", (event) => {
    if (examRunning) {
      event.preventDefault();
      if (currentAttemptId && attemptCache.has(currentAttemptId)) {
        const cachedAttempt = attemptCache.get(currentAttemptId);
        appendAttemptLog(cachedAttempt, {
          at: new Date().toISOString(),
          event: "WINDOW_CLOSE_BLOCKED",
          meta: {}
        });
      }
      enforceExamWindow();
    }
  });

  mainWindow.on("minimize", (event) => {
    if (examRunning) {
      event.preventDefault();
      setImmediate(() => enforceExamWindow());
    }
  });

  mainWindow.on("blur", () => {
    if (examRunning) {
      setImmediate(() => enforceExamWindow());
    }
  });

  mainWindow.on("hide", () => {
    if (examRunning) {
      setImmediate(() => enforceExamWindow());
    }
  });

  mainWindow.on("leave-full-screen", () => {
    if (examRunning) {
      setImmediate(() => enforceExamWindow());
    }
  });
}

function sanitizeLogs(logs) {
  const incoming = Array.isArray(logs) ? logs : [];
  return incoming
    .map((item) => ({
      at: item?.at ? new Date(item.at) : new Date(),
      event: String(item?.event || "UNKNOWN_EVENT"),
      meta: item?.meta && typeof item.meta === "object" ? item.meta : {}
    }))
    .filter((item) => !Number.isNaN(item.at.getTime()));
}

function sanitizeAnswers(answers) {
  if (!answers || typeof answers !== "object") {
    return {};
  }
  return { ...answers };
}

function enforceExamWindow() {
  if (!examRunning || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (!mainWindow.isKiosk()) {
    mainWindow.setKiosk(true);
  }
  if (!mainWindow.isFullScreen()) {
    mainWindow.setFullScreen(true);
  }
  mainWindow.setAlwaysOnTop(true, "screen-saver");
  mainWindow.focus();
}

function startLockEnforcement() {
  clearInterval(lockEnforceHandle);
  lockEnforceHandle = setInterval(() => {
    enforceExamWindow();
  }, 400);
}

function stopLockEnforcement() {
  clearInterval(lockEnforceHandle);
  lockEnforceHandle = null;
}

function clearAttemptTimer(cachedAttempt) {
  if (cachedAttempt?.autoSubmitTimer) {
    clearTimeout(cachedAttempt.autoSubmitTimer);
    cachedAttempt.autoSubmitTimer = null;
  }
}

function appendAttemptLog(cachedAttempt, entry) {
  const latestLogs = Array.isArray(cachedAttempt.latestLogs) ? [...cachedAttempt.latestLogs] : [];
  latestLogs.push(entry);
  cachedAttempt.latestLogs = latestLogs;
}

/*function scheduleAutoSubmit(attemptId, durationSeconds) {
  const cachedAttempt = attemptCache.get(attemptId);
  if (!cachedAttempt) {
    return;
  }

  clearAttemptTimer(cachedAttempt);
  cachedAttempt.autoSubmitTimer = setTimeout(() => {
    void triggerMainAutoSubmit(attemptId);
  }, Math.max(1000, Math.floor(durationSeconds * 1000)));
}*/

/*async function triggerMainAutoSubmit(attemptId) {
  const cachedAttempt = attemptCache.get(attemptId);
  //if (!cachedAttempt || cachedAttempt.isSubmitting)
  if (!cachedAttempt) {
    return;
  }

  if (cachedAttempt.isSubmitting) {
    // submission already happening (renderer triggered)
    setTimeout(() => {
        examRunning = false;
        stopLockEnforcement();

        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.removeAllListeners("close");
            mainWindow.setClosable(true);
        }

        app.exit(0);
    }, 3000);   // wait 3 sec for submission to finish

    return;
 } 

  cachedAttempt.isSubmitting = true;
  appendAttemptLog(cachedAttempt, {
    at: new Date().toISOString(),
    event: "MAIN_TIMER_EXPIRED",
    meta: {}
  });

  try {
    await persistAttemptSubmission({
      attemptId,
      rollNumber: cachedAttempt.rollNumber,
      answers: cachedAttempt.latestAnswers || {},
      logs: cachedAttempt.latestLogs || [],
      timedOut: true,
      submitEvent: "AUTO_SUBMITTED_BY_MAIN_TIMER"
    });

    if (currentAttemptId === attemptId) {
      currentAttemptId = null;
      examRunning = false;
      stopLockEnforcement();
      //setWindowLocked(false);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.removeAllListeners("close");
        mainWindow.setClosable(true);
      }
      app.exit(0);
      //app.quit();
    }
  } catch (_) {
    cachedAttempt.isSubmitting = false;
    scheduleAutoSubmit(attemptId, 5);
  }
}*/

async function persistAttemptProgress({
  attemptId,
  rollNumber,
  answers,
  logs,
  lastQuestionId,
  status = "in_progress"
}) {
  const cachedAttempt = attemptCache.get(attemptId);
  if (!cachedAttempt) {
    throw new Error("Attempt not found.");
  }

  if (cachedAttempt.rollNumber !== rollNumber) {
    throw new Error("Roll number mismatch.");
  }

  const effectiveAnswers = sanitizeAnswers(answers);
  const effectiveLogs = sanitizeLogs(logs);
  const now = new Date();

  cachedAttempt.latestAnswers = effectiveAnswers;
  cachedAttempt.latestLogs = effectiveLogs;

  const progressDoc = await upsertAttemptProgress({
    attemptId,
    rollNumber,
    status,
    examStartedAt: cachedAttempt.examStartedAt,
    durationSeconds: cachedAttempt.durationSeconds,
    latestAnswers: effectiveAnswers,
    logs: effectiveLogs,
    lastQuestionId: lastQuestionId || null,
    lastSavedAt: now
  });

  return {
    savedAt: progressDoc?.lastSavedAt ? new Date(progressDoc.lastSavedAt) : now,
    saveCount: Number(progressDoc?.saveCount || 0)
  };
}

async function persistAttemptSubmission({
  attemptId,
  rollNumber,
  answers,
  logs,
  timedOut,
  submitEvent
}) {
  const cachedAttempt = attemptCache.get(attemptId);
  if (!cachedAttempt) {
    throw new Error("Attempt expired or not found.");
  }

  if (cachedAttempt.rollNumber !== rollNumber) {
    throw new Error("Roll number mismatch.");
  }

  const effectiveAnswers = sanitizeAnswers(answers);
  const effectiveLogs = sanitizeLogs(logs);
  const examSubmittedAt = new Date();
  const timeTakenSeconds = Math.max(
    1,
    Math.floor((examSubmittedAt.getTime() - cachedAttempt.examStartedAt.getTime()) / 1000)
  );

  const { evaluatedAnswers, summary } = evaluateAnswers({
    answerKey: cachedAttempt.answerKey,
    answers: effectiveAnswers
  });

  effectiveLogs.push({
    at: examSubmittedAt,
    event: submitEvent || (timedOut ? "AUTO_SUBMITTED" : "SUBMITTED"),
    meta: {}
  });

  const resultDoc = {
    attemptId,
    rollNumber,
    status: timedOut ? "auto_submitted" : "submitted",
    examStartedAt: cachedAttempt.examStartedAt,
    examSubmittedAt,
    durationSeconds: cachedAttempt.durationSeconds,
    timeTakenSeconds,
    summary,
    answers: evaluatedAnswers,
    logs: effectiveLogs
  };

  await saveAttemptResult(resultDoc);
  try {
    await upsertAttemptProgress({
      attemptId,
      rollNumber,
      status: resultDoc.status,
      examStartedAt: cachedAttempt.examStartedAt,
      durationSeconds: cachedAttempt.durationSeconds,
      latestAnswers: effectiveAnswers,
      logs: effectiveLogs,
      lastQuestionId: null,
      lastSavedAt: examSubmittedAt
    });
  } catch (_) {
    // Do not fail final submission if progress mirror update fails.
  }
  clearAttemptTimer(cachedAttempt);
  attemptCache.delete(attemptId);
  if (currentAttemptId === attemptId) {
    currentAttemptId = null;
  }

  return {
    summary,
    status: resultDoc.status,
    examSubmittedAt: examSubmittedAt.toISOString()
  };
}

function setWindowLocked(locked) {
  examRunning = Boolean(locked);

  if (!mainWindow) {
    return;
  }

  if (examRunning) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.setClosable(false);
    mainWindow.setAlwaysOnTop(true, "screen-saver");
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    mainWindow.setFullScreen(true);
    mainWindow.setKiosk(true);
    startLockEnforcement();
    enforceExamWindow();
    mainWindow.focus();
    return;
  }

  stopLockEnforcement();
  mainWindow.setKiosk(false);
  mainWindow.setFullScreen(false);
  mainWindow.setClosable(true);
  mainWindow.setAlwaysOnTop(false);
  mainWindow.setVisibleOnAllWorkspaces(false);
  mainWindow.focus();
}

function setupIpc() {
  ipcMain.handle("app:bootstrap", async () => {
    try {
      await connectToDatabase({
        mongoUri: APP_CONFIG.mongoUri,
        dbName: APP_CONFIG.dbName
      });
      const dbQuestions = await loadActiveQuestions();
      questionBank = loadQuestionBankFromDb(dbQuestions);

      return {
        ok: true,
        questionCount: questionBank.length,
        durationMinutes: APP_CONFIG.examDurationMinutes
      };
    } catch (error) {
      const envHint = ENV_FILE_USED ? ` (env: ${ENV_FILE_USED})` : " (.env not found)";
      return {
        ok: false,
        error: `${error.message}${envHint}`
      };
    }
  });

  ipcMain.handle("auth:login", async (_, payload) => {
    const rollNumber = normalizeRollNumber(payload?.rollNumber);
    const accessCode = String(payload?.accessCode || "").trim();

    if (!isValidRollNumber(rollNumber)) {
      return {
        ok: false,
        error: "Roll number must be exactly 10 characters."
      };
    }

    if (accessCode !== APP_CONFIG.accessCode) {
      return {
        ok: false,
        error: "Invalid exam access code."
      };
    }

    return {
      ok: true,
      rollNumber
    };
  });

  ipcMain.handle("exam:create-attempt", async (_, payload) => {
    const rollNumber = normalizeRollNumber(payload?.rollNumber);

    if (!isValidRollNumber(rollNumber)) {
      return {
        ok: false,
        error: "Invalid roll number."
      };
    }

    try {
      const dbQuestions = await loadActiveQuestions();
      questionBank = loadQuestionBankFromDb(dbQuestions);
    } catch (error) {
      return {
        ok: false,
        error: `Failed to load questions: ${error.message}`
      };
    }

    const attemptId = crypto.randomUUID();
    const examStartedAt = new Date();
    const { payloadQuestions, answerKey } = buildShuffledExam(questionBank);

    if (currentAttemptId && attemptCache.has(currentAttemptId)) {
      const previous = attemptCache.get(currentAttemptId);
      clearAttemptTimer(previous);
      attemptCache.delete(currentAttemptId);
    }

    attemptCache.set(attemptId, {
      rollNumber,
      answerKey,
      examStartedAt,
      durationSeconds: EXAM_DURATION_SECONDS,
      latestAnswers: {},
      latestLogs: [],
      autoSubmitTimer: null,
      isSubmitting: false
    });
    currentAttemptId = attemptId;
    //scheduleAutoSubmit(attemptId, EXAM_DURATION_SECONDS);

    return {
      ok: true,
      attemptId,
      examStartedAt: examStartedAt.toISOString(),
      durationSeconds: EXAM_DURATION_SECONDS,
      questions: payloadQuestions
    };
  });

  ipcMain.handle("exam:sync-state", async (_, payload) => {
    const attemptId = String(payload?.attemptId || "");
    const rollNumber = normalizeRollNumber(payload?.rollNumber);
    const answers = payload?.answers && typeof payload.answers === "object" ? payload.answers : {};
    const logs = Array.isArray(payload?.logs) ? payload.logs : [];

    const cachedAttempt = attemptCache.get(attemptId);
    if (!cachedAttempt) {
      return {
        ok: false,
        error: "Attempt not found."
      };
    }

    if (cachedAttempt.rollNumber !== rollNumber) {
      return {
        ok: false,
        error: "Roll number mismatch."
      };
    }

    cachedAttempt.latestAnswers = sanitizeAnswers(answers);
    cachedAttempt.latestLogs = sanitizeLogs(logs);
    return { ok: true };
  });

  ipcMain.handle("exam:save-progress", async (_, payload) => {
    const attemptId = String(payload?.attemptId || "");
    const rollNumber = normalizeRollNumber(payload?.rollNumber);
    const answers = payload?.answers && typeof payload.answers === "object" ? payload.answers : {};
    const logs = Array.isArray(payload?.logs) ? payload.logs : [];
    const lastQuestionId = payload?.lastQuestionId ? String(payload.lastQuestionId) : null;

    try {
      const progressResponse = await persistAttemptProgress({
        attemptId,
        rollNumber,
        answers,
        logs,
        lastQuestionId,
        status: "in_progress"
      });

      return {
        ok: true,
        savedAt: progressResponse.savedAt.toISOString(),
        saveCount: progressResponse.saveCount
      };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to save progress: ${error.message}`
      };
    }
  });

  ipcMain.handle("exam:submit", async (_, payload) => {
    const attemptId = String(payload?.attemptId || "");
    const rollNumber = normalizeRollNumber(payload?.rollNumber);
    const answers = payload?.answers && typeof payload.answers === "object" ? payload.answers : {};
    const logs = Array.isArray(payload?.logs) ? payload.logs : [];
    const timedOut = Boolean(payload?.timedOut);
    const cachedAttempt = attemptCache.get(attemptId);

    if (!cachedAttempt) {
      return {
        ok: false,
        error: "Attempt expired or already submitted."
      };
    }

    if (cachedAttempt.isSubmitting) {
      return {
        ok: false,
        error: "Submission already in progress."
      };
    }

    cachedAttempt.isSubmitting = true;

    try {
      const response = await persistAttemptSubmission({
        attemptId,
        rollNumber,
        answers,
        logs,
        timedOut
      });

      return {
        ok: true,
        summary: response.summary,
        status: response.status,
        examSubmittedAt: response.examSubmittedAt
      };
    } catch (error) {
      return {
        ok: false,
        error: `Failed to save result: ${error.message}`
      };
    } finally {
      const pendingAttempt = attemptCache.get(attemptId);
      if (pendingAttempt) {
        pendingAttempt.isSubmitting = false;
      }
    }
  });

  ipcMain.handle("exam:set-running", async (_, running) => {
    setWindowLocked(Boolean(running));
    return { ok: true };
  });

  ipcMain.handle("app:close", async () => {
    examRunning = false;
    stopLockEnforcement();
    //setWindowLocked(false);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.removeAllListeners("close");
      mainWindow.setClosable(true);
    }
    /*if (mainWindow) {
      mainWindow.removeAllListeners("close");
    }
    app.quit();
    return { ok: true };*/
    app.exit(0);
  });
}

app.whenReady().then(() => {
  registerShortcuts();
  createWindow();
  setupIpc();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("will-quit", () => {
  stopLockEnforcement();
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});






