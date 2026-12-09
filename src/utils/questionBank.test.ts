import test from 'node:test';
import assert from 'node:assert/strict';
import type { Question, SubjectId } from '../types/exam.ts';
import { SUBJECTS } from '../data/questions.ts';
import { gradeExamSubmission } from './examLogic.ts';
import {
  applyQuestionDelete,
  applyQuestionEdit,
  buildMergedQuestionsForSubject,
  buildMergedSubjectsMeta,
  sanitizeDurationMinutes,
  type QuestionBankMutationState,
} from './questionBank.ts';

function makeQuestion(id: string, subject: SubjectId, number: number, answer: 'A' | 'B' | 'C' | 'D' = 'A'): Question {
  return {
    id,
    number,
    subject,
    topic: `Topik ${number}`,
    stem: `Pertanyaan ${id}`,
    options: [
      { key: 'A', text: 'Opsi A' },
      { key: 'B', text: 'Opsi B' },
      { key: 'C', text: 'Opsi C' },
      { key: 'D', text: 'Opsi D' },
    ],
    correctAnswer: answer,
    explanation: '',
  };
}

const SAMPLE_BUILTIN: Record<SubjectId, Question[]> = {
  matematika: [makeQuestion('mtk-1', 'matematika', 1, 'A'), makeQuestion('mtk-2', 'matematika', 2, 'B')],
  ipa: [makeQuestion('ipa-1', 'ipa', 1, 'C')],
  ips: [makeQuestion('ips-1', 'ips', 1, 'D'), makeQuestion('ips-2', 'ips', 2, 'A')],
};

test('applyQuestionEdit updates both built-in and custom questions and affects auto-grading', () => {
  const state: QuestionBankMutationState = {
    customQuestions: [
      {
        ...makeQuestion('custom_mtk_1', 'matematika', 3, 'A'),
        sourceType: 'manual',
      },
    ],
    editedBuiltinQuestions: {},
    deletedBuiltinIds: [],
  };

  const editBuiltin = applyQuestionEdit(SAMPLE_BUILTIN, state, 'mtk-1', {
    subject: 'matematika',
    topic: 'Bilangan Baru',
    stem: 'Pertanyaan mtk-1 yang disunting',
    optionA: '10',
    optionB: '20',
    optionC: '30',
    optionD: '40',
    correctAnswer: 'C',
    explanation: 'Kunci berubah ke C',
  });
  assert.equal(editBuiltin.ok, true);

  const editCustom = applyQuestionEdit(SAMPLE_BUILTIN, state, 'custom_mtk_1', {
    subject: 'matematika',
    topic: 'Aljabar Sunting',
    stem: 'Pertanyaan custom disunting',
    optionA: '1',
    optionB: '2',
    optionC: '3',
    optionD: '4',
    correctAnswer: 'D',
    explanation: '',
  });
  assert.equal(editCustom.ok, true);

  const merged = buildMergedQuestionsForSubject(SAMPLE_BUILTIN, state, 'matematika');
  assert.equal(merged.length, 3);
  assert.equal(merged[0].stem, 'Pertanyaan mtk-1 yang disunting');
  assert.equal(merged[0].correctAnswer, 'C');
  assert.equal(merged[2].stem, 'Pertanyaan custom disunting');
  assert.equal(merged[2].correctAnswer, 'D');

  const grade = gradeExamSubmission(merged, { 'mtk-1': 'C', 'mtk-2': 'B', custom_mtk_1: 'D' }, 75);
  assert.equal(grade.score, 100);
});

test('applyQuestionDelete deletes built-in and custom questions, renumbers, and guards last question', () => {
  const state: QuestionBankMutationState = {
    customQuestions: [
      {
        ...makeQuestion('custom_mtk_1', 'matematika', 3, 'A'),
        sourceType: 'pdf',
      },
    ],
    editedBuiltinQuestions: {},
    deletedBuiltinIds: [],
  };

  const delBuiltin = applyQuestionDelete(SAMPLE_BUILTIN, state, 'mtk-1');
  assert.equal(delBuiltin.ok, true);
  if (delBuiltin.ok) assert.equal(delBuiltin.isBuiltin, true);

  const mergedAfterFirst = buildMergedQuestionsForSubject(SAMPLE_BUILTIN, state, 'matematika');
  assert.deepEqual(
    mergedAfterFirst.map((q) => ({ id: q.id, number: q.number })),
    [
      { id: 'mtk-2', number: 1 },
      { id: 'custom_mtk_1', number: 2 },
    ]
  );

  const delCustom = applyQuestionDelete(SAMPLE_BUILTIN, state, 'custom_mtk_1');
  assert.equal(delCustom.ok, true);

  // Only 1 question ('mtk-2') remains -> deleting the last question must fail cleanly
  const delLast = applyQuestionDelete(SAMPLE_BUILTIN, state, 'mtk-2');
  assert.equal(delLast.ok, false);
  if (!delLast.ok) assert.equal(delLast.status, 400);
});

test('buildMergedSubjectsMeta applies custom durations and falls back for invalid bounds', () => {
  const emptyState: QuestionBankMutationState = {
    customQuestions: [],
    editedBuiltinQuestions: {},
    deletedBuiltinIds: [],
  };

  assert.equal(sanitizeDurationMinutes(90, 45), 90);
  assert.equal(sanitizeDurationMinutes(0, 45), 45);
  assert.equal(sanitizeDurationMinutes(301, 60), 60);
  assert.equal(sanitizeDurationMinutes(NaN, 60), 60);

  const merged = buildMergedSubjectsMeta(SUBJECTS, SAMPLE_BUILTIN, emptyState, {
    matematika: 90,
    ipa: 35,
    ips: 999,
  });

  const mtk = merged.find((s) => s.id === 'matematika')!;
  const ipa = merged.find((s) => s.id === 'ipa')!;
  const ips = merged.find((s) => s.id === 'ips')!;
  assert.equal(mtk.durationMinutes, 90);
  assert.equal(mtk.questionCount, 2);
  assert.equal(ipa.durationMinutes, 35);
  assert.equal(ipa.questionCount, 1);
  assert.equal(ips.durationMinutes, 60);
});

