import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Navbar, type AppView } from './components/Navbar.tsx';
import { RulesModal } from './components/RulesModal.tsx';
import { StudentPortal, type StartedExamPayload } from './components/StudentPortal.tsx';
import { ExamWorkspace } from './components/ExamWorkspace.tsx';
import { ExamResultView } from './components/ExamResultView.tsx';
import { TeacherPortal } from './components/TeacherPortal.tsx';
import { SUBJECTS } from './data/questions.ts';
import { googleSignIn, initAuth, logoutGoogle } from './firebase.ts';
import type { ExamSubmission, SubjectMeta } from './types/exam.ts';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('student');
  const [subjects, setSubjects] = useState<SubjectMeta[]>(SUBJECTS);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [activeExam, setActiveExam] = useState<StartedExamPayload | null>(null);
  const [finishedSubmission, setFinishedSubmission] = useState<ExamSubmission | null>(null);
  const [teacherToken, setTeacherToken] = useState<string | null>(null);

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [workspaceAccessToken, setWorkspaceAccessToken] = useState<string | null>(null);
  const [autoLoginBusy, setAutoLoginBusy] = useState(false);
  const [googleAuthError, setGoogleAuthError] = useState<string | null>(null);
  const manualLoggedOutRef = useRef(false);

  const refreshSubjects = useCallback(() => {
    fetch('/api/subjects')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { subjects?: SubjectMeta[] } | null) => {
        if (data?.subjects && data.subjects.length > 0) {
          setSubjects(data.subjects);
        }
      })
      .catch(() => {
        // Fallback to static metadata if offline
      });
  }, []);

  useEffect(() => {
    refreshSubjects();
  }, [refreshSubjects]);

  useEffect(() => {
    const unsubscribe = initAuth(
      (user, accessToken) => {
        setFirebaseUser(user);
        setWorkspaceAccessToken(accessToken);
        setAuthReady(true);
      },
      () => {
        setFirebaseUser(null);
        setWorkspaceAccessToken(null);
        setAuthReady(true);
      }
    );
    return unsubscribe;
  }, []);

  const exchangeFirebaseTokenForTeacherSession = useCallback(
    async (user: User, forceRefresh = false): Promise<string> => {
      const requestSession = async (refresh: boolean) => {
        const idToken = await user.getIdToken(refresh);
        return fetch('/api/teacher/google-login', {
          method: 'POST',
          headers: { Authorization: `Bearer ${idToken}` },
        });
      };

      let res = await requestSession(forceRefresh);
      if (res.status === 401 && !forceRefresh) {
        res = await requestSession(true);
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        if (res.status === 404) {
          throw new Error(
            'Endpoint server /api/teacher/google-login tidak ditemukan (HTTP 404). Pastikan aplikasi di-deploy ulang dengan dukungan serverless API (/api).'
          );
        }
        throw new Error(
          `Server Portal Pengawas mengembalikan respons tidak valid (HTTP ${res.status}). Silakan muat ulang atau deploy ulang aplikasi.`
        );
      }

      const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        throw new Error(
          data.error || 'Gagal memverifikasi akun Google ke server Portal Pengawas.'
        );
      }
      setTeacherToken(data.token);
      setGoogleAuthError(null);
      return data.token;
    },
    []
  );

  // Automatically restore Portal Pengawas session when Firebase Auth session is already active
  useEffect(() => {
    if (!authReady || !firebaseUser || teacherToken || manualLoggedOutRef.current) return;
    let active = true;
    setAutoLoginBusy(true);
    exchangeFirebaseTokenForTeacherSession(firebaseUser, false)
      .catch((err) => {
        if (active) {
          setGoogleAuthError(
            err instanceof Error ? err.message : 'Gagal memulihkan sesi pengawas Google.'
          );
        }
      })
      .finally(() => {
        if (active) setAutoLoginBusy(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, firebaseUser, teacherToken, exchangeFirebaseTokenForTeacherSession]);

  const handleConnectGoogle = useCallback(async (): Promise<{
    user: User;
    accessToken: string | null;
    serverToken?: string;
  }> => {
    manualLoggedOutRef.current = false;
    setGoogleAuthError(null);
    const { user, accessToken } = await googleSignIn();
    setFirebaseUser(user);
    setWorkspaceAccessToken(accessToken);

    const serverToken = await exchangeFirebaseTokenForTeacherSession(user, false);
    return { user, accessToken, serverToken };
  }, [exchangeFirebaseTokenForTeacherSession]);

  const handleContinueWithCurrentGoogle = useCallback(async (): Promise<{
    user: User;
    serverToken: string;
  }> => {
    if (!firebaseUser) {
      throw new Error('Tidak ada sesi Google aktif.');
    }
    manualLoggedOutRef.current = false;
    setGoogleAuthError(null);
    const serverToken = await exchangeFirebaseTokenForTeacherSession(firebaseUser, true);
    return { user: firebaseUser, serverToken };
  }, [firebaseUser, exchangeFirebaseTokenForTeacherSession]);

  const handleTeacherLogout = useCallback(async () => {
    manualLoggedOutRef.current = true;
    setTeacherToken(null);
    setWorkspaceAccessToken(null);
    if (firebaseUser) {
      await logoutGoogle().catch(() => {});
    }
  }, [firebaseUser]);

  if (activeExam) {
    return (
      <ExamWorkspace
        exam={activeExam}
        onFinished={(submission) => {
          setActiveExam(null);
          setFinishedSubmission(submission);
        }}
      />
    );
  }

  return (
    <div id="top" className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Navbar
        activeView={activeView}
        onSelectView={(view) => {
          setActiveView(view);
          if (view === 'teacher') {
            setFinishedSubmission(null);
          } else {
            refreshSubjects();
          }
        }}
        onOpenRules={() => setRulesOpen(true)}
        teacherAuthenticated={Boolean(teacherToken)}
        onTeacherLogout={() => void handleTeacherLogout()}
      />

      <div className="flex-1">
        {activeView === 'teacher' ? (
          <TeacherPortal
            teacherToken={teacherToken}
            onAuthenticated={(token) => setTeacherToken(token)}
            authReady={authReady}
            firebaseUser={firebaseUser}
            workspaceAccessToken={workspaceAccessToken}
            autoLoginBusy={autoLoginBusy}
            googleAuthError={googleAuthError}
            onConnectGoogle={handleConnectGoogle}
            onContinueCurrentGoogle={handleContinueWithCurrentGoogle}
            onDisconnectGoogle={() => void logoutGoogle()}
            onQuestionsChanged={refreshSubjects}
          />
        ) : finishedSubmission ? (
          <ExamResultView
            submission={finishedSubmission}
            onBackToPortal={() => setFinishedSubmission(null)}
          />
        ) : (
          <StudentPortal
            subjects={subjects}
            onStartExam={(payload) => {
              setFinishedSubmission(null);
              setActiveExam(payload);
            }}
          />
        )}
      </div>

      <footer className="border-t border-slate-200 bg-white py-5 text-center text-xs text-slate-500">
        UjianPintar SMP · Penilaian Otomatis &amp; Pengunci Layar Anti-Kecurangan
      </footer>

      <RulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} />
    </div>
  );
}
