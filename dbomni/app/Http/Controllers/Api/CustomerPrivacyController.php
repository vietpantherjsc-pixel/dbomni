<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\PrivacyRequest;
use App\Models\Setting;
use App\Services\ConsentRecorder;
use App\Services\CustomerSessionService;
use App\Support\MarketingConsent;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

// Đợt 3 mục B (NĐ13): API quyền riêng tư phía khách (phiên token —
// khách chỉ thao tác/xem dữ kiện của CHÍNH mình, IDOR-safe: không nhận
// customer_id từ client ở bất kỳ endpoint nào).
class CustomerPrivacyController extends Controller
{
    /** Trạng thái đồng ý A/B dùng chung cho payload hồ sơ + các endpoint dưới. */
    public static function consentState(Customer $customer): array
    {
        return [
            'has_consented' => !empty($customer->consent_agreed_at),
            'consent_agreed_at' => $customer->consent_agreed_at?->toIso8601String(),
            'consent_source' => $customer->consent_source,
            'consent_confirm_pending' => $customer->consentConfirmPending(),
            'marketing_consent' => MarketingConsent::isEligible($customer),
            'marketing_consent_at' => $customer->marketing_consent_at?->toIso8601String(),
            'marketing_consent_source' => $customer->marketing_consent_source,
            'marketing_consent_revoked_at' => $customer->marketing_consent_revoked_at?->toIso8601String(),
        ];
    }

    private function sessionCustomer(Request $request): ?Customer
    {
        return CustomerSessionService::resolveFromToken($request->bearerToken());
    }

    private function unauthorized(): JsonResponse
    {
        return response()->json([
            'success' => false,
            'code' => 'unauthenticated',
            'message' => 'Bạn cần đăng nhập để thực hiện thao tác này.',
        ], 401);
    }

    /** PATCH /online/customer/consent/marketing — công tắc B trong Tài khoản. */
    public function updateMarketing(Request $request): JsonResponse
    {
        $customer = $this->sessionCustomer($request);
        if (!$customer) {
            return $this->unauthorized();
        }
        $v = $request->validate([
            'enabled' => 'required|boolean',
            'policy_version' => 'nullable|string|max:50',
        ]);
        if ($v['enabled'] && empty($customer->consent_agreed_at)) {
            return response()->json([
                'success' => false,
                'code' => 'consent_required',
                'message' => 'Bạn cần đồng ý xử lý dữ liệu cho mục đích thành viên trước khi bật nhận ưu đãi.',
            ], 422);
        }
        if ($v['enabled']) {
            ConsentRecorder::grantMarketing($customer, 'account_toggle', $v['policy_version'] ?? null);
        } else {
            ConsentRecorder::revokeMarketing($customer, 'account_toggle', $v['policy_version'] ?? null);
        }
        return response()->json(['success' => true, 'data' => static::consentState($customer->fresh())]);
    }

    /**
     * POST /online/customer/consent/confirm — khách tạo tay (pos_verbal,
     * Đ-2) xác nhận lần đầu trong Mini App: nâng nguồn A sang
     * zalo_register + sự kiện mới; B theo lựa chọn công tắc. Khách đã
     * xác nhận rồi gọi lại là idempotent (không sinh sự kiện trùng).
     */
    public function confirm(Request $request): JsonResponse
    {
        $customer = $this->sessionCustomer($request);
        if (!$customer) {
            return $this->unauthorized();
        }
        $v = $request->validate([
            'marketing_consent' => 'nullable|boolean',
            'policy_version' => 'nullable|string|max:50',
        ]);
        DB::transaction(function () use ($customer, $v) {
            ConsentRecorder::grantMembership(
                $customer,
                'zalo_register',
                $v['policy_version'] ?? null,
                null,
                null,
                true
            );
            if (!empty($v['marketing_consent'])) {
                ConsentRecorder::grantMarketing($customer, 'zalo_register', $v['policy_version'] ?? null);
            } elseif (MarketingConsent::isEligible($customer)) {
                ConsentRecorder::revokeMarketing($customer, 'zalo_register', $v['policy_version'] ?? null);
            }
        });
        return response()->json(['success' => true, 'data' => static::consentState($customer->fresh())]);
    }

    /**
     * POST /online/customer/privacy-requests — khách gửi yêu cầu xóa dữ
     * liệu / bản sao dữ liệu từ Mini App (mục 3.5). Xác nhận tiếp nhận
     * ngay kèm mã yêu cầu (Đ-5); chống trùng yêu cầu đang chờ/đang xử
     * lý cùng loại. Rút đồng ý A đi đường này (yêu cầu xóa), không có
     * trạng thái trung gian.
     */
    public function createRequest(Request $request): JsonResponse
    {
        $customer = $this->sessionCustomer($request);
        if (!$customer) {
            return $this->unauthorized();
        }
        $v = $request->validate([
            'type' => 'required|in:delete_account,data_export',
        ], [
            'type.required' => 'Bạn chọn loại yêu cầu giúp quán nhé.',
            'type.in' => 'Loại yêu cầu chưa đúng, bạn chọn lại giúp quán nhé.',
        ]);

        $result = DB::transaction(function () use ($customer, $v) {
            // Khóa dòng khách để hai lần bấm gửi trùng nhau không sinh
            // hai yêu cầu cùng loại.
            Customer::lockForUpdate()->find($customer->id);
            $pending = PrivacyRequest::where('customer_id', $customer->id)
                ->where('type', $v['type'])
                ->whereIn('status', ['pending', 'processing'])
                ->exists();
            if ($pending) {
                return null;
            }

            return PrivacyRequest::create([
                'customer_id' => $customer->id,
                'type' => $v['type'],
                'channel' => 'mini_app',
                'status' => 'pending',
                'requested_at' => now(),
            ]);
        });

        if ($result === null) {
            return response()->json([
                'success' => false,
                'code' => 'privacy_request_pending',
                'message' => 'Bạn đã có một yêu cầu quyền riêng tư đang được xử lý. Quán sẽ phản hồi trong 7 ngày làm việc nhé.',
            ], 422);
        }

        return response()->json(['success' => true, 'data' => [
            'id' => $result->id,
            'code' => $result->requestCode(),
            'type' => $result->type,
            'channel' => $result->channel,
            'status' => $result->status,
            'requested_at' => $result->requested_at?->toIso8601String(),
        ]], 201);
    }

    /**
     * GET /online/customer/privacy — "Quyền riêng tư của tôi": trạng
     * thái A/B + hồ sơ/điểm/địa chỉ/lịch sử đồng ý của chính khách.
     */
    public function privacy(Request $request): JsonResponse
    {
        $customer = $this->sessionCustomer($request);
        if (!$customer) {
            return $this->unauthorized();
        }
        $customer->load('tier');
        return response()->json(['success' => true, 'data' => [
            'consent' => static::consentState($customer),
            'profile' => [
                'id' => $customer->id,
                'name' => $customer->name,
                'phone' => $customer->phone,
                'email' => $customer->email,
                'member_code' => $customer->member_code,
                'birthday' => $customer->birthday?->toDateString(),
                'tier' => $customer->tier?->name,
                'points' => $customer->points,
                'total_spent' => (float) $customer->total_spent,
                'created_at' => $customer->created_at?->toIso8601String(),
            ],
            'addresses' => $customer->addresses()
                ->get(['id', 'label', 'province', 'ward', 'street', 'is_default', 'lat', 'lng']),
            'consent_events' => $customer->consentEvents()
                ->get(['id', 'purpose', 'action', 'source', 'policy_version', 'created_at']),
            'privacy_requests' => $customer->privacyRequests()
                ->get(['id', 'type', 'channel', 'status', 'requested_at', 'completed_at'])
                ->map(fn ($r) => [
                    'code' => $r->requestCode(),
                    'type' => $r->type,
                    'channel' => $r->channel,
                    'status' => $r->status,
                    'requested_at' => $r->requested_at?->toIso8601String(),
                    'completed_at' => $r->completed_at?->toIso8601String(),
                ]),
            // Đ-5: SLA đọc từ cấu hình, không chôn cứng.
            'privacy_sla_business_days' => max(1, (int) Setting::get('privacy_sla_business_days', 7)),
        ]]);
    }
}
