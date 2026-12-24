<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\Employee;
use App\Models\PrivacyRequest;
use App\Models\Setting;
use App\Models\User;
use App\Services\CustomerAnonymizer;
use App\Support\ApprovalActor;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

// Đợt 3 mục B (NĐ13, mục 3.5–3.6): hàng đợi "Yêu cầu quyền riêng tư" +
// màn "Dữ kiện quá hạn" phía Admin. Route gác lá customers.privacy.view
// (đọc) / customers.privacy.edit (ghi) trong nhóm quản trị +
// employee.active (cơ chế Đợt 1). Dữ kiện khách/đồng ý là toàn hệ theo
// tài khoản khách, không lọc chi nhánh (Q2). Mọi lỗi trả mã + câu tiếng
// Việt, không lộ message thô.
class PrivacyAdminController extends Controller
{
    private function error(string $code, string $message, int $status = 422): JsonResponse
    {
        return response()->json([
            'success' => false,
            'code' => $code,
            'message' => $message,
        ], $status);
    }

    private function slaBusinessDays(): int
    {
        // Đ-5: SLA để cấu hình, không chôn cứng.
        return max(1, (int) Setting::get('privacy_sla_business_days', 7));
    }

    /** Ngày làm việc đã trôi qua từ mốc yêu cầu (trừ T7/CN). */
    private function businessDaysSince(Carbon $from): int
    {
        $days = 0;
        $day = $from->copy()->startOfDay();
        $today = Carbon::now()->startOfDay();
        while ($day->lessThan($today)) {
            $day->addDay();
            if (!$day->isWeekend()) {
                $days++;
            }
        }

        return $days;
    }

    private function requestPayload(PrivacyRequest $privacyRequest, int $slaDays): array
    {
        $open = in_array($privacyRequest->status, ['pending', 'processing'], true);

        return [
            'id' => $privacyRequest->id,
            'code' => $privacyRequest->requestCode(),
            'customer_id' => $privacyRequest->customer_id,
            'type' => $privacyRequest->type,
            'channel' => $privacyRequest->channel,
            'status' => $privacyRequest->status,
            'reject_reason' => $privacyRequest->reject_reason,
            'handled_by_user_id' => $privacyRequest->handled_by_user_id,
            'handled_by_employee_id' => $privacyRequest->handled_by_employee_id,
            'requested_at' => $privacyRequest->requested_at?->toIso8601String(),
            'completed_at' => $privacyRequest->completed_at?->toIso8601String(),
            'overdue' => $open
                && $privacyRequest->requested_at !== null
                && $this->businessDaysSince($privacyRequest->requested_at) > $slaDays,
            'customer' => $privacyRequest->customer ? [
                'id' => $privacyRequest->customer->id,
                'member_code' => $privacyRequest->customer->member_code,
                'name' => $privacyRequest->customer->name,
                'phone' => $privacyRequest->customer->phone,
            ] : null,
        ];
    }

    /** GET /privacy-requests — hàng đợi, lọc status/type, cờ quá SLA. */
    public function index(Request $request): JsonResponse
    {
        $v = $request->validate([
            'status' => 'nullable|in:pending,processing,done,rejected',
            'type' => 'nullable|in:delete_account,data_export',
        ], [
            'status.in' => 'Trạng thái lọc chưa đúng.',
            'type.in' => 'Loại yêu cầu lọc chưa đúng.',
        ]);

        $slaDays = $this->slaBusinessDays();
        $requests = PrivacyRequest::with('customer:id,member_code,name,phone')
            ->when(!empty($v['status']), fn ($q) => $q->where('status', $v['status']))
            ->when(!empty($v['type']), fn ($q) => $q->where('type', $v['type']))
            ->orderByDesc('requested_at')
            ->orderByDesc('id')
            ->get()
            ->map(fn ($r) => $this->requestPayload($r, $slaDays));

        return response()->json([
            'success' => true,
            'data' => $requests,
            'sla_business_days' => $slaDays,
        ]);
    }

    /**
     * POST /privacy-requests — nhân viên tạo yêu cầu thay khách qua điện
     * thoại/tại quán sau xác minh SĐT khớp hồ sơ; ghi kênh + người tiếp
     * nhận (actor từ phiên đăng nhập, client không khai được).
     */
    public function store(Request $request): JsonResponse
    {
        $v = $request->validate([
            'phone' => 'nullable|string|max:20',
            'customer_id' => 'nullable|integer|min:1',
            'type' => 'required|in:delete_account,data_export',
            'channel' => 'required|in:phone,in_store',
        ], [
            'type.required' => 'Chọn loại yêu cầu giúp quán nhé.',
            'type.in' => 'Loại yêu cầu chưa đúng.',
            'channel.required' => 'Chọn kênh tiếp nhận (điện thoại/tại quán) nhé.',
            'channel.in' => 'Kênh tiếp nhận chưa đúng.',
        ]);

        $phone = isset($v['phone']) ? preg_replace('/\s+/', '', trim($v['phone'])) : null;
        if (empty($v['customer_id']) && ($phone === null || $phone === '')) {
            return $this->error('privacy_customer_required', 'Nhập số điện thoại của khách (đã xác minh khớp hồ sơ) để tạo yêu cầu thay khách.');
        }

        $customer = !empty($v['customer_id'])
            ? Customer::find($v['customer_id'])
            : Customer::where('phone', $phone)->first();
        if (!$customer) {
            return $this->error('privacy_customer_not_found', 'Không tìm thấy hồ sơ khách khớp thông tin đã xác minh.', 404);
        }
        if ($phone !== null && $phone !== '' && $customer->phone !== $phone) {
            return $this->error('privacy_phone_mismatch', 'Số điện thoại chưa khớp hồ sơ khách. Xác minh lại với khách trước khi tạo yêu cầu nhé.');
        }
        if ($customer->anonymized_at !== null) {
            return $this->error('privacy_customer_anonymized', 'Hồ sơ khách này đã được ẩn danh hóa, không tạo thêm yêu cầu được nữa.');
        }

        [$actorUserId, $actorEmployeeId] = ApprovalActor::ids($request->user());

        $result = DB::transaction(function () use ($customer, $v, $actorUserId, $actorEmployeeId) {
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
                'channel' => $v['channel'],
                'status' => 'pending',
                'handled_by_user_id' => $actorUserId,
                'handled_by_employee_id' => $actorEmployeeId,
                'requested_at' => now(),
            ]);
        });

        if ($result === null) {
            return $this->error('privacy_request_pending', 'Khách đã có một yêu cầu cùng loại đang được xử lý. Xử lý xong yêu cầu đó trước nhé.');
        }

        $result->load('customer:id,member_code,name,phone');

        return response()->json([
            'success' => true,
            'data' => $this->requestPayload($result, $this->slaBusinessDays()),
        ], 201);
    }

    /**
     * PATCH /privacy-requests/{id} — nhận xử lý / hoàn tất / từ chối.
     * Từ chối bắt buộc lý do; duyệt xóa (done + delete_account) chạy
     * engine ẩn danh + đóng yêu cầu trong cùng transaction; bản sao dữ
     * kiện (data_export) done chỉ đóng yêu cầu (xuất tay qua
     * data-export, Đ-6).
     */
    public function update(Request $request, int $id): JsonResponse
    {
        $v = $request->validate([
            'status' => 'required|in:processing,done,rejected',
            'reject_reason' => 'nullable|string|max:1000',
        ], [
            'status.required' => 'Chọn trạng thái xử lý nhé.',
            'status.in' => 'Trạng thái xử lý chưa đúng.',
        ]);
        if ($v['status'] === 'rejected' && trim((string) ($v['reject_reason'] ?? '')) === '') {
            return $this->error('privacy_reject_reason_required', 'Từ chối yêu cầu bắt buộc ghi lý do (chỉ khi có căn cứ giữ lại, ví dụ tranh chấp đang xử lý).');
        }

        [$actorUserId, $actorEmployeeId] = ApprovalActor::ids($request->user());

        $outcome = DB::transaction(function () use ($id, $v, $actorUserId, $actorEmployeeId) {
            $privacyRequest = PrivacyRequest::lockForUpdate()->find($id);
            if (!$privacyRequest) {
                return 'not_found';
            }
            if (in_array($privacyRequest->status, ['done', 'rejected'], true)) {
                return 'closed';
            }

            if ($v['status'] === 'done' && $privacyRequest->type === 'delete_account') {
                $customer = Customer::find($privacyRequest->customer_id);
                if ($customer) {
                    CustomerAnonymizer::anonymize($customer, 'delete_request', $privacyRequest);
                }
            }

            $privacyRequest->status = $v['status'];
            $privacyRequest->handled_by_user_id = $actorUserId;
            $privacyRequest->handled_by_employee_id = $actorEmployeeId;
            if ($v['status'] === 'rejected') {
                $privacyRequest->reject_reason = trim($v['reject_reason']);
            }
            if (in_array($v['status'], ['done', 'rejected'], true)) {
                $privacyRequest->completed_at = now();
            }
            $privacyRequest->save();

            return $privacyRequest;
        });

        if ($outcome === 'not_found') {
            return $this->error('privacy_request_not_found', 'Không tìm thấy yêu cầu quyền riêng tư này.', 404);
        }
        if ($outcome === 'closed') {
            return $this->error('privacy_request_closed', 'Yêu cầu này đã đóng (hoàn tất hoặc đã từ chối), không cập nhật thêm được nữa.');
        }

        $outcome->load('customer:id,member_code,name,phone');

        return response()->json([
            'success' => true,
            'data' => $this->requestPayload($outcome, $this->slaBusinessDays()),
        ]);
    }

    /**
     * GET /privacy/retention — danh sách quá hạn 24 tháng (kể cả chưa
     * tới kỳ quét gắn cờ) + danh sách privacy hold riêng kèm lý do/
     * ngày/người đánh dấu.
     */
    public function retention(): JsonResponse
    {
        $cutoff = Carbon::now()->subMonths(24);

        $overdue = Customer::whereNull('anonymized_at')
            ->whereNull('privacy_hold_at')
            ->where('created_at', '<', $cutoff)
            ->orderBy('id')
            ->get(['id', 'member_code', 'name', 'phone', 'retention_flagged_at', 'created_at'])
            ->map(function ($customer) use ($cutoff) {
                $lastInteraction = CustomerAnonymizer::lastInteractionAt($customer);
                if (!$lastInteraction->lessThan($cutoff)) {
                    return null;
                }

                return [
                    'id' => $customer->id,
                    'member_code' => $customer->member_code,
                    'name' => $customer->name,
                    'phone' => $customer->phone,
                    'last_interaction_at' => $lastInteraction->toIso8601String(),
                    'retention_flagged_at' => $customer->retention_flagged_at?->toIso8601String(),
                ];
            })
            ->filter()
            ->sortBy('last_interaction_at')
            ->values();

        $held = Customer::whereNull('anonymized_at')
            ->whereNotNull('privacy_hold_at')
            ->orderByDesc('privacy_hold_at')
            ->get([
                'id', 'member_code', 'name', 'phone', 'created_at',
                'privacy_hold_at', 'privacy_hold_reason',
                'privacy_hold_by_user_id', 'privacy_hold_by_employee_id',
            ])
            ->map(fn ($customer) => [
                'id' => $customer->id,
                'member_code' => $customer->member_code,
                'name' => $customer->name,
                'phone' => $customer->phone,
                'last_interaction_at' => CustomerAnonymizer::lastInteractionAt($customer)->toIso8601String(),
                'privacy_hold_at' => $customer->privacy_hold_at?->toIso8601String(),
                'privacy_hold_reason' => $customer->privacy_hold_reason,
                'privacy_hold_by_user_id' => $customer->privacy_hold_by_user_id,
                'privacy_hold_by_employee_id' => $customer->privacy_hold_by_employee_id,
                'hold_by_name' => $this->actorName(
                    $customer->privacy_hold_by_user_id,
                    $customer->privacy_hold_by_employee_id
                ),
            ]);

        return response()->json(['success' => true, 'data' => [
            'overdue' => $overdue,
            'hold' => $held,
        ]]);
    }

    private function actorName(?int $userId, ?int $employeeId): ?string
    {
        if ($userId) {
            return User::where('id', $userId)->value('name');
        }
        if ($employeeId) {
            return Employee::where('id', $employeeId)->value('full_name');
        }

        return null;
    }

    /**
     * POST /privacy/hold — đánh dấu/gỡ privacy hold kèm lý do + actor.
     * Hồ sơ hold bị lệnh quét bỏ qua và liệt kê riêng ở màn quá hạn.
     */
    public function hold(Request $request): JsonResponse
    {
        $v = $request->validate([
            'customer_id' => 'required|integer|min:1',
            'hold' => 'required|boolean',
            'reason' => 'nullable|string|max:255',
        ], [
            'customer_id.required' => 'Thiếu hồ sơ khách cần đánh dấu giữ lại.',
            'hold.required' => 'Thiếu trạng thái giữ lại.',
        ]);
        if ($v['hold'] && trim((string) ($v['reason'] ?? '')) === '') {
            return $this->error('privacy_hold_reason_required', 'Đánh dấu giữ lại (hold) bắt buộc ghi lý do (ví dụ tranh chấp/khiếu nại đang xử lý).');
        }

        $customer = Customer::find($v['customer_id']);
        if (!$customer) {
            return $this->error('privacy_customer_not_found', 'Không tìm thấy hồ sơ khách này.', 404);
        }
        if ($customer->anonymized_at !== null) {
            return $this->error('privacy_customer_anonymized', 'Hồ sơ khách này đã được ẩn danh hóa, không đánh dấu giữ lại được nữa.');
        }

        [$actorUserId, $actorEmployeeId] = ApprovalActor::ids($request->user());

        if ($v['hold']) {
            $customer->privacy_hold_at = now();
            $customer->privacy_hold_reason = trim($v['reason']);
            $customer->privacy_hold_by_user_id = $actorUserId;
            $customer->privacy_hold_by_employee_id = $actorEmployeeId;
        } else {
            $customer->privacy_hold_at = null;
            $customer->privacy_hold_reason = null;
            $customer->privacy_hold_by_user_id = null;
            $customer->privacy_hold_by_employee_id = null;
        }
        $customer->save();

        return response()->json(['success' => true, 'data' => [
            'id' => $customer->id,
            'member_code' => $customer->member_code,
            'name' => $customer->name,
            'phone' => $customer->phone,
            'privacy_hold_at' => $customer->privacy_hold_at?->toIso8601String(),
            'privacy_hold_reason' => $customer->privacy_hold_reason,
            'privacy_hold_by_user_id' => $customer->privacy_hold_by_user_id,
            'privacy_hold_by_employee_id' => $customer->privacy_hold_by_employee_id,
        ]]);
    }

    /**
     * GET /customers/{id}/data-export — bản sao đầy đủ dữ kiện của một
     * khách (hồ sơ/điểm/địa chỉ/đồng ý/coupon/đơn toàn bộ kèm món) dạng
     * JSON tải về, nhân viên gửi tay qua kênh khách chọn (Đ-6). Không
     * xuất mật khẩu băm hay token phiên.
     */
    public function dataExport(int $id): JsonResponse
    {
        $customer = Customer::with('tier')->find($id);
        if (!$customer) {
            return $this->error('privacy_customer_not_found', 'Không tìm thấy hồ sơ khách này.', 404);
        }

        $payload = [
            'exported_at' => Carbon::now()->toIso8601String(),
            'profile' => [
                'id' => $customer->id,
                'member_code' => $customer->member_code,
                'name' => $customer->name,
                'phone' => $customer->phone,
                'email' => $customer->email,
                'birthday' => $customer->birthday?->toDateString(),
                'tier' => $customer->tier?->name,
                'points' => (int) $customer->points,
                'total_spent' => (float) $customer->total_spent,
                'note' => $customer->note,
                'referred_by' => $customer->referred_by,
                'created_at' => $customer->created_at?->toIso8601String(),
                'anonymized_at' => $customer->anonymized_at?->toIso8601String(),
            ],
            'consent' => CustomerPrivacyController::consentState($customer),
            'consent_events' => $customer->consentEvents()
                ->get(['id', 'purpose', 'action', 'source', 'policy_version', 'actor_user_id', 'actor_employee_id', 'created_at']),
            'addresses' => $customer->addresses()
                ->get(['id', 'label', 'province', 'ward', 'street', 'is_default', 'lat', 'lng', 'created_at']),
            'point_transactions' => $customer->pointTransactions()
                ->get(['id', 'order_id', 'change', 'type', 'note', 'created_at']),
            'coupons' => DB::table('customer_coupons')
                ->where('customer_id', $customer->id)
                ->orderByDesc('id')
                ->get(['id', 'code', 'status', 'issued_at', 'expires_at', 'used_at', 'used_order_id', 'issue_trigger']),
            'privacy_requests' => $customer->privacyRequests()
                ->get(['id', 'type', 'channel', 'status', 'reject_reason', 'requested_at', 'completed_at'])
                ->map(fn ($r) => [
                    'code' => $r->requestCode(),
                    'type' => $r->type,
                    'channel' => $r->channel,
                    'status' => $r->status,
                    'reject_reason' => $r->reject_reason,
                    'requested_at' => $r->requested_at?->toIso8601String(),
                    'completed_at' => $r->completed_at?->toIso8601String(),
                ]),
            'orders' => $customer->orders()
                ->with('items:id,order_id,product_name,quantity,unit_price,total_price,options,note')
                ->get([
                    'id', 'code', 'branch_id', 'order_type', 'online_channel', 'status',
                    'payment_method', 'payment_status', 'customer_name', 'customer_phone',
                    'delivery_address', 'delivery_note', 'province', 'ward',
                    'subtotal_amount', 'discount_amount', 'promotion_discount',
                    'shipping_fee', 'total_amount', 'points_earned', 'points_redeemed',
                    'need_vat_invoice', 'vat_tax_code', 'vat_company_name',
                    'vat_company_address', 'vat_email', 'note',
                    'created_at', 'completed_at', 'cancelled_at',
                ]),
        ];

        return response()->json($payload)
            ->header('Content-Disposition', 'attachment; filename="ban-sao-du-lieu-' . $customer->member_code . '.json"');
    }
}
