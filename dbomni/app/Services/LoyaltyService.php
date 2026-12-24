<?php

namespace App\Services;

use App\Models\Customer;
use App\Models\CustomerTierLog;
use App\Models\MembershipTier;
use App\Models\Order;
use App\Models\PointLot;
use App\Models\PointTransaction;
use App\Models\Setting;
use Carbon\Carbon;
use Exception;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

// Gói 5 (2026-10-05): Tích điểm / đổi điểm / tự động nâng hạng thành viên.
// Loyalty 2.0 (2026-10-21): lô điểm FIFO có HSD, hạng theo cửa sổ trượt, điểm
// chỉ còn 1 đường ra là đổi coupon ở Cửa hàng điểm (spec-hang-thanh-vien-moi).
class LoyaltyService
{
    /**
     * @deprecated Loyalty 2.0 — trừ điểm trực tiếp vào đơn đã GỠ (spec mục 4.2).
     * Giữ lại 1 phiên bản chỉ để đối chiếu lịch sử; KHÔNG controller nào gọi nữa.
     */
    public function previewRedeem(Customer $customer, int $requestedPoints, float $maxDiscount): array
    {
        $redeemPoints = max(1, (int) Setting::get('points_redeem_points', 10));
        $redeemAmount = (float) Setting::get('points_redeem_amount', 1000);

        $usable = min($requestedPoints, $customer->points);
        // Chỉ đổi theo bội số (VD: bội của 10 điểm)
        $usable = (int) (floor($usable / $redeemPoints) * $redeemPoints);
        if ($usable <= 0) {
            return ['points_used' => 0, 'discount' => 0];
        }

        $discount = ($usable / $redeemPoints) * $redeemAmount;
        $discount = min($discount, $maxDiscount);
        // Quy tròn lại số điểm theo discount thực tế (tránh lẻ khi bị cap)
        $pointsUsed = (int) (floor($discount / $redeemAmount) * $redeemPoints);

        return ['points_used' => $pointsUsed, 'discount' => round($discount, 0)];
    }

    /**
     * @deprecated Loyalty 2.0 — xem previewRedeem(). Không còn nơi gọi.
     */
    public function applyRedeem(Customer $customer, Order $order, int $pointsUsed): void
    {
        if ($pointsUsed <= 0) {
            return;
        }
        $customer = Customer::lockForUpdate()->findOrFail($customer->id);
        if ($customer->points < $pointsUsed) {
            throw new \App\Exceptions\ClientErrorException('points_insufficient', 'Điểm của khách hàng không đủ để đổi.');
        }
        $customer->points -= $pointsUsed;
        $customer->save();

        PointTransaction::create([
            'customer_id' => $customer->id,
            'order_id' => $order->id,
            'change' => -$pointsUsed,
            'type' => 'redeem',
            'note' => "Đổi điểm trừ tiền đơn {$order->code}",
        ]);
    }

    /**
     * Tích điểm + cộng tổng tiền + xét LÊN hạng theo cửa sổ trượt (gọi khi đơn
     * được THANH TOÁN). Loyalty 2.0: điểm tích = floor(tiền / earn_per_amount)
     * × earn_points × earn_multiplier của hạng HIỆN TẠI (trước khi lên hạng)
     * × hệ số sự kiện Double Days (nếu đang diễn ra và hạng có cờ quyền lợi);
     * mỗi lần tích tạo 1 lô FIFO có HSD theo cấu hình tại thời điểm tích.
     * @return int số điểm đã tích
     */
    public function earnForOrder(Customer $customer, Order $order, float $paidAmount): int
    {
        // Phí ship THU HỘ (Phương án B, chốt 2026-10-30; vá 2026-11-04): đơn
        // Mini App (zalo) — cơ số tích điểm + total_spent chỉ gồm TIỀN HÀNG,
        // trừ shipping_fee (phí đã lưu là phí khách thực trả sau KM phí ship).
        // Cùng quy tắc với Order::revenueAmount(); kênh khác giữ nguyên.
        if ($order->online_channel === 'zalo') {
            $paidAmount = max(0, $paidAmount - (float) $order->shipping_fee);
        }
        $customer = Customer::lockForUpdate()->findOrFail($customer->id);

        $tier = $customer->tier;
        $perAmount = (float) ($tier->earn_per_amount ?? 10000);
        $perPoints = (int) ($tier->earn_points ?? 1);
        $base = $perAmount > 0 ? floor($paidAmount / $perAmount) * $perPoints : 0;
        $multiplier = (float) ($tier->earn_multiplier ?? 1);
        $ddMult = $this->doubleDaysMultiplier($tier);
        // Chênh hệ số theo kênh (Đại Vương chốt 2026-10-28, spec BA): kênh riêng
        // ×1, kênh sàn × hệ số cấu hình — nhân vào cùng phép nhân, floor 1 lần cuối.
        $ch = $this->channelFactor($order);
        $earned = (int) floor($base * $multiplier * $ch['factor'] * $ddMult);

        $customer->total_spent += $paidAmount;
        $customer->points += $earned;

        if ($earned > 0) {
            $lot = $this->createLot($customer, $earned, 'earn', $order->id);
            // Hệ số theo kênh 2026-11-04 (spec mục 3.5): ghi chú cho MỌI kênh
            // có factor ≠ 1 (kể cả kênh riêng được Admin đặt ≠ 1), không chỉ sàn.
            $chNote = ($ch['channel'] !== '' && $ch['factor'] != 1.0)
                ? ' · kênh ' . $ch['channel'] . ' ×' . rtrim(rtrim(number_format($ch['factor'], 4, '.', ''), '0'), '.')
                : '';
            PointTransaction::create([
                'customer_id' => $customer->id,
                'order_id' => $order->id,
                'point_lot_id' => $lot->id,
                'change' => $earned,
                'type' => 'earn',
                'note' => "Tích điểm đơn {$order->code}" . ($ddMult > 1 ? " · double_points ×{$ddMult}" : '') . $chNote,
            ]);
        }
        $customer->save();

        // Lên hạng tức thì theo chi tiêu cửa sổ (hạ hạng chỉ qua cron đêm — mục 3.3)
        $this->evaluateUpgrade($customer);

        return $earned;
    }

    /**
     * ĐIỂM CHỐT DUY NHẤT của mốc tích điểm mới (spec-doi-moc-tich-diem,
     * Đại Vương chốt 2026-11-13): điểm chỉ cộng tại giao điểm "ĐÃ TRẢ +
     * ĐÃ HOÀN THÀNH". Trong 1 transaction khóa dòng đơn, nạp lại đơn rồi
     * cộng khi và chỉ khi đủ 4 điều kiện cùng lúc: có khách ·
     * payment_status = paid · status = completed · chưa có dấu earn
     * (orders.points_earned_at). Thiếu bất kỳ điều kiện nào → không làm
     * gì, không lỗi (no-op êm): mốc nào đến sau (trả tiền hay hoàn thành)
     * sẽ kích hoạt earn qua 5 điểm gọi N1–N5. Đủ điều kiện → earnForOrder
     * nguyên công thức + đóng dấu earn + phát 4 trigger coupon CP-01/02/
     * 03/10 (dời CÙNG mốc với điểm theo mục 6 của spec, fail-soft như
     * khuôn cũ ở Confirmer — lỗi phát coupon không bao giờ chặn đơn).
     */
    public function earnWhenSettled(Order $order): void
    {
        if (!$order->customer_id) {
            return;
        }
        DB::transaction(function () use ($order) {
            $locked = Order::lockForUpdate()->find($order->id);
            if (!$locked || !$locked->customer_id) return;
            if ($locked->payment_status !== 'paid') return;
            if ($locked->status !== 'completed') return;
            if ($locked->points_earned_at !== null) return;
            $customer = Customer::find($locked->customer_id);
            if (!$customer) return;
            $locked->points_earned = $this->earnForOrder($customer, $locked, (float) $locked->total_amount);
            $locked->points_earned_at = now();
            $locked->save();
            try {
                $couponService = app(AutoIssueCouponService::class);
                // CP-01: đơn đầu tiên (truyền đơn nguồn để ghi source_order_id)
                $couponService->onFirstOrder($customer, $locked);
                // CP-02: referral (cả 2 bên)
                $couponService->onReferralFirstOrder($locked);
                // CP-03: tích tem
                $couponService->onOrderStamp($customer, $locked);
                // CP-10: coupon đơn tiếp theo (chỉ Mini App — service tự gác kênh)
                $couponService->onNextOrderCoupon($customer, $locked);
            } catch (\Throwable $e) {
                Log::warning('[Coupon] Auto-issue failed', [
                    'order' => $locked->code, 'msg' => $e->getMessage(),
                ]);
            }
        });
    }

    /**
     * Hoàn điểm đã đổi khi hủy đơn.
     * Loyalty 2.0: chỉ còn áp cho đơn CŨ (trước chuyển đổi) có points_redeemed;
     * điểm hoàn vào 1 lô mới (HSD tính từ lúc hoàn) để sổ lô luôn nhất quán.
     */
    public function refundRedeem(Order $order): void
    {
        if (!$order->customer_id || $order->points_redeemed <= 0) {
            return;
        }
        $customer = Customer::lockForUpdate()->findOrFail($order->customer_id);
        $customer->points += $order->points_redeemed;
        $customer->save();

        $lot = $this->createLot($customer, (int) $order->points_redeemed, 'adjust', $order->id);
        PointTransaction::create([
            'customer_id' => $customer->id,
            'order_id' => $order->id,
            'point_lot_id' => $lot->id,
            'change' => $order->points_redeemed,
            'type' => 'adjust',
            'note' => "Hoàn điểm do hủy đơn {$order->code}",
        ]);
    }

    /**
     * Gói 13: thu hồi điểm đã TÍCH khi hủy đơn (chống gian lận tích điểm rồi hủy).
     * Gói 55 p11ae: earnForOrder() LUÔN cộng total_spent dù points_earned = 0, nên
     * đơn ĐÃ EARN phải trừ lại total_spent trong mọi trường hợp; chỉ skip phần trừ
     * ĐIỂM khi points_earned = 0. Từ spec dời mốc (2026-11-13): "đã earn" xác định
     * bằng DẤU points_earned_at (xem khối chú thích dưới), không còn bằng $hadPaid.
     */
    // $context (spec-hoan-tac-xac-nhan mục 2, 2026-11-12): 'cancel' = đường
    // hủy đơn (mặc định, hành vi cũ nguyên vẹn) · 'undo' = hoàn tác xác
    // nhận thanh toán — CHỈ đổi câu note của PointTransaction để phân biệt
    // được nguồn thu hồi, cơ chế trừ điểm/total_spent giữ nguyên 1 khuôn.
    // Spec dời mốc tích điểm (2026-11-13 mục 4–5): thước quyết định đổi
    // sang DẤU earn (orders.points_earned_at) — "đã paid" không còn đồng
    // nghĩa "đã earn" (đơn paid chưa hoàn thành chưa earn gì cả). Tham số
    // $hadPaid giữ trong chữ ký cho các caller hiện hữu (R1–R4) nhưng
    // KHÔNG còn vai trò quyết định. Đơn chưa có dấu → chưa từng earn →
    // không trừ gì (điểm/total_spent sạch theo cấu trúc). Trừ xong →
    // xóa dấu + points_earned = 0 (như luật reset của gói hoàn tác).
    public function revokeEarn(Order $order, bool $hadPaid = false, string $context = 'cancel'): void
    {
        if (!$order->customer_id) {
            return;
        }
        $stamp = Order::where('id', $order->id)->value('points_earned_at');
        if (!$stamp) {
            return;
        }
        $customer = Customer::lockForUpdate()->findOrFail($order->customer_id);
        // Trừ lại tổng chi tiêu đã cộng lúc tích điểm. Loyalty 2.0: hủy đơn KHÔNG
        // hạ hạng tức thì nữa — chi tiêu cửa sổ giảm sẽ được cron đêm xét theo
        // đúng quy trình báo trước (spec mục 3.3); recalculateTier cũ đã bỏ.
        // Vá phí ship thu hộ 2026-11-04: trừ lại đúng cơ số ĐÃ CỘNG ở
        // earnForOrder (đơn zalo chỉ cộng tiền hàng) — dùng revenueAmount()
        // làm gương; kênh khác revenueAmount = total_amount như cũ.
        $customer->total_spent = max(0, (float) $customer->total_spent - $order->revenueAmount());

        if ($order->points_earned > 0) {
            // Gói SEC: cho phép số dư âm (đúng bản chất kế toán) — chống gian lận tích → tiêu → hủy
            $customer->points = $customer->points - $order->points_earned;
            // Loyalty 2.0: trừ vào đúng lô của đơn trước; phần lô đã bị tiêu thì
            // trừ tiếp các lô khác theo FIFO (đồng bộ sổ lô với số dư âm).
            $this->deductFromOrderLotThenFifo($customer, (int) $order->points_earned, $order->id);
            PointTransaction::create([
                'customer_id' => $customer->id,
                'order_id' => $order->id,
                'change' => -$order->points_earned,
                'type' => 'revoke',
                'note' => $context === 'undo'
                    ? "Thu hồi điểm đã tích do hoàn tác xác nhận thanh toán đơn {$order->code}"
                    : "Thu hồi điểm đã tích do hủy đơn {$order->code}",
            ]);
        }
        $customer->save();
        // Spec dời mốc (mục 5): trừ xong → xóa dấu earn + points_earned = 0
        // trên đơn (cả bản ghi DB lẫn bản trong bộ nhớ của caller).
        Order::where('id', $order->id)->update(['points_earned_at' => null, 'points_earned' => 0]);
        $order->points_earned_at = null;
        $order->points_earned = 0;
    }

    // =====================================================================
    // Loyalty 2.0 (2026-10-21) — lô điểm FIFO, cửa sổ trượt, Cửa hàng điểm
    // =====================================================================

    /** Cấu hình Loyalty đọc từ settings kèm mặc định theo spec mục 1.5. */
    public function config(): array
    {
        return [
            'window_days' => max(1, (int) Setting::get('tier_window_days', 60)),
            'eval_cycle' => (string) Setting::get('tier_eval_cycle', 'rolling'),
            'downgrade_notice_days' => max(0, (int) Setting::get('tier_downgrade_notice_days', 10)),
            'grace_first_cycle' => filter_var(Setting::get('tier_grace_first_cycle', '1'), FILTER_VALIDATE_BOOLEAN),
            'expire_months' => max(1, (int) Setting::get('points_expire_months', 12)),
            'expiry_warn_days' => max(1, (int) Setting::get('points_expiry_warn_days', 30)),
            'point_value' => (int) Setting::get('points_point_value', 100),
            'started_at' => Setting::get('loyalty_v2_started_at'),
        ];
    }

    /** Tạo 1 lô điểm; HSD chụp theo cấu hình TẠI THỜI ĐIỂM tạo (spec mục 1.2).
     * N-4: $manualSource chỉ truyền khi là lô ghi tay (adjustPoints) —
     * lô hệ thống (earn/hoàn điểm) giữ NULL. */
    public function createLot(Customer $customer, int $points, string $sourceType, ?int $orderId = null, ?Carbon $earnedAt = null, ?string $manualSource = null): PointLot
    {
        $earnedAt = $earnedAt ?? now();
        return PointLot::create([
            'customer_id' => $customer->id,
            'source_type' => $sourceType,
            'manual_source' => $manualSource,
            'source_order_id' => $orderId,
            'points_initial' => $points,
            'points_remaining' => $points,
            'earned_at' => $earnedAt,
            'expires_at' => $earnedAt->copy()->addMonths($this->config()['expire_months']),
        ]);
    }

    /** Tổng điểm còn lại trong các lô CHƯA hết hạn. */
    public function lotBalance(Customer $customer): int
    {
        return (int) PointLot::where('customer_id', $customer->id)
            ->where('expires_at', '>', now())
            ->sum('points_remaining');
    }

    /**
     * Số điểm khả dụng để tiêu: tổng lô chưa hết hạn trừ phần âm lịch sử
     * (khi customers.points < tổng lô do từng bị trừ âm kiểu Gói SEC).
     * available = max(0, min(customers.points, lotBalance)).
     */
    public function availablePoints(Customer $customer): int
    {
        return max(0, min((int) $customer->points, $this->lotBalance($customer)));
    }

    /** Điểm sắp hết hạn trong N ngày tới + ngày hết hạn gần nhất (spec 5.4). */
    public function expiringSoon(Customer $customer, ?int $warnDays = null): array
    {
        $warnDays = $warnDays ?? $this->config()['expiry_warn_days'];
        $lots = PointLot::where('customer_id', $customer->id)
            ->where('points_remaining', '>', 0)
            ->where('expires_at', '>', now())
            ->where('expires_at', '<=', now()->addDays($warnDays))
            ->orderBy('expires_at')
            ->get();
        return [
            'points' => (int) $lots->sum('points_remaining'),
            'next_date' => $lots->first()?->expires_at?->toDateString(),
        ];
    }

    /**
     * Đồng bộ sổ lô với số dư sổ sách khi tổng lô > customers.points (phần âm
     * lịch sử chưa phản ánh vào lô): trừ FIFO thầm lặng đúng phần chênh —
     * transaction âm tương ứng đã được ghi ở lần trừ trước nên không ghi lại.
     */
    private function syncLotsToBalance(Customer $customer): void
    {
        $excess = $this->lotBalance($customer) - (int) $customer->points;
        if ($excess <= 0) {
            return;
        }
        $lots = PointLot::where('customer_id', $customer->id)
            ->where('points_remaining', '>', 0)
            ->where('expires_at', '>', now())
            ->orderBy('expires_at')
            ->lockForUpdate()
            ->get();
        foreach ($lots as $lot) {
            if ($excess <= 0) break;
            $take = min($excess, (int) $lot->points_remaining);
            $lot->points_remaining -= $take;
            $lot->save();
            $excess -= $take;
        }
    }

    /**
     * Trừ điểm theo FIFO (lô sắp hết hạn trước), ghi 1 dòng point_transactions
     * MỖI LÔ kèm point_lot_id để hoàn điểm về đúng lô khi cần (spec 6.1).
     * Khách phải đã được lockForUpdate ở transaction ngoài. Trả về phân bổ.
     * @return array<int, array{lot_id:int, points:int}>
     */
    public function spendFifo(Customer $customer, int $points, string $type, string $note, ?int $orderId = null, ?int $exchangeItemId = null, ?string $manualSource = null): array
    {
        $this->syncLotsToBalance($customer);
        if ($this->availablePoints($customer) < $points) {
            throw new \App\Exceptions\ClientErrorException('points_insufficient', 'Điểm của khách hàng không đủ.');
        }
        $lots = PointLot::where('customer_id', $customer->id)
            ->where('points_remaining', '>', 0)
            ->where('expires_at', '>', now())
            ->orderBy('expires_at')
            ->lockForUpdate()
            ->get();
        $allocation = [];
        $remaining = $points;
        foreach ($lots as $lot) {
            if ($remaining <= 0) break;
            $take = min($remaining, (int) $lot->points_remaining);
            $lot->points_remaining -= $take;
            $lot->save();
            $tx = PointTransaction::create([
                'customer_id' => $customer->id,
                'order_id' => $orderId,
                'point_lot_id' => $lot->id,
                'point_exchange_item_id' => $exchangeItemId,
                'change' => -$take,
                'type' => $type,
                'manual_source' => $manualSource,
                'note' => $note,
            ]);
            $allocation[] = ['lot_id' => $lot->id, 'points' => $take, 'transaction_id' => $tx->id];
            $remaining -= $take;
        }
        $customer->points -= $points;
        $customer->save();
        return $allocation;
    }

    /** Hoàn điểm về ĐÚNG các lô đã trừ (giữ nguyên expires_at gốc — spec 6.1). */
    public function refundToLots(Customer $customer, array $allocation, string $note, array $extra = []): void
    {
        foreach ($allocation as $row) {
            $lot = PointLot::lockForUpdate()->find($row['lot_id']);
            if (!$lot) continue;
            $lot->points_remaining += (int) $row['points'];
            $lot->save();
            PointTransaction::create(array_merge([
                'customer_id' => $customer->id,
                'point_lot_id' => $lot->id,
                'change' => (int) $row['points'],
                'type' => 'adjust',
                'note' => $note,
            ], $extra));
            $customer->points += (int) $row['points'];
        }
        $customer->save();
    }

    /** Revoke: trừ vào lô của đơn gốc trước, thiếu thì trừ tiếp FIFO các lô khác. */
    private function deductFromOrderLotThenFifo(Customer $customer, int $points, int $orderId): void
    {
        $remaining = $points;
        $orderLots = PointLot::where('customer_id', $customer->id)
            ->where('source_order_id', $orderId)
            ->where('points_remaining', '>', 0)
            ->orderBy('expires_at')
            ->lockForUpdate()
            ->get();
        foreach ($orderLots as $lot) {
            if ($remaining <= 0) break;
            $take = min($remaining, (int) $lot->points_remaining);
            $lot->points_remaining -= $take;
            $lot->save();
            $remaining -= $take;
        }
        if ($remaining > 0) {
            $lots = PointLot::where('customer_id', $customer->id)
                ->where('points_remaining', '>', 0)
                ->where('expires_at', '>', now())
                ->orderBy('expires_at')
                ->lockForUpdate()
                ->get();
            foreach ($lots as $lot) {
                if ($remaining <= 0) break;
                $take = min($remaining, (int) $lot->points_remaining);
                $lot->points_remaining -= $take;
                $lot->save();
                $remaining -= $take;
            }
        }
        // Phần còn lại (nếu có) là số dư âm thuần sổ sách — customers.points đã
        // bị trừ ở revokeEarn, lô không còn gì để trừ: đúng hành vi Gói SEC.
    }

    /** Chi tiêu cửa sổ trượt: tổng total_amount đơn đã thanh toán, không hủy,
     *  có gắn khách, trong [now − window_days, now] (spec mục 3.1). Thời điểm
     *  thanh toán lấy theo paid_at nếu có, không thì updated_at của đơn paid.
     *  Spec dời mốc tích điểm (2026-11-13 mục 7): tập đơn đổi sang
     *  paid + COMPLETED (cùng tập với cột total_spent và spentByGoods —
     *  khép lớp lệch "đơn đang bay" của sổ #113); neo cửa sổ đổi sang
     *  completed_at, dự phòng paid_at khi completed_at trống (đơn lịch
     *  sử/import). evaluateUpgrade chạy trong earn nên tại thời điểm xét,
     *  đơn vừa hoàn thành luôn nằm trong tập. */
    public function windowSpent(Customer $customer, ?Carbon $at = null): float
    {
        $at = $at ?? now();
        $days = $this->config()['window_days'];
        // Vá phí ship thu hộ 2026-11-04: chi tiêu cửa sổ tính theo tiền hàng
        // (revenueAmount) — khớp cơ số earnForOrder/total_spent.
        return (float) Order::where('customer_id', $customer->id)
            ->where('payment_status', 'paid')
            ->where('status', 'completed')
            ->where(function ($q) use ($at, $days) {
                $from = $at->copy()->subDays($days);
                $q->where(function ($q2) use ($from, $at) {
                    $q2->whereNotNull('completed_at')->whereBetween('completed_at', [$from, $at]);
                })->orWhere(function ($q2) use ($from, $at) {
                    $q2->whereNull('completed_at')->whereBetween('paid_at', [$from, $at]);
                });
            })
            ->get(['total_amount', 'shipping_fee', 'online_channel'])
            ->sum(fn ($o) => $o->revenueAmount());
    }

    /** Thứ hạng so sánh của 1 hạng (theo sort_order, dự phòng min_spent_window). */
    private function tierRank(MembershipTier $tier): float
    {
        return (float) $tier->min_spent_window * 1000 + (float) $tier->sort_order;
    }

    /**
     * Xét LÊN hạng tức thì sau khi thanh toán (spec 3.2): đạt ngưỡng lên của
     * hạng cao hơn → lên ngay + log earn_threshold + phát coupon chào hạng nếu
     * Admin đã cấu hình setting tier_up_promotion_id (trống = không phát).
     */
    public function evaluateUpgrade(Customer $customer): void
    {
        $current = $customer->tier;
        $spent = $this->windowSpent($customer);
        $best = MembershipTier::where('min_spent_window', '<=', $spent)
            ->orderByDesc('min_spent_window')
            ->orderByDesc('sort_order')
            ->first();
        if (!$best) {
            return;
        }
        if ($current && $this->tierRank($best) <= $this->tierRank($current)) {
            return;
        }
        $fromId = $customer->membership_tier_id;
        $customer->membership_tier_id = $best->id;
        $customer->tier_warning_at = null;
        $customer->tier_projected_id = null;
        $customer->save();

        CustomerTierLog::create([
            'customer_id' => $customer->id,
            'from_tier_id' => $fromId,
            'to_tier_id' => $best->id,
            'reason' => 'earn_threshold',
            'window_spent' => $spent,
        ]);

        $promoId = (int) Setting::get('tier_up_promotion_id', 0);
        if ($promoId > 0) {
            $promo = \App\Models\Promotion::find($promoId);
            if ($promo) {
                app(AutoIssueCouponService::class)->issue($customer, $promo, 'tier_up');
            }
        }
    }

    /** Hạng "đáng giữ" cao nhất theo chi tiêu cửa sổ (spec 3.3 bước 1). */
    public function keepTierFor(float $windowSpent): ?MembershipTier
    {
        $best = null;
        foreach (MembershipTier::orderBy('sort_order')->get() as $tier) {
            if ($windowSpent + 0.001 >= $tier->effectiveKeepSpent()) {
                if (!$best || $this->tierRank($tier) > $this->tierRank($best)) {
                    $best = $tier;
                }
            }
        }
        // Hạng mặc định luôn giữ được kể cả khi ngưỡng giữ > 0 do cấu hình lạ
        return $best ?? MembershipTier::where('is_default', true)->first();
    }

    /**
     * Ngày deadline giữ hạng: ngày mà nếu khách không mua thêm, chi tiêu cửa
     * sổ sẽ rơi xuống dưới ngưỡng giữ của hạng HIỆN TẠI (trượt cửa sổ qua các
     * đơn đã thanh toán trong cửa sổ, cộng dồn từ cũ nhất). Null = chưa xác
     * định được (không có đơn nào trong cửa sổ / đã dưới ngưỡng ngay hôm nay).
     */
    public function keepDeadline(Customer $customer, float $keepThreshold): ?string
    {
        $days = $this->config()['window_days'];
        $orders = Order::where('customer_id', $customer->id)
            ->where('payment_status', 'paid')
            ->where('status', '!=', 'cancelled')
            ->where(function ($q) use ($days) {
                $from = now()->subDays($days);
                $q->where(function ($q2) use ($from) {
                    $q2->whereNotNull('paid_at')->where('paid_at', '>=', $from);
                })->orWhere(function ($q2) use ($from) {
                    $q2->whereNull('paid_at')->where('updated_at', '>=', $from);
                });
            })
            ->get(['total_amount', 'shipping_fee', 'online_channel', 'paid_at', 'updated_at'])
            ->map(fn ($o) => ['amount' => $o->revenueAmount(), 'at' => $o->paid_at ?? $o->updated_at]) // Vá phí ship thu hộ 2026-11-04: tiền hàng, khớp windowSpent
            ->sortBy('at')
            ->values();
        $spent = (float) $orders->sum('amount');
        if ($spent < $keepThreshold) {
            return null;
        }
        foreach ($orders as $o) {
            $spent -= $o['amount'];
            if ($spent < $keepThreshold) {
                // Đơn này rời cửa sổ vào ngày at + window_days → deadline là ngày đó
                return Carbon::parse($o['at'])->addDays($days)->toDateString();
            }
        }
        return null;
    }

    /**
     * Payload loyalty cho Mini App (spec mục 8): hạng + điểm + sắp hết hạn +
     * tiến trình lên/giữ hạng theo cửa sổ + bảng lợi ích mọi hạng. Nguồn dữ
     * liệu duy nhất cho trang Tài khoản — Admin sửa cấu hình là app đổi theo.
     */
    public function loyaltyPayload(Customer $customer): array
    {
        $cfg = $this->config();
        $tier = $customer->tier;
        $spent = $this->windowSpent($customer);
        $expiring = $this->expiringSoon($customer);
        $tiers = MembershipTier::orderBy('sort_order')->orderBy('min_spent_window')->get();
        $currentRank = $tier ? $this->tierRank($tier) : -1;

        $next = null;
        foreach ($tiers as $t) {
            if ($this->tierRank($t) > $currentRank && (float) $t->min_spent_window > $spent) {
                if (!$next || (float) $t->min_spent_window < (float) $next->min_spent_window) {
                    $next = $t;
                }
            }
        }

        $isDefault = $tier ? (bool) $tier->is_default : true;
        $keepThreshold = $tier ? $tier->effectiveKeepSpent() : 0;
        $keepRemaining = max(0, $keepThreshold - $spent);
        $atRisk = !$isDefault && ($customer->tier_warning_at !== null || $keepRemaining > 0);
        $deadline = null;
        if ($atRisk) {
            $deadline = $this->keepDeadline($customer, $keepThreshold);
            if (!$deadline && $customer->tier_warning_at) {
                // Đã dưới ngưỡng ngay: mốc tụt sớm nhất = hết thời gian báo trước
                $deadline = $customer->tier_warning_at->copy()->addDays($cfg['downgrade_notice_days'])->toDateString();
            }
        }

        $justUpgraded = null;
        $lastUp = CustomerTierLog::with('toTier')
            ->where('customer_id', $customer->id)
            ->where('reason', 'earn_threshold')
            ->where('created_at', '>=', now()->subDays(7))
            ->orderByDesc('id')
            ->first();
        if ($lastUp && $lastUp->toTier && $tier && $lastUp->to_tier_id === $tier->id) {
            $justUpgraded = $lastUp->toTier->name;
        }

        // Spec bìa-theo-hạng (2026-12-02): URL bìa Tài khoản — chuẩn hóa
        // tuyệt đối theo host của request như shop-info (Gói 50b), giá trị
        // lưu trong DB giữ dạng gốc (có thể là đường dẫn tương đối).
        $absUrl = function ($u) {
            if (!$u) return null;
            return preg_match('#^https?://#i', (string) $u)
                ? (string) $u
                : request()->getSchemeAndHttpHost() . '/' . ltrim((string) $u, '/');
        };

        return [
            'tier_code' => $tier?->code,
            'tier_name' => $tier?->name,
            'tier_cover_url' => $absUrl($tier?->cover_url),
            'points' => $this->availablePoints($customer),
            'points_balance' => (int) $customer->points,
            'points_expiring_soon' => $expiring['points'],
            'points_expire_next_date' => $expiring['next_date'],
            'point_value' => $cfg['point_value'],
            'points_event' => $this->activeDoubleDaysEvent($tier),
            // Hệ số theo kênh 2026-11-04 (spec mục 5): trả hệ số hiệu dụng
            // của kênh zalo (sau công tắc tổng + quy tắc), thay khóa cũ
            // platform_multiplier — client cùng gói đọc khóa mới này.
            'points_channel' => [
                'enabled' => self::channelPointsSettings()['enabled'],
                'own_channel_factor' => $this->channelFactor(new Order(['online_channel' => 'zalo']))['factor'],
            ],
            'window_days' => $cfg['window_days'],
            'window_spent' => (int) round($spent),
            'next_tier' => $next ? [
                'name' => $next->name,
                'threshold' => (int) $next->min_spent_window,
                'remaining' => (int) max(0, (float) $next->min_spent_window - $spent),
            ] : null,
            'keep' => [
                'threshold' => (int) $keepThreshold,
                'remaining' => (int) $keepRemaining,
                'status' => $atRisk ? 'at_risk' : 'safe',
                'deadline_date' => $deadline,
            ],
            'just_upgraded_to' => $justUpgraded,
            'tiers' => $tiers->map(fn ($t) => [
                'code' => $t->code,
                'name' => $t->name,
                'earn_multiplier' => (float) $t->earn_multiplier,
                'points_discount_pct' => (int) $t->points_discount_pct,
                'benefits' => $t->benefits ?? [],
                'min_spent_window' => (int) $t->min_spent_window,
                'keep_spent_window' => (int) $t->effectiveKeepSpent(),
                'is_current' => $tier && $t->id === $tier->id,
                'is_default' => (bool) $t->is_default,
                'cover_url' => $absUrl($t->cover_url),
            ])->values(),
        ];
    }

    /**
     * Hệ số tích điểm theo TỪNG kênh (Đại Vương chốt 2026-11-04, spec mục 1–3).
     * Khóa mới points_channel_rules (JSON: mã → {enabled, factor}) + khóa mới
     * points_channel_default_factor (kênh chưa có quy tắc, mặc định 0,5).
     * Chưa có 2 khóa mới → TỰ SUY từ 3 khóa cũ, giữ nguyên hành vi đang chạy:
     * mã trong points_own_channels cũ → {enabled: true, factor: 1};
     * points_platform_multiplier cũ → hệ số mặc định. Từ lần Admin lưu đầu
     * tiên sau gói này, 2 khóa cũ ngừng được đọc (giữ trong DB như dữ liệu
     * trơ, không xóa, không migration). Các khóa legacy platform_multiplier /
     * own_channels vẫn trả để tương thích ngược: platform_multiplier = hệ số
     * mặc định; own_channels = mã có quy tắc enabled + factor 1.
     */
    public static function channelPointsSettings(): array
    {
        $enabled = filter_var(Setting::get('points_channel_multiplier_enabled', '1'), FILTER_VALIDATE_BOOLEAN);
        $rawRules = Setting::get('points_channel_rules');
        $decoded = ($rawRules === null || $rawRules === '') ? null : json_decode((string) $rawRules, true);
        if (is_array($decoded)) {
            $rules = [];
            foreach ($decoded as $code => $rule) {
                $code = strtolower(trim((string) $code));
                if ($code === '' || !is_array($rule)) {
                    continue;
                }
                $rules[$code] = [
                    'enabled' => array_key_exists('enabled', $rule) ? filter_var($rule['enabled'], FILTER_VALIDATE_BOOLEAN) : true,
                    'factor' => isset($rule['factor']) ? (float) $rule['factor'] : 1.0,
                ];
            }
            // F1b (2026-11-05, cùng gốc F1): 'online' là mã BẢNG GIÁ của kênh
            // Zalo Mini App — quy tắc lưu dưới khóa 'online' không bao giờ
            // khớp đơn thật ('zalo') nên bất hoạt lặng lẽ. Gập về khóa chuẩn
            // 'zalo' ngay khi đọc: chỉ có 'online' -> thành quy tắc 'zalo'
            // (không mồ côi cấu hình cũ); có cả hai -> 'zalo' thắng (vốn là
            // khóa đơn thật + giao diện cũ vẫn đọc trước), 'online' bỏ.
            if (isset($rules['online'])) {
                if (!isset($rules['zalo'])) {
                    $rules['zalo'] = $rules['online'];
                }
                unset($rules['online']);
            }
            $defaultRaw = Setting::get('points_channel_default_factor');
            $defaultFactor = ($defaultRaw === null || $defaultRaw === '') ? 0.5 : (float) $defaultRaw;
            $own = [];
            foreach ($rules as $code => $rule) {
                if ($rule['enabled'] && $rule['factor'] == 1.0) {
                    $own[] = $code;
                }
            }
            return [
                'enabled' => $enabled,
                'platform_multiplier' => $defaultFactor,
                'own_channels' => $own,
                'rules' => $rules,
                'default_factor' => $defaultFactor,
                'has_rules' => true,
            ];
        }
        // Di trú từ khóa cũ (chưa từng lưu cấu hình mới).
        $own = [];
        foreach (explode(',', (string) (Setting::get('points_own_channels') ?: 'pos,zalo,online,nha_hang,dbomni')) as $c) {
            $c = strtolower(trim($c));
            if ($c === 'online') $c = 'zalo'; // F1b: alias -> khóa chuẩn như ở nhánh quy tắc JSON
            if ($c !== '' && !in_array($c, $own, true)) {
                $own[] = $c;
            }
        }
        $mult = Setting::get('points_platform_multiplier');
        $defaultFactor = ($mult === null || $mult === '') ? 0.5 : (float) $mult;
        $rules = [];
        foreach ($own as $code) {
            $rules[$code] = ['enabled' => true, 'factor' => 1.0];
        }
        return [
            'enabled' => $enabled,
            'platform_multiplier' => $defaultFactor,
            'own_channels' => $own,
            'rules' => $rules,
            'default_factor' => $defaultFactor,
            'has_rules' => false,
        ];
    }

    /**
     * Hệ số kênh của 1 đơn — thứ tự ưu tiên chốt (spec mục 3):
     * 1. Kênh có quy tắc enabled = false → 0, thắng mọi công tắc khác.
     * 2. Công tắc tổng tắt, hoặc đơn không mang mã kênh → 1.
     * 3. Có quy tắc (đang enabled) → hệ số của quy tắc.
     * 4. Không có quy tắc → points_channel_default_factor (kênh lạ mặc định enabled).
     * @return array{factor: float, is_platform: bool, channel: string}
     */
    public function channelFactor(Order $order): array
    {
        $cfg = self::channelPointsSettings();
        $channel = strtolower(trim((string) ($order->online_channel ?? '')));
        $rule = ($channel !== '' && isset($cfg['rules'][$channel])) ? $cfg['rules'][$channel] : null;
        if ($rule !== null && !$rule['enabled']) {
            return ['factor' => 0.0, 'is_platform' => false, 'channel' => $channel];
        }
        if (!$cfg['enabled'] || $channel === '') {
            return ['factor' => 1.0, 'is_platform' => false, 'channel' => $channel];
        }
        if ($rule !== null) {
            return ['factor' => (float) $rule['factor'], 'is_platform' => !in_array($channel, $cfg['own_channels'], true), 'channel' => $channel];
        }
        return ['factor' => (float) $cfg['default_factor'], 'is_platform' => true, 'channel' => $channel];
    }

    /**
     * Fix L1 (2026-10-21, Đại Vương phán SỬA theo spec §1.5/§2.1): cấu hình
     * Double Days đọc từ khóa MỚI double_points_* (enabled/start/end/
     * multiplier). Máy đã áp Loyalty 2.0 trước fix này có thể còn cấu hình ở
     * khóa CŨ double_days_* → đọc fallback khóa cũ khi khóa mới chưa có.
     * Lưu cấu hình (MembershipTierController) ghi khóa mới + xóa khóa cũ.
     * double_points_enabled chưa từng lưu → suy từ hành vi cũ: có cửa sổ
     * ngày = đang bật (giữ nguyên sự kiện đang chạy, không tắt oan).
     */
    public static function doublePointsSettings(): array
    {
        $start = Setting::get('double_points_start') ?: Setting::get('double_days_start');
        $end = Setting::get('double_points_end') ?: Setting::get('double_days_end');
        $mult = Setting::get('double_points_multiplier');
        if ($mult === null || $mult === '') {
            $mult = Setting::get('double_days_multiplier', 2);
        }
        $enabled = Setting::get('double_points_enabled');
        if ($enabled === null) {
            $enabled = $start ? '1' : '0';
        }
        return [
            'enabled' => filter_var($enabled, FILTER_VALIDATE_BOOLEAN),
            'start' => $start ?: null,
            'end' => $end ?: null,
            'multiplier' => (float) $mult,
        ];
    }

    /**
     * Sự kiện Double Days đang hiệu lực cho hạng này (null nếu không có):
     * công tắc double_points_enabled phải BẬT, hạng phải có cờ
     * benefits.double_points_day và now nằm trong cửa sổ settings
     * double_points_start/end (hỗ trợ cả giá trị ngày lẫn ngày–giờ).
     * Tắt công tắc = sự kiện ngưng ngay dù còn trong khoảng ngày.
     */
    public function activeDoubleDaysEvent(?MembershipTier $tier): ?array
    {
        if (!$tier) {
            return null;
        }
        $benefits = $tier->benefits ?? [];
        if (empty($benefits['double_points_day'])) {
            return null;
        }
        $dd = self::doublePointsSettings();
        $start = $dd['start'];
        $end = $dd['end'];
        $mult = $dd['multiplier'];
        if (!$dd['enabled'] || !$start || !$end || $mult <= 1) {
            return null;
        }
        try {
            $startAt = \Carbon\Carbon::parse($start);
            if (strlen((string) $start) <= 10) {
                $startAt->startOfDay();
            }
            $endAt = \Carbon\Carbon::parse($end);
            if (strlen((string) $end) <= 10) {
                $endAt->endOfDay();
            }
        } catch (\Exception $e) {
            return null;
        }
        $now = now();
        if ($now->lt($startAt) || $now->gt($endAt)) {
            return null;
        }
        return [
            'multiplier' => $mult,
            'starts_at' => $startAt->toDateTimeString(),
            'ends_at' => $endAt->toDateTimeString(),
        ];
    }

    public function doubleDaysMultiplier(?MembershipTier $tier): float
    {
        $event = $this->activeDoubleDaysEvent($tier);
        return $event ? (float) $event['multiplier'] : 1.0;
    }
}

