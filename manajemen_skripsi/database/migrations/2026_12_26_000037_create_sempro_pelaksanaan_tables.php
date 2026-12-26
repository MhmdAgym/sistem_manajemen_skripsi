<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Membuat tabel pelaksanaan Seminar Proposal:
     * 1. sempro_penilaian (lembar penilaian Penguji 1, Penguji 2, dan Pembimbing aktif)
     * 2. sempro_notulen (hasil notulen penguji 1 & 2)
     * 3. sempro_berita_acara (rekap berita acara finalisasi Penguji 1 & pengesahan Admin)
     */
    public function up(): void
    {
        Schema::create('sempro_penilaian', function (Blueprint $table) {
            $table->id();

            $table->foreignId('sempro_id')
                ->constrained('sempro', 'id_sempro')
                ->cascadeOnDelete();

            $table->foreignId('dosen_id')
                ->constrained('dosen', 'id_dosen')
                ->cascadeOnDelete();

            $table->enum('peran_penilai', [
                'penguji_1',
                'penguji_2',
                'pembimbing_1',
                'pembimbing_2',
            ]);

            // Bagian A: Karya Tulis (0-100)
            $table->decimal('a1_kualitas_topik', 5, 2);
            $table->decimal('a2_kedalaman_materi', 5, 2);
            $table->decimal('a3_metodologi', 5, 2);
            $table->decimal('a4_teknik_penulisan', 5, 2);
            $table->decimal('a5_bahasa', 5, 2);
            $table->decimal('a6_kualitas_referensi', 5, 2);
            $table->decimal('rerata_a', 5, 2);

            // Bagian B: Presentasi (0-100)
            $table->decimal('b1_penguasaan_materi', 5, 2);
            $table->decimal('b2_penyajian', 5, 2);
            $table->decimal('b3_kemampuan_mempertahankan', 5, 2);
            $table->decimal('b4_sikap', 5, 2);
            $table->decimal('rerata_b', 5, 2);

            // Bagian C: Proses (khusus Pembimbing, NULL untuk Penguji)
            $table->decimal('c1_proses_pembimbingan', 5, 2)->nullable();

            // Skor akhir per penilai: SAPj atau SAPb
            $table->decimal('skor_akhir', 5, 2);
            $table->text('catatan_penilai')->nullable();

            $table->timestamp('submitted_at')->nullable();
            $table->timestamp('locked_at')->nullable();
            $table->timestamps();

            $table->unique(['sempro_id', 'dosen_id'], 'uq_sempro_penilaian_dosen');
            $table->index(['sempro_id', 'peran_penilai'], 'idx_sempro_penilaian_peran');
        });

        Schema::create('sempro_notulen', function (Blueprint $table) {
            $table->id();

            $table->foreignId('sempro_id')
                ->constrained('sempro', 'id_sempro')
                ->cascadeOnDelete();

            $table->text('notulen_penguji_1');
            $table->text('notulen_penguji_2');
            $table->text('catatan_pembimbing')->nullable();
            $table->date('tenggat_revisi')->nullable();

            $table->unsignedBigInteger('diisi_oleh_user_id')->nullable();
            $table->foreign('diisi_oleh_user_id', 'fk_sempro_notulen_creator')
                ->references('id')
                ->on('users')
                ->nullOnDelete();

            $table->string('peran_pengisi', 40);

            $table->unsignedBigInteger('updated_by_user_id')->nullable();
            $table->foreign('updated_by_user_id', 'fk_sempro_notulen_updater')
                ->references('id')
                ->on('users')
                ->nullOnDelete();

            $table->timestamp('locked_at')->nullable();
            $table->timestamps();

            $table->unique('sempro_id', 'uq_sempro_notulen_sempro');
        });

        Schema::create('sempro_berita_acara', function (Blueprint $table) {
            $table->id();

            $table->foreignId('sempro_id')
                ->constrained('sempro', 'id_sempro')
                ->cascadeOnDelete();

            $table->string('nomor_berita_acara', 80)->nullable();
            $table->date('tanggal_pelaksanaan');
            $table->string('waktu_mulai', 20)->nullable();
            $table->string('waktu_selesai', 20)->nullable();
            $table->string('lokasi_sidang', 255);

            $table->decimal('nilai_akhir', 5, 2);
            $table->string('nilai_huruf', 4);
            $table->decimal('angka_mutu', 4, 2);

            $table->enum('rekomendasi_hasil', ['lulus', 'tidak lulus']);
            $table->enum('keputusan_akhir', ['lulus', 'tidak lulus'])->nullable();

            $table->enum('status_berita_acara', [
                'DRAFT',
                'DIFINALISASI_PENGUJI',
                'DISAHKAN_ADMIN',
            ])->default('DRAFT');

            $table->unsignedBigInteger('ketua_penguji_dosen_id')->nullable();
            $table->foreign('ketua_penguji_dosen_id', 'fk_sempro_ba_ketua_penguji')
                ->references('id_dosen')
                ->on('dosen')
                ->nullOnDelete();

            $table->unsignedBigInteger('penguji_2_dosen_id')->nullable();
            $table->foreign('penguji_2_dosen_id', 'fk_sempro_ba_penguji_2')
                ->references('id_dosen')
                ->on('dosen')
                ->nullOnDelete();

            $table->string('kaprodi_nama', 150)->nullable();
            $table->string('kaprodi_nidn', 40)->nullable();
            $table->text('catatan_berita_acara')->nullable();

            $table->unsignedBigInteger('difinalisasi_penguji_by_user_id')->nullable();
            $table->foreign('difinalisasi_penguji_by_user_id', 'fk_sempro_ba_fin_penguji')
                ->references('id')
                ->on('users')
                ->nullOnDelete();
            $table->timestamp('difinalisasi_penguji_at')->nullable();

            $table->unsignedBigInteger('disahkan_admin_by_user_id')->nullable();
            $table->foreign('disahkan_admin_by_user_id', 'fk_sempro_ba_sah_admin')
                ->references('id')
                ->on('users')
                ->nullOnDelete();
            $table->timestamp('disahkan_admin_at')->nullable();

            $table->timestamps();

            $table->unique('sempro_id', 'uq_sempro_berita_acara_sempro');
            $table->index('status_berita_acara', 'idx_sempro_ba_status');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('sempro_berita_acara');
        Schema::dropIfExists('sempro_notulen');
        Schema::dropIfExists('sempro_penilaian');
    }
};

