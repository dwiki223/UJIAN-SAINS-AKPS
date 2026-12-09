import fs from 'node:fs';
import path from 'node:path';
import type {
  ExamSubmission,
  Question,
  StudentIdentity,
  SubjectId,
  ViolationEvent,
} from '../types/exam.ts';

export interface PasscodeRecord {
  salt: string;
  hash: string;
  createdAt: string;
}

export interface ExamStoreData {
  roster: StudentIdentity[];
  isCustomRoster: boolean;
  allowRetake: boolean;
  passcodeRecord: PasscodeRecord | null;
  submissions: ExamSubmission[];
  activeViolations: Record<string, ViolationEvent[]>;
  customQuestions: Question[];
  editedBuiltinQuestions: Record<string, Question>;
  deletedBuiltinIds: string[];
  subjectDurations: Partial<Record<SubjectId, number>>;
}

const SEED_ROSTER: StudentIdentity[] = [
  {
    nis: '2026001',
    name: 'Ahmad Fauzan',
    className: '8A',
    token: 'UJIAN-8A01',
    allowedSubject: 'semua',
  },
  {
    nis: '2026002',
    name: 'Siti Nurhaliza',
    className: '8A',
    token: 'UJIAN-8A02',
    allowedSubject: 'semua',
  },
  {
    nis: '2026003',
    name: 'Budi Santoso',
    className: '8B',
    token: 'UJIAN-8B03',
    allowedSubject: 'semua',
  },
  {
    nis: '2026004',
    name: 'Dewi Lestari',
    className: '8B',
    token: 'UJIAN-8B04',
    allowedSubject: 'semua',
  },
  {
    nis: '2026005',
    name: 'Dimas Pratama',
    className: '9A',
    token: 'UJIAN-9A05',
    allowedSubject: 'semua',
  },
  {
    nis: '2026006',
    name: 'Putri Ayu Wulandari',
    className: '9A',
    token: 'UJIAN-9A06',
    allowedSubject: 'semua',
  },
  {
    nis: '2026007',
    name: 'Rafi Akbar',
    className: '9B',
    token: 'MTK-9B07',
    allowedSubject: 'matematika',
  },
  {
    nis: '2026008',
    name: 'Nadia Kusuma',
    className: '9C',
    token: 'IPA-9C08',
    allowedSubject: 'ipa',
  },
];

const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NOW_REGION
);
const DATA_DIR = IS_SERVERLESS
  ? path.join('/tmp', 'ujianpintar-data')
  : path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'exam-store.json');

let memoryStoreFallback: ExamStoreData | null = null;

function sanitizeStoredDurations(raw: unknown): Partial<Record<SubjectId, number>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<SubjectId, number>> = {};
  for (const subject of ['matematika', 'ipa', 'ips'] as const) {
    const val = obj[subject];
    if (typeof val === 'number' && Number.isFinite(val)) {
      const rounded = Math.round(val);
      if (rounded >= 1 && rounded <= 300) {
        out[subject] = rounded;
      }
    }
  }
  return out;
}

function createDefaultStore(): ExamStoreData {
  return {
    roster: [...SEED_ROSTER],
    isCustomRoster: false,
    allowRetake: true,
    passcodeRecord: null,
    submissions: [],
    activeViolations: {},
    customQuestions: [],
    editedBuiltinQuestions: {},
    deletedBuiltinIds: [],
    subjectDurations: {},
  };
}

export function getStoreDataDir(): string {
  return DATA_DIR;
}

export function loadStore(): ExamStoreData {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      if (memoryStoreFallback) {
        return memoryStoreFallback;
      }
      const initial = createDefaultStore();
      saveStore(initial);
      return initial;
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ExamStoreData>;
    return {
      roster: Array.isArray(parsed.roster) ? parsed.roster : [...SEED_ROSTER],
      isCustomRoster: Boolean(parsed.isCustomRoster),
      allowRetake: typeof parsed.allowRetake === 'boolean' ? parsed.allowRetake : true,
      passcodeRecord: parsed.passcodeRecord ?? null,
      submissions: Array.isArray(parsed.submissions) ? parsed.submissions : [],
      activeViolations:
        parsed.activeViolations && typeof parsed.activeViolations === 'object'
          ? parsed.activeViolations
          : {},
      customQuestions: Array.isArray(parsed.customQuestions) ? parsed.customQuestions : [],
      editedBuiltinQuestions:
        parsed.editedBuiltinQuestions &&
        typeof parsed.editedBuiltinQuestions === 'object' &&
        !Array.isArray(parsed.editedBuiltinQuestions)
          ? parsed.editedBuiltinQuestions
          : {},
      deletedBuiltinIds: Array.isArray(parsed.deletedBuiltinIds)
        ? parsed.deletedBuiltinIds.filter((id): id is string => typeof id === 'string')
        : [],
      subjectDurations: sanitizeStoredDurations(parsed.subjectDurations),
    };
  } catch {
    const fallback = createDefaultStore();
    saveStore(fallback);
    return fallback;
  }
}

export function saveStore(data: ExamStoreData): void {
  memoryStoreFallback = data;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // Keep memoryStoreFallback updated when disk is read-only
  }
}
