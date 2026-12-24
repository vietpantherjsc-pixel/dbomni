<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Đợt 4 mục A — khóa tài khoản lũy tiến chống dò PIN/mật khẩu (Đại Vương
// chốt theo đề xuất SPEC-DOT4 mục A): một bộ máy khóa chung 4 loại bí mật
// (PIN NV · mật khẩu NV · mật khẩu Admin · mật khẩu khách), sai 5 lần →
// khóa leo thang 5' → 15' → 60' → trần 4 giờ theo số lần khóa trong 24h.
// Migration này chỉ thêm cột trạng thái khóa ở DB (khóa NV chuyển từ Cache
// sang DB như phía khách — bền qua restart, xem/mở tay được):
// - employees: bộ cột PIN (pin_*) + bộ cột mật khẩu (pw_* — tách khỏi các
//   cột vòng đời password_* của gói #102).
// - users: bộ cột mật khẩu (password_*).
// - customers: thêm 2 cột bậc leo thang vào 2 cột sẵn có
//   (password_failed_attempts/password_locked_until từ 000098).
// Mặc định 0/null — không đổi dữ kiện cũ, không backfill. Chiều IP chống
// dò rải giữ Cache ngắn hạn, không cột. Không index/FK mới (cột trạng thái
// đọc theo khóa chính của chính bản ghi).
return new class extends Migration
{
    /** Thêm 1 bộ cột khóa {prefix}_failed_attempts/_locked_until/_lock_level/_lock_level_at. */
    private function addLockColumns(string $table, string $prefix): void
    {
        if (!Schema::hasTable($table)) {
            return;
        }
        Schema::table($table, function (Blueprint $t) use ($table, $prefix) {
            if (!Schema::hasColumn($table, "{$prefix}_failed_attempts")) {
                $t->unsignedSmallInteger("{$prefix}_failed_attempts")->default(0);
            }
            if (!Schema::hasColumn($table, "{$prefix}_locked_until")) {
                $t->timestamp("{$prefix}_locked_until")->nullable();
            }
            if (!Schema::hasColumn($table, "{$prefix}_lock_level")) {
                $t->unsignedTinyInteger("{$prefix}_lock_level")->default(0);
            }
            if (!Schema::hasColumn($table, "{$prefix}_lock_level_at")) {
                $t->timestamp("{$prefix}_lock_level_at")->nullable();
            }
        });
    }

    private function dropLockColumns(string $table, string $prefix, bool $keepAttemptsAndUntil = false): void
    {
        if (!Schema::hasTable($table)) {
            return;
        }
        $cols = ["{$prefix}_lock_level", "{$prefix}_lock_level_at"];
        if (!$keepAttemptsAndUntil) {
            $cols = ["{$prefix}_failed_attempts", "{$prefix}_locked_until", ...$cols];
        }
        $existing = array_values(array_filter($cols, fn ($c) => Schema::hasColumn($table, $c)));
        if ($existing !== []) {
            Schema::table($table, function (Blueprint $t) use ($existing) {
                $t->dropColumn($existing);
            });
        }
    }

    public function up(): void
    {
        $this->addLockColumns('employees', 'pin');
        $this->addLockColumns('employees', 'pw');
        $this->addLockColumns('users', 'password');
        // customers đã có password_failed_attempts/password_locked_until
        // (000098) — addLockColumns chỉ bổ sung 2 cột bậc còn thiếu.
        $this->addLockColumns('customers', 'password');
    }

    public function down(): void
    {
        $this->dropLockColumns('employees', 'pin');
        $this->dropLockColumns('employees', 'pw');
        $this->dropLockColumns('users', 'password');
        // Giữ 2 cột gốc của khách (000098), chỉ gỡ 2 cột bậc của đợt này.
        $this->dropLockColumns('customers', 'password', true);
    }
};
