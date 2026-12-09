import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  FileUp,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatFirestoreErrorMessage } from '../firebase.ts';
import type { OptionKey, Question, SubjectId, SubjectMeta } from '../types/exam.ts';
import {
  deleteCustomQuestionFromFirestore,
  markBuiltinQuestionDeletedInFirestore,
  syncCustomQuestionsToFirestore,
  upsertQuestionToFirestore,
} from '../utils/firebaseSync.ts';
import type { ExtractedQuestionDraft } from '../utils/questionParser.ts';

interface SelectableDraft extends ExtractedQuestionDraft {
  selected: boolean;
}

interface QuestionBankTabProps {
  teacherToken: string;
  firebaseUser: User | null;
  allowRetake: boolean;
  subjects: SubjectMeta[];
  questions: Record<SubjectId, Question[]>;
  editedBuiltinQuestions?: Record<string, Question>;
  deletedBuiltinIds?: string[];
  onBankUpdated: (
    subjects: SubjectMeta[],
    questions: Record<SubjectId, Question[]>,
    editedBuiltinQuestions?: Record<string, Question>,
    deletedBuiltinIds?: string[]
  ) => void;
  onStatus: (msg: { type: 'success' | 'error'; text: string }) => void;
  onSyncedNow: () => void;
  onFirebaseError?: (msg: string) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

export const QuestionBankTab: React.FC<QuestionBankTabProps> = ({
  teacherToken,
  firebaseUser,
  allowRetake,
  subjects,
  questions,
  editedBuiltinQuestions,
  onBankUpdated,
  onStatus,
  onSyncedNow,
  onFirebaseError,
}) => {
  const [bankSubject, setBankSubject] = useState<SubjectId>('matematika');
  const [panelMode, setPanelMode] = useState<'none' | 'manual' | 'upload'>('none');

  // Manual question form state
  const [manualSubject, setManualSubject] = useState<SubjectId>('matematika');
  const [manualTopic, setManualTopic] = useState('');
  const [manualStem, setManualStem] = useState('');
  const [manualOptionA, setManualOptionA] = useState('');
  const [manualOptionB, setManualOptionB] = useState('');
  const [manualOptionC, setManualOptionC] = useState('');
  const [manualOptionD, setManualOptionD] = useState('');
  const [manualCorrect, setManualCorrect] = useState<OptionKey>('A');
  const [manualExplanation, setManualExplanation] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);

  // PDF/Word import state
  const [uploadSubject, setUploadSubject] = useState<SubjectId>('matematika');
  const [uploadDefaultTopic, setUploadDefaultTopic] = useState('Impor Dokumen');
  const [parsingFile, setParsingFile] = useState(false);
  const [parsedFilename, setParsedFilename] = useState<string | null>(null);
  const [parserMethod, setParserMethod] = useState<'rule' | 'gemini' | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<SelectableDraft[]>([]);
  const [savingDrafts, setSavingDrafts] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Inline edit question state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editSubject, setEditSubject] = useState<SubjectId>('matematika');
  const [editTopic, setEditTopic] = useState('');
  const [editStem, setEditStem] = useState('');
  const [editOptionA, setEditOptionA] = useState('');
  const [editOptionB, setEditOptionB] = useState('');
  const [editOptionC, setEditOptionC] = useState('');
  const [editOptionD, setEditOptionD] = useState('');
  const [editCorrect, setEditCorrect] = useState<OptionKey>('A');
  const [editExplanation, setEditExplanation] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);

  function openManualForm() {
    setManualSubject(bankSubject);
    setPanelMode((prev) => (prev === 'manual' ? 'none' : 'manual'));
  }

  function openUploadPanel() {
    setUploadSubject(bankSubject);
    setPanelMode((prev) => (prev === 'upload' ? 'none' : 'upload'));
  }

  async function syncSavedQuestionsToCloud(saved: Question[]) {
    if (!firebaseUser || !firebaseUser.emailVerified || saved.length === 0) return false;
    try {
      await syncCustomQuestionsToFirestore(firebaseUser, saved, allowRetake);
      onSyncedNow();
      return true;
    } catch (err) {
      const msg = formatFirestoreErrorMessage(err);
      onFirebaseError?.(msg);
      return false;
    }
  }

  async function handleAddManualQuestion(e: React.FormEvent) {
    e.preventDefault();
    setManualSubmitting(true);

    try {
      const res = await fetch('/api/teacher/questions/add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${teacherToken}`,
        },
        body: JSON.stringify({
          subject: manualSubject,
          topic: manualTopic,
          stem: manualStem,
          optionA: manualOptionA,
          optionB: manualOptionB,
          optionC: manualOptionC,
          optionD: manualOptionD,
          correctAnswer: manualCorrect,
          explanation: manualExplanation,
        }),
      });

      const data = (await res.json()) as {
        question?: Question;
        subjects?: SubjectMeta[];
        questions?: Record<SubjectId, Question[]>;
        error?: string;
      };

      if (!res.ok || !data.subjects || !data.questions || !data.question) {
        onStatus({ type: 'error', text: data.error || 'Gagal menyimpan soal baru.' });
        return;
      }

      onBankUpdated(data.subjects, data.questions);
      setBankSubject(manualSubject);

      const syncedCloud = await syncSavedQuestionsToCloud([data.question]);

      setManualStem('');
      setManualOptionA('');
      setManualOptionB('');
      setManualOptionC('');
      setManualOptionD('');
      setManualExplanation('');
      setManualTopic('');
      setManualCorrect('A');

      onStatus({
        type: 'success',
        text: `Soal nomor ${data.question.number} berhasil ditambahkan ke ${
          data.subjects.find((s) => s.id === manualSubject)?.name || manualSubject
        }${syncedCloud ? ' & disinkronkan ke Firebase' : ''}.`,
      });
    } catch {
      onStatus({ type: 'error', text: 'Gagal terhubung ke server saat menyimpan soal.' });
    } finally {
      setManualSubmitting(false);
    }
  }

  async function handleQuestionFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      onStatus({ type: 'error', text: 'Ukuran berkas maksimal 10 MB.' });
      return;
    }

    setParsingFile(true);
    setParseWarnings([]);
    setDrafts([]);
    setParsedFilename(file.name);
    setParserMethod(null);

    try {
      const buffer = await file.arrayBuffer();
      const fileBase64 = arrayBufferToBase64(buffer);

      const res = await fetch('/api/teacher/questions/parse-file', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${teacherToken}`,
        },
        body: JSON.stringify({
          filename: file.name,
          fileBase64,
          subject: uploadSubject,
          defaultTopic: uploadDefaultTopic,
        }),
      });

      const data = (await res.json()) as {
        questions?: ExtractedQuestionDraft[];
        parserMethod?: 'rule' | 'gemini';
        warnings?: string[];
        error?: string;
      };

      if (!res.ok || !data.questions || data.questions.length === 0) {
        setParseWarnings(data.warnings || []);
        onStatus({
          type: 'error',
          text: data.error || 'Tidak ada soal pilihan ganda yang berhasil dibaca dari berkas.',
        });
        return;
      }

      setDrafts(data.questions.map((d) => ({ ...d, selected: true })));
      setParserMethod(data.parserMethod || 'rule');
      setParseWarnings(data.warnings || []);
    } catch {
      onStatus({
        type: 'error',
        text: 'Gagal membaca berkas soal. Periksa format .pdf atau .docx Anda.',
      });
    } finally {
      setParsingFile(false);
    }
  }

  function updateDraft(tempId: string, patch: Partial<SelectableDraft>) {
    setDrafts((prev) => prev.map((d) => (d.tempId === tempId ? { ...d, ...patch } : d)));
  }

  async function handleSaveSelectedDrafts() {
    const chosen = drafts.filter((d) => d.selected);
    if (chosen.length === 0) {
      onStatus({ type: 'error', text: 'Pilih minimal satu soal hasil impor untuk disimpan.' });
      return;
    }

    setSavingDrafts(true);
    try {
      const res = await fetch('/api/teacher/questions/bulk-add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${teacherToken}`,
        },
        body: JSON.stringify({
          questions: chosen.map((d) => ({
            subject: d.subject,
            topic: d.topic,
            stem: d.stem,
            optionA: d.optionA,
            optionB: d.optionB,
            optionC: d.optionC,
            optionD: d.optionD,
            correctAnswer: d.correctAnswer,
            explanation: d.explanation,
            sourceType: d.sourceType,
          })),
        }),
      });

      const data = (await res.json()) as {
        addedCount?: number;
        addedQuestions?: Question[];
        subjects?: SubjectMeta[];
        questions?: Record<SubjectId, Question[]>;
        error?: string;
      };

      if (!res.ok || !data.subjects || !data.questions || !data.addedQuestions) {
        onStatus({ type: 'error', text: data.error || 'Gagal menyimpan soal hasil impor.' });
        return;
      }

      onBankUpdated(data.subjects, data.questions);
      setBankSubject(uploadSubject);
      const syncedCloud = await syncSavedQuestionsToCloud(data.addedQuestions);

      setDrafts([]);
      setParsedFilename(null);
      setParseWarnings([]);
      setPanelMode('none');

      onStatus({
        type: 'success',
        text: `Berhasil menambahkan ${data.addedCount} soal baru dari dokumen${
          syncedCloud ? ' & disinkronkan ke Firebase' : ''
        }.`,
      });
    } catch {
      onStatus({ type: 'error', text: 'Gagal terhubung ke server saat menyimpan soal.' });
    } finally {
      setSavingDrafts(false);
    }
  }

  function startEditingQuestion(q: Question) {
    const optMap = new Map(q.options.map((o) => [o.key, o.text]));
    setConfirmDeleteId(null);
    setEditingId(q.id);
    setEditSubject(q.subject);
    setEditTopic(q.topic || '');
    setEditStem(q.stem);
    setEditOptionA(optMap.get('A') || '');
    setEditOptionB(optMap.get('B') || '');
    setEditOptionC(optMap.get('C') || '');
    setEditOptionD(optMap.get('D') || '');
    setEditCorrect(q.correctAnswer);
    setEditExplanation(q.explanation || '');
  }

  async function handleSaveEditQuestion(e: React.FormEvent, original: Question) {
    e.preventDefault();
    setEditSubmitting(true);

    try {
      const res = await fetch(`/api/teacher/questions/${encodeURIComponent(original.id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${teacherToken}`,
        },
        body: JSON.stringify({
          subject: editSubject,
          topic: editTopic,
          stem: editStem,
          optionA: editOptionA,
          optionB: editOptionB,
          optionC: editOptionC,
          optionD: editOptionD,
          correctAnswer: editCorrect,
          explanation: editExplanation,
        }),
      });

      const data = (await res.json()) as {
        question?: Question;
        subjects?: SubjectMeta[];
        questions?: Record<SubjectId, Question[]>;
        editedBuiltinQuestions?: Record<string, Question>;
        deletedBuiltinIds?: string[];
        error?: string;
      };

      if (!res.ok || !data.subjects || !data.questions || !data.question) {
        onStatus({ type: 'error', text: data.error || 'Gagal menyimpan perubahan soal.' });
        return;
      }

      onBankUpdated(
        data.subjects,
        data.questions,
        data.editedBuiltinQuestions,
        data.deletedBuiltinIds
      );
      setBankSubject(data.question.subject);
      setEditingId(null);

      let syncedCloud = false;
      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          await upsertQuestionToFirestore(firebaseUser, data.question, allowRetake);
          onSyncedNow();
          syncedCloud = true;
        } catch (err) {
          onFirebaseError?.(formatFirestoreErrorMessage(err));
        }
      }

      onStatus({
        type: 'success',
        text: `Perubahan soal nomor ${data.question.number} berhasil disimpan${
          syncedCloud ? ' & disinkronkan ke Firebase' : ''
        }.`,
      });
    } catch {
      onStatus({ type: 'error', text: 'Gagal terhubung ke server saat menyimpan perubahan.' });
    } finally {
      setEditSubmitting(false);
    }
  }

  async function handleDeleteQuestion(q: Question) {
    setDeletingId(q.id);
    setConfirmDeleteId(null);
    try {
      const res = await fetch(`/api/teacher/questions/${encodeURIComponent(q.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${teacherToken}` },
      });

      const data = (await res.json()) as {
        isBuiltin?: boolean;
        subjects?: SubjectMeta[];
        questions?: Record<SubjectId, Question[]>;
        editedBuiltinQuestions?: Record<string, Question>;
        deletedBuiltinIds?: string[];
        error?: string;
      };

      if (!res.ok || !data.subjects || !data.questions) {
        onStatus({ type: 'error', text: data.error || 'Gagal menghapus soal.' });
        return;
      }

      onBankUpdated(
        data.subjects,
        data.questions,
        data.editedBuiltinQuestions,
        data.deletedBuiltinIds
      );
      if (editingId === q.id) {
        setEditingId(null);
      }

      let syncedCloud = false;
      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          if (data.isBuiltin) {
            await markBuiltinQuestionDeletedInFirestore(firebaseUser, q.id, q.subject, allowRetake);
          } else {
            await deleteCustomQuestionFromFirestore(firebaseUser.uid, q.id);
          }
          onSyncedNow();
          syncedCloud = true;
        } catch (err) {
          onFirebaseError?.(formatFirestoreErrorMessage(err));
        }
      }

      onStatus({
        type: 'success',
        text: `Soal nomor ${q.number} berhasil dihapus${
          syncedCloud ? ' & disinkronkan ke Firebase' : ''
        }.`,
      });
    } catch {
      onStatus({ type: 'error', text: 'Gagal terhubung ke server.' });
    } finally {
      setDeletingId(null);
    }
  }

  const activeQuestions = questions[bankSubject] || [];
  const activeSubjectMeta = subjects.find((s) => s.id === bankSubject);
  const selectedDraftCount = drafts.filter((d) => d.selected).length;

  return (
    <section className="mt-6 space-y-5">
      {/* Toolbar: Subject Tabs + Add Manual / Import PDF-Word Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          {subjects.map((sub) => (
            <button
              key={sub.id}
              type="button"
              onClick={() => setBankSubject(sub.id)}
              className={`whitespace-nowrap rounded-md px-3.5 py-1.5 text-xs font-semibold ${
                bankSubject === sub.id
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              {sub.name} ({sub.questionCount})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openManualForm}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              panelMode === 'manual'
                ? 'bg-slate-950 text-white'
                : 'bg-blue-700 text-white hover:bg-blue-800'
            }`}
          >
            <Plus className="h-4 w-4" />
            <span>Tambah Soal Manual</span>
          </button>

          <button
            type="button"
            onClick={openUploadPanel}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
              panelMode === 'upload'
                ? 'border-blue-700 bg-blue-50 text-blue-800'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
            }`}
          >
            <FileUp className="h-4 w-4 text-blue-700" />
            <span>Impor Soal PDF / Word</span>
          </button>
        </div>
      </div>

      {/* Panel A: Manual Question Builder */}
      {panelMode === 'manual' && (
        <div className="rounded-xl border border-blue-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-950">Tambah Soal Pilihan Ganda Manual</h2>
              <p className="text-xs text-slate-500">
                Soal baru langsung aktif pada ujian siswa dan ikut dinilai otomatis.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanelMode('none')}
              aria-label="Tutup form tambah soal"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={(e) => void handleAddManualQuestion(e)} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Mata Pelajaran</label>
                <select
                  value={manualSubject}
                  onChange={(e) => setManualSubject(e.target.value as SubjectId)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  {subjects.map((sub) => (
                    <option key={sub.id} value={sub.id}>
                      {sub.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Topik / Materi
                </label>
                <input
                  type="text"
                  value={manualTopic}
                  onChange={(e) => setManualTopic(e.target.value)}
                  placeholder="mis. Aljabar Linear"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Kunci Jawaban Benar
                </label>
                <select
                  value={manualCorrect}
                  onChange={(e) => setManualCorrect(e.target.value as OptionKey)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800"
                >
                  <option value="A">Pilihan A</option>
                  <option value="B">Pilihan B</option>
                  <option value="C">Pilihan C</option>
                  <option value="D">Pilihan D</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Pertanyaan Soal</label>
              <textarea
                rows={3}
                required
                value={manualStem}
                onChange={(e) => setManualStem(e.target.value)}
                placeholder="Tuliskan teks soal lengkap di sini..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Opsi A</label>
                <input
                  type="text"
                  required
                  value={manualOptionA}
                  onChange={(e) => setManualOptionA(e.target.value)}
                  placeholder="Isi pilihan A"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Opsi B</label>
                <input
                  type="text"
                  required
                  value={manualOptionB}
                  onChange={(e) => setManualOptionB(e.target.value)}
                  placeholder="Isi pilihan B"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Opsi C</label>
                <input
                  type="text"
                  required
                  value={manualOptionC}
                  onChange={(e) => setManualOptionC(e.target.value)}
                  placeholder="Isi pilihan C"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Opsi D</label>
                <input
                  type="text"
                  required
                  value={manualOptionD}
                  onChange={(e) => setManualOptionD(e.target.value)}
                  placeholder="Isi pilihan D"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Pembahasan (Opsional)
              </label>
              <input
                type="text"
                value={manualExplanation}
                onChange={(e) => setManualExplanation(e.target.value)}
                placeholder="Ringkasan penyelesaian untuk review siswa"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPanelMode('none')}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={manualSubmitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />
                <span>{manualSubmitting ? 'Menyimpan...' : 'Simpan Soal ke Bank Soal'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Panel B: PDF / Word Upload & Editable Review */}
      {panelMode === 'upload' && (
        <div className="rounded-xl border border-blue-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-950">
                Impor Soal dari Berkas PDF atau Word (.docx)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Unggah naskah soal pilihan ganda berformat <code className="font-mono">.pdf</code>,{' '}
                <code className="font-mono">.docx</code>, atau <code className="font-mono">.txt</code>{' '}
                (dengan opsi A, B, C, D). Anda dapat meninjau &amp; menyunting kunci jawaban sebelum
                disimpan.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanelMode('none')}
              aria-label="Tutup panel impor PDF dan Word"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Mata Pelajaran Tujuan
              </label>
              <select
                value={uploadSubject}
                onChange={(e) => setUploadSubject(e.target.value as SubjectId)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                {subjects.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Topik Default</label>
              <input
                type="text"
                value={uploadDefaultTopic}
                onChange={(e) => setUploadDefaultTopic(e.target.value)}
                placeholder="mis. Latihan Bab 3"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors">
                <FileUp className="h-4 w-4" />
                <span>{parsingFile ? 'Membaca Berkas...' : 'Pilih File PDF / Word'}</span>
                <input
                  type="file"
                  accept=".pdf,.docx,.doc,.txt"
                  disabled={parsingFile}
                  onChange={(e) => void handleQuestionFileChange(e)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {parseWarnings.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="space-y-1">
                {parseWarnings.map((w, idx) => (
                  <p key={idx}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {drafts.length > 0 && (
            <div className="space-y-3 border-t border-slate-200 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <FileText className="h-4 w-4 text-blue-700" />
                  <span>
                    Pratinjau {drafts.length} soal dari {parsedFilename}
                  </span>
                  {parserMethod === 'gemini' && (
                    <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
                      <Sparkles className="h-3 w-3" />
                      Ekstraksi Cerdas
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={savingDrafts || selectedDraftCount === 0}
                  onClick={() => void handleSaveSelectedDrafts()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    {savingDrafts
                      ? 'Menyimpan...'
                      : `Simpan ${selectedDraftCount} Soal Terpilih`}
                  </span>
                </button>
              </div>

              <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                {drafts.map((d, idx) => (
                  <div
                    key={d.tempId}
                    className={`rounded-xl border p-4 text-xs ${
                      d.selected
                        ? 'border-blue-200 bg-slate-50/70'
                        : 'border-slate-200 bg-slate-100/60 opacity-60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-2 font-bold text-slate-900">
                        <input
                          type="checkbox"
                          checked={d.selected}
                          onChange={(e) => updateDraft(d.tempId, { selected: e.target.checked })}
                          className="h-4 w-4 rounded border-slate-300 text-blue-700"
                        />
                        <span>Butir Impor #{idx + 1}</span>
                      </label>

                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={d.topic}
                          onChange={(e) => updateDraft(d.tempId, { topic: e.target.value })}
                          placeholder="Topik"
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                        />
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                          <span>Kunci:</span>
                          <select
                            value={d.correctAnswer}
                            onChange={(e) =>
                              updateDraft(d.tempId, {
                                correctAnswer: e.target.value as OptionKey,
                                hasExplicitKey: true,
                              })
                            }
                            className={`rounded border px-2 py-1 text-xs font-bold ${
                              d.hasExplicitKey
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                                : 'border-amber-400 bg-amber-50 text-amber-900'
                            }`}
                          >
                            <option value="A">A</option>
                            <option value="B">B</option>
                            <option value="C">C</option>
                            <option value="D">D</option>
                          </select>
                        </label>
                      </div>
                    </div>

                    <textarea
                      rows={2}
                      value={d.stem}
                      onChange={(e) => updateDraft(d.tempId, { stem: e.target.value })}
                      className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                    />

                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(['A', 'B', 'C', 'D'] as const).map((key) => {
                        const field = `option${key}` as
                          | 'optionA'
                          | 'optionB'
                          | 'optionC'
                          | 'optionD';
                        return (
                          <div key={key} className="flex items-center gap-1.5">
                            <span className="w-5 font-mono font-bold text-slate-600">{key}.</span>
                            <input
                              type="text"
                              value={d[field]}
                              onChange={(e) => updateDraft(d.tempId, { [field]: e.target.value })}
                              className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Active Subject Meta Info */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <BookOpen className="h-4 w-4" />
          {activeSubjectMeta?.sourceLabel} · Total {activeQuestions.length} butir soal
        </span>
      </div>

      {/* Question List */}
      <div className="space-y-3">
        {activeQuestions.map((q) => {
          const isCustom = q.sourceType && q.sourceType !== 'builtin';
          const isEditedBuiltin = !isCustom && Boolean(editedBuiltinQuestions?.[q.id]);
          const sourceLabel =
            q.sourceType === 'pdf'
              ? 'Impor PDF'
              : q.sourceType === 'word'
              ? 'Impor Word'
              : q.sourceType === 'manual'
              ? 'Tambah Manual'
              : isEditedBuiltin
              ? 'Bawaan (Diedit)'
              : 'Bawaan';

          const isEditing = editingId === q.id;
          const isConfirmingDelete = confirmDeleteId === q.id;
          const canDelete = activeQuestions.length > 1;

          return (
            <article
              key={q.id}
              className={`rounded-xl border bg-white p-5 ${
                isEditing ? 'border-blue-300 ring-1 ring-blue-200' : 'border-slate-200'
              }`}
            >
              {isEditing ? (
                <form
                  onSubmit={(e) => void handleSaveEditQuestion(e, q)}
                  className="space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <span className="font-mono text-xs font-bold text-blue-800">
                      Edit Soal No. {q.number}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      aria-label={`Batal edit soal nomor ${q.number}`}
                      className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Mata Pelajaran
                      </label>
                      <select
                        value={editSubject}
                        onChange={(e) => setEditSubject(e.target.value as SubjectId)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                      >
                        {subjects.map((sub) => (
                          <option key={sub.id} value={sub.id}>
                            {sub.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Topik / Materi
                      </label>
                      <input
                        type="text"
                        value={editTopic}
                        onChange={(e) => setEditTopic(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Kunci Jawaban Benar
                      </label>
                      <select
                        value={editCorrect}
                        onChange={(e) => setEditCorrect(e.target.value as OptionKey)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800"
                      >
                        <option value="A">Pilihan A</option>
                        <option value="B">Pilihan B</option>
                        <option value="C">Pilihan C</option>
                        <option value="D">Pilihan D</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Pertanyaan Soal
                    </label>
                    <textarea
                      rows={3}
                      required
                      value={editStem}
                      onChange={(e) => setEditStem(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">Opsi A</label>
                      <input
                        type="text"
                        required
                        value={editOptionA}
                        onChange={(e) => setEditOptionA(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">Opsi B</label>
                      <input
                        type="text"
                        required
                        value={editOptionB}
                        onChange={(e) => setEditOptionB(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">Opsi C</label>
                      <input
                        type="text"
                        required
                        value={editOptionC}
                        onChange={(e) => setEditOptionC(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">Opsi D</label>
                      <input
                        type="text"
                        required
                        value={editOptionD}
                        onChange={(e) => setEditOptionD(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Pembahasan (Opsional)
                    </label>
                    <input
                      type="text"
                      value={editExplanation}
                      onChange={(e) => setEditExplanation(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={editSubmitting}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{editSubmitting ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-slate-700 tabular-nums">
                        No. {q.number} · {q.topic}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                          isCustom || isEditedBuiltin
                            ? 'bg-blue-50 text-blue-800 border border-blue-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {sourceLabel}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-emerald-700">
                        Kunci: {q.correctAnswer}
                      </span>

                      <button
                        type="button"
                        onClick={() => startEditingQuestion(q)}
                        aria-label={`Edit soal nomor ${q.number}`}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-blue-700"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>

                      {isConfirmingDelete ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingId === q.id}
                            onClick={() => void handleDeleteQuestion(q)}
                            aria-label={`Konfirmasi hapus soal nomor ${q.number}`}
                            className="inline-flex items-center gap-1 rounded bg-red-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                          >
                            <span>{deletingId === q.id ? 'Menghapus...' : 'Ya, Hapus'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={deletingId === q.id || !canDelete}
                          title={
                            canDelete
                              ? 'Hapus soal ini'
                              : 'Minimal harus tersisa 1 soal pada setiap mata pelajaran'
                          }
                          onClick={() => setConfirmDeleteId(q.id)}
                          aria-label={`Hapus soal nomor ${q.number}`}
                          className="inline-flex items-center gap-1 rounded border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Hapus</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 font-serif text-base text-slate-900 whitespace-pre-line">
                    {q.stem}
                  </p>

                  <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                    {q.options.map((opt) => (
                      <div
                        key={opt.key}
                        className={`rounded-lg border px-3 py-2 ${
                          opt.key === q.correctAnswer
                            ? 'border-emerald-300 bg-emerald-50/70 font-semibold text-emerald-950'
                            : 'border-slate-200 bg-slate-50 text-slate-700'
                        }`}
                      >
                        {opt.key}. {opt.text}
                      </div>
                    ))}
                  </div>

                  {q.explanation && (
                    <p className="mt-2.5 text-xs text-slate-600">
                      <strong className="text-slate-800">Pembahasan:</strong> {q.explanation}
                    </p>
                  )}
                </>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
};
