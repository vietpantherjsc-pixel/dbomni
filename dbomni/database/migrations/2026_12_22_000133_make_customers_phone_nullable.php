<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Vá khẩn 22/12/2026 (Zalo từ chối Testing Version 8, chính sách 6.5 +
// hướng dẫn authen-user): định danh mặc định của khách Mini App là Zalo ID
// qua access token, KHÔNG phải số điện thoại. Khách đăng nhập tự động bằng
// access token được tạo tài khoản thành viên (sau cổng đồng ý NĐ13) mà chưa
// cần cấp SĐT; SĐT chỉ liên kết sau, ở chức năng "Liên kết tài khoản" hoặc
// đúng ngữ cảnh đặt hàng. Vì vậy customers.phone phải nullable (unique giữ
// nguyên — MySQL cho phép nhiều NULL, SĐT đã liên kết vẫn không trùng).
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('customers', function (Blueprint $table) {
            $table->string('phone', 20)->nullable()->change();
        });
    }

    public function down(): void
    {
        // Chỉ thu hẹp lại khi không còn khách chưa liên kết SĐT — nếu còn,
        // giữ nullable để không làm hỏng dữ kiện khách thật.
        $hasNull = \Illuminate\Support\Facades\DB::table('customers')->whereNull('phone')->exists();
        if (!$hasNull) {
            Schema::table('customers', function (Blueprint $table) {
                $table->string('phone', 20)->nullable(false)->change();
            });
        }
    }
};
