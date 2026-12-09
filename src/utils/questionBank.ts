import type { OptionKey, Question, SubjectId, SubjectMeta } from '../types/exam.ts';

export interface QuestionBankMutationState {
  customQuestions: Question[];
  editedBuiltinQuestions: Record<string, Question>;
  deletedBuiltinIds: string[];
}

export interface QuestionPatchPayload {
  subject: SubjectId;
  topic: string;
  stem: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: OptionKey;
  explanation: string;
}

export function buildMergedQuestionsForSubject(
  builtinBySubject: Record<SubjectId, Question[]>,
  state: QuestionBankMutationState,
  subject: SubjectId
): Question[] {
  const deletedSet = new Set(state.deletedBuiltinIds);
  const builtinIdsForAllSubjects = new Set<string>();
  for (const list of Object.values(builtinBySubject)) {
    for (const q of list) {
      builtinIdsForAllSubjects.add(q.id);
    }
  }

  const activeBuiltins: Question[] = [];
  for (const q of builtinBySubject[subject]) {
    if (deletedSet.has(q.id)) continue;
    const edited = state.editedBuiltinQuestions[q.id];
    if (edited) {
      if (edited.subject === subject) {
        activeBuiltins.push({
          ...edited,
          sourceType: 'builtin',
        });
      }
      continue;
    }
    activeBuiltins.push({
      ...q,
      sourceType: 'builtin',
    });
  }

  // Also include built-in questions moved into this subject via edit
  for (const [id, edited] of Object.entries(state.editedBuiltinQuestions)) {
    if (deletedSet.has(id)) continue;
    if (!builtinIdsForAllSubjects.has(id)) continue;
    const originallyHere = builtinBySubject[subject].some((q) => q.id === id);
    if (!originallyHere && edited.subject === subject) {
      activeBuiltins.push({
        ...edited,
        sourceType: 'builtin',
      });
    }
  }

  const custom = state.customQuestions
    .filter((q) => q.subject === subject)
    .map((q) => ({
      ...q,
      sourceType: q.sourceType && q.sourceType !== 'builtin' ? q.sourceType : ('manual' as const),
    }));

  return [...activeBuiltins, ...custom].map((q, index) => ({
    ...q,
    number: index + 1,
  }));
}

export function sanitizeDurationMinutes(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < 1 || rounded > 300) return fallback;
  return rounded;
}

export function buildMergedSubjectsMeta(
  baseSubjects: SubjectMeta[],
  builtinBySubject: Record<SubjectId, Question[]>,
  state: QuestionBankMutationState,
  subjectDurations?: Partial<Record<SubjectId, number>>
): SubjectMeta[] {
  return baseSubjects.map((meta) => ({
    ...meta,
    durationMinutes: sanitizeDurationMinutes(subjectDurations?.[meta.id], meta.durationMinutes),
    questionCount: buildMergedQuestionsForSubject(builtinBySubject, state, meta.id).length,
  }));
}

export function applyQuestionEdit(
  builtinBySubject: Record<SubjectId, Question[]>,
  state: QuestionBankMutationState,
  questionId: string,
  patch: QuestionPatchPayload
): { ok: true; updated: Question; isBuiltin: boolean } | { ok: false; error: string } {
  const customIdx = state.customQuestions.findIndex((q) => q.id === questionId);
  const options = [
    { key: 'A' as const, text: patch.optionA },
    { key: 'B' as const, text: patch.optionB },
    { key: 'C' as const, text: patch.optionC },
    { key: 'D' as const, text: patch.optionD },
  ];

  if (customIdx >= 0) {
    const prev = state.customQuestions[customIdx];
    const updated: Question = {
      ...prev,
      subject: patch.subject,
      topic: patch.topic,
      stem: patch.stem,
      options,
      correctAnswer: patch.correctAnswer,
      explanation: patch.explanation,
      sourceType: prev.sourceType && prev.sourceType !== 'builtin' ? prev.sourceType : 'manual',
    };
    state.customQuestions[customIdx] = updated;
    return { ok: true, updated, isBuiltin: false };
  }

  let builtinOriginal: Question | undefined;
  for (const list of Object.values(builtinBySubject)) {
    const found = list.find((q) => q.id === questionId);
    if (found) {
      builtinOriginal = found;
      break;
    }
  }

  if (!builtinOriginal) {
    return { ok: false, error: 'Soal tidak ditemukan di bank soal.' };
  }

  const updated: Question = {
    ...builtinOriginal,
    subject: patch.subject,
    topic: patch.topic,
    stem: patch.stem,
    options,
    correctAnswer: patch.correctAnswer,
    explanation: patch.explanation,
    sourceType: 'builtin',
  };

  state.editedBuiltinQuestions[questionId] = updated;
  state.deletedBuiltinIds = state.deletedBuiltinIds.filter((id) => id !== questionId);
  return { ok: true, updated, isBuiltin: true };
}

export function applyQuestionDelete(
  builtinBySubject: Record<SubjectId, Question[]>,
  state: QuestionBankMutationState,
  questionId: string
):
  | { ok: true; isBuiltin: boolean; deletedQuestion: Question }
  | { ok: false; status: number; error: string } {
  // Determine which subject currently holds this question
  let targetSubject: SubjectId | null = null;
  let targetQuestion: Question | null = null;

  for (const subject of ['matematika', 'ipa', 'ips'] as const) {
    const merged = buildMergedQuestionsForSubject(builtinBySubject, state, subject);
    const found = merged.find((q) => q.id === questionId);
    if (found) {
      targetSubject = subject;
      targetQuestion = found;
      if (merged.length <= 1) {
        return {
          ok: false,
          status: 400,
          error: 'Minimal harus tersisa 1 soal pada setiap mata pelajaran.',
        };
      }
      break;
    }
  }

  if (!targetSubject || !targetQuestion) {
    return { ok: false, status: 404, error: 'Soal tidak ditemukan atau sudah dihapus.' };
  }

  const customBefore = state.customQuestions.length;
  state.customQuestions = state.customQuestions.filter((q) => q.id !== questionId);
  if (state.customQuestions.length < customBefore) {
    return { ok: true, isBuiltin: false, deletedQuestion: targetQuestion };
  }

  delete state.editedBuiltinQuestions[questionId];
  if (!state.deletedBuiltinIds.includes(questionId)) {
    state.deletedBuiltinIds.push(questionId);
  }
  return { ok: true, isBuiltin: true, deletedQuestion: targetQuestion };
}
