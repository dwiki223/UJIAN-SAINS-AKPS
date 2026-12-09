import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ExamSubmission,
  Question,
  StudentIdentity,
  SubjectId,
  SubjectMeta,
} from '../types/exam.ts';
import { formatDuration } from '../utils/examLogic.ts';

interface TeacherPortalProps {
  teacherToken: string | null;
  onAuthenticated: (token: string) => void;
}

interface DashboardStats {
  totalStudents: number;
  totalSubmissions: number;
  averageScore: number;
  totalViolations: number;
}

type TeacherTab = 'results' | 'roster' | 'questions';

export const TeacherPortal: React.FC<TeacherPortalProps> = ({
  teacherToken,
  onAuthenticated,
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
  } | null>(null);
  const [bankSubject, setBankSubject] = useState<SubjectId>('matematika');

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
      }
      if (qRes.ok) {
        const qData = (await qRes.json()) as {
          subjects: SubjectMeta[];
          questions: Record<SubjectId, Question[]>;
        };
        setBankData(qData);
      }
    } finally {
      setLoadingDashboard(false);
    }
  }, [teacherToken]);

  useEffect(() => {
    if (teacherToken) {
      void fetchDashboard();
    }
  }, [teacherToken, fetchDashboard]);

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
        const res = await fetch('/api/teacher/roster/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${teacherToken}`,
          },
          body: JSON.stringify({
            filename: file.name,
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
          setStatusMessage({
            type: 'error',
            text: data.error || 'Gagal mengimpor file Excel.',
          });
          return;
        }
        setRoster(data.roster);
        setIsCustomRoster(true);
        setStats((prev) => ({ ...prev, totalStudents: data.roster!.length }));
        setStatusMessage({
          type: 'success',
          text: `Berhasil mengimpor ${data.importedCount} data identitas & token siswa dari ${file.name}.`,
        });
      } catch {
        setStatusMessage({ type: 'error', text: 'Gagal mengunggah file ke server.' });
      }
    };
    reader.readAsArrayBuffer(file);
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
      const data = (await res.json()) as { roster?: StudentIdentity[]; error?: string };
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
      setStatusMessage({ type: 'success', text: 'Data siswa & token berhasil disimpan.' });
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
    }
  }

  // Render First-Run Setup or Login if not authenticated
  if (!teacherToken) {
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
                {authStatus.hasPasscode
                  ? 'Kelola data Excel token siswa dan unduh laporan hasil nilai.'
                  : 'Pengaturan awal satu kali untuk mengamankan dashboard pengawas & guru.'}
              </p>
            </div>
          </div>

          {!authStatus.loading && (
            <form onSubmit={handleSetupOrLogin} className="mt-6 space-y-4">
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

              {authError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{authError}</span>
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
          <p className="text-xs font-semibold text-blue-700">
            Dashboard Pengawas &amp; Guru
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
            Rekap Nilai, Token Excel &amp; Bank Soal
          </h1>
        </div>

        <button
          type="button"
          disabled={exporting}
          onClick={() =>
            void handleDownloadFile(
              `/api/teacher/results/export?subject=${subjectFilter}`,
              'Laporan_Hasil_Ujian.xlsx'
            )
          }
          className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
        >
          <Download className="h-4 w-4" />
          <span>{exporting ? 'Menyiapkan Excel...' : 'Unduh Laporan Excel (.xlsx)'}</span>
        </button>
      </div>

      {/* 4-Column KPI Strip */}
      <section className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4" aria-label="Ringkasan statistik ujian">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Peserta Terdaftar</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-950 tabular-nums">
            {stats.totalStudents}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isCustomRoster ? 'Data Excel aktif' : 'Data bawaan awal'}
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
            Bank Soal &amp; Kunci (87)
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
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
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
            {/* Upload Excel Card */}
            <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-950">
                    Impor Data Identitas &amp; Token Siswa (Excel)
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Unggah berkas <code className="font-mono">.xlsx</code> atau{' '}
                    <code className="font-mono">.csv</code> dengan kolom: NIS, Nama Lengkap, Kelas,
                    Token, dan Mata Pelajaran.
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

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors">
                  <Upload className="h-4 w-4" />
                  <span>Pilih &amp; Unggah Excel (.xlsx / .csv)</span>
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
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  <Download className="h-4 w-4" />
                  <span>Unduh Template Excel</span>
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
        <section className="mt-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
              {bankData.subjects.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setBankSubject(sub.id)}
                  className={`whitespace-nowrap rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                    bankSubject === sub.id
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {sub.name} ({sub.questionCount})
                </button>
              ))}
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <BookOpen className="h-4 w-4" />
              {bankData.subjects.find((s) => s.id === bankSubject)?.sourceLabel}
            </span>
          </div>

          <div className="space-y-3">
            {bankData.questions[bankSubject].map((q) => (
              <article key={q.id} className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="font-mono font-bold text-slate-700 tabular-nums">
                    No. {q.number} · {q.topic}
                  </span>
                  <span className="font-semibold text-emerald-700">Kunci: {q.correctAnswer}</span>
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
              </article>
            ))}
          </div>
        </section>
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
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
