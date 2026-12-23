<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('bchat_room_mutes')) {
            return;
        }

        Schema::create('bchat_room_mutes', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id');
            $table->foreign('user_id', 'fk_mute_user')
                ->references('id')
                ->on('users')
                ->cascadeOnDelete()
                ->cascadeOnUpdate();

            $table->unsignedBigInteger('room_id');
            $table->foreign('room_id', 'fk_mute_room')
                ->references('id')
                ->on('bchat_rooms')
                ->cascadeOnDelete()
                ->cascadeOnUpdate();

            $table->timestamp('muted_until')->nullable();
            $table->boolean('is_permanent')->default(false);
            $table->timestamps();

            $table->unique(['user_id', 'room_id'], 'uk_bchat_mute_user_room');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('bchat_room_mutes');
    }
};

