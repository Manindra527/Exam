const mongoose = require("mongoose");
const CONNECT_TIMEOUT_MS = Number(process.env.MONGO_CONNECT_TIMEOUT_MS || "8000");
const WRITE_TIMEOUT_MS = Number(process.env.MONGO_WRITE_TIMEOUT_MS || "8000");

mongoose.set("bufferCommands", false);

const answerSchema = new mongoose.Schema(
  {
    questionId: { type: String, required: true },
    selectedOptionId: { type: String, default: null },
    correctOptionId: { type: String, required: true },
    isCorrect: { type: Boolean, required: true }
  },
  { _id: false }
);

const logSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    event: { type: String, required: true },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  { _id: false }
);

const attemptSchema = new mongoose.Schema(
  {
    attemptId: { type: String, required: true, unique: true, index: true },
    rollNumber: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ["submitted", "auto_submitted"],
      required: true
    },
    examStartedAt: { type: Date, required: true },
    examSubmittedAt: { type: Date, required: true },
    durationSeconds: { type: Number, required: true },
    timeTakenSeconds: { type: Number, required: true },
    summary: {
      totalQuestions: { type: Number, required: true },
      answered: { type: Number, required: true },
      unanswered: { type: Number, required: true },
      correct: { type: Number, required: true },
      wrong: { type: Number, required: true },
      score: { type: Number, required: true },
      percentage: { type: Number, required: true }
    },
    answers: { type: [answerSchema], default: [] },
    logs: { type: [logSchema], default: [] }
  },
  { timestamps: true }
);

const progressSchema = new mongoose.Schema(
  {
    attemptId: { type: String, required: true, unique: true, index: true },
    rollNumber: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ["in_progress", "submitted", "auto_submitted"],
      default: "in_progress"
    },
    examStartedAt: { type: Date, required: true },
    durationSeconds: { type: Number, required: true },
    latestAnswers: { type: mongoose.Schema.Types.Mixed, default: {} },
    logs: { type: [logSchema], default: [] },
    lastQuestionId: { type: String, default: null },
    lastSavedAt: { type: Date, required: true },
    saveCount: { type: Number, default: 0 }
  },
  { timestamps: true }
);

const questionOptionSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    text: { type: String, required: true },
    isCorrect: { type: Boolean, required: true }
  },
  { _id: false }
);

const questionSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, index: true },
    question: { type: String, required: true },
    image: { type: String, default: null },
    options: { type: [questionOptionSchema], default: [] },
    isActive: { type: Boolean, default: true }
  },
  {
    strict: false,
    collection: "questions"
  }
);

let connected = false;
let AttemptModel;
let AttemptProgressModel;
let QuestionModel;

function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

async function connectToDatabase({ mongoUri, dbName }) {
  if (connected) {
    return;
  }

  await mongoose.connect(mongoUri, {
    dbName,
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    socketTimeoutMS: WRITE_TIMEOUT_MS
  });

  AttemptModel = mongoose.models.Attempt || mongoose.model("Attempt", attemptSchema);
  AttemptProgressModel =
    mongoose.models.AttemptProgress || mongoose.model("AttemptProgress", progressSchema);
  QuestionModel = mongoose.models.Question || mongoose.model("Question", questionSchema);
  connected = true;
}

async function loadActiveQuestions() {
  if (!connected || !QuestionModel) {
    throw new Error("Database is not connected.");
  }

  const docs = await withTimeout(
    QuestionModel.find({ isActive: true }).sort({ createdAt: 1, _id: 1 }).lean(),
    CONNECT_TIMEOUT_MS,
    "MongoDB questions read timed out."
  );

  return Array.isArray(docs) ? docs : [];
}

async function saveAttemptResult(result) {
  if (!connected || !AttemptModel) {
    throw new Error("Database is not connected.");
  }

  const doc = new AttemptModel(result);
  await withTimeout(doc.save(), WRITE_TIMEOUT_MS, "MongoDB save timed out.");
  return doc.toObject();
}

async function upsertAttemptProgress(progress) {
  if (!connected || !AttemptProgressModel) {
    throw new Error("Database is not connected.");
  }

  const result = await withTimeout(
    AttemptProgressModel.findOneAndUpdate(
      { attemptId: progress.attemptId },
      { $set: progress, $inc: { saveCount: 1 } },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true
      }
    ),
    WRITE_TIMEOUT_MS,
    "MongoDB progress save timed out."
  );

  return result?.toObject();
}

module.exports = {
  connectToDatabase,
  loadActiveQuestions,
  saveAttemptResult,
  upsertAttemptProgress
};
