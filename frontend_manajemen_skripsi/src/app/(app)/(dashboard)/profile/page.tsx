"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useSWRConfig } from "swr";
import {
  AlertCircle,
  Award,
  BookOpen,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Loader2,
  Mail,
  Phone,
  RefreshCw,
  Save,
  ShieldCheck,
  User as UserIcon,
  UserCheck,
} from "lucide-react";
import axios from "@/lib/axios";
import {
  extractSemproApiErrorMessage,
  formatTanggalIndonesia,
} from "@/components/sempro/sempro-types";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";

interface ProfileDosenInfo {
  nama_dosen?: string | null;
  NIDN?: string | null;
}

interface ProfilePembimbingAktifItem {
  tahap: string;
  pembimbing_ke: number;
  nama_dosen?: string | null;
  NIDN?: string | null;
}

interface ProfileData {
  id: number;
  name: string;
  email: string;
  nomor_induk: string | null;
  role: "admin" | "dosen" | "mahasiswa";
  email_verified_at: string | null;
  created_at: string | null;
  profil_akademik:
    | {
        tipe: "mahasiswa";
        id_mahasiswa: number;
        NIM: string;
        nama_mahasiswa: string;
        prodi?: string | null;
        fakultas?: string | null;
        no_handphone?: string | null;
        jenis_kelamin?: "Laki-laki" | "Perempuan" | null;
        judul_skripsi?: string | null;
        status_judul?: string | null;
        dosen_pa?: ProfileDosenInfo | null;
        pembimbing_aktif?: ProfilePembimbingAktifItem[];
      }
    | {
        tipe: "dosen";
        id_dosen: number;
        NIDN: string;
        nama_dosen: string;
        no_handphone?: string | null;
        jenis_kelamin?: "Laki-laki" | "Perempuan" | null;
        kaprodi_aktif?: {
          prodi: string;
          tanggal_mulai?: string | null;
          tanggal_selesai?: string | null;
        } | null;
      }
    | {
        tipe: "admin";
        id_admin?: number | null;
        nama_admin: string;
      }
    | null;
}

export default function ProfilePage() {
  const { mutate: globalMutate } = useSWRConfig();

  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Form Profil
  const [name, setName] = useState<string>("");
  const [email, setEmail] = useState<string>("");
  const [noHandphone, setNoHandphone] = useState<string>("");
  const [jenisKelamin, setJenisKelamin] = useState<string>("");
  const [emailCurrentPassword, setEmailCurrentPassword] = useState<string>("");
  const [showEmailPassword, setShowEmailPassword] = useState<boolean>(false);
  const [savingProfile, setSavingProfile] = useState<boolean>(false);
  const [confirmProfileOpen, setConfirmProfileOpen] = useState<boolean>(false);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Form Password
  const [currentPassword, setCurrentPassword] = useState<string>("");
  const [newPassword, setNewPassword] = useState<string>("");
  const [confirmPassword, setConfirmPassword] = useState<string>("");
  const [showCurrentPw, setShowCurrentPw] = useState<boolean>(false);
  const [showNewPw, setShowNewPw] = useState<boolean>(false);
  const [showConfirmPw, setShowConfirmPw] = useState<boolean>(false);
  const [savingPassword, setSavingPassword] = useState<boolean>(false);
  const [confirmPasswordOpen, setConfirmPasswordOpen] = useState<boolean>(false);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const hydrateFormFromProfile = (data: ProfileData) => {
    setProfile(data);
    setName(data.name || "");
    setEmail(data.email || "");
    setEmailCurrentPassword("");

    if (
      data.profil_akademik &&
      (data.profil_akademik.tipe === "mahasiswa" ||
        data.profil_akademik.tipe === "dosen")
    ) {
      setNoHandphone(data.profil_akademik.no_handphone ?? "");
      setJenisKelamin(data.profil_akademik.jenis_kelamin ?? "");
    } else {
      setNoHandphone("");
      setJenisKelamin("");
    }
  };

  const fetchProfile = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await axios.get("/api/profile");
      if (res.data?.status === "success" && res.data?.data) {
        hydrateFormFromProfile(res.data.data as ProfileData);
      } else {
        setLoadError("Data profil tidak tersedia.");
      }
    } catch (err) {
      setLoadError(
        extractSemproApiErrorMessage(err, "Gagal memuat data profil akun.")
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchProfile();
  }, [fetchProfile]);

  const isEmailChanged =
    Boolean(profile) &&
    email.trim().toLowerCase() !== (profile?.email ?? "").trim().toLowerCase();

  const handleRequestSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;

    setProfileError(null);
    setProfileSuccess(null);

    if (!name.trim()) {
      setProfileError("Nama lengkap wajib diisi.");
      return;
    }

    if (!email.trim()) {
      setProfileError("Alamat email wajib diisi.");
      return;
    }

    if (isEmailChanged && !emailCurrentPassword) {
      setProfileError(
        "Masukkan kata sandi saat ini untuk mengonfirmasi perubahan alamat email."
      );
      return;
    }

    setConfirmProfileOpen(true);
  };

  const handleConfirmSaveProfile = async () => {
    if (!profile) return;

    try {
      setSavingProfile(true);
      const payload: Record<string, unknown> = {
        name: name.trim(),
        email: email.trim().toLowerCase(),
      };

      if (isEmailChanged) {
        payload.current_password = emailCurrentPassword;
      }

      if (profile.role === "mahasiswa" || profile.role === "dosen") {
        payload.no_handphone = noHandphone.trim() || null;
        payload.jenis_kelamin = jenisKelamin || null;
      }

      const res = await axios.patch("/api/profile", payload);
      if (res.data?.status === "success" && res.data?.data) {
        hydrateFormFromProfile(res.data.data as ProfileData);
      }
      setConfirmProfileOpen(false);
      setProfileSuccess(
        res.data?.message || "Profil akun berhasil diperbarui."
      );
      await globalMutate("/api/user");
    } catch (err) {
      setConfirmProfileOpen(false);
      setProfileError(
        extractSemproApiErrorMessage(err, "Gagal memperbarui profil akun.")
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleRequestUpdatePassword = (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword) {
      setPasswordError("Kata sandi saat ini wajib diisi.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("Kata sandi baru minimal 8 karakter.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Konfirmasi kata sandi baru tidak cocok.");
      return;
    }

    setConfirmPasswordOpen(true);
  };

  const handleConfirmUpdatePassword = async () => {
    try {
      setSavingPassword(true);
      const res = await axios.patch("/api/profile/password", {
        current_password: currentPassword,
        password: newPassword,
        password_confirmation: confirmPassword,
      });
      setConfirmPasswordOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSuccess(
        res.data?.message || "Kata sandi akun berhasil diperbarui."
      );
    } catch (err) {
      setConfirmPasswordOpen(false);
      setPasswordError(
        extractSemproApiErrorMessage(err, "Gagal memperbarui kata sandi akun.")
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const roleLabel =
    profile?.role === "admin"
      ? "Administrator"
      : profile?.role === "dosen"
      ? "Dosen"
      : "Mahasiswa";

  if (loading) {
    return (
      <div className="py-16 flex flex-col items-center justify-center gap-3 text-xs text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
        <span>Memuat profil akun Anda...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 font-sans text-slate-800">
      {/* Header */}
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-white/20 border border-white/25 flex items-center justify-center text-lg font-bold shrink-0">
            {profile?.name
              ? profile.name.substring(0, 2).toUpperCase()
              : "USR"}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-white/20 rounded-full text-[10px] font-bold uppercase tracking-wider">
                {roleLabel}
              </span>
              {profile?.email_verified_at ? (
                <span className="px-2.5 py-0.5 bg-emerald-900/40 border border-white/20 rounded-full text-[10px] font-semibold">
                  Email Terverifikasi
                </span>
              ) : (
                <span className="px-2.5 py-0.5 bg-amber-400/90 text-slate-900 rounded-full text-[10px] font-bold">
                  Email Belum Terverifikasi
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight mt-1">
              {profile?.name || "Profil Akun"}
            </h1>
            <p className="text-xs text-emerald-100 mt-0.5">
              {profile?.email}
              {profile?.nomor_induk
                ? ` • ${
                    profile.role === "mahasiswa"
                      ? "NIM"
                      : profile.role === "dosen"
                      ? "NIDN"
                      : "ID"
                  }: ${profile.nomor_induk}`
                : ""}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchProfile()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition self-start sm:self-center"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Segarkan
        </button>
      </div>

      {loadError && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {profile && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Kolom Kiri: Identitas Akademik (Read-only) */}
          <div className="space-y-4">
            <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
              <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2 border-b border-slate-100 pb-3">
                <UserCheck className="w-4 h-4 text-emerald-600" /> Identitas
                Akademik
              </h2>

              <div className="space-y-3 text-xs">
                <div>
                  <p className="text-[11px] text-slate-400">Peran Sistem</p>
                  <p className="font-bold text-slate-800">{roleLabel}</p>
                </div>

                <div>
                  <p className="text-[11px] text-slate-400">
                    {profile.role === "mahasiswa"
                      ? "NIM (Login Alternatif)"
                      : profile.role === "dosen"
                      ? "NIDN (Login Alternatif)"
                      : "Nomor Induk"}
                  </p>
                  <p className="font-bold text-slate-800">
                    {profile.nomor_induk || "-"}
                  </p>
                </div>

                {profile.profil_akademik?.tipe === "mahasiswa" && (
                  <>
                    <div>
                      <p className="text-[11px] text-slate-400">Fakultas</p>
                      <p className="font-semibold text-slate-800">
                        {profile.profil_akademik.fakultas || "-"}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-400">Program Studi</p>
                      <p className="font-semibold text-slate-800">
                        {profile.profil_akademik.prodi || "-"}
                      </p>
                    </div>
                    {profile.profil_akademik.dosen_pa && (
                      <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/70 space-y-0.5">
                        <p className="text-[10px] font-bold uppercase text-slate-500">
                          Dosen Pembimbing Akademik (PA)
                        </p>
                        <p className="font-bold text-slate-800">
                          {profile.profil_akademik.dosen_pa.nama_dosen}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          NIDN: {profile.profil_akademik.dosen_pa.NIDN || "-"}
                        </p>
                      </div>
                    )}
                    {(profile.profil_akademik.pembimbing_aktif ?? []).length >
                      0 && (
                      <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200/70 space-y-1.5">
                        <p className="text-[10px] font-bold uppercase text-emerald-800 flex items-center gap-1">
                          <GraduationCap className="w-3.5 h-3.5" /> Pembimbing
                          Skripsi Aktif
                        </p>
                        {profile.profil_akademik.pembimbing_aktif?.map(
                          (pb, idx) => (
                            <p
                              key={`${pb.tahap}-${pb.pembimbing_ke}-${idx}`}
                              className="text-[11px] text-slate-700"
                            >
                              <span className="font-semibold">
                                Pembimbing {pb.pembimbing_ke} ({pb.tahap}):
                              </span>{" "}
                              {pb.nama_dosen || "-"}
                            </p>
                          )
                        )}
                      </div>
                    )}
                    {profile.profil_akademik.judul_skripsi && (
                      <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/70 space-y-1">
                        <p className="text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1">
                          <BookOpen className="w-3.5 h-3.5" /> Judul Skripsi
                          Terkini
                        </p>
                        <p className="text-xs font-medium text-slate-700">
                          {profile.profil_akademik.judul_skripsi}
                        </p>
                        <p className="text-[10px] text-emerald-700 font-semibold">
                          Status: {profile.profil_akademik.status_judul || "-"}
                        </p>
                      </div>
                    )}
                  </>
                )}

                {profile.profil_akademik?.tipe === "dosen" &&
                  profile.profil_akademik.kaprodi_aktif && (
                    <div className="p-3 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-1">
                      <p className="text-[10px] font-bold uppercase text-indigo-800 flex items-center gap-1">
                        <Award className="w-3.5 h-3.5" /> Penugasan Kaprodi
                        Aktif
                      </p>
                      <p className="font-bold text-indigo-950">
                        Prodi {profile.profil_akademik.kaprodi_aktif.prodi}
                      </p>
                      {profile.profil_akademik.kaprodi_aktif.tanggal_mulai && (
                        <p className="text-[10px] text-indigo-700">
                          Mulai{" "}
                          {formatTanggalIndonesia(
                            profile.profil_akademik.kaprodi_aktif.tanggal_mulai
                          )}
                        </p>
                      )}
                    </div>
                  )}

                <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                  NIM / NIDN, peran akun, fakultas, dan program studi dikelola
                  oleh Administrator untuk menjaga integritas data akademik.
                </div>
              </div>
            </div>
          </div>

          {/* Kolom Kanan: Form Edit Profil & Form Ubah Kata Sandi */}
          <div className="lg:col-span-2 space-y-6">
            {/* Edit Profil Akun */}
            <form
              onSubmit={handleRequestSaveProfile}
              className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4"
            >
              <div className="border-b border-slate-100 pb-3">
                <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                  <UserIcon className="w-4 h-4 text-emerald-600" /> Pengaturan
                  Profil Akun
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Perbarui nama, alamat email login, serta informasi kontak
                  Anda. Anda juga dapat masuk menggunakan Email atau{" "}
                  {profile.role === "mahasiswa" ? "NIM" : "NIDN/Nomor Induk"}.
                </p>
              </div>

              {profileSuccess && (
                <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-semibold">{profileSuccess}</span>
                </div>
              )}

              {profileError && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span className="font-medium">{profileError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div>
                  <label htmlFor="profile-name" className="block font-semibold text-slate-700 mb-1">
                    Nama Lengkap *
                  </label>
                  <input
                    id="profile-name"
                    name="name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label htmlFor="profile-email" className="block font-semibold text-slate-700 mb-1">
                    Alamat Email *
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="profile-email"
                      name="email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                {(profile.role === "mahasiswa" ||
                  profile.role === "dosen") && (
                  <>
                    <div>
                      <label htmlFor="profile-phone" className="block font-semibold text-slate-700 mb-1">
                        Nomor Handphone / WhatsApp
                      </label>
                      <div className="relative">
                        <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id="profile-phone"
                          name="no_handphone"
                          type="text"
                          value={noHandphone}
                          onChange={(e) => setNoHandphone(e.target.value)}
                          placeholder="Contoh: 081234567890"
                          className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="profile-gender" className="block font-semibold text-slate-700 mb-1">
                        Jenis Kelamin
                      </label>
                      <select
                        id="profile-gender"
                        name="jenis_kelamin"
                        value={jenisKelamin}
                        onChange={(e) => setJenisKelamin(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      >
                        <option value="">-- Pilih Jenis Kelamin --</option>
                        <option value="Laki-laki">Laki-laki</option>
                        <option value="Perempuan">Perempuan</option>
                      </select>
                    </div>
                  </>
                )}
              </div>

              {isEmailChanged && (
                <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50/70 space-y-2.5 text-xs">
                  <label htmlFor="profile-email-current-pw" className="block font-semibold text-amber-900">
                    Konfirmasi Perubahan Alamat Email
                  </label>
                  <p className="text-[11px] text-amber-800 leading-relaxed">
                    Mengubah alamat email akan mereset status verifikasi email
                    dan mengirim tautan verifikasi baru ke{" "}
                    <span className="font-bold">{email.trim()}</span>. Masukkan
                    kata sandi Anda saat ini untuk melanjutkan.
                  </p>
                  <div className="relative max-w-sm">
                    <input
                      id="profile-email-current-pw"
                      name="email_current_password"
                      type={showEmailPassword ? "text" : "password"}
                      value={emailCurrentPassword}
                      onChange={(e) => setEmailCurrentPassword(e.target.value)}
                      placeholder="Masukkan kata sandi saat ini *"
                      className="w-full px-3.5 py-2 pr-10 rounded-xl border border-amber-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEmailPassword((v) => !v)}
                      aria-label={showEmailPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
                      className="absolute inset-y-0 right-2.5 flex items-center text-slate-400 hover:text-slate-600"
                    >
                      {showEmailPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm disabled:opacity-50 transition"
                >
                  {savingProfile ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  {savingProfile ? "Menyimpan..." : "Simpan Perubahan Profil"}
                </button>
              </div>
            </form>

            {/* Ubah Kata Sandi */}
            <form
              onSubmit={handleRequestUpdatePassword}
              className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4"
            >
              <div className="border-b border-slate-100 pb-3">
                <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" /> Keamanan &
                  Ubah Kata Sandi
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Gunakan kata sandi yang kuat (minimal 8 karakter) dan jangan
                  bagikan ke siapa pun.
                </p>
              </div>

              {passwordSuccess && (
                <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-semibold">{passwordSuccess}</span>
                </div>
              )}

              {passwordError && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span className="font-medium">{passwordError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div>
                  <label htmlFor="profile-pw-current" className="block font-semibold text-slate-700 mb-1">
                    Kata Sandi Saat Ini *
                  </label>
                  <div className="relative">
                    <input
                      id="profile-pw-current"
                      name="current_password"
                      type={showCurrentPw ? "text" : "password"}
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      autoComplete="current-password"
                      className="w-full px-3.5 py-2.5 pr-10 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrentPw((v) => !v)}
                      aria-label={showCurrentPw ? "Sembunyikan kata sandi saat ini" : "Tampilkan kata sandi saat ini"}
                      className="absolute inset-y-0 right-2.5 flex items-center text-slate-400 hover:text-slate-600"
                    >
                      {showCurrentPw ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="profile-pw-new" className="block font-semibold text-slate-700 mb-1">
                    Kata Sandi Baru *
                  </label>
                  <div className="relative">
                    <input
                      id="profile-pw-new"
                      name="password"
                      type={showNewPw ? "text" : "password"}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      autoComplete="new-password"
                      className="w-full px-3.5 py-2.5 pr-10 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPw((v) => !v)}
                      aria-label={showNewPw ? "Sembunyikan kata sandi baru" : "Tampilkan kata sandi baru"}
                      className="absolute inset-y-0 right-2.5 flex items-center text-slate-400 hover:text-slate-600"
                    >
                      {showNewPw ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="profile-pw-confirm" className="block font-semibold text-slate-700 mb-1">
                    Konfirmasi Kata Sandi Baru *
                  </label>
                  <div className="relative">
                    <input
                      id="profile-pw-confirm"
                      name="password_confirmation"
                      type={showConfirmPw ? "text" : "password"}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      className="w-full px-3.5 py-2.5 pr-10 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw((v) => !v)}
                      aria-label={showConfirmPw ? "Sembunyikan konfirmasi kata sandi" : "Tampilkan konfirmasi kata sandi"}
                      className="absolute inset-y-0 right-2.5 flex items-center text-slate-400 hover:text-slate-600"
                    >
                      {showConfirmPw ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold shadow-sm disabled:opacity-50 transition"
                >
                  {savingPassword ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                  {savingPassword ? "Memperbarui..." : "Perbarui Kata Sandi"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={confirmProfileOpen}
        title="Konfirmasi Perubahan Profil Akun"
        description={
          <>
            Apakah Anda yakin ingin menyimpan pembaruan profil untuk{" "}
            <span className="font-bold text-slate-900">{name.trim()}</span>{" "}
            (<span className="font-semibold">{email.trim().toLowerCase()}</span>)?
          </>
        }
        warningText={
          isEmailChanged
            ? "Perubahan alamat email akan mereset status verifikasi email dan mengirim tautan verifikasi baru ke alamat email tujuan."
            : "Pastikan data nama, email, dan kontak sudah benar sebelum disimpan ke database sistem."
        }
        confirmLabel="Ya, Simpan Profil"
        loading={savingProfile}
        onConfirm={() => void handleConfirmSaveProfile()}
        onCancel={() => setConfirmProfileOpen(false)}
      />

      <ConfirmActionModal
        open={confirmPasswordOpen}
        title="Konfirmasi Pengubahan Kata Sandi"
        description="Apakah Anda yakin ingin mengubah kata sandi akun Anda? Pastikan Anda mengingat kata sandi baru yang telah dimasukkan."
        warningText="Setelah diperbarui, gunakan kata sandi baru ini pada proses masuk (login) berikutnya."
        confirmLabel="Ya, Ubah Kata Sandi"
        loading={savingPassword}
        onConfirm={() => void handleConfirmUpdatePassword()}
        onCancel={() => setConfirmPasswordOpen(false)}
      />
    </div>
  );
}

