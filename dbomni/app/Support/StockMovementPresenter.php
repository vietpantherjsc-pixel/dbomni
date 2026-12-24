<?php

namespace App\Support;

use App\Models\Employee;
use App\Models\StockMovement;
use App\Models\StockTransfer;
use App\Models\User;

/**
 * Spec bổ sung kiểm kho (2026-12-08) hạng mục 4: ánh xạ loại biến động kho
 * sang 6 nhóm hiển thị + suy diễn nhãn phiếu liên quan / người thực hiện.
 * Bảng ánh xạ nằm DUY NHẤT ở đây (checklist A4) — nơi khác không tự ánh xạ.
 *
 * Quy ước dấu hiển thị: change = −quantity đã lưu (nhập kho lưu số âm →
 * hiển thị +; xuất/trừ lưu số dương → hiển thị −).
 */
class StockMovementPresenter
{
    /** Nhóm hiển thị => nhãn. */
    public const GROUPS = [
        'nhap' => 'Nhập',
        'xuat' => 'Xuất',
        'chuyen_di' => 'Chuyển đi',
        'chuyen_den' => 'Chuyển đến',
        'dieu_chinh_kiem_ke' => 'Điều chỉnh kiểm kê',
        'che_bien' => 'Chế biến',
    ];

    /** reference_type đã biết => nhóm (transfer xét riêng theo phía chi nhánh). */
    private const TYPE_TO_GROUP = [
        'inbound' => 'nhap',
        'order' => 'xuat',
        'outbound' => 'xuat',
        'adjustment' => 'dieu_chinh_kiem_ke',
        // Gói bổ sung ghi nhật ký biến động (2026-12-08, spec mục 1.6): chốt
        // kiểm kê kèm cân bằng ghi loại riêng 'stocktake', hiển thị chung
        // nhóm Điều chỉnh kiểm kê với đề xuất điều chỉnh.
        'stocktake' => 'dieu_chinh_kiem_ke',
        'production' => 'che_bien',
    ];

    /** Nhóm hiển thị của 1 dòng biến động. $transfer: phiếu chuyển liên quan (khi reference_type=transfer). */
    public static function groupOf(StockMovement $m, ?StockTransfer $transfer = null): string
    {
        $type = (string) ($m->reference_type ?? '');
        if ($type === 'transfer') {
            if ($transfer) {
                if ((int) $m->branch_id === (int) $transfer->from_branch_id) return 'chuyen_di';
                if ((int) $m->branch_id === (int) $transfer->to_branch_id) return 'chuyen_den';
            }
            // Phiếu chuyển không còn/không khớp CN: lùi về dấu biến động
            // (trừ kho ở nguồn = đi, cộng kho ở đích = đến).
            return ((float) $m->quantity) > 0 ? 'chuyen_di' : 'chuyen_den';
        }
        return self::TYPE_TO_GROUP[$type] ?? 'khac';
    }

    public static function groupLabel(string $group, ?string $rawType = null): string
    {
        if ($group === 'khac') return 'Khác (' . ($rawType ?: 'trống') . ')';
        return self::GROUPS[$group] ?? $group;
    }

    /** Thay đổi theo quy ước hiển thị: cộng kho = +, trừ kho = −. */
    public static function changeOf(StockMovement $m): float
    {
        return -(float) $m->quantity;
    }

    /** Nhãn phiếu liên quan: mã phiếu nếu bản ghi có mã, không thì "#<id>"; không có liên kết → null. */
    public static function referenceLabel(StockMovement $m, $related): ?string
    {
        if (!$m->reference_id) return null;
        if ($related && !empty($related->code)) return (string) $related->code;
        return match ((string) $m->reference_type) {
            'adjustment' => 'Đề xuất điều chỉnh #' . $m->reference_id,
            'stocktake' => 'Phiếu kiểm kê #' . $m->reference_id,
            'production' => 'Phiếu chế biến #' . $m->reference_id,
            default => '#' . $m->reference_id,
        };
    }

    /**
     * Người thực hiện suy từ bản ghi liên quan (spec 4.5). Không suy được → null
     * (frontend hiện "—"). Đơn hàng → luôn null (không có tác nhân kho trực tiếp).
     */
    public static function actorName(StockMovement $m, $related): ?string
    {
        if (!$related) return null;
        return match ((string) $m->reference_type) {
            'inbound' => self::nameFromPair($related->approved_by_user_id ?? null, $related->approved_by_employee_id ?? null)
                ?? self::nameFromPair($related->created_by_user_id ?? null, $related->created_by_employee_id ?? null),
            'outbound' => self::nameFromPair($related->created_by ?? null, $related->created_by_employee_id ?? null)
                ?? self::employeeName($related->employee_id ?? null),
            'transfer' => self::nameFromPair($related->created_by_user_id ?? null, $related->created_by_employee_id ?? null)
                ?? self::userName($related->requested_by ?? null),
            'adjustment' => self::nameFromPair($related->approved_by_user_id ?? null, $related->approved_by_employee_id ?? null),
            'stocktake' => self::userName($related->user_id ?? null) ?? self::employeeName($related->employee_id ?? null),
            'production' => self::userName($related->user_id ?? null) ?? self::employeeName($related->employee_id ?? null),
            default => null,
        };
    }

    private static function nameFromPair($userId, $employeeId): ?string
    {
        return self::employeeName($employeeId) ?? self::userName($userId);
    }

    private static function userName($id): ?string
    {
        if (!$id) return null;
        $u = User::find($id);
        return $u ? (string) ($u->name ?? '') : null;
    }

    private static function employeeName($id): ?string
    {
        if (!$id) return null;
        $e = Employee::find($id);
        return $e ? (string) ($e->full_name ?? '') : null;
    }
}
