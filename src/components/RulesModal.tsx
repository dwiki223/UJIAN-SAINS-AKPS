import React from 'react';
import { ShieldAlert, X } from 'lucide-react';

interface RulesModalProps {
  open: boolean;
  onClose: () => void;
}

export const RulesModal: React.FC<RulesModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rules-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3">
            <ShieldAlert className="h-5 w-5 text-blue-700 shrink-0" />
            <h2 id="rules-modal-title" className="text-lg font-bold text-slate-900">
              Tata Tertib &amp; Pengunci Layar Ujian
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup panduan tata tertib"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <ol className="mt-4 space-y-3 text-sm leading-relaxed text-slate-700 list-decimal pl-5">
          <li>
            Peserta wajib memasukkan <strong>NIS atau Nama Lengkap</strong> yang cocok dengan{' '}
            <strong>Token Ujian</strong> pada daftar peserta (Excel).
          </li>
          <li>
            Saat ujian dimulai, sistem mengaktifkan <strong>pengunci layar (Fullscreen Lock)</strong>,
            menahan <strong>keyboard visual</strong> pada tablet/HP, serta memblokir klik kanan,
            salin-tempel (copy/paste), dan pintasan inspeksi peramban.
          </li>
          <li>
            Keluar dari layar penuh, berpindah tab, atau berpindah jendela aplikasi tercatat sebagai{' '}
            <strong>pelanggaran anti-kecurangan</strong> dan dikirim ke laporan pengawas.
          </li>
          <li>
            Batas toleransi pelanggaran adalah <strong>3 kali</strong>. Pada pelanggaran ke-3, ujian
            otomatis dikumpulkan dan dinilai oleh sistem.
          </li>
          <li>
            Nilai dihitung secara otomatis pada skala 0–100 dengan KKM 75 dan langsung terekam untuk
            ekspor Excel guru.
          </li>
        </ol>

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 transition-colors"
          >
            Mengerti
          </button>
        </div>
      </div>
    </div>
  );
};
