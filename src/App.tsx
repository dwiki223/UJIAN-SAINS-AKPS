import { useEffect, useState } from 'react';
import { Navbar, type AppView } from './components/Navbar.tsx';
import { RulesModal } from './components/RulesModal.tsx';
import { StudentPortal, type StartedExamPayload } from './components/StudentPortal.tsx';
import { ExamWorkspace } from './components/ExamWorkspace.tsx';
import { ExamResultView } from './components/ExamResultView.tsx';
import { TeacherPortal } from './components/TeacherPortal.tsx';
import { SUBJECTS } from './data/questions.ts';
import type { ExamSubmission, SubjectMeta } from './types/exam.ts';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('student');
  const [subjects, setSubjects] = useState<SubjectMeta[]>(SUBJECTS);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [activeExam, setActiveExam] = useState<StartedExamPayload | null>(null);
  const [finishedSubmission, setFinishedSubmission] = useState<ExamSubmission | null>(null);
  const [teacherToken, setTeacherToken] = useState<string | null>(null);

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
        onTeacherLogout={() => setTeacherToken(null)}
      />

      <div className="flex-1">
        {activeView === 'teacher' ? (
          <TeacherPortal
            teacherToken={teacherToken}
            onAuthenticated={(token) => setTeacherToken(token)}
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
