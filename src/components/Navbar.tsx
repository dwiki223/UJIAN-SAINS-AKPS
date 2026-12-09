import React from 'react';

export type AppView = 'student' | 'teacher';

interface NavbarProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onOpenRules: () => void;
  teacherAuthenticated: boolean;
  onTeacherLogout: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeView,
  onSelectView,
  onOpenRules,
  teacherAuthenticated,
  onTeacherLogout,
}) => {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5 sm:gap-8 sm:px-6">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onSelectView('student');
          }}
          className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-700"
        >
          UjianPintar SMP
        </a>

        <nav
          aria-label="Navigasi utama"
          className="flex items-center gap-3.5 text-xs font-medium text-slate-600 sm:gap-6 sm:text-sm"
        >
          <button
            type="button"
            onClick={() => onSelectView('student')}
            className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-700 ${
              activeView === 'student'
                ? 'border-blue-700 text-slate-950 font-semibold'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Portal Siswa
          </button>
          <button
            type="button"
            onClick={() => onSelectView('teacher')}
            className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-700 ${
              activeView === 'teacher'
                ? 'border-blue-700 text-slate-950 font-semibold'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Portal Pengawas
          </button>
          <button
            type="button"
            onClick={onOpenRules}
            className="hidden sm:inline-block whitespace-nowrap shrink-0 border-b-2 border-transparent py-1 hover:text-slate-900 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-700"
          >
            Tata Tertib
          </button>
        </nav>

        <div className="hidden md:flex items-center shrink-0">
          {activeView === 'teacher' && teacherAuthenticated ? (
            <button
              type="button"
              onClick={onTeacherLogout}
              className="whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Keluar Pengawas
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelectView(activeView === 'student' ? 'teacher' : 'student')}
              className="whitespace-nowrap shrink-0 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              {activeView === 'student' ? 'Kelola & Ekspor Nilai' : 'Kembali ke Ujian'}
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
