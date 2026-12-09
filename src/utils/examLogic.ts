import type {
  ExamReviewItem,
  OptionKey,
  Question,
  StudentIdentity,
  SubjectId,
} from '../types/exam.ts';

export function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeToken(value: string): string {
  return value.trim().toUpperCase();
}

export function normalizeAllowedSubject(raw?: string): SubjectId | 'semua' {
  const cleaned = normalizeText(raw ?? '');
  if (!cleaned || cleaned === 'semua' || cleaned === 'all') return 'semua';
  if (cleaned === 'matematika' || cleaned === 'mtk' || cleaned === 'math') return 'matematika';
  if (cleaned === 'ipa' || cleaned.includes('pengetahuan alam')) return 'ipa';
  if (cleaned === 'ips' || cleaned.includes('pengetahuan sosial')) return 'ips';
  return 'semua';
}

export interface VerifyStudentResult {
  ok: boolean;
  student?: StudentIdentity;
  reason?: string;
}

export function verifyStudentToken(
  roster: StudentIdentity[],
  input: { identifier?: string; token: string; subject: SubjectId }
): VerifyStudentResult {
  const identifierNorm = normalizeText(input.identifier || '');
  const tokenNorm = normalizeToken(input.token || '');

  if (!tokenNorm) {
    return {
      ok: false,
      reason: 'Token ujian wajib diisi.',
    };
  }

  let matchedStudent: StudentIdentity | undefined;

  if (identifierNorm) {
    matchedStudent = roster.find(
      (s) =>
        normalizeText(s.nis) === identifierNorm ||
        normalizeText(s.name) === identifierNorm
    );

    if (!matchedStudent) {
      return {
        ok: false,
        reason: 'Identitas siswa tidak ditemukan pada daftar peserta (Excel/Sheets).',
      };
    }

    if (normalizeToken(matchedStudent.token) !== tokenNorm) {
      return {
        ok: false,
        reason: 'Token tidak sesuai dengan identitas siswa tersebut.',
      };
    }
  } else {
    const tokenMatches = roster.filter((s) => normalizeToken(s.token) === tokenNorm);
    if (tokenMatches.length === 0) {
      return {
        ok: false,
        reason: 'Token ujian tidak ditemukan pada daftar peserta (Excel/Sheets).',
      };
    }

    matchedStudent =
      tokenMatches.find(
        (s) => !s.allowedSubject || s.allowedSubject === 'semua' || s.allowedSubject === input.subject
      ) || tokenMatches[0];
  }

  if (
    matchedStudent.allowedSubject &&
    matchedStudent.allowedSubject !== 'semua' &&
    matchedStudent.allowedSubject !== input.subject
  ) {
    return {
      ok: false,
      reason: `Token ini hanya diizinkan untuk mata pelajaran ${matchedStudent.allowedSubject.toUpperCase()}.`,
    };
  }

  return {
    ok: true,
    student: matchedStudent,
  };
}

export interface GradingResult {
  score: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  totalQuestions: number;
  passed: boolean;
  predicate: string;
  review: ExamReviewItem[];
}

export function gradeExamSubmission(
  questions: Question[],
  answers: Record<string, OptionKey | string | undefined>,
  passingScore = 75
): GradingResult {
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;

  const review: ExamReviewItem[] = questions.map((q) => {
    const rawAns = answers[q.id];
    const studentAnswer =
      rawAns === 'A' || rawAns === 'B' || rawAns === 'C' || rawAns === 'D'
        ? rawAns
        : null;

    let isCorrect = false;
    if (!studentAnswer) {
      unansweredCount += 1;
    } else if (studentAnswer === q.correctAnswer) {
      correctCount += 1;
      isCorrect = true;
    } else {
      wrongCount += 1;
    }

    return {
      questionId: q.id,
      number: q.number,
      stem: q.stem,
      options: q.options,
      studentAnswer,
      correctAnswer: q.correctAnswer,
      isCorrect,
      explanation: q.explanation,
    };
  });

  const totalQuestions = questions.length;
  const rawScore = totalQuestions > 0 ? (correctCount / totalQuestions) * 100 : 0;
  const score = Math.round(rawScore * 10) / 10;
  const passed = score >= passingScore;

  let predicate = 'Perlu Bimbingan';
  if (score >= 90) {
    predicate = 'Sangat Baik';
  } else if (score >= passingScore) {
    predicate = 'Baik';
  } else if (score >= 60) {
    predicate = 'Cukup';
  }

  return {
    score,
    correctCount,
    wrongCount,
    unansweredCount,
    totalQuestions,
    passed,
    predicate,
    review,
  };
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function mapHeaderColumns(headers: string[]) {
  const norm = headers.map((h) => normalizeText(h));
  const findCol = (candidates: string[]) =>
    norm.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));

  return {
    nisIdx: findCol(['nis', 'nisn', 'no peserta', 'nomor peserta', 'id siswa']),
    nameIdx: findCol(['nama', 'name', 'peserta', 'siswa']),
    classIdx: findCol(['kelas', 'class', 'rombel']),
    tokenIdx: findCol(['token', 'kode', 'pin', 'password']),
    subjectIdx: findCol(['mapel', 'mata pelajaran', 'subject']),
  };
}

export function parseCsvRoster(csvText: string): {
  students: StudentIdentity[];
  errors: string[];
} {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return {
      students: [],
      errors: ['File CSV harus memiliki baris header dan minimal 1 baris data siswa.'],
    };
  }

  const headerLine = lines[0];
  const commaCount = (headerLine.match(/,/g) || []).length;
  const semiCount = (headerLine.match(/;/g) || []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';

  const headers = splitCsvLine(headerLine, delimiter);
  const { nisIdx, nameIdx, classIdx, tokenIdx, subjectIdx } = mapHeaderColumns(headers);

  if (nameIdx === -1 || tokenIdx === -1) {
    return {
      students: [],
      errors: ['Kolom wajib "Nama" dan "Token" tidak ditemukan pada header CSV.'],
    };
  }

  const students: StudentIdentity[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i], delimiter);
    const name = (cols[nameIdx] || '').trim();
    const token = normalizeToken(cols[tokenIdx] || '');
    const nis = nisIdx !== -1 ? (cols[nisIdx] || '').trim() : `SISWA-${i}`;
    const className = classIdx !== -1 ? (cols[classIdx] || '').trim() || '-' : '-';
    const allowedSubject =
      subjectIdx !== -1 ? normalizeAllowedSubject(cols[subjectIdx]) : 'semua';

    if (!name || !token) {
      errors.push(`Baris ${i + 1} dilewati karena Nama atau Token kosong.`);
      continue;
    }

    students.push({
      nis: nis || `SISWA-${i}`,
      name,
      className,
      token,
      allowedSubject,
    });
  }

  return { students, errors };
}

export function mapTableRowsToStudents(rows: string[][]): {
  students: StudentIdentity[];
  errors: string[];
} {
  const nonEmptyRows = rows.filter((row) => row.some((cell) => String(cell ?? '').trim().length > 0));
  if (nonEmptyRows.length < 2) {
    return {
      students: [],
      errors: ['Spreadsheet harus memiliki baris header dan minimal 1 baris data identitas siswa.'],
    };
  }

  const headers = nonEmptyRows[0].map((cell) => String(cell ?? '').trim());
  const { nisIdx, nameIdx, classIdx, tokenIdx, subjectIdx } = mapHeaderColumns(headers);

  if (nameIdx === -1 || tokenIdx === -1) {
    return {
      students: [],
      errors: ['Kolom wajib "Nama" dan "Token" tidak ditemukan pada baris header.'],
    };
  }

  const students: StudentIdentity[] = [];
  const errors: string[] = [];

  for (let i = 1; i < nonEmptyRows.length; i += 1) {
    const cols = nonEmptyRows[i];
    const name = String(cols[nameIdx] ?? '').trim();
    const token = normalizeToken(String(cols[tokenIdx] ?? ''));
    const nis = nisIdx !== -1 ? String(cols[nisIdx] ?? '').trim() : `SISWA-${i}`;
    const className = classIdx !== -1 ? String(cols[classIdx] ?? '').trim() || '-' : '-';
    const allowedSubject =
      subjectIdx !== -1 ? normalizeAllowedSubject(String(cols[subjectIdx] ?? '')) : 'semua';

    if (!name || !token) {
      errors.push(`Baris ${i + 1} dilewati karena Nama atau Token kosong.`);
      continue;
    }

    students.push({
      nis: nis || `SISWA-${i}`,
      name,
      className,
      token,
      allowedSubject,
    });
  }

  return { students, errors };
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function isVirtualKeyboardVisible(
  currentViewportHeight: number,
  baselineViewportHeight: number
): boolean {
  if (
    !Number.isFinite(currentViewportHeight) ||
    !Number.isFinite(baselineViewportHeight) ||
    baselineViewportHeight <= 0 ||
    currentViewportHeight <= 0
  ) {
    return false;
  }
  const shrinkRatio = currentViewportHeight / baselineViewportHeight;
  const deltaPx = baselineViewportHeight - currentViewportHeight;
  return shrinkRatio < 0.78 && deltaPx >= 120;
}
