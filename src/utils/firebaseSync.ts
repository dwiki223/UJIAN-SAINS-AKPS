import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  ExamSubmission,
  OptionKey,
  Question,
  StudentIdentity,
  SubjectId,
} from '../types/exam.ts';

export type RosterSourceType = 'manual' | 'excel' | 'google_sheets' | 'google_drive';

export interface FirestoreWorkspaceState {
  allowRetake?: boolean;
  lastSyncedAt?: string;
  subjectDurations?: Partial<Record<SubjectId, number>>;
  roster: StudentIdentity[];
  submissions: ExamSubmission[];
  customQuestions: Question[];
  editedBuiltinQuestions: Record<string, Question>;
  deletedBuiltinIds: string[];
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function toFirestoreStudentId(nis: string): string {
  const clean = nis.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 72) || 'siswa';
  return `stu_${clean}_${stableHash(nis.trim().toLowerCase())}`.slice(0, 128);
}

export function toFirestoreSubmissionId(id: string): string {
  const clean = id.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(clean) && clean === id.trim()) {
    return clean;
  }
  return `sub_${clean || 'exam'}_${stableHash(id)}`.slice(0, 128);
}

export function toFirestoreQuestionId(id: string): string {
  const clean = id.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(clean) && clean === id.trim()) {
    return clean;
  }
  return `qst_${clean || 'soal'}_${stableHash(id)}`.slice(0, 128);
}

function clampStr(value: string | undefined | null, maxLen: number, fallback = ''): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return fallback.slice(0, maxLen);
  return trimmed.slice(0, maxLen);
}

function clampAllowedSubject(val?: string): SubjectId | 'semua' {
  if (val === 'matematika' || val === 'ipa' || val === 'ips') return val;
  return 'semua';
}

function clampSubject(val?: string): SubjectId {
  if (val === 'matematika' || val === 'ipa' || val === 'ips') return val;
  return 'matematika';
}

function clampOptionKey(val?: string): OptionKey {
  if (val === 'A' || val === 'B' || val === 'C' || val === 'D') return val;
  return 'A';
}

export async function ensureTeacherWorkspaceProfile(
  user: User,
  metrics: {
    allowRetake: boolean;
    totalRosterCount: number;
    totalSubmissionsCount: number;
  }
): Promise<void> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  let existsAlready = false;
  try {
    const snap = await getDoc(ref);
    existsAlready = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const nowIso = new Date().toISOString().slice(0, 40);
  const displayName = clampStr(user.displayName, 100, 'Pengawas Ujian');
  const email = clampStr(user.email, 160, 'pengawas@sekolah.id');
  const totalRosterCount = Math.max(0, Math.min(50000, Math.round(metrics.totalRosterCount)));
  const totalSubmissionsCount = Math.max(
    0,
    Math.min(100000, Math.round(metrics.totalSubmissionsCount))
  );

  if (!existsAlready) {
    try {
      await setDoc(ref, {
        ownerId: uid,
        email,
        displayName,
        allowRetake: Boolean(metrics.allowRetake),
        totalRosterCount,
        totalSubmissionsCount,
        lastSyncedAt: nowIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  } else {
    try {
      await updateDoc(ref, {
        displayName,
        allowRetake: Boolean(metrics.allowRetake),
        totalRosterCount,
        totalSubmissionsCount,
        lastSyncedAt: nowIso,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }
  }
}

export async function loadTeacherFirestoreState(uid: string): Promise<FirestoreWorkspaceState> {
  const userPath = `users/${uid}`;
  const rosterPath = `users/${uid}/roster`;
  const submissionsPath = `users/${uid}/submissions`;
  const questionsPath = `users/${uid}/questions`;

  let allowRetake: boolean | undefined;
  let lastSyncedAt: string | undefined;
  const subjectDurations: Partial<Record<SubjectId, number>> = {};

  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists()) {
      const data = userSnap.data();
      if (typeof data.allowRetake === 'boolean') allowRetake = data.allowRetake;
      if (typeof data.lastSyncedAt === 'string') lastSyncedAt = data.lastSyncedAt;
      if (typeof data.durationMatematika === 'number' && data.durationMatematika >= 1 && data.durationMatematika <= 300) {
        subjectDurations.matematika = Math.round(data.durationMatematika);
      }
      if (typeof data.durationIpa === 'number' && data.durationIpa >= 1 && data.durationIpa <= 300) {
        subjectDurations.ipa = Math.round(data.durationIpa);
      }
      if (typeof data.durationIps === 'number' && data.durationIps >= 1 && data.durationIps <= 300) {
        subjectDurations.ips = Math.round(data.durationIps);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const roster: StudentIdentity[] = [];
  try {
    const rq = query(
      collection(db, rosterPath),
      where('ownerId', '==', uid),
      limit(500)
    );
    const rosterSnap = await getDocs(rq);
    rosterSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.nis === 'string' && typeof d.name === 'string' && typeof d.token === 'string') {
        roster.push({
          nis: d.nis,
          name: d.name,
          className: typeof d.className === 'string' ? d.className : '-',
          token: d.token,
          allowedSubject: clampAllowedSubject(
            typeof d.allowedSubject === 'string' ? d.allowedSubject : undefined
          ),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, rosterPath);
  }

  const submissions: ExamSubmission[] = [];
  try {
    const sq = query(
      collection(db, submissionsPath),
      where('ownerId', '==', uid),
      limit(500)
    );
    const subSnap = await getDocs(sq);
    subSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const subject = clampSubject(typeof d.subject === 'string' ? d.subject : undefined);
      submissions.push({
        id: typeof d.submissionId === 'string' ? d.submissionId : docSnap.id,
        nis: String(d.nis ?? ''),
        studentName: String(d.studentName ?? ''),
        className: String(d.className ?? '-'),
        token: String(d.token ?? ''),
        subject,
        subjectName: String(d.subjectName ?? ''),
        score: Number(d.score ?? 0),
        correctCount: Number(d.correctCount ?? 0),
        wrongCount: Number(d.wrongCount ?? 0),
        unansweredCount: Number(d.unansweredCount ?? 0),
        totalQuestions: Number(d.totalQuestions ?? 1),
        passed: Boolean(d.passed),
        predicate: String(d.predicate ?? 'Cukup'),
        durationSeconds: Number(d.durationSeconds ?? 0),
        violationCount: Number(d.violationCount ?? 0),
        violations: [],
        autoSubmittedByLock: Boolean(d.autoSubmittedByLock),
        submittedAt: String(d.submittedAt ?? new Date().toISOString()),
        answers: {},
        review: [],
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, submissionsPath);
  }

  const customQuestions: Question[] = [];
  const editedBuiltinQuestions: Record<string, Question> = {};
  const deletedBuiltinIds: string[] = [];
  try {
    const qq = query(
      collection(db, questionsPath),
      where('ownerId', '==', uid),
      limit(500)
    );
    const qSnap = await getDocs(qq);
    qSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const qId = typeof d.questionId === 'string' && d.questionId ? d.questionId : docSnap.id;

      if (d.sourceType === 'builtin_deleted') {
        if (!deletedBuiltinIds.includes(qId)) {
          deletedBuiltinIds.push(qId);
        }
        return;
      }

      if (typeof d.stem !== 'string' || typeof d.optionA !== 'string') {
        return;
      }

      const sourceType =
        d.sourceType === 'builtin' ||
        d.sourceType === 'pdf' ||
        d.sourceType === 'word' ||
        d.sourceType === 'manual'
          ? d.sourceType
          : 'manual';

      const parsedQuestion: Question = {
        id: qId,
        number: 0,
        subject: clampSubject(typeof d.subject === 'string' ? d.subject : undefined),
        topic: typeof d.topic === 'string' && d.topic ? d.topic : 'Tambahan',
        stem: d.stem,
        options: [
          { key: 'A', text: String(d.optionA ?? '') },
          { key: 'B', text: String(d.optionB ?? '') },
          { key: 'C', text: String(d.optionC ?? '') },
          { key: 'D', text: String(d.optionD ?? '') },
        ],
        correctAnswer: clampOptionKey(
          typeof d.correctAnswer === 'string' ? d.correctAnswer : undefined
        ),
        explanation: typeof d.explanation === 'string' ? d.explanation : '',
        sourceType,
      };

      if (sourceType === 'builtin') {
        editedBuiltinQuestions[qId] = parsedQuestion;
      } else {
        customQuestions.push(parsedQuestion);
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, questionsPath);
  }

  return {
    allowRetake,
    lastSyncedAt,
    subjectDurations: Object.keys(subjectDurations).length > 0 ? subjectDurations : undefined,
    roster,
    submissions,
    customQuestions,
    editedBuiltinQuestions,
    deletedBuiltinIds,
  };
}

export async function syncRosterToFirestore(
  user: User,
  roster: StudentIdentity[],
  sourceType: RosterSourceType,
  sourceLabel: string,
  replaceAll: boolean,
  allowRetake = true
): Promise<number> {
  const uid = user.uid;
  const rosterPath = `users/${uid}/roster`;

  await ensureTeacherWorkspaceProfile(user, {
    allowRetake,
    totalRosterCount: roster.length,
    totalSubmissionsCount: 0,
  });

  const existingById = new Map<string, Record<string, unknown>>();
  try {
    const snap = await getDocs(
      query(collection(db, rosterPath), where('ownerId', '==', uid), limit(500))
    );
    snap.forEach((docSnap) => {
      existingById.set(docSnap.id, docSnap.data());
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, rosterPath);
  }

  const desiredIds = new Set<string>();
  let batch = writeBatch(db);
  let batchOps = 0;
  let written = 0;

  const commitIfNeeded = async (force = false) => {
    if (batchOps >= 400 || (force && batchOps > 0)) {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, rosterPath);
      }
      batch = writeBatch(db);
      batchOps = 0;
    }
  };

  const cleanSourceLabel = clampStr(sourceLabel, 160, 'Portal Pengawas');

  for (const s of roster) {
    const docId = toFirestoreStudentId(s.nis);
    desiredIds.add(docId);
    const ref = doc(db, rosterPath, docId);
    const nis = clampStr(s.nis, 32, 'SISWA');
    const name = clampStr(s.name, 80, 'Peserta');
    const className = clampStr(s.className, 24, '-');
    const token = clampStr(s.token, 32, 'TOKEN');
    const allowedSubject = clampAllowedSubject(s.allowedSubject);

    const prev = existingById.get(docId);
    if (!prev) {
      batch.set(ref, {
        ownerId: uid,
        nis,
        name,
        className,
        token,
        allowedSubject,
        sourceType,
        sourceLabel: cleanSourceLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batchOps += 1;
      written += 1;
    } else {
      const changed =
        prev.nis !== nis ||
        prev.name !== name ||
        prev.className !== className ||
        prev.token !== token ||
        prev.allowedSubject !== allowedSubject ||
        prev.sourceType !== sourceType ||
        prev.sourceLabel !== cleanSourceLabel;
      if (changed) {
        batch.update(ref, {
          nis,
          name,
          className,
          token,
          allowedSubject,
          sourceType,
          sourceLabel: cleanSourceLabel,
          updatedAt: serverTimestamp(),
        });
        batchOps += 1;
        written += 1;
      }
    }
    await commitIfNeeded();
  }

  if (replaceAll) {
    for (const existingId of existingById.keys()) {
      if (!desiredIds.has(existingId)) {
        batch.delete(doc(db, rosterPath, existingId));
        batchOps += 1;
        written += 1;
        await commitIfNeeded();
      }
    }
  }

  await commitIfNeeded(true);
  return written;
}

export async function deleteRosterStudentFromFirestore(uid: string, nis: string): Promise<void> {
  const docId = toFirestoreStudentId(nis);
  const path = `users/${uid}/roster/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'roster', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncSubmissionsToFirestore(
  user: User,
  submissions: ExamSubmission[]
): Promise<number> {
  if (submissions.length === 0) return 0;
  const uid = user.uid;
  const submissionsPath = `users/${uid}/submissions`;

  const existingIds = new Set<string>();
  try {
    const snap = await getDocs(
      query(collection(db, submissionsPath), where('ownerId', '==', uid), limit(500))
    );
    snap.forEach((docSnap) => existingIds.add(docSnap.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, submissionsPath);
  }

  let batch = writeBatch(db);
  let batchOps = 0;
  let createdCount = 0;

  for (const sub of submissions) {
    const docId = toFirestoreSubmissionId(sub.id);
    if (existingIds.has(docId)) continue;

    const ref = doc(db, submissionsPath, docId);
    batch.set(ref, {
      ownerId: uid,
      submissionId: docId,
      nis: clampStr(sub.nis, 32, 'SISWA'),
      studentName: clampStr(sub.studentName, 80, 'Peserta'),
      className: clampStr(sub.className, 24, '-'),
      token: clampStr(sub.token, 32, 'TOKEN'),
      subject: clampSubject(sub.subject),
      subjectName: clampStr(sub.subjectName, 60, 'Mata Pelajaran'),
      score: Math.max(0, Math.min(100, Number(sub.score) || 0)),
      correctCount: Math.max(0, Math.min(500, Math.round(sub.correctCount || 0))),
      wrongCount: Math.max(0, Math.min(500, Math.round(sub.wrongCount || 0))),
      unansweredCount: Math.max(0, Math.min(500, Math.round(sub.unansweredCount || 0))),
      totalQuestions: Math.max(1, Math.min(500, Math.round(sub.totalQuestions || 1))),
      passed: Boolean(sub.passed),
      predicate: clampStr(sub.predicate, 32, 'Cukup'),
      durationSeconds: Math.max(0, Math.min(86400, Math.round(sub.durationSeconds || 0))),
      violationCount: Math.max(0, Math.min(1000, Math.round(sub.violationCount || 0))),
      autoSubmittedByLock: Boolean(sub.autoSubmittedByLock),
      submittedAt: clampStr(sub.submittedAt, 40, new Date().toISOString()),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batchOps += 1;
    createdCount += 1;

    if (batchOps >= 400) {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, submissionsPath);
      }
      batch = writeBatch(db);
      batchOps = 0;
    }
  }

  if (batchOps > 0) {
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, submissionsPath);
    }
  }

  return createdCount;
}

function buildFirestoreQuestionFields(q: Question) {
  const optMap = new Map(q.options.map((o) => [o.key, o.text]));
  const sourceType =
    q.sourceType === 'builtin' ||
    q.sourceType === 'pdf' ||
    q.sourceType === 'word' ||
    q.sourceType === 'manual'
      ? q.sourceType
      : 'manual';

  return {
    subject: clampSubject(q.subject),
    topic: clampStr(q.topic, 80, 'Tambahan'),
    stem: clampStr(q.stem, 4000, 'Pertanyaan'),
    optionA: clampStr(optMap.get('A'), 1000, 'Pilihan A'),
    optionB: clampStr(optMap.get('B'), 1000, 'Pilihan B'),
    optionC: clampStr(optMap.get('C'), 1000, 'Pilihan C'),
    optionD: clampStr(optMap.get('D'), 1000, 'Pilihan D'),
    correctAnswer: clampOptionKey(q.correctAnswer),
    explanation: clampStr(q.explanation, 2000, ''),
    sourceType,
  };
}

export async function syncCustomQuestionsToFirestore(
  user: User,
  questions: Question[],
  allowRetake = true
): Promise<number> {
  if (questions.length === 0) return 0;
  const uid = user.uid;
  const questionsPath = `users/${uid}/questions`;

  await ensureTeacherWorkspaceProfile(user, {
    allowRetake,
    totalRosterCount: 0,
    totalSubmissionsCount: 0,
  });

  const existingById = new Map<string, Record<string, unknown>>();
  try {
    const snap = await getDocs(
      query(collection(db, questionsPath), where('ownerId', '==', uid), limit(500))
    );
    snap.forEach((docSnap) => existingById.set(docSnap.id, docSnap.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, questionsPath);
  }

  let batch = writeBatch(db);
  let batchOps = 0;
  let writtenCount = 0;

  for (const q of questions) {
    const docId = toFirestoreQuestionId(q.id);
    const fields = buildFirestoreQuestionFields(q);
    const prev = existingById.get(docId);
    const ref = doc(db, questionsPath, docId);

    if (!prev) {
      batch.set(ref, {
        ownerId: uid,
        questionId: docId,
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batchOps += 1;
      writtenCount += 1;
    } else {
      const changed =
        prev.subject !== fields.subject ||
        prev.topic !== fields.topic ||
        prev.stem !== fields.stem ||
        prev.optionA !== fields.optionA ||
        prev.optionB !== fields.optionB ||
        prev.optionC !== fields.optionC ||
        prev.optionD !== fields.optionD ||
        prev.correctAnswer !== fields.correctAnswer ||
        prev.explanation !== fields.explanation ||
        prev.sourceType !== fields.sourceType;
      if (changed) {
        batch.update(ref, {
          ...fields,
          updatedAt: serverTimestamp(),
        });
        batchOps += 1;
        writtenCount += 1;
      }
    }

    if (batchOps >= 400) {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, questionsPath);
      }
      batch = writeBatch(db);
      batchOps = 0;
    }
  }

  if (batchOps > 0) {
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, questionsPath);
    }
  }

  return writtenCount;
}

export async function upsertQuestionToFirestore(
  user: User,
  question: Question,
  allowRetake = true
): Promise<void> {
  const uid = user.uid;
  const docId = toFirestoreQuestionId(question.id);
  const path = `users/${uid}/questions/${docId}`;

  await ensureTeacherWorkspaceProfile(user, {
    allowRetake,
    totalRosterCount: 0,
    totalSubmissionsCount: 0,
  });

  const fields = buildFirestoreQuestionFields(question);
  const ref = doc(db, 'users', uid, 'questions', docId);

  let existsAlready = false;
  try {
    const snap = await getDoc(ref);
    existsAlready = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!existsAlready) {
    try {
      await setDoc(ref, {
        ownerId: uid,
        questionId: docId,
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(ref, {
        ...fields,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function markBuiltinQuestionDeletedInFirestore(
  user: User,
  questionId: string,
  subject: SubjectId,
  allowRetake = true
): Promise<void> {
  const uid = user.uid;
  const docId = toFirestoreQuestionId(questionId);
  const path = `users/${uid}/questions/${docId}`;

  await ensureTeacherWorkspaceProfile(user, {
    allowRetake,
    totalRosterCount: 0,
    totalSubmissionsCount: 0,
  });

  const ref = doc(db, 'users', uid, 'questions', docId);
  let existsAlready = false;
  try {
    const snap = await getDoc(ref);
    existsAlready = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  const tombstoneFields = {
    subject: clampSubject(subject),
    topic: 'Dihapus',
    stem: 'DELETED',
    optionA: 'DELETED',
    optionB: 'DELETED',
    optionC: 'DELETED',
    optionD: 'DELETED',
    correctAnswer: 'A' as const,
    explanation: '',
    sourceType: 'builtin_deleted' as const,
  };

  if (!existsAlready) {
    try {
      await setDoc(ref, {
        ownerId: uid,
        questionId: docId,
        ...tombstoneFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(ref, {
        ...tombstoneFields,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function deleteCustomQuestionFromFirestore(
  uid: string,
  questionId: string
): Promise<void> {
  const docId = toFirestoreQuestionId(questionId);
  const path = `users/${uid}/questions/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'questions', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncQuestionBankStateToFirestore(
  user: User,
  params: {
    customQuestions: Question[];
    editedBuiltinQuestions: Record<string, Question>;
    deletedBuiltinIds: string[];
  },
  allowRetake = true
): Promise<void> {
  const toUpsert: Question[] = [
    ...params.customQuestions,
    ...Object.values(params.editedBuiltinQuestions),
  ];

  if (toUpsert.length > 0) {
    await syncCustomQuestionsToFirestore(user, toUpsert, allowRetake);
  }

  for (const delId of params.deletedBuiltinIds) {
    const inferredSubject: SubjectId = delId.startsWith('ipa-')
      ? 'ipa'
      : delId.startsWith('ips-')
      ? 'ips'
      : 'matematika';
    await markBuiltinQuestionDeletedInFirestore(user, delId, inferredSubject, allowRetake);
  }
}

export async function updateRetakeSettingInFirestore(
  user: User,
  allowRetake: boolean
): Promise<void> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await ensureTeacherWorkspaceProfile(user, {
        allowRetake,
        totalRosterCount: 0,
        totalSubmissionsCount: 0,
      });
      return;
    }
    await updateDoc(ref, {
      allowRetake: Boolean(allowRetake),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function updateSubjectDurationsInFirestore(
  user: User,
  durations: Record<SubjectId, number>,
  allowRetake = true
): Promise<void> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const clampMin = (n: number, fallback: number) =>
    Number.isFinite(n) ? Math.max(1, Math.min(300, Math.round(n))) : fallback;

  const payload = {
    durationMatematika: clampMin(durations.matematika, 45),
    durationIpa: clampMin(durations.ipa, 60),
    durationIps: clampMin(durations.ips, 60),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await ensureTeacherWorkspaceProfile(user, {
        allowRetake,
        totalRosterCount: 0,
        totalSubmissionsCount: 0,
      });
    }
    await updateDoc(ref, {
      ...payload,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function deleteSubmissionFromFirestore(
  uid: string,
  submissionId: string
): Promise<void> {
  const docId = toFirestoreSubmissionId(submissionId);
  const path = `users/${uid}/submissions/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'submissions', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteSubmissionsBatchFromFirestore(
  uid: string,
  submissionIds: string[]
): Promise<number> {
  if (submissionIds.length === 0) return 0;
  const submissionsPath = `users/${uid}/submissions`;

  let batch = writeBatch(db);
  let batchOps = 0;
  let deletedCount = 0;

  for (const id of submissionIds) {
    const docId = toFirestoreSubmissionId(id);
    batch.delete(doc(db, submissionsPath, docId));
    batchOps += 1;
    deletedCount += 1;

    if (batchOps >= 400) {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, submissionsPath);
      }
      batch = writeBatch(db);
      batchOps = 0;
    }
  }

  if (batchOps > 0) {
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, submissionsPath);
    }
  }

  return deletedCount;
}
