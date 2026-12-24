<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Lịch làm của tôi trên Hub (Đại Vương chốt demo 21/12/2026): lưu ghi chú
// của Quản lý khi duyệt/từ chối đăng ký ca (trước đây reject() nhận note
// nhưng không lưu) để nhân viên thấy lý do "Không được xếp" ngay trên Hub.
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('shift_registrations')) {
            return;
        }
        Schema::table('shift_registrations', function (Blueprint $table) {
            if (!Schema::hasColumn('shift_registrations', 'handled_note')) {
                $table->string('handled_note', 500)->nullable();
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('shift_registrations')) {
            return;
        }
        Schema::table('shift_registrations', function (Blueprint $table) {
            if (Schema::hasColumn('shift_registrations', 'handled_note')) {
                $table->dropColumn('handled_note');
            }
        });
    }
};
