<?php

namespace App\Services;

use App\Models\AnonymizationLog;
use App\Models\ConsentEvent;
use App\Models\Customer;
use App\Models\CustomerAddress;
use App\Models\CustomerCoupon;
use App\Models\CustomerSession;
use App\Models\Order;
use App\Models\PointLot;
use App\Models\PointTransaction;
use App\Models\PrivacyRequest;
use App\Models\Referral;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

// Đợt 3 mục B (NĐ13, Đ-3): engine ẩn danh hóa DÙNG CHUNG cho quét hết hạn
// 24 tháng (reason=retention) và yêu cầu xóa của khách
// (reason=delete_request). Cắt đứt định danh, giữ nguyên số liệu đơn/đối
// soát + trường hóa đơn VAT; member_code giữ làm khóa đối soát nhật ký
// (mã ngẫu nhiên, không tự nó định danh khi tên/SĐT đã xóa — spec 3.6).
// Idempotent: hồ sơ đã ẩn danh thì không chạy lại, không sinh nhật ký trùng.
class CustomerAnonymizer
{
    public const REASONS = ['retention', 'delete_request'];

    /**
     * Tương tác cuối của khách = max(đơn gần nhất mọi kênh theo
     * customer_id, phiên đăng nhập dùng gần nhất, giao dịch điểm gần
     * nhất, ngày tạo hồ sơ). Dùng chung cho lệnh quét + màn Admin
     * "Dữ kiện quá hạn" để hai nơi không lệch định nghĩa.
     */
    public static function lastInteractionAt(Customer $customer): Carbon
    {
        $candidates = [$customer->created_at];
        $candidates[] = Order::where('customer_id', $customer->id)->max('created_at');
        $candidates[] = CustomerSession::where('customer_id', $customer->id)->max('last_used_at');
        $candidates[] = PointTransaction::where('customer_id', $customer->id)->max('created_at');

        $last = null;
        foreach ($candidates as $candidate) {
            if ($candidate === null) {
                continue;
            }
            $at = $candidate instanceof Carbon ? $candidate : Carbon::parse($candidate);
            if ($last === null || $at->greaterThan($last)) {
                $last = $at;
            }
        }

        return $last ?? Carbon::now();
    }

    /** Quá hạn lưu trữ: tương tác cuối trước mốc 24 tháng (đúng mốc chưa vào). */
    public static function isOverdue(Customer $customer, ?Carbon $now = null): bool
    {
        $cutoff = ($now ?? Carbon::now())->copy()->subMonths(24);

        return static::lastInteractionAt($customer)->lessThan($cutoff);
    }

    /**
     * Ẩn danh hóa một hồ sơ trong một transaction. Trả true nếu đã chạy,
     * false nếu hồ sơ đã ẩn danh từ trước (idempotent).
     */
    public static function anonymize(
        Customer $customer,
        string $reason,
        ?PrivacyRequest $privacyRequest = null,
        ?string $sweepPeriod = null
    ): bool {
        if (!in_array($reason, self::REASONS, true)) {
            throw new InvalidArgumentException('Lý do ẩn danh không hợp lệ.');
        }

        return DB::transaction(function () use ($customer, $reason, $privacyRequest, $sweepPeriod) {
            // Khóa dòng + đọc lại bản mới nhất: hai đường (quét tháng và
            // duyệt yêu cầu xóa) chạy trùng nhau không ẩn danh hai lần.
            $locked = Customer::lockForUpdate()->find($customer->id);
            if (!$locked || $locked->anonymized_at !== null) {
                return false;
            }

            $now = Carbon::now();
            $memberCode = (string) $locked->member_code;
            $pointsRemoved = max(0, (int) $locked->points);

            // Điểm còn lại xóa cùng hồ sơ. anonymization_logs không có
            // cột số điểm (cấu trúc chốt ở migration 000128, không phá)
            // nên số điểm đã xóa ghi vào sổ điểm point_transactions
            // (type=adjust, change âm) — số điểm không phải dữ kiện
            // định danh, vẫn đối soát được tổng điểm đã hủy.
            if ($pointsRemoved > 0) {
                PointTransaction::create([
                    'customer_id' => $locked->id,
                    'change' => -$pointsRemoved,
                    'type' => 'adjust',
                    'note' => 'Xóa điểm còn lại khi ẩn danh hóa hồ sơ (NĐ13)',
                ]);
            }
            PointLot::where('customer_id', $locked->id)
                ->where('points_remaining', '>', 0)
                ->update(['points_remaining' => 0]);

            // Coupon còn hiệu lực hết giá trị theo hồ sơ (khách đã được
            // giải thích mất điểm/hạng/coupon trước khi gửi yêu cầu);
            // coupon đã dùng giữ nguyên làm vết đối soát chương trình.
            CustomerCoupon::where('customer_id', $locked->id)
                ->where('status', 'active')
                ->update(['status' => 'expired']);

            // Sổ địa chỉ (kèm tọa độ) xóa hẳn; phiên đăng nhập thu hồi +
            // xóa hẳn (token băm/IP/thiết bị không còn lý do giữ).
            CustomerAddress::where('customer_id', $locked->id)->delete();
            CustomerSession::where('customer_id', $locked->id)->delete();

            // Gỡ liên kết giới thiệu hai chiều: mã người mời trên hồ sơ
            // này, mã của khách này trên hồ sơ người được mời + trên đơn
            // (orders.referred_by), và dòng referrals cả hai phía.
            $referralCodes = array_values(array_filter([$memberCode, $locked->referral_code]));
            if ($referralCodes) {
                Customer::whereIn('referred_by', $referralCodes)
                    ->where('id', '!=', $locked->id)
                    ->update(['referred_by' => null]);
                Order::whereIn('referred_by', $referralCodes)
                    ->update(['referred_by' => null]);
            }
            Referral::where('referrer_id', $locked->id)
                ->orWhere('referred_id', $locked->id)
                ->delete();

            // Đơn cũ: làm trống định danh khách + địa chỉ giao; GIỮ
            // nguyên vat_*/need_vat_invoice và mọi số liệu tiền/kho.
            // zalo_user_id/tỉnh/xã/tọa độ giao là họ định danh/địa chỉ
            // cùng loại nên trống cùng lượt; cancelled_by dạng
            // "customer:SĐT" rút về "customer" để không sót SĐT.
            Order::where('customer_id', $locked->id)->update([
                'customer_name' => null,
                'customer_phone' => null,
                'delivery_address' => null,
                'delivery_note' => null,
                'zalo_user_id' => null,
                'province' => null,
                'ward' => null,
                'delivery_dropoff_lat' => null,
                'delivery_dropoff_lng' => null,
                'referred_by' => null,
            ]);
            Order::where('customer_id', $locked->id)
                ->where('cancelled_by', 'like', 'customer:%')
                ->update(['cancelled_by' => 'customer']);

            // Sổ vết đồng ý: ẩn danh = rút cả hai mục đích, ghi sự kiện
            // revoked/source=system làm bằng chứng (sổ không chứa tên/
            // SĐT nên giữ lại được sau ẩn danh).
            if ($locked->consent_agreed_at !== null) {
                ConsentEvent::create([
                    'customer_id' => $locked->id,
                    'purpose' => 'membership',
                    'action' => 'revoked',
                    'source' => 'system',
                    'created_at' => $now,
                ]);
            }
            if ($locked->marketing_consent_at !== null && $locked->marketing_consent_revoked_at === null) {
                ConsentEvent::create([
                    'customer_id' => $locked->id,
                    'purpose' => 'marketing',
                    'action' => 'revoked',
                    'source' => 'system',
                    'created_at' => $now,
                ]);
                $locked->marketing_consent_revoked_at = $now;
            }

            // Hồ sơ: tên thay bằng nhãn ẩn danh; SĐT cột NOT NULL + unique
            // nên thay bằng mã chỗ ANON+id (số gốc bị xóa, không khớp
            // được với bất kỳ tra cứu SĐT nào, không cần migration đổi
            // cột). Mọi định danh còn lại về null, điểm về 0, hạng gỡ,
            // cờ quá hạn/hold hết ý nghĩa sau ẩn danh.
            $locked->forceFill([
                'name' => 'Khách đã ẩn danh',
                'phone' => 'ANON' . str_pad((string) $locked->id, 10, '0', STR_PAD_LEFT),
                'email' => null,
                'email_added_at' => null,
                'birthday' => null,
                'avatar' => null,
                'zalo_id' => null,
                'zalo_oa_uid' => null,
                'oa_followed_at' => null,
                'note' => null,
                'referred_by' => null,
                'points' => 0,
                'membership_tier_id' => null,
                'tier_warning_at' => null,
                'tier_projected_id' => null,
                'tier_manual_until' => null,
                'retention_flagged_at' => null,
                'privacy_hold_at' => null,
                'privacy_hold_reason' => null,
                'privacy_hold_by_user_id' => null,
                'privacy_hold_by_employee_id' => null,
                'anonymized_at' => $now,
            ]);
            // Mật khẩu không nằm trong fillable — gán tường minh.
            $locked->password_hash = null;
            $locked->password_set_at = null;
            $locked->password_failed_attempts = 0;
            $locked->password_locked_until = null;
            $locked->password_lock_level = 0; // Đợt 4 mục A: bậc leo thang khóa
            $locked->password_lock_level_at = null;
            $locked->password_setup_until = null;
            $locked->password_setup_at = null;
            $locked->password_setup_by_user_id = null;
            $locked->password_setup_by_employee_id = null;
            $locked->save();

            AnonymizationLog::create([
                'member_code' => $memberCode,
                'customer_id' => $locked->id,
                'reason' => $reason,
                'privacy_request_id' => $privacyRequest?->id,
                'sweep_period' => $sweepPeriod,
                'executed_at' => $now,
            ]);

            // Đồng bộ object caller đang cầm (controller/command đọc
            // lại trạng thái sau ẩn danh không cần fresh()).
            $customer->forceFill($locked->getAttributes());

            return true;
        });
    }
}
