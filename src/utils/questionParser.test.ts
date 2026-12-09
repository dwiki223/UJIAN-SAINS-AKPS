import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMultipleChoiceQuestionsFromText } from './questionParser';

test('parseMultipleChoiceQuestionsFromText parses inline options and Kunci line', () => {
  const sample = `
1. Hasil dari 24 : (-4) + 10 adalah...
A. 4  B. 6  C. -4  D. -16
Kunci: A
Pembahasan: 24 : (-4) = -6, lalu -6 + 10 = 4.

2. Berapa keliling persegi dengan sisi 9 cm?
A. 18 cm
B. 27 cm
C. 36 cm
D. 81 cm
Jawaban: C
`;

  const parsed = parseMultipleChoiceQuestionsFromText(sample, 'matematika', 'word', 'Bilangan');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].stem, 'Hasil dari 24 : (-4) + 10 adalah...');
  assert.equal(parsed[0].optionA, '4');
  assert.equal(parsed[0].optionB, '6');
  assert.equal(parsed[0].optionC, '-4');
  assert.equal(parsed[0].optionD, '-16');
  assert.equal(parsed[0].correctAnswer, 'A');
  assert.equal(parsed[0].hasExplicitKey, true);
  assert.match(parsed[0].explanation, /24 : \(-4\)/);

  assert.equal(parsed[1].optionC, '36 cm');
  assert.equal(parsed[1].correctAnswer, 'C');
  assert.equal(parsed[1].hasExplicitKey, true);
});

test('parseMultipleChoiceQuestionsFromText matches trailing Kunci Jawaban section', () => {
  const sample = `
1. Organel sel yang berfungsi menghasilkan energi adalah...
A. Ribosom
B. Mitokondria
C. Lisosom
D. Badan Golgi

2. Proses perubahan wujud dari gas menjadi cair disebut...
A. Mengembun
B. Menyublim
C. Menguap
D. Membeku

Kunci Jawaban
1. B
2. A
`;

  const parsed = parseMultipleChoiceQuestionsFromText(sample, 'ipa', 'pdf', 'Biologi');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].correctAnswer, 'B');
  assert.equal(parsed[0].hasExplicitKey, true);
  assert.equal(parsed[1].correctAnswer, 'A');
  assert.equal(parsed[1].hasExplicitKey, true);
});
