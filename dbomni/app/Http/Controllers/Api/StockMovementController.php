<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Batch;
use App\Models\InboundReceipt;
use App\Models\Order;
use App\Models\OutboundReceipt;
use App\Models\Production;
use App\Models\StockMovement;
use App\Models\Stocktake;
use App\Models\StocktakeAdjustment;
use App\Models\StockTransfer;
use App\Support\StockMovementPresenter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// Spec bổ sung kiểm kho (2026-12-08) hạng mục 4: lịch sử biến động kho (Admin).
// stock_movements KHÔNG có cột tồn-sau và người thực hiện — cả hai đều suy
// diễn lúc đọc theo spec (4.4 + 4.5), không migration.
class StockMovementController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;

    public function index(Request $request): JsonResponse
    {
        $v = $request->validate([
            'branch_id' => 'required|exists:branches,id',
            'material_id' => 'nullable|exists:materials,id',
            'from' => 'nullable|date',
            'to' => 'nullable|date',
            'type' => 'nullable|in:nhap,xuat,chuyen_di,chuyen_den,dieu_chinh_kiem_ke,che_bien,khac',
            'per_page' => 'nullable|integer|min:1|max:50',
        ]);
        $branchId = (int) $v['branch_id'];
        // Employee (nếu gọi trực tiếp): ép phạm vi CN phân công như mọi luồng kho.
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee && !in_array($branchId, $this->effectiveBranchScope($actor), true)) {
            return response()->json(['success' => false, 'message' => 'Chi nhánh không thuộc phạm vi của bạn.'], 403);
        }

        $q = StockMovement::with('material:id,name,unit')
            ->where('branch_id', $branchId)
            ->orderByDesc('created_at')->orderByDesc('id');
        if (!empty($v['material_id'])) $q->where('material_id', (int) $v['material_id']);
        if (!empty($v['from'])) $q->where('created_at', '>=', $v['from'] . ' 00:00:00');
        if (!empty($v['to'])) $q->where('created_at', '<=', $v['to'] . ' 23:59:59');
        if (!empty($v['type'])) $this->applyTypeFilter($q, $v['type'], $branchId);

        $page = $q->paginate(min((int) ($v['per_page'] ?? 50), 50));
        $rows = collect($page->items());

        // Bản ghi liên quan (nhãn phiếu + người thực hiện + phía chuyển kho):
        // nạp theo từng loại 1 lượt cho cả trang.
        $related = $this->loadRelated($rows);
        $transfers = $related['transfer'] ?? collect();

        // Tồn sau biến động (spec 4.4): tính trên TOÀN BỘ lịch sử của từng cặp
        // (CN, NL) có mặt trong trang — bộ lọc không làm sai số các dòng còn lại.
        $balances = $this->computeBalances($rows, $branchId);

        $data = $rows->map(function (StockMovement $m) use ($related, $transfers, $balances) {
            $rel = $m->reference_id ? ($related[(string) $m->reference_type][$m->reference_id] ?? null) : null;
            $group = StockMovementPresenter::groupOf($m, $transfers[$m->reference_id] ?? null);
            return [
                'id' => $m->id,
                'created_at' => $m->created_at,
                'material' => $m->material ? [
                    'id' => $m->material->id,
                    'name' => $m->material->name,
                    'unit' => $m->material->unit,
                ] : null,
                'type' => $group,
                'type_label' => StockMovementPresenter::groupLabel($group, $m->reference_type),
                'change' => StockMovementPresenter::changeOf($m),
                'balance_after' => $balances[$m->id] ?? null,
                'reference' => [
                    'type' => $m->reference_type,
                    'id' => $m->reference_id,
                    'label' => StockMovementPresenter::referenceLabel($m, $rel),
                ],
                'actor_name' => StockMovementPresenter::actorName($m, $rel),
            ];
        });

        return response()->json([
            'success' => true,
            'data' => $data,
            'meta' => [
                'current_page' => $page->currentPage(),
                'last_page' => $page->lastPage(),
                'per_page' => $page->perPage(),
                'total' => $page->total(),
            ],
        ]);
    }

    // Lọc theo nhóm hiển thị (ánh xạ ở StockMovementPresenter — đây chỉ là
    // điều kiện truy vấn tương ứng từng nhóm).
    private function applyTypeFilter($q, string $group, int $branchId): void
    {
        match ($group) {
            'nhap' => $q->where('reference_type', 'inbound'),
            'xuat' => $q->whereIn('reference_type', ['order', 'outbound']),
            'dieu_chinh_kiem_ke' => $q->whereIn('reference_type', ['adjustment', 'stocktake']),
            'che_bien' => $q->where('reference_type', 'production'),
            'chuyen_di' => $q->where('reference_type', 'transfer')
                ->whereExists(fn ($s) => $s->select(\DB::raw(1))->from('stock_transfers')
                    ->whereColumn('stock_transfers.id', 'stock_movements.reference_id')
                    ->where('stock_transfers.from_branch_id', $branchId)),
            'chuyen_den' => $q->where('reference_type', 'transfer')
                ->whereExists(fn ($s) => $s->select(\DB::raw(1))->from('stock_transfers')
                    ->whereColumn('stock_transfers.id', 'stock_movements.reference_id')
                    ->where('stock_transfers.to_branch_id', $branchId)),
            'khac' => $q->where(fn ($w) => $w->whereNotIn('reference_type', ['inbound', 'order', 'outbound', 'adjustment', 'stocktake', 'production', 'transfer'])
                    ->orWhereNull('reference_type')),
            default => null,
        };
    }

    /** Nạp bản ghi liên quan theo loại cho cả trang. @return array<string, \Illuminate\Support\Collection> */
    private function loadRelated($rows): array
    {
        $idsByType = [];
        foreach ($rows as $m) {
            if ($m->reference_id && $m->reference_type) {
                $idsByType[(string) $m->reference_type][] = (int) $m->reference_id;
            }
        }
        $models = [
            'inbound' => InboundReceipt::class,
            'outbound' => OutboundReceipt::class,
            'transfer' => StockTransfer::class,
            'adjustment' => StocktakeAdjustment::class,
            'stocktake' => Stocktake::class,
            'production' => Production::class,
            'order' => Order::class,
        ];
        $out = [];
        foreach ($idsByType as $type => $ids) {
            if (!isset($models[$type])) continue;
            $out[$type] = $models[$type]::whereIn('id', array_unique($ids))->get()->keyBy('id');
        }
        return $out;
    }

    /**
     * balance_after cho từng dòng trong trang: tồn hiện tại của cặp (CN, NL)
     * trừ tổng change của mọi dòng MỚI HƠN (toàn bộ lịch sử, không theo bộ lọc).
     *
     * @return array<int, float> khóa theo movement id
     */
    private function computeBalances($rows, int $branchId): array
    {
        $materialIds = $rows->pluck('material_id')->map(fn ($i) => (int) $i)->unique()->all();
        if (empty($materialIds)) return [];
        $current = Batch::where('branch_id', $branchId)
            ->whereIn('material_id', $materialIds)
            ->where('status', 'active')
            ->selectRaw('material_id, SUM(current_quantity) as qty')
            ->groupBy('material_id')
            ->pluck('qty', 'material_id');
        $balances = [];
        foreach ($materialIds as $mid) {
            $running = (float) ($current[$mid] ?? 0);
            $history = StockMovement::where('branch_id', $branchId)
                ->where('material_id', $mid)
                ->orderByDesc('created_at')->orderByDesc('id')
                ->get(['id', 'quantity']);
            foreach ($history as $h) {
                $balances[$h->id] = round($running, 4);
                $running -= StockMovementPresenter::changeOf($h);
            }
        }
        return $balances;
    }
}
