<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\MembershipTier;
use App\Models\Setting;
use App\Support\ConfigChangeLogger; // N-5: log đổi ngưỡng hạng + giá trị điểm
use App\Support\CatalogCache; // Spec bìa-theo-hạng §MY: đổi hạng (gồm bìa Ban Mai) phải xóa đệm shop-info ngay
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// Gói 5 (2026-10-05): Hạng thành viên + cấu hình quy đổi điểm.
class MembershipTierController extends Controller
{
    public function index(): JsonResponse
    {
        $tiers = MembershipTier::withCount('customers')->orderBy('sort_order')->get();
        return response()->json([
            'success' => true,
            'data' => $tiers,
            // Giữ tương thích ngược (key cũ ngừng dùng cho trừ điểm từ Loyalty 2.0)
            'redeem_config' => [
                'points' => (int) Setting::get('points_redeem_points', 10),
                'amount' => (float) Setting::get('points_redeem_amount', 1000),
            ],
            // Loyalty 2.0: cấu hình toàn cục (spec mục 1.5) + Double Days + coupon chào hạng
            'loyalty_config' => $this->loyaltyConfig(),
        ]);
    }

    /** Đọc toàn bộ cấu hình Loyalty từ settings kèm mặc định theo spec. */
    private function loyaltyConfig(): array
    {
        $dd = \App\Services\LoyaltyService::doublePointsSettings();
        $ch = \App\Services\LoyaltyService::channelPointsSettings();
        return [
            'tier_window_days' => (int) Setting::get('tier_window_days', 60),
            'tier_downgrade_notice_days' => (int) Setting::get('tier_downgrade_notice_days', 10),
            'tier_grace_first_cycle' => filter_var(Setting::get('tier_grace_first_cycle', '1'), FILTER_VALIDATE_BOOLEAN),
            'points_expire_months' => (int) Setting::get('points_expire_months', 12),
            'points_expiry_warn_days' => (int) Setting::get('points_expiry_warn_days', 30),
            'points_point_value' => (int) Setting::get('points_point_value', 100),
            'tier_up_promotion_id' => Setting::get('tier_up_promotion_id') ? (int) Setting::get('tier_up_promotion_id') : null,
            // Fix L1 (2026-10-21): khóa MỚI double_points_* (đọc qua helper có fallback khóa cũ)
            'double_points_enabled' => $dd['enabled'],
            'double_points_start' => $dd['start'],
            'double_points_end' => $dd['end'],
            'double_points_multiplier' => $dd['multiplier'],
            // Chênh hệ số tích điểm theo kênh (2026-10-28): công tắc + hệ số sàn + danh sách kênh riêng
            'points_channel_multiplier_enabled' => $ch['enabled'],
            'points_platform_multiplier' => $ch['platform_multiplier'],
            'points_own_channels' => implode(', ', $ch['own_channels']),
            // Hệ số theo từng kênh (2026-11-04, spec mục 1 + 4): quy tắc JSON
            // (đã suy từ khóa cũ khi chưa từng lưu mới) + hệ số mặc định +
            // danh sách kênh để Admin dựng bảng: price_lists đang active +
            // 3 mã đặc thù không có ở đó (zalo/pos/dbomni), khớp mã lowercase.
            'points_channel_rules' => $ch['rules'],
            'points_channel_default_factor' => $ch['default_factor'],
            'points_channels' => $this->channelRuleSources(),
        ];
    }

    /** Nguồn dòng bảng quy tắc theo kênh (spec mục 4). */
    private function channelRuleSources(): array
    {
        $channels = [];
        foreach (\App\Models\PriceList::where('is_active', true)->orderBy('sort_order')->orderBy('id')->get(['code', 'name', 'category']) as $pl) {
            $code = strtolower(trim((string) $pl->code));
            // F1b (2026-11-05): khử trùng theo alias như F1 — mã bảng giá
            // 'online' gập về kênh chuẩn 'zalo', danh sách nguồn chỉ còn
            // MỘT dòng Zalo Mini App (trước đây liệt kê cả hai dòng).
            if ($code === 'online') {
                $code = 'zalo';
            }
            if ($code === '' || isset($channels[$code])) {
                continue;
            }
            $channels[$code] = ['code' => $code, 'name' => (string) $pl->name, 'category' => (string) ($pl->category ?? '')];
        }
        foreach (['zalo' => ['Zalo Mini App', 'online'], 'pos' => ['Tại quầy (POS)', 'store'], 'dbomni' => ['DBOMNI', 'store']] as $code => [$name, $category]) {
            if (!isset($channels[$code])) {
                $channels[$code] = ['code' => $code, 'name' => $name, 'category' => $category];
            }
        }
        return array_values($channels);
    }

    /** Lưu cấu hình Loyalty (trang Thẻ thành viên — khu Cấu hình Loyalty). */
    public function updateLoyaltyConfig(Request $request): JsonResponse
    {
        // N-5: chụp giá trị điểm cũ — họ (c) chỉ gồm points_point_value
        // (updateRedeemConfig ngoài phạm vi, không ghi log).
        $oldPointValue = (int) Setting::get('points_point_value', 100);
        $validated = $request->validate([
            'tier_window_days' => 'required|integer|min:1|max:3650',
            'tier_downgrade_notice_days' => 'required|integer|min:0|max:365',
            'tier_grace_first_cycle' => 'required|boolean',
            'points_expire_months' => 'required|integer|min:1|max:120',
            'points_expiry_warn_days' => 'required|integer|min:1|max:365',
            'points_point_value' => 'required|integer|min:0',
            'tier_up_promotion_id' => 'nullable|exists:promotions,id',
            // Fix L1 (2026-10-21): khóa MỚI double_points_* + công tắc bật/tắt riêng
            'double_points_enabled' => 'nullable|boolean',
            'double_points_start' => 'nullable|date',
            'double_points_end' => 'nullable|date|after_or_equal:double_points_start',
            'double_points_multiplier' => 'nullable|numeric|min:1|max:10',
            // Chênh hệ số kênh (2026-10-28): nullable để bản frontend cũ chưa có 3 ô này vẫn lưu được
            'points_channel_multiplier_enabled' => 'nullable|boolean',
            'points_platform_multiplier' => 'nullable|numeric|min:0|max:1',
            'points_own_channels' => 'nullable|string|max:500',
            // Hệ số theo từng kênh (2026-11-04): quy tắc JSON + hệ số mặc định (0–2)
            'points_channel_rules' => 'nullable|array',
            'points_channel_rules.*.enabled' => 'nullable|boolean',
            'points_channel_rules.*.factor' => 'nullable|numeric|min:0|max:2',
            'points_channel_default_factor' => 'nullable|numeric|min:0|max:2',
        ]);
        Setting::set('tier_window_days', $validated['tier_window_days']);
        Setting::set('tier_downgrade_notice_days', $validated['tier_downgrade_notice_days']);
        Setting::set('tier_grace_first_cycle', $validated['tier_grace_first_cycle'] ? '1' : '0');
        Setting::set('points_expire_months', $validated['points_expire_months']);
        Setting::set('points_expiry_warn_days', $validated['points_expiry_warn_days']);
        Setting::set('points_point_value', $validated['points_point_value']);
        Setting::set('tier_up_promotion_id', $validated['tier_up_promotion_id'] ?? '');
        // Fix L1: ghi khóa MỚI double_points_* và XÓA khóa CŨ double_days_* để không còn 2 nguồn
        Setting::set('double_points_enabled', !empty($validated['double_points_enabled']) ? '1' : '0');
        Setting::set('double_points_start', $validated['double_points_start'] ?? '');
        Setting::set('double_points_end', $validated['double_points_end'] ?? '');
        Setting::set('double_points_multiplier', $validated['double_points_multiplier'] ?? '');
        Setting::query()->whereIn('key', ['double_days_start', 'double_days_end', 'double_days_multiplier'])->delete();
        // Chênh hệ số kênh: chỉ ghi khi request có gửi 3 khóa này (frontend mới);
        // chuẩn hóa danh sách kênh riêng: tách dấu phẩy, thường hóa, bỏ trùng.
        if (array_key_exists('points_channel_multiplier_enabled', $validated)) {
            Setting::set('points_channel_multiplier_enabled', !empty($validated['points_channel_multiplier_enabled']) ? '1' : '0');
        }
        if (array_key_exists('points_platform_multiplier', $validated)) {
            Setting::set('points_platform_multiplier', $validated['points_platform_multiplier'] ?? '');
        }
        if (array_key_exists('points_own_channels', $validated)) {
            $ownList = [];
            foreach (explode(',', (string) ($validated['points_own_channels'] ?? '')) as $c) {
                $c = strtolower(trim($c));
                if ($c !== '' && !in_array($c, $ownList, true)) {
                    $ownList[] = $c;
                }
            }
            Setting::set('points_own_channels', implode(',', $ownList));
        }
        // Hệ số theo từng kênh (2026-11-04): chỉ ghi khi request có gửi khóa
        // mới; thiếu khóa → giữ nguyên giá trị đang có, không ghi đè rỗng.
        // Setting::set ép về chuỗi nên quy tắc JSON phải json_encode trước.
        // F1b (2026-11-05) thay cơ chế "lưu cả 2 mã" cũ: nguồn kênh đã khử
        // trùng theo alias nên chỉ còn khóa chuẩn; khóa 'online' lỡ gửi lên
        // (giao diện cũ còn cache) được GẬP về 'zalo' — 'zalo' gửi kèm thì
        // thắng — thay vì nhân đôi sang 'online' như trước.
        if (array_key_exists('points_channel_rules', $validated) && is_array($validated['points_channel_rules'])) {
            $rules = [];
            foreach ($validated['points_channel_rules'] as $code => $rule) {
                $code = strtolower(trim((string) $code));
                if ($code === '' || !is_array($rule)) {
                    continue;
                }
                $rules[$code] = [
                    'enabled' => array_key_exists('enabled', $rule) ? (bool) $rule['enabled'] : true,
                    'factor' => isset($rule['factor']) ? (float) $rule['factor'] : 1.0,
                ];
            }
            if (isset($rules['online'])) {
                if (!isset($rules['zalo'])) {
                    $rules['zalo'] = $rules['online'];
                }
                unset($rules['online']);
            }
            Setting::set('points_channel_rules', json_encode($rules));
        }
        if (array_key_exists('points_channel_default_factor', $validated) && $validated['points_channel_default_factor'] !== null) {
            Setting::set('points_channel_default_factor', $validated['points_channel_default_factor']);
        }
        // N-5: giá trị quy đổi điểm đổi → ghi log (chỉ khi thật sự đổi).
        [$actorId, $actorType, $actorName] = ConfigChangeLogger::actor($request);
        ConfigChangeLogger::log('point_value', 'setting', null, 'Giá trị quy đổi điểm',
            'points_point_value', $oldPointValue, (int) $validated['points_point_value'], $actorId, $actorType, $actorName);
        return response()->json(['success' => true, 'message' => 'Đã lưu cấu hình Loyalty', 'loyalty_config' => $this->loyaltyConfig()]);
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'name' => 'required|string|max:100',
            'code' => 'nullable|string|max:50|unique:membership_tiers,code',
            'min_total_spent' => 'required|numeric|min:0',
            'min_spent_window' => 'nullable|numeric|min:0',
            'keep_spent_window' => 'nullable|numeric|min:0',
            'earn_per_amount' => 'required|numeric|min:1',
            'earn_points' => 'required|integer|min:1',
            'earn_multiplier' => 'nullable|numeric|min:0|max:100',
            'points_discount_pct' => 'nullable|integer|min:0|max:100',
            'benefits' => 'nullable|array',
            'cover_url' => 'nullable|string|max:500', // Spec bìa-theo-hạng 2026-12-02
            'is_default' => 'nullable|boolean',
            'sort_order' => 'nullable|integer|min:0',
        ]);
        $validated['code'] = $validated['code'] ?? \Illuminate\Support\Str::slug($validated['name'], '_');
        $validated['min_spent_window'] = $validated['min_spent_window'] ?? $validated['min_total_spent'];

        if (!empty($validated['is_default'])) {
            MembershipTier::where('is_default', true)->update(['is_default' => false]);
        }

        $tier = MembershipTier::create($validated);
        // N-5: hạng mới → ghi log các ngưỡng (cũ = null; trường rỗng không ghi).
        [$actorId, $actorType, $actorName] = ConfigChangeLogger::actor($request);
        ConfigChangeLogger::logFields('membership_tier', 'membership_tier', (int) $tier->id, $tier->name, [], [
            'min_total_spent' => $validated['min_total_spent'] ?? null,
            'min_spent_window' => $validated['min_spent_window'] ?? null,
            'keep_spent_window' => $validated['keep_spent_window'] ?? null,
            'earn_per_amount' => $validated['earn_per_amount'] ?? null,
            'earn_points' => $validated['earn_points'] ?? null,
            'earn_multiplier' => $validated['earn_multiplier'] ?? null,
        ], $actorId, $actorType, $actorName);
        CatalogCache::bump(); // Đệm shop-info chứa bìa hạng mặc định (khách chưa đăng nhập) — vô hiệu ngay khi lưu hạng.
        return response()->json(['success' => true, 'data' => $tier], 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $tier = MembershipTier::findOrFail($id);
        $validated = $request->validate([
            'name' => 'sometimes|string|max:100',
            'code' => 'nullable|string|max:50|unique:membership_tiers,code,' . $id,
            'min_total_spent' => 'sometimes|numeric|min:0',
            'min_spent_window' => 'nullable|numeric|min:0',
            'keep_spent_window' => 'nullable|numeric|min:0',
            'earn_per_amount' => 'sometimes|numeric|min:1',
            'earn_points' => 'sometimes|integer|min:1',
            'earn_multiplier' => 'nullable|numeric|min:0|max:100',
            'points_discount_pct' => 'nullable|integer|min:0|max:100',
            'benefits' => 'nullable|array',
            'cover_url' => 'nullable|string|max:500', // Spec bìa-theo-hạng 2026-12-02
            'is_default' => 'nullable|boolean',
            'sort_order' => 'nullable|integer|min:0',
        ]);

        if (!empty($validated['is_default'])) {
            MembershipTier::where('is_default', true)->where('id', '!=', $id)->update(['is_default' => false]);
        }

        // N-5: chụp ngưỡng cũ trước khi sửa để ghi diff.
        $old = $tier->only(['min_total_spent', 'min_spent_window', 'keep_spent_window', 'earn_per_amount', 'earn_points', 'earn_multiplier']);
        $tier->update($validated);
        [$actorId, $actorType, $actorName] = ConfigChangeLogger::actor($request);
        ConfigChangeLogger::logFields('membership_tier', 'membership_tier', (int) $tier->id, $tier->name, $old,
            array_intersect_key($validated, array_flip(['min_total_spent', 'min_spent_window', 'keep_spent_window', 'earn_per_amount', 'earn_points', 'earn_multiplier'])),
            $actorId, $actorType, $actorName);
        CatalogCache::bump(); // Đệm shop-info chứa bìa hạng mặc định (khách chưa đăng nhập) — vô hiệu ngay khi lưu hạng.
        return response()->json(['success' => true, 'data' => $tier]);
    }

    public function destroy(int $id): JsonResponse
    {
        $tier = MembershipTier::findOrFail($id);
        if ($tier->customers()->exists()) {
            return response()->json(['success' => false, 'message' => 'Hạng đang có thành viên, không thể xóa.'], 400);
        }
        $tier->delete();
        CatalogCache::bump(); // Đệm shop-info chứa bìa hạng mặc định (khách chưa đăng nhập) — vô hiệu ngay khi lưu hạng.
        return response()->json(['success' => true, 'message' => 'Đã xóa hạng']);
    }

    // Cấu hình quy đổi điểm: X điểm = Y đồng (VD: 10 điểm = 1.000đ)
    public function updateRedeemConfig(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'points' => 'required|integer|min:1',
            'amount' => 'required|numeric|min:1',
        ]);
        Setting::set('points_redeem_points', $validated['points']);
        Setting::set('points_redeem_amount', $validated['amount']);
        return response()->json(['success' => true, 'message' => 'Đã lưu cấu hình quy đổi điểm']);
    }
}
