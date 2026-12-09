import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calculator,
  ChevronRight,
  FlaskConical,
  Globe2,
  KeyRound,
  Lock,
  UserCheck,
} from 'lucide-react';
import type { PublicQuestion, SubjectId, SubjectMeta } from '../types/exam.ts';

export interface StartedExamPayload {
  sessionToken: string;
  sessionId: string;
  student: {
    nis: string;
    name: string;
    className: string;
    token: string;
  };
  subjectMeta: SubjectMeta;
  questions: PublicQuestion[];
}

interface DemoSample {
  nis: string;
  name: string;
  className: string;
  token: string;
  allowedSubject: string;
}

interface StudentPortalProps {
  subjects: SubjectMeta[];
  onStartExam: (payload: StartedExamPayload) => void;
}

function getSubjectIcon(id: SubjectId) {
  if (id === 'matematika') return <Calculator className="h-5 w-5 text-blue-700" />;
  if (id === 'ipa') return <FlaskConical className="h-5 w-5 text-emerald-700" />;
  return <Globe2 className="h-5 w-5 text-amber-700" />;
}

export const StudentPortal: React.FC<StudentPortalProps> = ({ subjects, onStartExam }) => {
  const [selectedSubject, setSelectedSubject] = useState<SubjectId>('matematika');
  const [identifier, setIdentifier] = useState('');
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demoSamples, setDemoSamples] = useState<DemoSample[]>([]);
  const [showDemoList, setShowDemoList] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/demo-roster-hint')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { isDemo?: boolean; samples?: DemoSample[] } | null) => {
        if (active && data?.isDemo && Array.isArray(data.samples)) {
          setDemoSamples(data.samples);
        }
      })
      .catch(() => {
        // Ignore non-critical hint fetch error
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!identifier.trim() || !token.trim()) {
      setError('Masukkan NIS atau Nama Lengkap beserta Token ujian Anda.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/student/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: identifier.trim(),
          token: token.trim(),
          subject: selectedSubject,
        }),
      });

      const data = (await response.json()) as Partial<StartedExamPayload> & { error?: string };
      if (!response.ok || !data.sessionToken || !data.questions || !data.subjectMeta || !data.student) {
        setError(data.error || 'Gagal memverifikasi identitas dan token siswa.');
        setSubmitting(false);
        return;
      }

      // Request fullscreen right on the user-initiated exam start
      try {
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        }
      } catch {
        // Fallback smoothly if iframe/browser blocks automatic fullscreen
      }

      onStartExam({
        sessionToken: data.sessionToken,
        sessionId: data.sessionId || '',
        student: data.student,
        subjectMeta: data.subjectMeta,
        questions: data.questions,
      });
    } catch {
      setError('Terjadi gangguan koneksi ke server ujian. Silakan coba lagi.');
      setSubmitting(false);
    }
  }

  const activeSubjectMeta = subjects.find((s) => s.id === selectedSubject) || subjects[0];

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-8 max-w-2xl">
        <p className="text-xs font-semibold tracking-wide text-blue-700">
          Asesmen Berbasis Komputer · Pilihan Ganda
        </p>
        <h1 className="mt-1.5 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl [text-wrap:balance]">
          Portal Ujian Online &amp; Penilaian Otomatis
        </h1>
        <p className="mt-2.5 text-sm leading-relaxed text-slate-600 sm:text-base">
          Pilih mata pelajaran yang diujikan, lalu verifikasi identitas dan token peserta untuk
          memulai sesi ujian dengan pengunci layar anti-kecurangan.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
        {/* Left Column: Subject Selection */}
        <section className="lg:col-span-7 space-y-4" aria-labelledby="pilih-mapel-heading">
          <div className="flex items-baseline justify-between border-b border-slate-200 pb-3">
            <h2 id="pilih-mapel-heading" className="text-base font-bold text-slate-900">
              1. Pilih Mata Pelajaran
            </h2>
            <span className="text-xs text-slate-500">3 paket soal tersedia</span>
          </div>

          <div className="space-y-3" role="radiogroup" aria-label="Pilihan mata pelajaran ujian">
            {subjects.map((subject) => {
              const isSelected = selectedSubject === subject.id;
              return (
                <button
                  key={subject.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => {
                    setSelectedSubject(subject.id);
                    setError(null);
                  }}
                  className={`w-full rounded-xl border p-5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                    isSelected
                      ? 'border-blue-700 bg-blue-50/40'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3.5">
                      <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white">
                        {getSubjectIcon(subject.id)}
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-slate-950">{subject.name}</h3>
                        <p className="mt-0.5 text-xs text-slate-500">
                          <span className="tabular-nums font-medium text-slate-700">
                            {subject.questionCount} Soal
                          </span>
                          <span aria-hidden="true"> · </span>
                          <span className="tabular-nums">{subject.durationMinutes} Menit</span>
                          <span aria-hidden="true"> · </span>
                          <span className="tabular-nums">KKM {subject.passingScore}</span>
                        </p>
                        <p className="mt-2 text-sm leading-relaxed text-slate-600">
                          {subject.description}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`mt-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                        isSelected
                          ? 'border-blue-700 bg-blue-700'
                          : 'border-slate-300 bg-white'
                      }`}
                      aria-hidden="true"
                    >
                      {isSelected && <span className="h-2 w-2 rounded-full bg-white" />}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
              <Lock className="h-4 w-4 text-blue-700 shrink-0" />
              <span>Perlindungan Anti-Kecurangan Aktif Saat Ujian</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Sistem otomatis mengunci tampilan ke layar penuh, menonaktifkan klik kanan serta
              salin-tempel, dan mencatat perpindahan tab atau jendela. Melebihi 3 kali pelanggaran
              akan mengumpulkan jawaban secara otomatis.
            </p>
          </div>
        </section>

        {/* Right Column: Student Identity & Token Verification */}
        <section className="lg:col-span-5" aria-labelledby="verifikasi-token-heading">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="border-b border-slate-200 pb-4">
              <h2 id="verifikasi-token-heading" className="text-base font-bold text-slate-900">
                2. Verifikasi Identitas &amp; Token
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Cocokkan identitas peserta dengan token pada daftar Excel sekolah.
              </p>
            </div>

            {activeSubjectMeta && (
              <div className="mt-4 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 font-medium text-slate-700">
                  <BookOpen className="h-4 w-4 text-blue-700 shrink-0" />
                  <span>{activeSubjectMeta.name}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-600">
                  {activeSubjectMeta.questionCount} soal · {activeSubjectMeta.durationMinutes} mnt
                </span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
              <div>
                <label
                  htmlFor="student-identifier"
                  className="block text-sm font-semibold text-slate-800"
                >
                  NIS atau Nama Lengkap
                </label>
                <div className="relative mt-1.5">
                  <UserCheck className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="student-identifier"
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Contoh: 2026001 atau Ahmad Fauzan"
                    autoComplete="off"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="exam-token" className="block text-sm font-semibold text-slate-800">
                  Token Ujian
                </label>
                <div className="relative mt-1.5">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="exam-token"
                    type="text"
                    value={token}
                    onChange={(e) => setToken(e.target.value.toUpperCase())}
                    placeholder="Contoh: UJIAN-8A01"
                    autoComplete="off"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3 font-mono text-sm uppercase tracking-wider text-slate-900 placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-800"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-5 py-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                <span>{submitting ? 'Memverifikasi Token...' : 'Mulai Ujian'}</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            </form>

            {demoSamples.length > 0 && (
              <div className="mt-5 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowDemoList((prev) => !prev)}
                  className="text-xs font-semibold text-blue-700 hover:underline"
                >
                  {showDemoList
                    ? 'Sembunyikan daftar akun uji coba'
                    : 'Lihat contoh identitas & token uji coba (data awal)'}
                </button>
                {showDemoList && (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs text-slate-500">
                      Klik salah satu peserta untuk mengisi formulir otomatis (data ini akan
                      tergantikan begitu guru mengunggah file Excel siswa):
                    </p>
                    <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50">
                      {demoSamples.map((sample) => (
                        <button
                          key={sample.nis}
                          type="button"
                          onClick={() => {
                            setIdentifier(sample.nis);
                            setToken(sample.token);
                            setError(null);
                          }}
                          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-blue-50/70 transition-colors"
                        >
                          <div>
                            <span className="font-semibold text-slate-900">{sample.name}</span>
                            <span className="text-slate-500">
                              {' '}
                              · NIS {sample.nis} · Kelas {sample.className}
                            </span>
                          </div>
                          <span className="font-mono font-semibold text-blue-700">
                            {sample.token}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
};
