<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Nạp lại dữ kiện 2026-12-08: bảng materials chưa có cột mã trong khi cấu trúc
// mã NL mới (NL-[nhóm]-[số]) đã chốt — bổ sung cột code (nullable + unique)
// để script nạp gán mã. Cột nullable nên không đụng dữ kiện cũ.
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('materials', 'code')) {
            Schema::table('materials', function (Blueprint $table) {
                $table->string('code', 30)->nullable()->unique()->after('name');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('materials', 'code')) {
            Schema::table('materials', function (Blueprint $table) {
                $table->dropColumn('code');
            });
        }
    }
};
