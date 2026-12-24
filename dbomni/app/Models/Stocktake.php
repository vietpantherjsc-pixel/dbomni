<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

// Gói 4 (2026-10-04): Phiếu kiểm kê kho.
class Stocktake extends Model
{
    protected $guarded = [];

    // Rà mã 2026-10-20: sinh mã phiếu kiểm kê theo quy tắc Thiết lập (CodeGenerator 'stocktake').
    // Gọi trong DB::transaction khi tạo phiếu (giống InboundReceipt::nextCode).
    public static function nextCode(): string
    {
        // Đồng bộ mã có ngày (Đại Vương lệnh 2026-11-06): đếm THEO NGÀY + cờ
        // withDate như PN/CK/PT/PC — trước đây đếm toàn cục, mã KK thiếu đoạn
        // YYYYMMDD. Đường Hub dùng chung method này nên tự đồng bộ theo.
        $count = static::query()->whereDate('created_at', now()->toDateString())->lockForUpdate()->count();
        return \App\Helpers\CodeGenerator::generate('stocktake', $count + 1, true);
    }

    protected $casts = [
        'checked_at' => 'datetime', // Gói 19: ngày-giờ kiểm kho lúc chốt phiếu
    ];

    public function branch(): BelongsTo
    {
        return $this->belongsTo(Branch::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    // Gói 43: nhân viên thực hiện (qua trang mobile)
    public function employee(): BelongsTo
    {
        return $this->belongsTo(Employee::class);
    }

    public function items(): HasMany
    {
        return $this->hasMany(StocktakeItem::class);
    }

    /**
     * Spec bổ sung kiểm kho (2026-12-08) hạng mục 1: số đếm của LẦN KIỂM GẦN
     * NHẤT cho từng nguyên liệu của phiếu này — tính lúc đọc, KHÔNG lưu DB.
     * Lần gần nhất = phiếu Q cùng chi nhánh, khác phiếu này, đã chốt, có dòng
     * của nguyên liệu với counted_qty khác null, checked_at mới nhất và TRƯỚC
     * thời điểm tham chiếu (phiếu này đã chốt → checked_at của nó; đang nhập
     * số → hiện tại). Không phân biệt loại phiếu.
     *
     * @return array<int, array{qty: float, date: string}> khóa theo material_id
     */
    public static function prevCountsFor(self $sheet): array
    {
        $materialIds = $sheet->items->pluck('material_id')->map(fn ($i) => (int) $i)->unique()->all();
        if (empty($materialIds)) return [];
        $refTime = ($sheet->status === 'confirmed' && $sheet->checked_at) ? $sheet->checked_at : now();
        $rows = static::query()
            ->join('stocktake_items', 'stocktake_items.stocktake_id', '=', 'stocktakes.id')
            ->where('stocktakes.branch_id', $sheet->branch_id)
            ->where('stocktakes.status', 'confirmed')
            ->where('stocktakes.id', '!=', $sheet->id)
            ->whereNotNull('stocktakes.checked_at')
            ->where('stocktakes.checked_at', '<', $refTime)
            ->whereIn('stocktake_items.material_id', $materialIds)
            ->whereNotNull('stocktake_items.counted_qty')
            ->orderByDesc('stocktakes.checked_at')
            ->orderByDesc('stocktakes.id')
            ->get(['stocktake_items.material_id', 'stocktake_items.counted_qty', 'stocktakes.checked_at']);
        $out = [];
        foreach ($rows as $r) {
            $mid = (int) $r->material_id;
            if (isset($out[$mid])) continue; // dòng đầu theo thứ tự mới nhất = lần kiểm gần nhất
            $out[$mid] = [
                'qty' => (float) $r->counted_qty,
                'date' => \Carbon\Carbon::parse($r->checked_at)->toDateString(),
            ];
        }
        return $out;
    }
}
