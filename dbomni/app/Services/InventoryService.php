<?php

namespace App\Services;

use App\Models\Batch;
use App\Models\Material;
use App\Models\ProductionRecipe;
use App\Models\Recipe;
use Exception;
use Illuminate\Support\Facades\DB;

// Gói 1 (2026-10-04): Viết lại hoàn toàn theo hệ materials + batches.
// - Trừ kho TRỰC TIẾP khi bán hàng (đúng spec v2 PH4), theo FIFO (lô hết hạn trước trừ trước).
// - Tính cả định mức của tùy chọn (size/topping), không chỉ món chính.
// - Hoàn kho khi hủy đơn: cộng trả vào lô mới nhất.
class InventoryService
{
    /**
     * Tính tổng định mức nguyên liệu cần cho các dòng món.
     * Gói 8c: 2 loại nhóm tùy chọn —
     *  - fixed (VD: Topping): định mức chung, set 1 lần ở trang Nhóm (product_id NULL)
     *  - per_product (VD: Size): định mức theo món, set trong form món (product_id = món)
     *
     * @param array $lines [['product_id' => int, 'product_option_id' => int|null, 'option_ids' => int[], 'quantity' => int]]
     * @return array [material_id => quantity]
     */
    public function calculateNeeds(array $lines): array
    {
        $needs = [];

        // Cache mode của các option để không query lặp
        $modeCache = [];

        foreach ($lines as $line) {
            $productId = $line['product_id'];
            $qty = $line['quantity'];
            // Spec độ ngọt nhân % (2026-12-08): gom tổng lượng của RIÊNG dòng
            // này trước (chưa nhân số ly) để nhân % vào tổng của ly, xong mới
            // nhân số ly và cộng vào $needs chung.
            $lineNeeds = [];

            // Gói 8a: gom tất cả option ids (mới: option_ids[], cũ: product_option_id)
            $optionIds = $line['option_ids'] ?? [];
            if (!empty($line['product_option_id'])) {
                $optionIds[] = $line['product_option_id'];
            }
            $optionIds = array_values(array_unique(array_filter($optionIds)));

            // Định mức CƠ BẢN của món (size nhỏ nhất) — gồm nguyên liệu + bao bì
            $recipes = Recipe::where('product_id', $productId)
                ->whereNull('product_option_id')
                ->get();
            foreach ($recipes as $recipe) {
                $lineNeeds[$recipe->material_id] = ($lineNeeds[$recipe->material_id] ?? 0) + $recipe->quantity;
            }

            // Định mức của từng tùy chọn đã chọn
            foreach ($optionIds as $oid) {
                if (!array_key_exists($oid, $modeCache)) {
                    $opt = \App\Models\ProductOption::with('group')->find($oid);
                    $modeCache[$oid] = ($opt && $opt->group && $opt->group->quantity_mode === 'per_product')
                        ? 'per_product' : 'fixed';
                }

                if ($modeCache[$oid] === 'per_product') {
                    // Theo món: chỉ lấy dòng của đúng món này
                    $optionRecipes = Recipe::where('product_id', $productId)
                        ->where('product_option_id', $oid)
                        ->get();
                    // Vá bao bì size (2026-12-08, Phương án A): dòng CHUNG của tùy
                    // chọn thuộc loại bao bì (kind='packaging') vẫn cộng — ly/nắp
                    // đặt chung cho cả nhóm size; dòng chung loại khác giữ nguyên
                    // ngữ nghĩa cũ (không cộng). Nhánh fixed không đổi: đã lấy
                    // toàn bộ dòng chung, không cộng trùng.
                    $optionRecipes = $optionRecipes->concat(
                        Recipe::whereNull('product_id')
                            ->where('product_option_id', $oid)
                            ->where('kind', 'packaging')
                            ->get()
                    );
                } else {
                    // Cố định: dòng chung (product_id NULL), áp dụng mọi món
                    $optionRecipes = Recipe::whereNull('product_id')
                        ->where('product_option_id', $oid)
                        ->get();
                }

                foreach ($optionRecipes as $recipe) {
                    $lineNeeds[$recipe->material_id] = ($lineNeeds[$recipe->material_id] ?? 0) + $recipe->quantity;
                }
            }

            $lineNeeds = self::applySweetness($lineNeeds, $optionIds);
            foreach ($lineNeeds as $mid => $q) {
                $needs[$mid] = ($needs[$mid] ?? 0) + $q * $qty;
            }
        }

        return $needs;
    }

    /**
     * Spec độ ngọt nhân % khi bán (2026-12-08, Cách 1): nhân cặp % của tùy
     * chọn độ ngọt đã chọn vào TỔNG lượng Đường Nước / Sữa Đặc trong ly.
     * - Tùy chọn áp %: tùy chọn đầu tiên (id tăng dần) trong các tùy chọn đã
     *   chọn có ít nhất một cột % khác NULL; các tùy chọn mang % còn lại bỏ qua.
     * - Nguyên liệu xác định bằng ID qua 2 khóa Thiết lập
     *   sweetness_sugar_material_id / sweetness_condensed_milk_material_id;
     *   thiếu khóa hoặc nguyên liệu không có trong ly -> bỏ qua phần đó.
     * - Sau nhân: làm tròn nửa-lên 2 số lẻ. Không có tùy chọn mang % -> giữ
     *   nguyên (tương đương 100%).
     * Dùng chung cho calculateNeeds + 2 bản sao calcItemUnitCost (POS/online)
     * để 3 nơi luôn cho cùng một lượng.
     */
    public static function applySweetness(array $totals, array $optionIds): array
    {
        if (!$totals || !$optionIds) {
            return $totals;
        }
        $opt = \App\Models\ProductOption::whereIn('id', $optionIds)
            ->where(fn($q) => $q->whereNotNull('sugar_pct')->orWhereNotNull('condensed_milk_pct'))
            ->orderBy('id')
            ->first();
        if (!$opt) {
            return $totals;
        }
        $map = [
            (int) (\App\Models\Setting::get('sweetness_sugar_material_id') ?: 0) => $opt->sugar_pct,
            (int) (\App\Models\Setting::get('sweetness_condensed_milk_material_id') ?: 0) => $opt->condensed_milk_pct,
        ];
        foreach ($map as $materialId => $pct) {
            if ($materialId && $pct !== null && isset($totals[$materialId])) {
                $totals[$materialId] = round($totals[$materialId] * $pct / 100, 2, PHP_ROUND_HALF_UP);
            }
        }
        return $totals;
    }


    /**
     * Công tắc "Cho phép bán âm kho" (Đại Vương lệnh 2026-12-21, mặc định
     * BẬT): bật thì bán/trừ kho được khi tồn 0/thiếu, phần thiếu ghi vào
     * lô âm kho riêng để tồn hiển thị âm đúng số; tắt thì chặn như cũ.
     * Admin đổi ở Cấu hình kho (khóa settings allow_negative_stock).
     */
    public static function allowNegativeStock(): bool
    {
        return (string) \App\Models\Setting::get('allow_negative_stock', '1') !== '0';
    }

    /**
     * Trừ phần thiếu vào lô ÂM KHO của nguyên liệu tại chi nhánh (dùng lại
     * lô âm đang có, chưa có thì tạo mới giá vốn = giá vốn gần nhất đã
     * biết). Ghi nhật ký xuất như mọi lần trừ để hoàn kho cộng lại đúng
     * phần đã trừ kể cả phần âm. Caller phải đang trong transaction.
     *
     * @return array{batch: Batch, unit_cost: float}
     */
    private function deductShortageNegative(int $branchId, int $materialId, float $shortage, array $ref, ?array &$movementIds, ?float $fallbackUnitCost = null): array
    {
        $batch = Batch::where('branch_id', $branchId)
            ->where('material_id', $materialId)
            ->where('status', 'active')
            ->where('current_quantity', '<', 0)
            ->orderBy('id', 'desc')
            ->lockForUpdate()
            ->first();

        if (!$batch) {
            $unitCost = $fallbackUnitCost;
            if ($unitCost === null) {
                $latest = Batch::where('branch_id', $branchId)
                    ->where('material_id', $materialId)
                    ->orderBy('id', 'desc')
                    ->first();
                $unitCost = $latest ? (float) $latest->unit_cost : 0.0;
            }
            $batch = Batch::create([
                'branch_id' => $branchId,
                'material_id' => $materialId,
                // Luật mã không dấu gạch: lô âm kho AMKHO + ngày + mã NL
                'batch_code' => 'AMKHO' . date('Ymd') . $materialId,
                'initial_quantity' => 0,
                'current_quantity' => 0,
                'unit_cost' => $unitCost,
                'status' => 'active',
            ]);
        }

        $batch->current_quantity = (float) $batch->current_quantity - $shortage;
        $batch->save();

        $note = trim(($ref['note'] ?? '') . ' Bán âm kho');
        $movementIds[] = \App\Models\StockMovement::create([
            'branch_id' => $branchId,
            'material_id' => $materialId,
            'batch_id' => $batch->id,
            'quantity' => $shortage,
            'unit_cost' => (float) $batch->unit_cost,
            'reference_type' => $ref['type'] ?? null,
            'reference_id' => $ref['id'] ?? null,
            'note' => $note,
        ])->id;

        return ['batch' => $batch, 'unit_cost' => (float) $batch->unit_cost];
    }

    /**
     * Gói 4 (2026-10-04): Trừ kho TRỰC TIẾP theo nguyên liệu (không qua món).
     * Dùng cho phiếu chế biến và điều chỉnh kiểm kê.
     *
     * @param array $needs [material_id => quantity] (đơn vị cơ sở)
     * Gói 55 p11af: ghi nhật ký stock_movements (optional, backward-compatible).
     * @param array $ref ['type' => 'production', 'id' => 123, 'note' => '...'] — tham chiếu
     * @param array|null &$movementIds (by-ref) nhận về id các dòng log để caller gắn reference_id sau
     */
    public function deductMaterials(int $branchId, array $needs, array $ref = [], ?array &$movementIds = null): void
    {
        DB::transaction(function () use ($branchId, $needs, $ref, &$movementIds) {
            $movementIds = [];
            foreach ($needs as $materialId => $qtyNeeded) {
                $qtyNeeded = (float) $qtyNeeded;
                if ($qtyNeeded <= 0) {
                    continue;
                }
                $batches = Batch::where('branch_id', $branchId)
                    ->where('material_id', $materialId)
                    ->where('status', 'active')
                    ->where('current_quantity', '>', 0)
                    // Audit 2026-10-23 KHO-05: KHÔNG trừ lô đã quá hạn sử dụng
                    // (expired_at < hôm nay) — an toàn thực phẩm; lô hết hạn đúng
                    // hôm nay vẫn dùng được trong ngày.
                    ->where(fn ($q) => $q->whereNull('expired_at')->orWhere('expired_at', '>=', now()->toDateString()))
                    ->orderByRaw('expired_at IS NULL, expired_at ASC')
                    ->orderBy('id', 'ASC')
                    ->lockForUpdate()
                    ->get();

                if ($batches->sum('current_quantity') < $qtyNeeded && !self::allowNegativeStock()) {
                    $mat = \App\Models\Material::find($materialId);
                    $name = $mat ? $mat->name : "#{$materialId}";
                    throw new Exception("Nguyên liệu {$name} không đủ tồn kho (cần {$qtyNeeded}, còn {$batches->sum('current_quantity')}).");
                }

                $remaining = $qtyNeeded;
                foreach ($batches as $batch) {
                    if ($remaining <= 0) {
                        break;
                    }
                    $deduct = min((float) $batch->current_quantity, $remaining);
                    $batch->current_quantity -= $deduct;
                    if ((float) $batch->current_quantity < 0.001) { // Gói 55 p11w: epsilon thay vì == 0
                        $batch->status = 'exhausted';
                    }
                    $batch->save();
                    // Gói 55 p11af: nhật ký xuất kho từng lô
                    $movementIds[] = \App\Models\StockMovement::create([
                        'branch_id' => $branchId,
                        'material_id' => $materialId,
                        'batch_id' => $batch->id,
                        'quantity' => $deduct,
                        'unit_cost' => (float) $batch->unit_cost,
                        'reference_type' => $ref['type'] ?? null,
                        'reference_id' => $ref['id'] ?? null,
                        'note' => $ref['note'] ?? null,
                    ])->id;
                    $remaining -= $deduct;
                }
                if ($remaining > 0.0001) {
                    // Bán âm kho (công tắc bật): phần thiếu ghi lô âm kho
                    $this->deductShortageNegative($branchId, (int) $materialId, $remaining, $ref, $movementIds);
                }
            }
        });
    }

    /**
     * Gói 43: Trừ kho FIFO và TRẢ VỀ chi tiết từng lô đã trừ (để tính giá vốn khi chuyển kho).
     * Không tự bọc transaction — caller bọc (dùng cho chuyển kho: trừ nguồn + nhập đích trong 1 transaction).
     *
     * @param array $needs [material_id => quantity] (đơn vị cơ sở)
     * @return array [material_id => [['batch_id' => int, 'quantity' => float, 'unit_cost' => float, 'expired_at' => ?string], ...]]
     * Gói 55 p11af: ghi nhật ký stock_movements phía TRỪ (optional, backward-compatible).
     * @param array $ref ['type' => 'transfer|outbound|production', 'id' => 123, 'note' => '...']
     * @param array|null &$movementIds (by-ref) nhận về id các dòng log
     */
    public function deductMaterialsDetailed(int $branchId, array $needs, array $ref = [], ?array &$movementIds = null): array
    {
        $result = [];
        $movementIds = [];
        foreach ($needs as $materialId => $qtyNeeded) {
            $qtyNeeded = (float) $qtyNeeded;
            if ($qtyNeeded <= 0) {
                continue;
            }
            $batches = Batch::where('branch_id', $branchId)
                ->where('material_id', $materialId)
                ->where('status', 'active')
                ->where('current_quantity', '>', 0)
                // Audit 2026-10-23 KHO-05: KHÔNG trừ lô đã quá hạn sử dụng
                ->where(fn ($q) => $q->whereNull('expired_at')->orWhere('expired_at', '>=', now()->toDateString()))
                ->orderByRaw('expired_at IS NULL, expired_at ASC')
                ->orderBy('id', 'ASC')
                ->lockForUpdate()
                ->get();

            if ($batches->sum('current_quantity') < $qtyNeeded && !self::allowNegativeStock()) {
                $mat = \App\Models\Material::find($materialId);
                $name = $mat ? $mat->name : "#{$materialId}";
                throw new Exception("Nguyên liệu {$name} không đủ tồn kho (cần {$qtyNeeded}, còn {$batches->sum('current_quantity')}).");
            }

            $remaining = $qtyNeeded;
            foreach ($batches as $batch) {
                if ($remaining <= 0) {
                    break;
                }
                $deduct = min((float) $batch->current_quantity, $remaining);
                $batch->current_quantity -= $deduct;
                if ((float) $batch->current_quantity < 0.001) { // Gói 55 p11w: epsilon thay vì == 0
                    $batch->status = 'exhausted';
                }
                $batch->save();
                // Gói 55 p11af: nhật ký xuất kho từng lô (chỉ phía trừ — nhập đích không log để tránh rối)
                $movementIds[] = \App\Models\StockMovement::create([
                    'branch_id' => $branchId,
                    'material_id' => $materialId,
                    'batch_id' => $batch->id,
                    'quantity' => $deduct,
                    'unit_cost' => (float) $batch->unit_cost,
                    'reference_type' => $ref['type'] ?? null,
                    'reference_id' => $ref['id'] ?? null,
                    'note' => $ref['note'] ?? null,
                ])->id;
                $result[$materialId][] = [
                    'batch_id' => $batch->id,
                    'quantity' => $deduct,
                    'unit_cost' => (float) $batch->unit_cost,
                    'expired_at' => $batch->expired_at,
                ];
                $remaining -= $deduct;
            }
            if ($remaining > 0.0001) {
                // Bán âm kho (công tắc bật): phần thiếu ghi lô âm kho, chi
                // tiết trả về kèm dòng âm để caller tính giá vốn đủ lượng.
                $neg = $this->deductShortageNegative($branchId, (int) $materialId, $remaining, $ref, $movementIds);
                $result[$materialId][] = [
                    'batch_id' => $neg['batch']->id,
                    'quantity' => $remaining,
                    'unit_cost' => $neg['unit_cost'],
                    'expired_at' => null,
                ];
            }
        }
        return $result;
    }

    /**
     * Trừ kho theo FIFO cho 1 chi nhánh. Ném Exception khi không đủ tồn kho.
     *
     * @param array $lines [['product_id' => int, 'product_option_id' => int|null, 'quantity' => int]]
     * @return array [material_id => weighted_avg_unit_cost] — giá vốn BQ theo lượng đã trừ (Gói 55 p11ac)
     * Gói 55 p11ad: ghi nhật ký xuất kho chi tiết từng lô vào stock_movements.
     * @param array $ref ['type' => 'order', 'id' => 123] — tham chiếu (id có thể null, caller cập nhật sau)
     * @param array|null &$movementIds (by-ref) nhận về id các dòng log để caller gắn reference_id sau
     */
    public function deductStock(int $branchId, array $lines, array $ref = [], ?array &$movementIds = null): array
    {
        $needs = $this->calculateNeeds($lines);

        return DB::transaction(function () use ($branchId, $needs, $ref, &$movementIds) {
            $costs = []; // material_id => ['total_cost' => x, 'total_qty' => y]
            $movementIds = [];
            foreach ($needs as $materialId => $qtyNeeded) {
                // Khóa dòng để tránh tranh chấp khi nhiều đơn bấm cùng lúc
                $batches = Batch::where('branch_id', $branchId)
                    ->where('material_id', $materialId)
                    ->where('status', 'active')
                    ->where('current_quantity', '>', 0)
                    // Audit 2026-10-23 KHO-05: KHÔNG trừ lô đã quá hạn sử dụng
                    // (expired_at < hôm nay) — an toàn thực phẩm; lô hết hạn đúng
                    // hôm nay vẫn dùng được trong ngày.
                    ->where(fn ($q) => $q->whereNull('expired_at')->orWhere('expired_at', '>=', now()->toDateString()))
                    ->orderByRaw('expired_at IS NULL, expired_at ASC')
                    ->orderBy('id', 'ASC')
                    ->lockForUpdate()
                    ->get();

                if ($batches->sum('current_quantity') < $qtyNeeded && !self::allowNegativeStock()) {
                    // Spec P4-A1: phân biệt BTP thiếu để POS gợi ý tạo phiếu chế biến
                    $mat = Material::find($materialId);
                    $isBtp = ProductionRecipe::where('material_id', $materialId)->exists();
                    $ex = new Exception("Nguyên vật liệu #{$materialId} không đủ tồn kho để đáp ứng đơn hàng.");
                    $ex->btpShortage = $isBtp ? [
                        'material_id' => $materialId,
                        'material_name' => $mat?->name ?? ('#' . $materialId),
                        'available' => (float) $batches->sum('current_quantity'),
                        'needed' => (float) $qtyNeeded,
                        'unit' => $mat?->unit ?? '',
                    ] : null;
                    throw $ex;
                }

                $remaining = $qtyNeeded;
                foreach ($batches as $batch) {
                    if ($remaining <= 0) {
                        break;
                    }
                    $deduct = min((float) $batch->current_quantity, $remaining);
                    $batch->current_quantity -= $deduct;
                    if ((float) $batch->current_quantity < 0.001) { // Gói 55 p11w: epsilon thay vì == 0
                        $batch->status = 'exhausted';
                    }
                    $batch->save();
                    // Gói 55 p11ac: cộng dồn giá vốn theo lượng trừ
                    $costs[$materialId]['total_cost'] = ($costs[$materialId]['total_cost'] ?? 0) + $deduct * (float) $batch->unit_cost;
                    $costs[$materialId]['total_qty'] = ($costs[$materialId]['total_qty'] ?? 0) + $deduct;
                    // Gói 55 p11ad: nhật ký xuất kho từng lô
                    $movementIds[] = \App\Models\StockMovement::create([
                        'branch_id' => $branchId,
                        'material_id' => $materialId,
                        'batch_id' => $batch->id,
                        'quantity' => $deduct,
                        'unit_cost' => (float) $batch->unit_cost,
                        'reference_type' => $ref['type'] ?? null,
                        'reference_id' => $ref['id'] ?? null,
                        'note' => $ref['note'] ?? null,
                    ])->id;
                    $remaining -= $deduct;
                }
                if ($remaining > 0.0001) {
                    // Bán âm kho (công tắc bật): phần thiếu ghi lô âm kho,
                    // giá vốn phần âm theo giá vốn gần nhất để COGS đủ lượng.
                    $avgSoFar = !empty($costs[$materialId]['total_qty'])
                        ? $costs[$materialId]['total_cost'] / $costs[$materialId]['total_qty'] : null;
                    $neg = $this->deductShortageNegative($branchId, (int) $materialId, $remaining, $ref, $movementIds, $avgSoFar);
                    $costs[$materialId]['total_cost'] = ($costs[$materialId]['total_cost'] ?? 0) + $remaining * $neg['unit_cost'];
                    $costs[$materialId]['total_qty'] = ($costs[$materialId]['total_qty'] ?? 0) + $remaining;
                }
            }
            // Trả về giá vốn bình quân gia quyền từng nguyên liệu
            $avg = [];
            foreach ($costs as $mid => $c) {
                $avg[$mid] = $c['total_qty'] > 0 ? $c['total_cost'] / $c['total_qty'] : 0;
            }
            return $avg;
        });
    }

    /**
     * Gói 4 (2026-10-04): Nhập kho trực tiếp 1 lô mới cho nguyên liệu.
     * Dùng cho thành phẩm sau chế biến và điều chỉnh tăng khi kiểm kê.
     */
    public function addStock(int $branchId, int $materialId, float $qty, ?string $batchCode = null, ?string $note = null, ?float $unitCost = null): \App\Models\Batch
    {
        return DB::transaction(function () use ($branchId, $materialId, $qty, $batchCode, $note, $unitCost) {
            return \App\Models\Batch::create([
                'branch_id' => $branchId,
                'material_id' => $materialId,
                // Luật bỏ gạch mở rộng (2026-10-21 ~23:09): mã lô SX nối liền không '-'
                'batch_code' => $batchCode ?? ('SX' . date('Ymd') . strtoupper(\Illuminate\Support\Str::random(6))),
                'initial_quantity' => $qty,
                'current_quantity' => $qty,
                // Audit 2026-10-23 KHO-08: lô BTP mang giá vốn thật do caller
                // tính (tổng giá NL vào / sản lượng); null -> 0 như cũ.
                'unit_cost' => $unitCost ?? 0,
                'status' => 'active',
            ]);
        });
    }

    /**
     * Audit 2026-10-23 KHO-01: tách đơn — chuyển phần nhật ký trừ kho tương ứng
     * với các dòng đã tách sang đơn mới, để hủy đơn nào hoàn đúng phần đơn đó
     * (tổng hoàn của cả 2 đơn = đúng tổng đã trừ, không trùng/không thiếu).
     * $movedLines cùng định dạng calculateNeeds(). KHÔNG tự bọc transaction —
     * caller (split) đang ở trong transaction.
     */
    public function reassignMovementsForSplit(int $fromOrderId, int $toOrderId, array $movedLines): void
    {
        $needs = $this->calculateNeeds($movedLines);
        if (!$needs) return;
        $movements = \App\Models\StockMovement::where('reference_type', 'order')
            ->where('reference_id', $fromOrderId)
            ->where('quantity', '>', 0)
            ->orderBy('id')
            ->get();
        foreach ($movements as $m) {
            $mid = $m->material_id;
            if (empty($needs[$mid]) || $needs[$mid] <= 0.0001) continue;
            $move = min((float) $m->quantity, (float) $needs[$mid]);
            if ($move <= 0) continue;
            if ($move >= (float) $m->quantity - 0.0001) {
                $m->update(['reference_id' => $toOrderId]);
            } else {
                // Tách dòng nhật ký: giảm dòng gốc, lập dòng mới thuộc đơn mới
                $m->update(['quantity' => (float) $m->quantity - $move]);
                \App\Models\StockMovement::create([
                    'branch_id' => $m->branch_id,
                    'material_id' => $mid,
                    'batch_id' => $m->batch_id,
                    'quantity' => $move,
                    'unit_cost' => (float) $m->unit_cost,
                    'reference_type' => 'order',
                    'reference_id' => $toOrderId,
                    'note' => $m->note,
                ]);
            }
            $needs[$mid] -= $move;
        }
    }

    /**
     * Hoàn trả nguyên liệu vào kho khi hủy/gộp đơn.
     * Gói SEC2: ưu tiên hoàn vào ĐÚNG lô đã trừ (tra cứu stock_movements của đơn),
     * thay vì lô id lớn nhất — giữ đúng cơ sở giá vốn FIFO.
     * Đợt 2 (2026-12-12, phán hoàn kho): hoàn đúng số đã trừ gốc theo nhật ký;
     * phần nhật ký mồ côi (batch_id NULL / lô đã mất) hoàn theo số trên chính
     * dòng nhật ký qua fallback CÓ ghi nhật ký; đơn cũ hoàn toàn không nhật ký
     * mới buộc tính theo BOM lúc hủy, vẫn bắt buộc ghi dòng âm đối ứng.
     *
     * @param array $lines [['product_id' => int, 'product_option_id' => int|null, 'quantity' => int]]
     * @param int|null $orderId ID đơn hàng (để tra cứu lô đã trừ)
     */
    public function restock(int $branchId, array $lines, ?int $orderId = null): void
    {
        $needs = $this->calculateNeeds($lines);

        DB::transaction(function () use ($branchId, $needs, $orderId) {
            $movements = $orderId
                ? \App\Models\StockMovement::where('reference_type', 'order')
                    ->where('reference_id', $orderId)
                    ->orderBy('id')
                    ->get()
                : collect();

            // Đối chiếu nhật ký của đơn (chống hoàn 2 lần theo số dư từng lô,
            // vá 2026-11-12): đã xuất − đã hoàn = phần còn phải hoàn. Đợt 2
            // gom thêm phần mồ côi + trần hoàn theo nguyên liệu.
            $deducted = []; // batch_id => ['material_id' =>, 'qty' => tổng đã xuất, 'unit_cost' => giá dòng xuất gần nhất]
            $returned = []; // batch_id => tổng đã hoàn (giá trị dương)
            $orphanDeducted = []; // material_id => đã xuất ở dòng batch_id NULL
            $orphanReturned = []; // material_id => đã hoàn ở dòng batch_id NULL
            $totalDeducted = []; // material_id => tổng đã xuất mọi dòng
            $totalReturned = []; // material_id => tổng đã hoàn mọi dòng (trừ dòng fallback BOM đơn cũ)
            $hasBomFallback = false; // đã hoàn fallback theo BOM cho đơn cũ không nhật ký
            foreach ($movements as $m) {
                $qty = (float) $m->quantity;
                if ($qty > 0) {
                    $totalDeducted[$m->material_id] = ($totalDeducted[$m->material_id] ?? 0) + $qty;
                    if ($m->batch_id === null) {
                        $orphanDeducted[$m->material_id] = ($orphanDeducted[$m->material_id] ?? 0) + $qty;
                    } else {
                        $deducted[$m->batch_id]['material_id'] = $m->material_id;
                        $deducted[$m->batch_id]['qty'] = ($deducted[$m->batch_id]['qty'] ?? 0) + $qty;
                        $deducted[$m->batch_id]['unit_cost'] = (float) $m->unit_cost;
                    }
                } elseif ($qty < 0) {
                    // Dòng fallback BOM hoàn cho lần trừ TRƯỚC thời nhật ký —
                    // không tính vào trần hoàn của các lần trừ có nhật ký sau
                    // đó (chu trình hoàn tác → xác nhận lại → hủy vẫn hoàn đủ).
                    if ($m->note === 'Hoàn kho fallback đơn cũ không nhật ký') {
                        $hasBomFallback = true;
                        continue;
                    }
                    $totalReturned[$m->material_id] = ($totalReturned[$m->material_id] ?? 0) + abs($qty);
                    if ($m->batch_id === null) {
                        $orphanReturned[$m->material_id] = ($orphanReturned[$m->material_id] ?? 0) + abs($qty);
                    } else {
                        $returned[$m->batch_id] = ($returned[$m->batch_id] ?? 0) + abs($qty);
                    }
                }
            }

            // Lô nhận hoàn fallback: ưu tiên lô active mới nhất chưa quá hạn,
            // không có mới xét lô exhausted chưa quá hạn; không có lô nào thì
            // tạo lô mới giá vốn 0 — lượng hoàn không biến mất lặng lẽ.
            $receiveFallback = function (int $materialId, float $qty, string $note) use ($branchId, $orderId) {
                $batch = null;
                foreach (['active', 'exhausted'] as $status) {
                    $batch = Batch::where('branch_id', $branchId)
                        ->where('material_id', $materialId)
                        ->where('status', $status)
                        ->where(fn ($q) => $q->whereNull('expired_at')->orWhere('expired_at', '>=', now()->toDateString()))
                        ->orderBy('id', 'desc')
                        ->lockForUpdate()
                        ->first();
                    if ($batch) {
                        break;
                    }
                }
                if ($batch) {
                    $batch->current_quantity += $qty;
                    if ($batch->status === 'exhausted' && (float) $batch->current_quantity > 0) {
                        $batch->status = 'active';
                    }
                    $batch->save();
                } else {
                    $batch = $this->addStock($branchId, $materialId, $qty, null, $note, 0);
                }
                // Bắt buộc ghi dòng âm đối ứng để số dư biến động khớp tồn.
                \App\Models\StockMovement::create([
                    'branch_id' => $branchId,
                    'material_id' => $materialId,
                    'batch_id' => $batch->id,
                    'quantity' => -$qty,
                    'unit_cost' => (float) $batch->unit_cost,
                    'reference_type' => $orderId ? 'order' : null,
                    'reference_id' => $orderId,
                    'note' => $note,
                ]);
            };

            if (!empty($totalDeducted)) {
                // 1. Đường chính: hoàn đúng phần còn lại vào đúng lô đã trừ.
                // Audit 2026-10-23 KHO-13: đơn ĐÃ có nhật ký thì KHÔNG tính
                // lại theo định mức lúc hủy cho phần này.
                $returnedNow = []; // material_id => đã hoàn trong lần gọi này
                $orphanPool = $orphanDeducted; // material_id => phần mồ côi chờ hoàn fallback
                foreach ($deducted as $batchId => $d) {
                    $qty = $d['qty'] - ($returned[$batchId] ?? 0);
                    if ($qty < 0.001) {
                        continue; // lô này đã hoàn đủ
                    }
                    $batch = Batch::where('id', $batchId)->lockForUpdate()->first();
                    if (!$batch) {
                        // Lô đã mất: phần này thành mồ côi, hoàn fallback theo
                        // đúng số trên dòng nhật ký thay vì mất hẳn.
                        $orphanPool[$d['material_id']] = ($orphanPool[$d['material_id']] ?? 0) + $qty;
                        continue;
                    }
                    $batch->current_quantity += $qty;
                    if ($batch->status === 'exhausted' && (float) $batch->current_quantity > 0) {
                        $batch->status = 'active';
                    }
                    $batch->save();
                    // Ghi log hoàn (số âm) để đối ứng với dòng xuất
                    \App\Models\StockMovement::create([
                        'branch_id' => $branchId,
                        'material_id' => $d['material_id'],
                        'batch_id' => $batch->id,
                        'quantity' => -$qty,
                        'unit_cost' => $d['unit_cost'],
                        'reference_type' => 'order',
                        'reference_id' => $orderId,
                        'note' => 'Hoàn kho khi hủy/gộp đơn',
                    ]);
                    $returnedNow[$d['material_id']] = ($returnedNow[$d['material_id']] ?? 0) + $qty;
                }

                // 2. Phần mồ côi: hoàn theo số đã trừ gốc trên dòng nhật ký,
                // trần hoàn theo nguyên liệu = đã trừ − đã hoàn (mọi dòng),
                // trừ phần đường chính vừa hoàn trong lần gọi này.
                foreach ($orphanPool as $materialId => $poolQty) {
                    $ceiling = ($totalDeducted[$materialId] ?? 0)
                        - ($totalReturned[$materialId] ?? 0)
                        - ($returnedNow[$materialId] ?? 0);
                    $qty = min($poolQty - ($orphanReturned[$materialId] ?? 0), $ceiling);
                    if ($qty < 0.001) {
                        continue;
                    }
                    $receiveFallback($materialId, $qty, 'Hoàn kho nhật ký mồ côi (lô đã mất)');
                }
                return;
            }

            // 3. Fallback đơn cũ hoàn toàn không nhật ký trừ: lượng buộc tính
            // theo BOM hiện hành (không còn nguồn số đã trừ gốc), hoàn MỘT
            // lần — dòng âm ghi lại làm mốc, lần gọi sau không hoàn nữa.
            if ($hasBomFallback) {
                return;
            }
            foreach ($needs as $materialId => $qty) {
                if ($qty < 0.001) {
                    continue;
                }
                $receiveFallback($materialId, (float) $qty, 'Hoàn kho fallback đơn cũ không nhật ký');
            }
        });
    }
}
