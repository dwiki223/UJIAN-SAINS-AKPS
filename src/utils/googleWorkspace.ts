import type { ExamSubmission, StudentIdentity } from '../types/exam.ts';
import { formatDuration, mapTableRowsToStudents } from './examLogic.ts';

export interface DriveSpreadsheetFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
  isGoogleSheet: boolean;
}

export interface SpreadsheetTabInfo {
  sheetId: number;
  title: string;
  index: number;
}

const GOOGLE_SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function listDriveSpreadsheetFiles(
  accessToken: string,
  searchTerm = ''
): Promise<DriveSpreadsheetFile[]> {
  const safeTerm = searchTerm.trim().replace(/['\\]/g, '');
  const mimeClause = `(mimeType='${GOOGLE_SHEET_MIME}' or mimeType='${XLSX_MIME}') and trashed=false`;
  const q = safeTerm ? `${mimeClause} and name contains '${safeTerm}'` : mimeClause;

  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q', q);
  url.searchParams.set('pageSize', '25');
  url.searchParams.set('orderBy', 'modifiedTime desc');
  url.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,webViewLink)');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      res.status === 401
        ? 'Sesi akses Google Drive berakhir. Silakan login ulang dengan Google.'
        : `Gagal memuat daftar file Google Drive (${res.status}). ${errText.slice(0, 120)}`
    );
  }

  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      modifiedTime?: string;
      webViewLink?: string;
    }>;
  };

  return (data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    webViewLink: f.webViewLink,
    isGoogleSheet: f.mimeType === GOOGLE_SHEET_MIME,
  }));
}

export async function getGoogleSpreadsheetTabs(
  accessToken: string,
  spreadsheetId: string
): Promise<{ title: string; tabs: SpreadsheetTabInfo[] }> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}?fields=properties.title,sheets(properties(sheetId,title,index))`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    throw new Error(`Gagal membaca struktur tab Google Sheets (${res.status}).`);
  }

  const data = (await res.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string; index?: number } }>;
  };

  const tabs: SpreadsheetTabInfo[] = (data.sheets || [])
    .map((s) => ({
      sheetId: s.properties?.sheetId ?? 0,
      title: s.properties?.title ?? 'Sheet1',
      index: s.properties?.index ?? 0,
    }))
    .sort((a, b) => a.index - b.index);

  return {
    title: data.properties?.title || 'Google Sheets',
    tabs,
  };
}

export async function readGoogleSheetTabAsStudents(
  accessToken: string,
  spreadsheetId: string,
  sheetTitle: string
): Promise<{ students: StudentIdentity[]; errors: string[] }> {
  const escapedTab = `'${sheetTitle.replace(/'/g, "''")}'!A1:Z2000`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(escapedTab)}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    throw new Error(`Gagal membaca isi tab "${sheetTitle}" (${res.status}).`);
  }

  const data = (await res.json()) as { values?: unknown[][] };
  const rows: string[][] = (data.values || []).map((row) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
  );

  return mapTableRowsToStudents(rows);
}

export async function downloadDriveExcelAsBase64(
  accessToken: string,
  fileId: string
): Promise<string> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    throw new Error(`Gagal mengunduh file Excel dari Google Drive (${res.status}).`);
  }

  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export async function createGoogleSheetExamReport(
  accessToken: string,
  title: string,
  submissions: ExamSubmission[]
): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: 'Rekap Nilai Ujian' } },
        { properties: { title: 'Log Anti-Kecurangan' } },
        { properties: { title: 'Analisis Jawaban' } },
      ],
    }),
  });

  if (!createRes.ok) {
    throw new Error(`Gagal membuat Google Sheets laporan (${createRes.status}).`);
  }

  const created = (await createRes.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
  };

  const summaryRows: Array<Array<string | number>> = [
    [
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
    ],
    ...submissions.map((sub, idx) => [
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
    ]),
  ];

  const logRows: Array<Array<string | number>> = [
    ['No', 'NIS', 'Nama Siswa', 'Kelas', 'Mata Pelajaran', 'Jenis Pelanggaran', 'Keterangan', 'Waktu Kejadian'],
  ];
  let logNo = 1;
  for (const sub of submissions) {
    for (const v of sub.violations) {
      logRows.push([
        logNo,
        sub.nis,
        sub.studentName,
        sub.className,
        sub.subjectName,
        v.type,
        v.label,
        new Date(v.timestamp).toLocaleString('id-ID'),
      ]);
      logNo += 1;
    }
  }

  const analysisRows: Array<Array<string | number>> = [
    ['NIS', 'Nama Siswa', 'Mata Pelajaran', 'No Soal', 'Jawaban Siswa', 'Kunci Jawaban', 'Status'],
  ];
  for (const sub of submissions) {
    for (const item of sub.review) {
      analysisRows.push([
        sub.nis,
        sub.studentName,
        sub.subjectName,
        item.number,
        item.studentAnswer ?? '-',
        item.correctAnswer,
        !item.studentAnswer ? 'Kosong' : item.isCorrect ? 'Benar' : 'Salah',
      ]);
    }
  }

  const batchRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      created.spreadsheetId
    )}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          { range: "'Rekap Nilai Ujian'!A1", values: summaryRows },
          { range: "'Log Anti-Kecurangan'!A1", values: logRows },
          { range: "'Analisis Jawaban'!A1", values: analysisRows.slice(0, 5000) },
        ],
      }),
    }
  );

  if (!batchRes.ok) {
    throw new Error(`Spreadsheet dibuat, namun gagal mengisi data nilai (${batchRes.status}).`);
  }

  return created;
}

export async function uploadExcelReportToDrive(
  accessToken: string,
  filename: string,
  xlsxBlob: Blob
): Promise<{ id: string; name: string; webViewLink?: string }> {
  const metadata = {
    name: filename,
    mimeType: XLSX_MIME,
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
  form.append('file', xlsxBlob, filename);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
    }
  );

  if (!res.ok) {
    throw new Error(`Gagal menyimpan berkas Excel ke Google Drive (${res.status}).`);
  }

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}
