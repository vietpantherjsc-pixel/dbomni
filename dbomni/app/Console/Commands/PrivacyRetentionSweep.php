<?php

namespace App\Console\Commands;

use App\Models\Customer;
use App\Models\Setting;
use App\Services\CustomerAnonymizer;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;

// Đợt 3 mục B (NĐ13, mục 3.6): quét hết hạn lưu trữ 24 tháng, chạy hằng
// tháng (routes/console.php). Hai pha trong một lần chạy, thứ tự pha 2
// (cờ cũ) trước rồi pha 1 (gắn cờ mới) — khách không bao giờ bị ẩn danh
// ngay kỳ đầu bị gắn cờ, luôn có trọn một kỳ tháng để rà soát/hold.
// Đ-4 đã chốt KHÔNG gửi thông báo trước ẩn danh: móc OA pha 1 chừa sẵn
// nhưng mặc định tắt (khóa settings privacy_retention_oa_notify).
class PrivacyRetentionSweep extends Command
{
    protected $signature = 'privacy:retention-sweep {--dry-run : Chỉ báo cáo, không ghi gì}';

    protected $description = 'NĐ13: gắn cờ hồ sơ khách quá hạn 24 tháng (pha 1), ẩn danh hồ sơ đã gắn cờ kỳ trước vẫn không tương tác (pha 2)';

    public function handle(): int
    {
        $dryRun = (bool) $this->option('dry-run');
        $now = Carbon::now();
        $cutoff = $now->copy()->subMonths(24);
        $sweepPeriod = $now->format('Y-m');

        $anonymized = 0;
        $unflagged = 0;
        $flagged = 0;
        $unflaggedIds = [];

        // Pha 2 — cờ cũ từ kỳ trước: vẫn quá hạn và không tương tác mới
        // sau mốc gắn cờ thì ẩn danh; có tương tác mới sau mốc gắn cờ
        // thì gỡ cờ (đồng hồ 24 tháng chạy lại từ tương tác đó).
        Customer::whereNotNull('retention_flagged_at')
            ->whereNull('anonymized_at')
            ->whereNull('privacy_hold_at')
            ->chunkById(200, function ($customers) use ($dryRun, $cutoff, $sweepPeriod, &$anonymized, &$unflagged, &$unflaggedIds) {
                foreach ($customers as $customer) {
                    $lastInteraction = CustomerAnonymizer::lastInteractionAt($customer);
                    if ($lastInteraction->greaterThan($customer->retention_flagged_at)) {
                        if (!$dryRun) {
                            $customer->retention_flagged_at = null;
                            $customer->save();
                        }
                        $unflagged++;
                        $unflaggedIds[] = $customer->id;
                        continue;
                    }
                    if ($lastInteraction->lessThan($cutoff)) {
                        if (!$dryRun) {
                            CustomerAnonymizer::anonymize($customer, 'retention', null, $sweepPeriod);
                        }
                        $anonymized++;
                    }
                    // Còn cờ mà chưa quá hạn (tương tác cuối nằm giữa mốc
                    // cắt và mốc gắn cờ — dữ kiện lệch kỳ): giữ cờ, kỳ
                    // sau xét lại, không ẩn danh sớm.
                }
            });

        // Pha 1 — gắn cờ mới: quá hạn, chưa gắn cờ, không hold, chưa ẩn
        // danh. Tương tác cuối >= created_at nên hồ sơ tạo sau mốc cắt
        // không thể quá hạn — lọc trước theo created_at cho nhẹ.
        // Khách vừa gỡ cờ ở pha 2 trong chính lần chạy này không gắn lại
        // ngay (tương tác mới của họ được tính trọn một kỳ).
        Customer::whereNull('retention_flagged_at')
            ->whereNull('anonymized_at')
            ->whereNull('privacy_hold_at')
            ->where('created_at', '<', $cutoff)
            ->when($unflaggedIds, fn ($q) => $q->whereNotIn('id', $unflaggedIds))
            ->chunkById(200, function ($customers) use ($dryRun, $now, $cutoff, &$flagged) {
                foreach ($customers as $customer) {
                    if (!CustomerAnonymizer::lastInteractionAt($customer)->lessThan($cutoff)) {
                        continue;
                    }
                    if (!$dryRun) {
                        $customer->retention_flagged_at = $now;
                        $customer->save();
                        $this->notifyFlaggedViaOa($customer);
                    }
                    $flagged++;
                }
            });

        $held = Customer::whereNotNull('privacy_hold_at')
            ->whereNull('anonymized_at')
            ->count();

        $prefix = $dryRun ? '[dry-run] ' : '';
        $this->info($prefix . "Quét hết hạn kỳ {$sweepPeriod} (mốc cắt {$cutoff->toDateTimeString()}):");
        $this->info($prefix . "- Pha 2: ẩn danh {$anonymized} hồ sơ, gỡ cờ {$unflagged} hồ sơ có tương tác mới.");
        $this->info($prefix . "- Pha 1: gắn cờ mới {$flagged} hồ sơ quá hạn 24 tháng.");
        $this->info($prefix . "- Privacy hold bỏ qua: {$held} hồ sơ.");

        return 0;
    }

    /**
     * Móc thông báo OA trước ẩn danh (pha 1) — Đ-4 Đại Vương đã chốt
     * KHÔNG gửi tin riêng cho khách im lặng 24 tháng, chính sách công
     * bố là đủ. Mặc định tắt; chỉ khi khóa settings
     * privacy_retention_oa_notify bật mới vào đây, và hiện chưa có
     * đường gửi nào được kích hoạt (ghi log để không im lặng nuốt cờ).
     */
    private function notifyFlaggedViaOa(Customer $customer): void
    {
        if (!filter_var(Setting::get('privacy_retention_oa_notify', false), FILTER_VALIDATE_BOOLEAN)) {
            return;
        }
        Log::info('privacy:retention-sweep móc OA pha 1 đang bật nhưng chưa kích hoạt gửi (Đ-4).', [
            'customer_id' => $customer->id,
        ]);
    }
}
