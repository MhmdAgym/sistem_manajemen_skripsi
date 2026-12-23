<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('bchat_security_logs')) {
            return;
        }

        Schema::create('bchat_security_logs', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id');
            $table->foreign('user_id', 'fk_sec_log_user')
                ->references('id')
                ->on('users')
                ->cascadeOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('actor_user_id')->nullable();
            $table->char('device_uuid', 36)->nullable();
            $table->string('event_type', 64);
            $table->text('metadata_json')->nullable();
            $table->timestamp('created_at')->useCurrent();

            $table->index(['user_id', 'created_at'], 'idx_bchat_sec_log_user_time');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('bchat_security_logs');
    }
};

