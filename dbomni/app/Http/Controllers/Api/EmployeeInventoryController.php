<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Batch;
use App\Models\Employee;
use App\Models\Material;
use App\Models\Partner;
use App\Models\Production;
use App\Models\ProductionItem;
use App\Models\ProductionRecipe;
use App\Models\Stocktake;
use App\Services\InventoryService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

// Gói 43: API kho cho nhân viên (3 trang mobile /kiem-ke, /che-bien, /nhap-kho).
// Mọi endpoint ép branch_id từ token NV, không nhận từ client.
class EmployeeInventoryController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;

    private function emp(Request $request): Employee
    {
        /** @var Employee $emp */
        $emp = $request->user();
        return $emp;
    }

    // ---------- Danh mục dùng chung ----------

    // Gói 55 p11t: chi nhánh kiểm kê — mặc định = chi nhánh ca đang chấm công

    // Gói phiên Hub (2026-11-05): cổng PIN step-up cho hành động chạy thẳng —
    // token do POST /employee/pin-verify cấp (Cache 'pin_token:{purpose}:{id}',
    // sống 5 phút). Thiếu/sai/hết hạn → 403 mã PIN_REQUIRED đúng khuôn cụm duyệt.
    private function requirePinToken(Request $request, Employee $emp, string $purpose, string $message): ?\Illuminate\Http\JsonResponse
    {
        $token = (string) $request->input('pin_token', '');
        $valid = $token !== '' && hash_equals((string) \Illuminate\Support\Facades\Cache::get('pin_token:' . $purpose . ':' . $emp->id), $token);
        if (!$valid) {
            return response()->json(['success' => false, 'code' => 'PIN_REQUIRED', 'message' => $message], 403);
        }
        return null;
    }

    public function branches(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        // Ca đang làm: chấm công hôm nay có check_in chưa check_out
        $shift = \App\Models\Attendance::where('employee_id', $emp->id)
            ->whereDate('date', now()->toDateString())
            ->whereNotNull('check_in')
            ->whereNull('check_out')
            ->latest('id')->first();
        $currentBranchId = $shift?->branch_id ?? $emp->branch_id;
        // Các chi nhánh NV được phép kiểm kê
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $branchIds = array_unique($branchIds);
        // Vá A2 (2026-11-13): token có CN phiên -> meta chỉ còn CN phiên.
        $sessionBranchId = $this->sessionBranchId($emp);
        if ($sessionBranchId !== null) {
            $branchIds = [$sessionBranchId];
            $currentBranchId = $sessionBranchId;
        }
        $branches = \App\Models\Branch::whereIn('id', $branchIds)->orderBy('name')->get(['id', 'name']);
        // Kèm danh sách loại nguyên liệu để lọc
        $categories = \App\Models\MaterialCategory::orderBy('sort_order')->orderBy('name')->get(['id', 'name', 'sort_order']);
        return response()->json([
            'success' => true,
            'data' => [
                'branches' => $branches,
                'current_branch_id' => (int) $currentBranchId,
                'categories' => $categories,
            ],
        ]);
    }

    public function materials(Request $request): JsonResponse
    {
        $data = Material::with('category:id,name,sort_order', 'units')
            ->orderBy('name')
            ->get()
            ->map(fn ($m) => [
                'id' => $m->id,
                'name' => $m->name,
                'unit' => $m->unit,
                'type' => $m->type,
                'category_name' => $m->category?->name,
                'category_sort' => (int) ($m->category?->sort_order ?? 999), // Gói 55 p11g: thứ tự hiển thị
                'material_category_id' => $m->material_category_id, // Gói 55 p11w
                'is_active' => (bool) $m->is_active, // Gói 55 p11w
                'purchase_unit' => $m->purchase_unit,
                'conversion_rate' => (float) ($m->conversion_rate ?: 1),
                // Spec đặt hàng NCC §6A (2026-11-08): đơn vị quy đổi của từng
                // nguyên liệu để form đặt hàng Hub có ô chọn đơn vị như Admin
                // (trường cộng thêm — các trang Hub cũ bỏ qua).
                'units' => $m->units->map(fn ($u) => [
                    'unit_name' => $u->unit_name,
                    'conversion_rate' => (float) $u->conversion_rate,
                ])->values(),
            ]);
        return response()->json(['success' => true, 'data' => $data]);
    }

    public function suppliers(Request $request): JsonResponse
    {
        $data = Partner::where('type', 'supplier')->where('is_active', true)
            ->orderBy('name')
            ->get(['id', 'name', 'phone']);
        return response()->json(['success' => true, 'data' => $data]);
    }

    // ---------- Kiểm kê ----------

    public function stocktakes(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        // Gói 55: hiện phiếu của tất cả CN NV được phép (không chỉ CN mặc định)
        // Vá A2 (2026-11-13): phạm vi hiệu lực — token có CN phiên chỉ thấy CN phiên.
        $branchIds = $this->effectiveBranchScope($emp);
        $list = Stocktake::whereIn('branch_id', $branchIds)
            ->with('branch:id,name')
            ->orderByDesc('id')->limit(20)->get()
            ->map(fn ($s) => [
                'id' => $s->id,
                'type' => $s->type,
                'status' => $s->status,
                'note' => $s->note,
                'checked_at' => $s->checked_at,
                'created_at' => $s->created_at,
                'branch_name' => $s->branch?->name,
                'total_items' => $s->items()->count(),
                'counted_items' => $s->items()->whereNotNull('counted_qty')->count(),
            ]);
        return response()->json(['success' => true, 'data' => $list]);
    }

    public function storeStocktake(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        $v = $request->validate([
            'type' => 'nullable|in:daily,weekly,monthly,spontaneous',
            'note' => 'nullable|string|max:255',
            'branch_id' => 'nullable|exists:branches,id', // Gói 55 p11t: chọn chi nhánh
            'category_ids' => 'nullable|array', // Gói 55 p11t: lọc theo loại NL
            'category_ids.*' => 'exists:material_categories,id',
        ]);
        // Chi nhánh kiểm kê: ưu tiên param, mặc định = chi nhánh NV
        // Vá A2 (2026-11-13): không param -> CN hiệu lực (CN phiên nếu có);
        // có param lệch CN phiên -> 403 đúng câu phiên qua enforce.
        $branchId = !empty($v['branch_id']) ? (int) $v['branch_id'] : $this->resolveEmployeeBranch($emp, null);
        $this->enforceSessionBranch($emp, (int) $branchId);
        // Gói 55: validate quyền chi nhánh (NV chỉ được kiểm kê CN mình được phân công)
        $allowedBranchIds = $emp->branches()->pluck('branches.id')->map(fn ($i) => (int) $i)->toArray();
        if ($emp->branch_id) $allowedBranchIds[] = (int) $emp->branch_id;
        $allowedBranchIds = array_unique($allowedBranchIds);
        if (!in_array((int) $branchId, $allowedBranchIds, true)) {
            return response()->json(['success' => false, 'message' => 'Bạn không có quyền kiểm kê chi nhánh này.'], 403);
        }
        $catIds = !empty($v['category_ids']) ? array_map('intval', $v['category_ids']) : null;
        // Nếu đã có phiếu nháp hôm nay của CN → kiểm tra có khớp bộ lọc không
        $existing = Stocktake::where('branch_id', $branchId)
            ->where('status', 'draft')
            ->whereDate('created_at', now()->toDateString())
            ->latest('id')->first();
        if ($existing) {
            // Gói 55 p11v: nếu có chọn loại NL mà phiếu cũ không khớp → xóa phiếu cũ tạo mới
            if ($catIds !== null) {
                $existingCatIds = $existing->items()
                    ->join('materials', 'stocktake_items.material_id', '=', 'materials.id')
                    ->distinct()->pluck('materials.material_category_id')
                    ->map(fn ($c) => (int) $c)->filter()->values()->toArray();
                sort($existingCatIds);
                $sortedCatIds = $catIds;
                sort($sortedCatIds);
                if ($existingCatIds !== $sortedCatIds) {
                    // Xóa phiếu cũ (chưa chốt) để tạo mới theo bộ lọc
                    $existing->items()->delete();
                    $existing->delete();
                    $existing = null;
                }
            }
            if ($existing) {
                // Gói 55 p11t: withTrashed để hiện tên NL đã xóa mềm
                return response()->json(['success' => true, 'data' => $existing->load(['items.material' => fn ($q) => $q->withTrashed(), 'items.material.category:id,name,sort_order']), 'resumed' => true]);
            }
        }
        $st = DB::transaction(function () use ($emp, $v, $branchId, $catIds) {
            $st = Stocktake::create([
                'code' => Stocktake::nextCode(), // Rà mã 2026-10-20
                'branch_id' => $branchId,
                'employee_id' => $emp->id,
                'type' => $v['type'] ?? 'daily',
                'status' => 'draft',
                'note' => $v['note'] ?? null,
            ]);
            // Gói 55: gom tồn kho 1 query (tránh N+1)
            $stockMap = Batch::where('branch_id', $branchId)
                ->where('status', 'active')
                ->groupBy('material_id')
                ->selectRaw('material_id, SUM(current_quantity) as total')
                ->pluck('total', 'material_id');
            $itemRows = [];
            // Gói 55 p11w: chỉ lấy nguyên liệu đang hoạt động
            foreach (Material::where('is_active', true)->get() as $material) {
                // Gói 55 p11t: lọc theo loại NL nếu có chọn
                if ($catIds !== null && !in_array((int) $material->material_category_id, $catIds, true)) {
                    continue;
                }
                $itemRows[] = [
                    'material_id' => $material->id,
                    'system_qty' => (float) ($stockMap[$material->id] ?? 0),
                    'counted_qty' => null,
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
            }
            if (!empty($itemRows)) {
                $st->items()->createMany($itemRows);
            }
            return $st;
        });
        return response()->json(['success' => true, 'message' => 'Đã tạo phiếu kiểm kê.', 'data' => $st->load(['items.material' => fn ($q) => $q->withTrashed(), 'items.material.category:id,name,sort_order'])], 201);
    }

    public function showStocktake(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        // Gói 55 p11u: cho phép mở phiếu của các chi nhánh NV được phép (không chỉ CN mặc định)
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $branchIds = array_unique($branchIds);
        $st = Stocktake::with(['items.material' => fn ($q) => $q->withTrashed(), 'items.material.category:id,name,sort_order'])
            ->whereIn('branch_id', $branchIds)->findOrFail($id);
        $this->enforceSessionBranch($emp, (int) $st->branch_id); // Vá A2: phiếu lệch CN phiên -> 403
        // Spec bổ sung kiểm kho (2026-12-08) hạng mục 1: cột đối chiếu lần kiểm
        // gần nhất cho từng dòng (tính lúc đọc, cùng nguồn với phía Admin).
        $prev = \App\Models\Stocktake::prevCountsFor($st);
        foreach ($st->items as $it) {
            $p = $prev[(int) $it->material_id] ?? null;
            $it->setAttribute('prev_counted_qty', $p['qty'] ?? null);
            $it->setAttribute('prev_checked_date', $p['date'] ?? null);
        }
        return response()->json(['success' => true, 'data' => $st]);
    }

    public function updateStocktakeCounts(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        // Gói 55 p11u: cho phép các chi nhánh NV được phép
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $st = Stocktake::whereIn('branch_id', array_unique($branchIds))->findOrFail($id);
        $this->enforceSessionBranch($emp, (int) $st->branch_id); // Vá A2: phiếu lệch CN phiên -> 403
        if ($st->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Phiếu đã chốt.'], 422);
        }
        $v = $request->validate([
            'items' => 'required|array|min:1|max:500',
            'items.*.stocktake_item_id' => 'required|exists:stocktake_items,id',
            'items.*.counted_qty' => 'required|numeric|min:0',
        ]);
        // Gói 55: kiểm tra tất cả item đều thuộc phiếu trước khi update (tránh bỏ qua lặng lẽ)
        $ids = collect($v['items'])->pluck('stocktake_item_id');
        $validCount = $st->items()->whereIn('id', $ids)->count();
        if ($validCount < count($v['items'])) {
            return response()->json([
                'success' => false,
                'message' => 'Có ' . (count($v['items']) - $validCount) . ' dòng không thuộc phiếu kiểm kê này.',
            ], 422);
        }
        DB::transaction(function () use ($st, $v) {
            foreach ($v['items'] as $it) {
                $st->items()->where('id', $it['stocktake_item_id'])->update(['counted_qty' => $it['counted_qty']]);
            }
        });
        return response()->json(['success' => true, 'message' => 'Đã lưu số liệu.']);
    }

    public function confirmStocktake(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        if ($pinErr = $this->requirePinToken($request, $emp, 'stocktake_confirm', 'Cần xác nhận PIN để chốt kiểm kê.')) {
            return $pinErr;
        }
        // Gói 55 p11u: cho phép các chi nhánh NV được phép
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $st = Stocktake::with('items')->whereIn('branch_id', array_unique($branchIds))->findOrFail($id);
        $this->enforceSessionBranch($emp, (int) $st->branch_id); // Vá A2: phiếu lệch CN phiên -> 403
        if ($st->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Phiếu đã chốt.'], 422);
        }
        // Gói 55 p11ac: chặn chốt phiếu trống
        if ($st->items->count() === 0) {
            return response()->json(['success' => false, 'message' => 'Phiếu trống, không thể chốt.'], 422);
        }
        $missing = $st->items->whereNull('counted_qty')->count();
        if ($missing > 0) {
            return response()->json(['success' => false, 'message' => "Còn {$missing} nguyên liệu chưa nhập số đếm."], 422);
        }
        $v = $request->validate(['checked_at' => 'nullable|date']);
        $st->update([
            'status' => 'confirmed',
            'checked_at' => $v['checked_at'] ?? now(),
            'employee_id' => $st->employee_id ?? $emp->id,
        ]);
        // Gói 19: chốt chỉ ghi nhận chênh lệch, KHÔNG tự điều chỉnh kho
        // Gói 55 p11b: tổng giá trị chênh vượt ngưỡng → tự sinh đề xuất điều chỉnh (chờ duyệt)
        $rows = $st->items->map(fn ($it) => [
            'material_id' => $it->material_id,
            'system_qty' => (float) $it->system_qty,
            'counted_qty' => (float) $it->counted_qty,
            'diff' => (float) $it->counted_qty - (float) $it->system_qty,
        ])->all();
        $adjCount = 0;
        try {
            $adjCount = \App\Models\StocktakeAdjustment::createFromConfirmed($st->fresh(), $rows, $emp->id);
        } catch (\Exception $adjEx) {
            \Log::warning('Không tạo được đề xuất điều chỉnh kiểm kê #' . $st->id . ': ' . $adjEx->getMessage());
        }
        return response()->json([
            'success' => true,
            'message' => 'Đã chốt kiểm kê.'
                . ($adjCount > 0 ? " Đã tạo {$adjCount} đề xuất điều chỉnh chờ quản lý duyệt." : ''),
            'adjustments_created' => $adjCount,
        ]);
    }

    // Gói 55 p11w: thêm nguyên liệu vào phiếu nháp
    public function addStocktakeItems(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $st = Stocktake::whereIn('branch_id', array_unique($branchIds))->findOrFail($id);
        $this->enforceSessionBranch($emp, (int) $st->branch_id); // Vá A2: phiếu lệch CN phiên -> 403
        if ($st->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Phiếu đã chốt, không thể thêm.'], 422);
        }
        $v = $request->validate([
            'material_ids' => 'required|array|min:1',
            'material_ids.*' => 'exists:materials,id',
        ]);
        $existingIds = $st->items()->pluck('material_id')->toArray();
        $newIds = array_diff($v['material_ids'], $existingIds);
        if (empty($newIds)) {
            return response()->json(['success' => false, 'message' => 'Các nguyên liệu đã có trong phiếu.'], 422);
        }
        // Tính tồn hệ thống 1 lần
        $stocks = \App\Models\Batch::where('branch_id', $st->branch_id)
            ->whereIn('material_id', $newIds)
            ->where('status', 'active')
            ->groupBy('material_id')
            ->selectRaw('material_id, SUM(current_quantity) as total')
            ->pluck('total', 'material_id');
        $items = [];
        foreach ($newIds as $mid) {
            $items[] = [
                'material_id' => $mid,
                'system_qty' => (float) ($stocks[$mid] ?? 0),
                'counted_qty' => null,
            ];
        }
        $st->items()->createMany($items);
        return response()->json(['success' => true, 'message' => 'Đã thêm ' . count($items) . ' nguyên liệu.', 'data' => $st->load(['items.material' => fn ($q) => $q->withTrashed(), 'items.material.category:id,name,sort_order'])]);
    }

    // Gói 55 p11w: xóa dòng khỏi phiếu nháp
    public function removeStocktakeItem(Request $request, int $id, int $itemId): JsonResponse
    {
        $emp = $this->emp($request);
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $st = Stocktake::whereIn('branch_id', array_unique($branchIds))->findOrFail($id);
        $this->enforceSessionBranch($emp, (int) $st->branch_id); // Vá A2: phiếu lệch CN phiên -> 403
        if ($st->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Phiếu đã chốt, không thể xóa.'], 422);
        }
        $deleted = $st->items()->where('id', $itemId)->delete();
        if (!$deleted) {
            return response()->json(['success' => false, 'message' => 'Không tìm thấy dòng.'], 404);
        }
        return response()->json(['success' => true, 'message' => 'Đã xóa khỏi phiếu.']);
    }

    // Gói 55 p11w: hủy/xóa phiếu nháp
    public function deleteStocktake(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        $branchIds = $emp->branches()->pluck('branches.id')->toArray();
        if ($emp->branch_id) $branchIds[] = (int) $emp->branch_id;
        $st = Stocktake::whereIn('branch_id', array_unique($branchIds))->findOrFail($id);
        $this->enforceSessionBranch($emp, (int) $st->branch_id); // Vá A2: phiếu lệch CN phiên -> 403
        if ($st->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Chỉ được hủy phiếu nháp.'], 422);
        }
        $st->items()->delete();
        $st->delete();
        return response()->json(['success' => true, 'message' => 'Đã hủy phiếu kiểm kê.']);
    }

    // ---------- Chế biến ----------

    public function productionMaterials(Request $request): JsonResponse
    {
        // Gói 55 p11o: BTP = NL có định mức chế biến (thay cho type cũ)
        // Gói chế biến theo mẻ (2026-11-11): lọc thêm loại "Bán thành phẩm" —
        // chỉ món thuộc loại này VÀ có định mức mới được chế biến (Đại Vương
        // chốt). Loại xác định theo TÊN: schema material_categories không có
        // slug/code, cột materials.type đã bỏ dùng từ Gói 55 p11o.
        $semiIds = \App\Models\ProductionRecipe::distinct()->pluck('material_id');
        $data = Material::whereIn('id', $semiIds)
            ->whereHas('category', fn ($q) => $q->where('name', 'Bán thành phẩm'))
            ->orderBy('name')
            ->get(['id', 'name', 'unit']);
        return response()->json(['success' => true, 'data' => $data]);
    }

    public function productionRecipes(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        $v = $request->validate(['material_id' => 'required|exists:materials,id']);
        $material = Material::findOrFail($v['material_id']);
        $branchId = $this->resolveEmployeeBranch($emp, null); // Vá A2: CN hiệu lực (CN phiên nếu có)
        $recipes = ProductionRecipe::with('rawMaterial:id,name,unit')
            ->where('material_id', $material->id)->get()
            ->map(function ($r) use ($branchId) {
                $stock = (float) Batch::where('branch_id', $branchId)
                    ->where('material_id', $r->raw_material_id)
                    ->where('status', 'active')->sum('current_quantity');
                return [
                    'raw_material' => $r->rawMaterial,
                    'quantity' => (float) $r->quantity,
                    'batch_output_qty' => $r->batch_output_qty ? (float) $r->batch_output_qty : null, // Gói 55 p11c
                    'stock_qty' => $stock,
                ];
            });
        return response()->json(['success' => true, 'data' => [
            'material' => $material->only(['id', 'name', 'unit']),
            'batch_output_qty' => $recipes->first()['batch_output_qty'] ?? null, // SL mỗi mẻ
            'recipes' => $recipes,
        ]]);
    }

    public function storeProduction(Request $request, InventoryService $inv): JsonResponse
    {
        $emp = $this->emp($request);
        if ($pinErr = $this->requirePinToken($request, $emp, 'production', 'Cần xác nhận PIN để chạy sản xuất.')) {
            return $pinErr;
        }
        $v = $request->validate([
            'material_id' => 'required|exists:materials,id',
            // Gói chế biến theo mẻ (2026-11-11): ưu tiên batches (số mẻ, bước
            // 0,5) — server tự tính quantity; quantity chỉ còn là đường cũ
            // tương thích cho caller không gửi batches.
            'quantity' => 'nullable|numeric|min:0.01',
            'batches' => ['nullable', 'numeric', 'min:0.5', function (string $attribute, mixed $value, \Closure $fail) {
                if (abs((float) $value * 2 - round((float) $value * 2)) > 1e-9) {
                    $fail('Số mẻ phải là bội số của 0,5 (VD: 0,5 · 1 · 1,5 · 2).');
                }
            }],
            'note' => 'nullable|string|max:500',
        ]);
        $material = Material::findOrFail($v['material_id']);
        // Gói 55 p11o: bỏ gate type cũ — check định mức bên dưới đã đủ
        $recipes = ProductionRecipe::where('material_id', $material->id)->get();
        if ($recipes->isEmpty()) {
            return response()->json(['success' => false, 'code' => 'production_no_recipe', 'error' => 'production_no_recipe', 'message' => "Chưa có định mức chế biến cho {$material->name}."], 422);
        }
        // Gói chế biến theo mẻ (2026-11-11): có batches thì sản lượng do
        // server tính = số mẻ × batch_output_qty; mọi dòng định mức bắt buộc
        // đã cấu hình batch_output_qty > 0.
        $batchCount = !empty($v['batches']) ? (float) $v['batches'] : null;
        if ($batchCount !== null) {
            foreach ($recipes as $r) {
                if ((float) ($r->batch_output_qty ?? 0) <= 0) {
                    return response()->json(['success' => false, 'code' => 'production_batch_output_missing', 'error' => 'production_batch_output_missing', 'message' => $material->name . ' chưa cấu hình sản lượng mỗi mẻ. Vui lòng bổ sung ở tab Định mức trước khi chế biến theo mẻ.'], 422);
                }
            }
            $quantity = $batchCount * (float) $recipes->first()->batch_output_qty;
        } elseif (!empty($v['quantity'])) {
            $quantity = (float) $v['quantity'];
        } else {
            return response()->json(['success' => false, 'message' => 'Thiếu số mẻ cần chế biến.'], 422);
        }
        $branchId = $this->resolveEmployeeBranch($emp, null); // Vá A2: CN hiệu lực (CN phiên nếu có)
        try {
            $movementIds = []; // Gói 55 p11af: nhận id nhật ký xuất kho để gắn production_id sau
            $production = DB::transaction(function () use ($emp, $v, $material, $recipes, $inv, &$movementIds, $quantity, $batchCount, $branchId) {
                $needs = [];
                foreach ($recipes as $r) {
                    if ($batchCount !== null) {
                        // Gói chế biến theo mẻ (2026-11-11): NL cần = định mức/mẻ × số mẻ
                        $needs[$r->raw_material_id] = ($needs[$r->raw_material_id] ?? 0) + (float) $r->quantity * $batchCount;
                    } else {
                        // Gói 55 p11c: định mức theo mẻ — quantity là NL cho 1 mẻ (batch_output_qty đơn vị BTP)
                        $batchOut = (float) ($r->batch_output_qty ?: 1);
                        $batches = $quantity / $batchOut;
                        $needs[$r->raw_material_id] = ($needs[$r->raw_material_id] ?? 0) + (float) $r->quantity * $batches;
                    }
                }
                // Gói 55 p11af: ghi nhật ký xuất kho từng lô, gắn production_id sau
                $deducted = $inv->deductMaterialsDetailed((int) $branchId, $needs, [
                    'type' => 'production',
                    'note' => 'Chế biến ' . $material->name,
                ], $movementIds);
                // Audit 2026-10-23 KHO-08: giá vốn BTP = tổng giá NL vào / sản lượng
                $inputCost = 0;
                foreach ($deducted as $lines) {
                    foreach ($lines as $ln) {
                        $inputCost += (float) $ln['quantity'] * (float) $ln['unit_cost'];
                    }
                }
                $btpUnitCost = $quantity > 0 ? $inputCost / $quantity : 0;
                $outBatch = $inv->addStock((int) $branchId, (int) $material->id, $quantity, null, null, $btpUnitCost);
                $production = Production::create([
                    'branch_id' => $branchId,
                    'material_id' => $material->id,
                    'quantity' => $quantity,
                    'batches' => $batchCount, // Gói chế biến theo mẻ (2026-11-11): NULL khi đi đường quantity cũ
                    'employee_id' => $emp->id,
                    'note' => $v['note'] ?? null,
                ]);
                foreach ($deducted as $matId => $lines) {
                    $qty = array_sum(array_column($lines, 'quantity'));
                    ProductionItem::create([
                        'production_id' => $production->id,
                        'material_id' => $matId,
                        'quantity' => $qty,
                    ]);
                }
                // Gói 55 p11af: gắn production_id vào nhật ký xuất kho
                if (!empty($movementIds)) {
                    \App\Models\StockMovement::whereIn('id', $movementIds)->update(['reference_id' => $production->id]);
                }
                // Gói bổ sung ghi nhật ký biến động (2026-12-08, spec mục
                // 1.5): phía thành phẩm ra lò ghi 1 dòng nhập (âm = tăng tồn)
                // gắn thẳng id phiếu chế biến vừa tạo — cùng mẫu đường Admin.
                \App\Models\StockMovement::create([
                    'branch_id' => (int) $branchId,
                    'material_id' => (int) $material->id,
                    'batch_id' => $outBatch->id,
                    'quantity' => -$quantity,
                    'unit_cost' => $btpUnitCost,
                    'reference_type' => 'production',
                    'reference_id' => $production->id,
                    'note' => 'Chế biến ' . $material->name,
                ]);
                return $production;
            });
        } catch (\Exception $e) {
            return response()->json(['success' => false, 'message' => $this->clientErrorMessage($e)], 422);
        }
        return response()->json(['success' => true, 'message' => 'Chế biến thành công.', 'data' => $production->load(['material', 'items.material'])], 201);
    }

    public function productions(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        $list = Production::with(['material:id,name,unit', 'employee:id,full_name']) // UX 2026-10-26 (🟡 Hub): kèm đơn vị để Hub hiện số lượng có đơn vị
            ->where('branch_id', $this->resolveEmployeeBranch($emp, null))
            ->orderByDesc('id')->limit(30)->get()
            ->map(fn ($p) => [
                'id' => $p->id,
                'material_name' => $p->material?->name,
                'unit' => $p->material?->unit,
                'quantity' => (float) $p->quantity,
                'batches' => $p->batches !== null ? (float) $p->batches : null, // Gói chế biến theo mẻ (2026-11-11)
                'employee_name' => $p->employee?->full_name,
                'created_at' => $p->created_at,
            ]);
        return response()->json(['success' => true, 'data' => $list]);
    }

    // ---------- Nhập hàng (ủy quyền cho InboundReceiptController) ----------

    public function storeInboundReceipt(Request $request): JsonResponse
    {
        // InboundReceiptController@store đã tự ép branch theo Employee
        return app(InboundReceiptController::class)->store($request);
    }

    /**
     * K-R1: NV xem danh sách phiếu nhập nháp của mình (để theo dõi trạng thái duyệt).
     */
    public function myInboundReceipts(Request $request): JsonResponse
    {
        $emp = $request->user();
        // Cách ly CN phiên (2026-12-19): phiếu của mình nhưng chỉ ở CN phiên
        // đang chọn — không lẫn phiếu tạo ở chi nhánh khác.
        $q = \App\Models\InboundReceipt::with(['partner'])
            ->where('created_by_employee_id', $emp->id)
            ->whereIn('branch_id', $this->effectiveBranchScope($emp))
            ->orderByDesc('id');
        if ($request->filled('status')) $q->where('status', $request->input('status'));
        $per = min((int) $request->input('per_page', 20), 50);
        return response()->json(['success' => true, 'data' => $q->paginate($per)]);
    }

    // ---------- Đặt hàng NCC (spec 2026-11-08 §6A) ----------
    // Khuôn NhapKho phía NV: chi nhánh lấy từ PHIÊN Hub (resolve theo danh
    // sách phân công — branch_id lạ trong payload bị bỏ qua, T-10); logic
    // nghiệp vụ dùng chung PurchaseOrderService với phía Admin (T-11).
    // Phiếu đặt KHÔNG vào hàng chờ duyệt; NV tạo xong Đặt hàng được ngay.

    private function poService(): \App\Services\PurchaseOrderService
    {
        return app(\App\Services\PurchaseOrderService::class);
    }

    /** Phiếu của chi nhánh phiên; khác chi nhánh → 404 (không lộ tồn tại). */
    private function findBranchPurchaseOrder(Request $request, int $id): \App\Models\PurchaseOrder
    {
        $branchId = $this->resolveEmployeeBranch($this->emp($request), $request->input('branch_id'));
        $po = \App\Models\PurchaseOrder::findOrFail($id);
        if ((int) $po->branch_id !== (int) $branchId) {
            abort(404);
        }
        return $po;
    }

    public function purchaseOrders(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        $branchId = $this->resolveEmployeeBranch($emp, $request->input('branch_id'));
        $q = \App\Models\PurchaseOrder::with(['branch', 'partner', 'createdByUser', 'createdByEmployee.role', 'items'])
            ->where('branch_id', $branchId)
            ->orderByDesc('id');
        if ($request->filled('status')) $q->where('status', $request->input('status'));
        $per = min((int) $request->input('per_page', 20), 50);
        $page = $q->paginate($per);
        $svc = $this->poService();
        $page->getCollection()->transform(fn ($po) => $svc->present($po));
        return response()->json(['success' => true, 'data' => $page]);
    }

    public function storePurchaseOrder(Request $request): JsonResponse
    {
        $emp = $this->emp($request);
        $branchId = $this->resolveEmployeeBranch($emp, $request->input('branch_id'));
        $v = $this->poService()->validatePayload($request, false);
        $po = $this->poService()->create($v, $branchId, null, $emp->id);
        return response()->json([
            'success' => true,
            'message' => 'Đã tạo phiếu đặt hàng ' . $po->code . '.',
            'data' => $this->poService()->present($po, true),
        ], 201);
    }

    public function showPurchaseOrder(Request $request, int $id): JsonResponse
    {
        $po = $this->findBranchPurchaseOrder($request, $id);
        return response()->json(['success' => true, 'data' => $this->poService()->present($po, true)]);
    }

    public function updatePurchaseOrder(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        $po = $this->findBranchPurchaseOrder($request, $id);
        if ((int) $po->created_by_employee_id !== (int) $emp->id) {
            return response()->json(['success' => false, 'message' => 'Chỉ sửa được phiếu đặt do chính bạn tạo.'], 403);
        }
        $v = $this->poService()->validatePayload($request, false);
        $po = $this->poService()->updateDraft($po, $v);
        return response()->json([
            'success' => true,
            'message' => 'Đã cập nhật phiếu đặt hàng ' . $po->code . '.',
            'data' => $this->poService()->present($po, true),
        ]);
    }

    public function markOrderedPurchaseOrder(Request $request, int $id): JsonResponse
    {
        // §6A/T-10 chỉ khóa SỬA + HỦY theo người tạo; chuyển Đã đặt là việc
        // chung của chi nhánh (phiếu nháp của đồng nghiệp trong cùng CN cũng
        // chuyển được) — phạm vi khóa ở đây là chi nhánh phiên.
        $po = $this->findBranchPurchaseOrder($request, $id);
        $po = $this->poService()->markOrdered($po);
        return response()->json([
            'success' => true,
            'message' => 'Đã chuyển phiếu ' . $po->code . ' sang Đã đặt.',
            'data' => $this->poService()->present($po, true),
        ]);
    }

    public function cancelPurchaseOrder(Request $request, int $id): JsonResponse
    {
        $emp = $this->emp($request);
        $po = $this->findBranchPurchaseOrder($request, $id);
        if ((int) $po->created_by_employee_id !== (int) $emp->id) {
            return response()->json(['success' => false, 'message' => 'Chỉ hủy được phiếu đặt do chính bạn tạo.'], 403);
        }
        $po = $this->poService()->cancel($po, null, $emp->id);
        return response()->json([
            'success' => true,
            'message' => 'Đã hủy phiếu đặt hàng ' . $po->code . '.',
            'data' => $this->poService()->present($po, true),
        ]);
    }

    // Gói 55 p11aa: nhân viên tạo phiếu xuất (tạo nháp, admin chốt sau)
    public function storeOutboundReceipt(Request $request): JsonResponse
    {
        return app(\App\Http\Controllers\Api\OutboundController::class)->store($request);
    }

    // Gói 55 p11aa: nhân viên tạo phiếu chuyển kho (tạo nháp, admin chốt sau)
    public function storeStockTransfer(Request $request): JsonResponse
    {
        return app(\App\Http\Controllers\Api\StockTransferController::class)->store($request);
    }
}
