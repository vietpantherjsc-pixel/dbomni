<?php

namespace App\Support;

use App\Models\Customer;
use Illuminate\Database\Eloquent\Builder;

// Đợt 3 mục B (NĐ13): cổng đồng ý B tại đường gửi tin tiếp thị. Mọi
// đường gửi khuyến mại tương lai (OA broadcast/ZNS/tin sự kiện) BẮT
// BUỘC lọc qua eligibleQuery()/scope marketingEligible và ghi log số
// bị loại. Thông báo vận hành đơn của chính khách không qua cổng này.
class MarketingConsent
{
    public static function eligibleQuery(): Builder
    {
        return Customer::query()
            ->whereNotNull('marketing_consent_at')
            ->whereNull('marketing_consent_revoked_at')
            ->whereNull('anonymized_at');
    }

    public static function isEligible(Customer $customer): bool
    {
        return !empty($customer->marketing_consent_at)
            && empty($customer->marketing_consent_revoked_at)
            && empty($customer->anonymized_at);
    }
}
