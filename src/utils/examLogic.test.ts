import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDuration,
  gradeExamSubmission,
  isVirtualKeyboardVisible,
  mapTableRowsToStudents,
  parseCsvRoster,
  verifyStudentToken,
} from './examLogic.ts';
import { QUESTIONS } from '../data/questions.ts';
import type { StudentIdentity } from '../types/exam.ts';

const SAMPLE_ROSTER: StudentIdentity[] = [
  {
    nis: '2026001',
    name: 'Ahmad Fauzan',
    className: '8A',
    token: 'TKN-8A01',
    allowedSubject: 'semua',
  },
  {
    nis: '2026002',
    name: 'Siti Nurhaliza',
    className: '8B',
    token: 'IPA-8B02',
    allowedSubject: 'ipa',
  },
];

test('verifyStudentToken accepts matching NIS or full name with case-insensitive token', () => {
  const byNis = verifyStudentToken(SAMPLE_ROSTER, {
    identifier: '2026001',
    token: 'tkn-8a01',
    subject: 'matematika',
  });
  assert.equal(byNis.ok, true);
  assert.equal(byNis.student?.name, 'Ahmad Fauzan');

  const byName = verifyStudentToken(SAMPLE_ROSTER, {
    identifier: '  ahmad   fauzan ',
    token: 'TKN-8A01',
    subject: 'ips',
  });
  assert.equal(byName.ok, true);
  assert.equal(byName.student?.nis, '2026001');
});

test('verifyStudentToken rejects wrong token, unknown identity, and restricted subject', () => {
  const wrongToken = verifyStudentToken(SAMPLE_ROSTER, {
    identifier: '2026001',
    token: 'SALAH-123',
    subject: 'matematika',
  });
  assert.equal(wrongToken.ok, false);

  const unknownStudent = verifyStudentToken(SAMPLE_ROSTER, {
    identifier: '9999999',
    token: 'TKN-8A01',
    subject: 'matematika',
  });
  assert.equal(unknownStudent.ok, false);

  const wrongSubject = verifyStudentToken(SAMPLE_ROSTER, {
    identifier: '2026002',
    token: 'IPA-8B02',
    subject: 'ips',
  });
  assert.equal(wrongSubject.ok, false);

  const emptyInput = verifyStudentToken(SAMPLE_ROSTER, {
    identifier: '',
    token: '',
    subject: 'ipa',
  });
  assert.equal(emptyInput.ok, false);
});

test('verifyStudentToken authenticates student using token alone and resolves identity', () => {
  const tokenOnly = verifyStudentToken(SAMPLE_ROSTER, {
    token: '  tkn-8a01 ',
    subject: 'matematika',
  });
  assert.equal(tokenOnly.ok, true);
  assert.equal(tokenOnly.student?.nis, '2026001');
  assert.equal(tokenOnly.student?.name, 'Ahmad Fauzan');

  const restrictedTokenOnly = verifyStudentToken(SAMPLE_ROSTER, {
    token: 'IPA-8B02',
    subject: 'ips',
  });
  assert.equal(restrictedTokenOnly.ok, false);

  const unknownTokenOnly = verifyStudentToken(SAMPLE_ROSTER, {
    token: 'TIDAK-ADA',
    subject: 'ipa',
  });
  assert.equal(unknownTokenOnly.ok, false);
});

test('gradeExamSubmission computes accurate score, counts, and pass/fail predicate', () => {
  const mtkQuestions = QUESTIONS.matematika;
  const allCorrect: Record<string, 'A' | 'B' | 'C' | 'D'> = {};
  for (const q of mtkQuestions) {
    allCorrect[q.id] = q.correctAnswer;
  }

  const perfect = gradeExamSubmission(mtkQuestions, allCorrect, 75);
  assert.equal(perfect.score, 100);
  assert.equal(perfect.correctCount, 21);
  assert.equal(perfect.wrongCount, 0);
  assert.equal(perfect.unansweredCount, 0);
  assert.equal(perfect.passed, true);
  assert.equal(perfect.predicate, 'Sangat Baik');

  const partialAnswers: Record<string, 'A' | 'B' | 'C' | 'D'> = {
    'mtk-1': mtkQuestions[0].correctAnswer,
    'mtk-2': mtkQuestions[1].correctAnswer === 'A' ? 'B' : 'A',
  };
  const partial = gradeExamSubmission(mtkQuestions, partialAnswers, 75);
  assert.equal(partial.correctCount, 1);
  assert.equal(partial.wrongCount, 1);
  assert.equal(partial.unansweredCount, 19);
  assert.equal(partial.passed, false);
  assert.equal(partial.predicate, 'Perlu Bimbingan');
});

test('parseCsvRoster parses semicolon or comma CSV files cleanly', () => {
  const csv = [
    'NIS;Nama Lengkap;Kelas;Token;Mata Pelajaran',
    '2026010;Budi Santoso;9A;MTK-9A10;Matematika',
    '2026011;Dewi Lestari;9B;ALL-9B11;Semua',
  ].join('\n');

  const parsed = parseCsvRoster(csv);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.students.length, 2);
  assert.equal(parsed.students[0].nis, '2026010');
  assert.equal(parsed.students[0].allowedSubject, 'matematika');
  assert.equal(parsed.students[1].token, 'ALL-9B11');
  assert.equal(parsed.students[1].allowedSubject, 'semua');
});

test('formatDuration formats seconds into MM:SS and HH:MM:SS', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(3661), '01:01:01');
});

test('mapTableRowsToStudents maps Google Sheets 2D arrays to StudentIdentity records', () => {
  const rows = [
    ['NIS', 'Nama Lengkap', 'Kelas', 'Token', 'Mata Pelajaran'],
    ['2026101', 'Rina Kartika', '8A', 'uji-8a101', 'Matematika'],
    ['2026102', 'Bagus Setiawan', '8B', 'UJI-8B102', 'Semua'],
    ['', '', '', '', ''],
    ['2026103', 'Tanpa Token', '8C', '', 'IPA'],
  ];

  const mapped = mapTableRowsToStudents(rows);
  assert.equal(mapped.students.length, 2);
  assert.equal(mapped.errors.length, 1);
  assert.equal(mapped.students[0].nis, '2026101');
  assert.equal(mapped.students[0].token, 'UJI-8A101');
  assert.equal(mapped.students[0].allowedSubject, 'matematika');
  assert.equal(mapped.students[1].allowedSubject, 'semua');
});

test('isVirtualKeyboardVisible detects significant mobile/tablet soft-keyboard shrink and ignores small browser bars', () => {
  assert.equal(isVirtualKeyboardVisible(844, 844), false);
  assert.equal(isVirtualKeyboardVisible(780, 844), false);
  assert.equal(isVirtualKeyboardVisible(500, 844), true);
  assert.equal(isVirtualKeyboardVisible(420, 740), true);
  assert.equal(isVirtualKeyboardVisible(0, 844), false);
});

