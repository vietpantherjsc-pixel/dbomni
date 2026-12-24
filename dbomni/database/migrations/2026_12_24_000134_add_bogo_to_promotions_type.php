<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Bộ khuyến mại gọn 22/12/2026: CP-01/02/11 chuyển type 'bogo' (mua 1 tặng 1).
// Production đã ALTER tay khi nạp, máy local chưa có nên seed CouponSeeder
// gãy "Data truncated for column 'type'". Migration này thêm 'bogo' vào enum
// promotions.type; chạy lại trên máy đã ALTER tay vẫn an toàn (cùng định nghĩa).
// coupon_type là string(20) từ migration 000063, không cần sửa.
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('promotions')) {
            DB::statement(
                "ALTER TABLE `promotions` MODIFY COLUMN `type` " .
                "ENUM('percent','fixed','fixed_price','gift','shipping','bogo') NOT NULL " .
                "COMMENT 'percent: theo %, fixed: theo số tiền, fixed_price: đồng giá, gift: tặng món, shipping: giảm/miễn phí ship, bogo: mua 1 tặng 1'"
            );
        }
    }

    public function down(): void
    {
        // Chỉ thu hẹp enum khi không còn chương trình type bogo, tránh cắt dữ liệu.
        if (Schema::hasTable('promotions')
            && DB::table('promotions')->where('type', 'bogo')->count() === 0) {
            DB::statement(
                "ALTER TABLE `promotions` MODIFY COLUMN `type` " .
                "ENUM('percent','fixed','fixed_price','gift','shipping') NOT NULL " .
                "COMMENT 'percent: theo %, fixed: theo số tiền, fixed_price: đồng giá, gift: tặng món, shipping: giảm/miễn phí ship'"
            );
        }
    }
};
