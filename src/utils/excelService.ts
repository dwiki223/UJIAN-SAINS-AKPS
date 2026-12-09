import ExcelJS from 'exceljs';
import type { ExamSubmission, StudentIdentity } from '../types/exam.ts';
import {
  formatDuration,
  mapHeaderColumns,
  normalizeAllowedSubject,
  normalizeToken,
  parseCsvRoster,
} from './examLogic.ts';

function extractCellString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim();
    if ('result' in value && value.result !== undefined) return String(value.result).trim();
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim();
    }
  }
  return String(value).trim();
}

export async function parseRosterFile(
  buffer: Buffer,
  filename: string
): Promise<{ students: StudentIdentity[]; errors: string[] }> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) {
    return parseCsvRoster(buffer.toString('utf8'));
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    return { students: [], errors: ['File Excel tidak memiliki lembar kerja (worksheet).'] };
  }

  const rows: string[][] = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    const stringValues = values.map((cell) => extractCellString(cell as ExcelJS.CellValue));
    if (stringValues.some((v) => v.length > 0)) {
      rows.push(stringValues);
    }
  });

  if (rows.length < 2) {
    return {
      students: [],
      errors: ['File Excel harus berisi baris header dan minimal 1 baris data identitas siswa.'],
    };
  }

  const { nisIdx, nameIdx, classIdx, tokenIdx, subjectIdx } = mapHeaderColumns(rows[0]);
  if (nameIdx === -1 || tokenIdx === -1) {
    return {
      students: [],
      errors: [
        'Header kolom wajib "Nama" dan "Token" tidak ditemukan. Gunakan template Excel yang tersedia.',
      ],
    };
  }

  const students: StudentIdentity[] = [];
  const errors: string[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const cols = rows[i];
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

export async function generateRosterTemplateBuffer(
  students: StudentIdentity[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'UjianPintar SMP';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Identitas & Token Siswa');
  sheet.columns = [
    { header: 'NIS', key: 'nis', width: 16 },
    { header: 'Nama Lengkap', key: 'name', width: 30 },
    { header: 'Kelas', key: 'className', width: 12 },
    { header: 'Token', key: 'token', width: 18 },
    { header: 'Mata Pelajaran', key: 'allowedSubject', width: 20 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E3A8A' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 26;

  for (const s of students) {
    sheet.addRow({
      nis: s.nis,
      name: s.name,
      className: s.className,
      token: s.token,
      allowedSubject:
        !s.allowedSubject || s.allowedSubject === 'semua'
          ? 'Semua'
          : s.allowedSubject.toUpperCase(),
    });
  }

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) {
      row.height = 22;
      row.alignment = { vertical: 'middle' };
    }
    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export async function generateResultsReportBuffer(
  submissions: ExamSubmission[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'UjianPintar SMP';
  workbook.created = new Date();

  const summarySheet = workbook.addWorksheet('Rekap Nilai Ujian');
  summarySheet.mergeCells('A1:N1');
  const titleCell = summarySheet.getCell('A1');
  titleCell.value = 'LAPORAN HASIL UJIAN ONLINE — PENILAIAN OTOMATIS';
  titleCell.font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  summarySheet.getRow(1).height = 28;

  summarySheet.mergeCells('A2:N2');
  const subtitleCell = summarySheet.getCell('A2');
  subtitleCell.value = `Diekspor pada: ${new Date().toLocaleString('id-ID')} · Total Peserta Selesai: ${submissions.length}`;
  subtitleCell.font = { size: 10, color: { argb: 'FF475569' } };
  summarySheet.getRow(2).height = 20;

  const headers = [
    'No',
    'NIS',
    'Nama Siswa',
    'Kelas',
    'Token',
    'Mata Pelajaran',
    'Benar',
    'Salah',
    'Kosong',
    'Total Soal',
    'Nilai Akhir',
    'Predikat',
    'Status KKM (75)',
    'Pelanggaran Layar',
    'Durasi',
    'Waktu Kumpul',
  ];

  const headerRow = summarySheet.getRow(4);
  headerRow.values = headers;
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1D4ED8' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
  headerRow.height = 26;

  const colWidths = [6, 14, 26, 10, 14, 26, 9, 9, 9, 11, 12, 16, 16, 18, 12, 22];
  colWidths.forEach((width, idx) => {
    summarySheet.getColumn(idx + 1).width = width;
  });

  submissions.forEach((sub, idx) => {
    const row = summarySheet.getRow(5 + idx);
    row.values = [
      idx + 1,
      sub.nis,
      sub.studentName,
      sub.className,
      sub.token,
      sub.subjectName,
      sub.correctCount,
      sub.wrongCount,
      sub.unansweredCount,
      sub.totalQuestions,
      sub.score,
      sub.predicate,
      sub.passed ? 'Tuntas' : 'Belum Tuntas',
      sub.violationCount,
      formatDuration(sub.durationSeconds),
      new Date(sub.submittedAt).toLocaleString('id-ID'),
    ];
    row.height = 22;
    row.alignment = { vertical: 'middle' };
    row.getCell(11).numFmt = '0.0';
    row.getCell(11).font = { bold: true };
    row.getCell(13).font = {
      bold: true,
      color: { argb: sub.passed ? 'FF059669' : 'FFDC2626' },
    };

    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  // Sheet 2: Anti-Cheat Violation Log
  const logSheet = workbook.addWorksheet('Log Anti-Kecurangan');
  logSheet.columns = [
    { header: 'No', key: 'no', width: 6 },
    { header: 'NIS', key: 'nis', width: 14 },
    { header: 'Nama Siswa', key: 'name', width: 26 },
    { header: 'Kelas', key: 'className', width: 10 },
    { header: 'Mata Pelajaran', key: 'subjectName', width: 24 },
    { header: 'Jenis Pelanggaran', key: 'type', width: 22 },
    { header: 'Keterangan', key: 'label', width: 40 },
    { header: 'Waktu Kejadian', key: 'timestamp', width: 24 },
  ];
  const logHeader = logSheet.getRow(1);
  logHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  logHeader.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF991B1B' },
  };
  logHeader.height = 24;

  let logCounter = 1;
  for (const sub of submissions) {
    for (const v of sub.violations) {
      logSheet.addRow({
        no: logCounter,
        nis: sub.nis,
        name: sub.studentName,
        className: sub.className,
        subjectName: sub.subjectName,
        type: v.type,
        label: v.label,
        timestamp: new Date(v.timestamp).toLocaleString('id-ID'),
      });
      logCounter += 1;
    }
  }

  // Sheet 3: Per-Question Detail
  const detailSheet = workbook.addWorksheet('Analisis Jawaban');
  detailSheet.columns = [
    { header: 'NIS', key: 'nis', width: 14 },
    { header: 'Nama Siswa', key: 'name', width: 26 },
    { header: 'Mata Pelajaran', key: 'subject', width: 24 },
    { header: 'No Soal', key: 'number', width: 10 },
    { header: 'Jawaban Siswa', key: 'studentAnswer', width: 15 },
    { header: 'Kunci Jawaban', key: 'correctAnswer', width: 15 },
    { header: 'Status', key: 'status', width: 14 },
  ];
  const detailHeader = detailSheet.getRow(1);
  detailHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  detailHeader.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' },
  };
  detailHeader.height = 24;

  for (const sub of submissions) {
    for (const item of sub.review) {
      detailSheet.addRow({
        nis: sub.nis,
        name: sub.studentName,
        subject: sub.subjectName,
        number: item.number,
        studentAnswer: item.studentAnswer ?? '-',
        correctAnswer: item.correctAnswer,
        status: !item.studentAnswer ? 'Kosong' : item.isCorrect ? 'Benar' : 'Salah',
      });
    }
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
