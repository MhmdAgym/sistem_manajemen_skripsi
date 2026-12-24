<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Memperluas modul Seminar Proposal untuk alur lengkap:
     * 1. Pemeriksaan kelayakan & pendaftaran 9 berkas oleh mahasiswa
     * 2. Verifikasi dokumen & permintaan revisi oleh Admin
     * 3. Penjadwalan & penetapan Penguji 1/2 secara atomik
     * 4. Pencatatan riwayat proses pada sempro_logs
     */
    public function up(): void
    {
        Schema::table('sempro', function (Blueprint $table) {
            $table->date('tanggal_sempro')->nullable()->change();

            $table->string('status_pendaftaran', 40)
                ->default('MENUNGGU_VERIFIKASI')
                ->after('status_sempro');

            $table->string('waktu_sempro', 20)->nullable()->after('tanggal_sempro');
            $table->string('ruangan', 120)->nullable()->after('waktu_sempro');
            $table->text('catatan_mahasiswa')->nullable()->after('ruangan');
            $table->text('catatan_admin')->nullable()->after('catatan_mahasiswa');

            $table->timestamp('diajukan_at')->nullable()->after('catatan_admin');
            $table->timestamp('revisi_dikirim_at')->nullable()->after('diajukan_at');
            $table->timestamp('diverifikasi_at')->nullable()->after('revisi_dikirim_at');
            $table->unsignedBigInteger('admin_verifikator_id')->nullable()->after('diverifikasi_at');
            $table->foreign('admin_verifikator_id', 'fk_sempro_admin_verifikator')
                ->references('id')
                ->on('users')
                ->nullOnDelete()
                ->cascadeOnUpdate();

            $table->timestamp('dijadwalkan_at')->nullable()->after('admin_verifikator_id');
            $table->timestamp('selesai_at')->nullable()->after('dijadwalkan_at');
            $table->string('active_lock_key', 64)->nullable()->unique('uq_sempro_active_lock')->after('selesai_at');

            $table->index(['id_skripsi', 'status_pendaftaran'], 'idx_sempro_skripsi_status');
        });

        Schema::create('sempro_dokumen', function (Blueprint $table) {
            $table->id();

            $table->foreignId('sempro_id')
                ->constrained('sempro', 'id_sempro')
                ->cascadeOnDelete();

            $table->foreignId('skripsi_id')
                ->constrained('skripsi', 'id_skripsi')
                ->cascadeOnDelete();

            $table->foreignId('mahasiswa_id')
                ->constrained('mahasiswa', 'id_mahasiswa')
                ->cascadeOnDelete();

            $table->string('slot_kode', 60);
            $table->string('jenis_alternatif', 40)->nullable();
            $table->unsignedInteger('versi_ke')->default(1);
            $table->boolean('is_terkini')->default(true);

            $table->unsignedBigInteger('induk_dokumen_id')->nullable();
            $table->foreign('induk_dokumen_id', 'fk_sempro_dok_induk')
                ->references('id')
                ->on('sempro_dokumen')
                ->nullOnDelete();

            $table->string('file_path', 255);
            $table->string('file_mime', 120);
            $table->string('file_ext', 16);
            $table->unsignedBigInteger('file_size_bytes');
            $table->string('file_hash_sha256', 64);

            $table->enum('status_dokumen', [
                'MENUNGGU_PEMERIKSAAN',
                'TERVERIFIKASI',
                'PERLU_PERBAIKAN',
                'DITOLAK',
            ])->default('MENUNGGU_PEMERIKSAAN');

            $table->text('catatan_admin')->nullable();
            $table->unsignedBigInteger('admin_id')->nullable();
            $table->foreign('admin_id', 'fk_sempro_dok_admin')
                ->references('id')
                ->on('users')
                ->nullOnDelete();
            $table->timestamp('diperiksa_at')->nullable();

            $table->timestamps();

            $table->index(['sempro_id', 'slot_kode', 'is_terkini'], 'idx_sempro_dok_terkini');
            $table->index(['skripsi_id', 'slot_kode'], 'idx_sempro_dok_skripsi_slot');
        });

        Schema::create('sempro_logs', function (Blueprint $table) {
            $table->id();

            $table->foreignId('sempro_id')
                ->constrained('sempro', 'id_sempro')
                ->cascadeOnDelete();

            $table->unsignedBigInteger('user_id')->nullable();
            $table->foreign('user_id', 'fk_sempro_log_user')
                ->references('id')
                ->on('users')
                ->nullOnDelete();

            $table->string('aktor_nama', 120);
            $table->string('aktor_role', 40);
            $table->string('tindakan', 60);
            $table->string('status_sebelum', 50)->nullable();
            $table->string('status_sesudah', 50);
            $table->text('catatan')->nullable();
            $table->json('metadata')->nullable();

            $table->timestamps();

            $table->index(['sempro_id', 'created_at'], 'idx_sempro_logs_kronologi');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('sempro_logs');
        Schema::dropIfExists('sempro_dokumen');

        Schema::table('sempro', function (Blueprint $table) {
            $table->dropForeign('fk_sempro_admin_verifikator');
            $table->dropUnique('uq_sempro_active_lock');
            $table->dropIndex('idx_sempro_skripsi_status');

            $table->dropColumn([
                'status_pendaftaran',
                'waktu_sempro',
                'ruangan',
                'catatan_mahasiswa',
                'catatan_admin',
                'diajukan_at',
                'revisi_dikirim_at',
                'diverifikasi_at',
                'admin_verifikator_id',
                'dijadwalkan_at',
                'selesai_at',
                'active_lock_key',
            ]);
        });
    }
};

