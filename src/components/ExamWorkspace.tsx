import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  Maximize2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { ExamSubmission, OptionKey, ViolationType } from '../types/exam.ts';
import { formatDuration, isVirtualKeyboardVisible } from '../utils/examLogic.ts';
import type { StartedExamPayload } from './StudentPortal.tsx';

interface NavigatorWithVirtualKeyboard extends Navigator {
  virtualKeyboard?: {
    overlaysContent: boolean;
    hide: () => void;
    show?: () => void;
  };
}

interface ExamWorkspaceProps {
  exam: StartedExamPayload;
  onFinished: (submission: ExamSubmission) => void;
}

const MAX_VIOLATIONS = 3;

export const ExamWorkspace: React.FC<ExamWorkspaceProps> = ({ exam, onFinished }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, OptionKey>>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  const [secondsLeft, setSecondsLeft] = useState(exam.subjectMeta.durationMinutes * 60);
  const [violationCount, setViolationCount] = useState(0);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(Boolean(document.fullscreenElement));
  const [keyboardHeldNotice, setKeyboardHeldNotice] = useState(false);

  const answersRef = useRef(answers);
  answersRef.current = answers;

  const isSubmittedRef = useRef(false);
  const hasEnteredFullscreenRef = useRef(Boolean(document.fullscreenElement));
  const lastViolationTimeRef = useRef(0);
  const examRootRef = useRef<HTMLDivElement | null>(null);
  const baselineViewportHeightRef = useRef<number>(
    typeof window !== 'undefined'
      ? window.visualViewport?.height || window.innerHeight
      : 0
  );

  const suppressVisualKeyboard = useCallback(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        active.isContentEditable)
    ) {
      active.blur();
    }

    const nav = navigator as NavigatorWithVirtualKeyboard;
    if (nav.virtualKeyboard) {
      try {
        nav.virtualKeyboard.overlaysContent = true;
        nav.virtualKeyboard.hide();
      } catch {
        // Ignore unsupported browser VirtualKeyboard calls
      }
    }

    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection clear error
    }
  }, []);

  const submitExamToServer = useCallback(
    async (autoSubmittedByLock: boolean) => {
      if (isSubmittedRef.current) return;
      isSubmittedRef.current = true;
      setSubmitting(true);
      setSubmitError(null);

      try {
        const res = await fetch('/api/exam/submit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${exam.sessionToken}`,
          },
          body: JSON.stringify({
            answers: answersRef.current,
            autoSubmittedByLock,
          }),
        });

        const data = (await res.json()) as { submission?: ExamSubmission; error?: string };
        if (!res.ok || !data.submission) {
          isSubmittedRef.current = false;
          setSubmitting(false);
          setSubmitError(data.error || 'Gagal mengumpulkan ujian. Silakan coba lagi.');
          return;
        }

        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        onFinished(data.submission);
      } catch {
        isSubmittedRef.current = false;
        setSubmitting(false);
        setSubmitError('Koneksi terputus saat mengumpulkan ujian. Klik Coba Lagi.');
      }
    },
    [exam.sessionToken, onFinished]
  );

  const reportViolation = useCallback(
    async (type: ViolationType, label: string) => {
      if (isSubmittedRef.current) return;

      // Throttle rapid simultaneous events (e.g. blur + visibilitychange firing together)
      const now = Date.now();
      if (now - lastViolationTimeRef.current < 1200) {
        return;
      }
      lastViolationTimeRef.current = now;

      setLockNotice(label);

      try {
        const res = await fetch('/api/exam/violation', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${exam.sessionToken}`,
          },
          body: JSON.stringify({ type, label }),
        });

        if (res.ok) {
          const data = (await res.json()) as { violationCount?: number };
          const updatedCount =
            typeof data.violationCount === 'number' ? data.violationCount : violationCount + 1;
          setViolationCount(updatedCount);
          if (updatedCount >= MAX_VIOLATIONS) {
            await submitExamToServer(true);
          }
        }
      } catch {
        setViolationCount((prev) => {
          const next = prev + 1;
          if (next >= MAX_VIOLATIONS) {
            void submitExamToServer(true);
          }
          return next;
        });
      }
    },
    [exam.sessionToken, submitExamToServer, violationCount]
  );

  // Countdown timer
  useEffect(() => {
    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          void submitExamToServer(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [submitExamToServer]);

  // Hold/block visual keyboard on tablets and phones during fullscreen exam mode
  useEffect(() => {
    const rootEl = document.documentElement;
    const prevPolicy = rootEl.getAttribute('virtualkeyboardpolicy');
    rootEl.setAttribute('virtualkeyboardpolicy', 'manual');
    suppressVisualKeyboard();

    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        target.blur();
        suppressVisualKeyboard();
        setKeyboardHeldNotice(true);
        window.setTimeout(() => setKeyboardHeldNotice(false), 3000);
      }
    };

    const handleSelectStart = (e: Event) => {
      e.preventDefault();
    };

    const handleVisualViewportChange = () => {
      const vv = window.visualViewport;
      if (!vv) return;

      if (!isVirtualKeyboardVisible(vv.height, baselineViewportHeightRef.current)) {
        if (vv.height > baselineViewportHeightRef.current) {
          baselineViewportHeightRef.current = vv.height;
        }
        return;
      }

      // Soft keyboard appeared on tablet/phone: immediately suppress & hold fullscreen layout
      suppressVisualKeyboard();
      window.scrollTo(0, 0);
      examRootRef.current?.focus({ preventScroll: true });
      setKeyboardHeldNotice(true);
      window.setTimeout(() => setKeyboardHeldNotice(false), 3000);
    };

    const handleOrientationChange = () => {
      window.setTimeout(() => {
        baselineViewportHeightRef.current =
          window.visualViewport?.height || window.innerHeight;
        suppressVisualKeyboard();
      }, 250);
    };

    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('selectstart', handleSelectStart);
    window.visualViewport?.addEventListener('resize', handleVisualViewportChange);
    window.addEventListener('orientationchange', handleOrientationChange);

    return () => {
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('selectstart', handleSelectStart);
      window.visualViewport?.removeEventListener('resize', handleVisualViewportChange);
      window.removeEventListener('orientationchange', handleOrientationChange);
      const nav = navigator as NavigatorWithVirtualKeyboard;
      if (nav.virtualKeyboard) {
        try {
          nav.virtualKeyboard.overlaysContent = false;
        } catch {
          // Ignore
        }
      }
      if (prevPolicy === null) {
        rootEl.removeAttribute('virtualkeyboardpolicy');
      } else {
        rootEl.setAttribute('virtualkeyboardpolicy', prevPolicy);
      }
    };
  }, [suppressVisualKeyboard]);

  // Anti-cheat screen lock listeners
  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (active) {
        hasEnteredFullscreenRef.current = true;
        suppressVisualKeyboard();
        baselineViewportHeightRef.current =
          window.visualViewport?.height || window.innerHeight;
      } else if (hasEnteredFullscreenRef.current && !isSubmittedRef.current) {
        void reportViolation(
          'fullscreen_exit',
          'Peserta keluar dari mode layar penuh (Fullscreen Lock) saat ujian berlangsung.'
        );
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden && !isSubmittedRef.current) {
        void reportViolation(
          'tab_switch',
          'Peserta berpindah tab atau meminimalkan peramban saat ujian berlangsung.'
        );
      }
    };

    const handleWindowBlur = () => {
      window.setTimeout(() => {
        const vvHeight = window.visualViewport?.height || window.innerHeight;
        const keyboardOpening = isVirtualKeyboardVisible(
          vvHeight,
          baselineViewportHeightRef.current
        );
        if (keyboardOpening) {
          suppressVisualKeyboard();
          return;
        }
        if (!document.hasFocus() && !document.hidden && !isSubmittedRef.current) {
          void reportViolation(
            'window_blur',
            'Fokus layar berpindah keluar dari jendela ujian.'
          );
        }
      }, 200);
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      void reportViolation('context_menu', 'Upaya membuka menu klik kanan diblokir.');
    };

    const handleCopyCutPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      void reportViolation('copy_attempt', 'Upaya menyalin atau menempel teks soal diblokir.');
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const keyLower = e.key.toLowerCase();
      const isCtrlOrCmd = e.ctrlKey || e.metaKey;

      if (
        e.key === 'F12' ||
        (isCtrlOrCmd && e.shiftKey && ['i', 'j', 'c'].includes(keyLower)) ||
        (isCtrlOrCmd && ['c', 'v', 'x', 'u', 's', 'p'].includes(keyLower))
      ) {
        e.preventDefault();
        void reportViolation(
          'shortcut_blocked',
          `Pintasan keyboard (${e.key.toUpperCase()}) diblokir selama ujian.`
        );
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('copy', handleCopyCutPaste);
    document.addEventListener('cut', handleCopyCutPaste);
    document.addEventListener('paste', handleCopyCutPaste);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('copy', handleCopyCutPaste);
      document.removeEventListener('cut', handleCopyCutPaste);
      document.removeEventListener('paste', handleCopyCutPaste);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [reportViolation, suppressVisualKeyboard]);

  async function handleEnterFullscreen() {
    suppressVisualKeyboard();
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        hasEnteredFullscreenRef.current = true;
        setIsFullscreen(true);
      }
    } catch {
      // Ignore if browser/iframe restricts fullscreen
    }
    setLockNotice(null);
  }

  const questions = exam.questions;
  const currentQuestion = questions[currentIndex];
  const answeredCount = Object.keys(answers).length;
  const unansweredCount = questions.length - answeredCount;
  const isFlagged = Boolean(flagged[currentQuestion.id]);
  const selectedOption = answers[currentQuestion.id];
  const lowTimeWarning = secondsLeft <= 300;

  return (
    <div
      ref={examRootRef}
      tabIndex={-1}
      inputMode="none"
      data-virtual-keyboard-lock="active"
      {...({ virtualkeyboardpolicy: 'manual' } as Record<string, string>)}
      className="exam-lock-surface min-h-screen bg-slate-50 text-slate-900 outline-none"
    >
      {/* Top Exam Guard Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">
              {exam.student.name} · NIS {exam.student.nis} · Kelas {exam.student.className}
            </p>
            <h1 className="text-sm font-bold text-slate-950 sm:text-base truncate">
              {exam.subjectMeta.name}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-5">
            <div
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold tabular-nums sm:px-3 ${
                violationCount > 0
                  ? 'border-red-200 bg-red-50 text-red-700'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}
              title="Jumlah pelanggaran pengunci layar"
            >
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">
                Pelanggaran: {violationCount}/{MAX_VIOLATIONS}
              </span>
            </div>

            <div
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-sm font-semibold tabular-nums sm:px-3 ${
                lowTimeWarning
                  ? 'border-amber-300 bg-amber-50 text-amber-800'
                  : 'border-slate-200 bg-slate-50 text-slate-900'
              }`}
              aria-label="Sisa waktu ujian"
            >
              <Clock className="h-4 w-4 shrink-0" />
              <span>{formatDuration(secondsLeft)}</span>
            </div>

            {!isFullscreen && (
              <button
                type="button"
                onClick={handleEnterFullscreen}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors sm:px-3"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Layar Penuh</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setConfirmSubmitOpen(true)}
              className="whitespace-nowrap shrink-0 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors sm:px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Kumpulkan Ujian
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
        {keyboardHeldNotice && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" />
            <span>
              Mode keyboard visual ditahan selama layar penuh ujian. Ketuk langsung pilihan A, B,
              C, atau D.
            </span>
          </div>
        )}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Question Stage */}
          <section className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
              <div className="text-xs font-semibold text-slate-500">
                <span className="text-slate-900 tabular-nums">
                  Soal {currentQuestion.number} dari {questions.length}
                </span>
                <span aria-hidden="true"> · </span>
                <span>{currentQuestion.topic}</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  setFlagged((prev) => ({
                    ...prev,
                    [currentQuestion.id]: !prev[currentQuestion.id],
                  }))
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  isFlagged
                    ? 'border-amber-300 bg-amber-50 text-amber-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                <span>{isFlagged ? 'Ditandai Ragu-ragu' : 'Tandai Ragu-ragu'}</span>
              </button>
            </div>

            <div className="mt-6">
              <p className="font-serif text-lg leading-relaxed text-slate-950 whitespace-pre-line sm:text-[19px]">
                {currentQuestion.stem}
              </p>
            </div>

            <div
              className="mt-6 space-y-3"
              role="radiogroup"
              aria-label={`Pilihan jawaban soal nomor ${currentQuestion.number}`}
            >
              {currentQuestion.options.map((opt) => {
                const isChecked = selectedOption === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    role="radio"
                    aria-checked={isChecked}
                    onClick={() =>
                      setAnswers((prev) => ({
                        ...prev,
                        [currentQuestion.id]: opt.key,
                      }))
                    }
                    className={`flex w-full items-start gap-3.5 rounded-xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                      isChecked
                        ? 'border-blue-700 bg-blue-50/50 text-slate-950'
                        : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold ${
                        isChecked
                          ? 'border-blue-700 bg-blue-700 text-white'
                          : 'border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {opt.key}
                    </span>
                    <span className="pt-0.5 text-sm leading-relaxed sm:text-base">{opt.text}</span>
                  </button>
                );
              })}
            </div>

            <div className="mt-8 flex items-center justify-between border-t border-slate-200 pt-5">
              <button
                type="button"
                disabled={currentIndex === 0}
                onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Sebelumnya</span>
              </button>

              {currentIndex < questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setCurrentIndex((i) => Math.min(questions.length - 1, i + 1))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 transition-colors"
                >
                  <span>Berikutnya</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmSubmitOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 transition-colors"
                >
                  <span>Selesai &amp; Kumpulkan</span>
                  <CheckCircle2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </section>

          {/* Right Column: Question Navigator & Guard Info */}
          <aside className="lg:col-span-4 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h2 className="text-sm font-bold text-slate-900">Navigasi Nomor Soal</h2>
                <span className="font-mono text-xs tabular-nums text-slate-600">
                  {answeredCount}/{questions.length} dijawab
                </span>
              </div>

              <div className="mt-4 grid grid-cols-5 gap-2 sm:grid-cols-7 lg:grid-cols-5">
                {questions.map((q, idx) => {
                  const isActive = idx === currentIndex;
                  const isAnswered = Boolean(answers[q.id]);
                  const isQFlagged = Boolean(flagged[q.id]);

                  let btnClass =
                    'border-slate-200 bg-white text-slate-700 hover:border-slate-400';
                  if (isQFlagged) {
                    btnClass = 'border-amber-400 bg-amber-50 text-amber-900';
                  } else if (isAnswered) {
                    btnClass = 'border-emerald-600 bg-emerald-50 text-emerald-900';
                  }
                  if (isActive) {
                    btnClass += ' ring-2 ring-blue-700 ring-offset-1 font-bold';
                  }

                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setCurrentIndex(idx)}
                      aria-label={`Soal nomor ${q.number}${
                        isAnswered ? ', sudah dijawab' : ', belum dijawab'
                      }${isQFlagged ? ', ditandai ragu-ragu' : ''}`}
                      className={`flex h-10 items-center justify-center rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${btnClass}`}
                    >
                      {q.number}
                    </button>
                  );
                })}
              </div>

              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-slate-200 pt-3 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded border border-emerald-600 bg-emerald-50" />
                  Dijawab
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded border border-amber-400 bg-amber-50" />
                  Ragu-ragu
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded border border-slate-300 bg-white" />
                  Kosong
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
                <span>Pengunci Layar &amp; Keyboard Visual Aktif</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Klik kanan, salin teks, perpindahan tab/jendela, keluar dari layar penuh, serta
                keyboard visual pada tablet dan HP ditahan otomatis selama ujian berlangsung.
              </p>
            </div>
          </aside>
        </div>
      </main>

      {/* Anti-Cheat Lock Warning Modal */}
      {lockNotice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="lock-warning-title"
        >
          <div className="w-full max-w-md rounded-xl border border-red-200 bg-white p-6 shadow-2xl">
            <div className="flex items-center gap-3 text-red-700">
              <AlertTriangle className="h-6 w-6 shrink-0" />
              <h2 id="lock-warning-title" className="text-lg font-bold">
                Peringatan Pengunci Layar
              </h2>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-slate-700">{lockNotice}</p>
            <p className="mt-2 text-xs font-semibold text-red-700 tabular-nums">
              Pelanggaran tercatat: {violationCount} dari {MAX_VIOLATIONS}. Pada pelanggaran ke-
              {MAX_VIOLATIONS}, ujian akan dikumpulkan otomatis.
            </p>
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={handleEnterFullscreen}
                className="rounded-lg bg-red-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-800 transition-colors"
              >
                Kembali ke Layar Penuh &amp; Lanjutkan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Submit Confirmation Modal */}
      {confirmSubmitOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-submit-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h2 id="confirm-submit-title" className="text-lg font-bold text-slate-950">
              Konfirmasi Pengumpulan Ujian
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Anda telah menjawab{' '}
              <strong className="tabular-nums text-slate-900">
                {answeredCount} dari {questions.length}
              </strong>{' '}
              soal.
              {unansweredCount > 0 && (
                <span className="block mt-1 text-amber-700 font-medium">
                  Masih ada {unansweredCount} soal yang belum dijawab.
                </span>
              )}
            </p>

            {submitError && (
              <p role="alert" className="mt-3 rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
                {submitError}
              </p>
            )}

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmSubmitOpen(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Periksa Kembali
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitExamToServer(false)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {submitting ? 'Menilai Otomatis...' : 'Ya, Kumpulkan Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
