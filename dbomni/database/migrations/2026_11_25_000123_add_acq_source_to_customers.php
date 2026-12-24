<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Spec CP-11 "Đơn đầu từ sàn" (khóa 2026-11-25, mục 2.3): nguồn chuyển
// kênh ngoại tuyến của khách (QR bao bì, quầy, tờ rơi...) — mã có tiền tố
// SRC do Mini App gắn (kho zm_acq), ghi 1 lần không ghi đè: lúc tạo tài
// khoản (ZaloAuthController) hoặc bù ở đơn đầu (OnlineOrderController).
// Khách cũ để NULL — không backfill.
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('customers', function (Blueprint $table) {
            $table->string('acq_source', 50)->nullable()->after('referred_by')
                ->comment('Nguồn chuyển kênh CP-11: SRCBAOBI | null (khách thường / dữ kiện cũ)');
        });
    }

    public function down(): void
    {
        Schema::table('customers', function (Blueprint $table) {
            $table->dropColumn('acq_source');
        });
    }
};
