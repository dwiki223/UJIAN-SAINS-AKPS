import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { ExamSubmission } from '../types/exam.ts';
import { formatDuration } from '../utils/examLogic.ts';

interface ExamResultViewProps {
  submission: ExamSubmission;
  onBackToPortal: () => void;
}

export const ExamResultView: React.FC<ExamResultViewProps> = ({
  submission,
  onBackToPortal,
}) => {
  const [filter, setFilter] = useState<'all' | 'wrong' | 'correct'>('all');

  const filteredReview = submission.review.filter((item) => {
    if (filter === 'wrong') return !item.isCorrect;
    if (filter === 'correct') return item.isCorrect;
    return true;
  });

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-blue-700">
            Hasil Penilaian Otomatis · {submission.subjectName}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
            {submission.studentName}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            NIS {submission.nis} · Kelas {submission.className} · Token{' '}
            <span className="font-mono font-medium text-slate-700">{submission.token}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={onBackToPortal}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Kembali ke Portal Siswa</span>
        </button>
      </div>

      {submission.autoSubmittedByLock && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
          <div>
            <p className="font-bold">Ujian Dikumpulkan Otomatis oleh Pengunci Layar</p>
            <p className="mt-0.5 text-xs leading-relaxed text-red-800">
              Batas maksimal 3 kali pelanggaran pengunci layar tercapai sehingga jawaban langsung
              dikirim dan dinilai sistem.
            </p>
          </div>
        </div>
      )}

      {/* Score & Breakdown Summary */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-12 md:items-center">
          <div className="md:col-span-4 border-b border-slate-200 pb-6 md:border-b-0 md:border-r md:pb-0 md:pr-6">
            <p className="text-xs font-semibold text-slate-500">Nilai Akhir</p>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono text-5xl font-bold tracking-tight text-slate-950 tabular-nums">
                {submission.score}
              </span>
              <span className="text-sm text-slate-500">/ 100</span>
            </div>
            <div className="mt-3 flex items-center gap-2 text-sm font-semibold">
              {submission.passed ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Tuntas · {submission.predicate}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-red-700">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Belum Tuntas · {submission.predicate}</span>
                </span>
              )}
            </div>
          </div>

          <div className="md:col-span-8 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-500">Jawaban Benar</p>
              <p className="mt-1 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
                {submission.correctCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Jawaban Salah</p>
              <p className="mt-1 font-mono text-2xl font-bold text-red-700 tabular-nums">
                {submission.wrongCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Tidak Dijawab</p>
              <p className="mt-1 font-mono text-2xl font-bold text-slate-700 tabular-nums">
                {submission.unansweredCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Durasi &amp; Pelanggaran</p>
              <p className="mt-1 flex items-center gap-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                <Clock className="h-4 w-4 text-slate-400" />
                {formatDuration(submission.durationSeconds)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {submission.violationCount} pelanggaran layar
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Per-Question Review */}
      <section className="mt-8" aria-labelledby="pembahasan-heading">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <h2 id="pembahasan-heading" className="text-lg font-bold text-slate-950">
            Rincian Jawaban &amp; Kunci
          </h2>

          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {(
              [
                { id: 'all', label: `Semua (${submission.review.length})` },
                { id: 'wrong', label: `Salah/Kosong (${submission.wrongCount + submission.unansweredCount})` },
                { id: 'correct', label: `Benar (${submission.correctCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  filter === tab.id
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {filteredReview.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              Tidak ada soal pada kategori filter ini.
            </div>
          ) : (
            filteredReview.map((item) => {
              const studentOpt = item.options.find((o) => o.key === item.studentAnswer);
              const correctOpt = item.options.find((o) => o.key === item.correctAnswer);

              return (
                <article
                  key={item.questionId}
                  className="rounded-xl border border-slate-200 bg-white p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-slate-500 tabular-nums">
                      Soal #{item.number}
                    </span>
                    {item.isCorrect ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="h-4 w-4" />
                        Benar
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
                        <XCircle className="h-4 w-4" />
                        {item.studentAnswer ? 'Salah' : 'Tidak Dijawab'}
                      </span>
                    )}
                  </div>

                  <p className="mt-2 font-serif text-base leading-relaxed text-slate-900 whitespace-pre-line">
                    {item.stem}
                  </p>

                  <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <span className="text-slate-500">Jawaban Anda: </span>
                      <span className="font-semibold text-slate-900">
                        {item.studentAnswer
                          ? `${item.studentAnswer}. ${studentOpt?.text || ''}`
                          : 'Kosong'}
                      </span>
                    </div>
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
                      <span className="text-emerald-800">Kunci Jawaban: </span>
                      <span className="font-semibold text-emerald-950">
                        {item.correctAnswer}. {correctOpt?.text || ''}
                      </span>
                    </div>
                  </div>

                  {item.explanation && (
                    <p className="mt-3 text-xs leading-relaxed text-slate-600">
                      <strong className="text-slate-800">Pembahasan:</strong> {item.explanation}
                    </p>
                  )}
                </article>
              );
            })
          )}
        </div>
      </section>
    </main>
  );
};
