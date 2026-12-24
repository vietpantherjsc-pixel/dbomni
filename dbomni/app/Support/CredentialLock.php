<?php

namespace App\Support;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

// Đợt 4 mục A (SPEC-DOT4 mục A, Đại Vương chốt theo đề xuất) — MỘT bộ máy
// khóa lũy tiến dùng chung cho 4 loại bí mật: PIN nhân viên (employees,
// tiền tố cột pin) · mật khẩu nhân viên (employees, pw) · mật khẩu Admin
// (users, password) · mật khẩu khách (customers, password). Thay 3 bản sao
// cũ (Cache pin_*/pw_* phía NV + cột cố định 15 phút phía khách).
//
// Ngữ nghĩa:
// - Sai 5 lần liên tiếp → khóa; thời gian khóa leo thang theo SỐ LẦN KHÓA
//   trong cửa sổ 24 giờ: lần 1 = 5 phút, lần 2 = 15, lần 3 = 60, lần 4+
//   = 240 (trần 4 giờ). Hết 24 giờ không khóa → bậc về 0.
// - Đăng nhập đúng xóa bộ đếm sai nhưng KHÔNG xóa bậc leo thang trong
//   ngày (chống kiểu dò 4 lần rồi chờ). Trong lúc khóa, bí mật đúng cũng
//   bị từ chối (caller kiểm isLocked trước khi xét bí mật).
// - Khóa đúng loại bí mật bị dò (PIN/mật khẩu tách nhau như cũ).
// - Trạng thái khóa nằm ở DB (cột {prefix}_failed_attempts/_locked_until/
//   _lock_level/_lock_level_at — migration 000129) nên bền qua restart,
//   xem được và Admin mở tay được. Chiều IP + PIN-only + đổi-mật-khẩu-sai
//   giữ Cache ngắn hạn ở cuối lớp này.
// - Ghi log mỗi lần khóa/mở tay (tài khoản, cổng, IP, bậc) để rà soát.
class CredentialLock
{
    public const MAX_FAILS = 5;

    /** Phút khóa theo bậc (chỉ số 0 = lần khóa 1 trong 24h). */
    public const LOCK_MINUTES_BY_LEVEL = [5, 15, 60, 240];

    /** Cửa sổ leo thang: bậc chỉ tính các lần khóa trong 24 giờ gần nhất. */
    public const LEVEL_WINDOW_HOURS = 24;

    /** Câu báo duy nhất ở cổng công khai — không lộ tài khoản tồn tại/còn mấy lần/phút. */
    public const PUBLIC_FAIL_MESSAGE = 'Thông tin đăng nhập chưa đúng. Nếu đã nhập sai nhiều lần, tài khoản có thể bị tạm khóa — vui lòng thử lại sau ít phút hoặc liên hệ quán/quản lý.';

    // Chiều IP chống dò rải (cổng khách + cổng Admin): 30 lần sai/10 phút
    // trên cùng IP qua mọi tài khoản của cùng cổng → chặn IP 15 phút ở
    // cổng đó. KHÔNG áp pin-verify/qr-login/phone-login tại quán (IP nội
    // bộ dùng chung nhiều NV — tránh khóa oan giờ cao điểm).
    public const IP_MAX_FAILS = 30;
    public const IP_WINDOW_MINUTES = 10;
    public const IP_BLOCK_MINUTES = 15;

    // PIN-only tại POS (không định danh): sai không khớp NV nào đếm theo
    // IP máy (kèm chi nhánh nếu client khai branch_id) — 10 lần/15 phút →
    // tạm dừng PIN-only từ IP đó 15 phút; SĐT+PIN vẫn vào được.
    public const PIN_ONLY_MAX_FAILS = 10;
    public const PIN_ONLY_WINDOW_MINUTES = 15;

    // Đổi mật khẩu sai mật khẩu hiện tại: ngưỡng riêng 10 lần → buộc đăng
    // nhập lại (thu hồi phiên), KHÔNG khóa đăng nhập.
    public const CHANGE_PW_MAX_FAILS = 10;

    /** Đang trong thời gian khóa của loại bí mật $prefix? */
    public static function isLocked(Model $account, string $prefix): bool
    {
        $until = $account->{"{$prefix}_locked_until"};
        return $until !== null && $until->isFuture();
    }

    /** Số phút khóa còn lại (làm tròn lên, tối thiểu 1 khi đang khóa; 0 khi không khóa). */
    public static function remainingMinutes(Model $account, string $prefix): int
    {
        if (!static::isLocked($account, $prefix)) {
            return 0;
        }
        return max(1, (int) ceil(now()->diffInSeconds($account->{"{$prefix}_locked_until"}) / 60));
    }

    /**
     * Bậc leo thang hiệu lực hiện tại: bậc đã ghi chỉ còn tính khi lần khóa
     * gần nhất nằm trong cửa sổ 24 giờ; quá cửa sổ → 0.
     */
    public static function effectiveLevel(Model $account, string $prefix): int
    {
        $level = (int) ($account->{"{$prefix}_lock_level"} ?? 0);
        $levelAt = $account->{"{$prefix}_lock_level_at"};
        if ($level <= 0 || $levelAt === null) {
            return 0;
        }
        return $levelAt->greaterThan(now()->subHours(static::LEVEL_WINDOW_HOURS)) ? $level : 0;
    }

    /**
     * Ghi 1 lần nhập sai. Đủ MAX_FAILS lần liên tiếp → khóa theo bậc kế
     * tiếp, bộ đếm sai về 0, ghi log. Trả về true nếu lần sai này kích
     * hoạt khóa.
     */
    public static function registerFailure(Model $account, string $prefix, string $gate, ?string $ip = null): bool
    {
        $attempts = (int) ($account->{"{$prefix}_failed_attempts"} ?? 0) + 1;
        if ($attempts < static::MAX_FAILS) {
            $account->{"{$prefix}_failed_attempts"} = $attempts;
            $account->save();
            return false;
        }

        $level = static::effectiveLevel($account, $prefix) + 1;
        $minutes = static::LOCK_MINUTES_BY_LEVEL[min($level, count(static::LOCK_MINUTES_BY_LEVEL)) - 1];
        $account->{"{$prefix}_failed_attempts"} = 0;
        $account->{"{$prefix}_locked_until"} = now()->addMinutes($minutes);
        $account->{"{$prefix}_lock_level"} = $level;
        $account->{"{$prefix}_lock_level_at"} = now();
        $account->save();

        Log::warning('[KhoaLuyTien] Khoa tai khoan do nhap sai nhieu lan', [
            'account_type' => class_basename($account),
            'account_id' => $account->getKey(),
            'secret' => $prefix,
            'gate' => $gate,
            'ip' => $ip,
            'level' => $level,
            'lock_minutes' => $minutes,
        ]);
        return true;
    }

    /**
     * Đăng nhập đúng: xóa bộ đếm sai + mốc khóa đã hết hạn, GIỮ bậc leo
     * thang trong ngày. Chỉ ghi DB khi có gì để xóa (tránh ghi thừa mỗi
     * lần đăng nhập đúng).
     */
    public static function clearFailures(Model $account, string $prefix): void
    {
        $attempts = (int) ($account->{"{$prefix}_failed_attempts"} ?? 0);
        $until = $account->{"{$prefix}_locked_until"};
        if ($attempts === 0 && $until === null) {
            return;
        }
        $account->{"{$prefix}_failed_attempts"} = 0;
        if ($until !== null && $until->isPast()) {
            $account->{"{$prefix}_locked_until"} = null;
        }
        $account->save();
    }

    /**
     * Mở khóa tay (Admin) / đặt lại bí mật: xóa cả bộ đếm lẫn bậc leo
     * thang. $actor mô tả người mở để ghi vết log (null = hệ thống tự mở
     * khi đặt lại bí mật qua đường đã xác thực).
     */
    public static function unlock(Model $account, string $prefix, ?string $actor = null): void
    {
        $account->{"{$prefix}_failed_attempts"} = 0;
        $account->{"{$prefix}_locked_until"} = null;
        $account->{"{$prefix}_lock_level"} = 0;
        $account->{"{$prefix}_lock_level_at"} = null;
        $account->save();
        Log::info('[KhoaLuyTien] Mo khoa tai khoan', [
            'account_type' => class_basename($account),
            'account_id' => $account->getKey(),
            'secret' => $prefix,
            'actor' => $actor,
        ]);
    }

    /** Hiện trạng khóa cho trang chi tiết Admin (hiển thị + nút mở khóa). */
    public static function status(Model $account, string $prefix): array
    {
        $locked = static::isLocked($account, $prefix);
        return [
            'locked' => $locked,
            'locked_until' => $locked ? $account->{"{$prefix}_locked_until"}->toIso8601String() : null,
            'remaining_minutes' => static::remainingMinutes($account, $prefix),
            'level' => static::effectiveLevel($account, $prefix),
            'failed_attempts' => (int) ($account->{"{$prefix}_failed_attempts"} ?? 0),
        ];
    }

    // ------------------------------------------------------------------
    // Chiều IP chống dò rải — Cache ngắn hạn, theo cổng ($gate).
    // ------------------------------------------------------------------

    public static function ipBlocked(string $gate, ?string $ip): bool
    {
        if (!$ip) {
            return false;
        }
        return Cache::has("cred_lock_ip_block:{$gate}:{$ip}");
    }

    /** Ghi 1 lần sai từ IP ở cổng $gate; đủ ngưỡng → chặn IP ở cổng đó. */
    public static function registerIpFailure(string $gate, ?string $ip): void
    {
        if (!$ip) {
            return;
        }
        $key = "cred_lock_ip_fails:{$gate}:{$ip}";
        $fails = (int) Cache::get($key, 0) + 1;
        Cache::put($key, $fails, now()->addMinutes(static::IP_WINDOW_MINUTES));
        if ($fails >= static::IP_MAX_FAILS) {
            Cache::put("cred_lock_ip_block:{$gate}:{$ip}", 1, now()->addMinutes(static::IP_BLOCK_MINUTES));
            Cache::forget($key);
            Log::warning('[KhoaLuyTien] Chan IP do do rai nhieu tai khoan', [
                'gate' => $gate,
                'ip' => $ip,
                'block_minutes' => static::IP_BLOCK_MINUTES,
            ]);
        }
    }

    // ------------------------------------------------------------------
    // PIN-only tại POS — đếm lần sai không khớp NV nào theo IP (+ CN nếu
    // client khai branch_id). Cùng khuôn bộ đếm qr-login hiện có.
    // ------------------------------------------------------------------

    private static function pinOnlyKey(?string $ip, ?int $branchId): string
    {
        return 'pin_only_fails:' . ($branchId ?: 0) . ':' . ($ip ?: 'unknown');
    }

    public static function pinOnlyBlocked(?string $ip, ?int $branchId = null): bool
    {
        return (int) Cache::get(static::pinOnlyKey($ip, $branchId), 0) >= static::PIN_ONLY_MAX_FAILS;
    }

    public static function registerPinOnlyFailure(?string $ip, ?int $branchId = null): void
    {
        $key = static::pinOnlyKey($ip, $branchId);
        $fails = (int) Cache::get($key, 0) + 1;
        Cache::put($key, $fails, now()->addMinutes(static::PIN_ONLY_WINDOW_MINUTES));
        if ($fails >= static::PIN_ONLY_MAX_FAILS) {
            Log::warning('[KhoaLuyTien] Tam dung PIN-only tu IP do nhap sai nhieu lan', [
                'ip' => $ip,
                'branch_id' => $branchId,
            ]);
        }
    }

    public static function clearPinOnlyFailures(?string $ip, ?int $branchId = null): void
    {
        Cache::forget(static::pinOnlyKey($ip, $branchId));
    }

    // ------------------------------------------------------------------
    // Đổi mật khẩu sai mật khẩu hiện tại — đếm theo tài khoản ở Cache;
    // đủ CHANGE_PW_MAX_FAILS → caller thu hồi phiên (buộc đăng nhập lại),
    // không khóa đăng nhập.
    // ------------------------------------------------------------------

    /** Ghi 1 lần sai; trả về true khi chạm ngưỡng buộc đăng nhập lại. */
    public static function registerChangePasswordFailure(string $accountType, int $accountId): bool
    {
        $key = "cred_lock_change_pw_fails:{$accountType}:{$accountId}";
        $fails = (int) Cache::get($key, 0) + 1;
        if ($fails >= static::CHANGE_PW_MAX_FAILS) {
            Cache::forget($key);
            Log::warning('[KhoaLuyTien] Buoc dang nhap lai do doi mat khau sai nhieu lan', [
                'account_type' => $accountType,
                'account_id' => $accountId,
            ]);
            return true;
        }
        Cache::put($key, $fails, now()->addHours(static::LEVEL_WINDOW_HOURS));
        return false;
    }

    public static function clearChangePasswordFailures(string $accountType, int $accountId): void
    {
        Cache::forget("cred_lock_change_pw_fails:{$accountType}:{$accountId}");
    }
}
