<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;

// Gói 7a: Nhóm tùy chọn (Size, Độ Ngọt, Đá, Topping...).
class OptionGroup extends Model
{
    protected $guarded = [];

    protected $casts = [
        'is_required' => 'boolean',
        'is_active' => 'boolean',
    ];

    public function options(): HasMany
    {
        // Vá thứ tự tùy chọn (2026-12-08, spec độ ngọt §1.5): quan hệ này trước
        // đây khóa cứng orderBy('id') — mọi nơi nạp kèm orderBy('sort_order')
        // đều bị 'id' đứng trước nuốt mất, nên danh sách tùy chọn (POS/Mini
        // App/Admin) luôn hiện theo id thay vì thứ tự đã sắp. Nay sort_order
        // là khóa chính, id chỉ là khóa phụ giữ ổn định.
        return $this->hasMany(ProductOption::class, 'option_group_id')->orderBy('sort_order')->orderBy('id');
    }

    public function products(): BelongsToMany
    {
        return $this->belongsToMany(Product::class, 'product_option_group');
    }
}
