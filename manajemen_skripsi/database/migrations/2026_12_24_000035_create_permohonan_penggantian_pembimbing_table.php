<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Menambahkan tabel permohonan_penggantian_pembimbing untuk alur resmi OPEN-17:
     * 1. Pengajuan permohonan oleh mahasiswa
     * 2. Tinjauan & persetujuan buka akses unggah SK pengganti oleh admin
     * 3. Unggah SK pengganti lengkap (2 pembimbing) oleh mahasiswa
     * 4. Validasi & pemrosesan penggantian atomik oleh admin
     */
    public function up(): void
    {
        Schema::create('permohonan_penggantian_pembimbing', function (Blueprint $table) {
            $table->id();

            $table->unsignedBigInteger('skripsi_id')->comment('FK ke skripsi induk');
            $table->foreign('skripsi_id', 'fk_pgpemb_skripsi')
                ->references('id_skripsi')
                ->on('skripsi')
                ->restrictOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('mahasiswa_id')->comment('FK ke mahasiswa pemohon');
            $table->foreign('mahasiswa_id', 'fk_pgpemb_mahasiswa')
                ->references('id_mahasiswa')
                ->on('mahasiswa')
                ->restrictOnDelete()
                ->cascadeOnUpdate();

            $table->enum('status', [
                'MENUNGGU_PERSETUJUAN',
                'DISETUJUI_UNGGAH_SK',
                'MENUNGGU_VALIDASI_SK',
                'SELESAI',
                'DITOLAK',
                'DIBATALKAN',
            ])->default('MENUNGGU_PERSETUJUAN');

            $table->text('alasan_mahasiswa')->comment('Alasan permohonan penggantian pembimbing oleh mahasiswa');
            $table->text('catatan_admin')->nullable()->comment('Catatan peninjauan/penolakan/pemrosesan oleh Admin');

            $table->unsignedBigInteger('admin_peninjau_id')->nullable()->comment('FK ke users(id) Admin yang menyetujui/menolak permohonan');
            $table->foreign('admin_peninjau_id', 'fk_pgpemb_admin_peninjau')
                ->references('id')
                ->on('users')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->timestamp('ditinjau_at')->nullable();
            $table->timestamp('disetujui_unggah_at')->nullable();

            $table->unsignedBigInteger('sk_dokumen_lama_id')->nullable()->comment('Referensi SK aktif sebelum penggantian diproses');
            $table->foreign('sk_dokumen_lama_id', 'fk_pgpemb_sk_lama')
                ->references('id')
                ->on('sk_skripsi_dokumen')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('sk_dokumen_pengganti_id')->nullable()->comment('Referensi SK pengganti yang diunggah mahasiswa');
            $table->foreign('sk_dokumen_pengganti_id', 'fk_pgpemb_sk_pengganti')
                ->references('id')
                ->on('sk_skripsi_dokumen')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->timestamp('sk_diunggah_at')->nullable();

            $table->unsignedBigInteger('diproses_by_admin_id')->nullable()->comment('FK ke users(id) Admin yang memproses penggantian atomik');
            $table->foreign('diproses_by_admin_id', 'fk_pgpemb_admin_pemroses')
                ->references('id')
                ->on('users')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->timestamp('diproses_at')->nullable();

            $table->unsignedBigInteger('penugasan_lama_1_id')->nullable();
            $table->foreign('penugasan_lama_1_id', 'fk_pgpemb_old_p1')
                ->references('id')
                ->on('penugasan_pembimbing')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('penugasan_lama_2_id')->nullable();
            $table->foreign('penugasan_lama_2_id', 'fk_pgpemb_old_p2')
                ->references('id')
                ->on('penugasan_pembimbing')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('penugasan_baru_1_id')->nullable();
            $table->foreign('penugasan_baru_1_id', 'fk_pgpemb_new_p1')
                ->references('id')
                ->on('penugasan_pembimbing')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('penugasan_baru_2_id')->nullable();
            $table->foreign('penugasan_baru_2_id', 'fk_pgpemb_new_p2')
                ->references('id')
                ->on('penugasan_pembimbing')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            // Slot unik penjamin maksimal 1 permohonan penggantian aktif per skripsi pada satu waktu
            $table->string('active_slot', 20)->virtualAs(
                "CASE WHEN `status` IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI_UNGGAH_SK', 'MENUNGGU_VALIDASI_SK') THEN 'ACTIVE' ELSE NULL END"
            )->nullable()->comment('Slot penjamin maksimal 1 permohonan penggantian aktif per skripsi');

            $table->timestamps();

            $table->unique(['skripsi_id', 'active_slot'], 'uk_permohonan_ganti_active');
            $table->index(['skripsi_id', 'status'], 'idx_pgpemb_skripsi_status');
            $table->index(['mahasiswa_id', 'status'], 'idx_pgpemb_mhs_status');
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('permohonan_penggantian_pembimbing');
    }
};

