function fisherYatesShuffle(input) {
  const arr = [...input];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function loadQuestionBankFromDb(rawQuestions) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error("No active questions found in MongoDB.");
  }

  return rawQuestions.map((question, index) => {
    const questionId = String(question?.id || question?._id || `q-${index + 1}`);
    const questionText = String(question?.question || "").trim();

    if (!questionText) {
      throw new Error(`Invalid question text for question id ${questionId}`);
    }

    const rawOptions = Array.isArray(question?.options) ? question.options : [];
    if (rawOptions.length < 2) {
      throw new Error(`Invalid question options for question id ${questionId}`);
    }

    const normalizedOptions = rawOptions.map((option, optionIndex) => ({
      id: String(option?.id || `${questionId}-opt-${optionIndex + 1}`),
      text: String(option?.text || "").trim(),
      isCorrect: Boolean(option?.isCorrect)
    }));

    const hasEmptyOption = normalizedOptions.some((option) => !option.text);
    if (hasEmptyOption) {
      throw new Error(`Empty option text found for question id ${questionId}`);
    }

    const correctOption = normalizedOptions.find((option) => option.isCorrect);
    if (!correctOption) {
      throw new Error(`No correct option set for question id ${questionId}`);
    }

    return {
      id: questionId,
      question: questionText,
      image: question?.image || null,
      options: normalizedOptions,
      correctOptionId: correctOption.id
    };
  });
}

function buildShuffledExam(questions) {
  const shuffledQuestions = fisherYatesShuffle(questions).map((question) => ({
    ...question,
    options: fisherYatesShuffle(question.options)
  }));

  const payloadQuestions = shuffledQuestions.map((question) => ({
    id: question.id,
    question: question.question,
    image: question.image || null,
    options: question.options.map((option) => ({
      id: option.id,
      text: option.text
    }))
  }));

  const answerKey = Object.fromEntries(
    shuffledQuestions.map((question) => [question.id, question.correctOptionId])
  );

  return {
    payloadQuestions,
    answerKey
  };
}

function evaluateAnswers({ answerKey, answers }) {
  const questionIds = Object.keys(answerKey);
  const evaluatedAnswers = [];

  let correct = 0;
  let wrong = 0;
  let unanswered = 0;

  for (const questionId of questionIds) {
    const selectedOptionId = answers[questionId] || null;
    const correctOptionId = answerKey[questionId];
    const isAnswered = Boolean(selectedOptionId);
    const isCorrect = isAnswered && selectedOptionId === correctOptionId;

    if (!isAnswered) {
      unanswered += 1;
    } else if (isCorrect) {
      correct += 1;
    } else {
      wrong += 1;
    }

    evaluatedAnswers.push({
      questionId,
      selectedOptionId,
      correctOptionId,
      isCorrect
    });
  }

  const totalQuestions = questionIds.length;
  const answered = totalQuestions - unanswered;
  const score = correct;
  const percentage = totalQuestions > 0 ? Number(((score / totalQuestions) * 100).toFixed(2)) : 0;

  return {
    evaluatedAnswers,
    summary: {
      totalQuestions,
      answered,
      unanswered,
      correct,
      wrong,
      score,
      percentage
    }
  };
}

module.exports = {
  loadQuestionBankFromDb,
  buildShuffledExam,
  evaluateAnswers
};
