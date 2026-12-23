<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('bchat_export_logs')) {
            return;
        }

        Schema::create('bchat_export_logs', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->foreign('room_id', 'fk_export_room')
                ->references('id')
                ->on('bchat_rooms')
                ->cascadeOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('user_id');
            $table->foreign('user_id', 'fk_export_user')
                ->references('id')
                ->on('users')
                ->cascadeOnDelete()
                ->cascadeOnUpdate();

            $table->string('export_format', 16)->default('PDF');
            $table->unsignedInteger('message_count')->default(0);
            $table->timestamp('exported_at')->useCurrent();
            $table->timestamps();

            $table->index(['room_id', 'exported_at'], 'idx_bchat_export_room_time');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('bchat_export_logs');
    }
};

