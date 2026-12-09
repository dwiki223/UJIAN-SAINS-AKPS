import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  Table2,
  X,
} from 'lucide-react';
import type { StudentIdentity } from '../types/exam.ts';
import {
  downloadDriveExcelAsBase64,
  getGoogleSpreadsheetTabs,
  listDriveSpreadsheetFiles,
  readGoogleSheetTabAsStudents,
  type DriveSpreadsheetFile,
  type SpreadsheetTabInfo,
} from '../utils/googleWorkspace.ts';

interface GoogleDrivePickerModalProps {
  open: boolean;
  accessToken: string | null;
  uploadMode: 'replace' | 'merge';
  onChangeUploadMode: (mode: 'replace' | 'merge') => void;
  onClose: () => void;
  onImportStudents: (
    students: StudentIdentity[],
    sourceType: 'google_sheets' | 'google_drive',
    sourceLabel: string,
    warnings: string[]
  ) => Promise<void>;
  onImportExcelBase64: (filename: string, fileBase64: string) => Promise<void>;
  onRequireReauth: () => void;
}

export const GoogleDrivePickerModal: React.FC<GoogleDrivePickerModalProps> = ({
  open,
  accessToken,
  uploadMode,
  onChangeUploadMode,
  onClose,
  onImportStudents,
  onImportExcelBase64,
  onRequireReauth,
}) => {
  const [search, setSearch] = useState('');
  const [files, setFiles] = useState<DriveSpreadsheetFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<DriveSpreadsheetFile | null>(null);
  const [tabs, setTabs] = useState<SpreadsheetTabInfo[]>([]);
  const [selectedTab, setSelectedTab] = useState<string>('');
  const [loadingTabs, setLoadingTabs] = useState(false);

  const [previewStudents, setPreviewStudents] = useState<StudentIdentity[] | null>(null);
  const [previewWarnings, setPreviewWarnings] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);

  const fetchFiles = async (queryText = search) => {
    if (!accessToken) return;
    setLoadingFiles(true);
    setError(null);
    try {
      const list = await listDriveSpreadsheetFiles(accessToken, queryText);
      setFiles(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat file Google Drive.');
    } finally {
      setLoadingFiles(false);
    }
  };

  useEffect(() => {
    if (open && accessToken) {
      setSelectedFile(null);
      setTabs([]);
      setSelectedTab('');
      setPreviewStudents(null);
      setPreviewWarnings([]);
      void fetchFiles('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, accessToken]);

  if (!open) return null;

  async function handleSelectFile(file: DriveSpreadsheetFile) {
    if (!accessToken) {
      onRequireReauth();
      return;
    }
    setSelectedFile(file);
    setError(null);
    setPreviewStudents(null);
    setPreviewWarnings([]);

    if (!file.isGoogleSheet) {
      setTabs([]);
      setSelectedTab('');
      return;
    }

    setLoadingTabs(true);
    try {
      const meta = await getGoogleSpreadsheetTabs(accessToken, file.id);
      setTabs(meta.tabs);
      if (meta.tabs.length > 0) {
        const firstTitle = meta.tabs[0].title;
        setSelectedTab(firstTitle);
        const parsed = await readGoogleSheetTabAsStudents(accessToken, file.id, firstTitle);
        setPreviewStudents(parsed.students);
        setPreviewWarnings(parsed.errors);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membaca Google Sheets.');
    } finally {
      setLoadingTabs(false);
    }
  }

  async function handleSelectTab(tabTitle: string) {
    if (!accessToken || !selectedFile) return;
    setSelectedTab(tabTitle);
    setLoadingTabs(true);
    setError(null);
    try {
      const parsed = await readGoogleSheetTabAsStudents(accessToken, selectedFile.id, tabTitle);
      setPreviewStudents(parsed.students);
      setPreviewWarnings(parsed.errors);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membaca tab spreadsheet.');
    } finally {
      setLoadingTabs(false);
    }
  }

  async function handleConfirmImport() {
    if (!accessToken || !selectedFile) return;
    setImporting(true);
    setError(null);
    try {
      if (selectedFile.isGoogleSheet) {
        if (!previewStudents || previewStudents.length === 0) {
          setError('Tidak ada baris siswa valid (Nama & Token) pada tab yang dipilih.');
          setImporting(false);
          return;
        }
        await onImportStudents(
          previewStudents,
          'google_sheets',
          `${selectedFile.name} (${selectedTab})`,
          previewWarnings
        );
        onClose();
      } else {
        const base64 = await downloadDriveExcelAsBase64(accessToken, selectedFile.id);
        await onImportExcelBase64(selectedFile.name, base64);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengimpor berkas.');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drive-picker-title"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="drive-picker-title" className="text-base font-bold text-slate-950">
              Impor Token &amp; Identitas dari Google Drive / Google Sheets
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Pilih berkas Google Sheets atau file Excel (.xlsx) dari akun Google Anda.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pemilih Google Drive"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {!accessToken ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              <p className="font-semibold">Akses Google Drive perlu diperbarui</p>
              <p className="mt-1">
                Token akses sementara telah berakhir. Klik tombol di bawah untuk memberi izin akses
                Google Drive &amp; Sheets pada sesi ini.
              </p>
              <button
                type="button"
                onClick={onRequireReauth}
                className="mt-3 rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800"
              >
                Hubungkan Ulang Google Drive
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void fetchFiles(search);
                      }
                    }}
                    placeholder="Cari nama file Excel atau Google Sheets..."
                    className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void fetchFiles(search)}
                  disabled={loadingFiles}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
                  <span>Cari / Muat Ulang</span>
                </button>
                <select
                  value={uploadMode}
                  onChange={(e) => onChangeUploadMode(e.target.value as 'replace' | 'merge')}
                  aria-label="Mode impor dari Google Drive"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value="replace">Ganti seluruh daftar</option>
                  <option value="merge">Gabungkan berdasarkan NIS</option>
                </select>
              </div>

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <h3 className="text-xs font-bold text-slate-700 px-1">
                    Daftar Spreadsheet &amp; Excel di Google Drive
                  </h3>
                  <div className="mt-2 max-h-64 overflow-y-auto space-y-1.5">
                    {loadingFiles ? (
                      <div className="flex items-center justify-center py-10 text-xs text-slate-500">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Memuat berkas dari Google Drive...
                      </div>
                    ) : files.length === 0 ? (
                      <div className="py-8 text-center text-xs text-slate-500">
                        <FolderOpen className="mx-auto mb-2 h-6 w-6 text-slate-400" />
                        Tidak ada file Google Sheets atau .xlsx ditemukan.
                      </div>
                    ) : (
                      files.map((file) => {
                        const isSelected = selectedFile?.id === file.id;
                        return (
                          <button
                            key={file.id}
                            type="button"
                            onClick={() => void handleSelectFile(file)}
                            className={`flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left text-xs ${
                              isSelected
                                ? 'border-blue-600 bg-blue-50/80 text-slate-950'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {file.isGoogleSheet ? (
                              <Table2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                            ) : (
                              <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-semibold">{file.name}</div>
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                {file.isGoogleSheet ? 'Google Sheets' : 'Excel (.xlsx)'}
                                {file.modifiedTime
                                  ? ` · ${new Date(file.modifiedTime).toLocaleDateString('id-ID')}`
                                  : ''}
                              </div>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3 flex flex-col">
                  <h3 className="text-xs font-bold text-slate-700">Pratinjau &amp; Pilih Tab</h3>

                  {!selectedFile ? (
                    <div className="flex-1 flex items-center justify-center py-10 text-xs text-slate-500 text-center">
                      Pilih file di sebelah kiri untuk melihat pratinjau data siswa.
                    </div>
                  ) : !selectedFile.isGoogleSheet ? (
                    <div className="mt-3 space-y-3 text-xs text-slate-700">
                      <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                        <p className="font-semibold text-slate-900">{selectedFile.name}</p>
                        <p className="mt-1 text-slate-600">
                          File Excel (.xlsx) akan diunduh langsung dari Google Drive Anda lalu
                          diproses otomatis membaca kolom NIS, Nama Lengkap, Kelas, Token, dan Mapel.
                        </p>
                      </div>
                      {selectedFile.webViewLink && (
                        <a
                          href={selectedFile.webViewLink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                        >
                          <span>Buka di Google Drive</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  ) : loadingTabs ? (
                    <div className="flex-1 flex items-center justify-center py-10 text-xs text-slate-500">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Membaca tab &amp; baris data...
                    </div>
                  ) : (
                    <div className="mt-3 space-y-3 flex-1 flex flex-col">
                      {tabs.length > 0 && (
                        <div>
                          <label
                            htmlFor="sheet-tab-select"
                            className="block text-[11px] font-semibold text-slate-600"
                          >
                            Pilih Lembar Kerja (Tab)
                          </label>
                          <select
                            id="sheet-tab-select"
                            value={selectedTab}
                            onChange={(e) => void handleSelectTab(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          >
                            {tabs.map((t) => (
                              <option key={t.sheetId} value={t.title}>
                                {t.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {previewStudents && (
                        <div className="space-y-2 flex-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {previewStudents.length} peserta valid terbaca
                            </span>
                            {previewWarnings.length > 0 && (
                              <span className="text-amber-700">
                                {previewWarnings.length} baris dilewati
                              </span>
                            )}
                          </div>

                          <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200">
                            <table className="min-w-full divide-y divide-slate-200 text-[11px]">
                              <thead className="bg-slate-50 text-slate-600">
                                <tr>
                                  <th className="px-2.5 py-1.5 text-left font-semibold">NIS</th>
                                  <th className="px-2.5 py-1.5 text-left font-semibold">Nama</th>
                                  <th className="px-2.5 py-1.5 text-left font-semibold">Token</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {previewStudents.slice(0, 8).map((s, idx) => (
                                  <tr key={`${s.nis}-${idx}`}>
                                    <td className="px-2.5 py-1 font-mono text-slate-600">{s.nis}</td>
                                    <td className="px-2.5 py-1 text-slate-900">{s.name}</td>
                                    <td className="px-2.5 py-1 font-mono font-semibold text-blue-700">
                                      {s.token}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={!selectedFile || importing || loadingTabs}
            onClick={() => void handleConfirmImport()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>Impor &amp; Sinkronkan ke Firebase</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface WorkspaceConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  targetName: string;
  accountEmail: string;
  itemCount: number;
  confirmLabel: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const WorkspaceConfirmModal: React.FC<WorkspaceConfirmModalProps> = ({
  open,
  title,
  description,
  targetName,
  accountEmail,
  itemCount,
  confirmLabel,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-confirm-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-200 bg-amber-50 text-amber-700">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h2 id="workspace-confirm-title" className="text-base font-bold text-slate-950">
              {title}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">{description}</p>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1.5">
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Nama Berkas / Sheet:</span>
            <span className="font-semibold text-slate-900 text-right">{targetName}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Akun Google Tujuan:</span>
            <span className="font-medium text-slate-800 text-right">{accountEmail}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Jumlah Data Hasil Ujian:</span>
            <span className="font-mono font-bold text-slate-900">{itemCount} peserta</span>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
