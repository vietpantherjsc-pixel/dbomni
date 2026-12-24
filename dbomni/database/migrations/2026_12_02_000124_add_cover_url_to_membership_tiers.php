<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Spec bìa-theo-hạng (2026-12-02): ảnh bìa trang Tài khoản Mini App theo
// hạng thành viên hiện tại của khách — Admin cấu hình từng hạng ở trang
// Hạng thành viên (MemberTiers). Thay hẳn cơ chế khách tự tải bìa (chỉ lưu
// cục bộ trên máy khách, server không quản được — đã gỡ ở frontend).
// up() nạp sẵn bộ ảnh chốt của Đại Vương (file đi kèm gói trong
// public/covers/) cho 4 hạng hiện hữu theo MÃ hạng — chỉ gán khi hạng
// chưa có ảnh (không đè lựa chọn Admin nếu migration chạy lại).
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('membership_tiers', function (Blueprint $table) {
            $table->string('cover_url', 500)->nullable()->after('benefits')
                ->comment('Ảnh bìa trang Tài khoản Mini App theo hạng (spec 2026-12-02)');
        });

        $seed = [
            'ban_mai' => '/covers/tier-cover-ban-mai.png',
            'nang_mai' => '/covers/tier-cover-nang-mai.png',
            'binh_minh' => '/covers/tier-cover-binh-minh.png',
            'rang_dong' => '/covers/tier-cover-rang-dong.png',
        ];
        foreach ($seed as $code => $url) {
            DB::table('membership_tiers')
                ->where('code', $code)
                ->whereNull('cover_url')
                ->update(['cover_url' => $url]);
        }
    }

    public function down(): void
    {
        Schema::table('membership_tiers', function (Blueprint $table) {
            $table->dropColumn('cover_url');
        });
    }
};
