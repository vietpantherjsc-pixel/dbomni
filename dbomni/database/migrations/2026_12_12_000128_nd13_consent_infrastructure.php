<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Đợt 3 mục B — hạ tầng đồng ý NĐ13 (Đại Vương chốt Đ-1→Đ-6, 2026-12-12):
// tách mục đích B (tiếp thị) khỏi mốc A hiện có (consent_agreed_at/
// consent_source giữ nguyên ngữ nghĩa thành viên & vận hành), sổ vết
// consent_events, hàng đợi privacy_requests và nhật ký ẩn danh riêng
// anonymization_logs (không cột tên/SĐT — ràng buộc kiểm được bằng cấu
// trúc bảng). KHÔNG backfill marketing (Đ-1: khách cũ mặc định chưa
// đồng ý B), không backfill mốc A cho khách tạo tay/import.
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('customers')) {
            Schema::table('customers', function (Blueprint $table) {
                if (!Schema::hasColumn('customers', 'marketing_consent_at')) {
                    $table->timestamp('marketing_consent_at')->nullable()->after('consent_source');
                }
                if (!Schema::hasColumn('customers', 'marketing_consent_source')) {
                    $table->string('marketing_consent_source', 30)->nullable()->after('marketing_consent_at');
                }
                if (!Schema::hasColumn('customers', 'marketing_consent_revoked_at')) {
                    $table->timestamp('marketing_consent_revoked_at')->nullable()->after('marketing_consent_source');
                }
                if (!Schema::hasColumn('customers', 'retention_flagged_at')) {
                    $table->timestamp('retention_flagged_at')->nullable()->after('marketing_consent_revoked_at');
                }
                if (!Schema::hasColumn('customers', 'privacy_hold_at')) {
                    $table->timestamp('privacy_hold_at')->nullable()->after('retention_flagged_at');
                }
                if (!Schema::hasColumn('customers', 'privacy_hold_reason')) {
                    $table->string('privacy_hold_reason', 255)->nullable()->after('privacy_hold_at');
                }
                if (!Schema::hasColumn('customers', 'privacy_hold_by_user_id')) {
                    $table->foreignId('privacy_hold_by_user_id')->nullable()
                        ->constrained('users')->nullOnDelete();
                }
                if (!Schema::hasColumn('customers', 'privacy_hold_by_employee_id')) {
                    $table->foreignId('privacy_hold_by_employee_id')->nullable()
                        ->constrained('employees')->nullOnDelete();
                }
                if (!Schema::hasColumn('customers', 'anonymized_at')) {
                    $table->timestamp('anonymized_at')->nullable()->after('privacy_hold_reason');
                }
            });
        }

        if (!Schema::hasTable('consent_events')) {
            Schema::create('consent_events', function (Blueprint $table) {
                $table->id();
                $table->foreignId('customer_id')->constrained('customers')->cascadeOnDelete();
                $table->enum('purpose', ['membership', 'marketing']);
                $table->enum('action', ['granted', 'revoked']);
                // code_login giữ trong enum cho vết lịch sử (đường đăng nhập
                // mã TV đã gỡ ở mục A cùng đợt).
                $table->enum('source', [
                    'zalo_register', 'checkout', 'code_login', 'group_order',
                    'minigame', 'pos_verbal', 'admin', 'account_toggle', 'system',
                ]);
                $table->string('policy_version', 50)->nullable();
                $table->foreignId('actor_user_id')->nullable()->constrained('users')->nullOnDelete();
                $table->foreignId('actor_employee_id')->nullable()->constrained('employees')->nullOnDelete();
                $table->timestamp('created_at')->nullable();
                $table->index(['customer_id', 'purpose', 'created_at']);
            });
        }

        if (!Schema::hasTable('privacy_requests')) {
            Schema::create('privacy_requests', function (Blueprint $table) {
                $table->id();
                $table->foreignId('customer_id')->constrained('customers')->cascadeOnDelete();
                $table->enum('type', ['delete_account', 'data_export']);
                $table->enum('channel', ['mini_app', 'phone', 'in_store']);
                $table->enum('status', ['pending', 'processing', 'done', 'rejected'])->default('pending');
                $table->text('reject_reason')->nullable();
                $table->foreignId('handled_by_user_id')->nullable()->constrained('users')->nullOnDelete();
                $table->foreignId('handled_by_employee_id')->nullable()->constrained('employees')->nullOnDelete();
                $table->timestamp('requested_at');
                $table->timestamp('completed_at')->nullable();
                $table->timestamps();
                $table->index(['status', 'requested_at']);
                $table->index(['customer_id', 'requested_at']);
            });
        }

        if (!Schema::hasTable('anonymization_logs')) {
            Schema::create('anonymization_logs', function (Blueprint $table) {
                $table->id();
                // Chỉ mã TV cũ làm khóa đối soát — TUYỆT ĐỐI không cột
                // tên/SĐT/email (không lưu lại dữ kiện đã xóa).
                $table->string('member_code', 30);
                $table->foreignId('customer_id')->nullable()->constrained('customers')->nullOnDelete();
                $table->enum('reason', ['retention', 'delete_request']);
                $table->foreignId('privacy_request_id')->nullable()
                    ->constrained('privacy_requests')->nullOnDelete();
                $table->string('sweep_period', 20)->nullable();
                $table->timestamp('executed_at');
                $table->index(['customer_id', 'executed_at']);
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('anonymization_logs');
        Schema::dropIfExists('privacy_requests');
        Schema::dropIfExists('consent_events');
        if (Schema::hasTable('customers')) {
            Schema::table('customers', function (Blueprint $table) {
                // Cột mang FK phải bỏ ràng buộc trước khi bỏ cột (mẫu 000098).
                foreach (['privacy_hold_by_user_id', 'privacy_hold_by_employee_id'] as $fkCol) {
                    if (Schema::hasColumn('customers', $fkCol)) {
                        $table->dropForeign([$fkCol]);
                    }
                }
                $cols = [
                    'marketing_consent_at', 'marketing_consent_source',
                    'marketing_consent_revoked_at', 'retention_flagged_at',
                    'privacy_hold_at', 'privacy_hold_reason',
                    'privacy_hold_by_user_id', 'privacy_hold_by_employee_id',
                    'anonymized_at',
                ];
                $existing = array_values(array_filter(
                    $cols,
                    fn ($c) => Schema::hasColumn('customers', $c)
                ));
                if ($existing) {
                    $table->dropColumn($existing);
                }
            });
        }
    }
};
