<?php

namespace App\Services;

use App\Models\ConsentEvent;
use App\Models\Customer;
use Illuminate\Support\Facades\DB;

// Đợt 3 mục B (NĐ13): điểm ghi đồng ý DÙNG CHUNG mọi đường cấp/rút —
// cập nhật cột trạng thái trên customers + 1 dòng consent_events trong
// cùng transaction (sổ vết là bằng chứng, cột là bản chụp hiện tại).
// Nguyên tắc: cấp lại khi đang hiệu lực là no-op (không sinh sự kiện
// trùng ở checkout/đăng nhập lặp); vắng cờ B không bao giờ tự thành
// rút B — rút chỉ qua hành động tường minh (công tắc tài khoản/Admin).
class ConsentRecorder
{
    /**
     * Cấp đồng ý A (thành viên & vận hành).
     * - Chưa có mốc: ghi mốc + nguồn + sự kiện.
     * - Đã có mốc: no-op, trừ khi $upgradeSource (khách pos_verbal xác
     *   nhận lần đầu trong Mini App — nâng nguồn, giữ mốc gốc, ghi sự
     *   kiện mới làm bằng chứng xác nhận).
     * Trả true nếu có ghi sự kiện.
     */
    public static function grantMembership(
        Customer $customer,
        string $source,
        ?string $policyVersion = null,
        ?int $actorUserId = null,
        ?int $actorEmployeeId = null,
        bool $upgradeSource = false
    ): bool {
        return DB::transaction(function () use ($customer, $source, $policyVersion, $actorUserId, $actorEmployeeId, $upgradeSource) {
            if (empty($customer->consent_agreed_at)) {
                $customer->consent_agreed_at = now();
                $customer->consent_source = $source;
                $customer->save();
            } elseif ($upgradeSource && $customer->consent_source !== $source) {
                $customer->consent_source = $source;
                $customer->save();
            } else {
                return false;
            }
            static::event($customer, 'membership', 'granted', $source, $policyVersion, $actorUserId, $actorEmployeeId);
            return true;
        });
    }

    /**
     * Cấp đồng ý B (tiếp thị, tùy chọn — mặc định tắt, Đ-1 không hồi tố).
     * Đang hiệu lực thì no-op; đã rút thì cấp lại (mốc mới, xóa mốc rút).
     */
    public static function grantMarketing(
        Customer $customer,
        string $source,
        ?string $policyVersion = null,
        ?int $actorUserId = null,
        ?int $actorEmployeeId = null
    ): bool {
        return DB::transaction(function () use ($customer, $source, $policyVersion, $actorUserId, $actorEmployeeId) {
            if (!empty($customer->marketing_consent_at) && empty($customer->marketing_consent_revoked_at)) {
                return false;
            }
            $customer->marketing_consent_at = now();
            $customer->marketing_consent_source = $source;
            $customer->marketing_consent_revoked_at = null;
            $customer->save();
            static::event($customer, 'marketing', 'granted', $source, $policyVersion, $actorUserId, $actorEmployeeId);
            return true;
        });
    }

    /**
     * Rút đồng ý B — hiệu lực ngay cho lần gửi kế tiếp. Đã rút rồi thì
     * no-op (không sinh sự kiện trùng khi bấm tắt lặp).
     */
    public static function revokeMarketing(
        Customer $customer,
        string $source,
        ?string $policyVersion = null,
        ?int $actorUserId = null,
        ?int $actorEmployeeId = null
    ): bool {
        return DB::transaction(function () use ($customer, $source, $policyVersion, $actorUserId, $actorEmployeeId) {
            if (!empty($customer->marketing_consent_revoked_at)) {
                return false;
            }
            $customer->marketing_consent_revoked_at = now();
            $customer->save();
            static::event($customer, 'marketing', 'revoked', $source, $policyVersion, $actorUserId, $actorEmployeeId);
            return true;
        });
    }

    private static function event(
        Customer $customer,
        string $purpose,
        string $action,
        string $source,
        ?string $policyVersion,
        ?int $actorUserId,
        ?int $actorEmployeeId
    ): void {
        ConsentEvent::create([
            'customer_id' => $customer->id,
            'purpose' => $purpose,
            'action' => $action,
            'source' => $source,
            'policy_version' => $policyVersion !== null && $policyVersion !== '' ? $policyVersion : null,
            'actor_user_id' => $actorUserId,
            'actor_employee_id' => $actorEmployeeId,
            'created_at' => now(),
        ]);
    }
}
