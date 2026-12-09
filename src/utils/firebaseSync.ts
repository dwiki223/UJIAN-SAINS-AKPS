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
import type { ExamSubmission, StudentIdentity, SubjectId } from '../types/exam.ts';

export type RosterSourceType = 'manual' | 'excel' | 'google_sheets' | 'google_drive';

export interface FirestoreWorkspaceState {
  allowRetake?: boolean;
  lastSyncedAt?: string;
  roster: StudentIdentity[];
  submissions: ExamSubmission[];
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

function clampStr(value: string | undefined | null, maxLen: number, fallback = ''): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return fallback.slice(0, maxLen);
  return trimmed.slice(0, maxLen);
}

function clampAllowedSubject(val?: string): SubjectId | 'semua' {
  if (val === 'matematika' || val === 'ipa' || val === 'ips') return val;
  return 'semua';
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

  let allowRetake: boolean | undefined;
  let lastSyncedAt: string | undefined;

  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists()) {
      const data = userSnap.data();
      if (typeof data.allowRetake === 'boolean') allowRetake = data.allowRetake;
      if (typeof data.lastSyncedAt === 'string') lastSyncedAt = data.lastSyncedAt;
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
      const subject =
        d.subject === 'matematika' || d.subject === 'ipa' || d.subject === 'ips'
          ? d.subject
          : 'matematika';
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

  return { allowRetake, lastSyncedAt, roster, submissions };
}

export async function syncRosterToFirestore(
  user: User,
  roster: StudentIdentity[],
  sourceType: RosterSourceType,
  sourceLabel: string,
  replaceAll: boolean
): Promise<number> {
  const uid = user.uid;
  const rosterPath = `users/${uid}/roster`;

  await ensureTeacherWorkspaceProfile(user, {
    allowRetake: true,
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
  const ops: Array<() => void> = [];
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
  void ops;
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
      subject:
        sub.subject === 'matematika' || sub.subject === 'ipa' || sub.subject === 'ips'
          ? sub.subject
          : 'matematika',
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

export async function updateRetakeSettingInFirestore(
  user: User,
  allowRetake: boolean
): Promise<void> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      allowRetake: Boolean(allowRetake),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}
