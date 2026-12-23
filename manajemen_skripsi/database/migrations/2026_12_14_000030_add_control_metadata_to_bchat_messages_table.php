<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('bchat_messages')) {
            return;
        }

        Schema::table('bchat_messages', function (Blueprint $table) {
            if (!Schema::hasColumn('bchat_messages', 'reply_to_message_uuid')) {
                $table->char('reply_to_message_uuid', 36)->nullable()->after('payload_hash_sha256');
                $table->index('reply_to_message_uuid', 'idx_bchat_msg_reply_to');
            }

            if (!Schema::hasColumn('bchat_messages', 'edited_at')) {
                $table->timestamp('edited_at')->nullable()->after('client_sent_at');
            }

            if (!Schema::hasColumn('bchat_messages', 'deleted_at')) {
                $table->timestamp('deleted_at')->nullable()->after('edited_at');
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('bchat_messages')) {
            return;
        }

        Schema::table('bchat_messages', function (Blueprint $table) {
            if (Schema::hasColumn('bchat_messages', 'reply_to_message_uuid')) {
                $table->dropIndex('idx_bchat_msg_reply_to');
                $table->dropColumn('reply_to_message_uuid');
            }
            if (Schema::hasColumn('bchat_messages', 'edited_at')) {
                $table->dropColumn('edited_at');
            }
            if (Schema::hasColumn('bchat_messages', 'deleted_at')) {
                $table->dropColumn('deleted_at');
            }
        });
    }
};

