<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

// Đợt 3 mục B (NĐ13): yêu cầu quyền riêng tư của khách (xóa tài khoản /
// bản sao dữ kiện). Mã hiển thị = 'PR' + id đệm 0 (luật mã không dấu
// gạch). SLA xử lý đọc khóa settings privacy_sla_business_days (Đ-5).
class PrivacyRequest extends Model
{
    protected $fillable = [
        'customer_id', 'type', 'channel', 'status', 'reject_reason',
        'handled_by_user_id', 'handled_by_employee_id',
        'requested_at', 'completed_at',
    ];

    protected $casts = [
        'requested_at' => 'datetime',
        'completed_at' => 'datetime',
    ];

    public function requestCode(): string
    {
        return 'PR' . str_pad((string) $this->id, 6, '0', STR_PAD_LEFT);
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    public function handledByUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'handled_by_user_id');
    }

    public function handledByEmployee(): BelongsTo
    {
        return $this->belongsTo(Employee::class, 'handled_by_employee_id');
    }
}
