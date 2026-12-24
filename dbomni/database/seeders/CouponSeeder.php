<?php

namespace Database\Seeders;

use App\Models\Promotion;
use Illuminate\Database\Seeder;

// SPEC-02: Seed bộ coupon CP-01→CP-11.
// Bộ gọn Đại Vương chốt 22/12/2026: CP-01/02/11 coupon Mua 1 tặng 1
// (tặng chính món đang mua), CP-03 tích tem + CP-07 sinh nhật quà cố
// định, CP-04/05/06/08/09/10 tạm tắt. Mọi tham số nằm trong DB
// (value, auto_config) — code chỉ đọc, KHÔNG hardcode số. Chạy seed
// trên production phải trình ngài kiểm cấu hình trước khi bật.
class CouponSeeder extends Seeder
{
    public function run(): void
    {
        $coupons = [
            [
                'code' => 'CP-01',
                'name' => 'Mua 1 tặng 1 — đơn đầu tiên',
                'type' => 'bogo',
                'coupon_type' => 'bogo',
                'value' => 0,
                'max_discount_amount' => null,
                'is_active' => true,
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'first_order',
                    'gift_mode' => 'same_item',
                    'buy_quantity' => 1,
                    'require_phone_linked' => true,
                    'valid_days' => 7,
                    'max_per_customer' => 1,
                    'description' => 'Coupon Mua 1 tặng 1 cho đơn đầu tiên: mua 1 món, tặng thêm 1 món chính món bạn đang mua.',
                    'terms' => 'Chỉ dùng cho đơn đầu tiên, mỗi khách mới nhận 1 coupon đơn đầu. Mỗi đơn tối đa 1 coupon, không cộng dồn với ưu đãi khác. Cần liên kết số điện thoại. Hạn dùng ghi trên coupon trong Ví ưu đãi.',
                ],
            ],
            [
                'code' => 'CP-02',
                'name' => 'Rủ bạn — cả hai Mua 1 tặng 1',
                'type' => 'bogo',
                'coupon_type' => 'bogo',
                'value' => 0,
                'max_discount_amount' => null,
                'is_active' => true,
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'referral',
                    'gift_mode' => 'same_item',
                    'buy_quantity' => 1,
                    'require_phone_linked' => true,
                    'description' => 'Bạn mới nhận coupon Mua 1 tặng 1 cho đơn đầu tiên. Khi bạn hoàn thành đơn đầu, người mời cũng nhận coupon Mua 1 tặng 1. Món tặng là chính món đang mua.',
                    'terms' => 'Mỗi khách mới chỉ nhận 1 coupon đơn đầu. Mỗi đơn tối đa 1 coupon, không cộng dồn với ưu đãi khác. Cần liên kết số điện thoại. Hạn dùng ghi trên coupon trong Ví ưu đãi.',
                    'valid_days' => 30,
                    'max_per_customer' => 10,
                    // Đợt CP-11 (2026-11-25, spec mục 5): trần 5 coupon/
                    // người/tháng — đã áp trên máy thật 29/10, nay ghi vào
                    // seeder để nạp lại không mất trần.
                    'max_per_month' => 5,
                    'referral_min_order' => 50000,
                ],
            ],
            [
                'code' => 'CP-03',
                'name' => 'Tích tem đổi quà — tặng món cố định',
                'type' => 'gift',
                'coupon_type' => 'stamp',
                'value' => 0,
                'max_discount_amount' => 45000,
                'is_active' => true,
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'stamp',
                    'gift_mode' => 'fixed',
                    'description' => 'Tích đủ tem, nhận coupon tặng 1 món cố định do quán chọn (ghi rõ trên coupon).',
                    'terms' => 'Mỗi đơn hoàn thành đủ số cốc tối thiểu được 1 tem. Mỗi đơn tối đa 1 coupon, không cộng dồn với ưu đãi khác. Hạn dùng ghi trên coupon trong Ví ưu đãi.',
                    'valid_days' => 30,
                    'window_days' => 30, // SPEC-02: cửa sổ tính tem (ngày)
                    'min_cups_per_order' => 1,
                    'stamps_required' => 5,
                    'max_gift_value' => 45000,
                    // Mốc merch: [số tem => quà]
                    'merch_tiers' => [
                        ['stamps' => 15, 'gift' => 'Túi canvas'],
                        ['stamps' => 30, 'gift' => 'Ly sứ'],
                    ],
                ],
            ],
            [
                'code' => 'CP-04',
                'name' => 'Deal bữa sáng',
                'type' => 'percent',
                'value' => 30,
                'max_discount_amount' => 25000,
                'is_active' => false, // Tạm tắt theo bộ gọn chốt 22/12/2026
                'channels' => ['online'],
                'time_from' => '07:00',
                'time_to' => '09:00',
                'days_of_week' => [2, 3, 4], // T3-T5
                'auto_config' => [
                    'trigger' => 'manual', // khách tự lấy trong ví
                    'valid_days' => 1,
                    'max_per_customer' => 100,
                ],
            ],
            [
                'code' => 'CP-05',
                'name' => 'Deal trà chiều',
                'type' => 'percent',
                'value' => 25,
                'max_discount_amount' => 25000,
                'is_active' => false, // Tạm tắt theo bộ gọn chốt 22/12/2026
                'channels' => ['online'],
                'time_from' => '14:00',
                'time_to' => '17:00',
                'days_of_week' => [2, 3, 4], // T3-T5
                'auto_config' => [
                    'trigger' => 'manual',
                    'valid_days' => 1,
                    'max_per_customer' => 100,
                ],
            ],
            [
                'code' => 'CP-06',
                'name' => '"Nhớ bạn"',
                'type' => 'percent',
                'value' => 40,
                'max_discount_amount' => 35000,
                'is_active' => false, // Tạm tắt theo bộ gọn chốt 22/12/2026
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'inactive',
                    'valid_days' => 3, // 72h
                    'max_per_customer' => 12, // tối đa 1 lần/tháng
                    'inactive_days' => 14,
                    // Đợt CP-11 (2026-11-25, spec mục 3.2): nhịp khách mới
                    // — lượt quét riêng chạy trước lượt thường, Admin sửa
                    // được, code không hardcode.
                    'new_customer_inactive_days' => 10,
                    'new_customer_window_days' => 30,
                ],
            ],
            [
                'code' => 'CP-07',
                'name' => 'Sinh nhật — tặng món cố định',
                'type' => 'gift',
                'coupon_type' => 'gift',
                'value' => 0,
                'max_discount_amount' => 55000,
                'is_active' => true,
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'birthday',
                    'gift_mode' => 'fixed',
                    'description' => 'Coupon sinh nhật tặng 1 món cố định do quán chọn (ghi rõ trên coupon), dùng trong tháng sinh nhật.',
                    'terms' => 'Mỗi đơn tối đa 1 coupon, không cộng dồn với ưu đãi khác. Hạn dùng ghi trên coupon trong Ví ưu đãi.',
                    'valid_days' => 30, // trong tháng sinh nhật
                    'max_per_customer' => 1,
                    'max_gift_value' => 55000,
                ],
            ],
            [
                'code' => 'CP-08',
                'name' => 'Thử món mới',
                'type' => 'percent',
                'value' => 20,
                // Đợt CP-11 (2026-11-25, spec mục 5): bổ sung trần 20K —
                // trước đây trống là lỗ hổng cấu hình của bộ 10.
                'max_discount_amount' => 20000,
                'is_active' => false, // Tạm tắt theo bộ gọn chốt 22/12/2026
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'new_product',
                    'valid_days' => 7,
                    'max_per_customer' => 5,
                    // SKU món mới + nhóm món tương tự do Admin chọn
                    'new_product_ids' => [],
                    'target_category_ids' => [],
                ],
            ],
            [
                'code' => 'CP-09',
                'name' => 'BOGO moment',
                'type' => 'bogo',
                'coupon_type' => 'bogo',
                'value' => 0,
                'is_active' => false, // Tạm tắt theo bộ gọn chốt 22/12/2026
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'manual', // Admin tạo đợt
                    'valid_days' => 3,
                    'max_per_customer' => 10,
                    'max_campaigns_per_quarter' => 2, // chặn đợt thứ 3
                    'gift_mode' => 'same_item',
                    'buy_quantity' => 1,
                    'description' => 'Mua 1 tặng 1 chính món đang mua trong đợt BOGO.',
                    'terms' => 'Mỗi đơn tối đa 1 coupon, không cộng dồn với ưu đãi khác. Hạn dùng ghi trên coupon trong Ví ưu đãi.',
                ],
            ],
            [
                'code' => 'CP-10',
                'name' => 'Coupon hóa đơn kế tiếp',
                'type' => 'percent',
                // Đợt CP-11 (2026-11-25, đính chính B3/B5): GIỮ 15%
                // (đề xuất hạ 10% đã rút lại) + trần chung 20K + khóa
                // trần tổng chồng trợ ship 25K cho luật trần động mục 4.
                'value' => 15,
                'max_discount_amount' => 20000,
                'is_active' => false, // Tạm tắt theo bộ gọn chốt 22/12/2026
                'channels' => ['online'], // chỉ Mini App (quy tắc #4)
                'auto_config' => [
                    'trigger' => 'next_order',
                    'valid_days' => 7,
                    'max_per_customer' => 100,
                    'stack_ship_total_cap' => 25000,
                ],
            ],
            [
                // Bộ gọn 22/12/2026: CP-11 đổi từ hỗ trợ phí giao sang
                // coupon Mua 1 tặng 1 đơn đầu cho khách từ sàn (QR bao
                // bì SRCBAOBI), phát vào ví như CP-01/CP-02.
                'code' => 'CP-11',
                'name' => 'Mua 1 tặng 1 — đơn đầu từ sàn',
                'type' => 'bogo',
                'coupon_type' => 'bogo',
                'value' => 0,
                'max_discount_amount' => null,
                'is_active' => true,
                'channels' => ['online'],
                'auto_config' => [
                    'trigger' => 'first_order_platform',
                    'gift_mode' => 'same_item',
                    'buy_quantity' => 1,
                    'require_phone_linked' => true,
                    'first_order_only' => true,
                    'acq_source_required' => 'SRCBAOBI',
                    'valid_days' => 7,
                    'max_per_customer' => 1,
                    'description' => 'Coupon Mua 1 tặng 1 cho đơn đầu tiên của khách đến từ sàn: mua 1 món, tặng thêm 1 món chính món bạn đang mua.',
                    'terms' => 'Chỉ dùng cho đơn đầu tiên, mỗi khách mới nhận 1 coupon đơn đầu. Mỗi đơn tối đa 1 coupon, không cộng dồn với ưu đãi khác. Cần liên kết số điện thoại. Hạn dùng ghi trên coupon trong Ví ưu đãi.',
                ],
            ],
        ];

        // Đợt CP-11 (2026-11-25, spec mục 5): NẠP LẠI KHÔNG HỒI QUY —
        // updateOrCreate ghi đè toàn bộ auto_config sẽ làm mất dữ kiện
        // Admin đã cài trên máy thật. Luật hợp nhất: khóa seeder khai thì
        // seeder làm chủ; các khóa thuộc quyền Admin chọn (danh sách món
        // quà/món mới/món mua-tặng) giữ nguyên giá trị đang sống trong DB.
        $adminKeys = ['gift_product_ids', 'new_product_ids', 'target_category_ids', 'buy_product_id', 'gift_product_id'];
        foreach ($coupons as $c) {
            $existing = Promotion::where('code', $c['code'])->first();
            if ($existing && !empty($c['auto_config'])) {
                $merged = array_merge($existing->auto_config ?? [], $c['auto_config']);
                foreach ($adminKeys as $k) {
                    if (array_key_exists($k, $existing->auto_config ?? [])) {
                        $merged[$k] = $existing->auto_config[$k];
                    }
                }
                $c['auto_config'] = $merged;
            }
            Promotion::updateOrCreate(
                ['code' => $c['code']],
                $c
            );
        }
    }
}
