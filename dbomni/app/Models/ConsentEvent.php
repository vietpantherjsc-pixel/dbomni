<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

// Đợt 3 mục B (NĐ13): sổ vết đồng ý — mỗi cấp/rút 1 dòng, ghi cùng
// transaction với cập nhật cột trạng thái trên customers (cột là bản
// chụp hiện tại, sổ là bằng chứng). Chỉ ghi thêm, không sửa/xóa.
class ConsentEvent extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'customer_id', 'purpose', 'action', 'source', 'policy_version',
        'actor_user_id', 'actor_employee_id', 'created_at',
    ];

    protected $casts = [
        'created_at' => 'datetime',
    ];

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    public function actorUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'actor_user_id');
    }

    public function actorEmployee(): BelongsTo
    {
        return $this->belongsTo(Employee::class, 'actor_employee_id');
    }
}
