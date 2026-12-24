<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Spec delta ca két (2026-12-08) mục 2.4: vết đổi phương thức thanh
// toán tại quầy của đơn online — mỗi lần đổi 1 phần tử {from, to,
// by_name, by_type, at} trong cột JSON này; xem lại ở chi tiết đơn
// Admin. Không sinh phiếu thu/chi cho thao tác đổi.
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('orders', function (Blueprint $table) {
            $table->json('payment_method_history')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn('payment_method_history');
        });
    }
};
