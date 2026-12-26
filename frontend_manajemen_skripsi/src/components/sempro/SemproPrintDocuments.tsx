"use client";

import React from "react";
import type { SemproPelaksanaanData, SemproPenilaiEntry } from "./sempro-types";

export type SemproPrintDocScope = "paket-lengkap" | "penilaian" | "notulen" | "berita-acara";

interface SemproPrintDocumentsProps {
  data: SemproPelaksanaanData;
  scope: SemproPrintDocScope;
}

function fmtNumId(val?: number | null): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "";
  return val.toFixed(2).replace(".", ",");
}

function formatTanggalLongId(dateStr?: string | null): string {
  if (!dateStr) return "-";
  try {
    return new Date(dateStr).toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function formatHariTanggalLongId(dateStr?: string | null): string {
  if (!dateStr) return "-";
  try {
    return new Date(dateStr).toLocaleDateString("id-ID", {
      weekday: "long",
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function splitHariTanggalBulanTahun(dateStr?: string | null): {
  hari: string;
  tanggal: string;
  bulan: string;
  tahun: string;
} {
  const d = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(d.getTime())) {
    return { hari: "-", tanggal: "-", bulan: "-", tahun: "-" };
  }
  return {
    hari: d.toLocaleDateString("id-ID", { weekday: "long" }),
    tanggal: d.toLocaleDateString("id-ID", { day: "2-digit" }),
    bulan: d.toLocaleDateString("id-ID", { month: "long" }),
    tahun: String(d.getFullYear()),
  };
}

function UnuhaKopSurat({ fakultas }: { fakultas?: string | null }) {
  const fakLabel = (fakultas || "FAKULTAS ILMU PENDIDIKAN").toUpperCase();
  return (
    <div className="border-b-2 border-black pb-2 mb-4 flex items-center gap-4">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/images/logo-unuha.webp"
        alt="Logo Universitas Nurul Huda"
        className="w-16 h-16 object-contain shrink-0"
      />
      <div className="flex-1 text-center leading-tight">
        <p className="text-[11px] font-semibold tracking-wide">
          YAYASAN PONDOK PESANTREN NURUL HUDA SUKARAJA
        </p>
        <p className="text-base font-bold text-emerald-900">
          UNIVERSITAS NURUL HUDA
        </p>
        <p className="text-sm font-bold">{fakLabel}</p>
        <p className="text-[10px]">
          Jl. Raya Kotabaru, Desa Sukaraja, Kec. Buay Madang, Kab. OKU Timur, Prov. Sumatera Selatan 32161
        </p>
        <p className="text-[10px]">
          Telp. (0735) 484 0646, Laman: www.unuha.ac.id
        </p>
      </div>
    </div>
  );
}

function LembarPenilaianSheet({
  data,
  entry,
  addBreak,
}: {
  data: SemproPelaksanaanData;
  entry: SemproPenilaiEntry;
  addBreak: boolean;
}) {
  const mhs = data.sempro.mahasiswa;
  const prodi = (mhs?.prodi || "-").toUpperCase();
  const tanggalRef = data.berita_acara?.tanggal_pelaksanaan ?? data.sempro.tanggal_sempro;
  const year = tanggalRef ? new Date(tanggalRef).getFullYear() : new Date().getFullYear();
  const p = entry.penilaian;
  const isPenguji = entry.peran_penilai === "penguji_1" || entry.peran_penilai === "penguji_2";

  const rowsA: Array<[string, string, number | null | undefined]> = [
    ["1.", "Kualitas topik", p?.a1_kualitas_topik],
    ["2.", "Kedalaman materi", p?.a2_kedalaman_materi],
    ["3.", "Metodologi", p?.a3_metodologi],
    ["4.", "Teknik penulisan", p?.a4_teknik_penulisan],
    ["5.", "Bahasa", p?.a5_bahasa],
    ["6.", "Kualitas referensi", p?.a6_kualitas_referensi],
  ];

  const rowsB: Array<[string, string, number | null | undefined]> = [
    ["1.", "Penguasaan materi", p?.b1_penguasaan_materi],
    ["2.", "Penyajian", p?.b2_penyajian],
    ["3.", "Kemampuan mempertahankan", p?.b3_kemampuan_mempertahankan],
    ["4.", "Sikap", p?.b4_sikap],
  ];

  return (
    <div
      className={`bg-white text-black font-serif text-[12px] p-6 sm:p-8 border border-slate-300 print:border-none print:p-0 ${
        addBreak ? "print-page-break mb-8 print:mb-0" : ""
      }`}
    >
      <UnuhaKopSurat fakultas={mhs?.fakultas} />

      <div className="text-center font-bold uppercase mb-3 leading-snug text-[13px]">
        <p>LEMBAR PENILAIAN UJIAN PROPOSAL/SKRIPSI PROGRAM STUDI</p>
        <p>
          {prodi} TAHUN {year}
        </p>
      </div>

      <table className="w-full text-[12px] mb-3">
        <tbody>
          <tr>
            <td className="w-32 py-0.5">Nama</td>
            <td className="w-4">:</td>
            <td className="border-b border-dotted border-black">{mhs?.nama_mahasiswa ?? "-"}</td>
          </tr>
          <tr>
            <td className="py-0.5">NIM</td>
            <td>:</td>
            <td className="border-b border-dotted border-black">{mhs?.NIM ?? "-"}</td>
          </tr>
          <tr>
            <td className="py-0.5">{isPenguji ? "Penguji" : "Pembimbing"}</td>
            <td>:</td>
            <td className="border-b border-dotted border-black">
              {entry.nama_dosen} ({entry.peran_label})
            </td>
          </tr>
          <tr>
            <td className="py-0.5">Hari/Tanggal</td>
            <td>:</td>
            <td className="border-b border-dotted border-black">
              {formatHariTanggalLongId(tanggalRef)}
            </td>
          </tr>
        </tbody>
      </table>

      <table className="w-full border-collapse border border-black text-[11px] mb-4">
        <thead>
          <tr className="bg-slate-200">
            <th rowSpan={2} className="border border-black px-2 py-1 w-10 text-center">
              No
            </th>
            <th rowSpan={2} className="border border-black px-2 py-1 text-left">
              Komponen Penilaian
            </th>
            <th colSpan={2} className="border border-black px-2 py-1 text-center">
              Nilai
            </th>
          </tr>
          <tr className="bg-slate-200">
            <th className="border border-black px-2 py-1 w-24 text-center">Penguji</th>
            <th className="border border-black px-2 py-1 w-24 text-center">Pembimbing</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colSpan={4} className="border border-black px-2 py-1 font-bold">
              A. Karya Tulis
            </td>
          </tr>
          {rowsA.map(([no, label, val]) => (
            <tr key={label}>
              <td className="border border-black px-2 py-0.5 text-center">{no}</td>
              <td className="border border-black px-2 py-0.5">{label}</td>
              <td className="border border-black px-2 py-0.5 text-center">
                {isPenguji ? fmtNumId(val) : ""}
              </td>
              <td className="border border-black px-2 py-0.5 text-center">
                {!isPenguji ? fmtNumId(val) : ""}
              </td>
            </tr>
          ))}
          <tr className="font-bold">
            <td colSpan={2} className="border border-black px-2 py-1">
              Rerata A
            </td>
            <td className="border border-black px-2 py-1 text-center">
              {isPenguji ? fmtNumId(p?.rerata_a) : ""}
            </td>
            <td className="border border-black px-2 py-1 text-center">
              {!isPenguji ? fmtNumId(p?.rerata_a) : ""}
            </td>
          </tr>

          <tr>
            <td colSpan={4} className="border border-black px-2 py-1 font-bold">
              B. Presentasi
            </td>
          </tr>
          {rowsB.map(([no, label, val]) => (
            <tr key={label}>
              <td className="border border-black px-2 py-0.5 text-center">{no}</td>
              <td className="border border-black px-2 py-0.5">{label}</td>
              <td className="border border-black px-2 py-0.5 text-center">
                {isPenguji ? fmtNumId(val) : ""}
              </td>
              <td className="border border-black px-2 py-0.5 text-center">
                {!isPenguji ? fmtNumId(val) : ""}
              </td>
            </tr>
          ))}
          <tr className="font-bold">
            <td colSpan={2} className="border border-black px-2 py-1">
              Rerata B
            </td>
            <td className="border border-black px-2 py-1 text-center">
              {isPenguji ? fmtNumId(p?.rerata_b) : ""}
            </td>
            <td className="border border-black px-2 py-1 text-center">
              {!isPenguji ? fmtNumId(p?.rerata_b) : ""}
            </td>
          </tr>

          <tr>
            <td colSpan={4} className="border border-black px-2 py-1 font-bold">
              C. Proses
            </td>
          </tr>
          <tr>
            <td className="border border-black px-2 py-0.5 text-center">1.</td>
            <td className="border border-black px-2 py-0.5">Proses pembimbingan (C)</td>
            <td className="border border-black bg-black" />
            <td className="border border-black px-2 py-0.5 text-center">
              {!isPenguji ? fmtNumId(p?.c1_proses_pembimbingan) : ""}
            </td>
          </tr>
          <tr className="font-bold">
            <td colSpan={2} className="border border-black px-2 py-1">
              Skor Akhir Penguji (SAPj) = (6A + 4B)/10
            </td>
            <td className="border border-black px-2 py-1 text-center">
              {isPenguji ? fmtNumId(p?.skor_akhir) : ""}
            </td>
            <td className="border border-black bg-black" />
          </tr>
          <tr className="font-bold">
            <td colSpan={2} className="border border-black px-2 py-1">
              Skor Akhir Pembimbing (SAPb) = (5A + 3B + 2C)/10
            </td>
            <td className="border border-black bg-black" />
            <td className="border border-black px-2 py-1 text-center">
              {!isPenguji ? fmtNumId(p?.skor_akhir) : ""}
            </td>
          </tr>
        </tbody>
      </table>

      <div className="grid grid-cols-2 gap-6 items-start">
        <table className="w-full border-collapse border border-black text-[10px]">
          <thead>
            <tr>
              <th colSpan={3} className="border border-black px-2 py-1 text-center font-bold">
                Konversi Nilai
              </th>
            </tr>
            <tr>
              <th className="border border-black px-2 py-0.5">Interval</th>
              <th className="border border-black px-2 py-0.5">Huruf</th>
              <th className="border border-black px-2 py-0.5">Angka</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["85 ≤ A ≤ 100", "A", "4,00"],
              ["80 ≤ A- < 85", "A-", "3,75"],
              ["75 ≤ B+ < 80", "B+", "3,50"],
              ["70 ≤ B < 75", "B", "3,00"],
              ["65 ≤ B- < 70", "B-", "2,75"],
              ["60 ≤ C+ < 65", "C+", "2,50"],
              ["55 ≤ C < 60", "C", "2,00"],
              ["40 ≤ D < 55", "D", "1,00"],
              ["0 ≤ E < 40", "E", "0,00"],
            ].map(([interval, huruf, angka]) => (
              <tr key={huruf} className="text-center">
                <td className="border border-black px-1.5 py-0.5">{interval}</td>
                <td className="border border-black px-1.5 py-0.5">{huruf}</td>
                <td className="border border-black px-1.5 py-0.5">{angka}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="space-y-4 text-[11px]">
          <div>
            <p className="mb-14">Penguji/Pembimbing</p>
            <div className="border-b border-dotted border-black w-56" />
          </div>
          <div className="space-y-0.5">
            <p className="font-bold">Catatan:</p>
            <p>o Rentang nilai 0–100</p>
            <p>o Diisikan skor pada setiap komponen</p>
            <p>o Nilai Akhir (NA) = (4 RerataSAPj + 6 RerataSAPb)/10</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function NotulenSheet({
  data,
  addBreak,
}: {
  data: SemproPelaksanaanData;
  addBreak: boolean;
}) {
  const mhs = data.sempro.mahasiswa;
  const prodi = mhs?.prodi ?? "-";
  const pembimbing = data.daftar_penilai
    .filter((d) => d.peran_penilai.startsWith("pembimbing"))
    .map((d) => d.nama_dosen)
    .join(", ");
  const tanggalRef = data.berita_acara?.tanggal_pelaksanaan ?? data.sempro.tanggal_sempro;

  return (
    <div
      className={`bg-white text-black font-serif text-[12px] p-6 sm:p-8 border border-slate-300 print:border-none print:p-0 ${
        addBreak ? "print-page-break mb-8 print:mb-0" : ""
      }`}
    >
      <UnuhaKopSurat fakultas={mhs?.fakultas} />

      <h2 className="text-center font-bold uppercase text-[13px] mb-5">
        HASIL NOTULEN UJIAN PROPOSAL/SKRIPSI
      </h2>

      <table className="w-full text-[12px] mb-5">
        <tbody>
          <tr>
            <td className="w-40 py-1 align-top">Nama</td>
            <td className="w-4 py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{mhs?.nama_mahasiswa ?? "-"}</td>
          </tr>
          <tr>
            <td className="py-1 align-top">NIM</td>
            <td className="py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{mhs?.NIM ?? "-"}</td>
          </tr>
          <tr>
            <td className="py-1 align-top">Program Studi</td>
            <td className="py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{prodi}</td>
          </tr>
          <tr>
            <td className="py-1 align-top">Judul Proposal</td>
            <td className="py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{data.sempro.judul_skripsi ?? "-"}</td>
          </tr>
          <tr>
            <td className="py-1 align-top">Dosen Pembimbing</td>
            <td className="py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{pembimbing || "-"}</td>
          </tr>
        </tbody>
      </table>

      <div className="space-y-4 mb-10">
        <div>
          <p className="font-semibold mb-1">Hasil Notulen Penguji 1 :</p>
          <div className="p-3 border border-slate-300 min-h-[90px] whitespace-pre-line">
            {data.notulen?.notulen_penguji_1 ?? "-"}
          </div>
        </div>
        <div>
          <p className="font-semibold mb-1">Hasil Notulen Penguji 2 :</p>
          <div className="p-3 border border-slate-300 min-h-[90px] whitespace-pre-line">
            {data.notulen?.notulen_penguji_2 ?? "-"}
          </div>
        </div>
        {data.notulen?.catatan_pembimbing && (
          <div>
            <p className="font-semibold mb-1">Catatan Pembimbing:</p>
            <div className="p-3 border border-slate-300 whitespace-pre-line">
              {data.notulen.catatan_pembimbing}
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-end mt-10">
        <div className="w-72 text-[12px]">
          <p>OKU Timur, {formatTanggalLongId(tanggalRef)}</p>
          <p className="mb-16">Kaprodi {prodi}</p>
          <div className="border-b border-dotted border-black w-64" />
        </div>
      </div>
    </div>
  );
}

function BeritaAcaraSheet({ data }: { data: SemproPelaksanaanData }) {
  const mhs = data.sempro.mahasiswa;
  const prodi = mhs?.prodi ?? "-";
  const ba = data.berita_acara;
  const tanggalRef = ba?.tanggal_pelaksanaan ?? data.sempro.tanggal_sempro;
  const parts = splitHariTanggalBulanTahun(tanggalRef);
  const statusHasil = ba?.keputusan_akhir ?? ba?.rekomendasi_hasil ?? data.sempro.status_sempro;
  const isLulus = statusHasil === "lulus";
  const penguji1 =
    ba?.ketua_penguji ??
    data.daftar_penilai.find((d) => d.peran_penilai === "penguji_1")?.nama_dosen ??
    "-";
  const penguji2 =
    ba?.penguji_2 ??
    data.daftar_penilai.find((d) => d.peran_penilai === "penguji_2")?.nama_dosen ??
    "-";

  return (
    <div className="bg-white text-black font-serif text-[12px] p-6 sm:p-8 border border-slate-300 print:border-none print:p-0">
      <UnuhaKopSurat fakultas={mhs?.fakultas} />

      <div className="text-center font-bold uppercase mb-5 text-[13px] leading-snug">
        <p>BERITA ACARA UJIAN PROPOSAL/SKRIPSI</p>
        <p>PROGRAM STUDI {prodi.toUpperCase()}</p>
      </div>

      <p className="leading-relaxed mb-4">
        Pada hari ini <strong>{parts.hari}</strong> tanggal <strong>{parts.tanggal}</strong> bulan{" "}
        <strong>{parts.bulan}</strong> tahun <strong>{parts.tahun}</strong> bertempat di{" "}
        <strong>{ba?.lokasi_sidang ?? data.sempro.ruangan ?? "Kampus Universitas Nurul Huda"}</strong>{" "}
        telah dilaksanakan Ujian Proposal Skripsi terhadap mahasiswa :
      </p>

      <table className="w-full text-[12px] mb-5">
        <tbody>
          <tr>
            <td className="w-36 py-1 align-top">Nama</td>
            <td className="w-4 py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{mhs?.nama_mahasiswa ?? "-"}</td>
          </tr>
          <tr>
            <td className="py-1 align-top">Program Studi</td>
            <td className="py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{prodi}</td>
          </tr>
          <tr>
            <td className="py-1 align-top">Judul Proposal</td>
            <td className="py-1 align-top">:</td>
            <td className="py-1 border-b border-dotted border-black">{data.sempro.judul_skripsi ?? "-"}</td>
          </tr>
        </tbody>
      </table>

      <p className="leading-relaxed mb-5">
        Berdasarkan hasil pengujian, maka mahasiswa tersebut dinyatakan{" "}
        <strong className="uppercase">{isLulus ? "LULUS" : "TIDAK LULUS"}</strong> Ujian Proposal Skripsi
        dengan nilai <strong>{ba ? fmtNumId(ba.nilai_akhir) : "-"}</strong> dengan huruf mutu{" "}
        <strong>{ba?.nilai_huruf ?? "-"}</strong>.
      </p>

      <div className="mb-5 space-y-1">
        <p className="font-bold">Tim Penguji :</p>
        <p>1. Penguji I : {penguji1}</p>
        <p>2. Penguji II : {penguji2}</p>
      </div>

      <p className="mb-10">
        Tanggal lulus : {isLulus ? formatTanggalLongId(ba?.disahkan_admin_at ?? tanggalRef) : "-"}
      </p>

      <div className="grid grid-cols-2 gap-8 mt-10">
        <div>
          <p>Mengetahui</p>
          <p className="font-bold mb-16">Kaprodi {prodi}</p>
          <div className="border-b border-dotted border-black w-56" />
        </div>
        <div>
          <p>OKU Timur, {formatTanggalLongId(tanggalRef)}</p>
          <p className="font-bold mb-16">Ketua Tim Penguji</p>
          <div className="border-b border-dotted border-black w-56" />
        </div>
      </div>
    </div>
  );
}

export function SemproPrintDocuments({ data, scope }: SemproPrintDocumentsProps) {
  const showPenilaian = scope === "paket-lengkap" || scope === "penilaian";
  const showNotulen = scope === "paket-lengkap" || scope === "notulen";
  const showBerita = scope === "paket-lengkap" || scope === "berita-acara";

  return (
    <div className="space-y-6 print:space-y-0">
      {showPenilaian &&
        data.daftar_penilai.map((entry, idx) => {
          const isLastAssessor = idx === data.daftar_penilai.length - 1;
          const hasFollowingSection = showNotulen || showBerita;
          return (
            <LembarPenilaianSheet
              key={entry.dosen_id}
              data={data}
              entry={entry}
              addBreak={!isLastAssessor || hasFollowingSection}
            />
          );
        })}

      {showNotulen && <NotulenSheet data={data} addBreak={showBerita} />}

      {showBerita && <BeritaAcaraSheet data={data} />}
    </div>
  );
}
