<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Vá khẩn Checkout SDK (Zalo từ chối xét duyệt 21/12/2026): ghi vết
// resultCode ĐÃ báo ngược Zalo thành công (err 0) + mốc báo, để chống
// báo trùng và để job đối soát thử lại các đơn kết cục cuối chưa báo.
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('orders')) {
            return;
        }
        Schema::table('orders', function (Blueprint $table) {
            if (!Schema::hasColumn('orders', 'pay_sdk_reported_code')) {
                $table->tinyInteger('pay_sdk_reported_code')->nullable()->after('pay_sdk_status');
            }
            if (!Schema::hasColumn('orders', 'pay_sdk_reported_at')) {
                $table->timestamp('pay_sdk_reported_at')->nullable()->after('pay_sdk_reported_code');
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('orders')) {
            return;
        }
        Schema::table('orders', function (Blueprint $table) {
            $cols = [];
            if (Schema::hasColumn('orders', 'pay_sdk_reported_code')) {
                $cols[] = 'pay_sdk_reported_code';
            }
            if (Schema::hasColumn('orders', 'pay_sdk_reported_at')) {
                $cols[] = 'pay_sdk_reported_at';
            }
            if ($cols) {
                $table->dropColumn($cols);
            }
        });
    }
};
