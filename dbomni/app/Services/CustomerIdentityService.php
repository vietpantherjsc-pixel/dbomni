<?php

namespace App\Services;

use App\Models\Customer;

// Spec KM điều kiện chống mã (2026-10-21) — Phần B: định danh khách cho các endpoint
// quyền lợi (ví coupon, điểm, hạng). KHÔNG tin customer_id trần từ client nữa.
// Audit 2026-10-23 BM-02: BỎ nhánh zalo_id trần — zalo_id là định danh công khai,
// không phải bằng chứng sở hữu; client gửi zalo_id của người khác là xem/tiêu được
// điểm + ví của họ.
//
// Đợt 3 (Đại Vương chốt 2026-12-12): BỎ HẲN cặp SĐT + member_code làm chứng
// thực ở mọi điểm — mã TV chỉ còn vai trò mã giới thiệu/hiển thị thành viên.
// Luật duy nhất còn lại: token phiên (Bearer, bảng customer_sessions) phát
// hành từ đăng nhập Zalo hoặc SĐT + mật khẩu.
class CustomerIdentityService
{
    /**
     * Tìm khách ĐÃ XÁC THỰC từ token phiên (header Authorization: Bearer).
     * Trả null khi không có token hợp lệ — caller tự quyết định chặn hay
     * cho qua như khách vãng lai. $params giữ trong chữ ký cho các caller
     * hiện hữu, không còn được dùng làm chứng thực.
     */
    public static function verifiedCustomer(array $params): ?Customer
    {
        return CustomerSessionService::resolveFromToken(request()->bearerToken());
    }

    /**
     * Khách $customer có phải người đã xác thực không (dùng trong store():
     * khách tra theo SĐT gõ tay, quyền lợi chỉ cấp khi phiên token thuộc
     * đúng khách này).
     */
    public static function matches(Customer $customer, array $params): bool
    {
        $tokenCustomer = CustomerSessionService::resolveFromToken(request()->bearerToken());
        return $tokenCustomer && (int) $tokenCustomer->id === (int) $customer->id;
    }
}
