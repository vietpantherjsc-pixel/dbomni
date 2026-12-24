<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\Order;
use App\Models\Product;
use App\Models\ProductOption;
use App\Models\PriceList;
use App\Models\Promotion;
use App\Models\Setting;
use App\Models\Voucher;
use App\Models\VoucherUsage;
use App\Services\ConsentRecorder;
use App\Services\InventoryService;
use App\Services\LoyaltyService;
use App\Services\PromotionService;
use App\Support\CancelReasonCodes;
use Exception;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

class OrderController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;
    // Audit 2026-10-23 B-5/B-6: NV chỉ được thao tác/xem đơn thuộc CN phân công.
    protected function denyOrderBranch(Request $request, $branchId): ?JsonResponse
    {
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee && !in_array((int) $branchId, $this->effectiveBranchScope($actor), true)) {
            return response()->json(['success' => false, 'message' => 'Đơn hàng không thuộc chi nhánh bạn được phân công.'], 403);
        }
        return null;
    }

    // Audit 2026-10-23 KHO-06: lấy option ids ĐÚNG theo định dạng lưu của dòng món:
    // 1) cột option_ids đã lưu khi import (Sapo/Excel) — tin cậy nhất;
    // 2) options dạng map [option_id => name] (POS/online) — lấy khóa;
    // 3) options dạng list [['name' => ...]] (Sapo) KHÔNG chứa id -> [] —
    //    tuyệt đối không suy khóa 0,1,2 của list thành option id.
    protected function itemOptionIds($item): array
    {
        $stored = $item->option_ids ?? null;
        if (is_array($stored) && $stored) {
            return array_values(array_map('intval', $stored));
        }
        $opts = (array) ($item->options ?? []);
        if (!$opts || array_is_list($opts)) {
            return [];
        }
        return array_values(array_map('intval', array_keys($opts)));
    }

    protected function denyOrderById(Request $request, int $orderId): ?JsonResponse
    {
        $branchId = Order::where('id', $orderId)->value('branch_id');
        if ($branchId === null) return null; // để findOrFail ở luồng chính xử lý 404
        return $this->denyOrderBranch($request, $branchId);
    }

    /**
     * Gói 2 (2026-10-04): Danh sách hóa đơn cho trang quản trị (kiểu Sapo).
     * Filters: tab=all|paid|pending_payment|cancelled, search (mã), branch_id.
     */
    public function index(Request $request): JsonResponse
    {
        $query = Order::with(['user:id,name', 'branch:id,name', 'items.product:id,name', 'items.option:id,name', 'paymentUndoLogs',
            // POS hợp nhất B2 (2026-11-25): ô đơn + panel cần khách thành viên
            'customer:id,name,phone,member_code,points,membership_tier_id', 'customer.tier:id,name', 'promotion:id,name'])
            ->orderBy('created_at', 'desc');

        $tab = $request->query('tab', 'all');
        // Gói 49: bỏ tab "Chờ xác nhận (Zalo)" — đơn Zalo giờ xác nhận ở KDS.
        // Spec QR 2026-10-21: tab chờ thanh toán gồm cả đơn BANK qua Checkout SDK
        // (payment_status pending_payment/transfer_notified) — trước đây bị lọt lưới.
        // Audit 2026-10-21 🔴3: thêm 'confirmed' — đơn COD qua Checkout SDK chưa thu
        // tiền cũng thuộc nhóm chờ thu tiền, NV có đường thấy + xác nhận ở Admin.
        match ($tab) {
            'paid' => $query->where('payment_status', 'paid')->where('status', '!=', 'cancelled'),
            'pending_payment' => $query->whereIn('payment_status', ['pending', 'pending_payment', 'transfer_notified', 'confirmed'])->where('status', '!=', 'cancelled'),
            'cancelled' => $query->where('status', 'cancelled'),
            default => $query, // Tất cả hóa đơn
        };

        if ($request->filled('search')) {
            $search = $request->query('search');
            $query->where(function ($q) use ($search) {
                $q->where('code', 'like', "%{$search}%")
                  ->orWhere('customer_name', 'like', "%{$search}%");
            });
        }

        if ($request->filled('branch_id')) {
            $query->where('branch_id', $request->query('branch_id'));
        }

        // Audit 2026-10-23 B-5/B-6: NV chỉ xem đơn thuộc CN phân công
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $query->whereIn('branch_id', $this->effectiveBranchScope($actor));
        }

        // Gói 53: lọc theo status (hỗ trợ "pending,processing" cho badge KDS/chuông POS)
        if ($request->filled('status')) {
            $statuses = array_map('trim', explode(',', $request->query('status')));
            $query->whereIn('status', $statuses);
        }

        // Gói 60: lọc theo hãng giao và trạng thái giao (checklist #27)
        if ($request->filled('delivery_provider')) {
            $query->where('delivery_provider', $request->query('delivery_provider'));
        }
        if ($request->filled('delivery_status')) {
            $statuses = array_map('trim', explode(',', $request->query('delivery_status')));
            $query->whereIn('delivery_status', $statuses);
        }
        if ($request->boolean('delivery_failover')) {
            $query->whereNotNull('delivery_failover_from');
        }

        $orders = $query->paginate($request->query('per_page', 20));

        // Spec QR 2026-10-21: gắn số phút chờ + cờ quá hạn cho đơn đang chờ tiền
        // (ngưỡng cấu hình zalo_pay_wait_alert_minutes, mặc định 15) để Admin tô cảnh báo.
        $alertMinutes = max(1, (int) \App\Models\Setting::get('zalo_pay_wait_alert_minutes', '15'));
        $orders->getCollection()->each(function ($o) use ($alertMinutes) {
            $waiting = in_array($o->payment_status, ['pending', 'pending_payment', 'transfer_notified'], true)
                && $o->status !== 'cancelled';
            $o->setAttribute('waiting_minutes', $waiting ? (int) $o->created_at->diffInMinutes(now()) : null);
            $o->setAttribute('pay_overdue', $waiting && $o->created_at->diffInMinutes(now()) >= $alertMinutes);
            // POS hợp nhất B2: cùng cờ hoàn tác như feed KDS (đúng điều kiện
            // của endpoint undo-payment) để panel không tự suy diễn.
            $o->setAttribute('can_undo_payment', $o->online_channel === 'zalo'
                && $o->payment_status === 'paid'
                && (bool) $o->stock_deducted
                && !in_array($o->status, ['completed', 'cancelled'], true));
        });
        // Spec KDS book ship mục 5.5 + 8 C2: lý do giao thất bại + dấu đính chính ghim
        $this->attachDeliveryMeta($orders->getCollection());

        return response()->json(['success' => true, 'data' => $orders]);
    }

    /**
     * Spec KDS book ship: gắn 2 thuộc tính hiển thị từ delivery_logs cho 1 tập
     * đơn (gộp truy vấn, không N+1): delivery_failure_reason = lý do của lần
     * giao thất bại gần nhất (chế độ tay manual.failed / hãng delivery.failed)
     * và pin_corrected = đơn từng được đính chính điểm ghim tại quán.
     */
    private function attachDeliveryMeta($orders): void
    {
        $ids = $orders->pluck('id')->all();
        if (!$ids) return;
        $failed = \App\Models\DeliveryLog::whereIn('order_id', $ids)
            ->whereIn('event', ['manual.failed', 'delivery.failed'])
            ->orderBy('created_at')->get(['order_id', 'payload'])
            ->groupBy('order_id');
        $corrected = \App\Models\DeliveryLog::whereIn('order_id', $ids)
            ->where('event', 'pin.corrected')->pluck('order_id')->flip();
        $orders->each(function ($o) use ($failed, $corrected) {
            $last = ($failed[$o->id] ?? collect())->last();
            $o->setAttribute('delivery_failure_reason', $last ? ($last->payload['reason'] ?? null) : null);
            $o->setAttribute('pin_corrected', isset($corrected[$o->id]));
        });
    }

    /**
     * Tiếp nhận đơn hàng từ Zalo Mini App / POS, tính toán Voucher và trừ tồn kho tự động (BOM + FIFO).
     *
     * Gói 1 (2026-10-04):
     * - Sửa $product->price -> $product->base_price (khớp schema).
     * - Lưu đủ product_name/price/note vào order_items (bảng yêu cầu NOT NULL).
     * - Trừ kho qua InventoryService (1 nơi duy nhất, trừ TRỰC TIẾP khi bán).
     */
    public function store(Request $request, InventoryService $inventoryService, PromotionService $promotionService, LoyaltyService $loyaltyService): JsonResponse
    {
        // Chuẩn hóa IN HOA khi tra cứu voucher (backlog Spec 5, 2026-10-21): chỉ chuẩn hóa
        // phía đầu vào tra cứu (gõ thường/hoa đều trúng) — mã lưu trong DB giữ nguyên.
        if ($request->filled('voucher_code')) {
            $request->merge(['voucher_code' => strtoupper(trim((string) $request->input('voucher_code')))]);
        }
        $validated = $request->validate([
            'client_key' => 'nullable|string|max:64', // Gói 55 p11ac: idempotency key
            'branch_id' => 'required|exists:branches,id',
            'order_type' => ['nullable', \Illuminate\Validation\Rule::in(array_values(array_intersect(\App\Models\SharedCategory::activeCodes('order_types'), ['takeaway', 'delivery', 'dine_in'])))], // Spec danh mục dùng chung: validate động, giữ phạm vi POS
            'online_channel' => 'nullable|string|max:20', // Gói 57: kênh bán (pos/zalo/grabfood...)
            'table_id' => 'nullable|exists:tables,id',
            'customer_id' => 'nullable|exists:customers,id', // Gói 5: khách hàng thành viên
            'customer_name' => 'nullable|string|max:100',
            'customer_phone' => 'nullable|string|max:20',
            // Đợt 3 mục B (Đ-2): cam kết đồng ý miệng khi đơn tạo tay gắn
            // SĐT khách mới — tích mới sinh hồ sơ thành viên (pos_verbal).
            'verbal_consent' => 'nullable|boolean',
            'payment_method' => 'nullable|string',
            'voucher_code' => 'nullable|string|exists:vouchers,code',
            'promotion_id' => 'nullable|exists:promotions,id', // Gói 5: khuyến mại Sapo
            'points_redeem' => 'nullable|integer|min:0', // Loyalty 2.0: giữ validate lỏng để client cũ không lỗi — giá trị bị BỎ QUA, không trừ điểm nữa
            'discount_amount' => 'nullable|numeric|min:0',
            'discount_percent' => 'nullable|numeric|min:0|max:100',
            'save_as_hold' => 'nullable|boolean', // Gói 3b: true = lưu đơn tạm (chưa thanh toán, chưa trừ kho)
            // Spec giỏ POS gắn CN ca (2026-12-19): CN/ca của giỏ dở để máy
            // chủ đối chiếu CN đơn + ca gắn doanh thu.
            'cart_branch_id' => 'nullable|integer',
            'cart_shift_id' => 'nullable|integer',
            'note' => 'nullable|string',
            // POS hợp nhất B1 (2026-11-25): đơn giao tạo tại POS — phí giao nhập
            // tay + địa chỉ chữ + giờ hẹn lấy (cột đã có sẵn trong bảng orders)
            'shipping_fee' => 'nullable|numeric|min:0',
            'delivery_address' => 'nullable|string|max:500',
            'province' => 'nullable|string|max:100',
            'ward' => 'nullable|string|max:100',
            'delivery_note' => 'nullable|string|max:500',
            'scheduled_at' => 'nullable|date',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required|exists:products,id',
            'items.*.product_option_id' => 'nullable|exists:product_options,id',
            'items.*.option_ids' => 'nullable|array', // Gói 8a: nhiều tùy chọn từ nhóm (size/topping)
            'items.*.option_ids.*' => 'exists:product_options,id',
            'items.*.quantity' => 'required|integer|min:1',
            'items.*.unit_price' => 'nullable|numeric|min:0', // Gói 3e: giá bán tùy chỉnh từ popup
            'items.*.discount_amount' => 'nullable|numeric|min:0', // Gói 3e: giảm giá từng món
            'items.*.note' => 'nullable|string|max:255',
        ]);

        // Spec ca két POS hợp nhất (2026-12-08) mục 2.1/2.5: cổng ca ở
        // tầng API — bề mặt nhân viên (POS/Hub) chưa mở ca thì không tạo
        // đơn (kể cả đơn lưu); đường Admin không qua cổng (ĐX-A).
        if ($deny = \App\Support\ShiftGate::requireOpenShift($request, (int) $validated['branch_id'])) {
            return $deny;
        }
        // Spec giỏ POS gắn CN ca (2026-12-19): CN đơn phải khớp CN/ca của
        // giỏ dở — lệch thì từ chối, không ghi đơn (kể cả đơn lưu).
        if ($deny = \App\Support\ShiftGate::requireCartBranchMatch($request, (int) $validated['branch_id'])) {
            return $deny;
        }

        try {
            $actor = $request->user();
            // Sổ #81 (2026-11-04, họ actor/FK): orders.user_id là FK users
            // (đã nullable từ Gói 6) — NV tạo đơn POS ghi null, User giữ id.
            // Đã liệt kê toàn hàm: $userId chỉ tiêu thụ ở đúng điểm ghi đơn
            // phía dưới, không hàm con nào nhận nó.
            $userId = $actor instanceof \App\Models\Employee ? null : $actor->id;
            // Đợt 3 mục B: actor cho sự kiện pos_verbal nếu đơn sinh hồ sơ.
            [$actorUserId, $actorEmployeeId] = \App\Support\ApprovalActor::ids($actor);
            // Gói 55 p11ac: kiểm tra quyền chiết khấu — chỉ role có orders.discount mới được giảm giá
            $canDiscount = true;
            if ($actor instanceof \App\Models\Employee) {
                $role = $actor->role;
                $canDiscount = $role && $role->hasPermission('orders.discount');
            }
            if (!$canDiscount) {
                if ((float) ($validated['discount_amount'] ?? 0) > 0 || (float) ($validated['discount_percent'] ?? 0) > 0) {
                    return response()->json(['success' => false, 'code' => 'pos_no_discount_permission', 'error' => 'pos_no_discount_permission', 'message' => 'Bạn không có quyền chiết khấu.'], 403);
                }
                foreach ($validated['items'] as $it) {
                    if ((float) ($it['discount_amount'] ?? 0) > 0) {
                        return response()->json(['success' => false, 'code' => 'pos_no_item_discount_permission', 'error' => 'pos_no_item_discount_permission', 'message' => 'Bạn không có quyền giảm giá món.'], 403);
                    }
                }
            }
            // Gói 55 p11ad: NV chỉ được tạo đơn cho chi nhánh mình được phân công
            if ($actor instanceof \App\Models\Employee) {
                $allowedBranches = $this->effectiveBranchScope($actor);
                if (!in_array((int) $validated['branch_id'], $allowedBranches, true)) {
                    return response()->json(['success' => false, 'message' => 'Bạn không được phân công tại chi nhánh này.'], 403);
                }
            }
            // Gói 3b: đơn lưu tạm (held) thì CHƯA trừ kho, chỉ trừ khi bấm Thanh toán (finalize).
            $isHold = !empty($validated['save_as_hold']);
            // Gói 55 p11ac: idempotency — client_key đã tồn tại thì trả đơn cũ
            if (!empty($validated['client_key'])) {
                $existing = Order::with('items')->where('client_key', $validated['client_key'])->first();
                if ($existing) {
                    return response()->json(['success' => true, 'message' => 'Đơn đã được tạo trước đó', 'data' => $existing, 'duplicate' => true]);
                }
            }
            // Gói 55 p11ad: nhận về id các dòng nhật ký xuất kho để gắn order_id sau khi tạo đơn
            $movementIds = null;
            $order = DB::transaction(function () use ($validated, $inventoryService, $promotionService, $loyaltyService, $userId, $isHold, &$movementIds, $actorUserId, $actorEmployeeId) {
                $subtotal = 0;
                $orderItemsData = [];
                $promoItems = []; // Gói 5: dữ liệu cho PromotionService

                // 1. Tính giá món
                foreach ($validated['items'] as $item) {
                    $product = Product::findOrFail($item['product_id']);
                    $option = !empty($item['product_option_id'])
                        ? ProductOption::findOrFail($item['product_option_id'])
                        : null;

                    // Gói 55 p11ac: đối chiếu giá client với giá server (chống gian lận giá)
                    // Món price_on_demand được nhập giá tay; còn lại phải khớp giá menu.
                    // Gói 55 p11ae: cộng giá các tùy chọn NHÓM (option_ids) — POS luôn gửi
                    // topping/size qua option_ids, product_option_id luôn null.
                    // Spec delta chọn kênh POS (Đại Vương chốt 2026-12-08, mục 5.2): giá kỳ
                    // vọng = priceFor(kênh của đơn) + tùy chọn — thay luật cũ so với
                    // base_price (quyết định "chốt riêng" ở bản p11ac chính là spec này).
                    $orderChannel = $validated['online_channel'] ?? 'pos';
                    $groupOptsPrice = !empty($item['option_ids'])
                        ? (float) ProductOption::whereIn('id', $item['option_ids'])->sum('additional_price')
                        : 0;
                    $expectedPrice = (float) $product->priceFor($orderChannel) + $groupOptsPrice
                        + ($option ? (float) $option->additional_price : 0);
                    // Vá khẩn món 0đ (2026-12-08, spec mục 6): chốt chặn đường
                    // tạo đơn POS — giá hiệu lực của món theo kênh của đơn = 0
                    // (trừ món nhập-giá-tay) thì từ chối tạo đơn, đồng bộ lớp
                    // chặn ở lưới POS và ở đường tạo đơn online.
                    if (empty($product->price_on_demand) && (float) $product->priceFor($orderChannel) <= 0) {
                        throw new \App\Exceptions\ClientErrorException('order_item_no_price', 'Món ' . $product->name . ' chưa có giá cho kênh đang chọn nên chưa tạo đơn được. Bạn kiểm tra lại giá của món nhé.');
                    }
                    if (isset($item['unit_price']) && empty($product->price_on_demand)) {
                        if (abs((float) $item['unit_price'] - $expectedPrice) > 1) {
                            // Đợt 4 mục B: mã price_mismatch, câu không phơi số nội bộ (chi tiết vào log).
                            \Log::warning('price_mismatch', ['product' => $product->name, 'sent' => $item['unit_price'], 'expected' => $expectedPrice]);
                            throw new \App\Exceptions\ClientErrorException('price_mismatch', "Giá món {$product->name} vừa thay đổi. Vui lòng tải lại thực đơn và thử lại.");
                        }
                    }

                    // Gói 3e: cho phép giá bán tùy chỉnh từ popup (mặc định = giá menu + tùy chọn)
                    $unitPrice = isset($item['unit_price'])
                        ? (float) $item['unit_price']
                        : $expectedPrice;
                    $lineGross = $unitPrice * $item['quantity'];
                    // Gói 3e: giảm giá từng món (không vượt quá thành tiền dòng)
                    $itemDiscount = min((float) ($item['discount_amount'] ?? 0), $lineGross);
                    $itemTotal = $lineGross - $itemDiscount;
                    $subtotal += $itemTotal;

                    $orderItemsData[] = [
                        'product_id' => $product->id,
                        'product_option_id' => $option ? $option->id : null,
                        // Gói 8a: lưu danh sách tùy chọn nhóm đã chọn (để truy vết trừ kho)
                        // Gói 13: thống nhất format [id => name] (giữ ID) như OnlineOrderController
                        'options' => !empty($item['option_ids'])
                            ? ProductOption::whereIn('id', $item['option_ids'])->pluck('name', 'id')->toArray()
                            : null,
                        'product_name' => $product->name,
                        'price' => $product->base_price,
                        'unit_price' => $unitPrice,
                        'quantity' => $item['quantity'],
                        'subtotal' => $itemTotal,
                        'total_price' => $itemTotal,
                        'discount_amount' => $itemDiscount,
                        'note' => $item['note'] ?? null,
                        // Gói 55 p11ae: giá vốn cập nhật SAU khi trừ kho (xem bước 3 bên dưới) —
                        // lúc này $materialCosts chưa tồn tại nên để 0 tạm
                        'unit_cost' => 0,
                    ];
                    $promoItems[] = [
                        'product_id' => $product->id,
                        'category_id' => $product->category_id,
                        'quantity' => $item['quantity'],
                        'line_total' => $itemTotal,
                        'unit_price' => $unitPrice,
                        // BOGO tặng chính món (22/12/2026): size/tùy chọn dòng mua.
                        'product_option_id' => $option ? $option->id : null,
                        'option_ids' => array_map('intval', (array) ($item['option_ids'] ?? [])),
                        'options' => !empty($item['option_ids'])
                            ? ProductOption::whereIn('id', $item['option_ids'])->pluck('name', 'id')->toArray()
                            : null,
                    ];
                }

                // Spec delta chọn kênh POS (2026-12-08, mục 7): kênh ĐỐI TÁC
                // (PriceList.category = 'partner') KHÔNG áp KM tự động của quán —
                // promotion_id/voucher_code gửi kèm bị bỏ qua im lặng (không trừ,
                // không tiêu coupon, không báo lỗi); giảm giá của app do nhân viên
                // nhập chiết khấu tay. Xác định bằng dữ kiện phân loại bảng giá,
                // không ghim cứng danh sách mã kênh.
                $isPartnerChannel = PriceList::categoryOf(Product::resolveChannelCode($orderChannel)) === 'partner';

                // 2. Tính toán chiết khấu Voucher (nếu có) — tính riêng, chưa cộng vào tổng
                // (quyết định cộng dồn hay lấy max ở bước 2d theo cờ TỪNG chương trình)
                $voucherDiscount = 0;
                $discountAmount = 0;
                $appliedVoucher = null;

                if (!empty($validated['voucher_code']) && !$isPartnerChannel) {
                    $voucher = Voucher::where('code', $validated['voucher_code'])
                        ->where('is_active', true)
                        ->lockForUpdate()
                        ->first();

                    if (!$voucher) {
                        throw new \App\Exceptions\ClientErrorException('voucher_invalid', 'Mã khuyến mãi không hợp lệ hoặc đã bị khóa.');
                    }

                    if ($voucher->usage_limit && $voucher->used_count >= $voucher->usage_limit) {
                        throw new \App\Exceptions\ClientErrorException('voucher_usage_exhausted', 'Mã khuyến mãi đã hết lượt sử dụng.');
                    }

                    if ($voucher->expires_at && now()->isAfter($voucher->expires_at)) {
                        throw new \App\Exceptions\ClientErrorException('voucher_expired', 'Mã khuyến mãi đã hết hạn.');
                    }

                    // Gói 55 p11ac: kiểm tra thời gian bắt đầu hiệu lực
                    if ($voucher->starts_at && now()->isBefore($voucher->starts_at)) {
                        throw new \App\Exceptions\ClientErrorException('voucher_not_started', 'Mã khuyến mãi chưa đến thời gian áp dụng.');
                    }

                    if ($subtotal < $voucher->min_order_amount) {
                        throw new \App\Exceptions\ClientErrorException('voucher_min_order', "Đơn hàng tối thiểu phải đạt " . number_format($voucher->min_order_amount) . "đ để áp dụng voucher này.");
                    }

                    // Gói 55 p11af (P0-12): giới hạn số lần mỗi khách được dùng voucher
                    // (chống share mã tràn lan — mỗi KH chỉ được hưởng N lần)
                    $voucherCustomerId = $validated['customer_id'] ?? null;
                    if ($voucher->per_customer_limit && $voucherCustomerId) {
                        $usedTimes = VoucherUsage::where('voucher_id', $voucher->id)
                            ->where('customer_id', $voucherCustomerId)
                            ->lockForUpdate()
                            ->count();
                        if ($usedTimes >= $voucher->per_customer_limit) {
                            throw new \App\Exceptions\ClientErrorException('voucher_customer_limit', 'Khách hàng này đã dùng hết lượt của mã khuyến mãi.');
                        }
                    }

                    if ($voucher->type === 'fixed') {
                        $voucherDiscount = $voucher->value;
                    } elseif ($voucher->type === 'percent') {
                        $voucherDiscount = ($subtotal * $voucher->value) / 100;
                        if ($voucher->max_discount_amount && $voucherDiscount > $voucher->max_discount_amount) {
                            $voucherDiscount = $voucher->max_discount_amount;
                        }
                    }

                    $voucherDiscount = min($voucherDiscount, $subtotal);
                    $appliedVoucher = $voucher;
                    // Lưu ý: used_count chỉ tăng ở bước 2d khi voucher thực sự được áp dụng
                    // (chế độ không cộng dồn mà voucher thua loại khác thì không tốn lượt)
                }

                // 2b. Chiết khấu thủ công từ POS (Gói 3): tính riêng, chưa cộng vào tổng.
                $manualDiscount = 0;
                if (!empty($validated['discount_percent'])) {
                    $manualDiscount += ($subtotal * $validated['discount_percent']) / 100;
                }
                if (!empty($validated['discount_amount'])) {
                    $manualDiscount += $validated['discount_amount'];
                }

                // 2c. Gói 5: Khuyến mại Sapo (validate lại phía server chống giả mạo) — tính riêng.
                $promotionDiscount = 0;
                $appliedPromotion = null;
                $giftLine = null;
                if (!empty($validated['promotion_id']) && !$isPartnerChannel) {
                    $eligible = $promotionService->eligiblePromotions([
                        'subtotal' => $subtotal,
                        'items' => $promoItems,
                        'customer_id' => $validated['customer_id'] ?? null,
                        // Mục 7: kênh không phải đối tác thì PromotionService nhận kênh
                        // thật của đơn ('pos' tại quán giữ nguyên hành vi hiện hành).
                        'channel' => $orderChannel,
                    ]);
                    $found = collect($eligible)->firstWhere('id', (int) $validated['promotion_id']);
                    if (!$found) {
                        throw new \App\Exceptions\ClientErrorException('promotion_not_eligible', 'Khuyến mại không còn đủ điều kiện áp dụng.');
                    }
                    $appliedPromotion = Promotion::findOrFail($validated['promotion_id']);
                    $promotionDiscount = min((float) $found['discount'], $subtotal);
                    // Tặng món: chuẩn bị dòng 0đ (thêm vào đơn ở bước 2d;
                    // gift không phải giảm giá tiền nên không tham gia so sánh cộng dồn)
                    if (\App\Services\PromotionService::isGiftLike($appliedPromotion)) {
                        // BOGO 2 cách setup: chính món đang mua / món cố
                        // định + size mặc định (trừ kho gồm bao bì).
                        $giftCalc = $promotionService->discountFor($appliedPromotion, $subtotal, $promoItems);
                        if ($giftCalc['unsupported'] || !$giftCalc['gift_product_id']) {
                            throw new \App\Exceptions\ClientErrorException('promotion_not_eligible', \App\Services\PromotionService::reasonText($giftCalc['unsupported_reason'] ?? 'UNSUPPORTED_TYPE', $appliedPromotion));
                        }
                        $giftProduct = Product::findOrFail($giftCalc['gift_product_id']);
                        $giftLine = [
                            'product_id' => $giftProduct->id,
                            'product_option_id' => null,
                            'options' => $giftCalc['gift_options'] ?? null,
                            'product_name' => $giftProduct->name . ' (KM tặng)',
                            'price' => 0,
                            'unit_price' => 0,
                            'quantity' => $giftCalc['gift_quantity'],
                            'subtotal' => 0,
                            'total_price' => 0,
                            'discount_amount' => 0,
                            'note' => 'Quà tặng từ KM: ' . $appliedPromotion->name,
                        ];
                    }
                }

                // 2d. Mô hình cộng dồn MỚI (Đại Vương chốt 2026-10-21 ~22:45, thay
                // Spec 3 cũ): BỎ công tắc toàn cục promo_allow_stack — quyền cộng dồn
                // nằm ở TỪNG chương trình: KM stack_with_coupon + voucher
                // stack_with_promotion cùng bật mới thành 1 cặp KM + 1 coupon.
                // - CK tay KHÔNG cộng dồn: có CK tay → CK tay THAY toàn bộ kết quả
                //   KM/voucher (voucher không tốn lượt, KM không ghi nhận).
                // - Có cặp hợp lệ: so tổng cặp với từng lựa chọn đơn lẻ SAU trần —
                //   áp phần lợi nhất; cặp hòa KM đơn lẻ → KM đơn lẻ (giữ voucher).
                // - Không có cặp: chọn phần lợi nhất KM/voucher; hòa → KM thắng,
                //   voucher không bị trừ (luật hòa đã chốt ở Spec 3).
                // - Trần: tổng giảm giá không vượt promo_max_discount_pct % subtotal.
                $maxDiscountPct = (float) Setting::get('promo_max_discount_pct', 50);
                $capAmount = ($maxDiscountPct > 0 && $maxDiscountPct < 100)
                    ? $subtotal * $maxDiscountPct / 100
                    : $subtotal;
                if ($manualDiscount > 0) {
                    $discountAmount = min($manualDiscount, $capAmount);
                    $appliedVoucher = null;
                    // KM tiền bị CK tay thay thế; KM tặng món vẫn tặng qua $giftLine
                    // ở dưới (không phải giảm tiền) — nhưng không ghi nhận KM vào đơn,
                    // khớp hành vi cũ khi KM không thắng.
                    $appliedPromotion = null;
                    $promotionDiscount = 0;
                } else {
                    $pairAllowed = $appliedVoucher && $appliedPromotion
                        && $voucherDiscount > 0 && $promotionDiscount > 0
                        && (bool) $appliedPromotion->stack_with_coupon
                        && (bool) $appliedVoucher->stack_with_promotion;
                    $promoSingle = $promotionDiscount > 0 ? min($promotionDiscount, $capAmount) : 0;
                    $voucherSingle = $voucherDiscount > 0 ? min($voucherDiscount, $capAmount) : 0;
                    $pairTotal = $pairAllowed ? min($voucherDiscount + $promotionDiscount, $capAmount) : 0;
                    if ($pairAllowed && $pairTotal > $promoSingle && $pairTotal > $voucherSingle) {
                        // Cặp thắng hẳn cả hai lựa chọn đơn lẻ → áp cặp, voucher bị trừ lượt.
                        $discountAmount = $pairTotal;
                        $appliedVoucher->increment('used_count');
                    } elseif ($appliedPromotion && !\App\Services\PromotionService::isGiftLike($appliedPromotion)
                        && $promotionDiscount > 0 && $promotionDiscount >= $voucherDiscount) {
                        // KM đơn lẻ thắng (hòa → KM thắng): voucher giữ nguyên.
                        $discountAmount = $promoSingle;
                        $appliedVoucher = null;
                    } elseif ($appliedVoucher && $voucherDiscount > 0) {
                        $discountAmount = $voucherSingle;
                        $appliedVoucher->increment('used_count');
                        $appliedPromotion = null;
                        $promotionDiscount = 0;
                    } else {
                        $discountAmount = 0;
                        $appliedVoucher = null;
                        $appliedPromotion = null;
                        $promotionDiscount = 0;
                    }
                }
                if ($giftLine) {
                    $orderItemsData[] = $giftLine;
                }
                if ($maxDiscountPct > 0 && $maxDiscountPct < 100) {
                    $discountAmount = min($discountAmount, $subtotal * $maxDiscountPct / 100);
                }
                $discountAmount = min($discountAmount, $subtotal);

                // 2d. Khách hàng của đơn (gắn điểm/hạng)
                // Loyalty 2.0 (2026-10-21): trừ điểm trực tiếp vào đơn POS ĐÃ GỠ
                // (spec mục 4.2) — điểm chỉ đổi coupon ở Cửa hàng điểm trên Mini
                // App. Client cũ còn gửi points_redeem → bỏ qua im lặng.
                $customer = null;
                $pointsUsed = 0;
                $pointsDiscount = 0;
                if (!empty($validated['customer_id'])) {
                    $customer = Customer::findOrFail($validated['customer_id']);
                } elseif (!empty($validated['customer_phone'])) {
                    // Đợt 3 mục B (Đ-2): đơn tạo tay gắn SĐT — hồ sơ đã có
                    // thì gắn đơn vào hồ sơ đó; SĐT mới chỉ sinh hồ sơ khi
                    // nhân viên tích cam kết đồng ý miệng (pos_verbal + actor,
                    // B tắt). Không tích: đơn chỉ mang tên/SĐT mức đơn,
                    // không hồ sơ, không tích điểm (customer_id để trống).
                    $customer = Customer::where('phone', $validated['customer_phone'])->first();
                    if (!$customer && !empty($validated['verbal_consent'])) {
                        $tier = \App\Models\MembershipTier::where('is_default', true)->first()
                            ?? \App\Models\MembershipTier::orderBy('sort_order')->first();
                        $customer = Customer::create([
                            'member_code' => $this->generateMemberCode(),
                            'name' => $validated['customer_name'] ?? 'Khách lẻ',
                            'phone' => $validated['customer_phone'],
                            'membership_tier_id' => $tier?->id,
                        ]);
                        ConsentRecorder::grantMembership($customer, 'pos_verbal', null, $actorUserId, $actorEmployeeId);
                    }
                }

                $discountAmount = min($discountAmount, $subtotal);
                // POS hợp nhất B1: phí giao nhập tay chỉ áp cho đơn giao hàng
                $isDeliveryOrder = (($validated['order_type'] ?? 'takeaway') === 'delivery');
                // POS hợp nhất (phán 21:47-21:51): phí giao nay vào đơn thành DÒNG MÓN
                // (mặt hàng is_service_fee + ghi chú 'Phí giao hàng') — dòng đã nằm trong
                // $subtotal nên KHÔNG cộng lại vào finalAmount; chỉ chốt snapshot vào
                // orders.shipping_fee để báo cáo trừ ra như thu hộ, đúng cơ chế luồng
                // online. Dòng 'Phụ thu' (cùng mặt hàng, ghi chú khác) là doanh thu
                // quán — không vào snapshot này.
                // Hợp đồng ghi (§MC): đã có dòng phí thì BỎ QUA tham số shipping_fee
                // rời — tránh cộng phí 2 lần vào tổng khách trả khi client gửi cả hai.
                $feeLineTotal = 0.0;
                if ($isDeliveryOrder) {
                    $feeProductIds = \App\Models\Product::where('is_service_fee', true)->pluck('id')->all();
                    foreach (($validated['items'] ?? []) as $it) {
                        if (in_array($it['product_id'] ?? null, $feeProductIds) && ($it['note'] ?? null) === 'Phí giao hàng') {
                            $feeLineTotal += (float) ($it['unit_price'] ?? 0) * (int) ($it['quantity'] ?? 1);
                        }
                    }
                }
                $shippingFee = ($isDeliveryOrder && $feeLineTotal <= 0) ? (float) ($validated['shipping_fee'] ?? 0) : 0;
                $finalAmount = $subtotal - $discountAmount + $shippingFee;
                $shippingSnapshot = $shippingFee + $feeLineTotal;

                // 3. Trừ kho trực tiếp khi bán (BOM + FIFO). Ném Exception nếu thiếu hàng.
                // Đơn held: bỏ qua bước này.
                $materialCosts = [];
                if (!$isHold) {
                    $deductLines = array_map(fn($i) => [
                        'product_id' => $i['product_id'],
                        'product_option_id' => $i['product_option_id'] ?? null,
                        'option_ids' => $i['option_ids'] ?? [], // Gói 8a: trừ định mức từng tùy chọn
                        'quantity' => $i['quantity'],
                    ], $validated['items']);
                    // Gói 5: món tặng từ KM cũng trừ kho
                    if ($giftLine) {
                        $deductLines[] = [
                            'product_id' => $giftLine['product_id'],
                            'product_option_id' => null,
                            'quantity' => $giftLine['quantity'],
                        ];
                    }
                    // Gói 55 p11ac: trả về giá vốn BQ từng NL để lưu vào order_items
                    // Gói 55 p11ad: $movementIds (by-ref) nhận về id các dòng log để gắn order_id sau
                    $materialCosts = $inventoryService->deductStock($validated['branch_id'], $deductLines, ['type' => 'order'], $movementIds);
                    // Gói 55 p11ae: cập nhật giá vốn cho TẤT CẢ các dòng (trước đó $materialCosts
                    // chưa tồn tại khi build $orderItemsData nên unit_cost đang = 0)
                    foreach ($orderItemsData as &$od) {
                        $od['unit_cost'] = $this->calcItemUnitCost(
                            $od['product_id'],
                            !empty($od['options']) ? array_keys((array) $od['options']) : [],
                            $materialCosts,
                            $od['product_option_id'] ?? null
                        );
                    }
                    unset($od);
                }

                // 4. Ca nhận doanh thu (Đợt 2, 2026-12-12): chỉ đơn trả
                // ngay mới gắn ca đang mở (= mốc thu tiền); đơn lưu held
                // để trống, finalize gắn tại mốc thanh toán.
                $activeShift = \App\Models\Shift::where('branch_id', $validated['branch_id'])
                    ->where('status', 'open')
                    ->latest()
                    ->first();

                // 5. Tạo hóa đơn
                $tableId = $validated['table_id'] ?? null;
                // Gói 57: snapshot phí sàn lúc tạo đơn (kênh POS mặc định không phí)
                $orderChannel = $validated['online_channel'] ?? 'pos';
                $orderPriceList = \App\Models\PriceList::whereRaw('LOWER(code) = ?', [strtolower($orderChannel)])->first();
                $orderCommissionRate = $orderPriceList ? (float) $orderPriceList->commission_rate : 0;
                $orderCommissionAmount = $orderCommissionRate > 0 ? (int) round($finalAmount * $orderCommissionRate / 100) : 0;
                $orderCode = $this->generateUniqueOrderCode(); // Rà mã 2026-10-20: order_number = mã đơn
                $order = Order::create([
                    'user_id' => $userId,
                    'branch_id' => $validated['branch_id'],
                    'order_type' => $validated['order_type'] ?? 'takeaway',
                    'online_channel' => $orderChannel,
                    'commission_rate' => $orderCommissionRate,
                    'commission_amount' => $orderCommissionAmount,
                    'table_id' => $tableId,
                    'shift_id' => (!$isHold && $activeShift) ? $activeShift->id : null,
                    'order_number' => $orderCode,
                    'code' => $orderCode,
                    'client_key' => $validated['client_key'] ?? null, // Gói 55 p11ac
                    'customer_id' => $customer ? $customer->id : null, // Gói 5
                    'customer_name' => $customer ? $customer->name : ($validated['customer_name'] ?? 'Khách lẻ'),
                    'customer_phone' => $customer ? $customer->phone : ($validated['customer_phone'] ?? null),
                    'subtotal_amount' => $subtotal,
                    'discount_amount' => $discountAmount,
                    'voucher_code' => $appliedVoucher ? $appliedVoucher->code : null,
                    'promotion_id' => $appliedPromotion ? $appliedPromotion->id : null, // Gói 5
                    'promotion_discount' => $promotionDiscount, // Gói 5
                    'points_redeemed' => $pointsUsed, // Gói 5
                    'total_amount' => $finalAmount,
                    'payment_method' => $validated['payment_method'] ?? 'cash',
                    'payment_status' => $isHold ? 'pending' : 'paid',
                    'status' => $isHold ? 'held' : 'pending',
                    'stock_deducted' => !$isHold,
                    'note' => $validated['note'] ?? null,
                    // POS hợp nhất B1: snapshot phí giao + địa chỉ + giờ hẹn
                    'shipping_fee' => $shippingSnapshot,
                    'delivery_address' => $isDeliveryOrder ? ($validated['delivery_address'] ?? null) : null,
                    'province' => $isDeliveryOrder ? ($validated['province'] ?? null) : null,
                    'ward' => $isDeliveryOrder ? ($validated['ward'] ?? null) : null,
                    'delivery_note' => $isDeliveryOrder ? ($validated['delivery_note'] ?? null) : null,
                    'scheduled_at' => $validated['scheduled_at'] ?? null,
                ]);

                // 5b. Gói 3b: đơn gắn bàn -> đánh dấu bàn có khách (cả đơn lưu và đơn đã thanh toán)
                if ($tableId) {
                    \App\Models\Table::where('id', $tableId)->update(['status' => 'occupied']);
                }
                // Gói 55 p11ad: gắn order_id cho nhật ký xuất kho vừa ghi
                if (!empty($movementIds)) {
                    \App\Models\StockMovement::whereIn('id', $movementIds)->update(['reference_id' => $order->id]);
                }

                // Gói 55 p11af (P0-12): ghi log lượt dùng voucher theo khách
                // (để đếm giới hạn per_customer_limit + truy vết khi mã bị share)
                if ($appliedVoucher && $order->customer_id) {
                    VoucherUsage::create([
                        'voucher_id' => $appliedVoucher->id,
                        'customer_id' => $order->customer_id,
                        'order_id' => $order->id,
                        'used_at' => now(),
                    ]);
                }

                // 6. Ghi nhận chi tiết từng món trong đơn
                foreach ($orderItemsData as $itemData) {
                    $order->items()->create($itemData);
                }

                // 6b. Spec dời mốc tích điểm (2026-11-13): GỠ tích điểm tại
                // tạo đơn POS — điểm chỉ cộng tại điểm chốt duy nhất
                // LoyaltyService::earnWhenSettled khi đơn paid + completed
                // (điểm gọi N1 ở updateStatus). Đơn held cũng vậy (finalize
                // không còn tích điểm).

                return $order->load('items.product');
            });

            return response()->json([
                'success' => true,
                'message' => $isHold ? 'Lưu đơn thành công' : 'Đặt hàng thành công',
                'data' => $order
            ], 201);

        } catch (Exception $e) {
            // Gói SEC2: race idempotency — 2 request cùng client_key song song, 1 request
            // qua check nhưng dính unique violation khi insert → trả về đơn đã tạo thay vì 400
            $clientKey = $validated['client_key'] ?? null;
            if ($clientKey && $e instanceof \Illuminate\Database\QueryException && ($e->errorInfo[1] ?? null) == 1062) {
                $existing = Order::with('items')->where('client_key', $clientKey)->first();
                if ($existing) {
                    return response()->json(['success' => true, 'message' => 'Đơn đã được tạo trước đó', 'data' => $existing, 'duplicate' => true]);
                }
            }
            // Gói SEC2: không lộ message SQL thô ra client (lộ cấu trúc DB)
            // Bảng câu báo 2026-12-02: phần còn lại qua clientErrorMessage()
            // (sàng message nội bộ, giữ nguyên câu nghiệp vụ + QueryException).
            $message = $this->clientErrorMessage($e);
            $errCode = $e instanceof \App\Exceptions\ClientErrorException ? $e->errorCode : null;
            // Spec P4-A1: BTP thiếu → trả cấu trúc để POS gợi ý tạo phiếu chế biến
            $btp = $e->btpShortage ?? null;
            return response()->json([
                'success' => false,
                'message' => $btp
                    ? "Bán thành phẩm \"{$btp['material_name']}\" không đủ (cần {$btp['needed']}{$btp['unit']}, còn {$btp['available']}{$btp['unit']})."
                    : $message,
                'btp_shortage' => $btp,
                'code' => $errCode,
                'error' => $errCode,
            ], $btp ? 422 : 400);
        }
    }

    /**
     * Cập nhật tiến độ pha chế / trạng thái đơn hàng (KDS Workflow).
     *
     * Gói 1: BỎ trừ kho tại đây — kho đã trừ trực tiếp khi tạo đơn (store),
     * trừ thêm lần nữa sẽ bị double-deduction.
     */
    public function updateStatus(Request $request, string $id)
    {
        $request->validate([
            'status' => 'required|in:pending,processing,ready,completed'
        ]);

        // Tìm đơn theo code hoặc id kèm theo danh sách món (items)
        $order = Order::with('items')->where('code', $id)->orWhere('id', $id)->firstOrFail();
        if ($deny = $this->denyOrderBranch($request, $order->branch_id)) return $deny;

        // Spec ca két POS hợp nhất mục 2.7.2: xử lý ĐƠN ONLINE (chuyển
        // trạng thái pha chế/hoàn thành) ở bề mặt nhân viên bắt buộc mở
        // ca. Đơn POS đã có ở Màn pha chế KHÔNG qua cổng này (mục 2.2).
        $isOnlineOrder = $order->online_channel === 'zalo';
        if ($isOnlineOrder && ($deny = \App\Support\ShiftGate::requireOpenShift($request, (int) $order->branch_id))) {
            return $deny;
        }

        // Gói 55 p11ac: state machine — chặn chuyển đổi không hợp lệ
        // - 'cancelled' phải đi qua cancel() (hoàn kho/điểm), không cho set trực tiếp
        // - 'held' là trạng thái đặc biệt, không set qua updateStatus
        $allowed = [
            'pending' => ['processing'],
            'processing' => ['ready'],
            'ready' => ['completed'],
            // Audit 2026-10-21 🔴3: đơn COD cũ đang kẹt ở 'confirmed' (notify bản trước)
            // phải có đường đi tiếp vào pha chế như đơn thường.
            'confirmed' => ['processing'],
            'held' => [], // đơn lưu: chỉ finalize hoặc cancel
            'completed' => [],
            'cancelled' => [],
        ];
        $from = $order->status;
        $to = $request->status;
        if (!in_array($to, $allowed[$from] ?? [])) {
            return response()->json([
                'success' => false,
                'message' => "Không thể chuyển từ '{$from}' sang '{$to}'.",
            ], 422);
        }

        $order->status = $to;
        // Gói 56 (2026-10-14): ghi mốc bếp bấm "Sẵn sàng" để tính thời gian pha chế TB
        if ($request->status === 'ready' && !$order->ready_at) {
            $order->ready_at = now();
        }
        // Gói 12a: ghi mốc hoàn thành để Mini App giới hạn tra cứu 24h
        if ($request->status === 'completed' && !$order->completed_at) {
            $order->completed_at = now();
        }
        $order->save();

        // Đợt 2 (2026-12-12): đổi trạng thái KHÔNG dời ca nữa — lời gọi
        // này chỉ còn gắn bù cho đơn online ĐÃ thu tiền mà ca còn trống
        // (thu hộ CIA/Admin xác nhận khi chưa mở ca). Đơn chưa thu tiền
        // không đóng đinh ca sớm; attachAtPayment tự bỏ qua nếu đã có ca.
        if ($isOnlineOrder && $order->payment_status === 'paid') {
            \App\Support\ShiftGate::attachAtPayment($order);
        }

        // Spec KDS book ship mục 1 (2026-11-06): KHÔNG còn tự tạo đơn hãng khi
        // xác nhận đơn — điểm đặt ship đã dời về KDS lúc đơn làm xong (ready).

        // Gói 3c: đơn hoàn thành -> giải phóng bàn nếu không còn đơn hoạt động nào khác
        if ($request->status === 'completed') {
            // Spec dời mốc tích điểm (2026-11-13, điểm gọi N1): trạng thái
            // completed đã LƯU ở trên mới gọi điểm chốt duy nhất — điểm
            // cộng tại đây cho đơn online mang về · POS · đơn nhóm (đơn
            // nhóm là đơn thường, hoàn thành qua funnel này) khi đơn đã
            // paid; chưa paid → no-op êm, earn chờ điểm gọi N3 khi NV xác
            // nhận thanh toán.
            app(LoyaltyService::class)->earnWhenSettled($order);
            $this->releaseTableIfFree($order);
            // Gói Checkout SDK (spec §2.5): đơn COD online hoàn tất tại
            // quầy/KDS (đường updateStatus chung) → báo 'completed' về
            // Checkout SDK. Fail-soft trong service. (Đơn COD giao hàng
            // hoàn tất qua DeliveryService::completeIfDelivered.)
            if ($order->online_channel === 'zalo' && $order->pay_channel === 'COD'
                && !empty($order->pay_sdk_order_id)) {
                app(\App\Services\ZaloPaymentService::class)->updateOrderStatus($order, 'completed');
            }
        }

        return response()->json([
            'success' => true,
            'message' => 'Cập nhật trạng thái thành công',
            'data' => $order
        ]);
    }

    /**
     * Hủy đơn hàng và tự động hoàn trả nguyên vật liệu vào kho.
     */
    public function cancel(Request $request, int $id, InventoryService $inventoryService, LoyaltyService $loyaltyService): JsonResponse
    {
        // N-2 (360 đợt 2): nguyên nhân hủy theo danh mục chuẩn 6 mã —
        // cột text 'reason' chỉ còn là ghi chú tự do (bắt buộc khi mã other).
        $validated = $request->validate([
            'reason' => 'nullable|string|max:255|required_if:reason_code,other',
            'reason_code' => ['required', Rule::in(CancelReasonCodes::ALL)],
            'restock' => 'boolean', // true: có hoàn kho, false: hủy không hoàn
        ]);

        if ($deny = $this->denyOrderById($request, $id)) return $deny;

        // Spec ca két mục 2.1 + 2.7.4 ĐX-B: hủy đơn ĐÃ THU TIỀN (có hoàn
        // tiền khỏi két) ở bề mặt nhân viên bắt buộc mở ca; hủy đơn chưa
        // thu tiền không qua cổng (không động két).
        $gateOrder = Order::where('id', $id)->first(['branch_id', 'payment_status']);
        if ($gateOrder && $gateOrder->payment_status === 'paid'
            && ($deny = \App\Support\ShiftGate::requireOpenShift($request, (int) $gateOrder->branch_id))) {
            return $deny;
        }
        $shouldRestock = $validated['restock'] ?? true;
        $reason = $validated['reason'] ?? CancelReasonCodes::label($validated['reason_code']);

        // Gói 55 p11ag: xác định người hủy để truy vết (user=admin, employee=NV)
        $actor = $request->user();
        $cancelledBy = $actor instanceof \App\Models\Employee
            ? ($actor->full_name ?: ('NV#' . $actor->id))
            : ($actor->name ?? ('Admin#' . $actor->id));
        $cancelledByType = $actor instanceof \App\Models\Employee ? 'employee' : 'user';

        try {
            $order = DB::transaction(function () use ($id, $reason, $validated, $shouldRestock, $inventoryService, $loyaltyService, $cancelledBy, $cancelledByType) {
                return $this->performCancel($id, $reason, $shouldRestock, $inventoryService, $loyaltyService, $cancelledBy, $cancelledByType, $validated['reason_code']);
            });

            // Gói Checkout SDK (spec §2.5): đây là đường hủy đơn PHÍA NV
            // dùng chung (Admin/Hub) — hệ thống không có điểm "từ chối"
            // riêng cho đơn online nên nối tại đây: đơn BANK bị hủy →
            // 'failed'; đơn COD bị hủy → 'cancelled'. Chỉ áp cho đơn
            // online có mã SDK; fail-soft trong service, không chặn hủy.
            // Vá khẩn 21/12/2026: suy mã từ kết cục thật — đã báo thành
            // công rồi hủy/hoàn tiền → 0, chưa từng thành công → −1.
            app(\App\Services\ZaloPaymentService::class)->reportFinalOutcome($order);

            return response()->json([
                'success' => true,
                'message' => 'Hủy đơn hàng thành công' . ($shouldRestock ? ' và đã hoàn trả nguyên vật liệu vào kho.' : '.'),
                'data' => $order,
            ], 200);

        } catch (Exception $e) {
            return $this->clientErrorResponse($e, 400);
        }
    }

    /**
     * Gói 33: lõi HỦY đơn dùng chung cho cancel đơn lẻ và bulk cancel.
     * KHÔNG tự mở transaction — caller bọc ngoài.
     */
    private function performCancel(int $id, string $reason, bool $shouldRestock, InventoryService $inventoryService, LoyaltyService $loyaltyService, ?string $cancelledBy = null, ?string $cancelledByType = null, ?string $reasonCode = null): Order
    {
        $order = Order::with('items')->lockForUpdate()->findOrFail($id);

        if ($order->status === 'cancelled') {
            throw new \App\Exceptions\ClientErrorException('order_already_cancelled', 'Đơn hàng này đã được hủy trước đó.');
        }

        // Gói 55 p11ae: earn điểm chỉ chạy với đơn đã paid → chụp lại trạng thái trước khi
        // đổi sang cancelled/refunded để revokeEarn biết có cần trừ lại total_spent không.
        $wasPaid = $order->payment_status === 'paid';

        // Phí ship THU HỘ (Phương án B) — số tiền phải hoàn khách khi hủy đơn
        // ĐÃ THU TIỀN (vá 2026-11-04): hủy TRƯỚC khi giao cho shipper → hoàn
        // cả phí ship; đơn ĐÃ giao shipper → hoàn TRỪ phí ship. Tín hiệu
        // dispatched dùng sẵn của hệ thống: đã có đơn hãng (delivery_order_id)
        // và trạng thái giao đã qua mốc tài xế lấy hàng — cùng mốc
        // cancelDeliveryOrder() bên dưới không còn hủy được phía hãng (chỉ
        // hủy khi searching/driver_assigned). Hoàn tiền tại quán làm tay nên
        // số này ghi vào note của đơn + trả kèm response để NV đối chiếu.
        $refundDue = null;
        $shippingKept = 0.0;
        if ($wasPaid) {
            $dispatched = !empty($order->delivery_order_id)
                && !in_array($order->delivery_status, [
                    \App\Services\Delivery\DeliveryService::ST_SEARCHING,
                    \App\Services\Delivery\DeliveryService::ST_ASSIGNED,
                    \App\Services\Delivery\DeliveryService::ST_CANCELLED,
                    \App\Services\Delivery\DeliveryService::ST_FAILED,
                    null, '',
                ], true);
            $shippingKept = $dispatched ? (float) $order->shipping_fee : 0.0;
            $refundDue = max(0, (float) $order->total_amount - $shippingKept);
        }

        // Hoàn trả nguyên vật liệu theo BOM nếu restock = true
        // Gói 3b: đơn held chưa từng trừ kho (stock_deducted=false) thì không có gì để hoàn.
        if ($shouldRestock && $order->stock_deducted) {
            // Gói 13: hoàn cả topping/size (option_ids từ options [id => name])
            // Gói SEC2: truyền order id để hoàn đúng lô đã trừ
            $inventoryService->restock(
                $order->branch_id ?? 1,
                $order->items->map(fn($item) => [
                    'product_id' => $item->product_id,
                    'product_option_id' => $item->product_option_id,
                    'option_ids' => $this->itemOptionIds($item),
                    'quantity' => $item->quantity,
                ])->toArray(),
                $order->id
            );
        }

        $order->status = 'cancelled';
        $order->payment_status = 'refunded';
        $order->cancel_reason = $reason;
        // N-2 (360 đợt 2): mã nguyên nhân chuẩn (NULL = dữ kiện cũ / gộp đơn).
        $order->cancel_reason_code = $reasonCode;
        $order->cancelled_at = now();
        // Gói 55 p11ag: truy vết người hủy đơn (chống gian lận hủy đơn bỏ túi)
        $order->cancelled_by = $cancelledBy;
        $order->cancelled_by_type = $cancelledByType;
        if ($refundDue !== null) {
            $order->note = trim(($order->note ? $order->note . ' | ' : '')
                . 'Hoàn khách khi hủy: ' . number_format($refundDue, 0) . 'đ'
                . ($shippingKept > 0 ? ' (đã trừ phí ship ' . number_format($shippingKept, 0) . 'đ — đơn đã giao shipper)' : ''));
        }
        $order->save();

        // Gói 5: hoàn điểm đã đổi khi hủy đơn
        $loyaltyService->refundRedeem($order);

        // Gói 13: thu hồi điểm đã TÍCH khi hủy đơn (chống gian lận)
        // Gói 55 p11ae: truyền $wasPaid — đơn held hủy khi chưa paid thì earn chưa chạy,
        // không được trừ total_spent.
        $loyaltyService->revokeEarn($order, $wasPaid);

        // Vá lỗ hổng thu hồi coupon (Đại Vương chốt 2026-10-28): coupon do CHÍNH
        // đơn này sinh ra qua trigger CP-01/CP-02/CP-03 (ghi source_order_id) mà
        // còn active → thu hồi (revoked); coupon đã dùng rồi giữ nguyên. Bản ghi
        // Referral GIỮ completed, không reset — hủy thì mất thưởng, chặn vòng
        // hủy → đặt lại để nhận thưởng tiếp.
        \App\Models\CustomerCoupon::where('source_order_id', $order->id)
            ->where('status', 'active')
            ->update(['status' => 'revoked']);

        // Điểm lệch với đường hủy online (bổ sung cùng gói vá): trả COUPON VÍ đã
        // tiêu trên đơn này về active — đường hủy online vẫn có bước này, đường
        // hủy phía quán trước đây thiếu.
        \App\Models\CustomerCoupon::where('used_order_id', $order->id)
            ->where('status', 'used')
            ->update(['status' => 'active', 'used_at' => null, 'used_order_id' => null]);

        // Gói 55 p11ac: hoàn lượt dùng voucher khi hủy đơn
        if (!empty($order->voucher_code)) {
            \App\Models\Voucher::where('code', $order->voucher_code)
                ->where('used_count', '>', 0)
                ->decrement('used_count');
            // Gói 55 p11af (P0-12): xóa log lượt dùng để hoàn lại lượt cho khách
            VoucherUsage::where('order_id', $order->id)->delete();
        }

        // Gói 3b: nếu là đơn lưu gắn bàn -> trả bàn về trống khi không còn đơn lưu nào khác
        $this->releaseTableIfFree($order);

        // Gói 60: hủy đơn hãng tương ứng nếu tài xế chưa lấy hàng (checklist #10).
        // Trạng thái hai phía khớp nhau; phí hủy (nếu hãng tính) ghi nhận vào đơn.
        $this->cancelDeliveryOrder($order, $reason);

        // Số hoàn chỉ để serialize vào response (thuộc tính tạm, không lưu DB;
        // đặt SAU mọi save() trong hàm này nên không bị ghi xuống bảng).
        if ($refundDue !== null) {
            $order->setAttribute('refund_due', $refundDue);
            $order->setAttribute('shipping_kept', $shippingKept);
        }

        return $order;
    }

    /**
     * Gói 60: hủy đơn phía hãng khi đơn nội bộ bị hủy.
     * Chỉ hủy khi tài xế chưa lấy hàng (searching/driver_assigned).
     */
    private function cancelDeliveryOrder(\App\Models\Order $order, string $reason): void
    {
        if (empty($order->delivery_order_id) || empty($order->delivery_provider)) return;
        $beforePickup = in_array($order->delivery_status, [
            \App\Services\Delivery\DeliveryService::ST_SEARCHING,
            \App\Services\Delivery\DeliveryService::ST_ASSIGNED,
        ], true);
        if (!$beforePickup) return;
        try {
            $service = app(\App\Services\Delivery\DeliveryService::class);
            $provider = $service->provider($order->delivery_provider);
            if (!$provider) return;
            $result = $provider->cancelOrder($order->delivery_order_id, $reason);
            \App\Models\DeliveryLog::create([
                'order_id' => $order->id, 'provider' => $order->delivery_provider,
                'provider_order_id' => $order->delivery_order_id,
                'event' => 'cancel',
                'payload' => ['success' => $result['success'], 'cancel_fee' => $result['cancel_fee'] ?? 0],
            ]);
            $order->delivery_status = \App\Services\Delivery\DeliveryService::ST_CANCELLED;
            if (!empty($result['cancel_fee'])) {
                $order->note = trim(($order->note ? $order->note . ' | ' : '') . 'Phí hủy giao hàng: ' . number_format($result['cancel_fee'], 0) . 'đ');
            }
            $order->save();
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('[Delivery] cancelDeliveryOrder failed', [
                'order' => $order->code, 'msg' => $e->getMessage(),
            ]);
        }
    }

    /**
     * Gói 33 (2026-10-09): THAO TÁC HÀNG LOẠT hóa đơn — CHỈ admin cấp cao nhất
     * (route middleware permission:orders.bulk).
     * POST /api/orders/bulk-action {ids, action: cancel|delete, reason?}
     * - cancel: tái dùng performCancel (hoàn kho nếu đã trừ, hoàn/thu hồi điểm);
     *          bỏ qua đơn đã cancelled (báo skipped).
     * - delete: XÓA VĨNH VIỄN đơn + items, KHÔNG hoàn kho (dùng cho đơn nháp/test;
     *          muốn hoàn kho thì dùng Hủy).
     */
    public function bulkAction(Request $request, InventoryService $inventoryService, LoyaltyService $loyaltyService): JsonResponse
    {
        $validated = $request->validate([
            'ids' => 'required|array|min:1|max:200',
            'ids.*' => 'integer|exists:orders,id',
            'action' => 'required|in:cancel,delete',
            // N-2 (360 đợt 2): hủy hàng loạt bắt buộc chọn mã như hủy lẻ;
            // không còn mặc định text "Hủy hàng loạt" làm lý do.
            'reason' => 'nullable|string|max:255|required_if:reason_code,other',
            'reason_code' => ['nullable', Rule::in(CancelReasonCodes::ALL), 'required_if:action,cancel'],
        ]);
        $ids = array_values(array_unique($validated['ids']));
        $action = $validated['action'];
        $reasonCode = $validated['reason_code'] ?? null;
        $reason = $validated['reason'] ?? ($reasonCode ? CancelReasonCodes::label($reasonCode) : 'Hủy hàng loạt');

        // Gói 55 p11ag: xác định người hủy để truy vết
        $actor = $request->user();
        $cancelledBy = $actor instanceof \App\Models\Employee
            ? ($actor->full_name ?: ('NV#' . $actor->id))
            : ($actor->name ?? ('Admin#' . $actor->id));
        $cancelledByType = $actor instanceof \App\Models\Employee ? 'employee' : 'user';

        try {
            $result = DB::transaction(function () use ($ids, $action, $reason, $reasonCode, $inventoryService, $loyaltyService, $cancelledBy, $cancelledByType) {
                $done = 0;
                $skipped = 0;
                foreach ($ids as $id) {
                    $order = Order::find($id);
                    if (!$order) { $skipped++; continue; }
                    if ($action === 'cancel') {
                        if ($order->status === 'cancelled') { $skipped++; continue; }
                        $this->performCancel($id, $reason, true, $inventoryService, $loyaltyService, $cancelledBy, $cancelledByType, $reasonCode);
                        $done++;
                    } else {
                        // Gói 55 p11ac: chỉ xóa đơn nháp (held) hoặc chưa thanh toán — đơn đã paid phải dùng Hủy đơn
                        // Đợt 2 (2026-12-12): đơn đã trừ kho không được xóa — xóa sẽ mất phần hoàn kho, phải dùng Hủy đơn
                        $isDraft = ($order->status === 'held' || $order->payment_status === 'pending') && !$order->stock_deducted;
                        if (!$isDraft) { $skipped++; continue; }
                        // HD-R3: xóa đơn cũng phải hoàn điểm/voucher như khi hủy
                        // (đơn held có thể đã đổi điểm/dùng voucher)
                        $loyaltyService->refundRedeem($order);
                        $loyaltyService->revokeEarn($order, $order->payment_status === 'paid');
                        if (!empty($order->voucher_code)) {
                            \App\Models\Voucher::where('code', $order->voucher_code)
                                ->where('used_count', '>', 0)
                                ->decrement('used_count');
                            VoucherUsage::where('order_id', $order->id)->delete();
                        }
                        $order->items()->delete();
                        $order->delete();
                        $done++;
                    }
                }
                return ['done' => $done, 'skipped' => $skipped];
            });

            // Vá khẩn Checkout SDK 21/12/2026: hủy hàng loạt cũng phải
            // báo kết cục về Zalo như hủy lẻ (trước đây thiếu → giao dịch
            // treo "Đang chờ kết quả"). Fail-soft từng đơn, job đối soát
            // thử lại nếu báo hụt.
            if ($action === 'cancel') {
                foreach (Order::whereIn('id', $ids)->get() as $bulkOrder) {
                    app(\App\Services\ZaloPaymentService::class)->reportFinalOutcome($bulkOrder);
                }
            }

            $msg = $action === 'cancel'
                ? "Đã hủy {$result['done']} hóa đơn" . ($result['skipped'] ? " (bỏ qua {$result['skipped']} đơn đã hủy trước đó)" : '') . '.'
                : "Đã xóa vĩnh viễn {$result['done']} hóa đơn." . ($result['skipped'] ? " (bỏ qua {$result['skipped']} đơn đã thanh toán — dùng Hủy đơn)" : '');
            return response()->json(['success' => true, 'message' => $msg, 'data' => $result]);
        } catch (Exception $e) {
            return $this->clientErrorResponse($e, 400);
        }
    }

    /**
     * Gói 3 (2026-10-04): TÁCH ĐƠN.
     * Chuyển một phần món của đơn gốc sang đơn mới.
     * Kho KHÔNG thay đổi (tổng số món giữ nguyên) — chỉ chia lại items giữa 2 đơn.
     * Chỉ cho đơn chưa hoàn thành / chưa hủy.
     */
    public function split(Request $request, int $id, InventoryService $inventoryService): JsonResponse
    {
        $validated = $request->validate([
            'items' => 'required|array|min:1',
            'items.*.order_item_id' => 'required|exists:order_items,id',
            'items.*.quantity' => 'required|integer|min:1',
            'customer_name' => 'nullable|string|max:100',
            'note' => 'nullable|string',
        ]);

        try {
            $srcBranch = Order::where('id', $id)->value('branch_id');
            if ($srcBranch !== null && ($deny = $this->denyOrderBranch($request, $srcBranch))) return $deny;
            // POS hợp nhất §7.1 (2026-11-25): chỉ tách đơn CHƯA trả — đơn đã ghi
            // nhận thanh toán (payment_status paid/confirmed, tiền đã chốt + kho
            // đã trừ) thì chặn 422, tránh tách mất món khỏi đơn đã thu tiền.
            $payStatus = Order::where('id', $id)->value('payment_status');
            if (in_array($payStatus, ['paid', 'confirmed'], true)) {
                return response()->json(['success' => false, 'code' => 'ORDER_ALREADY_PAID', 'message' => 'Đơn đã thanh toán — không tách được. Muốn tách phải hoàn tác xác nhận thanh toán trước.'], 422);
            }
            $result = DB::transaction(function () use ($id, $validated, $inventoryService) {
                $source = Order::with('items')->lockForUpdate()->findOrFail($id);

                if (in_array($source->status, ['cancelled', 'completed'])) {
                    throw new \App\Exceptions\ClientErrorException('order_split_not_allowed', 'Không thể tách đơn đã hoàn thành hoặc đã hủy.');
                }

                $moveItems = [];
                foreach ($validated['items'] as $req) {
                    $item = $source->items->firstWhere('id', $req['order_item_id']);
                    if (!$item) {
                        throw new \App\Exceptions\ClientErrorException('order_split_item_not_in_order', 'Món được chọn không thuộc đơn này. Vui lòng tải lại đơn và thử lại.');
                    }
                    if ($req['quantity'] > $item->quantity) {
                        throw new \App\Exceptions\ClientErrorException('order_split_quantity_exceeds', "Số lượng tách ({$req['quantity']}) vượt quá số lượng món ({$item->quantity}).");
                    }
                    $moveItems[] = ['item' => $item, 'quantity' => $req['quantity']];
                }

                // Tạo đơn mới (không trừ kho lại)
                $newOrderCode = $this->generateUniqueOrderCode(); // Rà mã 2026-10-20
                $newOrder = Order::create([
                    'user_id' => $source->user_id,
                    'branch_id' => $source->branch_id,
                    'order_type' => $source->order_type,
                    'table_id' => $source->table_id,
                    // Đợt 2 (2026-12-12): đơn tách chưa thu tiền — để
                    // trống ca, gắn tại mốc thanh toán phần tách; không
                    // kế thừa ca nguồn (tránh kẹt ca cũ khi thu ở ca sau).
                    'shift_id' => null,
                    'order_number' => $newOrderCode,
                    'code' => $newOrderCode,
                    'customer_name' => $validated['customer_name'] ?? $source->customer_name,
                    'customer_phone' => $source->customer_phone,
                    'status' => $source->status,
                    'payment_method' => $source->payment_method,
                    'payment_status' => 'pending',
                    'stock_deducted' => $source->stock_deducted, // Gói 3b: kế thừa trạng thái trừ kho
                    'note' => $validated['note'] ?? ('Tách từ ' . $source->code),
                ]);

                $newSubtotal = 0;
                // Gói SEC2: subtotal gốc TRƯỚC khi tách (để phân bổ CK cấp đơn theo tỷ lệ)
                $sourceSubtotalBefore = $source->items->sum(fn($i) => $i->unit_price * $i->quantity - ($i->discount_amount ?? 0));
                $sourceOrderDiscount = (float) $source->discount_amount;
                foreach ($moveItems as $mv) {
                    /** @var \App\Models\OrderItem $item */
                    $item = $mv['item'];
                    $qty = $mv['quantity'];

                    // Gói 3e: chiết khấu món tách theo tỉ lệ số lượng
                    $moveDiscount = $item->quantity > 0
                        ? round($item->discount_amount * $qty / $item->quantity)
                        : 0;
                    $moveDiscount = min($moveDiscount, $item->unit_price * $qty);
                    $lineNet = $item->unit_price * $qty - $moveDiscount;

                    $newOrder->items()->create([
                        'product_id' => $item->product_id,
                        'product_option_id' => $item->product_option_id,
                        'options' => $item->options, // Gói 13: giữ topping/size đã chọn
                        'option_ids' => $item->option_ids, // Audit 23/10 KHO-06: giữ ids đã lưu (import)
                        'product_name' => $item->product_name,
                        'price' => $item->price,
                        'unit_price' => $item->unit_price,
                        'quantity' => $qty,
                        'subtotal' => $lineNet,
                        'total_price' => $lineNet,
                        'discount_amount' => $moveDiscount,
                        'note' => $item->note,
                    ]);
                    $newSubtotal += $lineNet;

                    // Giảm số lượng ở đơn gốc (xóa dòng nếu tách hết)
                    if ($qty >= $item->quantity) {
                        $item->delete();
                    } else {
                        $item->quantity -= $qty;
                        $item->discount_amount = max(0, $item->discount_amount - $moveDiscount);
                        $item->subtotal = $item->unit_price * $item->quantity - $item->discount_amount;
                        $item->total_price = $item->unit_price * $item->quantity - $item->discount_amount;
                        $item->save();
                    }
                }

                // Audit 2026-10-23 KHO-01: chuyển phần nhật ký trừ kho tương ứng
                // các dòng đã tách sang đơn mới — hủy đơn nào hoàn đúng phần đơn đó.
                if ($source->stock_deducted) {
                    $inventoryService->reassignMovementsForSplit(
                        $source->id,
                        $newOrder->id,
                        collect($moveItems)->map(fn($mv) => [
                            'product_id' => $mv['item']->product_id,
                            'product_option_id' => $mv['item']->product_option_id,
                            'option_ids' => $this->itemOptionIds($mv['item']),
                            'quantity' => $mv['quantity'],
                        ])->toArray()
                    );
                }

                $newOrder->subtotal_amount = $newSubtotal;
                // Gói SEC2: phân bổ chiết khấu cấp đơn theo tỷ lệ món tách (thay vì set 0)
                $moveOrderDiscount = $sourceSubtotalBefore > 0
                    ? (int) round($sourceOrderDiscount * $newSubtotal / $sourceSubtotalBefore)
                    : 0;
                $moveOrderDiscount = max(0, min($moveOrderDiscount, $newSubtotal));
                $newOrder->discount_amount = $moveOrderDiscount;
                $newOrder->total_amount = $newSubtotal - $moveOrderDiscount;
                $newOrder->save();

                // Tính lại tổng đơn gốc (trừ chiết khấu từng món), giữ phần CK còn lại
                $source->refresh();
                $sourceSubtotal = $source->items->sum(fn($i) => $i->unit_price * $i->quantity - ($i->discount_amount ?? 0));
                $source->subtotal_amount = $sourceSubtotal;
                $source->discount_amount = max(0, min($sourceOrderDiscount - $moveOrderDiscount, $sourceSubtotal));
                $source->total_amount = $sourceSubtotal - $source->discount_amount;
                $source->save();

                return ['source' => $source->load('items'), 'new_order' => $newOrder->load('items')];
            });

            return response()->json(['success' => true, 'message' => 'Tách đơn thành công', 'data' => $result]);
        } catch (Exception $e) {
            return $this->clientErrorResponse($e, 400);
        }
    }

    /**
     * Gói 3 (2026-10-04): GỘP ĐƠN.
     * Gộp nhiều đơn vào đơn đích (target). Các đơn còn lại bị hủy.
     * Gói 3b: cho phép gộp đơn đang lưu (held). Xử lý kho đúng:
     * - Nếu đơn nguồn đã trừ kho nhưng đơn đích chưa (held): hoàn kho đơn nguồn trước khi gộp,
     *   để khi đơn đích thanh toán (finalize) chỉ trừ 1 lần.
     * - Các trường hợp còn lại: tổng số món không đổi nên kho giữ nguyên.
     * Đơn đã hoàn thành / đã hủy: không được gộp.
     */
    public function merge(Request $request, InventoryService $inventoryService, LoyaltyService $loyaltyService): JsonResponse
    {
        $validated = $request->validate([
            'target_order_id' => 'required|exists:orders,id',
            'order_ids' => 'required|array|min:1',
            'order_ids.*' => 'exists:orders,id',
        ]);

        if ($deny = $this->denyOrderById($request, (int) $validated['target_order_id'])) return $deny;
        try {
            $result = DB::transaction(function () use ($validated, $inventoryService, $loyaltyService) {
                $target = Order::with('items')->lockForUpdate()->findOrFail($validated['target_order_id']);

                if (in_array($target->status, ['cancelled', 'completed'])) {
                    throw new \App\Exceptions\ClientErrorException('order_merge_target_closed', 'Đơn đích đã hoàn thành hoặc đã hủy.');
                }

                $mergedCodes = [];
                // P0-3: tích lũy CK (tay/KM) từ các đơn nguồn để cộng sang đơn đích
                $transferredDiscount = 0;
                foreach ($validated['order_ids'] as $oid) {
                    if ($oid == $target->id) {
                        continue;
                    }
                    $src = Order::with('items')->lockForUpdate()->findOrFail($oid);

                    if ($src->branch_id !== $target->branch_id) {
                        throw new \App\Exceptions\ClientErrorException('order_merge_branch_mismatch', "Đơn {$src->code} khác chi nhánh, không thể gộp.");
                    }
                    if (in_array($src->status, ['cancelled', 'completed'])) {
                        throw new \App\Exceptions\ClientErrorException('order_merge_source_closed', "Đơn {$src->code} đã hoàn thành hoặc đã hủy.");
                    }

                    // Gói 3b: đơn nguồn đã trừ kho nhưng đơn đích là đơn lưu (chưa trừ)
                    // -> hoàn kho đơn nguồn để tránh trừ 2 lần khi đơn đích thanh toán.
                    // Gói 13: hoàn cả topping/size (option_ids)
                    if ($src->stock_deducted && !$target->stock_deducted) {
                        // Gói SEC2: truyền order id để hoàn đúng lô đã trừ
                        $inventoryService->restock(
                            $src->branch_id,
                            $src->items->map(fn($item) => [
                                'product_id' => $item->product_id,
                                'product_option_id' => $item->product_option_id,
                                'option_ids' => $item->options ? array_keys((array) $item->options) : [],
                                'quantity' => $item->quantity,
                            ])->toArray(),
                            $src->id
                        );
                    }
                    // Đợt 2 (2026-12-12): cả nguồn và đích đều đã trừ kho ->
                    // chuyển toàn bộ nhật ký trừ/hoàn của nguồn sang đích để
                    // số dư từng lô đi theo; hủy đích sau đó hoàn đủ cả hai
                    // phần (trước đây nhật ký ở lại dưới đơn nguồn đã hủy,
                    // phần nguồn không bao giờ quay lại kho). Không đổi tồn
                    // tại thời điểm gộp.
                    if ($src->stock_deducted && $target->stock_deducted) {
                        \App\Models\StockMovement::where('reference_type', 'order')
                            ->where('reference_id', $src->id)
                            ->update(['reference_id' => $target->id]);
                    }
                    // Gói 55 p11ac: đơn nguồn là đơn lưu (chưa trừ kho) nhưng đơn đích đã thanh toán (đã trừ)
                    // -> trừ kho cho các món từ nguồn, tránh tồn kho cao hơn thực tế
                    $needDeductSrc = !$src->stock_deducted && $target->stock_deducted;

                    // Chuyển từng món sang đơn đích.
                    // Gói 3e: chỉ gộp dòng khi cùng món + tùy chọn + đơn giá + ghi chú
                    // và KHÔNG có chiết khấu từng món (dòng có chiết khấu giữ riêng để không sai tiền).
                    // Gói 13: thêm so sánh options (topping/size đã chọn) để không gộp sai 2 dòng khác topping.
                    // Gói 55 p11ae: theo dõi id các dòng bị ảnh hưởng bởi lần gộp này
                    // (để cập nhật giá vốn — không ghi đè dòng cũ của đơn đích)
                    $affectedItemIds = [];
                    foreach ($src->items as $item) {
                        $existing = ((float) ($item->discount_amount ?? 0) === 0) ? $target->items->first(fn($i) =>
                            $i->product_id === $item->product_id
                            && $i->product_option_id === $item->product_option_id
                            && (float) $i->unit_price === (float) $item->unit_price
                            && $i->note === $item->note
                            && (float) ($i->discount_amount ?? 0) === 0
                            && json_encode((array) ($i->options ?? [])) === json_encode((array) ($item->options ?? []))
                        ) : null;
                        if ($existing) {
                            $existing->quantity += $item->quantity;
                            $existing->subtotal = $existing->unit_price * $existing->quantity;
                            $existing->total_price = $existing->unit_price * $existing->quantity;
                            $existing->save();
                            $affectedItemIds[] = $existing->id;
                        } else {
                            $newItem = $item->replicate();
                            $newItem->order_id = $target->id;
                            $newItem->save();
                            $target->items->push($newItem);
                            $affectedItemIds[] = $newItem->id;
                        }
                    }

                    $mergedCodes[] = $src->code;

                    // Gói 13: hoàn điểm đã đổi của đơn nguồn trước khi đánh cancelled
                    // (đơn nguồn bị cancelled nhưng tiền món đã gộp sang đơn đích).
                    $loyaltyService->refundRedeem($src);

                    // Gói 55 p11ac: thu hồi điểm đã TÍCH của đơn nguồn (chống tích 2 lần khi gộp)
                    // Gói 55 p11ae: chỉ trừ total_spent khi đơn nguồn đã từng paid (earn đã chạy);
                    // payment_status của $src vẫn còn nguyên tại thời điểm này.
                    $loyaltyService->revokeEarn($src, $src->payment_status === 'paid');

                    // P0-3: xử lý voucher/CK đơn nguồn khi gộp — khách không mất tiền.
                    // (a) Có voucher → hoàn lượt dùng (giống performCancel) để khách dùng lại được,
                    //     đồng thời xóa log VoucherUsage của đơn nguồn.
                    //     Không cộng CK voucher vào đơn đích (tránh vừa giữ CK vừa dùng lại voucher).
                    // (b) Không voucher → CK là tay/KM, cộng dồn sang đơn đích.
                    if (!empty($src->voucher_code)) {
                        Voucher::where('code', $src->voucher_code)
                            ->where('used_count', '>', 0)
                            ->decrement('used_count');
                        VoucherUsage::where('order_id', $src->id)->delete();
                    } else {
                        $transferredDiscount += (float) ($src->discount_amount ?? 0);
                    }

                    $src->status = 'cancelled';
                    $src->payment_status = 'refunded';
                    $src->cancel_reason = 'Gộp vào đơn ' . $target->code;
                    $src->cancelled_at = now();
                    $src->save();

                    // Gói 55 p11ac: trừ kho cho món từ đơn nguồn (held) gộp vào đơn đích (paid)
                    if ($needDeductSrc) {
                        $deductLines = $src->items->map(fn($item) => [
                            'product_id' => $item->product_id,
                            'product_option_id' => $item->product_option_id,
                            'option_ids' => $item->options ? array_keys((array) $item->options) : [],
                            'quantity' => $item->quantity,
                        ])->toArray();
                        $matCosts = $inventoryService->deductStock($target->branch_id, $deductLines, ['type' => 'order', 'id' => $target->id, 'note' => 'Gộp đơn ' . $src->code]);
                        // Gói 55 p11ae: chỉ cập nhật giá vốn cho các dòng VỪA gộp,
                        // không ghi đè unit_cost đã chốt của các dòng cũ trong đơn đích
                        foreach ($target->items()->whereIn('id', array_unique($affectedItemIds))->get() as $tItem) {
                            $tItem->update([
                                'unit_cost' => $this->calcItemUnitCost(
                                    $tItem->product_id,
                                    $tItem->options ? array_keys((array) $tItem->options) : [],
                                    $matCosts,
                                    $tItem->product_option_id
                                ),
                            ]);
                        }
                    }

                    // Gói 3b: giải phóng bàn của đơn nguồn nếu không còn đơn lưu nào khác
                    $this->releaseTableIfFree($src);
                }

                // Tính lại tổng đơn đích (trừ chiết khấu từng món)
                $target->refresh();
                $subtotal = $target->items->sum(fn($i) => $i->unit_price * $i->quantity - ($i->discount_amount ?? 0));
                $target->subtotal_amount = $subtotal;
                // P0-3: cộng CK (tay/KM) từ các đơn nguồn đã gộp — khách không mất tiền CK.
                // (CK voucher đã được hoàn lượt dùng ở trên nên không cộng vào đây.)
                $target->discount_amount = min(($target->discount_amount ?? 0) + $transferredDiscount, $subtotal);
                $target->total_amount = $subtotal - $target->discount_amount;
                $target->save();

                return [
                    'target' => $target->load('items'),
                    'merged_codes' => $mergedCodes,
                ];
            });

            return response()->json(['success' => true, 'message' => 'Gộp đơn thành công', 'data' => $result]);
        } catch (Exception $e) {
            return $this->clientErrorResponse($e, 400);
        }
    }

    /**
     * Gói 3b (2026-10-04): Danh sách đơn đang lưu (held) cho màn hình POS.
     */
    public function heldOrders(Request $request): JsonResponse
    {
        $request->validate(['branch_id' => 'required|exists:branches,id']);
        if ($deny = $this->denyOrderBranch($request, $request->branch_id)) return $deny;

        $orders = Order::with(['items.product', 'items.option', 'table'])
            ->where('branch_id', $request->branch_id)
            ->where('status', 'held')
            ->orderBy('created_at', 'asc')
            ->get();

        return response()->json(['success' => true, 'data' => $orders]);
    }

    /**
     * Gói 3b (2026-10-04): THANH TOÁN đơn đang lưu.
     * Trừ kho (BOM + FIFO) tại thời điểm thanh toán, chuyển đơn sang pending (vào KDS).
     * Ném Exception nếu thiếu hàng.
     */
    public function finalize(Request $request, int $id, InventoryService $inventoryService, LoyaltyService $loyaltyService): JsonResponse
    {
        $validated = $request->validate([
            'payment_method' => 'nullable|string',
            // Spec giỏ POS gắn CN ca (2026-12-19): CN/ca của giỏ đang nạp
            // đơn lưu, máy chủ đối chiếu với CN của đơn lưu.
            'cart_branch_id' => 'nullable|integer',
            'cart_shift_id' => 'nullable|integer',
        ]);
        if ($deny = $this->denyOrderById($request, $id)) return $deny;

        // Spec ca két POS hợp nhất mục 2.1/2.5: thanh toán đơn lưu ở bề
        // mặt nhân viên bắt buộc chi nhánh đang mở ca.
        $gateBranch = Order::where('id', $id)->value('branch_id');
        if ($gateBranch !== null && ($deny = \App\Support\ShiftGate::requireOpenShift($request, (int) $gateBranch))) {
            return $deny;
        }
        // Spec giỏ POS gắn CN ca (2026-12-19): CN đơn lưu phải khớp CN/ca
        // của giỏ đang thanh toán — lệch thì từ chối, không thanh toán.
        if ($gateBranch !== null && ($deny = \App\Support\ShiftGate::requireCartBranchMatch($request, (int) $gateBranch))) {
            return $deny;
        }

        try {
            $order = DB::transaction(function () use ($id, $validated, $inventoryService) {
                $order = Order::with('items')->lockForUpdate()->findOrFail($id);

                if ($order->status !== 'held') {
                    throw new \App\Exceptions\ClientErrorException('order_finalize_not_held', 'Chỉ thanh toán được đơn đang lưu.');
                }

                // Trừ kho tại thời điểm thanh toán (đơn held chưa từng trừ)
                // Gói 13: trừ cả topping/size (option_ids từ options [id => name])
                // Gói 55 p11ac: lưu giá vốn vào order_items
                // Gói 55 p11ad: log xuất kho kèm order_id
                $matCosts = $inventoryService->deductStock(
                    $order->branch_id,
                    $order->items->map(fn($item) => [
                        'product_id' => $item->product_id,
                        'product_option_id' => $item->product_option_id,
                        'option_ids' => $item->options ? array_keys((array) $item->options) : [],
                        'quantity' => $item->quantity,
                    ])->toArray(),
                    ['type' => 'order', 'id' => $order->id, 'note' => 'Thanh toán đơn lưu']
                );
                foreach ($order->items as $item) {
                    $item->update([
                        'unit_cost' => $this->calcItemUnitCost(
                            $item->product_id,
                            $item->options ? array_keys((array) $item->options) : [],
                            $matCosts,
                            $item->product_option_id
                        ),
                    ]);
                }

                $order->payment_method = $validated['payment_method'] ?? $order->payment_method;
                $order->payment_status = 'paid';
                $order->status = 'pending'; // vào luồng KDS như đơn thường
                $order->stock_deducted = true;
                $order->save();

                // Đợt 2 (2026-12-12): gắn ca tại mốc thanh toán đơn lưu
                // (đơn held để trống ca từ lúc tạo) — gắn 1 lần vào ca
                // đang mở, không gắn lại ở các lần xử lý sau.
                \App\Support\ShiftGate::attachAtPayment($order);

                // Spec dời mốc tích điểm (2026-11-13): GỠ tích điểm tại
                // finalize đơn lưu — điểm cộng tại điểm chốt duy nhất khi
                // đơn paid + completed (điểm gọi N1 ở updateStatus).

                // Gói 3c: KHÔNG giải phóng bàn ở đây — đơn dine_in sau thanh toán vẫn giữ bàn
                // cho đến khi hoàn thành (completed) hoặc bị hủy.

                return $order->load(['items.product', 'table']);
            });

            return response()->json([
                'success' => true,
                'message' => 'Thanh toán đơn lưu thành công',
                'data' => $order,
            ]);
        } catch (Exception $e) {
            return $this->clientErrorResponse($e, 400);
        }
    }

    /**
     * Gói 3b: Trả bàn về trạng thái trống nếu không còn đơn nào đang hoạt động trên bàn đó
     * (held / pending / processing / ready). Dùng khi hủy, gộp, thanh toán đơn lưu,
     * và khi đơn hoàn thành.
     */
    private function releaseTableIfFree(Order $order): void
    {
        if (!$order->table_id) {
            return;
        }
        $stillActive = Order::where('table_id', $order->table_id)
            ->whereIn('status', ['held', 'pending', 'processing', 'ready'])
            ->where('id', '!=', $order->id)
            ->exists();
        if (!$stillActive) {
            \App\Models\Table::where('id', $order->table_id)->update(['status' => 'empty']);
        }
    }

    /**
     * Đơn hàng đang hoạt động cho màn hình KDS (polling mỗi 3s từ frontend).
     */
    public function kdsOrders(Request $request): JsonResponse
    {
        $request->validate([
            'branch_id' => 'required|exists:branches,id',
        ]);
        if ($deny = $this->denyOrderBranch($request, $request->branch_id)) return $deny;

        $orders = Order::with(['items.product', 'items.option'])
            ->where('branch_id', $request->branch_id)
            // Audit 2026-10-21 🔴3: thêm 'confirmed' để đơn COD cũ đang kẹt hiện lên KDS
            // (đơn COD mới sau sửa notify vào thẳng 'pending' như đơn thường).
            ->whereIn('status', ['pending', 'processing', 'ready', 'confirmed'])
            ->orderBy('created_at', 'asc')
            ->get();

        // Gói 11: cờ "chờ xác nhận" cho KDS — đơn Zalo chưa thu tiền (chưa trừ kho).
        // Đơn POS đã thu tiền tại quầy nên không cần xác nhận, vào thẳng "Đang Pha Chế".
        // Spec QR 2026-10-21: nới cho đơn BANK qua Checkout SDK (pending_payment/
        // transfer_notified) + gắn cờ khách đã báo CK và chờ quá hạn để NV đối chiếu.
        $alertMinutes = max(1, (int) \App\Models\Setting::get('zalo_pay_wait_alert_minutes', '15'));
        $orders->each(function ($o) use ($alertMinutes) {
            $awaiting = $o->online_channel === 'zalo'
                && in_array($o->payment_status, ['pending', 'pending_payment', 'transfer_notified'], true)
                && !$o->stock_deducted;
            $o->setAttribute('needs_confirm', $awaiting);
            $o->setAttribute('pay_overdue', $awaiting && $o->created_at->diffInMinutes(now()) >= $alertMinutes);
            // Nút hoàn tác xác nhận (spec 2026-11-12 mục 1): đúng điều
            // kiện của endpoint undo-payment (paid + đã trừ kho + đơn
            // chưa kết thúc) — tính ở server để thẻ KDS không tự suy.
            $o->setAttribute('can_undo_payment', $o->online_channel === 'zalo'
                && $o->payment_status === 'paid'
                && (bool) $o->stock_deducted
                && !in_array($o->status, ['completed', 'cancelled'], true));
        });
        // Spec KDS book ship mục 5.5 + 8 C2: lý do giao thất bại + dấu đính chính ghim cho thẻ KDS
        $this->attachDeliveryMeta($orders);

        return response()->json([
            'success' => true,
            'data' => $orders,
        ]);
    }

    /**
     * Gói 11: tạo mã QR tích điểm cho đơn POS — thu ngân bấm để hiện QR,
     * khách quét bằng Mini App để gán TV vào đơn (token 15 phút, dùng 1 lần).
     */
    public function claimQr(Request $request, int $id): JsonResponse
    {
        $order = Order::findOrFail($id);
        if ($deny = $this->denyOrderBranch($request, $order->branch_id)) return $deny;
        // PM phán từ phát hiện M-08a của TESTER (2026-11-13): nới cổng tạo
        // mã CÙNG KHUÔN claim() của spec dời mốc tích điểm — đơn COMPLETED
        // vẫn tạo QR được (đơn hoàn thành mà chưa gắn khách thì claim
        // chính là đường cộng điểm N4 theo thiết kế đã khóa); chỉ đơn đã
        // HỦY mới chặn, câu báo sửa cho khớp chỉ còn nhắc đơn hủy.
        if ($order->status === 'cancelled') {
            return response()->json(['success' => false, 'message' => 'Đơn đã hủy, không tạo QR được.'], 400);
        }
        $order->claim_token = Str::random(24);
        $order->claim_expires_at = now()->addMinutes(15);
        $order->save();

        return response()->json(['success' => true, 'data' => [
            'code' => $order->code,
            'token' => $order->claim_token,
            'expires_at' => $order->claim_expires_at,
        ]]);
    }

    /**
     * Tra cứu chi tiết một đơn hàng theo mã hóa đơn
     */
    public function showByCode(Request $request, string $code): JsonResponse
    {
        $order = Order::where('code', $code)
            ->with(['branch', 'customer:id,name,member_code,membership_tier_id', 'customer.tier:id,name', 'promotion:id,name', 'items.product', 'items.option'])
            ->firstOrFail();
        if ($deny = $this->denyOrderBranch($request, $order->branch_id)) return $deny;

        return response()->json([
            'success' => true,
            'data' => $order,
        ], 200);
    }

    /**
     * Gói 55 p11ac: tính giá vốn 1 đơn vị món = Σ (định mức NL × giá vốn BQ lô đã trừ).
     * Dùng cho báo cáo COGS — giá vốn được "chốt" tại thời điểm bán, không thay đổi ngược.
     * Gói 55 p11ae: viết lại để KHỚP 100% logic trừ kho của InventoryService::calculateNeeds:
     * - Định mức cơ bản: whereNull('product_option_id') (trước đây lấy cả dòng per-option → đếm trùng)
     * - Tùy chọn: phân biệt fixed (product_id NULL) / per_product (đúng món) theo quantity_mode
     * - Gộp product_option_id (size cũ) vào danh sách option (trước đây bỏ sót → thiếu giá vốn)
     */
    /**
     * Sinh mã đơn duy nhất — dùng chung Order::nextCode() (quy tắc mã trong Thiết lập).
     */
    private function generateUniqueOrderCode(): string
    {
        return Order::nextCode();
    }

    // Đợt 3 mục B: mã thành viên cho hồ sơ sinh từ đơn tạo tay — cùng
    // mẫu CustomerController::generateMemberCode (tiền tố + ngẫu nhiên).
    private function generateMemberCode(): string
    {
        $prefix = \App\Helpers\CodeGenerator::prefix('member');
        $len = max(4, \App\Helpers\CodeGenerator::digits('member'));
        do {
            $code = $prefix . strtoupper(Str::random($len));
        } while (Customer::where('member_code', $code)->exists());
        return $code;
    }

    private function calcItemUnitCost(int $productId, array $optionIds, array $materialCosts, $productOptionId = null): float
    {        if (empty($materialCosts)) {
            return 0;
        }
        // Gộp product_option_id vào danh sách option — giống calculateNeeds
        $optionIds = array_values(array_unique(array_filter(array_merge(
            $optionIds,
            $productOptionId ? [$productOptionId] : []
        ))));
        // Spec độ ngọt nhân % (2026-12-08): gom TỔNG LƯỢNG theo nguyên liệu
        // trước, nhân % độ ngọt vào tổng, rồi mới tính tiền — khớp
        // InventoryService::calculateNeeds.
        $totals = [];
        // Định mức CƠ BẢN của món (không tính dòng định mức theo tùy chọn)
        $recipes = \App\Models\Recipe::where('product_id', $productId)
            ->whereNull('product_option_id')
            ->get();
        foreach ($recipes as $r) {
            $totals[$r->material_id] = ($totals[$r->material_id] ?? 0) + (float) $r->quantity;
        }
        // Định mức của từng tùy chọn đã chọn — phân biệt fixed/per_product
        $modeCache = [];
        foreach ($optionIds as $oid) {
            if (!array_key_exists($oid, $modeCache)) {
                $opt = \App\Models\ProductOption::with('group')->find($oid);
                $modeCache[$oid] = ($opt && $opt->group && $opt->group->quantity_mode === 'per_product')
                    ? 'per_product' : 'fixed';
            }
            if ($modeCache[$oid] === 'per_product') {
                $optionRecipes = \App\Models\Recipe::where('product_id', $productId)
                    ->where('product_option_id', $oid)
                    ->get();
                // Vá bao bì size (2026-12-08, Phương án A): cộng thêm dòng CHUNG
                // loại bao bì (kind='packaging') của tùy chọn — khớp 100% với
                // InventoryService::calculateNeeds. Nhánh fixed không đổi.
                $optionRecipes = $optionRecipes->concat(
                    \App\Models\Recipe::whereNull('product_id')
                        ->where('product_option_id', $oid)
                        ->where('kind', 'packaging')
                        ->get()
                );
            } else {
                $optionRecipes = \App\Models\Recipe::whereNull('product_id')
                    ->where('product_option_id', $oid)
                    ->get();
            }
            foreach ($optionRecipes as $r) {
                $totals[$r->material_id] = ($totals[$r->material_id] ?? 0) + (float) $r->quantity;
            }
        }
        $totals = \App\Services\InventoryService::applySweetness($totals, $optionIds);
        $cost = 0;
        foreach ($totals as $mid => $q) {
            $cost += $q * ($materialCosts[$mid] ?? 0);
        }
        return round($cost, 2);
    }
}
