import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import mammoth from 'mammoth';
import { extractText } from 'unpdf';
import { QUESTIONS, SUBJECTS, buildPublicQuestionsFromList } from '../data/questions.ts';
import type {
  ExamSubmission,
  OptionKey,
  Question,
  StudentIdentity,
  SubjectId,
  SubjectMeta,
  ViolationEvent,
  ViolationType,
} from '../types/exam.ts';
import {
  gradeExamSubmission,
  normalizeAllowedSubject,
  normalizeText,
  normalizeToken,
  verifyStudentToken,
} from '../utils/examLogic.ts';
import {
  generateResultsReportBuffer,
  generateRosterTemplateBuffer,
  parseRosterFile,
} from '../utils/excelService.ts';
import {
  applyQuestionDelete,
  applyQuestionEdit,
  buildMergedQuestionsForSubject,
  buildMergedSubjectsMeta,
} from '../utils/questionBank.ts';
import {
  parseMultipleChoiceQuestionsFromText,
  type ExtractedQuestionDraft,
} from '../utils/questionParser.ts';
import { getStoreDataDir, loadStore, saveStore, type ExamStoreData } from '../utils/store.ts';

function resolveSessionSecret(): string {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret) return envSecret;

  const geminiSecret = (process.env.GEMINI_API_KEY || '').trim();
  if (geminiSecret) {
    return crypto.createHmac('sha256', geminiSecret).update('ujianpintar-session-v1').digest('hex');
  }

  const secretFile = path.join(getStoreDataDir(), '.session-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(getStoreDataDir(), { recursive: true });
    fs.writeFileSync(secretFile, generated, 'utf8');
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const IS_SERVERLESS_RUNTIME = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NOW_REGION
);
const HAS_DURABLE_SESSION_SECRET = Boolean(
  (process.env.SESSION_SECRET || '').trim() ||
    (process.env.GEMINI_API_KEY || '').trim() ||
    !IS_SERVERLESS_RUNTIME
);

const SESSION_SECRET = resolveSessionSecret();

interface StudentSessionPayload {
  role: 'student';
  sessionId: string;
  nis: string;
  name: string;
  className: string;
  token: string;
  subject: SubjectId;
  startedAt: number;
  exp: number;
}

interface TeacherSessionPayload {
  role: 'teacher';
  exp: number;
}

type SessionPayload = StudentSessionPayload | TeacherSessionPayload;

function signToken(payload: SessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}


function extractBearer(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice('Bearer '.length).trim();
}

async function requireTeacherAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const raw = extractBearer(req);
  if (!raw) {
    res.status(401).json({ error: 'Sesi pengawas diperlukan.' });
    return;
  }
  const payload = verifySignedToken(raw);
  if (payload && payload.role === 'teacher') {
    next();
    return;
  }

  // Fallback for serverless cold starts or multi-instance deployments: verify Firebase ID token directly
  if (raw.split('.').length === 3) {
    const verified = await verifyFirebaseIdToken(raw);
    if (verified.ok) {
      next();
      return;
    }
  }

  res.status(401).json({ error: 'Sesi pengawas tidak valid atau telah kedaluwarsa.' });
}

interface AuthedStudentRequest extends Request {
  studentSession?: StudentSessionPayload;
}

function requireStudentAuth(req: AuthedStudentRequest, res: Response, next: NextFunction): void {
  const raw = extractBearer(req);
  if (!raw) {
    res.status(401).json({ error: 'Token sesi ujian tidak ditemukan.' });
    return;
  }
  const payload = verifySignedToken(raw);
  if (!payload || payload.role !== 'student') {
    res.status(401).json({ error: 'Sesi ujian tidak valid atau telah berakhir.' });
    return;
  }
  req.studentSession = payload;
  next();
}

function isValidSubject(val: unknown): val is SubjectId {
  return val === 'matematika' || val === 'ipa' || val === 'ips';
}

const VALID_VIOLATION_TYPES: ViolationType[] = [
  'fullscreen_exit',
  'tab_switch',
  'window_blur',
  'copy_attempt',
  'context_menu',
  'shortcut_blocked',
];

function getFirebaseProjectId(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(new URL('../../firebase-applet-config.json', import.meta.url).pathname),
  ];

  for (const cfgPath of candidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: unknown };
      if (typeof raw.projectId === 'string' && raw.projectId.trim()) {
        return raw.projectId.trim();
      }
    } catch {
      // Try next candidate path
    }
  }

  const envProj = (process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || '').trim();
  return envProj || null;
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error('Gagal mengambil sertifikat publik Google Firebase.');
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = {
    certs,
    expiresAt: Date.now() + Math.max(60, maxAgeSec) * 1000,
  };
  return certs;
}

async function verifyFirebaseIdToken(
  idToken: string
): Promise<
  | { ok: true; uid: string; email: string; name: string }
  | { ok: false; reason: string }
> {
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    return { ok: false, reason: 'Konfigurasi proyek Firebase di server belum ditemukan.' };
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'Format token Firebase tidak valid.' };
  }
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    if (header.alg !== 'RS256' || !header.kid) {
      return { ok: false, reason: 'Algoritma atau key ID token Firebase tidak dikenali.' };
    }
    let certs = await fetchFirebasePublicCerts();
    let cert = certs[header.kid];
    if (!cert) {
      certs = await fetchFirebasePublicCerts(true);
      cert = certs[header.kid];
    }
    if (!cert) {
      return { ok: false, reason: 'Sertifikat penandatangan Firebase tidak cocok.' };
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signatureValid = verifier.verify(cert, Buffer.from(sigB64, 'base64url'));
    if (!signatureValid) {
      return { ok: false, reason: 'Tanda tangan token Google Firebase tidak valid.' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) {
      return {
        ok: false,
        reason: `ID proyek token (${payload.aud || 'kosong'}) tidak sesuai dengan konfigurasi (${projectId}).`,
      };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return { ok: false, reason: 'Sesi token Google telah kedaluwarsa. Silakan login ulang.' };
    }
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
      return { ok: false, reason: 'Waktu penerbitan token tidak selaras dengan waktu server.' };
    }
    if (typeof payload.sub !== 'string' || !payload.sub) {
      return { ok: false, reason: 'UID pengguna pada token Google tidak ditemukan.' };
    }
    if (payload.email_verified !== true) {
      return { ok: false, reason: 'Email Google belum terverifikasi.' };
    }

    return {
      ok: true,
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : '',
    };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Gagal memverifikasi token Google Firebase.',
    };
  }
}

function getMergedQuestionsForSubject(store: ExamStoreData, subject: SubjectId): Question[] {
  return buildMergedQuestionsForSubject(QUESTIONS, store, subject);
}

function getMergedSubjects(store: ExamStoreData): SubjectMeta[] {
  return buildMergedSubjectsMeta(SUBJECTS, QUESTIONS, store, store.subjectDurations);
}

function computeDashboardStats(store: ExamStoreData) {
  const totalStudents = store.roster.length;
  const totalSubmissions = store.submissions.length;
  const averageScore =
    totalSubmissions > 0
      ? Math.round(
          (store.submissions.reduce((sum, s) => sum + s.score, 0) / totalSubmissions) * 10
        ) / 10
      : 0;
  const totalViolations = store.submissions.reduce((sum, s) => sum + s.violationCount, 0);
  return {
    totalStudents,
    totalSubmissions,
    averageScore,
    totalViolations,
  };
}

function getMergedQuestionsRecord(store: ExamStoreData): Record<SubjectId, Question[]> {
  return {
    matematika: getMergedQuestionsForSubject(store, 'matematika'),
    ipa: getMergedQuestionsForSubject(store, 'ipa'),
    ips: getMergedQuestionsForSubject(store, 'ips'),
  };
}

function sanitizeOptionKey(val: unknown): OptionKey | null {
  if (typeof val !== 'string') return null;
  const upper = val.trim().toUpperCase();
  if (upper === 'A' || upper === 'B' || upper === 'C' || upper === 'D') {
    return upper;
  }
  return null;
}

async function extractQuestionsWithGemini(params: {
  subject: SubjectId;
  sourceType: 'pdf' | 'word';
  defaultTopic: string;
  rawText?: string;
  pdfBase64?: string;
}): Promise<ExtractedQuestionDraft[]> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return [];
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const instruction =
    'Ekstrak seluruh soal pilihan ganda (4 opsi A, B, C, D) dari dokumen ujian berikut ke dalam array JSON terstruktur. Pertahankan teks pertanyaan dan pilihan jawaban apa adanya dalam bahasa dokumen (umumnya Bahasa Indonesia). Jika kunci jawaban tertulis di dokumen (baik per soal atau pada halaman kunci jawaban), isi correctAnswer ("A"|"B"|"C"|"D") dan hasExplicitKey=true; jika tidak tertulis di dokumen, tentukan jawaban paling tepat secara akademis namun set hasExplicitKey=false. Isi explanation singkat jika ada atau ringkas bila diperlukan.';

  const parts =
    params.pdfBase64
      ? [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: params.pdfBase64,
            },
          },
          { text: `${instruction}\nMata pelajaran target: ${params.subject}.` },
        ]
      : [
          {
            text: `${instruction}\nMata pelajaran target: ${params.subject}.\n\nTeks dokumen:\n${(params.rawText || '').slice(0, 60000)}`,
          },
        ];

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: { parts },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            topic: { type: Type.STRING },
            stem: { type: Type.STRING },
            optionA: { type: Type.STRING },
            optionB: { type: Type.STRING },
            optionC: { type: Type.STRING },
            optionD: { type: Type.STRING },
            correctAnswer: { type: Type.STRING },
            hasExplicitKey: { type: Type.BOOLEAN },
            explanation: { type: Type.STRING },
          },
        },
      },
    },
  });

  const rawJson = (response.text ?? '[]').trim();
  const parsed = JSON.parse(rawJson) as Array<Record<string, unknown>>;
  if (!Array.isArray(parsed)) return [];

  const drafts: ExtractedQuestionDraft[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') continue;
    const stem = typeof item.stem === 'string' ? item.stem.trim() : '';
    const optionA = typeof item.optionA === 'string' ? item.optionA.trim() : '';
    const optionB = typeof item.optionB === 'string' ? item.optionB.trim() : '';
    const optionC = typeof item.optionC === 'string' ? item.optionC.trim() : '';
    const optionD = typeof item.optionD === 'string' ? item.optionD.trim() : '';
    if (!stem || !optionA || !optionB || !optionC || !optionD) continue;

    const correctAnswer = sanitizeOptionKey(item.correctAnswer) || 'A';
    const topic =
      typeof item.topic === 'string' && item.topic.trim()
        ? item.topic.trim().slice(0, 80)
        : params.defaultTopic.trim() || 'Tambahan';
    const explanation =
      typeof item.explanation === 'string' ? item.explanation.trim().slice(0, 2000) : '';

    drafts.push({
      tempId: `ai-${i + 1}-${crypto.randomBytes(3).toString('hex')}`,
      numberHint: i + 1,
      subject: params.subject,
      topic,
      stem: stem.slice(0, 4000),
      optionA: optionA.slice(0, 1000),
      optionB: optionB.slice(0, 1000),
      optionC: optionC.slice(0, 1000),
      optionD: optionD.slice(0, 1000),
      correctAnswer,
      hasExplicitKey: Boolean(item.hasExplicitKey),
      explanation,
      sourceType: params.sourceType,
    });
  }

  return drafts;
}

export function createApiApp(): Express {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Public subjects metadata (never leaks answer keys)
  app.get('/api/subjects', (_req, res) => {
    const store = loadStore();
    res.json({ subjects: getMergedSubjects(store) });
  });

  // Non-privileged sample hint only when default seed roster is active
  app.get('/api/demo-roster-hint', (_req, res) => {
    const store = loadStore();
    if (store.isCustomRoster) {
      res.json({ isDemo: false, samples: [] });
      return;
    }
    const samples = store.roster.slice(0, 3).map((s) => ({
      nis: s.nis,
      name: s.name,
      className: s.className,
      token: s.token,
      allowedSubject: s.allowedSubject || 'semua',
    }));
    res.json({ isDemo: true, samples });
  });

  // Student verification & exam start
  app.post('/api/student/verify', (req, res) => {
    const body = req.body as {
      identifier?: unknown;
      token?: unknown;
      subject?: unknown;
    };

    const identifier = typeof body.identifier === 'string' ? body.identifier : '';
    const token = typeof body.token === 'string' ? body.token : '';
    const subject = body.subject;

    if (!isValidSubject(subject)) {
      res.status(400).json({ error: 'Mata pelajaran tidak valid.' });
      return;
    }

    const store = loadStore();
    const check = verifyStudentToken(store.roster, { identifier, token, subject });
    if (!check.ok || !check.student) {
      res.status(401).json({ error: check.reason || 'Verifikasi token gagal.' });
      return;
    }

    const student = check.student;
    if (!store.allowRetake) {
      const alreadyDone = store.submissions.some(
        (sub) =>
          normalizeText(sub.nis) === normalizeText(student.nis) &&
          sub.subject === subject
      );
      if (alreadyDone) {
        res.status(409).json({
          error:
            'Siswa ini sudah menyelesaikan ujian pada mata pelajaran tersebut. Hubungi pengawas jika perlu mengulang.',
        });
        return;
      }
    }

    const subjectMeta = getMergedSubjects(store).find((s) => s.id === subject)!;
    const sessionId = crypto.randomUUID();
    const startedAt = Date.now();
    const sessionToken = signToken({
      role: 'student',
      sessionId,
      nis: student.nis,
      name: student.name,
      className: student.className,
      token: student.token,
      subject,
      startedAt,
      exp: startedAt + (subjectMeta.durationMinutes + 15) * 60 * 1000,
    });

    store.activeViolations[sessionId] = [];
    saveStore(store);

    const effectiveQuestions = getMergedQuestionsForSubject(store, subject);

    res.json({
      sessionToken,
      sessionId,
      student: {
        nis: student.nis,
        name: student.name,
        className: student.className,
        token: student.token,
      },
      subjectMeta,
      questions: buildPublicQuestionsFromList(effectiveQuestions),
    });
  });

  // Log anti-cheat violation during active exam
  app.post('/api/exam/violation', requireStudentAuth, (req: AuthedStudentRequest, res) => {
    const session = req.studentSession!;
    const body = req.body as { type?: unknown; label?: unknown };
    const type = body.type;

    if (typeof type !== 'string' || !VALID_VIOLATION_TYPES.includes(type as ViolationType)) {
      res.status(400).json({ error: 'Jenis pelanggaran tidak valid.' });
      return;
    }

    const label =
      typeof body.label === 'string' && body.label.trim().length > 0
        ? body.label.trim().slice(0, 160)
        : 'Aktivitas mencurigakan terdeteksi';

    const store = loadStore();
    const currentList = store.activeViolations[session.sessionId] || [];
    const event: ViolationEvent = {
      id: crypto.randomUUID(),
      type: type as ViolationType,
      label,
      timestamp: new Date().toISOString(),
    };
    currentList.push(event);
    store.activeViolations[session.sessionId] = currentList;
    saveStore(store);

    res.json({
      violationCount: currentList.length,
      event,
    });
  });

  // Submit & auto-grade exam server-side
  app.post('/api/exam/submit', requireStudentAuth, (req: AuthedStudentRequest, res) => {
    const session = req.studentSession!;
    const body = req.body as {
      answers?: unknown;
      autoSubmittedByLock?: unknown;
    };

    const rawAnswers =
      body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers)
        ? (body.answers as Record<string, unknown>)
        : {};

    const cleanAnswers: Record<string, OptionKey> = {};
    for (const [qId, val] of Object.entries(rawAnswers)) {
      if (val === 'A' || val === 'B' || val === 'C' || val === 'D') {
        cleanAnswers[qId] = val;
      }
    }

    const store = loadStore();
    const subjectQuestions = getMergedQuestionsForSubject(store, session.subject);
    const subjectMeta = getMergedSubjects(store).find((s) => s.id === session.subject)!;
    const grading = gradeExamSubmission(
      subjectQuestions,
      cleanAnswers,
      subjectMeta.passingScore
    );

    const violations = store.activeViolations[session.sessionId] || [];
    const durationSeconds = Math.max(
      1,
      Math.round((Date.now() - session.startedAt) / 1000)
    );

    const submission: ExamSubmission = {
      id: session.sessionId,
      nis: session.nis,
      studentName: session.name,
      className: session.className,
      token: session.token,
      subject: session.subject,
      subjectName: subjectMeta.name,
      score: grading.score,
      correctCount: grading.correctCount,
      wrongCount: grading.wrongCount,
      unansweredCount: grading.unansweredCount,
      totalQuestions: grading.totalQuestions,
      passed: grading.passed,
      predicate: grading.predicate,
      durationSeconds,
      violationCount: violations.length,
      violations,
      autoSubmittedByLock: Boolean(body.autoSubmittedByLock),
      submittedAt: new Date().toISOString(),
      answers: cleanAnswers,
      review: grading.review,
    };

    store.submissions.unshift(submission);
    delete store.activeViolations[session.sessionId];
    saveStore(store);

    res.json({ submission });
  });


  // Teacher Google Firebase Authentication login
  app.post('/api/teacher/google-login', async (req, res) => {
    const raw = extractBearer(req);
    if (!raw) {
      res.status(401).json({ error: 'Token identitas Google Firebase diperlukan.' });
      return;
    }

    const verified = await verifyFirebaseIdToken(raw);
    if (!verified.ok) {
      res.status(401).json({
        error: verified.reason,
      });
      return;
    }

    const token = HAS_DURABLE_SESSION_SECRET
      ? signToken({
          role: 'teacher',
          exp: Date.now() + 8 * 60 * 60 * 1000,
        })
      : raw;
    res.json({
      token,
      uid: verified.uid,
      email: verified.email,
      name: verified.name,
    });
  });

  // Sync structured student roster from Google Sheets or Firebase Firestore
  app.post('/api/teacher/roster/sync', requireTeacherAuth, (req, res) => {
    const body = req.body as {
      students?: unknown;
      mode?: unknown;
    };

    if (!Array.isArray(body.students) || body.students.length === 0) {
      res.status(400).json({ error: 'Daftar peserta tidak boleh kosong.' });
      return;
    }

    const mode = body.mode === 'merge' ? 'merge' : 'replace';
    const cleanStudents: StudentIdentity[] = [];
    for (const item of body.students.slice(0, 5000)) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      const nis = typeof raw.nis === 'string' ? raw.nis.trim().slice(0, 32) : '';
      const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
      const className =
        typeof raw.className === 'string' && raw.className.trim()
          ? raw.className.trim().slice(0, 24)
          : '-';
      const token =
        typeof raw.token === 'string' ? normalizeToken(raw.token).slice(0, 32) : '';
      const allowedSubject = normalizeAllowedSubject(
        typeof raw.allowedSubject === 'string' ? raw.allowedSubject : 'semua'
      );

      if (!nis || !name || !token) continue;
      cleanStudents.push({ nis, name, className, token, allowedSubject });
    }

    if (cleanStudents.length === 0) {
      res.status(400).json({
        error: 'Tidak ada data peserta valid (NIS, Nama, dan Token wajib terisi).',
      });
      return;
    }

    const store = loadStore();
    if (mode === 'replace') {
      store.roster = cleanStudents;
    } else {
      const byNis = new Map<string, StudentIdentity>();
      for (const existing of store.roster) {
        byNis.set(normalizeText(existing.nis), existing);
      }
      for (const incoming of cleanStudents) {
        byNis.set(normalizeText(incoming.nis), incoming);
      }
      store.roster = Array.from(byNis.values());
    }
    store.isCustomRoster = true;
    saveStore(store);

    res.json({
      syncedCount: cleanStudents.length,
      totalRosterCount: store.roster.length,
      roster: store.roster,
    });
  });

  // Teacher dashboard data
  app.get('/api/teacher/dashboard', requireTeacherAuth, (_req, res) => {
    const store = loadStore();
    res.json({
      roster: store.roster,
      isCustomRoster: store.isCustomRoster,
      allowRetake: store.allowRetake,
      subjectDurations: store.subjectDurations,
      submissions: store.submissions,
      stats: computeDashboardStats(store),
    });
  });

  // Teacher settings & reset
  app.post('/api/teacher/settings', requireTeacherAuth, (req, res) => {
    const body = req.body as { allowRetake?: unknown; clearSubmissions?: unknown };
    const store = loadStore();
    if (typeof body.allowRetake === 'boolean') {
      store.allowRetake = body.allowRetake;
    }
    if (body.clearSubmissions === true) {
      store.submissions = [];
    }
    saveStore(store);
    res.json({
      allowRetake: store.allowRetake,
      submissionsCount: store.submissions.length,
      stats: computeDashboardStats(store),
    });
  });

  // Update or reset exam duration (minutes) per subject
  app.put('/api/teacher/subjects/durations', requireTeacherAuth, (req, res) => {
    const body = req.body as {
      durations?: Partial<Record<SubjectId, unknown>>;
      reset?: unknown;
    };
    const store = loadStore();

    if (body.reset === true) {
      store.subjectDurations = {};
      saveStore(store);
      res.json({
        subjects: getMergedSubjects(store),
        subjectDurations: store.subjectDurations,
      });
      return;
    }

    if (!body.durations || typeof body.durations !== 'object' || Array.isArray(body.durations)) {
      res.status(400).json({ error: 'Format durasi mata pelajaran tidak valid.' });
      return;
    }

    const nextDurations: Partial<Record<SubjectId, number>> = { ...store.subjectDurations };
    let updatedCount = 0;

    for (const subj of ['matematika', 'ipa', 'ips'] as const) {
      if (subj in body.durations && body.durations[subj] !== undefined) {
        const rawVal = Number(body.durations[subj]);
        if (!Number.isFinite(rawVal) || rawVal < 1 || rawVal > 300) {
          res.status(400).json({
            error: `Durasi ${subj.toUpperCase()} harus antara 1 hingga 300 menit.`,
          });
          return;
        }
        nextDurations[subj] = Math.round(rawVal);
        updatedCount += 1;
      }
    }

    if (updatedCount === 0) {
      res.status(400).json({ error: 'Tidak ada perubahan durasi mata pelajaran yang dikirim.' });
      return;
    }

    store.subjectDurations = nextDurations;
    saveStore(store);

    res.json({
      subjects: getMergedSubjects(store),
      subjectDurations: store.subjectDurations,
    });
  });

  // Bulk delete submissions by ID list or subject filter
  app.post('/api/teacher/submissions/bulk-delete', requireTeacherAuth, (req, res) => {
    const body = req.body as {
      ids?: unknown;
      subject?: unknown;
    };
    const store = loadStore();
    const before = store.submissions.length;
    let deletedIds: string[] = [];

    if (Array.isArray(body.ids) && body.ids.length > 0) {
      const idSet = new Set(
        body.ids.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      );
      deletedIds = store.submissions.filter((sub) => idSet.has(sub.id)).map((sub) => sub.id);
      store.submissions = store.submissions.filter((sub) => !idSet.has(sub.id));
    } else if (isValidSubject(body.subject)) {
      const subj = body.subject;
      deletedIds = store.submissions.filter((sub) => sub.subject === subj).map((sub) => sub.id);
      store.submissions = store.submissions.filter((sub) => sub.subject !== subj);
    } else if (body.subject === 'semua') {
      deletedIds = store.submissions.map((sub) => sub.id);
      store.submissions = [];
    } else {
      res.status(400).json({ error: 'Pilih nilai yang ingin dihapus terlebih dahulu.' });
      return;
    }

    const deletedCount = before - store.submissions.length;
    if (deletedCount > 0) {
      saveStore(store);
    }

    res.json({
      deletedCount,
      deletedIds,
      submissions: store.submissions,
      stats: computeDashboardStats(store),
    });
  });

  // Delete a single submission
  app.delete('/api/teacher/submissions/:id', requireTeacherAuth, (req, res) => {
    const targetId = String(req.params.id || '').trim();
    if (!targetId) {
      res.status(400).json({ error: 'ID hasil ujian tidak valid.' });
      return;
    }
    const store = loadStore();
    const before = store.submissions.length;
    store.submissions = store.submissions.filter((sub) => sub.id !== targetId);
    if (store.submissions.length === before) {
      res.status(404).json({ error: 'Data nilai siswa tidak ditemukan.' });
      return;
    }
    saveStore(store);
    res.json({
      deletedId: targetId,
      submissions: store.submissions,
      stats: computeDashboardStats(store),
    });
  });

  // Upload Excel (.xlsx / .csv) student roster
  app.post('/api/teacher/roster/upload', requireTeacherAuth, async (req, res) => {
    try {
      const body = req.body as {
        filename?: unknown;
        fileBase64?: unknown;
        mode?: unknown;
      };

      const filename = typeof body.filename === 'string' ? body.filename.trim() : '';
      const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
      const mode = body.mode === 'merge' ? 'merge' : 'replace';

      if (!filename || !fileBase64) {
        res.status(400).json({ error: 'File Excel atau CSV wajib dipilih.' });
        return;
      }

      const lower = filename.toLowerCase();
      if (!lower.endsWith('.xlsx') && !lower.endsWith('.csv')) {
        res.status(400).json({
          error: 'Format file harus .xlsx (Excel) atau .csv.',
        });
        return;
      }

      const buffer = Buffer.from(fileBase64, 'base64');
      if (buffer.byteLength === 0 || buffer.byteLength > 3 * 1024 * 1024) {
        res.status(400).json({ error: 'Ukuran file tidak valid (maksimal 3 MB).' });
        return;
      }

      const parsed = await parseRosterFile(buffer, filename);
      if (parsed.students.length === 0) {
        res.status(400).json({
          error: parsed.errors[0] || 'Tidak ada data siswa valid yang ditemukan di file.',
          warnings: parsed.errors,
        });
        return;
      }

      const store = loadStore();
      if (mode === 'replace') {
        store.roster = parsed.students;
      } else {
        const byNis = new Map<string, StudentIdentity>();
        for (const existing of store.roster) {
          byNis.set(normalizeText(existing.nis), existing);
        }
        for (const incoming of parsed.students) {
          byNis.set(normalizeText(incoming.nis), incoming);
        }
        store.roster = Array.from(byNis.values());
      }
      store.isCustomRoster = true;
      saveStore(store);

      res.json({
        importedCount: parsed.students.length,
        totalRosterCount: store.roster.length,
        warnings: parsed.errors,
        roster: store.roster,
      });
    } catch {
      res.status(400).json({
        error: 'Gagal membaca file Excel. Pastikan file berformat .xlsx atau .csv yang valid.',
      });
    }
  });

  // Add or update single student identity + token
  app.post('/api/teacher/roster/add', requireTeacherAuth, (req, res) => {
    const body = req.body as {
      nis?: unknown;
      name?: unknown;
      className?: unknown;
      token?: unknown;
      allowedSubject?: unknown;
    };

    const nis = typeof body.nis === 'string' ? body.nis.trim().slice(0, 32) : '';
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    const className = typeof body.className === 'string' ? body.className.trim().slice(0, 24) : '-';
    const token = typeof body.token === 'string' ? normalizeToken(body.token).slice(0, 32) : '';
    const allowedSubject = normalizeAllowedSubject(
      typeof body.allowedSubject === 'string' ? body.allowedSubject : 'semua'
    );

    if (!nis || !name || !token) {
      res.status(400).json({ error: 'NIS, Nama Lengkap, dan Token wajib diisi.' });
      return;
    }

    const store = loadStore();
    const idx = store.roster.findIndex((s) => normalizeText(s.nis) === normalizeText(nis));
    const entry: StudentIdentity = {
      nis,
      name,
      className: className || '-',
      token,
      allowedSubject,
    };

    if (idx >= 0) {
      store.roster[idx] = entry;
    } else {
      store.roster.unshift(entry);
    }
    store.isCustomRoster = true;
    saveStore(store);

    res.json({ student: entry, roster: store.roster });
  });

  // Delete student from roster
  app.delete('/api/teacher/roster/:nis', requireTeacherAuth, (req, res) => {
    const targetNis = normalizeText(String(req.params.nis || ''));
    const store = loadStore();
    const before = store.roster.length;
    store.roster = store.roster.filter((s) => normalizeText(s.nis) !== targetNis);
    if (store.roster.length !== before) {
      store.isCustomRoster = true;
      saveStore(store);
    }
    res.json({ roster: store.roster });
  });

  // Download Excel roster template (.xlsx)
  app.get('/api/teacher/roster/template', requireTeacherAuth, async (_req, res) => {
    const store = loadStore();
    const buffer = await generateRosterTemplateBuffer(store.roster);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="Template_Identitas_Token_Siswa.xlsx"'
    );
    res.send(buffer);
  });

  // Download Excel exam results & anti-cheat report (.xlsx)
  app.get('/api/teacher/results/export', requireTeacherAuth, async (req, res) => {
    const subjectFilter = typeof req.query.subject === 'string' ? req.query.subject : 'semua';
    const store = loadStore();
    const filtered = isValidSubject(subjectFilter)
      ? store.submissions.filter((s) => s.subject === subjectFilter)
      : store.submissions;

    const buffer = await generateResultsReportBuffer(filtered);
    const suffix = isValidSubject(subjectFilter) ? `_${subjectFilter.toUpperCase()}` : '';
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Laporan_Hasil_Ujian${suffix}.xlsx"`
    );
    res.send(buffer);
  });

  // Teacher view of full question bank with answer keys
  app.get('/api/teacher/questions', requireTeacherAuth, (_req, res) => {
    const store = loadStore();
    res.json({
      subjects: getMergedSubjects(store),
      subjectDurations: store.subjectDurations,
      questions: getMergedQuestionsRecord(store),
      editedBuiltinQuestions: store.editedBuiltinQuestions,
      deletedBuiltinIds: store.deletedBuiltinIds,
    });
  });

  // Add single manual question
  app.post('/api/teacher/questions/add', requireTeacherAuth, (req, res) => {
    const body = req.body as {
      subject?: unknown;
      topic?: unknown;
      stem?: unknown;
      optionA?: unknown;
      optionB?: unknown;
      optionC?: unknown;
      optionD?: unknown;
      correctAnswer?: unknown;
      explanation?: unknown;
    };

    if (!isValidSubject(body.subject)) {
      res.status(400).json({ error: 'Mata pelajaran tidak valid.' });
      return;
    }

    const stem = typeof body.stem === 'string' ? body.stem.trim().slice(0, 4000) : '';
    const optionA = typeof body.optionA === 'string' ? body.optionA.trim().slice(0, 1000) : '';
    const optionB = typeof body.optionB === 'string' ? body.optionB.trim().slice(0, 1000) : '';
    const optionC = typeof body.optionC === 'string' ? body.optionC.trim().slice(0, 1000) : '';
    const optionD = typeof body.optionD === 'string' ? body.optionD.trim().slice(0, 1000) : '';
    const correctAnswer = sanitizeOptionKey(body.correctAnswer);
    const topic =
      typeof body.topic === 'string' && body.topic.trim()
        ? body.topic.trim().slice(0, 80)
        : 'Tambahan';
    const explanation =
      typeof body.explanation === 'string' ? body.explanation.trim().slice(0, 2000) : '';

    if (!stem || !optionA || !optionB || !optionC || !optionD) {
      res.status(400).json({ error: 'Pertanyaan dan seluruh pilihan A, B, C, D wajib diisi.' });
      return;
    }
    if (!correctAnswer) {
      res.status(400).json({ error: 'Kunci jawaban harus A, B, C, atau D.' });
      return;
    }

    const store = loadStore();
    const id = `custom_${body.subject}_${crypto.randomBytes(6).toString('hex')}`;
    const created: Question = {
      id,
      number: 0,
      subject: body.subject,
      topic,
      stem,
      options: [
        { key: 'A', text: optionA },
        { key: 'B', text: optionB },
        { key: 'C', text: optionC },
        { key: 'D', text: optionD },
      ],
      correctAnswer,
      explanation,
      sourceType: 'manual',
    };

    store.customQuestions.push(created);
    saveStore(store);

    const mergedList = getMergedQuestionsForSubject(store, body.subject);
    const savedQuestion = mergedList.find((q) => q.id === id) || created;

    res.json({
      question: savedQuestion,
      subjects: getMergedSubjects(store),
      questions: getMergedQuestionsRecord(store),
    });
  });

  // Parse uploaded PDF / Word (.docx/.doc/.txt) file into reviewable question drafts
  app.post('/api/teacher/questions/parse-file', requireTeacherAuth, async (req, res) => {
    try {
      const body = req.body as {
        filename?: unknown;
        fileBase64?: unknown;
        subject?: unknown;
        defaultTopic?: unknown;
      };

      const filename = typeof body.filename === 'string' ? body.filename.trim() : '';
      const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
      const subject = body.subject;
      const defaultTopic =
        typeof body.defaultTopic === 'string' && body.defaultTopic.trim()
          ? body.defaultTopic.trim().slice(0, 80)
          : 'Impor Dokumen';

      if (!isValidSubject(subject)) {
        res.status(400).json({ error: 'Pilih mata pelajaran tujuan terlebih dahulu.' });
        return;
      }
      if (!filename || !fileBase64) {
        res.status(400).json({ error: 'Berkas PDF atau Word wajib dipilih.' });
        return;
      }

      const lower = filename.toLowerCase();
      const isPdf = lower.endsWith('.pdf');
      const isDocx = lower.endsWith('.docx');
      const isDoc = lower.endsWith('.doc');
      const isTxt = lower.endsWith('.txt');

      if (!isPdf && !isDocx && !isDoc && !isTxt) {
        res.status(400).json({
          error: 'Format berkas tidak didukung. Gunakan file .pdf, .docx, .doc, atau .txt.',
        });
        return;
      }

      const buffer = Buffer.from(fileBase64, 'base64');
      if (buffer.byteLength === 0 || buffer.byteLength > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'Ukuran berkas tidak valid (maksimal 10 MB).' });
        return;
      }

      const sourceType: 'pdf' | 'word' = isPdf ? 'pdf' : 'word';
      let rawText = '';

      if (isDocx) {
        const result = await mammoth.extractRawText({ buffer });
        rawText = result.value || '';
      } else if (isTxt) {
        rawText = buffer.toString('utf8');
      } else if (isDoc) {
        rawText = buffer
          .toString('latin1')
          .replace(/[^\x20-\x7E\n\r\t\u00C0-\u024F]/g, ' ')
          .replace(/[ \t]{2,}/g, ' ');
      } else if (isPdf) {
        try {
          const pdfText = await extractText(new Uint8Array(buffer), { mergePages: false });
          if (Array.isArray(pdfText.text)) {
            rawText = pdfText.text.join('\n');
          } else if (typeof pdfText.text === 'string') {
            rawText = pdfText.text;
          }
        } catch {
          rawText = '';
        }
      }

      let drafts = rawText
        ? parseMultipleChoiceQuestionsFromText(rawText, subject, sourceType, defaultTopic)
        : [];
      let parserMethod: 'rule' | 'gemini' = 'rule';
      const warnings: string[] = [];

      const needsAiFallback = drafts.length === 0;

      if (needsAiFallback && process.env.GEMINI_API_KEY) {
        try {
          const aiDrafts = await extractQuestionsWithGemini({
            subject,
            sourceType,
            defaultTopic,
            rawText: isPdf ? undefined : rawText,
            pdfBase64: isPdf ? fileBase64 : undefined,
          });
          if (aiDrafts.length > 0) {
            drafts = aiDrafts;
            parserMethod = 'gemini';
          }
        } catch (aiErr) {
          if (drafts.length === 0) {
            const msg = aiErr instanceof Error ? aiErr.message : String(aiErr);
            warnings.push(`Ekstraksi cerdas belum dapat memproses berkas: ${msg}`);
          }
        }
      }

      if (drafts.length === 0) {
        res.status(400).json({
          error:
            isDoc
              ? 'Berkas .doc biner tidak terbaca penuh. Silakan simpan ulang sebagai .docx atau .pdf lalu unggah kembali.'
              : 'Tidak ditemukan soal pilihan ganda (nomor soal + opsi A, B, C, D) di berkas ini. Pastikan format soal jelas atau simpan sebagai .pdf / .docx.',
          warnings,
        });
        return;
      }

      if (drafts.some((d) => !d.hasExplicitKey)) {
        warnings.push(
          'Sebagian soal tidak mencantumkan kunci jawaban eksplisit. Mohon periksa kembali Kunci Benar sebelum menyimpan.'
        );
      }

      res.json({
        questions: drafts,
        parserMethod,
        warnings,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? `Gagal membaca berkas soal: ${err.message}`
            : 'Gagal memproses berkas PDF/Word.',
      });
    }
  });

  // Bulk-add confirmed questions (e.g. after reviewing PDF/Word extraction)
  app.post('/api/teacher/questions/bulk-add', requireTeacherAuth, (req, res) => {
    const body = req.body as { questions?: unknown };
    if (!Array.isArray(body.questions) || body.questions.length === 0) {
      res.status(400).json({ error: 'Daftar soal yang akan disimpan kosong.' });
      return;
    }

    const store = loadStore();
    const added: Question[] = [];

    for (const item of body.questions.slice(0, 200)) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      if (!isValidSubject(raw.subject)) continue;

      const stem = typeof raw.stem === 'string' ? raw.stem.trim().slice(0, 4000) : '';
      const optionA = typeof raw.optionA === 'string' ? raw.optionA.trim().slice(0, 1000) : '';
      const optionB = typeof raw.optionB === 'string' ? raw.optionB.trim().slice(0, 1000) : '';
      const optionC = typeof raw.optionC === 'string' ? raw.optionC.trim().slice(0, 1000) : '';
      const optionD = typeof raw.optionD === 'string' ? raw.optionD.trim().slice(0, 1000) : '';
      const correctAnswer = sanitizeOptionKey(raw.correctAnswer);
      const topic =
        typeof raw.topic === 'string' && raw.topic.trim()
          ? raw.topic.trim().slice(0, 80)
          : 'Impor Dokumen';
      const explanation =
        typeof raw.explanation === 'string' ? raw.explanation.trim().slice(0, 2000) : '';
      const sourceType =
        raw.sourceType === 'pdf' || raw.sourceType === 'word' || raw.sourceType === 'manual'
          ? raw.sourceType
          : 'manual';

      if (!stem || !optionA || !optionB || !optionC || !optionD || !correctAnswer) continue;

      const id = `custom_${raw.subject}_${crypto.randomBytes(6).toString('hex')}`;
      const q: Question = {
        id,
        number: 0,
        subject: raw.subject,
        topic,
        stem,
        options: [
          { key: 'A', text: optionA },
          { key: 'B', text: optionB },
          { key: 'C', text: optionC },
          { key: 'D', text: optionD },
        ],
        correctAnswer,
        explanation,
        sourceType,
      };
      store.customQuestions.push(q);
      added.push(q);
    }

    if (added.length === 0) {
      res.status(400).json({ error: 'Tidak ada butir soal valid yang dapat disimpan.' });
      return;
    }

    saveStore(store);
    res.json({
      addedCount: added.length,
      addedQuestions: added,
      subjects: getMergedSubjects(store),
      questions: getMergedQuestionsRecord(store),
    });
  });

  // Edit any question (custom or built-in)
  app.put('/api/teacher/questions/:id', requireTeacherAuth, (req, res) => {
    const targetId = String(req.params.id || '').trim();
    if (!targetId) {
      res.status(400).json({ error: 'ID soal tidak valid.' });
      return;
    }

    const body = req.body as {
      subject?: unknown;
      topic?: unknown;
      stem?: unknown;
      optionA?: unknown;
      optionB?: unknown;
      optionC?: unknown;
      optionD?: unknown;
      correctAnswer?: unknown;
      explanation?: unknown;
    };

    if (!isValidSubject(body.subject)) {
      res.status(400).json({ error: 'Mata pelajaran tidak valid.' });
      return;
    }

    const stem = typeof body.stem === 'string' ? body.stem.trim().slice(0, 4000) : '';
    const optionA = typeof body.optionA === 'string' ? body.optionA.trim().slice(0, 1000) : '';
    const optionB = typeof body.optionB === 'string' ? body.optionB.trim().slice(0, 1000) : '';
    const optionC = typeof body.optionC === 'string' ? body.optionC.trim().slice(0, 1000) : '';
    const optionD = typeof body.optionD === 'string' ? body.optionD.trim().slice(0, 1000) : '';
    const correctAnswer = sanitizeOptionKey(body.correctAnswer);
    const topic =
      typeof body.topic === 'string' && body.topic.trim()
        ? body.topic.trim().slice(0, 80)
        : 'Umum';
    const explanation =
      typeof body.explanation === 'string' ? body.explanation.trim().slice(0, 2000) : '';

    if (!stem || !optionA || !optionB || !optionC || !optionD) {
      res.status(400).json({ error: 'Pertanyaan dan seluruh pilihan A, B, C, D wajib diisi.' });
      return;
    }
    if (!correctAnswer) {
      res.status(400).json({ error: 'Kunci jawaban harus A, B, C, atau D.' });
      return;
    }

    const store = loadStore();
    const editResult = applyQuestionEdit(QUESTIONS, store, targetId, {
      subject: body.subject,
      topic,
      stem,
      optionA,
      optionB,
      optionC,
      optionD,
      correctAnswer,
      explanation,
    });

    if (editResult.ok === false) {
      res.status(404).json({ error: editResult.error });
      return;
    }

    saveStore(store);

    const mergedList = getMergedQuestionsForSubject(store, editResult.updated.subject);
    const savedQuestion = mergedList.find((q) => q.id === targetId) || editResult.updated;

    res.json({
      question: savedQuestion,
      isBuiltin: editResult.isBuiltin,
      subjects: getMergedSubjects(store),
      questions: getMergedQuestionsRecord(store),
      editedBuiltinQuestions: store.editedBuiltinQuestions,
      deletedBuiltinIds: store.deletedBuiltinIds,
    });
  });

  // Restore/merge custom, edited built-in, and deleted built-in questions synced from Firebase Firestore
  app.post('/api/teacher/questions/sync', requireTeacherAuth, (req, res) => {
    const body = req.body as {
      questions?: unknown;
      editedBuiltinQuestions?: unknown;
      deletedBuiltinIds?: unknown;
    };
    if (!Array.isArray(body.questions)) {
      res.status(400).json({ error: 'Format sinkronisasi soal tidak valid.' });
      return;
    }

    const store = loadStore();
    const existingIds = new Set(store.customQuestions.map((q) => q.id));
    let importedCount = 0;

    for (const item of body.questions.slice(0, 500)) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Partial<Question>;
      if (!raw.id || existingIds.has(raw.id)) continue;
      if (!isValidSubject(raw.subject) || !raw.stem || !Array.isArray(raw.options)) continue;
      const correctAnswer = sanitizeOptionKey(raw.correctAnswer);
      if (!correctAnswer || raw.options.length < 4) continue;

      store.customQuestions.push({
        id: String(raw.id).slice(0, 128),
        number: 0,
        subject: raw.subject,
        topic: typeof raw.topic === 'string' && raw.topic.trim() ? raw.topic.trim().slice(0, 80) : 'Tambahan',
        stem: String(raw.stem).trim().slice(0, 4000),
        options: raw.options.slice(0, 4).map((o, idx) => ({
          key: (['A', 'B', 'C', 'D'] as OptionKey[])[idx],
          text: String(o.text || '').trim().slice(0, 1000),
        })),
        correctAnswer,
        explanation: typeof raw.explanation === 'string' ? raw.explanation.slice(0, 2000) : '',
        sourceType:
          raw.sourceType === 'pdf' || raw.sourceType === 'word' || raw.sourceType === 'manual'
            ? raw.sourceType
            : 'manual',
      });
      existingIds.add(raw.id);
      importedCount += 1;
    }

    if (
      body.editedBuiltinQuestions &&
      typeof body.editedBuiltinQuestions === 'object' &&
      !Array.isArray(body.editedBuiltinQuestions)
    ) {
      for (const [id, rawVal] of Object.entries(
        body.editedBuiltinQuestions as Record<string, unknown>
      )) {
        if (!rawVal || typeof rawVal !== 'object') continue;
        if (store.editedBuiltinQuestions[id] || store.deletedBuiltinIds.includes(id)) continue;
        const raw = rawVal as Partial<Question>;
        if (!isValidSubject(raw.subject) || !raw.stem || !Array.isArray(raw.options)) continue;
        const correctAnswer = sanitizeOptionKey(raw.correctAnswer);
        if (!correctAnswer || raw.options.length < 4) continue;

        store.editedBuiltinQuestions[id] = {
          id: String(id).slice(0, 128),
          number: 0,
          subject: raw.subject,
          topic: typeof raw.topic === 'string' && raw.topic.trim() ? raw.topic.trim().slice(0, 80) : 'Umum',
          stem: String(raw.stem).trim().slice(0, 4000),
          options: raw.options.slice(0, 4).map((o, idx) => ({
            key: (['A', 'B', 'C', 'D'] as OptionKey[])[idx],
            text: String(o.text || '').trim().slice(0, 1000),
          })),
          correctAnswer,
          explanation: typeof raw.explanation === 'string' ? raw.explanation.slice(0, 2000) : '',
          sourceType: 'builtin',
        };
        importedCount += 1;
      }
    }

    if (Array.isArray(body.deletedBuiltinIds)) {
      for (const delId of body.deletedBuiltinIds) {
        if (typeof delId === 'string' && delId.trim() && !store.deletedBuiltinIds.includes(delId.trim())) {
          store.deletedBuiltinIds.push(delId.trim());
          delete store.editedBuiltinQuestions[delId.trim()];
          importedCount += 1;
        }
      }
    }

    if (importedCount > 0) {
      saveStore(store);
    }

    res.json({
      importedCount,
      subjects: getMergedSubjects(store),
      questions: getMergedQuestionsRecord(store),
      editedBuiltinQuestions: store.editedBuiltinQuestions,
      deletedBuiltinIds: store.deletedBuiltinIds,
    });
  });

  // Delete any question (custom or built-in, keeping at least 1 per subject)
  app.delete('/api/teacher/questions/:id', requireTeacherAuth, (req, res) => {
    const targetId = String(req.params.id || '').trim();
    const store = loadStore();
    const delResult = applyQuestionDelete(QUESTIONS, store, targetId);
    if (delResult.ok === false) {
      res.status(delResult.status).json({ error: delResult.error });
      return;
    }
    saveStore(store);
    res.json({
      deletedId: targetId,
      isBuiltin: delResult.isBuiltin,
      deletedQuestion: delResult.deletedQuestion,
      subjects: getMergedSubjects(store),
      questions: getMergedQuestionsRecord(store),
      editedBuiltinQuestions: store.editedBuiltinQuestions,
      deletedBuiltinIds: store.deletedBuiltinIds,
    });
  });

  return app;
}
