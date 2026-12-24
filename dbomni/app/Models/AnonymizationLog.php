<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

// Đợt 3 mục B (NĐ13): nhật ký ẩn danh hóa — chỉ mã TV cũ + lý do + mốc,
// TUYỆT ĐỐI không lưu tên/SĐT đã xóa (cấu trúc bảng không có cột đó).
class AnonymizationLog extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'member_code', 'customer_id', 'reason', 'privacy_request_id',
        'sweep_period', 'executed_at',
    ];

    protected $casts = [
        'executed_at' => 'datetime',
    ];

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    public function privacyRequest(): BelongsTo
    {
        return $this->belongsTo(PrivacyRequest::class);
    }
}
