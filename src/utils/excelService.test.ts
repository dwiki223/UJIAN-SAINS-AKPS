import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateResultsReportBuffer,
  generateRosterTemplateBuffer,
  parseRosterFile,
} from './excelService.ts';
import type { ExamSubmission, StudentIdentity } from '../types/exam.ts';

test('generateRosterTemplateBuffer and parseRosterFile roundtrip Excel roster', async () => {
  const sample: StudentIdentity[] = [
    {
      nis: '2026101',
      name: 'Farhan Ramadhan',
      className: '8C',
      token: 'UJI-8C101',
      allowedSubject: 'ipa',
    },
    {
      nis: '2026102',
      name: 'Salsa Bila',
      className: '9A',
      token: 'UJI-9A102',
      allowedSubject: 'semua',
    },
  ];

  const buffer = await generateRosterTemplateBuffer(sample);
  assert.equal(buffer.subarray(0, 2).toString('utf8'), 'PK');

  const parsed = await parseRosterFile(buffer, 'roster.xlsx');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.students.length, 2);
  assert.equal(parsed.students[0].nis, '2026101');
  assert.equal(parsed.students[0].token, 'UJI-8C101');
  assert.equal(parsed.students[0].allowedSubject, 'ipa');
  assert.equal(parsed.students[1].allowedSubject, 'semua');
});

test('generateResultsReportBuffer creates valid multi-sheet xlsx report', async () => {
  const subs: ExamSubmission[] = [
    {
      id: 'sub-1',
      nis: '2026101',
      studentName: 'Farhan Ramadhan',
      className: '8C',
      token: 'UJI-8C101',
      subject: 'matematika',
      subjectName: 'Matematika',
      score: 90.5,
      correctCount: 19,
      wrongCount: 2,
      unansweredCount: 0,
      totalQuestions: 21,
      passed: true,
      predicate: 'Sangat Baik',
      durationSeconds: 740,
      violationCount: 1,
      violations: [
        {
          id: 'v-1',
          type: 'tab_switch',
          label: 'Perpindahan tab terdeteksi',
          timestamp: new Date().toISOString(),
        },
      ],
      autoSubmittedByLock: false,
      submittedAt: new Date().toISOString(),
      answers: { 'mtk-1': 'B' },
      review: [
        {
          questionId: 'mtk-1',
          number: 1,
          stem: 'Contoh soal',
          options: [{ key: 'B', text: '8°C' }],
          studentAnswer: 'B',
          correctAnswer: 'B',
          isCorrect: true,
        },
      ],
    },
  ];

  const reportBuffer = await generateResultsReportBuffer(subs);
  assert.equal(reportBuffer.subarray(0, 2).toString('utf8'), 'PK');
  assert.ok(reportBuffer.byteLength > 2000);
});
