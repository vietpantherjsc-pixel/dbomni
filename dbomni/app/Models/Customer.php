<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

// Gói 5 (2026-10-05): Khách hàng — SĐT làm định danh, mã QR thành viên.
class Customer extends Model
{
    // Gói SEC2: fillable显式 thay vì $guarded = [] để tránh mass assignment ngoài ý muốn
    protected $fillable = [
        'member_code', 'name', 'phone', 'birthday',
        'membership_tier_id', 'note', 'referred_by',
        'acq_source', // Spec CP-11 (2026-11-25): nguồn chuyển kênh ngoại tuyến (tiền tố SRC), write-once
        'referral_code', // SPEC-02
        'zalo_id', 'avatar', // Spec P4-P5: định danh Zalo
        'consent_agreed_at', 'consent_source', // Spec đăng ký Zalo B: mốc đồng ý NĐ 13 (mục đích A)
        // Đợt 3 mục B (NĐ13): mục đích B tiếp thị + quét hết hạn/hold/ẩn danh.
        'marketing_consent_at', 'marketing_consent_source', 'marketing_consent_revoked_at',
        'retention_flagged_at', 'privacy_hold_at', 'privacy_hold_reason',
        'privacy_hold_by_user_id', 'privacy_hold_by_employee_id', 'anonymized_at',
        'oa_followed_at', 'zalo_oa_uid', // Spec Quan tâm OA trong app 2026-11-12: bản sao trạng thái follow OA + idByOA
        'tier_warning_at', 'tier_projected_id', 'tier_manual_until', // Loyalty 2.0
        // Spec đăng nhập SĐT + mật khẩu: email tự nguyện (không unique).
        // password_hash KHÔNG nằm ở đây — chỉ gán tường minh trong các
        // endpoint của spec, không bao giờ từ request hàng loạt.
        'email', 'email_added_at',
        'password_setup_until', 'password_setup_at',
        'password_setup_by_user_id', 'password_setup_by_employee_id',
        'member_code_rotated_at', 'member_code_rotated_by_user_id',
        'member_code_rotated_by_employee_id',
    ];

    // Spec đăng nhập SĐT + mật khẩu §2: mật khẩu băm không bao giờ lọt vào JSON.
    protected $hidden = ['password_hash'];

    protected $casts = [
        'birthday' => 'date',
        'total_spent' => 'decimal:2',
        'tier_warning_at' => 'datetime',
        'tier_manual_until' => 'datetime',
        'consent_agreed_at' => 'datetime',
        'marketing_consent_at' => 'datetime',
        'marketing_consent_revoked_at' => 'datetime',
        'retention_flagged_at' => 'datetime',
        'privacy_hold_at' => 'datetime',
        'anonymized_at' => 'datetime',
        'oa_followed_at' => 'datetime', // Spec Quan tâm OA 2026-11-12
        'email_added_at' => 'datetime',
        'password_set_at' => 'datetime',
        'password_locked_until' => 'datetime',
        'password_lock_level_at' => 'datetime', // Đợt 4 mục A: bậc leo thang khóa mật khẩu
        'password_setup_until' => 'datetime',
        'password_setup_at' => 'datetime',
        'member_code_rotated_at' => 'datetime',
    ];

    // Spec đăng nhập SĐT + mật khẩu §2–§3: các phiên đăng nhập của khách.
    public function sessions(): HasMany
    {
        return $this->hasMany(CustomerSession::class)->orderByDesc('id');
    }

    public function tier(): BelongsTo
    {
        return $this->belongsTo(MembershipTier::class, 'membership_tier_id');
    }

    public function pointTransactions(): HasMany
    {
        return $this->hasMany(PointTransaction::class)->orderByDesc('id');
    }

    public function orders(): HasMany
    {
        return $this->hasMany(Order::class)->orderByDesc('id');
    }

    // Loyalty 2.0: các lô điểm (FIFO theo hạn dùng)
    public function pointLots(): HasMany
    {
        return $this->hasMany(PointLot::class);
    }

    // Loyalty 2.0: lịch sử đổi hạng
    public function tierLogs(): HasMany
    {
        return $this->hasMany(CustomerTierLog::class)->orderByDesc('id');
    }

    public function projectedTier(): BelongsTo
    {
        return $this->belongsTo(MembershipTier::class, 'tier_projected_id');
    }

    // Đợt 3 mục B (NĐ13): sổ vết đồng ý + yêu cầu quyền riêng tư + sổ địa chỉ.
    public function consentEvents(): HasMany
    {
        return $this->hasMany(ConsentEvent::class)->orderByDesc('id');
    }

    public function privacyRequests(): HasMany
    {
        return $this->hasMany(PrivacyRequest::class)->orderByDesc('id');
    }

    public function addresses(): HasMany
    {
        return $this->hasMany(CustomerAddress::class)->orderByDesc('is_default')->orderByDesc('id');
    }

    // Đợt 3 mục B: khách tạo tay cam kết miệng (Đ-2) chưa tự xác nhận
    // trong Mini App — app hiện màn xác nhận 1 chạm lần đầu đăng nhập.
    public function consentConfirmPending(): bool
    {
        return $this->consent_source === 'pos_verbal';
    }

    // Đợt 3 mục B: cổng gửi tin tiếp thị (gương MarketingConsent::eligibleQuery).
    public function scopeMarketingEligible($query)
    {
        return $query->whereNotNull('marketing_consent_at')
            ->whereNull('marketing_consent_revoked_at')
            ->whereNull('anonymized_at');
    }
}
