import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FolderOpen,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  formatFirestoreErrorMessage,
  subscribeFirebaseConnection,
  testConnection,
  type FirebaseConnectionState,
} from '../firebase.ts';
import type {
  ExamSubmission,
  Question,
  StudentIdentity,
  SubjectId,
  SubjectMeta,
} from '../types/exam.ts';
import { formatDuration } from '../utils/examLogic.ts';
import {
  deleteRosterStudentFromFirestore,
  ensureTeacherWorkspaceProfile,
  loadTeacherFirestoreState,
  syncQuestionBankStateToFirestore,
  syncRosterToFirestore,
  syncSubmissionsToFirestore,
  updateRetakeSettingInFirestore,
  type RosterSourceType,
} from '../utils/firebaseSync.ts';
import {
  createGoogleSheetExamReport,
  uploadExcelReportToDrive,
} from '../utils/googleWorkspace.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';
import {
  GoogleDrivePickerModal,
  WorkspaceConfirmModal,
} from './GoogleWorkspaceModal.tsx';
import { QuestionBankTab } from './QuestionBankTab.tsx';

interface TeacherPortalProps {
  teacherToken: string | null;
  onAuthenticated: (token: string) => void;
  authReady: boolean;
  firebaseUser: User | null;
  workspaceAccessToken: string | null;
  autoLoginBusy: boolean;
  googleAuthError: string | null;
  onConnectGoogle: () => Promise<{
    user: User;
    accessToken: string | null;
    serverToken?: string;
  }>;
  onContinueCurrentGoogle: () => Promise<{
    user: User;
    serverToken: string;
  }>;
  onDisconnectGoogle: () => void;
  onQuestionsChanged: () => void;
}

interface DashboardStats {
  totalStudents: number;
  totalSubmissions: number;
  averageScore: number;
  totalViolations: number;
}

type TeacherTab = 'results' | 'roster' | 'questions';

type PendingWorkspaceExport =
  | {
      kind: 'sheets';
      title: string;
      rows: ExamSubmission[];
    }
  | {
      kind: 'drive_xlsx';
      filename: string;
      rows: ExamSubmission[];
      subjectFilter: 'semua' | SubjectId;
    };

export const TeacherPortal: React.FC<TeacherPortalProps> = ({
  teacherToken,
  onAuthenticated,
  authReady,
  firebaseUser,
  workspaceAccessToken,
  autoLoginBusy,
  googleAuthError,
  onConnectGoogle,
  onContinueCurrentGoogle,
  onDisconnectGoogle,
  onQuestionsChanged,
}) => {
  const [authStatus, setAuthStatus] = useState<{
    loading: boolean;
    hasPasscode: boolean;
    usesEnvPasscode: boolean;
  }>({ loading: true, hasPasscode: true, usesEnvPasscode: false });
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [googleSigningIn, setGoogleSigningIn] = useState(false);

  const [activeTab, setActiveTab] = useState<TeacherTab>('results');
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  const [roster, setRoster] = useState<StudentIdentity[]>([]);
  const [submissions, setSubmissions] = useState<ExamSubmission[]>([]);
  const [allowRetake, setAllowRetake] = useState(true);
  const [isCustomRoster, setIsCustomRoster] = useState(false);
  const [stats, setStats] = useState<DashboardStats>({
    totalStudents: 0,
    totalSubmissions: 0,
    averageScore: 0,
    totalViolations: 0,
  });

  // Firebase & Google Workspace sync state
  const [syncingFirebase, setSyncingFirebase] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [firebaseSyncError, setFirebaseSyncError] = useState<string | null>(null);
  const [firebaseConnState, setFirebaseConnState] = useState<FirebaseConnectionState>({
    status: 'checking',
    detail: 'Memeriksa koneksi Firestore...',
  });
  const [driveModalOpen, setDriveModalOpen] = useState(false);
  const [pendingExport, setPendingExport] = useState<PendingWorkspaceExport | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [lastSheetUrl, setLastSheetUrl] = useState<string | null>(null);

  // Filters & actions
  const [subjectFilter, setSubjectFilter] = useState<'semua' | SubjectId>('semua');
  const [resultSearch, setResultSearch] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [uploadMode, setUploadMode] = useState<'replace' | 'merge'>('replace');
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [selectedSubmission, setSelectedSubmission] = useState<ExamSubmission | null>(null);

  // Add student form
  const [newNis, setNewNis] = useState('');
  const [newName, setNewName] = useState('');
  const [newClass, setNewClass] = useState('');
  const [newToken, setNewToken] = useState('');
  const [newAllowedSubject, setNewAllowedSubject] = useState<'semua' | SubjectId>('semua');

  // Question bank state
  const [bankData, setBankData] = useState<{
    subjects: SubjectMeta[];
    questions: Record<SubjectId, Question[]>;
    editedBuiltinQuestions: Record<string, Question>;
    deletedBuiltinIds: string[];
  } | null>(null);

  useEffect(() => {
    return subscribeFirebaseConnection(setFirebaseConnState);
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/teacher/auth-status')
      .then((res) => res.json())
      .then((data: { hasPasscode: boolean; usesEnvPasscode: boolean }) => {
        if (active) {
          setAuthStatus({
            loading: false,
            hasPasscode: Boolean(data.hasPasscode),
            usesEnvPasscode: Boolean(data.usesEnvPasscode),
          });
        }
      })
      .catch(() => {
        if (active) {
          setAuthStatus({ loading: false, hasPasscode: true, usesEnvPasscode: false });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const syncWithFirebaseAccount = useCallback(
    async (
      user: User,
      serverData: {
        roster: StudentIdentity[];
        submissions: ExamSubmission[];
        allowRetake: boolean;
        isCustomRoster: boolean;
      },
      serverBankState: {
        questions: Record<SubjectId, Question[]>;
        editedBuiltinQuestions: Record<string, Question>;
        deletedBuiltinIds: string[];
      } | null,
      activeServerToken: string
    ) => {
      if (!user.emailVerified) {
        setFirebaseSyncError('Email akun Google Anda belum terverifikasi untuk akses Firestore.');
        return;
      }
      setSyncingFirebase(true);
      setFirebaseSyncError(null);
      try {
        const fsState = await loadTeacherFirestoreState(user.uid);

        let effectiveRoster = serverData.roster;
        let effectiveAllowRetake = serverData.allowRetake;

        // If server has no custom roster yet but Firebase has saved roster, restore to server
        if (!serverData.isCustomRoster && fsState.roster.length > 0) {
          const syncRes = await fetch('/api/teacher/roster/sync', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${activeServerToken}`,
            },
            body: JSON.stringify({ students: fsState.roster, mode: 'replace' }),
          });
          if (syncRes.ok) {
            const syncData = (await syncRes.json()) as { roster: StudentIdentity[] };
            effectiveRoster = syncData.roster;
            setRoster(syncData.roster);
            setIsCustomRoster(true);
            setStats((prev) => ({ ...prev, totalStudents: syncData.roster.length }));
          }
        } else if (serverData.roster.length > 0 && fsState.roster.length === 0) {
          await syncRosterToFirestore(
            user,
            serverData.roster,
            serverData.isCustomRoster ? 'excel' : 'manual',
            'Data Awal UjianPintar',
            false,
            serverData.allowRetake
          );
        }

        if (typeof fsState.allowRetake === 'boolean' && !serverData.isCustomRoster) {
          effectiveAllowRetake = fsState.allowRetake;
        }

        // Sync custom, edited built-in, and deleted built-in questions bi-directionally between Firestore and server store
        const hasCloudQuestionMutations =
          fsState.customQuestions.length > 0 ||
          Object.keys(fsState.editedBuiltinQuestions).length > 0 ||
          fsState.deletedBuiltinIds.length > 0;

        if (hasCloudQuestionMutations) {
          const qSyncRes = await fetch('/api/teacher/questions/sync', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${activeServerToken}`,
            },
            body: JSON.stringify({
              questions: fsState.customQuestions,
              editedBuiltinQuestions: fsState.editedBuiltinQuestions,
              deletedBuiltinIds: fsState.deletedBuiltinIds,
            }),
          });
          if (qSyncRes.ok) {
            const qSyncData = (await qSyncRes.json()) as {
              importedCount: number;
              subjects: SubjectMeta[];
              questions: Record<SubjectId, Question[]>;
              editedBuiltinQuestions?: Record<string, Question>;
              deletedBuiltinIds?: string[];
            };
            setBankData({
              subjects: qSyncData.subjects,
              questions: qSyncData.questions,
              editedBuiltinQuestions: qSyncData.editedBuiltinQuestions || {},
              deletedBuiltinIds: qSyncData.deletedBuiltinIds || [],
            });
            if (qSyncData.importedCount > 0) {
              onQuestionsChanged();
            }
          }
        }

        if (serverBankState) {
          const serverCustomQuestions = Object.values(serverBankState.questions)
            .flat()
            .filter((q) => q.sourceType && q.sourceType !== 'builtin');
          if (
            serverCustomQuestions.length > 0 ||
            Object.keys(serverBankState.editedBuiltinQuestions).length > 0 ||
            serverBankState.deletedBuiltinIds.length > 0
          ) {
            await syncQuestionBankStateToFirestore(
              user,
              {
                customQuestions: serverCustomQuestions,
                editedBuiltinQuestions: serverBankState.editedBuiltinQuestions,
                deletedBuiltinIds: serverBankState.deletedBuiltinIds,
              },
              effectiveAllowRetake
            );
          }
        }

        // Merge archived Firestore submissions with live server submissions
        const byId = new Map<string, ExamSubmission>();
        for (const sub of fsState.submissions) {
          byId.set(sub.id, sub);
        }
        for (const sub of serverData.submissions) {
          byId.set(sub.id, sub);
        }
        const mergedSubmissions = Array.from(byId.values()).sort(
          (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
        );
        setSubmissions(mergedSubmissions);

        // Push any new live submissions up to Firebase Firestore
        await ensureTeacherWorkspaceProfile(user, {
          allowRetake: effectiveAllowRetake,
          totalRosterCount: effectiveRoster.length,
          totalSubmissionsCount: mergedSubmissions.length,
        });
        await syncSubmissionsToFirestore(user, serverData.submissions);

        const totalSubmissions = mergedSubmissions.length;
        const averageScore =
          totalSubmissions > 0
            ? Math.round(
                (mergedSubmissions.reduce((sum, s) => sum + s.score, 0) / totalSubmissions) * 10
              ) / 10
            : 0;
        const totalViolations = mergedSubmissions.reduce((sum, s) => sum + s.violationCount, 0);
        setStats({
          totalStudents: effectiveRoster.length,
          totalSubmissions,
          averageScore,
          totalViolations,
        });
        setLastSyncedAt(new Date().toISOString());
      } catch (err) {
        const msg = formatFirestoreErrorMessage(err);
        setFirebaseSyncError(msg);
        setStatusMessage({ type: 'error', text: msg });
      } finally {
        setSyncingFirebase(false);
      }
    },
    [onQuestionsChanged]
  );

  const fetchDashboard = useCallback(async () => {
    if (!teacherToken) return;
    setLoadingDashboard(true);
    try {
      const [dashRes, qRes] = await Promise.all([
        fetch('/api/teacher/dashboard', {
          headers: { Authorization: `Bearer ${teacherToken}` },
        }),
        fetch('/api/teacher/questions', {
          headers: { Authorization: `Bearer ${teacherToken}` },
        }),
      ]);

      let loadedBankState: {
        questions: Record<SubjectId, Question[]>;
        editedBuiltinQuestions: Record<string, Question>;
        deletedBuiltinIds: string[];
      } | null = null;
      if (qRes.ok) {
        const qData = (await qRes.json()) as {
          subjects: SubjectMeta[];
          questions: Record<SubjectId, Question[]>;
          editedBuiltinQuestions?: Record<string, Question>;
          deletedBuiltinIds?: string[];
        };
        const editedMap = qData.editedBuiltinQuestions || {};
        const deletedIds = qData.deletedBuiltinIds || [];
        setBankData({
          subjects: qData.subjects,
          questions: qData.questions,
          editedBuiltinQuestions: editedMap,
          deletedBuiltinIds: deletedIds,
        });
        loadedBankState = {
          questions: qData.questions,
          editedBuiltinQuestions: editedMap,
          deletedBuiltinIds: deletedIds,
        };
      }

      if (dashRes.ok) {
        const dash = (await dashRes.json()) as {
          roster: StudentIdentity[];
          submissions: ExamSubmission[];
          allowRetake: boolean;
          isCustomRoster: boolean;
          stats: DashboardStats;
        };
        setRoster(dash.roster);
        setSubmissions(dash.submissions);
        setAllowRetake(dash.allowRetake);
        setIsCustomRoster(dash.isCustomRoster);
        setStats(dash.stats);

        if (authReady && firebaseUser) {
          void syncWithFirebaseAccount(firebaseUser, dash, loadedBankState, teacherToken);
        }
      }
    } finally {
      setLoadingDashboard(false);
    }
  }, [teacherToken, authReady, firebaseUser, syncWithFirebaseAccount]);

  useEffect(() => {
    if (teacherToken) {
      void fetchDashboard();
    }
  }, [teacherToken, fetchDashboard]);

  async function handleGoogleLoginClick() {
    setAuthError(null);
    setStatusMessage(null);
    setGoogleSigningIn(true);
    try {
      const res = await onConnectGoogle();
      if (res.serverToken) {
        onAuthenticated(res.serverToken);
      }
      setStatusMessage({
        type: 'success',
        text: `Terhubung ke akun Google & Firebase (${res.user.email || 'Pengawas'}).`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal masuk dengan Google. Pastikan pop-up diizinkan.';
      setAuthError(msg);
      setStatusMessage({ type: 'error', text: msg });
    } finally {
      setGoogleSigningIn(false);
    }
  }

  async function handleContinueCurrentGoogleClick() {
    setAuthError(null);
    setStatusMessage(null);
    setGoogleSigningIn(true);
    try {
      const res = await onContinueCurrentGoogle();
      onAuthenticated(res.serverToken);
      setStatusMessage({
        type: 'success',
        text: `Sesi Portal Pengawas dibuka (${res.user.email || 'Pengawas'}).`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal masuk dengan sesi Google yang tersimpan.';
      setAuthError(msg);
      setStatusMessage({ type: 'error', text: msg });
    } finally {
      setGoogleSigningIn(false);
    }
  }

  async function handleSetupOrLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);

    if (!passcodeInput.trim()) {
      setAuthError('Kode sandi wajib diisi.');
      return;
    }

    if (!authStatus.hasPasscode) {
      if (passcodeInput.trim().length < 4) {
        setAuthError('Kode sandi minimal 4 karakter.');
        return;
      }
      if (passcodeInput !== confirmPasscodeInput) {
        setAuthError('Konfirmasi kode sandi tidak cocok.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint = authStatus.hasPasscode
        ? '/api/teacher/login'
        : '/api/teacher/setup-passcode';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });

      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Gagal masuk ke portal pengawas.');
        setAuthSubmitting(false);
        return;
      }

      setAuthStatus((prev) => ({ ...prev, hasPasscode: true }));
      setPasscodeInput('');
      setConfirmPasscodeInput('');
      onAuthenticated(data.token);
    } catch {
      setAuthError('Gagal terhubung ke server.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleDownloadFile(url: string, fallbackFilename: string) {
    if (!teacherToken) return;
    setExporting(true);
    setStatusMessage(null);
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: 'Gagal mengunduh berkas Excel.' });
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : fallbackFilename;

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);

      setStatusMessage({
        type: 'success',
        text: `Berkas ${filename} berhasil diunduh.`,
      });
    } catch {
      setStatusMessage({ type: 'error', text: 'Terjadi kesalahan saat mengunduh Excel.' });
    } finally {
      setExporting(false);
    }
  }

  async function uploadExcelBase64ToServer(
    filename: string,
    fileBase64: string,
    sourceType: RosterSourceType = 'excel'
  ) {
    if (!teacherToken) return;
    const res = await fetch('/api/teacher/roster/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({
        filename,
        fileBase64,
        mode: uploadMode,
      }),
    });
    const data = (await res.json()) as {
      importedCount?: number;
      totalRosterCount?: number;
      roster?: StudentIdentity[];
      error?: string;
    };
    if (!res.ok || !data.roster) {
      throw new Error(data.error || 'Gagal mengimpor file Excel.');
    }
    setRoster(data.roster);
    setIsCustomRoster(true);
    setStats((prev) => ({ ...prev, totalStudents: data.roster!.length }));

    if (firebaseUser && firebaseUser.emailVerified) {
      try {
        await syncRosterToFirestore(
          firebaseUser,
          data.roster,
          sourceType,
          filename,
          uploadMode === 'replace',
          allowRetake
        );
        setLastSyncedAt(new Date().toISOString());
        setFirebaseSyncError(null);
      } catch (err) {
        setFirebaseSyncError(formatFirestoreErrorMessage(err));
      }
    }

    setStatusMessage({
      type: 'success',
      text: `Berhasil mengimpor ${data.importedCount} data identitas & token siswa dari ${filename}${
        firebaseUser ? ' dan disinkronkan ke Firebase' : ''
      }.`,
    });
  }

  async function handleRosterUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !teacherToken) return;

    setStatusMessage(null);
    const reader = new FileReader();
    reader.onload = async () => {
      const result = reader.result;
      if (!(result instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(result);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      const fileBase64 = btoa(binary);

      try {
        await uploadExcelBase64ToServer(file.name, fileBase64, 'excel');
      } catch (err) {
        setStatusMessage({
          type: 'error',
          text: err instanceof Error ? err.message : 'Gagal mengunggah file ke server.',
        });
      }
    };
    reader.readAsArrayBuffer(file);
  }

  async function handleImportGoogleSheetStudents(
    students: StudentIdentity[],
    sourceType: 'google_sheets' | 'google_drive',
    sourceLabel: string,
    warnings: string[]
  ) {
    if (!teacherToken) return;
    const res = await fetch('/api/teacher/roster/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({ students, mode: uploadMode }),
    });
    const data = (await res.json()) as {
      syncedCount?: number;
      roster?: StudentIdentity[];
      error?: string;
    };
    if (!res.ok || !data.roster) {
      throw new Error(data.error || 'Gagal menyinkronkan data Google Sheets.');
    }

    setRoster(data.roster);
    setIsCustomRoster(true);
    setStats((prev) => ({ ...prev, totalStudents: data.roster!.length }));

    if (firebaseUser && firebaseUser.emailVerified) {
      try {
        await syncRosterToFirestore(
          firebaseUser,
          data.roster,
          sourceType,
          sourceLabel,
          uploadMode === 'replace',
          allowRetake
        );
        setLastSyncedAt(new Date().toISOString());
        setFirebaseSyncError(null);
      } catch (err) {
        setFirebaseSyncError(formatFirestoreErrorMessage(err));
      }
    }

    const warnNote = warnings.length > 0 ? ` (${warnings.length} baris dilewati)` : '';
    setStatusMessage({
      type: 'success',
      text: `Berhasil mengimpor ${data.syncedCount} peserta dari ${sourceLabel} dan menyinkronkan ke Firebase.${warnNote}`,
    });
  }

  async function handleAddStudent(e: React.FormEvent) {
    e.preventDefault();
    if (!teacherToken) return;
    setStatusMessage(null);

    try {
      const res = await fetch('/api/teacher/roster/add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${teacherToken}`,
        },
        body: JSON.stringify({
          nis: newNis,
          name: newName,
          className: newClass,
          token: newToken,
          allowedSubject: newAllowedSubject,
        }),
      });
      const data = (await res.json()) as {
        student?: StudentIdentity;
        roster?: StudentIdentity[];
        error?: string;
      };
      if (!res.ok || !data.roster) {
        setStatusMessage({ type: 'error', text: data.error || 'Gagal menyimpan data siswa.' });
        return;
      }
      setRoster(data.roster);
      setIsCustomRoster(true);
      setStats((prev) => ({ ...prev, totalStudents: data.roster!.length }));
      setNewNis('');
      setNewName('');
      setNewClass('');
      setNewToken('');

      if (firebaseUser && firebaseUser.emailVerified && data.student) {
        try {
          await syncRosterToFirestore(
            firebaseUser,
            [data.student],
            'manual',
            'Input Manual Pengawas',
            false,
            allowRetake
          );
          setLastSyncedAt(new Date().toISOString());
          setFirebaseSyncError(null);
        } catch (err) {
          setFirebaseSyncError(formatFirestoreErrorMessage(err));
        }
      }

      setStatusMessage({
        type: 'success',
        text: firebaseUser
          ? 'Data siswa & token tersimpan dan disinkronkan ke Firebase.'
          : 'Data siswa & token berhasil disimpan.',
      });
    } catch {
      setStatusMessage({ type: 'error', text: 'Gagal terhubung ke server.' });
    }
  }

  async function handleDeleteStudent(nis: string) {
    if (!teacherToken) return;
    const res = await fetch(`/api/teacher/roster/${encodeURIComponent(nis)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    if (res.ok) {
      const data = (await res.json()) as { roster: StudentIdentity[] };
      setRoster(data.roster);
      setStats((prev) => ({ ...prev, totalStudents: data.roster.length }));
      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          await deleteRosterStudentFromFirestore(firebaseUser.uid, nis);
          setLastSyncedAt(new Date().toISOString());
          setFirebaseSyncError(null);
        } catch (err) {
          setFirebaseSyncError(formatFirestoreErrorMessage(err));
        }
      }
    }
  }

  async function handleToggleRetake() {
    if (!teacherToken) return;
    const next = !allowRetake;
    const res = await fetch('/api/teacher/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({ allowRetake: next }),
    });
    if (res.ok) {
      setAllowRetake(next);
      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          await updateRetakeSettingInFirestore(firebaseUser, next);
          setFirebaseSyncError(null);
        } catch (err) {
          setFirebaseSyncError(formatFirestoreErrorMessage(err));
        }
      }
    }
  }

  async function handleManualFirebaseSync() {
    if (!firebaseUser || !teacherToken) return;
    setStatusMessage(null);
    setFirebaseSyncError(null);
    setSyncingFirebase(true);
    try {
      await ensureTeacherWorkspaceProfile(firebaseUser, {
        allowRetake,
        totalRosterCount: roster.length,
        totalSubmissionsCount: submissions.length,
      });
      await syncRosterToFirestore(
        firebaseUser,
        roster,
        isCustomRoster ? 'excel' : 'manual',
        'Sinkronisasi Portal Pengawas',
        true,
        allowRetake
      );
      await syncSubmissionsToFirestore(firebaseUser, submissions);
      if (bankData) {
        const customQs = Object.values(bankData.questions)
          .flat()
          .filter((q) => q.sourceType && q.sourceType !== 'builtin');
        await syncQuestionBankStateToFirestore(
          firebaseUser,
          {
            customQuestions: customQs,
            editedBuiltinQuestions: bankData.editedBuiltinQuestions,
            deletedBuiltinIds: bankData.deletedBuiltinIds,
          },
          allowRetake
        );
      }
      setLastSyncedAt(new Date().toISOString());
      setStatusMessage({
        type: 'success',
        text: 'Seluruh daftar token, perubahan bank soal & hasil nilai berhasil disinkronkan ke Firebase Firestore.',
      });
    } catch (err) {
      const msg = formatFirestoreErrorMessage(err);
      setFirebaseSyncError(msg);
      setStatusMessage({
        type: 'error',
        text: msg,
      });
    } finally {
      setSyncingFirebase(false);
    }
  }

  async function handleOpenGoogleAction(
    action: 'picker' | 'export_sheets' | 'export_drive_xlsx',
    filteredRows: ExamSubmission[]
  ) {
    setStatusMessage(null);
    let token = workspaceAccessToken;
    if (!token) {
      try {
        const res = await onConnectGoogle();
        token = res.accessToken;
      } catch (err) {
        setStatusMessage({
          type: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'Hubungkan akun Google Anda terlebih dahulu untuk mengakses Drive & Sheets.',
        });
        return;
      }
    }

    if (action === 'picker') {
      setDriveModalOpen(true);
      return;
    }

    const suffix = subjectFilter === 'semua' ? 'Semua_Mapel' : subjectFilter.toUpperCase();
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (action === 'export_sheets') {
      setPendingExport({
        kind: 'sheets',
        title: `Laporan Nilai UjianPintar (${suffix}) - ${dateStamp}`,
        rows: filteredRows,
      });
      return;
    }

    setPendingExport({
      kind: 'drive_xlsx',
      filename: `Laporan_Hasil_Ujian_${suffix}_${dateStamp}.xlsx`,
      rows: filteredRows,
      subjectFilter,
    });
  }

  async function handleConfirmWorkspaceExport() {
    if (!pendingExport || !workspaceAccessToken || !teacherToken) return;
    setWorkspaceBusy(true);
    setStatusMessage(null);

    try {
      if (pendingExport.kind === 'sheets') {
        const created = await createGoogleSheetExamReport(
          workspaceAccessToken,
          pendingExport.title,
          pendingExport.rows
        );
        setLastSheetUrl(created.spreadsheetUrl);
        setStatusMessage({
          type: 'success',
          text: `Google Sheets "${pendingExport.title}" berhasil dibuat di akun Google Anda.`,
        });
      } else {
        const res = await fetch(
          `/api/teacher/results/export?subject=${pendingExport.subjectFilter}`,
          {
            headers: { Authorization: `Bearer ${teacherToken}` },
          }
        );
        if (!res.ok) {
          throw new Error('Gagal membuat berkas Excel di server.');
        }
        const blob = await res.blob();
        const uploaded = await uploadExcelReportToDrive(
          workspaceAccessToken,
          pendingExport.filename,
          blob
        );
        if (uploaded.webViewLink) {
          setLastSheetUrl(uploaded.webViewLink);
        }
        setStatusMessage({
          type: 'success',
          text: `Berkas "${uploaded.name}" berhasil disimpan ke Google Drive Anda.`,
        });
      }
      setPendingExport(null);
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal menyimpan laporan ke akun Google.',
      });
    } finally {
      setWorkspaceBusy(false);
    }
  }

  // Render First-Run Setup or Login if not authenticated
  if (!teacherToken) {
    const combinedAuthError = authError || googleAuthError;
    return (
      <main className="mx-auto max-w-md px-4 py-12 sm:px-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50">
              <Lock className="h-5 w-5 text-blue-700" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-950">
                {authStatus.loading
                  ? 'Memeriksa Akses Pengawas...'
                  : authStatus.hasPasscode
                  ? 'Masuk Portal Pengawas'
                  : 'Atur Kode Sandi Pengawas'}
              </h1>
              <p className="text-xs text-slate-500">
                Hubungkan akun Google (Drive/Sheets &amp; Firebase) atau masuk dengan kode sandi.
              </p>
            </div>
          </div>

          <div className="mt-6 space-y-3">
            {autoLoginBusy ? (
              <div className="flex items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-semibold text-blue-800">
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>Memulihkan sesi Google Firebase Anda...</span>
              </div>
            ) : firebaseUser ? (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={googleSigningIn}
                  onClick={() => void handleContinueCurrentGoogleClick()}
                  className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  {googleSigningIn
                    ? 'Membuka Portal...'
                    : `Masuk sebagai ${firebaseUser.email || 'Pengawas Google'}`}
                </button>
                <GoogleSignInButton
                  onClick={() => void handleGoogleLoginClick()}
                  disabled={googleSigningIn}
                  label="Ganti Akun Google Lain"
                />
              </div>
            ) : (
              <GoogleSignInButton
                onClick={() => void handleGoogleLoginClick()}
                disabled={googleSigningIn}
                label={googleSigningIn ? 'Menghubungkan Google...' : 'Sign in with Google'}
              />
            )}

            <p className="text-[11px] leading-relaxed text-slate-500 text-center">
              Masuk dengan Google untuk menyinkronkan data ke Firebase Firestore serta membaca &amp;
              menyimpan Excel/Sheets di Google Drive Anda.
            </p>

            {combinedAuthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{combinedAuthError}</span>
              </div>
            )}

            {(firebaseConnState.status === 'offline' || firebaseConnState.status === 'error') && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                <span>Firestore: {firebaseConnState.detail}</span>
                <button
                  type="button"
                  onClick={() => void testConnection()}
                  className="shrink-0 font-semibold text-amber-950 underline"
                >
                  Uji Ulang
                </button>
              </div>
            )}
          </div>

          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center" aria-hidden="true">
              <div className="w-full border-t border-slate-200" />
            </div>
            <div className="relative flex justify-center text-xs">
              <span className="bg-white px-2.5 text-slate-400">
                atau gunakan kode sandi lokal
              </span>
            </div>
          </div>

          {!authStatus.loading && (
            <form onSubmit={handleSetupOrLogin} className="space-y-4">
              {authStatus.usesEnvPasscode && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
                  Kode sandi lokal dikelola melalui konfigurasi server. Disarankan masuk langsung
                  menggunakan tombol <strong className="text-slate-800">Sign in with Google</strong>{' '}
                  di atas jika Anda belum menerima kode sandi khusus.
                </div>
              )}

              <div>
                <label
                  htmlFor="proctor-passcode"
                  className="block text-sm font-semibold text-slate-800"
                >
                  {authStatus.hasPasscode ? 'Kode Sandi Pengawas' : 'Buat Kode Sandi Baru'}
                </label>
                <div className="relative mt-1.5">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="proctor-passcode"
                    type="password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder={
                      authStatus.hasPasscode
                        ? 'Masukkan kode sandi pengawas'
                        : 'Minimal 4 karakter'
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>
              </div>

              {!authStatus.hasPasscode && (
                <div>
                  <label
                    htmlFor="proctor-passcode-confirm"
                    className="block text-sm font-semibold text-slate-800"
                  >
                    Ulangi Kode Sandi
                  </label>
                  <input
                    id="proctor-passcode-confirm"
                    type="password"
                    value={confirmPasscodeInput}
                    onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                    placeholder="Ketik ulang kode sandi"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
              >
                {authSubmitting
                  ? 'Memproses...'
                  : authStatus.hasPasscode
                  ? 'Buka Portal Pengawas'
                  : 'Simpan Kode Sandi & Masuk'}
              </button>
            </form>
          )}
        </div>
      </main>
    );
  }

  const filteredSubmissions = submissions.filter((s) => {
    const matchesSubject = subjectFilter === 'semua' || s.subject === subjectFilter;
    const q = resultSearch.trim().toLowerCase();
    const matchesQuery =
      !q ||
      s.studentName.toLowerCase().includes(q) ||
      s.nis.toLowerCase().includes(q) ||
      s.token.toLowerCase().includes(q) ||
      s.className.toLowerCase().includes(q);
    return matchesSubject && matchesQuery;
  });

  const filteredRoster = roster.filter((s) => {
    const q = rosterSearch.trim().toLowerCase();
    return (
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.nis.toLowerCase().includes(q) ||
      s.token.toLowerCase().includes(q) ||
      s.className.toLowerCase().includes(q)
    );
  });

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <p className="text-xs font-semibold text-blue-700">Dashboard Pengawas &amp; Guru</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
            Rekap Nilai, Token Excel &amp; Bank Soal
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={exporting}
            onClick={() =>
              void handleDownloadFile(
                `/api/teacher/results/export?subject=${subjectFilter}`,
                'Laporan_Hasil_Ujian.xlsx'
              )
            }
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-emerald-700 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
          >
            <Download className="h-4 w-4" />
            <span>{exporting ? 'Menyiapkan...' : 'Unduh Excel (.xlsx)'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleOpenGoogleAction('export_sheets', filteredSubmissions)}
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors"
          >
            <Table2 className="h-4 w-4 text-emerald-700" />
            <span>Ekspor ke Google Sheets</span>
          </button>

          <button
            type="button"
            onClick={() => void handleOpenGoogleAction('export_drive_xlsx', filteredSubmissions)}
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors"
          >
            <Cloud className="h-4 w-4 text-blue-700" />
            <span>Simpan .xlsx ke Drive</span>
          </button>
        </div>
      </div>

      {/* 4-Column KPI Strip */}
      <section
        className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4"
        aria-label="Ringkasan statistik ujian"
      >
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Peserta Terdaftar</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-950 tabular-nums">
            {stats.totalStudents}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isCustomRoster ? 'Data Excel / Sheets aktif' : 'Data bawaan awal'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Ujian Selesai</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-950 tabular-nums">
            {stats.totalSubmissions}
          </p>
          <p className="mt-1 text-xs text-slate-500">Penilaian otomatis</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Rata-Rata Nilai</p>
          <p className="mt-1 font-mono text-2xl font-bold text-blue-700 tabular-nums">
            {stats.averageScore}
          </p>
          <p className="mt-1 text-xs text-slate-500">Skala 0 – 100 · KKM 75</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Pelanggaran Tercatat</p>
          <p className="mt-1 font-mono text-2xl font-bold text-red-700 tabular-nums">
            {stats.totalViolations}
          </p>
          <p className="mt-1 text-xs text-slate-500">Log pengunci layar</p>
        </div>
      </section>

      {/* Firebase & Google Drive / Sheets Account Connection Card */}
      <section
        aria-label="Koneksi Firebase dan Google Sheets"
        className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50">
            <Cloud className="h-4 w-4 text-blue-700" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-slate-950">
              Sinkronisasi Akun Google (Drive / Sheets) &amp; Firebase Firestore
            </h2>
            {firebaseUser ? (
              <p className="mt-0.5 text-xs text-slate-600">
                Terhubung sebagai{' '}
                <strong className="font-semibold text-slate-900">{firebaseUser.email}</strong>
                {` · ${firebaseConnState.detail}`}
                {workspaceAccessToken
                  ? ' · Akses Drive & Sheets aktif'
                  : ' · Klik Hubungkan Drive untuk membaca/menyimpan file'}
                {lastSyncedAt
                  ? ` · Terakhir sinkron ${new Date(lastSyncedAt).toLocaleTimeString('id-ID')}`
                  : ''}
              </p>
            ) : (
              <p className="mt-0.5 text-xs text-slate-600">
                Masuk dengan Google untuk menyinkronkan data token &amp; nilai ke Firebase serta
                mengimpor/ekspor langsung ke Google Sheets &amp; Drive Anda.
              </p>
            )}
            {firebaseSyncError && (
              <div className="mt-1.5 flex items-center gap-2 text-xs text-red-700">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{firebaseSyncError}</span>
                <button
                  type="button"
                  onClick={() => void testConnection()}
                  className="font-semibold underline"
                >
                  Uji Koneksi
                </button>
              </div>
            )}
            {lastSheetUrl && (
              <a
                href={lastSheetUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"
              >
                <span>Buka berkas hasil terakhir di Google</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!firebaseUser ? (
            <div className="w-56">
              <GoogleSignInButton
                onClick={() => void handleGoogleLoginClick()}
                disabled={googleSigningIn}
                label={googleSigningIn ? 'Menghubungkan...' : 'Sign in with Google'}
              />
            </div>
          ) : (
            <>
              <button
                type="button"
                disabled={syncingFirebase}
                onClick={() => void handleManualFirebaseSync()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncingFirebase ? 'animate-spin' : ''}`} />
                <span>{syncingFirebase ? 'Menyinkronkan...' : 'Sinkronkan Firebase'}</span>
              </button>
              {!workspaceAccessToken && (
                <button
                  type="button"
                  disabled={googleSigningIn}
                  onClick={() => void handleGoogleLoginClick()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>{googleSigningIn ? 'Menghubungkan...' : 'Hubungkan Drive & Sheets'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDisconnectGoogle}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Putus Google</span>
              </button>
            </>
          )}
        </div>
      </section>

      {statusMessage && (
        <div
          role="status"
          className={`mt-5 flex items-center justify-between gap-3 rounded-xl border p-3.5 text-xs font-medium ${
            statusMessage.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-red-700 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label="Tutup pesan status"
            className="rounded p-1 hover:bg-black/5"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/80 p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'results'}
            onClick={() => setActiveTab('results')}
            className={`whitespace-nowrap rounded-md px-3.5 py-2 text-xs font-semibold ${
              activeTab === 'results'
                ? 'bg-white text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-950'
            }`}
          >
            Laporan Hasil Nilai ({submissions.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'roster'}
            onClick={() => setActiveTab('roster')}
            className={`whitespace-nowrap rounded-md px-3.5 py-2 text-xs font-semibold ${
              activeTab === 'roster'
                ? 'bg-white text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-950'
            }`}
          >
            Data Siswa &amp; Token Excel ({roster.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'questions'}
            onClick={() => setActiveTab('questions')}
            className={`whitespace-nowrap rounded-md px-3.5 py-2 text-xs font-semibold ${
              activeTab === 'questions'
                ? 'bg-white text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-950'
            }`}
          >
            Bank Soal &amp; Kunci (
            {bankData ? bankData.subjects.reduce((sum, s) => sum + s.questionCount, 0) : 87})
          </button>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={allowRetake}
            onChange={() => void handleToggleRetake()}
            className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
          />
          <span>Izinkan siswa mengerjakan ulang</span>
        </label>
      </div>

      {/* Tab 1: Results Report */}
      {activeTab === 'results' && (
        <section className="mt-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={resultSearch}
                onChange={(e) => setResultSearch(e.target.value)}
                placeholder="Cari nama, NIS, kelas, token..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
              {(
                [
                  { id: 'semua', label: 'Semua Mapel' },
                  { id: 'matematika', label: 'Matematika' },
                  { id: 'ipa', label: 'IPA' },
                  { id: 'ips', label: 'IPS' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSubjectFilter(item.id)}
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold ${
                    subjectFilter === item.id
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">NIS</th>
                  <th className="px-4 py-3 font-semibold">Nama Siswa</th>
                  <th className="px-4 py-3 font-semibold">Kelas</th>
                  <th className="px-4 py-3 font-semibold">Mapel</th>
                  <th className="px-4 py-3 font-semibold text-right">Benar</th>
                  <th className="px-4 py-3 font-semibold text-right">Nilai</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold text-right">Pelanggaran</th>
                  <th className="px-4 py-3 font-semibold text-right">Durasi</th>
                  <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {loadingDashboard ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                      Memuat data laporan...
                    </td>
                  </tr>
                ) : filteredSubmissions.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                      Belum ada hasil ujian yang masuk. Siswa dapat langsung masuk melalui Portal
                      Siswa menggunakan token.
                    </td>
                  </tr>
                ) : (
                  filteredSubmissions.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-mono text-slate-700 tabular-nums">
                        {sub.nis}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        {sub.studentName}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{sub.className}</td>
                      <td className="px-4 py-3 text-slate-700">{sub.subjectName}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                        {sub.correctCount}/{sub.totalQuestions}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-950">
                        {sub.score}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-semibold ${
                            sub.passed ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {sub.passed ? 'Tuntas' : 'Belum Tuntas'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span
                          className={
                            sub.violationCount > 0
                              ? 'font-semibold text-red-700'
                              : 'text-slate-600'
                          }
                        >
                          {sub.violationCount}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                        {formatDuration(sub.durationSeconds)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedSubmission(sub)}
                          className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Detail</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Tab 2: Student Roster & Excel Import */}
      {activeTab === 'roster' && (
        <section className="mt-6 space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Upload Excel / Google Drive Card */}
            <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-950">
                    Impor Data Identitas &amp; Token (Excel / Google Sheets)
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Ambil langsung dari Google Drive / Google Sheets akun Anda, atau unggah berkas{' '}
                    <code className="font-mono">.xlsx</code> / <code className="font-mono">.csv</code>{' '}
                    berkolom NIS, Nama Lengkap, Kelas, Token, dan Mata Pelajaran.
                  </p>
                </div>
                <FileSpreadsheet className="h-5 w-5 text-emerald-700 shrink-0" />
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <label className="text-xs font-medium text-slate-700">
                  Mode impor:
                  <select
                    value={uploadMode}
                    onChange={(e) => setUploadMode(e.target.value as 'replace' | 'merge')}
                    className="ml-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="replace">Ganti seluruh daftar</option>
                    <option value="merge">Gabungkan berdasarkan NIS</option>
                  </select>
                </label>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleOpenGoogleAction('picker', filteredSubmissions)}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>Ambil dari Google Drive / Sheets</span>
                </button>

                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors">
                  <Upload className="h-4 w-4" />
                  <span>Unggah Excel Lokal</span>
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    onChange={(e) => void handleRosterUpload(e)}
                    className="sr-only"
                  />
                </label>

                <button
                  type="button"
                  onClick={() =>
                    void handleDownloadFile(
                      '/api/teacher/roster/template',
                      'Template_Identitas_Token_Siswa.xlsx'
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  <Download className="h-4 w-4" />
                  <span>Template .xlsx</span>
                </button>
              </div>
            </div>

            {/* Add Single Student Card */}
            <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-bold text-slate-950">
                Tambah atau Perbarui Peserta Manual
              </h2>
              <form onSubmit={handleAddStudent} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  value={newNis}
                  onChange={(e) => setNewNis(e.target.value)}
                  placeholder="NIS (mis. 2026009)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  required
                />
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Nama Lengkap"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  required
                />
                <input
                  type="text"
                  value={newClass}
                  onChange={(e) => setNewClass(e.target.value)}
                  placeholder="Kelas (mis. 8A)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
                <input
                  type="text"
                  value={newToken}
                  onChange={(e) => setNewToken(e.target.value.toUpperCase())}
                  placeholder="Token (mis. UJI-8A09)"
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase text-slate-900 placeholder:font-sans placeholder:normal-case placeholder:text-slate-400"
                  required
                />
                <select
                  value={newAllowedSubject}
                  onChange={(e) => setNewAllowedSubject(e.target.value as 'semua' | SubjectId)}
                  aria-label="Mata pelajaran yang diizinkan"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value="semua">Semua Mata Pelajaran</option>
                  <option value="matematika">Khusus Matematika</option>
                  <option value="ipa">Khusus IPA</option>
                  <option value="ips">Khusus IPS</option>
                </select>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors"
                >
                  <Plus className="h-4 w-4" />
                  <span>Simpan Peserta</span>
                </button>
              </form>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
                placeholder="Cari NIS, nama, kelas, atau token..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>
            <span className="text-xs text-slate-500 tabular-nums">
              Menampilkan {filteredRoster.length} peserta
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">NIS</th>
                  <th className="px-4 py-3 font-semibold">Nama Lengkap</th>
                  <th className="px-4 py-3 font-semibold">Kelas</th>
                  <th className="px-4 py-3 font-semibold">Token</th>
                  <th className="px-4 py-3 font-semibold">Izin Mapel</th>
                  <th className="px-4 py-3 font-semibold text-right">Hapus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredRoster.map((student) => (
                  <tr key={`${student.nis}-${student.token}`} className="hover:bg-slate-50/80">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                      {student.nis}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900">{student.name}</td>
                    <td className="px-4 py-2.5 text-slate-600">{student.className}</td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-blue-700">
                      {student.token}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {!student.allowedSubject || student.allowedSubject === 'semua'
                        ? 'Semua Mapel'
                        : student.allowedSubject.toUpperCase()}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteStudent(student.nis)}
                        aria-label={`Hapus siswa ${student.name}`}
                        className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Tab 3: Question Bank & Keys */}
      {activeTab === 'questions' && bankData && (
        <QuestionBankTab
          teacherToken={teacherToken}
          firebaseUser={firebaseUser}
          allowRetake={allowRetake}
          subjects={bankData.subjects}
          questions={bankData.questions}
          editedBuiltinQuestions={bankData.editedBuiltinQuestions}
          deletedBuiltinIds={bankData.deletedBuiltinIds}
          onBankUpdated={(
            subjects,
            questions,
            editedBuiltinQuestions,
            deletedBuiltinIds
          ) => {
            setBankData((prev) => ({
              subjects,
              questions,
              editedBuiltinQuestions:
                editedBuiltinQuestions ?? prev?.editedBuiltinQuestions ?? {},
              deletedBuiltinIds: deletedBuiltinIds ?? prev?.deletedBuiltinIds ?? [],
            }));
            onQuestionsChanged();
          }}
          onStatus={(msg) => setStatusMessage(msg)}
          onSyncedNow={() => {
            setLastSyncedAt(new Date().toISOString());
            setFirebaseSyncError(null);
          }}
          onFirebaseError={(msg) => setFirebaseSyncError(msg)}
        />
      )}

      {/* Submission & Violation Detail Modal */}
      {selectedSubmission && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="submission-detail-title"
        >
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h2 id="submission-detail-title" className="text-lg font-bold text-slate-950">
                  {selectedSubmission.studentName} · {selectedSubmission.subjectName}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  NIS {selectedSubmission.nis} · Kelas {selectedSubmission.className} · Nilai{' '}
                  <strong className="font-mono text-slate-900">{selectedSubmission.score}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSubmission(null)}
                aria-label="Tutup detail siswa"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <ShieldAlert className="h-4 w-4 text-red-700" />
                <span>Log Pengunci Layar ({selectedSubmission.violationCount} kejadian)</span>
              </h3>
              {selectedSubmission.violations.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">
                  Tidak ada pelanggaran terdeteksi selama pengerjaan ujian.
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-red-200 bg-red-50/50 text-xs">
                  {selectedSubmission.violations.map((v) => (
                    <li key={v.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="text-red-900">{v.label}</span>
                      <span className="font-mono text-red-700 shrink-0">
                        {new Date(v.timestamp).toLocaleTimeString('id-ID')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-5">
              <h3 className="text-sm font-bold text-slate-900">Ringkasan Jawaban</h3>
              {selectedSubmission.review.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">
                  Ringkasan arsip Firebase tersimpan tanpa detail butir soal.
                </p>
              ) : (
                <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {selectedSubmission.review.map((r) => (
                    <div
                      key={r.questionId}
                      className={`rounded-lg border px-2.5 py-2 text-center font-mono text-xs ${
                        r.isCorrect
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : 'border-red-200 bg-red-50 text-red-900'
                      }`}
                    >
                      <div className="font-bold">#{r.number}</div>
                      <div>
                        {r.studentAnswer || '-'} / {r.correctAnswer}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Google Drive / Sheets Picker Modal */}
      <GoogleDrivePickerModal
        open={driveModalOpen}
        accessToken={workspaceAccessToken}
        uploadMode={uploadMode}
        onChangeUploadMode={setUploadMode}
        onClose={() => setDriveModalOpen(false)}
        onImportStudents={handleImportGoogleSheetStudents}
        onImportExcelBase64={(filename, b64) =>
          uploadExcelBase64ToServer(filename, b64, 'google_drive')
        }
        onRequireReauth={() => void handleGoogleLoginClick()}
      />

      {/* Explicit Confirmation Modal before ANY Google Workspace write/create */}
      <WorkspaceConfirmModal
        open={Boolean(pendingExport)}
        title={
          pendingExport?.kind === 'sheets'
            ? 'Konfirmasi Buat Google Sheets Baru'
            : 'Konfirmasi Simpan Excel (.xlsx) ke Google Drive'
        }
        description={
          pendingExport?.kind === 'sheets'
            ? 'Aplikasi akan membuat spreadsheet baru di Google Sheets Anda berisi tab Rekap Nilai Ujian, Log Anti-Kecurangan, dan Analisis Jawaban.'
            : 'Aplikasi akan mengunggah berkas Excel (.xlsx) hasil ujian ke Google Drive akun Anda.'
        }
        targetName={
          pendingExport?.kind === 'sheets'
            ? pendingExport.title
            : pendingExport?.filename || ''
        }
        accountEmail={firebaseUser?.email || 'Akun Google Anda'}
        itemCount={pendingExport?.rows.length || 0}
        confirmLabel={
          pendingExport?.kind === 'sheets'
            ? 'Konfirmasi & Buat Google Sheets'
            : 'Konfirmasi & Simpan ke Drive'
        }
        busy={workspaceBusy}
        onCancel={() => setPendingExport(null)}
        onConfirm={() => void handleConfirmWorkspaceExport()}
      />
    </main>
  );
};
