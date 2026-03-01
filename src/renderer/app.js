const ui = {
  bootSection: document.getElementById("bootSection"),
  bootStatus: document.getElementById("bootStatus"),
  loginSection: document.getElementById("loginSection"),
  loginForm: document.getElementById("loginForm"),
  loginError: document.getElementById("loginError"),
  rollNumber: document.getElementById("rollNumber"),
  accessCode: document.getElementById("accessCode"),
  instructionSection: document.getElementById("instructionSection"),
  startExamBtn: document.getElementById("startExamBtn"),
  examSection: document.getElementById("examSection"),
  resultSection: document.getElementById("resultSection"),
  timerText: document.getElementById("timerText"),
  questionCountText: document.getElementById("questionCountText"),
  questionText: document.getElementById("questionText"),
  questionImageWrap: document.getElementById("questionImageWrap"),
  questionImage: document.getElementById("questionImage"),
  optionForm: document.getElementById("optionForm"),
  examNotice: document.getElementById("examNotice"),
  prevBtn: document.getElementById("prevBtn"),
  saveNextBtn: document.getElementById("saveNextBtn"),
  submitBtn: document.getElementById("submitBtn"),
  questionPalette: document.getElementById("questionPalette"),
  paletteSummary: document.getElementById("paletteSummary"),
  submitModeText: document.getElementById("submitModeText"),
  resultTotal: document.getElementById("resultTotal"),
  resultAnswered: document.getElementById("resultAnswered"),
  resultUnanswered: document.getElementById("resultUnanswered")
};

const state = {
  rollNumber: "",
  attemptId: "",
  durationSeconds: 0,
  remainingSeconds: 0,
  examStartedAt: "",
  questions: [],
  currentIndex: 0,
  answers: {},
  logs: [],
  timerHandle: null,
  syncHandle: null,
  submitted: false
};

function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

function addLog(event, meta = {}) {
  state.logs.push({
    at: new Date().toISOString(),
    event,
    meta
  });
}

async function syncAttemptState() {
  if (!state.attemptId || state.submitted) {
    return;
  }

  try {
    await window.examApi.syncAttemptState({
      attemptId: state.attemptId,
      rollNumber: state.rollNumber,
      answers: state.answers,
      logs: state.logs
    });
  } catch (_) {
    // Ignore transient sync failures. Final submit sends full payload.
  }
}

function startStateSync() {
  clearInterval(state.syncHandle);
  state.syncHandle = setInterval(() => {
    void syncAttemptState();
  }, 3000);
}

function stopStateSync() {
  clearInterval(state.syncHandle);
  state.syncHandle = null;
}

async function saveCurrentProgress({ lastQuestionId, source, timeoutMs = 8000, silent = false }) {
  if (!state.attemptId || state.submitted) {
    return { ok: true };
  }

  try {
    const response = await withTimeout(
      window.examApi.saveProgress({
        attemptId: state.attemptId,
        rollNumber: state.rollNumber,
        answers: state.answers,
        logs: state.logs,
        lastQuestionId
      }),
      timeoutMs,
      "Save changes timed out. Check internet and retry."
    );

    if (!response.ok) {
      if (!silent) {
        setExamNotice(response.error || "Failed to save progress.", "error");
      }
      return { ok: false };
    }

    addLog("PROGRESS_SAVED", { source, lastQuestionId });
    if (!silent) {
      const countText = response.saveCount ? ` (#${response.saveCount})` : "";
      setExamNotice(`Saved ${countText}.`, "success");
    }
    void syncAttemptState();
    return { ok: true, saveCount: response.saveCount || 0 };
  } catch (error) {
    if (!silent) {
      setExamNotice(error.message || "Failed to save progress.", "error");
    }
    return { ok: false };
  }
}

function showOnly(section) {
  [ui.bootSection, ui.loginSection, ui.instructionSection, ui.examSection, ui.resultSection].forEach(
    (item) => item.classList.add("hidden")
  );
  section.classList.remove("hidden");
}

function showLoginError(message) {
  ui.loginError.textContent = message;
  ui.loginError.classList.remove("hidden");
}

function clearLoginError() {
  ui.loginError.textContent = "";
  ui.loginError.classList.add("hidden");
}

function setExamNotice(message, type = "info") {
  if (!ui.examNotice) {
    return;
  }
  if (!message) {
    ui.examNotice.textContent = "";
    ui.examNotice.className = "notice hidden";
    return;
  }
  const safeType = ["info", "success", "error"].includes(type) ? type : "info";
  ui.examNotice.textContent = message;
  ui.examNotice.className = `notice notice-${safeType}`;
}

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const secs = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${mins}:${secs}`;
}

function renderTimer() {
  ui.timerText.textContent = formatDuration(state.remainingSeconds);
}

function renderPalette() {
  ui.questionPalette.innerHTML = "";
  const total = state.questions.length;
  let answeredCount = 0;

  state.questions.forEach((question, index) => {
    const answered = Boolean(state.answers[question.id]);
    if (answered) {
      answeredCount += 1;
    }

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `${index + 1}`;
    button.className = "palette-item";
    if (answered) {
      button.classList.add("answered");
    }
    if (index === state.currentIndex) {
      button.classList.add("active");
    }
    button.addEventListener("click", () => {
      state.currentIndex = index;
      addLog("QUESTION_VISITED", { questionId: question.id, via: "palette" });
      renderQuestion();
    });
    ui.questionPalette.appendChild(button);
  });

  ui.paletteSummary.textContent = `Answered ${answeredCount} / ${total}`;
}

function renderQuestion() {
  const question = state.questions[state.currentIndex];
  if (!question) {
    return;
  }

  ui.questionCountText.textContent = `Question ${state.currentIndex + 1} of ${state.questions.length}`;
  ui.questionText.textContent = question.question;

  if (question.image) {
    ui.questionImage.src = question.image;
    ui.questionImageWrap.classList.remove("hidden");
  } else {
    ui.questionImageWrap.classList.add("hidden");
  }

  ui.optionForm.innerHTML = "";
  question.options.forEach((option) => {
    const label = document.createElement("label");
    label.className = "option-item";

    const input = document.createElement("input");
    input.type = "radio";
    input.name = "option";
    input.value = option.id;
    input.checked = state.answers[question.id] === option.id;
    input.addEventListener("change", () => {
      state.answers[question.id] = option.id;
      addLog("ANSWER_SELECTED", { questionId: question.id, optionId: option.id });
      renderPalette();
      void syncAttemptState();
    });

    const span = document.createElement("span");
    span.textContent = option.text;

    label.appendChild(input);
    label.appendChild(span);
    ui.optionForm.appendChild(label);
  });

  ui.prevBtn.disabled = state.currentIndex === 0;
  ui.saveNextBtn.disabled = state.questions.length === 0;
  renderPalette();
}

async function submitExam({ timedOut }) {
  if (state.submitted) {
    return;
  }

  const originalSubmitText = ui.submitBtn.textContent;
  state.submitted = true;
  clearInterval(state.timerHandle);
  stopStateSync();
  ui.submitBtn.disabled = true;
  ui.submitBtn.textContent = "Submitting...";
  ui.prevBtn.disabled = true;
  ui.saveNextBtn.disabled = true;
  setExamNotice("Submitting exam...", "info");

  let response;
  try {
    response = await withTimeout(
      window.examApi.submitAttempt({
        attemptId: state.attemptId,
        rollNumber: state.rollNumber,
        answers: state.answers,
        logs: state.logs,
        timedOut
      }),
      9000,
      "Submission timed out. Check network and click Submit again."
    );
  } catch (error) {
    state.submitted = false;
    ui.submitBtn.disabled = false;
    ui.submitBtn.textContent = originalSubmitText;
    ui.prevBtn.disabled = false;
    ui.saveNextBtn.disabled = false;
    if (state.remainingSeconds > 0 && !timedOut) {
      startTimer();
    }
    startStateSync();
    setExamNotice(error.message, "error");
    return;
  }

  if (!response.ok) {
    state.submitted = false;
    ui.submitBtn.disabled = false;
    ui.submitBtn.textContent = originalSubmitText;
    ui.prevBtn.disabled = false;
    ui.saveNextBtn.disabled = false;
    if (state.remainingSeconds > 0 && !timedOut) {
      startTimer();
    }
    startStateSync();
    setExamNotice(`Submission failed: ${response.error}`, "error");
    return;
  }

  setExamNotice("Submitted. Closing app...", "success");
  await window.examApi.setExamRunning(false).catch(() => {});

  ui.timerText.classList.add("hidden");
  ui.submitModeText.textContent =
    response.status === "auto_submitted"
      ? "Time completed. Exam was auto-submitted."
      : "Exam submitted successfully.";

  ui.resultTotal.textContent = String(response.summary.totalQuestions);
  ui.resultAnswered.textContent = String(response.summary.answered);
  ui.resultUnanswered.textContent = String(response.summary.unanswered);

  state.attemptId = "";
  try {
    await withTimeout(window.examApi.closeApp(), 3000, "close timeout");
  } catch (_) {
    showOnly(ui.resultSection);
  }
}

function startTimer() {
  renderTimer();
  state.timerHandle = setInterval(async () => {
    state.remainingSeconds -= 1;
    if (state.remainingSeconds <= 0) {
      state.remainingSeconds = 0;
      renderTimer();
      addLog("TIMER_EXPIRED");
      await submitExam({ timedOut: true });
      return;
    }
    renderTimer();
  }, 1000);
}

function setupExamActions() {
  ui.prevBtn.addEventListener("click", () => {
    if (state.currentIndex > 0) {
      state.currentIndex -= 1;
      const question = state.questions[state.currentIndex];
      addLog("QUESTION_VISITED", { questionId: question.id, via: "prev" });
      renderQuestion();
    }
  });

  ui.saveNextBtn.addEventListener("click", async () => {
    const currentQuestion = state.questions[state.currentIndex];
    if (!currentQuestion) {
      return;
    }

    const originalText = ui.saveNextBtn.textContent;
    ui.saveNextBtn.disabled = true;
    ui.saveNextBtn.textContent = "Saving...";
    addLog("SAVE_NEXT_CLICKED", { questionId: currentQuestion.id, index: state.currentIndex });

    const saveResponse = await saveCurrentProgress({
      lastQuestionId: currentQuestion.id,
      source: "save_next"
    });

    if (!saveResponse.ok) {
      ui.saveNextBtn.disabled = false;
      ui.saveNextBtn.textContent = originalText;
      return;
    }

    const isLastQuestion = state.currentIndex === state.questions.length - 1;
    if (isLastQuestion) {
      ui.saveNextBtn.disabled = false;
      ui.saveNextBtn.textContent = originalText;
      addLog("LAST_QUESTION_SAVED", { questionId: currentQuestion.id });
      setExamNotice("Last question saved. Click Submit Exam to finish.", "info");
      return;
    }

    state.currentIndex += 1;
    const nextQuestion = state.questions[state.currentIndex];
    addLog("QUESTION_VISITED", { questionId: nextQuestion.id, via: "save_next" });
    ui.saveNextBtn.textContent = originalText;
    ui.saveNextBtn.disabled = false;
    renderQuestion();
  });

  ui.submitBtn.addEventListener("click", async () => {
    addLog("MANUAL_SUBMIT_TRIGGERED");
    await submitExam({ timedOut: false });
  });
}

async function bootstrap() {
  const response = await window.examApi.bootstrap();
  if (!response.ok) {
    ui.bootStatus.textContent = `Startup failed: ${response.error}`;
    return;
  }

  ui.bootStatus.textContent = `Connected. Questions loaded: ${response.questionCount}, duration: ${response.durationMinutes} minutes.`;
  setTimeout(() => showOnly(ui.loginSection), 700);
}

function setupLogin() {
  ui.loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearLoginError();

    const rollNumber = ui.rollNumber.value.trim();
    const accessCode = ui.accessCode.value.trim();

    if (rollNumber.length !== 10) {
      showLoginError("Roll number must be exactly 10 characters.");
      return;
    }

    const response = await window.examApi.login({ rollNumber, accessCode });
    if (!response.ok) {
      showLoginError(response.error);
      return;
    }

    state.rollNumber = response.rollNumber;
    addLog("LOGIN_SUCCESS", { rollNumber: state.rollNumber });
    showOnly(ui.instructionSection);
  });
}

function setupStartExam() {
  ui.startExamBtn.addEventListener("click", async () => {
    const response = await window.examApi.createAttempt({ rollNumber: state.rollNumber });
    if (!response.ok) {
      showLoginError(response.error);
      return;
    }

    state.attemptId = response.attemptId;
    state.durationSeconds = response.durationSeconds;
    state.remainingSeconds = response.durationSeconds;
    state.examStartedAt = response.examStartedAt;
    state.questions = response.questions;
    state.answers = {};
    state.logs = [];
    state.currentIndex = 0;
    state.submitted = false;

    addLog("EXAM_STARTED", {
      attemptId: state.attemptId,
      questionCount: state.questions.length
    });
    addLog("QUESTION_ORDER_SHUFFLED", {
      questionIds: state.questions.map((question) => question.id)
    });

    ui.timerText.classList.remove("hidden");
    const lockResponse = await window.examApi.setExamRunning(true);
    if (!lockResponse?.ok) {
      showLoginError("Unable to enter exam lock mode.");
      return;
    }
    showOnly(ui.examSection);
    setExamNotice("", "info");
    renderQuestion();
    startTimer();
    startStateSync();
    void syncAttemptState();
  });
}

window.addEventListener("blur", () => {
  if (state.attemptId && !state.submitted) {
    addLog("WINDOW_BLUR");
  }
});

document.addEventListener("visibilitychange", () => {
  if (state.attemptId && !state.submitted) {
    addLog(document.hidden ? "TAB_HIDDEN" : "TAB_VISIBLE");
  }
});

document.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

window.addEventListener("beforeunload", (event) => {
  if (state.attemptId && !state.submitted) {
    event.preventDefault();
    event.returnValue = "";
  }
});

setupLogin();
setupStartExam();
setupExamActions();
bootstrap();
