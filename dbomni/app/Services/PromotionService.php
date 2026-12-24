<?php

namespace App\Services;

use App\Models\Customer;
use App\Models\Promotion;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

// Gói 5 (2026-10-05): Đánh giá khuyến mại đủ điều kiện và tính mức giảm.
// Logic theo spec Sapo: thời gian (ngày bắt đầu/kết thúc, thứ trong tuần, khung giờ),
// phạm vi (hóa đơn/danh mục/mặt hàng), đối tượng (tất cả/hạng thành viên), kênh bán.
class PromotionService
{
    // Spec kênh bán hàng (2026-10-19): map mã kênh gọi vào (pos/zalo/online/...) sang ID price_lists.
    // Public static để OnlineOrderController/CouponController dùng chung khi kiểm tra coupon theo kênh.
    public static function resolveChannelId(string $channel): ?int
    {
        static $map = ['pos' => 'nha_hang', 'zalo' => 'online'];
        static $logged = [];
        $lc = mb_strtolower(trim($channel));
        if (isset($map[$lc])) {
            if (!isset($logged[$lc])) {
                $logged[$lc] = true;
                \Illuminate\Support\Facades\Log::warning("[deprecated] PromotionService: mã kênh cũ '{$channel}' được map sang '{$map[$lc]}' — hãy dùng mã chuẩn.");
            }
            $channel = $map[$lc];
        }
        return \App\Models\PriceList::whereRaw('LOWER(code) = ?', [mb_strtolower($channel)])->value('id');
    }

    // Kiểm tra KM có áp dụng cho kênh không. channels null/rỗng = mọi kênh.
    // Dữ liệu mới: mảng ID; dữ liệu cũ (chưa migrate): mảng code chuỗi — vẫn so sánh chuỗi.
    public static function channelAllowed($channels, string $channel, ?int $channelId): bool
    {
        if (empty($channels)) {
            return true;
        }
        $channels = (array) $channels;
        $ids = array_filter(array_map('intval', $channels));
        if ($ids) {
            return $channelId !== null && in_array($channelId, $ids, true);
        }
        return in_array($channel, $channels, true);
    }

    /**
     * @param array $params [
     *   'subtotal' => float (tổng tiền hàng trước giảm),
     *   'items' => [['product_id'=>int,'category_id'=>int|null,'quantity'=>int,'line_total'=>float,'unit_price'=>float]],
     *   'customer_id' => int|null,
     *   'channel' => 'pos'|'online',
     *   'shipping_fee' => float (Gói 10c: phí ship hiện tại, để tính KM shipping),
     *   'at' => Carbon|null (mặc định now)
     * ]
     * @return array danh sách KM đủ điều kiện kèm discount đã tính
     */
    public function eligiblePromotions(array $params): array
    {
        $now = $params['at'] ?? Carbon::now();
        $subtotal = (float) ($params['subtotal'] ?? 0);
        $items = $params['items'] ?? [];
        $channel = $params['channel'] ?? 'pos';
        $shippingFee = (float) ($params['shipping_fee'] ?? 0);
        // Spec kênh bán hàng (2026-10-19): channels lưu mảng ID price_lists — resolve mã kênh gọi vào sang ID 1 lần
        $channelId = $this->resolveChannelId($channel);

        $customer = null;
        if (!empty($params['customer_id'])) {
            $customer = Customer::find($params['customer_id']);
        }

        $promotions = Promotion::where('is_active', true)
            ->where(function ($q) use ($now) {
                $q->whereNull('starts_at')->orWhere('starts_at', '<=', $now);
            })
            ->where(function ($q) use ($now) {
                $q->whereNull('expires_at')->orWhere('expires_at', '>=', $now);
            })
            ->get();

        // Spec CP-10 trần động (2026-11-25, mục 4.3): kiểm điều kiện MỘT
        // lượt cho mọi chương trình trước, để biết mức trợ ship hợp lệ cao
        // nhất trong cùng danh sách (giả định panel) — trần hiệu lực của
        // chương trình có khóa stack_ship_total_cap tính theo mức này.
        $checked = [];
        foreach ($promotions as $promo) {
            // Hotfix 2026-11-01: mẫu chiến dịch coupon (auto_config có trigger) KHÔNG
            // phải KM chung — chúng chỉ là khuôn phát coupon vào ví. Loại khỏi tập
            // eligible để không áp thẳng bằng promotion_id được (thất thoát tiền).
            // KM chung thật do Admin tạo luôn có auto_config = null nên không bị đụng.
            if (!empty($promo->auto_config['trigger'])) {
                continue;
            }
            // Spec KM chống mã (2026-10-21) Phần A: điều kiện dùng CHUNG 1 hàm cho cả 3
            // đường (promotion_id / voucher / coupon ví) — xem checkConditions().
            $chk = $this->checkConditions($promo, [
                'subtotal' => $subtotal,
                'items' => $items,
                'customer' => $customer,
                'channel' => $channel,
                'shipping_fee' => $shippingFee,
                'at' => $now,
            ]);
            $checked[] = [$promo, $chk];
        }
        $assumedShipDiscount = 0.0;
        if ($shippingFee > 0) {
            foreach ($checked as [$shipPromo, $shipChk]) {
                if (!$shipChk['ok'] || $shipPromo->type !== 'shipping') {
                    continue;
                }
                $d = (float) $shipPromo->value <= 0
                    ? $shippingFee
                    : min((float) $shipPromo->value, $shippingFee);
                $assumedShipDiscount = max($assumedShipDiscount, $d);
            }
        }

        $result = [];
        foreach ($checked as [$promo, $chk]) {
            if (!$chk['ok']) {
                continue;
            }

            // Gói 10c: KM phí ship — cần có phí ship > 0; value=0 => miễn phí hoàn toàn
            if ($promo->type === 'shipping') {
                if ($shippingFee <= 0) {
                    continue;
                }
                $shipDiscount = (float) $promo->value <= 0
                    ? $shippingFee
                    : min((float) $promo->value, $shippingFee);
                if ($shipDiscount <= 0) {
                    continue;
                }
                $result[] = [
                    'id' => $promo->id,
                    'name' => $promo->name,
                    'type' => $promo->type,
                    'is_shipping' => true,
                    'discount' => round($shipDiscount, 0),
                    'gift_product_id' => null,
                    'gift_quantity' => 1,
                    'gift_product_name' => null,
                ];
                continue;
            }

            // Gói 10: resolve món thuộc thực đơn cho scope='menu'
            $menuProductIds = $promo->scope === 'menu'
                ? $this->menuProductIds($promo->scope_ids ?? [])
                : [];

            $calc = $this->calculateDiscount($promo, $subtotal, $items, $menuProductIds, $assumedShipDiscount);
            // Engine BOGO (Đại Vương chốt 22/12/2026): KM tặng món/mua 1
            // tặng 1 resolve món tặng thật theo giỏ (chính món đang mua
            // hoặc món cố định) bằng discountFor — panel hiện đúng món.
            $giftCalc = self::isGiftLike($promo)
                ? $this->discountFor($promo, $subtotal, $items, $shippingFee, $assumedShipDiscount)
                : null;
            if ($giftCalc && $giftCalc['unsupported']) {
                continue;
            }
            if ($calc['discount'] <= 0 && !$giftCalc) {
                continue;
            }

            $result[] = [
                'id' => $promo->id,
                'name' => $promo->name,
                'type' => $promo->type,
                'is_shipping' => false,
                'discount' => round($calc['discount'], 0),
                'gift_product_id' => $giftCalc['gift_product_id'] ?? $promo->gift_product_id,
                'gift_quantity' => $giftCalc['gift_quantity'] ?? $promo->gift_quantity,
                'gift_product_name' => $giftCalc['gift_product_name'] ?? $calc['gift_product_name'],
                'gift_mode' => $giftCalc['gift_mode'] ?? null,
                'gift_option_ids' => $giftCalc['gift_option_ids'] ?? [],
            ];
        }

        // Sắp xếp giảm nhiều nhất lên trước
        usort($result, fn($a, $b) => $b['discount'] <=> $a['discount']);

        return $result;
    }

    /**
     * Spec CP-10 (2026-11-25, mục 4.3): TRẦN GIẢM HIỆU LỰC của 1 chương
     * trình cho 1 đơn cụ thể — hàm chung DUY NHẤT mọi điểm áp trần phải
     * đi qua. Chương trình mang khóa auto_config.stack_ship_total_cap:
     * trần = min(max_discount_amount, stack_ship_total_cap − trợ ship
     * thực tế của đơn), không âm. Không có khóa → trần tĩnh như cũ.
     * Trả null = không có trần nào.
     */
    public function effectiveMaxDiscount(Promotion $promo, float $shippingDiscount = 0): ?float
    {
        // Giữ đúng ngữ nghĩa cũ của điểm áp trần tĩnh: max_discount_amount
        // rỗng/0 = không trần (trước đây điều kiện truthy mới áp).
        $staticCap = $promo->max_discount_amount ? (float) $promo->max_discount_amount : null;
        $stackCap = $promo->auto_config['stack_ship_total_cap'] ?? null;
        if ($stackCap === null) {
            return $staticCap;
        }
        $dynamicCap = max(0.0, (float) $stackCap - max(0.0, $shippingDiscount));
        return $staticCap === null ? $dynamicCap : min($staticCap, $dynamicCap);
    }

    /**
     * Tính số tiền giảm của 1 KM trên đơn hàng.
     * $shippingDiscount: trợ ship thực tế của đơn (cho trần động CP-10).
     */
    public function calculateDiscount(Promotion $promo, float $subtotal, array $items, array $menuProductIds = [], float $shippingDiscount = 0): array
    {
        $eligibleTotal = $subtotal;
        if ($promo->scope !== 'order') {
            $eligibleTotal = 0;
            foreach ($items as $it) {
                if ($this->itemInScope($promo, $it, $menuProductIds)) {
                    $eligibleTotal += (float) ($it['line_total'] ?? 0);
                }
            }
        }

        $discount = 0;
        $giftName = null;

        switch ($promo->type) {
            case 'percent':
                $discount = $eligibleTotal * (float) $promo->value / 100;
                $cap = $this->effectiveMaxDiscount($promo, $shippingDiscount);
                if ($cap !== null) {
                    $discount = min($discount, $cap);
                }
                break;
            case 'fixed':
                $discount = min((float) $promo->value, $eligibleTotal);
                break;
            case 'fixed_price':
                // Đồng giá: mỗi dòng đủ điều kiện giảm về giá value (nếu giá gốc cao hơn)
                foreach ($items as $it) {
                    if ($this->itemInScope($promo, $it, $menuProductIds)
                        && (float) ($it['unit_price'] ?? 0) > (float) $promo->value) {
                        $discount += ((float) $it['unit_price'] - (float) $promo->value) * (int) ($it['quantity'] ?? 1);
                    }
                }
                break;
            case 'gift':
            case 'bogo':
                $giftName = self::giftMode($promo) === 'same_item'
                    ? 'chính món đang mua'
                    : $promo->giftProduct?->name;
                $discount = 0;
                break;
        }

        return ['discount' => max(0, $discount), 'gift_product_name' => $giftName];
    }

    // Gói 10: kiểm tra 1 dòng món có thuộc phạm vi KM không (order/category/product/menu)
    private function itemInScope(Promotion $promo, array $item, array $menuProductIds = []): bool
    {
        return match ($promo->scope) {
            'order' => true,
            'category' => in_array($item['category_id'] ?? null, $promo->scope_ids ?? []),
            'product' => in_array($item['product_id'] ?? null, $promo->scope_ids ?? []),
            'menu' => in_array($item['product_id'] ?? null, $menuProductIds),
            default => false,
        };
    }

    // Gói 10: danh sách product_id thuộc các thực đơn
    private function menuProductIds(array $menuIds): array
    {
        if (empty($menuIds)) return [];
        return DB::table('menu_product')
            ->whereIn('menu_id', $menuIds)
            ->distinct()->pluck('product_id')->all();
    }

    // ================================================================
    // Spec KM điều kiện chống mã (2026-10-21)
    // ================================================================

    /**
     * Thông báo khách theo reason code (bảng C4 của spec).
     */
    public static function reasonText(string $reason, ?Promotion $promo = null): string
    {
        switch ($reason) {
            case 'NOT_STARTED':
                return 'Mã này áp dụng từ ngày ' . ($promo?->starts_at ? $promo->starts_at->format('d/m/Y') : '') . '.';
            case 'EXPIRED_WINDOW':
                return 'Mã này đã hết thời gian áp dụng.';
            case 'WRONG_DAY_TIME':
                $parts = [];
                if ($promo && !empty($promo->days_of_week)) {
                    $names = [0 => 'Chủ nhật', 1 => 'Thứ 2', 2 => 'Thứ 3', 3 => 'Thứ 4', 4 => 'Thứ 5', 5 => 'Thứ 6', 6 => 'Thứ 7'];
                    $parts[] = 'vào ' . implode(', ', array_map(fn($d) => $names[(int) $d] ?? '', $promo->days_of_week));
                }
                if ($promo && $promo->time_from && $promo->time_to) {
                    $parts[] = 'khung giờ ' . substr((string) $promo->time_from, 0, 5) . '–' . substr((string) $promo->time_to, 0, 5);
                }
                return 'Mã chỉ áp dụng ' . ($parts ? implode(' ', $parts) : 'vào thời gian quy định') . '.';
            case 'WRONG_CHANNEL':
                return 'Mã không áp dụng cho kênh này.';
            case 'USAGE_LIMIT_PER_CUSTOMER':
                // RT-03 (2026-11-13): cùng câu chữ với khuôn voucher cho nhất quán.
                return 'Bạn đã dùng hết lượt của mã khuyến mãi này.';
            case 'TIER_ONLY':
                $tiers = '';
                if ($promo && !empty($promo->tier_ids)) {
                    $tiers = \App\Models\MembershipTier::whereIn('id', $promo->tier_ids)->pluck('name')->implode(', ');
                }
                return 'Ưu đãi này dành cho thành viên' . ($tiers ? ' hạng ' . $tiers : '') . '.';
            case 'MIN_ORDER':
                return 'Đơn cần tối thiểu ' . number_format((float) ($promo->min_order_amount ?? 0), 0) . 'đ để dùng mã này.';
            case 'OUT_OF_SCOPE':
                $names = '';
                if ($promo) {
                    $ids = $promo->scope_ids ?? [];
                    if ($promo->scope === 'product') {
                        $names = \App\Models\Product::whereIn('id', $ids)->pluck('name')->implode(', ');
                    } elseif ($promo->scope === 'category') {
                        $names = \App\Models\Category::whereIn('id', $ids)->pluck('name')->implode(', ');
                    } elseif ($promo->scope === 'menu') {
                        $names = \App\Models\Menu::whereIn('id', $ids)->pluck('name')->implode(', ');
                    }
                }
                return 'Mã chỉ áp dụng cho ' . ($names ?: 'một số món nhất định') . '.';
            case 'INACTIVE':
                return 'Ưu đãi không còn hiệu lực.';
            case 'UNSUPPORTED_TYPE':
                return 'Mã này chưa áp dụng được tại đây, mã vẫn giữ trong ví của bạn.';
            case 'TRIGGER_FIRST_ORDER':
                return 'Mã này chỉ dùng cho đơn đầu tiên của bạn.';
            case 'TRIGGER_BIRTHDAY':
                return 'Mã này chỉ dùng trong tháng sinh nhật của bạn.';
            case 'TRIGGER_REFERRAL':
                return 'Mã này chưa đủ điều kiện giới thiệu để sử dụng.';
            case 'TRIGGER_NEXT_ORDER':
                return 'Mã này chỉ dùng từ đơn tiếp theo của bạn.';
            case 'FIRST_ORDER_ONLY':
                return 'Ưu đãi này chỉ áp dụng cho đơn đầu tiên của bạn.';
            case 'ACQ_SOURCE_REQUIRED':
                return 'Ưu đãi này dành cho khách đến từ chương trình riêng của quán.';
            case 'NOT_VERIFIED':
                return 'Nhập mã thành viên để dùng điểm và coupon trong ví.';
            case 'NOT_OWNER':
                return 'Coupon không thuộc về bạn.';
            case 'PHONE_NOT_LINKED':
                return 'Liên kết số điện thoại trong mục Tài khoản để dùng ưu đãi này.';
            case 'GIFT_OVER_CAP':
                return 'Món trong giỏ vượt trị giá tối đa của món tặng. Chọn món khác rồi thử lại nhé.';
            case 'BOGO_NO_ITEM':
                return 'Giỏ cần có món thuộc chương trình để được tặng thêm món.';
            case 'COUPON_UNUSABLE':
                return 'Coupon đã hết hạn hoặc đã dùng.';
            default:
                return 'Mã không áp dụng được cho đơn này.';
        }
    }

    /**
     * Kiểm điều kiện của 1 Promotion trong ngữ cảnh đơn — HÀM DÙNG CHUNG cho cả 3 đường
     * (promotion_id, voucher, coupon ví) theo spec Phần A.
     *
     * @param array $ctx [subtotal, items, customer (Customer|null), channel, shipping_fee, at (Carbon|null)]
     * @return array ['ok' => bool, 'reason' => ?string, 'message' => ?string]
     */
    public function checkConditions(Promotion $promo, array $ctx): array
    {
        $fail = fn(string $reason) => [
            'ok' => false,
            'reason' => $reason,
            'message' => self::reasonText($reason, $promo),
        ];

        $now = $ctx['at'] ?? Carbon::now();
        $subtotal = (float) ($ctx['subtotal'] ?? 0);
        $items = $ctx['items'] ?? [];
        $customer = $ctx['customer'] ?? null;
        $channel = $ctx['channel'] ?? 'online';

        if (!$promo->is_active) {
            return $fail('INACTIVE');
        }
        if ($promo->starts_at && $now->lt($promo->starts_at)) {
            return $fail('NOT_STARTED');
        }
        if ($promo->expires_at && $now->gt($promo->expires_at)) {
            return $fail('EXPIRED_WINDOW');
        }
        // Thứ trong tuần (0=CN..6=T7)
        if (!empty($promo->days_of_week) && !in_array($now->dayOfWeek, $promo->days_of_week)) {
            return $fail('WRONG_DAY_TIME');
        }
        // Khung giờ (hỗ trợ window qua đêm như Gói 13)
        if ($promo->time_from && $promo->time_to) {
            $t = $now->format('H:i:s');
            $from = $promo->time_from;
            $to = $promo->time_to;
            $inWindow = $to < $from
                ? ($t >= $from || $t <= $to)
                : ($t >= $from && $t <= $to);
            if (!$inWindow) {
                return $fail('WRONG_DAY_TIME');
            }
        }
        // Kênh bán
        if (!self::channelAllowed($promo->channels, $channel, self::resolveChannelId($channel))) {
            return $fail('WRONG_CHANNEL');
        }
        // Giới hạn lượt dùng theo khách — RT-03 (2026-11-13, gói riêng B):
        // noi khuôn voucher (chỉ kiểm khi có khách đã định danh trong ctx).
        // Phạm vi chốt: chỉ đường ONLINE — đếm đơn online (online_channel
        // 'zalo') CHƯA HỦY của khách mang KM này, gồm cả vai trò KM phí ship
        // (shipping_promotion_id). Đơn hủy không tính (như VoucherUsage bị
        // xóa khi hủy). per_customer_limit trống = không giới hạn.
        if ($channel === 'online' && !empty($promo->per_customer_limit) && $customer) {
            $usedTimes = \App\Models\Order::where('customer_id', $customer->id)
                ->where('online_channel', 'zalo')
                ->where('status', '!=', 'cancelled')
                ->where(fn ($q) => $q->where('promotion_id', $promo->id)
                    ->orWhere('shipping_promotion_id', $promo->id))
                ->count();
            if ($usedTimes >= (int) $promo->per_customer_limit) {
                return $fail('USAGE_LIMIT_PER_CUSTOMER');
            }
        }
        // Spec CP-11 (2026-11-25, mục 2.4): điều kiện riêng khai trong
        // auto_config — chương trình KHÔNG mang 2 khóa này không đổi
        // hành vi. Áp cho mọi đường qua hàm chung này (panel + chốt đơn).
        $promoCfg = $promo->auto_config ?? [];
        if (!empty($promoCfg['first_order_only'])) {
            if (!$customer) {
                return $fail('FIRST_ORDER_ONLY');
            }
            $priorOrders = \App\Models\Order::where('customer_id', $customer->id)
                ->where('online_channel', 'zalo')
                ->where('status', '!=', 'cancelled')
                ->count();
            if ($priorOrders > 0) {
                return $fail('FIRST_ORDER_ONLY');
            }
        }
        // Chống lạm dụng BOGO/đơn đầu (chốt 22/12/2026): chương trình
        // khai require_phone_linked thì khách chưa liên kết SĐT không
        // dùng được — khóa quyền lợi theo SĐT đã liên kết.
        if (!empty($promoCfg['require_phone_linked'])) {
            if (!$customer || empty($customer->phone)) {
                return $fail('PHONE_NOT_LINKED');
            }
        }
        if (!empty($promoCfg['acq_source_required'])) {
            if (!$customer || (string) ($customer->acq_source ?? '') !== (string) $promoCfg['acq_source_required']) {
                return $fail('ACQ_SOURCE_REQUIRED');
            }
        }
        // Đối tượng: hạng thành viên
        if ($promo->target === 'tier') {
            if (!$customer || empty($promo->tier_ids) || !in_array($customer->membership_tier_id, $promo->tier_ids)) {
                return $fail('TIER_ONLY');
            }
        }
        // Đơn tối thiểu (trên tiền hàng, chưa gồm phí ship)
        if ($subtotal < (float) $promo->min_order_amount) {
            return $fail('MIN_ORDER');
        }
        // Phạm vi: KM theo món/danh mục/thực đơn mà giỏ không có món nào thuộc phạm vi
        if ($promo->scope !== 'order' && $promo->type !== 'shipping') {
            $menuProductIds = $promo->scope === 'menu' ? $this->menuProductIds($promo->scope_ids ?? []) : [];
            $any = false;
            foreach ($items as $it) {
                if ($this->itemInScope($promo, $it, $menuProductIds)) {
                    $any = true;
                    break;
                }
            }
            if (!$any) {
                return $fail('OUT_OF_SCOPE');
            }
        }

        return ['ok' => true, 'reason' => null, 'message' => null];
    }

    /**
     * Tính giảm cho 1 Promotion trong ngữ cảnh đơn — dùng chung cho đường coupon ví
     * (validate + store) để khớp hệt đường promotion_id: theo scope, gồm cả
     * shipping (trên phí ship) và gift/bogo (tặng món theo cấu hình gift_product_id).
     *
     * @return array ['discount' => float, 'is_shipping' => bool,
     *                'gift_product_id' => ?int, 'gift_quantity' => int, 'gift_product_name' => ?string,
     *                'unsupported' => bool]
     */
    public function discountFor(Promotion $promo, float $subtotal, array $items, float $shippingFee = 0, float $shippingDiscount = 0): array
    {
        $out = [
            'discount' => 0,
            'is_shipping' => false,
            'gift_product_id' => null,
            'gift_quantity' => (int) ($promo->gift_quantity ?? 1),
            'gift_product_name' => null,
            'gift_mode' => null,
            'gift_option_ids' => [],
            'gift_options' => null,
            'unsupported' => false,
            'unsupported_reason' => null,
        ];
        if ($promo->type === 'shipping') {
            $out['is_shipping'] = true;
            if ($shippingFee > 0) {
                $out['discount'] = (float) $promo->value <= 0
                    ? $shippingFee
                    : min((float) $promo->value, $shippingFee);
            }
            return $out;
        }
        if (self::isGiftLike($promo)) {
            // Engine BOGO 2 cách setup (Đại Vương chốt 22/12/2026):
            //  (a) same_item — tặng chính món đang chọn mua trong giỏ
            //      (món thuộc phạm vi, giá thấp nhất để tránh lợi quá
            //      nhiều khi giỏ nhiều món), kèm đúng size/tùy chọn của
            //      dòng mua để trừ kho + bao bì như ly thật.
            //  (b) fixed — món tặng cố định Admin gắn sẵn, gắn size/tùy
            //      chọn mặc định (nhóm bắt buộc, lựa chọn đầu) để trừ
            //      ly/nắp lớp 1 + định mức size.
            // Trần max_gift_value được cưỡng chế ở cả 2 cách.
            $cfg = $promo->auto_config ?? [];
            $mode = self::giftMode($promo);
            $out['gift_mode'] = $mode;
            $cap = isset($cfg['max_gift_value']) && (float) $cfg['max_gift_value'] > 0
                ? (float) $cfg['max_gift_value'] : null;
            if ($mode === 'same_item') {
                $menuProductIds = $promo->scope === 'menu' ? $this->menuProductIds($promo->scope_ids ?? []) : [];
                $eligible = [];
                $eligibleQty = 0;
                foreach ($items as $it) {
                    if ((int) ($it['quantity'] ?? 0) < 1) continue;
                    if (!$this->itemInScope($promo, $it, $menuProductIds)) continue;
                    $eligible[] = $it;
                    $eligibleQty += (int) $it['quantity'];
                }
                $buyQty = max(1, (int) ($cfg['buy_quantity'] ?? 1));
                if (!$eligible || $eligibleQty < $buyQty) {
                    $out['unsupported'] = true;
                    $out['unsupported_reason'] = 'BOGO_NO_ITEM';
                    return $out;
                }
                usort($eligible, fn($a, $b) => ((float) ($a['unit_price'] ?? 0)) <=> ((float) ($b['unit_price'] ?? 0)));
                $chosen = $eligible[0];
                if ($cap !== null && (float) ($chosen['unit_price'] ?? 0) > $cap) {
                    $out['unsupported'] = true;
                    $out['unsupported_reason'] = 'GIFT_OVER_CAP';
                    return $out;
                }
                $giftProduct = \App\Models\Product::find((int) $chosen['product_id']);
                if (!$giftProduct) {
                    $out['unsupported'] = true;
                    $out['unsupported_reason'] = 'BOGO_NO_ITEM';
                    return $out;
                }
                $out['gift_product_id'] = (int) $giftProduct->id;
                $out['gift_product_name'] = $giftProduct->name;
                $optionIds = array_values(array_filter(array_map('intval', (array) ($chosen['option_ids'] ?? []))));
                if (!empty($chosen['product_option_id'])) {
                    $optionIds[] = (int) $chosen['product_option_id'];
                }
                $out['gift_option_ids'] = array_values(array_unique($optionIds));
                // options lưu id=>tên trên dòng đơn (đường trừ kho đọc
                // array_keys) — bổ sung tên cho cả size kiểu cũ
                // product_option_id không nằm trong options của dòng mua.
                $optMap = (array) ($chosen['options'] ?? []);
                $missing = array_diff($out['gift_option_ids'], array_map('intval', array_keys($optMap)));
                if ($missing) {
                    foreach (\App\Models\ProductOption::whereIn('id', $missing)->get() as $opt) {
                        $optMap[(int) $opt->id] = $opt->name;
                    }
                }
                $out['gift_options'] = $optMap ?: null;
                return $out;
            }
            // fixed
            if (!$promo->gift_product_id) {
                $out['unsupported'] = true;
                $out['unsupported_reason'] = 'UNSUPPORTED_TYPE';
                return $out;
            }
            $giftProduct = $promo->giftProduct;
            if ($cap !== null && $giftProduct) {
                $giftPrice = (float) ($giftProduct->online_price ?? $giftProduct->base_price ?? 0);
                if ($giftPrice > $cap) {
                    $out['unsupported'] = true;
                    $out['unsupported_reason'] = 'GIFT_OVER_CAP';
                    return $out;
                }
            }
            $out['gift_product_id'] = (int) $promo->gift_product_id;
            $out['gift_product_name'] = $giftProduct?->name;
            $defaults = self::defaultGiftOptions((int) $promo->gift_product_id);
            $out['gift_option_ids'] = $defaults['ids'];
            $out['gift_options'] = $defaults['options'] ?: null;
            return $out;
        }
        $menuProductIds = $promo->scope === 'menu' ? $this->menuProductIds($promo->scope_ids ?? []) : [];
        $calc = $this->calculateDiscount($promo, $subtotal, $items, $menuProductIds, $shippingDiscount);
        $out['discount'] = (float) $calc['discount'];
        return $out;
    }

    /** Chương trình tặng món: type gift/bogo hoặc coupon_type bogo. */
    public static function isGiftLike(Promotion $promo): bool
    {
        return in_array($promo->type, ['gift', 'bogo'], true)
            || ($promo->coupon_type ?? null) === 'bogo';
    }

    /**
     * Cách setup món tặng (chốt 22/12/2026): auto_config.gift_mode
     * 'same_item' (tặng chính món đang mua) | 'fixed' (món cố định).
     * Chưa khai: có món tặng cố định → fixed; còn lại same_item.
     */
    public static function giftMode(Promotion $promo): string
    {
        $mode = $promo->auto_config['gift_mode'] ?? null;
        if (in_array($mode, ['same_item', 'fixed'], true)) {
            return $mode;
        }
        return $promo->gift_product_id ? 'fixed' : 'same_item';
    }

    /**
     * Tùy chọn mặc định của món tặng cố định: mỗi nhóm tùy chọn BẮT
     * BUỘC của món lấy lựa chọn đầu theo thứ tự hiển thị (size nhỏ
     * nhất + độ ngọt/đá mặc định) — dòng quà trừ ly/nắp lớp 1 và
     * định mức size như ly bán thật, giá vốn đúng.
     *
     * @return array{ids: int[], options: array<int,string>|null}
     */
    public static function defaultGiftOptions(int $productId): array
    {
        $product = \App\Models\Product::with(['optionGroups' => function ($q) {
            $q->where('is_required', true)->where('is_active', true);
        }, 'optionGroups.options'])->find($productId);
        if (!$product) {
            return ['ids' => [], 'options' => null];
        }
        $ids = [];
        $options = [];
        foreach ($product->optionGroups as $group) {
            $first = $group->options->first();
            if ($first) {
                $ids[] = (int) $first->id;
                $options[(int) $first->id] = $first->name;
            }
        }
        return ['ids' => $ids, 'options' => $options ?: null];
    }

    /**
     * Kiểm lại điều kiện trigger của coupon ví TẠI THỜI ĐIỂM DÙNG (spec A2.4) —
     * trước đây chỉ kiểm lúc phát hành (AutoIssueCouponService).
     *
     * @return array ['ok' => bool, 'reason' => ?string, 'message' => ?string]
     */
    public function checkTrigger(Promotion $promo, ?\App\Models\CustomerCoupon $coupon, ?Customer $customer): array
    {
        $ok = ['ok' => true, 'reason' => null, 'message' => null];
        $trigger = $coupon?->issue_trigger;
        if (!$trigger || !$customer) {
            return $ok;
        }
        $fail = fn(string $reason) => [
            'ok' => false,
            'reason' => $reason,
            'message' => self::reasonText($reason, $promo),
        ];
        switch ($trigger) {
            case 'referral_reward':
                // Coupon người mời nhận khi bạn hoàn thành đơn đầu — đã
                // đủ điều kiện lúc phát, không kiểm lại.
                return $ok;
            case 'first_order':
            case 'referral_first_order':
            case 'first_order_platform':
                $hasCompleted = \App\Models\Order::where('customer_id', $customer->id)
                    ->where('status', 'completed')->exists();
                return $hasCompleted ? $fail('TRIGGER_FIRST_ORDER') : $ok;
            case 'birthday':
                $inMonth = $customer->birthday && (int) Carbon::parse($customer->birthday)->format('m') === (int) now()->format('m');
                return $inMonth ? $ok : $fail('TRIGGER_BIRTHDAY');
            case 'referral':
                $hasReferral = \App\Models\Referral::where('status', 'completed')
                    ->where(function ($q) use ($customer) {
                        $q->where('referrer_id', $customer->id)->orWhere('referred_id', $customer->id);
                    })->exists();
                return $hasReferral ? $ok : $fail('TRIGGER_REFERRAL');
            case 'next_order':
                $hasCompleted = \App\Models\Order::where('customer_id', $customer->id)
                    ->where('status', 'completed')->exists();
                return $hasCompleted ? $ok : $fail('TRIGGER_NEXT_ORDER');
            default:
                // stamp / inactive / manual...: điều kiện đã chốt lúc phát hành, không kiểm lại
                return $ok;
        }
    }
}
