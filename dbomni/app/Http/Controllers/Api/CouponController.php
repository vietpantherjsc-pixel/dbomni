<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\CustomerCoupon;
use App\Services\AutoIssueCouponService;
use App\Services\CustomerIdentityService;
use App\Services\PromotionService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// SPEC-02: API ví coupon + referral + tích tem (Mini App).
// Spec KM chống mã (2026-10-21) Phần B: các endpoint quyền lợi KHÔNG nhận customer_id
// trần nữa — định danh chỉ bằng SĐT + mã thành viên (Audit BM-02: bỏ hẳn nhánh zalo_id trần).
class CouponController extends Controller
{
    /** Khách đã xác thực từ request, hoặc response 401 NOT_VERIFIED. */
    private function verifiedOrFail(Request $request): Customer|JsonResponse
    {
        $customer = CustomerIdentityService::verifiedCustomer($request->all());
        if (!$customer) {
            return response()->json([
                'success' => false,
                'reason' => 'NOT_VERIFIED',
                'message' => PromotionService::reasonText('NOT_VERIFIED'),
            ], 401);
        }
        return $customer;
    }

    /**
     * GET /api/coupons/my — ví "Ưu đãi của tôi" (3 tab).
     * Định danh: phone + member_code. status: active|expiring|used
     * Coupon đang có kèm usable_now + reason (Phần C5: không thỏa điều kiện hiện tại
     * thì hiện mờ kèm lý do thay vì biến mất).
     */
    public function myCoupons(Request $request, PromotionService $promoService): JsonResponse
    {
        $customer = $this->verifiedOrFail($request);
        if ($customer instanceof JsonResponse) {
            return $customer;
        }
        // Coupon Mua 1 tặng 1 đơn đầu (chốt 22/12/2026): khách mới mở
        // ví là hệ phát đúng 1 coupon theo nguồn ưu tiên mã mời > sàn
        // > thường để dùng ngay ở đơn đầu. Fail-soft: lỗi phát không
        // chặn xem ví.
        try {
            app(AutoIssueCouponService::class)->ensureFirstOrderCoupon($customer);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('[Coupon] ensureFirstOrderCoupon failed', [
                'customer' => $customer->id, 'msg' => $e->getMessage(),
            ]);
        }
        $status = $request->query('status', 'active');
        if (!in_array($status, ['active', 'expiring', 'used'], true)) {
            $status = 'active';
        }

        $q = CustomerCoupon::with('promotion')
            ->where('customer_id', $customer->id)
            ->orderByDesc('issued_at');

        if ($status === 'active') {
            $q->where('status', 'active')->where(function ($qq) {
                $qq->whereNull('expires_at')->orWhere('expires_at', '>', now());
            });
        } elseif ($status === 'expiring') {
            // Sắp hết hạn: trong 3 ngày tới
            $q->where('status', 'active')
                ->whereNotNull('expires_at')
                ->where('expires_at', '<=', now()->addDays(3))
                ->where('expires_at', '>', now());
        } else {
            $q->where(function ($qq) {
                $qq->where('status', '!=', 'active')
                    ->orWhere('expires_at', '<=', now());
            });
        }

        $coupons = $q->get()->map(function ($c) use ($promoService, $customer) {
            // Tự động đánh dấu hết hạn
            if ($c->status === 'active' && $c->expires_at && $c->expires_at->isPast()) {
                $c->update(['status' => 'expired']);
            }
            $row = [
                'id' => $c->id,
                'code' => $c->code,
                'status' => $c->status,
                'issued_at' => $c->issued_at,
                'expires_at' => $c->expires_at,
                'used_at' => $c->used_at,
                'promotion' => $c->promotion ? [
                    'code' => $c->promotion->code,
                    'name' => $c->promotion->name,
                    'type' => $c->promotion->type,
                    'value' => $c->promotion->value,
                    'max_discount_amount' => $c->promotion->max_discount_amount,
                    'min_order_amount' => $c->promotion->min_order_amount,
                    // Chữ coupon rõ ràng (22/12/2026): mô tả/điều kiện từ
                    // cấu hình chương trình, cách tặng món, món tặng cố
                    // định, cờ chồng — Mini App render động, không ghi cứng.
                    'description' => $c->promotion->auto_config['description'] ?? null,
                    'terms' => $c->promotion->auto_config['terms'] ?? null,
                    'gift_mode' => PromotionService::isGiftLike($c->promotion)
                        ? PromotionService::giftMode($c->promotion) : null,
                    'gift_product_name' => $c->promotion->giftProduct?->name,
                    'gift_quantity' => (int) ($c->promotion->gift_quantity ?? 1),
                    'stack_with_coupon' => (bool) $c->promotion->stack_with_coupon,
                    'valid_days' => isset($c->promotion->auto_config['valid_days'])
                        ? (int) $c->promotion->auto_config['valid_days'] : null,
                ] : null,
            ];
            // Phần C5: điều kiện HIỆN TẠI (thời gian/thứ/giờ/hạng/kênh) — điều kiện cần
            // giỏ hàng (đơn tối thiểu, phạm vi món) kiểm lại ở bước validate khi chọn.
            if ($c->status === 'active' && $c->promotion) {
                $chk = $promoService->checkConditions($c->promotion, [
                    'subtotal' => (float) ($c->promotion->min_order_amount ?? 0),
                    'items' => [],
                    'customer' => $customer,
                    'channel' => 'online',
                ]);
                // items rỗng → OUT_OF_SCOPE là do chưa có giỏ, không kết luận ở ví
                if (!$chk['ok'] && $chk['reason'] === 'OUT_OF_SCOPE') {
                    $chk = ['ok' => true, 'reason' => null, 'message' => null];
                }
                $trig = $chk['ok']
                    ? $promoService->checkTrigger($c->promotion, $c, $customer)
                    : $chk;
                $row['usable_now'] = $trig['ok'];
                $row['reason'] = $trig['reason'];
                $row['reason_text'] = $trig['message'];
            }
            return $row;
        });

        return response()->json(['success' => true, 'data' => $coupons]);
    }

    /**
     * GET /api/coupons/stamps — tiến trình tích tem CP-03.
     */
    public function myStamps(Request $request, AutoIssueCouponService $service): JsonResponse
    {
        $customer = $this->verifiedOrFail($request);
        if ($customer instanceof JsonResponse) {
            return $customer;
        }

        $cfg = $service->stampConfig();
        $count = $service->stampCount($customer);

        return response()->json(['success' => true, 'data' => [
            'stamps' => $count,
            'stamps_required' => $cfg['stamps_required'],
            'remaining' => max(0, $cfg['stamps_required'] - $count),
            'max_gift_value' => $cfg['max_gift_value'],
            'merch_tiers' => $cfg['merch_tiers'],
        ]]);
    }

    /**
     * GET /api/coupons/referral — thông tin mời bạn.
     */
    public function myReferral(Request $request): JsonResponse
    {
        $customer = $this->verifiedOrFail($request);
        if ($customer instanceof JsonResponse) {
            return $customer;
        }

        // Tạo referral_code nếu chưa có — vòng lặp chống trùng cột unique
        // (vá 22/12/2026: mã sinh một lần không kiểm trùng, đụng unique là
        // 500 và màn Mời bạn hiện "Không tải được mã mời").
        if (empty($customer->referral_code)) {
            do {
                $code = strtoupper(\Illuminate\Support\Str::random(8));
            } while (Customer::where('referral_code', $code)->exists());
            $customer->referral_code = $code;
            $customer->save();
        }

        // Vá 22/12/2026 (Zalo từ chối Version 8 — không tải được mã mời):
        // bảng customers dùng cột `name`, KHÔNG có `full_name` (cột đó của
        // employees) — eager load chọn full_name ném SQLSTATE 42S22, endpoint
        // 500 mỗi khi khách đã có người được mời.
        $referrals = \App\Models\Referral::with('referred:id,name,created_at')
            ->where('referrer_id', $customer->id)
            ->orderByDesc('created_at')
            ->get();

        $completedCount = $referrals->where('status', 'completed')->count();

        // Gói Đón Bình Minh (2026-10-28): khối `promo` — thông số chương trình
        // CP-02 để trang Mời bạn RENDER ĐỘNG (chặn ghi cứng số trong Invite.jsx:
        // đổi cấu hình ở Admin là nội dung tự khớp). CP-01 còn hiệu lực → trang
        // hiện thêm dòng quà cốc 0đ đơn đầu cho bạn mới.
        $cp02 = \App\Models\Promotion::where('code', 'CP-02')->where('is_active', true)->first();
        $promo = null;
        if ($cp02) {
            $cfg02 = $cp02->auto_config ?? [];
            $cp01 = \App\Models\Promotion::where('code', 'CP-01')->where('is_active', true)->first();
            $giftActive = $cp01
                && (!$cp01->starts_at || now()->gte($cp01->starts_at))
                && (!$cp01->expires_at || now()->lte($cp01->expires_at));
            $promo = [
                // BOGO mời bạn (22/12/2026): cả bạn mới lẫn người mời
                // nhận coupon Mua 1 tặng 1 — không còn giảm %. Số hạn/
                // trần/đơn tối thiểu lấy động từ cấu hình.
                'gift_mode' => PromotionService::giftMode($cp02),
                'gift_product_name' => $cp02->giftProduct?->name,
                'gift_quantity' => (int) ($cp02->gift_quantity ?? 1),
                'min_order' => (float) ($cfg02['referral_min_order'] ?? 50000),
                'min_order_amount' => (float) $cp02->min_order_amount,
                'valid_days' => (int) ($cfg02['valid_days'] ?? 7),
                'max_per_customer' => (int) ($cfg02['max_per_customer'] ?? 1),
                'max_per_month' => (int) ($cfg02['max_per_month'] ?? 0),
                'stack_with_coupon' => (bool) $cp02->stack_with_coupon,
                'description' => $cfg02->auto_config['description'] ?? null,
                'terms' => $cfg02->auto_config['terms'] ?? null,
                'first_order_gift_active' => (bool) $giftActive,
            ];
        }

        return response()->json(['success' => true, 'data' => [
            'referral_code' => $customer->referral_code,
            'total_invited' => $referrals->count(),
            'completed' => $completedCount,
            'referrals' => $referrals->map(fn ($r) => [
                'name' => $r->referred->name ?? 'Bạn mới',
                'status' => $r->status,
                'completed_at' => $r->completed_at,
            ]),
            'promo' => $promo,
        ]]);
    }
}
