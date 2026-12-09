import { useCallback, useEffect, useState } from 'react';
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

  useEffect(() => {
    let active = true;
    fetch('/api/subjects')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { subjects?: SubjectMeta[] } | null) => {
        if (active && data?.subjects && data.subjects.length > 0) {
          setSubjects(data.subjects);
        }
      })
      .catch(() => {
        // Fallback to static metadata if offline
      });
    return () => {
      active = false;
    };
  }, []);

  const handleConnectGoogle = useCallback(async (): Promise<{
    user: User;
    accessToken: string;
    serverToken?: string;
  }> => {
    const { user, accessToken } = await googleSignIn();
    setFirebaseUser(user);
    setWorkspaceAccessToken(accessToken);

    const idToken = await user.getIdToken();
    const res = await fetch('/api/teacher/google-login', {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
    });

    if (res.ok) {
      const data = (await res.json()) as { token?: string };
      if (data.token) {
        setTeacherToken(data.token);
        return { user, accessToken, serverToken: data.token };
      }
    } else {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      if (!teacherToken) {
        throw new Error(errData.error || 'Gagal memverifikasi akun Google ke server.');
      }
    }

    return { user, accessToken };
  }, [teacherToken]);

  const handleTeacherLogout = useCallback(async () => {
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
            onConnectGoogle={handleConnectGoogle}
            onDisconnectGoogle={() => void logoutGoogle()}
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
