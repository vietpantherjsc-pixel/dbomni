<?php

namespace App\Console\Commands;

use App\Models\Role;
use App\Support\PermissionTree;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

// Áp mẫu Thu ngân §6 — Đại Vương chốt 2026-11-10 (bỏ P&L khỏi mẫu Thu ngân),
// PM chốt Đường 1 (lệnh artisan idempotent) cùng ngày.
//
// Mẫu chốt (9 lá): bỏ `reports.pnl.view` + các lá báo cáo còn lại, cấp thêm
// `orders.discount` (Thu ngân hiện chưa có — khớp ca nghiệm thu S-02 "đặt
// đơn + giảm giá được"); thu-chi không cấp.
// Bổ sung 2026-11-25 (điểm D, POS hợp nhất — Đại Vương phán): + lá
// `customers.list.create` để Thu ngân tạo nhanh khách tại POS (8 → 9 lá).
// Lệ cũ giữ nguyên: lệnh CHỈ áp cho role đang đúng tập mặc định sau chuyển
// đổi; role đã ở mẫu 8 lá cũ hoặc đã tùy biến thì BỎ QUA — không có đường
// tự cộng lá vào vai đang tồn tại (vai cũ muốn có lá: gán tay hoặc tạo lại).
//
// GÁC AN TOÀN — không đè tùy biến: chỉ áp khi tập lá hiện tại của role ĐÚNG
// BẰNG tập mặc định sau chuyển đổi §5 (15 lá = kết quả permissions:migrate-tree
// trên bộ khóa gốc của Thu ngân gieo ở migration 000018). Tập lệch (đã tùy
// biến tay qua UI) -> bỏ qua + log cảnh báo, không sửa gì. Role đã ở mẫu ->
// không đổi (chạy lại idempotent). Chỉ đụng role tên "Thu ngân"; Quản lý cửa
// hàng + Pha chế KHÔNG thuộc lệnh này (mẫu §6 của 2 role đó chưa có phán riêng).
class ApplyCashierTemplate extends Command
{
    protected $signature = 'permissions:apply-cashier-template';

    protected $description = 'Áp tập quyền mẫu §6 cho chức vụ Thu ngân (idempotent, có gác không-đè-tùy-biến)';

    private const ROLE_NAME = 'Thu ngân';

    // Tập mẫu chốt §6 (9 lá — bổ sung customers.list.create 2026-11-25;
    // Đợt 1 khóa cổng quyền 2026-12-11 bổ sung 2 lá ca két POS = 11 lá).
    // Thu ngân chỉ thao tác POS + Hub: không lá R&D, không lá Admin.
    private const TEMPLATE = [
        'dashboard.view',
        'orders.list.view',
        'orders.create',
        'orders.edit',
        'orders.discount',
        'customers.list.view',
        'customers.list.create',
        'reports.overview.view',
        'reports.revenue.view',
        'finance.shifts.view',
        'finance.shifts.operate',
    ];



    public function handle(): int
    {
        // Sanity: mọi lá mẫu phải là lá cấp được trong cây (không tier_only,
        // không khóa lạ) — sai thì dừng, không ghi gì.
        $grantable = PermissionTree::grantableLeaves();
        $bad = array_values(array_diff(self::TEMPLATE, $grantable));
        if ($bad !== []) {
            $this->error('Lá mẫu không thuộc cây cấp được: ' . implode(', ', $bad) . ' — dừng, không áp.');
            return self::FAILURE;
        }

        // Lưu theo thứ tự cây cho khớp lệ migrate-tree.
        $order = array_flip($grantable);
        $template = self::TEMPLATE;
        usort($template, fn ($a, $b) => ($order[$a] ?? 9999) <=> ($order[$b] ?? 9999));

        $roles = Role::where('name', self::ROLE_NAME)->orderBy('id')->get();
        if ($roles->isEmpty()) {
            $this->warn('Không tìm thấy chức vụ "' . self::ROLE_NAME . '" — không áp gì.');
            return self::SUCCESS;
        }

        foreach ($roles as $role) {
            $before = array_values(array_unique($role->permissions ?? []));

            // Đợt 1 khóa cổng quyền (2026-12-11, vá §PD): CỘNG THÊM lá mẫu
            // còn thiếu, KHÔNG BAO GIỜ gỡ lá nào — vai mẫu nhận diện theo
            // tên chức vụ, tập lá hiện tại lệch mẫu đời trước (production:
            // Thu ngân 8 lá, QLCH 154 lá) vẫn được cấp bổ sung phần thiếu;
            // lá tùy biến tay được giữ nguyên vì chỉ cộng, không đè.
            $missing = array_values(array_diff($template, $before));
            if ($missing === []) {
                $this->line("Role #{$role->id} {$role->name}: đã đủ " . count($template) . ' lá mẫu, không đổi.');
                continue;
            }

            $after = array_values(array_unique(array_merge($before, $missing)));
            usort($after, fn ($a, $b) => ($order[$a] ?? 9999) <=> ($order[$b] ?? 9999));
            $this->info("Role #{$role->id} {$role->name}: " . count($before) . ' lá → ' . count($after) . ' lá (cộng thêm ' . count($missing) . ' lá mẫu còn thiếu, không gỡ lá nào).');
            $this->line('  Cộng thêm: ' . implode(', ', $missing));
            Log::info('permissions:apply-cashier-template', [
                'role_id' => $role->id, 'role' => $role->name,
                'before' => $before, 'added' => $missing, 'after' => $after,
            ]);
            $role->permissions = $after;
            $role->save();
        }

        $this->info('Xong. Chạy lại lệnh sẽ không đổi thêm (idempotent).');
        return self::SUCCESS;
    }
}
