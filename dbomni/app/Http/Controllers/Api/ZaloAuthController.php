<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\MembershipTier;
use App\Services\ConsentRecorder;
use App\Services\CustomerSessionService;
use App\Services\ZaloAuthService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

// Spec P4-P5 (khắc phục kiểm duyệt Zalo): định danh user Zalo phía server.
// Mini App gửi access_token (từ zmp-sdk) → server đổi qua graph.zalo.me kèm appsecret_proof
// → xác thực user → link với customers theo SĐT/zalo_id (ưu tiên SĐT đã có).
// App Secret chỉ nằm trong .env (ZALO_APP_SECRET), TUYỆT ĐỐI không commit.
class ZaloAuthController extends Controller
{
    public function auth(Request $request): JsonResponse
    {
        $v = $request->validate([
            'access_token' => 'required|string',
            'phone' => 'nullable|string|max:20', // SĐT từ getPhoneNumber (đã mã hóa/giải mã ở client)
            'phone_token' => 'nullable|string', // Token SĐT mã hóa từ zmp-sdk getPhoneNumber
            'name' => 'nullable|string|max:150',
            'avatar' => 'nullable|string|max:500',
            // Spec đăng ký Zalo B §3.3: mã mời từ ?ref= đã lưu ở thiết bị — chỉ gắn khi tạo mới.
            'referred_by' => 'nullable|string|max:20',
            // Spec CP-11 (2026-11-25, mục 2.2/2.3): mã nguồn ngoại tuyến
            // (tiền tố SRC, kho zm_acq phía app) — kênh RIÊNG với mã mời,
            // chỉ ghi khi tạo khách mới, không bao giờ ghi đè.
            'acq_source' => 'nullable|string|max:50',
            // Vá kiểm chứng đồng ý NĐ13 phía server (2026-11-12): cờ đồng ý
            // client gửi từ ô tick ConsentCheck — cùng tên trường
            // consent_agreed như đường đặt đơn. Chỉ bắt buộc khi TẠO MỚI
            // (cổng ở dưới); khách cũ đăng nhập lại không cần.
            'consent_agreed' => 'nullable|boolean',
            // Đợt 3 mục B (NĐ13): ô B tiếp thị tách riêng (mặc định tắt,
            // không tích sẵn) + phiên bản chính sách khách đã thấy để
            // ghi vào sổ vết. Nguồn minigame khi tạo tài khoản qua game.
            'marketing_consent' => 'nullable|boolean',
            'policy_version' => 'nullable|string|max:50',
            'consent_source' => 'nullable|in:zalo_register,minigame',
        ]);

        // Spec đăng nhập SĐT + mật khẩu §4: đổi token + lấy SĐT đã xác thực
        // qua service dùng chung với /customer/password/zalo-set.
        $verified = ZaloAuthService::verifyTokens($v['access_token'], $v['phone_token'] ?? null, 'auth');
        if (!$verified['ok']) {
            return response()->json(['success' => false, 'message' => $verified['message']], $verified['status']);
        }
        $me = $verified['me'];
        $zaloId = $verified['zalo_id'];
        $verifiedPhone = $verified['verified_phone'];

        // Link customer: (1) theo zalo_id đã liên kết; (2) theo SĐT ĐÃ XÁC THỰC; (3) tạo mới.
        $customer = Customer::where('zalo_id', $zaloId)->first();
        if (!$customer && $verifiedPhone !== '') {
            $customer = Customer::where('phone', $verifiedPhone)->first();
            if ($customer && (string) $customer->zalo_id !== $zaloId) {
                // SĐT đã qua xác thực Zalo là neo định danh: gán/đổi zalo_id theo
                // người đang giữ SĐT đã xác thực (kể cả trường hợp thuê bao đổi chủ).
                $customer->update(['zalo_id' => $zaloId]);
            }
        }
        // Vá kiểm chứng đồng ý NĐ13 phía server (Đại Vương chốt 2026-11-12):
        // sắp TẠO TÀI KHOẢN MỚI thì payload bắt buộc mang cờ consent_agreed
        // hợp lệ — trước đây server tự đóng dấu consent_agreed_at mà không
        // kiểm chứng, ô tick phía client là cổng duy nhất (gọi thẳng API
        // vẫn tạo được tài khoản kèm mốc đồng ý giả). Nhất quán với đường
        // đặt đơn (422 consent_required). Khách cũ đã khớp ở trên: không
        // kiểm lại, không chặn, không ghi đè mốc đồng ý đã có.
        // Thứ tự kiểm: đồng ý TRƯỚC quyền SĐT — chưa đồng ý thì không đi tiếp.
        if (!$customer && empty($v['consent_agreed'])) {
            return response()->json([
                'success' => false,
                'code' => 'consent_required',
                'message' => 'Bạn cần đồng ý cho Daybreak xử lý dữ liệu cá nhân theo Nghị định 13/2023 để tạo tài khoản.',
            ], 422);
        }
        // Vá khẩn 22/12/2026 (Zalo từ chối Version 8, chính sách 6.5 +
        // authen-user): định danh mặc định là Zalo ID qua access token —
        // tạo tài khoản thành viên KHÔNG bắt cấp SĐT nữa (bỏ cổng B3 cũ).
        // SĐT chỉ liên kết sau đăng nhập ở chức năng "Liên kết tài khoản"
        // (linkAccount bên dưới) hoặc đúng ngữ cảnh đặt hàng.
        // Đợt 3 mục B: nguồn sự kiện đồng ý (minigame khi tạo tài khoản
        // qua game, còn lại zalo_register).
        $consentSource = $v['consent_source'] ?? 'zalo_register';
        if (!$customer) {
            // F2 (đã kiểm chứng tĩnh — xem báo cáo gói): nhánh cũ tạo khách mà không
            // truyền member_code, trong khi cột là NOT NULL UNIQUE không giá trị mặc
            // định → MySQL strict ném 1364. Nay tạo đầy đủ như mọi đường tạo khách khác.
            // Đợt 3 mục B: tạo hồ sơ + ghi sự kiện A (+B nếu tích) cùng
            // transaction qua ConsentRecorder — thiếu A đã bị cổng 422 ở
            // trên chặn kể cả khi tích B.
            $customer = DB::transaction(function () use ($v, $verifiedPhone, $zaloId, $me, $consentSource) {
                $tier = MembershipTier::where('is_default', true)->first()
                    ?? MembershipTier::orderBy('sort_order')->first();
                $created = Customer::create([
                    'phone' => $verifiedPhone !== '' ? $verifiedPhone : null,
                    'name' => $v['name'] ?? ($me['name'] ?? 'Khách Zalo'),
                    'zalo_id' => $zaloId,
                    'avatar' => $v['avatar'] ?? ($me['picture']['data']['url'] ?? null),
                    'member_code' => $this->generateMemberCode(),
                    'membership_tier_id' => $tier?->id,
                    'referred_by' => $v['referred_by'] ?? null,
                    // Spec CP-11: nguồn chỉ nhận khi mang tiền tố SRC (đúng
                    // namespace ngoại tuyến) — giá trị lạ bỏ qua, không lưu.
                    'acq_source' => (isset($v['acq_source']) && str_starts_with(strtoupper($v['acq_source']), 'SRC'))
                        ? strtoupper($v['acq_source'])
                        : null,
                ]);
                ConsentRecorder::grantMembership($created, $consentSource, $v['policy_version'] ?? null);
                if (!empty($v['marketing_consent'])) {
                    ConsentRecorder::grantMarketing($created, $consentSource, $v['policy_version'] ?? null);
                }
                return $created;
            });
        } else {
            $updates = [];
            if (!$customer->zalo_id) $updates['zalo_id'] = $zaloId;
            if (empty($customer->phone) && $verifiedPhone !== '') $updates['phone'] = $verifiedPhone;
            if (empty($customer->avatar) && !empty($v['avatar'])) $updates['avatar'] = $v['avatar'];
            // Vá tên "Khách Zalo" (2026-11-25): hồ sơ tạo trước khi app
            // xin quyền đọc profile mang tên dự phòng 'Khách Zalo' (hoặc
            // rỗng) — lần đăng nhập này có tên thật (payload client ưu
            // tiên, graph /me dự phòng) thì tự vá. CHỈ vá khi tên đang
            // là placeholder/rỗng: tên thật của khách hay tên Admin đã
            // sửa tuyệt đối không bị ghi đè.
            $realName = $v['name'] ?? ($me['name'] ?? null);
            if ((empty($customer->name) || $customer->name === 'Khách Zalo')
                && !empty($realName) && $realName !== 'Khách Zalo') {
                $updates['name'] = $realName;
            }
            if ($updates) $customer->update($updates);
            // Đợt 3 mục B: khách cũ chưa có mốc A (import/tạo tay đời cũ)
            // mang cờ đồng ý → đóng dấu + sự kiện; đã có mốc thì no-op
            // (khách pos_verbal giữ cờ chờ xác nhận, nâng nguồn ở endpoint
            // consent/confirm — không tự nâng tại đăng nhập). Tích B thì
            // cấp B; không tích không bao giờ tự rút B.
            if (!empty($v['consent_agreed'])) {
                ConsentRecorder::grantMembership($customer, $consentSource, $v['policy_version'] ?? null);
            }
            // B chỉ cấp khi A đã hiệu lực (tích B mà chưa đồng ý A thì
            // không sinh đồng ý tiếp thị đứng một mình).
            if (!empty($v['marketing_consent']) && !empty($customer->consent_agreed_at)) {
                ConsentRecorder::grantMarketing($customer, $consentSource, $v['policy_version'] ?? null);
            }
        }

        // F3 (§5.2): mã IMP coi như đã lộ theo thiết kế — ngay khi chủ tài khoản
        // chứng minh danh tính lần đầu qua Zalo, xoay sang mã ngẫu nhiên, mã cũ chết tại chỗ.
        // (Tài khoản đã tồn tại không bị sửa referred_by — không chiếm công mời ngược.)
        $codeRotated = false;
        if (!$customer->wasRecentlyCreated
            && is_string($customer->member_code)
            && str_starts_with($customer->member_code, 'IMP')) {
            $customer->update(['member_code' => $this->generateMemberCode()]);
            $codeRotated = true;
        }

        // Spec đăng nhập SĐT + mật khẩu §3.1/§3.4: mọi đăng nhập thành công
        // đều phát hành 1 token phiên (180 ngày); member_code vẫn trả để
        // HIỂN THỊ (thẻ thành viên, QR) — client bản mới không được lưu nó
        // làm chứng thực nữa.
        $issued = CustomerSessionService::issue($customer, 'zalo', $request);
        return response()->json(['success' => true, 'data' => [
            'customer_id' => $customer->id,
            'member_code' => $customer->member_code,
            'phone' => $customer->phone,
            'name' => $customer->name,
            'zalo_id' => $zaloId,
            // Spec §3.4: client dựa vào 2 cờ để chọn màn chào mừng/thông báo mã mới.
            'is_new' => $customer->wasRecentlyCreated,
            'code_rotated' => $codeRotated,
            'session_token' => $issued['token'],
            'session_expires_at' => $issued['expires_at']->toIso8601String(),
            'has_password' => !empty($customer->password_hash),
            'phone_linked' => !empty($customer->phone),
            // Đợt 3 mục B: client hiện màn xác nhận 1 chạm nếu khách
            // pos_verbal chưa tự xác nhận (Đ-2).
            'consent_confirm_pending' => $customer->consentConfirmPending(),
            'marketing_consent' => \App\Support\MarketingConsent::isEligible($customer),
        ]]);
    }


    /**
     * POST /api/online/customer/link-account — "Liên kết tài khoản"
     * (chính sách kiểm duyệt Zalo 6.5, vá khẩn 22/12/2026): CHỈ chạy sau
     * khi khách đã đăng nhập thành công (token phiên). Khách cấp quyền SĐT
     * Zalo tại đây; server xác thực phone_token phía server rồi gắn SĐT +
     * zalo_id vào đúng tài khoản đang đăng nhập. Nếu SĐT đã thuộc một hồ
     * sơ có sẵn chưa gắn Zalo (khách tạo tại quầy/mật khẩu) thì gộp hồ sơ
     * hiện tại vào hồ sơ đó (điểm/đơn/coupon đi theo, không mất quyền lợi,
     * không sinh khách trùng) và phát hành phiên mới cho hồ sơ đích.
     */
    public function linkAccount(Request $request): JsonResponse
    {
        $customer = CustomerSessionService::resolveFromToken($request->bearerToken());
        if (!$customer) {
            return response()->json([
                'success' => false,
                'code' => 'unauthenticated',
                'message' => 'Bạn cần đăng nhập trước khi liên kết tài khoản.',
            ], 401);
        }
        $v = $request->validate([
            'access_token' => 'required|string',
            'phone_token' => 'required|string',
        ]);
        $verified = ZaloAuthService::verifyTokens($v['access_token'], $v['phone_token'], 'link-account');
        if (!$verified['ok']) {
            return response()->json(['success' => false, 'message' => $verified['message']], $verified['status']);
        }
        $zaloId = $verified['zalo_id'];
        $verifiedPhone = $verified['verified_phone'];
        if ($verifiedPhone === '') {
            return response()->json([
                'success' => false,
                'code' => 'phone_permission_required',
                'message' => 'Quán chưa nhận được số điện thoại từ Zalo. Bạn bấm Cho phép khi Zalo hỏi rồi thử lại nhé.',
            ], 422);
        }
        // Tài khoản đang đăng nhập đã gắn Zalo khác → không tự đổi chủ.
        if (!empty($customer->zalo_id) && (string) $customer->zalo_id !== $zaloId) {
            return response()->json([
                'success' => false,
                'code' => 'zalo_conflict',
                'message' => 'Tài khoản này đã liên kết với một tài khoản Zalo khác. Liên hệ quán để được hỗ trợ nhé.',
            ], 409);
        }
        $owner = Customer::where('phone', $verifiedPhone)->first();
        if ($owner && (int) $owner->id !== (int) $customer->id
            && !empty($owner->zalo_id) && (string) $owner->zalo_id !== $zaloId) {
            return response()->json([
                'success' => false,
                'code' => 'zalo_conflict',
                'message' => 'Số điện thoại này đã liên kết với một tài khoản Zalo khác. Liên hệ quán để được hỗ trợ gộp tài khoản nhé.',
            ], 409);
        }

        $target = DB::transaction(function () use ($customer, $owner, $verifiedPhone, $zaloId) {
            if (!$owner || (int) $owner->id === (int) $customer->id) {
                $customer->update(['phone' => $verifiedPhone, 'zalo_id' => $zaloId]);
                return $customer->fresh();
            }
            // Gộp hồ sơ hiện tại (thường là hồ sơ chỉ có Zalo ID) vào hồ sơ
            // sẵn có theo SĐT: chuyển mọi dòng gắn customer_id, cộng điểm
            // và tổng chi, giữ mã mời của hồ sơ đích (chưa có thì lấy của
            // hồ sơ nguồn để link đã chia sẻ không chết).
            $tables = [
                'orders', 'customer_coupons', 'point_transactions', 'point_lots',
                'customer_addresses', 'stamps', 'voucher_usages', 'minigame_sessions',
                'consent_events', 'privacy_requests', 'customer_tier_logs',
            ];
            foreach ($tables as $table) {
                if (\Illuminate\Support\Facades\Schema::hasTable($table)
                    && \Illuminate\Support\Facades\Schema::hasColumn($table, 'customer_id')) {
                    DB::table($table)->where('customer_id', $customer->id)
                        ->update(['customer_id' => $owner->id]);
                }
            }
            if (\Illuminate\Support\Facades\Schema::hasTable('referrals')) {
                DB::table('referrals')->where('referrer_id', $customer->id)->update(['referrer_id' => $owner->id]);
                DB::table('referrals')->where('referred_id', $customer->id)->update(['referred_id' => $owner->id]);
            }
            $owner->update([
                'zalo_id' => $zaloId,
                'points' => (int) $owner->points + (int) $customer->points,
                'total_spent' => (float) $owner->total_spent + (float) $customer->total_spent,
                'referral_code' => $owner->referral_code ?: $customer->referral_code,
                'avatar' => $owner->avatar ?: $customer->avatar,
            ]);
            // Phiên của hồ sơ nguồn thu hồi hết; client nhận phiên mới của
            // hồ sơ đích ở đáp dưới đây.
            DB::table('customer_sessions')->where('customer_id', $customer->id)
                ->update(['revoked_at' => now()]);
            $customer->delete();
            return $owner->fresh();
        });

        $issued = CustomerSessionService::issue($target, 'zalo', $request);
        return response()->json(['success' => true, 'data' => [
            'customer_id' => $target->id,
            'member_code' => $target->member_code,
            'phone' => $target->phone,
            'name' => $target->name,
            'zalo_id' => $zaloId,
            'phone_linked' => true,
            'session_token' => $issued['token'],
            'session_expires_at' => $issued['expires_at']->toIso8601String(),
        ]]);
    }

    // Mẫu mã thành viên như CustomerController::generateMemberCode — tiền tố +
    // hậu tố ngẫu nhiên (không số thứ tự, không suy từ SĐT), kiểm trùng vòng lặp.
    private function generateMemberCode(): string
    {
        $prefix = \App\Helpers\CodeGenerator::prefix('member');
        $len = max(4, \App\Helpers\CodeGenerator::digits('member'));
        do {
            $code = $prefix . strtoupper(Str::random($len));
        } while (Customer::where('member_code', $code)->exists());
        return $code;
    }
}
