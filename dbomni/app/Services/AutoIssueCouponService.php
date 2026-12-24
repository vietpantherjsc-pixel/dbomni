<?php

namespace App\Services;

use App\Models\Customer;
use App\Models\CustomerCoupon;
use App\Models\Order;
use App\Models\Promotion;
use App\Models\Referral;
use App\Models\Stamp;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

// SPEC-02: Engine tự động cấp coupon theo sự kiện.
// Mọi tham số đọc từ promotions.auto_config (Admin chỉnh), KHÔNG hardcode số trong service.
class AutoIssueCouponService
{
    /** Họ trigger coupon đơn đầu — 1 khách mới chỉ nhận đúng 1 coupon. */
    public const FIRST_ORDER_TRIGGERS = ['first_order', 'referral_first_order', 'first_order_platform'];

    /**
     * Cấp coupon cho khách từ 1 promotion (kiểm tra trùng + hiệu lực).
     * $sourceOrderId: đơn đã sinh ra coupon (chỉ các trigger gắn với 1 đơn cụ
     * thể: CP-01/CP-02/CP-03) — căn cứ để thu hồi khi quán hủy đơn nguồn
     * (vá lỗ hổng 2026-10-28). Trigger không gắn đơn (cron/sinh nhật...) để null.
     */
    public function issue(Customer $customer, Promotion $promo, string $trigger, ?int $sourceOrderId = null): ?CustomerCoupon
    {
        // Kiểm tra promotion còn hiệu lực
        if (!$promo->is_active) return null;
        $now = now();
        if ($promo->starts_at && $now->lt($promo->starts_at)) return null;
        if ($promo->expires_at && $now->gt($promo->expires_at)) return null;

        $cfg = $promo->auto_config ?? [];

        // Chống lạm dụng (chốt 22/12/2026): chương trình khai
        // require_phone_linked chỉ phát cho khách đã liên kết SĐT.
        if (!empty($cfg['require_phone_linked']) && empty($customer->phone)) {
            return null;
        }

        // MỘT khách mới chỉ đúng MỘT coupon đơn đầu (CP-01 thường ·
        // CP-02 mã mời · CP-11 từ sàn): đã từng nhận bất kỳ coupon
        // nào thuộc họ đơn đầu thì không phát thêm nguồn khác — kể cả
        // khi hồ sơ khác cùng SĐT đã nhận (khóa theo SĐT).
        if (in_array($trigger, self::FIRST_ORDER_TRIGGERS, true)) {
            $promoIds = Promotion::whereIn('code', ['CP-01', 'CP-02', 'CP-11'])->pluck('id');
            $already = CustomerCoupon::whereIn('promotion_id', $promoIds)
                ->whereIn('issue_trigger', self::FIRST_ORDER_TRIGGERS)
                ->where(function ($q) use ($customer) {
                    $q->where('customer_id', $customer->id);
                    if (!empty($customer->phone)) {
                        $q->orWhereIn('customer_id', Customer::where('phone', $customer->phone)->pluck('id'));
                    }
                })
                ->exists();
            if ($already) return null;
        }

        // Chốt chống phát trùng THEO ĐƠN (2026-11-12, spec hoàn tác xác
        // nhận thanh toán mục 2): cùng (khách · chương trình · trigger ·
        // đơn nguồn) chỉ phát đúng 1 lần — xác nhận lại sau hoàn tác chạy
        // lại các trigger trong confirm() mà không sinh coupon thứ hai
        // cho cùng 1 đơn. Khóa gồm customer_id vì CP-02 phát cho 2 khách
        // khác nhau (người mời + bạn mới) từ cùng 1 đơn nguồn.
        if ($sourceOrderId !== null) {
            $alreadyIssued = CustomerCoupon::where('customer_id', $customer->id)
                ->where('promotion_id', $promo->id)
                ->where('issue_trigger', $trigger)
                ->where('source_order_id', $sourceOrderId)
                ->exists();
            if ($alreadyIssued) return null;
        }

        // Giới hạn số lần cấp/khách (mặc định 1).
        // Loyalty 2.0: trigger 'points_exchange' NGOẠI LỆ — trần lượt đổi do
        // point_exchange_items (daily_limit/per_customer_limit) quản ở tầng đổi
        // điểm; nếu để trần mặc định 1 ở đây, khách đổi điểm lần 2 cùng mẫu
        // coupon sẽ bị chặn oan dù còn điểm và chưa chạm trần món đổi.
        $maxPerCustomer = (int) ($cfg['max_per_customer'] ?? 1);
        $issuedCount = CustomerCoupon::where('customer_id', $customer->id)
            ->where('promotion_id', $promo->id)
            ->count();
        if ($trigger !== 'points_exchange' && $issuedCount >= $maxPerCustomer) return null;

        // Gói Đón Bình Minh (2026-10-28): TRẦN THÁNG — chỉ áp khi chương trình
        // có đặt max_per_month > 0 (0/không đặt = tắt trần này; trần tổng ở
        // trên vẫn chạy độc lập, chạm trần nào trước chặn ở đó). Đếm coupon đã
        // phát trong THÁNG DƯƠNG LỊCH hiện tại theo issued_at, mọi trạng thái
        // (nhất quán với trần tổng). Hai lần phát CP-02 là 2 lần gọi độc lập:
        // người mời chạm trần tháng thì chỉ phía người mời không nhận coupon,
        // bạn mới vẫn nhận phần của mình; Referral vẫn hoàn tất như thường.
        $maxPerMonth = (int) ($cfg['max_per_month'] ?? 0);
        if ($maxPerMonth > 0) {
            $issuedThisMonth = CustomerCoupon::where('customer_id', $customer->id)
                ->where('promotion_id', $promo->id)
                ->whereYear('issued_at', $now->year)
                ->whereMonth('issued_at', $now->month)
                ->count();
            if ($issuedThisMonth >= $maxPerMonth) {
                Log::info('[Coupon] Chạm trần tháng', [
                    'customer' => $customer->id, 'promo' => $promo->code,
                    'trigger' => $trigger, 'max_per_month' => $maxPerMonth,
                ]);
                return null;
            }
        }

        // Tính HSD từ auto_config (số ngày hiệu lực, mặc định 7)
        $validDays = (int) ($cfg['valid_days'] ?? 7);
        $expiresAt = $now->copy()->addDays($validDays);

        $coupon = CustomerCoupon::create([
            'customer_id' => $customer->id,
            'promotion_id' => $promo->id,
            // Luật bỏ gạch mở rộng (2026-10-21 ~23:09): mã coupon tự sinh nối liền,
            // không chèn '-' giữa mã chương trình (Admin đặt, giữ nguyên) và hậu tố ngẫu nhiên.
            'code' => strtoupper($promo->code . Str::random(6)),
            'status' => 'active',
            'issued_at' => $now,
            'expires_at' => $expiresAt,
            'source_order_id' => $sourceOrderId,
            'issue_trigger' => $trigger,
        ]);

        Log::info('[Coupon] Auto-issue', [
            'customer' => $customer->id,
            'promo' => $promo->code,
            'trigger' => $trigger,
            'coupon' => $coupon->code,
        ]);

        return $coupon;
    }

    /**
     * Tìm promotion theo mã CP-xx còn active.
     */
    public function findPromo(string $code): ?Promotion
    {
        return Promotion::where('code', $code)->where('is_active', true)->first();
    }

    /**
     * Coupon Mua 1 tặng 1 đơn đầu (chốt 22/12/2026): khách mới chưa có
     * đơn hiệu lực nào, đã liên kết SĐT → phát đúng 1 coupon theo
     * nguồn ưu tiên MÃ MỜI (CP-02) > TỪ SÀN (CP-11) > THƯỜNG (CP-01).
     * Gọi lười khi khách mở ví ưu đãi để coupon có sẵn dùng ngay ở
     * đơn đầu; issue() chốt chặn phát trùng xuyên chương trình.
     */
    public function ensureFirstOrderCoupon(Customer $customer): ?CustomerCoupon
    {
        if (empty($customer->phone)) return null;
        $hasOrder = Order::where('customer_id', $customer->id)
            ->where('status', '!=', 'cancelled')
            ->exists();
        if ($hasOrder) return null;

        // Nguồn 1 — mã mời: referred_by tra được người mời khác mình.
        if (!empty($customer->referred_by)) {
            $referrer = Customer::where('member_code', $customer->referred_by)
                ->orWhere('referral_code', $customer->referred_by)
                ->first();
            if ($referrer && $referrer->id !== $customer->id) {
                $promo = $this->findPromo('CP-02');
                if ($promo) return $this->issue($customer, $promo, 'referral_first_order');
            }
        }
        // Nguồn 2 — từ sàn (QR bao bì SRC...).
        if (!empty($customer->acq_source) && str_starts_with(strtoupper((string) $customer->acq_source), 'SRC')) {
            $promo = $this->findPromo('CP-11');
            if ($promo) return $this->issue($customer, $promo, 'first_order_platform');
        }
        // Nguồn 3 — thường.
        $promo = $this->findPromo('CP-01');
        return $promo ? $this->issue($customer, $promo, 'first_order') : null;
    }

    /**
     * CP-01: coupon đơn đầu nay phát TRƯỚC đơn đầu qua
     * ensureFirstOrderCoupon (mở ví) để dùng ngay ở đơn đầu. Điểm gọi
     * sau khi đơn hoàn thành giữ nguyên cho tương thích — khách đã có
     * đơn nên ensure tự no-op, không phát coupon không dùng được nữa.
     */
    public function onFirstOrder(Customer $customer, ?Order $order = null): void
    {
        $this->ensureFirstOrderCoupon($customer);
    }

    /**
     * CP-02: Bạn hoàn thành đơn đầu → người mời nhận coupon Mua 1 tặng 1.
     * Đơn đầu của bạn phải >= min_order (mặc định 50.000đ, chỉnh trong Admin).
     */
    public function onReferralFirstOrder(Order $order): void
    {
        $promo = $this->findPromo('CP-02');
        if (!$promo || !$order->customer_id) return;

        $customer = $order->customer;
        if (!$customer || empty($customer->referred_by)) return;

        // Đối chiếu mã mời ở CẢ 2 cột (gói Đón Bình Minh, 2026-10-28): luồng
        // Gói 9 lưu referred_by = member_code, nhưng trang Mời bạn (SPEC-02)
        // chia sẻ referral_code — chỉ tra member_code như trước thì coupon
        // CP-02 không bao giờ kích hoạt qua link/mã của trang Mời bạn. Cả 2
        // cột đều unique nên tra gộp không gây nhập nhằng.
        $referrer = Customer::where('member_code', $customer->referred_by)
            ->orWhere('referral_code', $customer->referred_by)
            ->first();
        if (!$referrer || $referrer->id === $customer->id) return;

        // Đơn đầu phải đạt mức tối thiểu
        $cfg = $promo->auto_config ?? [];
        $minOrder = (float) ($cfg['referral_min_order'] ?? 50000);
        if ((float) $order->total_amount < $minOrder) return;

        // Tạo referral record
        $referral = Referral::firstOrCreate(
            ['referrer_id' => $referrer->id, 'referred_id' => $customer->id],
            ['code' => $customer->referred_by, 'status' => 'pending']
        );
        if ($referral->status === 'completed') return; // đã xử lý

        $referral->update(['status' => 'completed', 'completed_at' => now()]);

        // Chốt 22/12/2026: bạn mới đã nhận coupon Mua 1 tặng 1 đơn đầu
        // từ trước (ensureFirstOrderCoupon, nguồn mã mời) — tại mốc
        // bạn hoàn thành đơn đầu chỉ NGƯỜI MỜI nhận coupon Mua 1 tặng
        // 1 của mình (trigger referral_reward, trần lượt/tháng như cũ).
        $this->issue($referrer, $promo, 'referral_reward', $order->id);
    }

    /**
     * CP-03: Tích tem sau mỗi đơn thành công (1 tem/đơn có >= min_cups cốc).
     * Đủ stamps_required tem → tặng coupon đổi quà.
     */
    public function onOrderStamp(Customer $customer, Order $order): void
    {
        $promo = $this->findPromo('CP-03');
        if (!$promo) return;

        $cfg = $promo->auto_config ?? [];
        $minCups = (int) ($cfg['min_cups_per_order'] ?? 1);
        $stampsRequired = (int) ($cfg['stamps_required'] ?? 5);

        // Đếm số cốc trong đơn (product có category là đồ uống — đơn giản: đếm items)
        $cupCount = $order->items->sum('quantity');
        if ($cupCount < $minCups) return;

        // Chốt theo đơn (2026-11-12): 1 đơn chỉ đóng tem 1 lần — xác nhận
        // lại sau hoàn tác xác nhận không đóng tem lần hai cho cùng đơn.
        if (Stamp::where('customer_id', $customer->id)->where('order_id', $order->id)->exists()) return;

        Stamp::create([
            'customer_id' => $customer->id,
            'order_id' => $order->id,
        ]);

        // Kiểm tra đủ tem → cấp coupon đổi quà
        // SPEC-02: cửa sổ ngày đọc từ auto_config (mặc định 30)
        $windowDays = (int) ($cfg['window_days'] ?? 30);
        $stampCount = Stamp::where('customer_id', $customer->id)
            ->where('stamped_at', '>=', now()->subDays($windowDays))
            ->count();

        if ($stampCount >= $stampsRequired && $stampCount % $stampsRequired === 0) {
            $this->issue($customer, $promo, 'stamp', $order->id);
        }
    }

    /**
     * CP-06: Cron đêm — cấp coupon "Nhớ bạn" (72h) theo 2 lượt:
     * - Lượt KHÁCH MỚI chạy TRƯỚC (spec CP-11/CP-06 khóa 2026-11-25, mục
     *   3.2): đơn đầu trong vòng new_customer_window_days ngày + im lặng
     *   ≥ new_customer_inactive_days ngày → trigger riêng 'inactive_new',
     *   trần 1 lần/khách cho riêng nhịp mới (kiểm tại lượt quét).
     * - Lượt THƯỜNG (inactive_days): như cũ, nhưng LOẠI TRỪ khách đang
     *   trong cửa sổ mới (nhóm đó chỉ do lượt mới phụ trách).
     * - CHỐT CHẶN PHÁT DỒN (phán bổ sung khi chốt spec — cả 2 lượt): bỏ
     *   qua khách đang giữ coupon CP-06 còn hiệu lực chưa dùng.
     * Cơ sở đếm đơn: mọi đơn theo created_at như lượt thường hiện tại.
     */
    public function checkInactiveCustomers(): int
    {
        $promo = $this->findPromo('CP-06');
        if (!$promo) return 0;

        $cfg = $promo->auto_config ?? [];
        $inactiveDays = (int) ($cfg['inactive_days'] ?? 14);
        $newInactiveDays = (int) ($cfg['new_customer_inactive_days'] ?? 10);
        $newWindowDays = (int) ($cfg['new_customer_window_days'] ?? 30);

        $now = now();
        $count = 0;

        // Chốt chặn phát dồn: khách đang giữ ≥1 coupon CP-06 status
        // 'active' và chưa hết hạn → cả 2 lượt đều bỏ qua.
        $holdingCustomerIds = CustomerCoupon::where('promotion_id', $promo->id)
            ->where('status', 'active')
            ->where('expires_at', '>', $now)
            ->distinct()
            ->pluck('customer_id')
            ->all();
        $isHolding = array_fill_keys($holdingCustomerIds, true);

        // --- Lượt khách mới (chạy trước) ---
        $windowStart = $now->copy()->subDays($newWindowDays);
        $newCutoff = $now->copy()->subDays($newInactiveDays);
        $newCustomers = Customer::whereHas('orders')
            ->withMin('orders as first_order_at', 'created_at')
            ->withMax('orders as last_order_at', 'created_at')
            ->get();
        foreach ($newCustomers as $customer) {
            if (isset($isHolding[$customer->id])) continue;
            if (!$customer->first_order_at || !$customer->last_order_at) continue;
            // Đơn đầu phải trong cửa sổ mới; đơn gần nhất đã im lặng đủ lâu
            if ($customer->first_order_at < $windowStart) continue;
            if ($customer->last_order_at > $newCutoff) continue;
            // Trần 1 lần cho nhịp mới: đã từng nhận trigger inactive_new
            // (mọi trạng thái) thì không phát lại ở lượt này.
            $everNew = CustomerCoupon::where('customer_id', $customer->id)
                ->where('promotion_id', $promo->id)
                ->where('issue_trigger', 'inactive_new')
                ->exists();
            if ($everNew) continue;
            if ($this->issue($customer, $promo, 'inactive_new')) {
                $count++;
                $isHolding[$customer->id] = true; // vừa phát → lượt thường bỏ qua tiếp
            }
        }

        // --- Lượt thường (loại trừ nhóm đang trong cửa sổ mới) ---
        $cutoff = $now->copy()->subDays($inactiveDays);
        $customers = Customer::whereDoesntHave('orders', function ($q) use ($cutoff) {
            $q->where('created_at', '>=', $cutoff);
        })->where('created_at', '<', $cutoff)
            ->withMin('orders as first_order_at', 'created_at')
            ->get();

        foreach ($customers as $customer) {
            if (isset($isHolding[$customer->id])) continue;
            // Khách có đơn đầu trong cửa sổ mới thuộc lượt mới phụ trách
            if ($customer->first_order_at && $customer->first_order_at >= $windowStart) continue;
            if ($this->issue($customer, $promo, 'inactive')) {
                $count++;
            }
        }

        return $count;
    }

    /**
     * CP-07: Cron đêm — đầu tháng sinh nhật → cấp coupon.
     */
    public function checkBirthdays(): int
    {
        $promo = $this->findPromo('CP-07');
        if (!$promo) return 0;

        $count = 0;
        $customers = Customer::whereNotNull('birthday')
            ->whereMonth('birthday', now()->month)
            ->get();

        foreach ($customers as $customer) {
            // Chỉ cấp 1 lần/năm
            $issuedThisYear = CustomerCoupon::where('customer_id', $customer->id)
                ->where('promotion_id', $promo->id)
                ->whereYear('issued_at', now()->year)
                ->exists();
            if (!$issuedThisYear && $this->issue($customer, $promo, 'birthday')) {
                $count++;
            }
        }

        return $count;
    }

    /**
     * CP-10: Cấp sau mỗi đơn Mini App thành công (15%, 7 ngày).
     */
    public function onNextOrderCoupon(Customer $customer, Order $order): void
    {
        $promo = $this->findPromo('CP-10');
        if (!$promo) return;

        // Chỉ cho đơn online (Mini App)
        if ($order->online_channel !== 'zalo') return;

        // 2026-11-12: truyền đơn nguồn để chốt chống phát trùng theo đơn
        // trong issue() phủ cả CP-10 (trước đây để null nên xác nhận lại
        // sau hoàn tác sẽ phát trùng). Hệ quả phụ đúng hướng: coupon
        // CP-10 nay có source_order_id nên đường hủy phía quán thu hồi
        // được như CP-01/02/03 (vá lỗ hổng thu hồi 2026-10-28).
        $this->issue($customer, $promo, 'next_order', $order->id);
    }

    /**
     * Lấy số tem hiện tại của khách (cửa sổ ngày từ config, mặc định 30).
     */
    public function stampCount(Customer $customer): int
    {
        $promo = $this->findPromo('stamp');
        $windowDays = 30;
        if ($promo) {
            $cfg = $promo->auto_config ?? [];
            $windowDays = (int) ($cfg['window_days'] ?? 30);
        }
        return Stamp::where('customer_id', $customer->id)
            ->where('stamped_at', '>=', now()->subDays($windowDays))
            ->count();
    }

    /**
     * Lấy cấu hình tem (số tem cần, giá trị cốc tối đa) từ CP-03.
     */
    public function stampConfig(): array
    {
        $promo = Promotion::where('code', 'CP-03')->first();
        $cfg = $promo?->auto_config ?? [];
        return [
            'stamps_required' => (int) ($cfg['stamps_required'] ?? 5),
            'max_gift_value' => (float) ($cfg['max_gift_value'] ?? 45000),
            'merch_tiers' => $cfg['merch_tiers'] ?? [],
        ];
    }
}
