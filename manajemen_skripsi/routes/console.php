<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Penjadwalan B-CHAT: worker transactional outbox.
Schedule::command('bchat:process-outbox --limit=25')
    ->everyMinute()
    ->withoutOverlapping();

// Scheduler cleanup lampiran B-CHAT tetap dinonaktifkan pada Gate R2-B2B hingga rollout disetujui:
// Schedule::command('bchat:cleanup-attachments --limit=100')->hourly()->withoutOverlapping(15);

