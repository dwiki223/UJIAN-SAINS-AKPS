import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { QUESTIONS, SUBJECTS, getPublicQuestions } from './src/data/questions.ts';
import type {
  ExamSubmission,
  OptionKey,
  StudentIdentity,
  SubjectId,
  ViolationEvent,
  ViolationType,
} from './src/types/exam.ts';
import {
  gradeExamSubmission,
  normalizeAllowedSubject,
  normalizeText,
  normalizeToken,
  verifyStudentToken,
} from './src/utils/examLogic.ts';
import {
  generateResultsReportBuffer,
  generateRosterTemplateBuffer,
  parseRosterFile,
} from './src/utils/excelService.ts';
import { loadStore, saveStore } from './src/utils/store.ts';

const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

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

function hashPasscode(passcode: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPasscodeAgainstRecord(
  passcode: string,
  record: { salt: string; hash: string }
): boolean {
  const { hash } = hashPasscode(passcode, record.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(record.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyEnvPasscode(candidate: string, envPasscode: string): boolean {
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(envPasscode).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractBearer(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice('Bearer '.length).trim();
}

function requireTeacherAuth(req: Request, res: Response, next: NextFunction): void {
  const raw = extractBearer(req);
  if (!raw) {
    res.status(401).json({ error: 'Sesi pengawas diperlukan.' });
    return;
  }
  const payload = verifySignedToken(raw);
  if (!payload || payload.role !== 'teacher') {
    res.status(401).json({ error: 'Sesi pengawas tidak valid atau telah kedaluwarsa.' });
    return;
  }
  next();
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
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: unknown };
    return typeof raw.projectId === 'string' && raw.projectId.trim() ? raw.projectId.trim() : null;
  } catch {
    return null;
  }
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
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
): Promise<{ uid: string; email: string; name: string } | null> {
  const projectId = getFirebaseProjectId();
  if (!projectId) return null;

  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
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

    if (header.alg !== 'RS256' || !header.kid) return null;
    const certs = await fetchFirebasePublicCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signatureValid = verifier.verify(cert, Buffer.from(sigB64, 'base64url'));
    if (!signatureValid) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      typeof payload.iat !== 'number' ||
      payload.iat > nowSec + 120 ||
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      payload.email_verified !== true
    ) {
      return null;
    }

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : '',
    };
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Public subjects metadata (never leaks answer keys)
  app.get('/api/subjects', (_req, res) => {
    res.json({ subjects: SUBJECTS });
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

    const subjectMeta = SUBJECTS.find((s) => s.id === subject)!;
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
      questions: getPublicQuestions(subject),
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

    const subjectQuestions = QUESTIONS[session.subject];
    const subjectMeta = SUBJECTS.find((s) => s.id === session.subject)!;
    const grading = gradeExamSubmission(
      subjectQuestions,
      cleanAnswers,
      subjectMeta.passingScore
    );

    const store = loadStore();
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

  // Teacher / Proctor Auth Status
  app.get('/api/teacher/auth-status', (_req, res) => {
    const envPasscode = (process.env.PROCTOR_PASSCODE || '').trim();
    const store = loadStore();
    res.json({
      hasPasscode: Boolean(envPasscode) || Boolean(store.passcodeRecord),
      usesEnvPasscode: Boolean(envPasscode),
    });
  });

  // First-run passcode bootstrap (locks permanently once claimed or env configured)
  app.post('/api/teacher/setup-passcode', (req, res) => {
    const envPasscode = (process.env.PROCTOR_PASSCODE || '').trim();
    const store = loadStore();
    if (envPasscode || store.passcodeRecord) {
      res.status(409).json({ error: 'Kode sandi pengawas sudah dikonfigurasi.' });
      return;
    }

    const body = req.body as { passcode?: unknown };
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    if (passcode.length < 4 || passcode.length > 64) {
      res.status(400).json({ error: 'Kode sandi minimal 4 karakter dan maksimal 64 karakter.' });
      return;
    }

    store.passcodeRecord = {
      ...hashPasscode(passcode),
      createdAt: new Date().toISOString(),
    };
    saveStore(store);

    const token = signToken({
      role: 'teacher',
      exp: Date.now() + 8 * 60 * 60 * 1000,
    });
    res.json({ token });
  });

  // Teacher login
  app.post('/api/teacher/login', (req, res) => {
    const body = req.body as { passcode?: unknown };
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    if (!passcode) {
      res.status(400).json({ error: 'Kode sandi pengawas wajib diisi.' });
      return;
    }

    const envPasscode = (process.env.PROCTOR_PASSCODE || '').trim();
    const store = loadStore();

    let valid = false;
    if (envPasscode) {
      valid = verifyEnvPasscode(passcode, envPasscode);
    } else if (store.passcodeRecord) {
      valid = verifyPasscodeAgainstRecord(passcode, store.passcodeRecord);
    } else {
      res.status(409).json({ error: 'Kode sandi pengawas belum diatur.' });
      return;
    }

    if (!valid) {
      res.status(401).json({ error: 'Kode sandi pengawas salah.' });
      return;
    }

    const token = signToken({
      role: 'teacher',
      exp: Date.now() + 8 * 60 * 60 * 1000,
    });
    res.json({ token });
  });

  // Teacher Google Firebase Authentication login
  app.post('/api/teacher/google-login', async (req, res) => {
    const raw = extractBearer(req);
    if (!raw) {
      res.status(401).json({ error: 'Token identitas Google Firebase diperlukan.' });
      return;
    }

    const verified = await verifyFirebaseIdToken(raw);
    if (!verified) {
      res.status(401).json({
        error: 'Token Google Firebase tidak valid atau email belum terverifikasi.',
      });
      return;
    }

    const token = signToken({
      role: 'teacher',
      exp: Date.now() + 8 * 60 * 60 * 1000,
    });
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
    const totalStudents = store.roster.length;
    const totalSubmissions = store.submissions.length;
    const averageScore =
      totalSubmissions > 0
        ? Math.round(
            (store.submissions.reduce((sum, s) => sum + s.score, 0) / totalSubmissions) * 10
          ) / 10
        : 0;
    const totalViolations = store.submissions.reduce((sum, s) => sum + s.violationCount, 0);

    res.json({
      roster: store.roster,
      isCustomRoster: store.isCustomRoster,
      allowRetake: store.allowRetake,
      submissions: store.submissions,
      stats: {
        totalStudents,
        totalSubmissions,
        averageScore,
        totalViolations,
      },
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
    res.json({ allowRetake: store.allowRetake, submissionsCount: store.submissions.length });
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
    res.json({ subjects: SUBJECTS, questions: QUESTIONS });
  });

  // Vite dev middleware or static dist serving
  const distDir = path.resolve(process.cwd(), 'dist');
  if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server UjianPintar berjalan di http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Gagal menjalankan server:', err);
  process.exit(1);
});
