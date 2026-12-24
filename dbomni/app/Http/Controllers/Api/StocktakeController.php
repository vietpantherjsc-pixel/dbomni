<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Batch;
use App\Models\Material;
use App\Models\Stocktake;
use Exception;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

// Gói 4 (2026-10-04): Kiểm kê kho (ngày/tuần/tháng/đột xuất).
// Luồng: tạo phiếu (chụp tồn hệ thống) -> nhập số thực đếm -> chốt (chỉ GHI NHẬN chênh lệch, không tự điều chỉnh kho).
class StocktakeController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;

    // Đợt vá gộp gác chi nhánh (Đại Vương chốt 2026-11-08): khuôn gói Đặt
    // hàng — actor Employee chỉ thao tác trong các CN được phân công, phiếu
    // ngoài phân công coi như không tồn tại (404). Actor User giữ toàn quyền.
    protected function denyStocktakeBranch(Request $request, $branchId): ?JsonResponse
    {
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee && !in_array((int) $branchId, $this->effectiveBranchScope($actor), true)) {
            return response()->json(['success' => false, 'message' => 'Không tìm thấy phiếu kiểm kê.'], 404);
        }
        return null;
    }

    // Gói 19 (2026-10-09): Lịch sử kiểm kho — chốt phiếu chỉ GHI NHẬN chênh lệch,
    // KHÔNG tự động điều chỉnh tồn kho (quản lý quyết định xử lý sau).
    public function index(Request $request): JsonResponse
    {
        $query = Stocktake::with(['user', 'branch', 'items'])
            ->orderByRaw('checked_at IS NULL DESC')
            ->orderByDesc('checked_at')
            ->orderByDesc('id');
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $query->whereIn('branch_id', $this->effectiveBranchScope($actor));
        }
        if ($request->filled('branch_id')) {
            $query->where('branch_id', $request->query('branch_id'));
        }
        $list = $query->limit(50)->get()->map(function ($s) {
            $arr = $s->toArray();
            unset($arr['items']); // gọn payload danh sách
            $arr['total_items'] = $s->items->count();
            $arr['diff_items'] = $s->items->filter(function ($it) {
                return $it->counted_qty !== null
                    && abs((float) $it->counted_qty - (float) $it->system_qty) >= 0.005;
            })->count();
            return $arr;
        });
        return response()->json(['success' => true, 'data' => $list]);
    }

    public function show(Request $request, int $id): JsonResponse
    {
        $stocktake = Stocktake::with(['items.material.category', 'user', 'branch'])->findOrFail($id); // Gói 22: kèm loại NL
        if ($deny = $this->denyStocktakeBranch($request, $stocktake->branch_id)) return $deny;
        // Spec bổ sung kiểm kho (2026-12-08) hạng mục 1: cột đối chiếu lần kiểm
        // gần nhất — tính lúc đọc, gắn vào từng dòng (không lưu DB).
        $prev = Stocktake::prevCountsFor($stocktake);
        foreach ($stocktake->items as $it) {
            $p = $prev[(int) $it->material_id] ?? null;
            $it->setAttribute('prev_counted_qty', $p['qty'] ?? null);
            $it->setAttribute('prev_checked_date', $p['date'] ?? null);
        }
        return response()->json(['success' => true, 'data' => $stocktake]);
    }

    // Tạo phiếu kiểm kê + chụp tồn hệ thống
    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'branch_id' => 'required|exists:branches,id',
            // Chỉ số 360 §6.2 (2026-11-15): thêm loại 'quick_weekly' — phiếu
            // kiểm kê nhanh tuần cho nhóm NL giá trị cao (danh sách hệ sinh).
            'type' => 'nullable|in:daily,weekly,monthly,spontaneous,quick_weekly',
            'note' => 'nullable|string|max:255',
            'material_ids' => 'nullable|array',
            'material_ids.*' => 'exists:materials,id',
        ]);

        // Đợt vá gộp gác CN: NV tạo phiếu → CN resolve theo phân công như
        // khuôn inbound (gửi CN ngoài phân công → rơi về CN chính của NV).
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $validated['branch_id'] = $this->resolveEmployeeBranch($actor, $validated['branch_id']);
        }

        // Sổ #78 (2026-11-04, cùng họ #75/#76): user_id của stocktakes là FK
        // users, bảng không có cột employee — tính phần User của actor TRƯỚC
        // closure (NV → null, User → giữ nguyên như cũ).
        [$stocktakeUserId] = \App\Support\ApprovalActor::ids($request->user());
        $stocktake = DB::transaction(function () use ($validated, $request, $stocktakeUserId) {
            $stocktake = Stocktake::create([
                'code' => Stocktake::nextCode(), // Rà mã 2026-10-20
                'branch_id' => $validated['branch_id'],
                'user_id' => $stocktakeUserId,
                'type' => $validated['type'] ?? 'spontaneous',
                'status' => 'draft',
                'note' => $validated['note'] ?? null,
            ]);

            $materials = !empty($validated['material_ids'])
                ? Material::whereIn('id', $validated['material_ids'])->get()
                : Material::all();

            foreach ($materials as $material) {
                $systemQty = (float) Batch::where('branch_id', $validated['branch_id'])
                    ->where('material_id', $material->id)
                    ->where('status', 'active')
                    ->sum('current_quantity');
                $stocktake->items()->create([
                    'material_id' => $material->id,
                    'system_qty' => $systemQty,
                    'counted_qty' => null,
                ]);
            }

            return $stocktake;
        });

        return response()->json([
            'success' => true,
            'message' => 'Đã tạo phiếu kiểm kê',
            'data' => $stocktake->load('items.material.category'), // Gói 22
        ], 201);
    }

    // Nhập số lượng thực đếm (có thể nhập nhiều lần trước khi chốt)
    public function updateCounts(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate([
            'items' => 'required|array|min:1',
            'items.*.stocktake_item_id' => 'required|exists:stocktake_items,id',
            'items.*.counted_qty' => 'required|numeric|min:0',
        ]);

        $stocktake = Stocktake::findOrFail($id);
        if ($deny = $this->denyStocktakeBranch($request, $stocktake->branch_id)) return $deny;
        if ($stocktake->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Phiếu đã chốt, không thể sửa.'], 400);
        }

        DB::transaction(function () use ($stocktake, $validated) {
            foreach ($validated['items'] as $row) {
                $item = $stocktake->items()->where('id', $row['stocktake_item_id'])->firstOrFail();
                $item->counted_qty = $row['counted_qty'];
                $item->save();
            }
        });

        return response()->json(['success' => true, 'message' => 'Đã lưu số liệu kiểm đếm']);
    }

    // Chốt phiếu (Gói 19): ghi nhận chênh lệch vào lịch sử.
    // Gói 55 p11k: thêm tùy chọn with_balance=true để cân bằng kho theo số thực đếm.
    // Nhận ngày-giờ kiểm từ client (mặc định = hiện tại).
    public function confirm(int $id, Request $request): JsonResponse
    {
        $validated = $request->validate([
            'checked_at' => 'nullable|date',
            'with_balance' => 'nullable|boolean',
        ]);

        // Đợt vá gộp gác CN: chốt phiếu (động tồn khi with_balance) phải qua
        // gác TRƯỚC transaction — phiếu ngoài phân công của NV → 404. Phiếu
        // không tồn tại (branch null) giữ nguyên hành vi cũ trong transaction.
        $stBranchId = Stocktake::where('id', $id)->value('branch_id');
        if ($stBranchId !== null && ($deny = $this->denyStocktakeBranch($request, $stBranchId))) return $deny;

        try {
            $result = DB::transaction(function () use ($id, $validated) {
                // Gói 55: withTrashed để không 500 khi NL bị xóa mềm sau khi tạo phiếu
                $stocktake = Stocktake::with([
                    'items' => fn ($q) => $q->lockForUpdate(),
                    'items.material' => fn ($q) => $q->withTrashed(),
                    'items.material.category',
                ])->lockForUpdate()->findOrFail($id);

                if ($stocktake->status !== 'draft') {
                    throw new Exception('Phiếu đã được chốt trước đó.');
                }

                // Gói 55 p11ac: chặn chốt phiếu trống
                if ($stocktake->items->isEmpty()) {
                    throw new Exception('Phiếu trống, không thể chốt.');
                }

                $uncounted = $stocktake->items->whereNull('counted_qty');
                if ($uncounted->isNotEmpty()) {
                    throw new Exception('Còn ' . $uncounted->count() . ' nguyên liệu chưa nhập số thực đếm.');
                }

                $rows = [];
                foreach ($stocktake->items as $item) {
                    $diff = (float) $item->counted_qty - (float) $item->system_qty;
                    $mat = $item->material; // Gói 55: null guard cho NL đã xóa mềm
                    $rows[] = [
                        'material_id' => $item->material_id,
                        'name' => $mat?->name ?? '(đã xóa)',
                        'unit' => $mat?->unit ?? '',
                        'type' => $mat?->type ?? null,
                        // Gói 22: snapshot loại NL tại lúc chốt (nhóm ảnh xuất theo loại)
                        'category_id' => $mat?->material_category_id,
                        'category_name' => $mat?->category?->name,
                        'system_qty' => (float) $item->system_qty,
                        'counted_qty' => (float) $item->counted_qty,
                        'diff' => $diff,
                    ];
                }

                $stocktake->status = 'confirmed';
                $stocktake->checked_at = $validated['checked_at'] ?? now();
                $stocktake->save();

                // Gói 55 p11k: cân bằng kho theo số thực đếm (điều chỉnh Batch về counted_qty)
                if (!empty($validated['with_balance'])) {
                    foreach ($stocktake->items as $item) {
                        $target = (float) $item->counted_qty;
                        $batches = Batch::where('branch_id', $stocktake->branch_id)
                            ->where('material_id', $item->material_id)
                            ->where('status', 'active')
                            ->orderByRaw('expired_at IS NULL, expired_at ASC, id ASC')
                            ->lockForUpdate()
                            ->get();
                        $total = (float) $batches->sum('current_quantity');
                        $diffQty = $target - $total;
                        if ($diffQty > 0) {
                            // Thiếu: tạo lô điều chỉnh tăng
                            // Audit 2026-10-23 KHO-08: giá vốn tham chiếu = giá vốn
                            // bình quân các lô hiện có của NL tại CN (thay vì 0).
                            $costQty = (float) $batches->sum('current_quantity');
                            $refCost = $costQty > 0
                                ? (float) $batches->sum(fn($b) => (float) $b->current_quantity * (float) $b->unit_cost) / $costQty
                                : 0;
                            $adjBatch = Batch::create([
                                'branch_id' => $stocktake->branch_id,
                                'material_id' => $item->material_id,
                                // Ngoại lệ luật định dạng mã (Đại Vương chốt 2026-10-21 ~23:14): họ DC-ST giữ '-'
                                // làm mốc phân đoạn giữa 2 số id có độ dài thay đổi (phiếu + nguyên liệu).
                                'batch_code' => 'DC-ST' . $stocktake->id . '-' . $item->material_id,
                                'initial_quantity' => $diffQty,
                                'current_quantity' => $diffQty,
                                'unit_cost' => $refCost,
                                'status' => 'active',
                            ]);
                            // Gói bổ sung ghi nhật ký biến động (2026-12-08, spec
                            // mục 1.6): phía tăng ghi 1 dòng nhập (âm = tăng tồn)
                            // gắn lô DC-ST vừa tạo, cùng transaction chốt.
                            \App\Models\StockMovement::create([
                                'branch_id' => $stocktake->branch_id,
                                'material_id' => $item->material_id,
                                'batch_id' => $adjBatch->id,
                                'quantity' => -$diffQty,
                                'unit_cost' => $refCost,
                                'reference_type' => 'stocktake',
                                'reference_id' => $stocktake->id,
                                'note' => 'Chốt kiểm kê kèm cân bằng ' . ($stocktake->code ?: ('#' . $stocktake->id)),
                            ]);
                        } elseif ($diffQty < 0) {
                            // Thừa: trừ dần từ lô hết hạn trước (FIFO)
                            $need = abs($diffQty);
                            foreach ($batches as $b) {
                                if ($need <= 0) break;
                                $take = min((float) $b->current_quantity, $need);
                                $b->current_quantity = (float) $b->current_quantity - $take;
                                if ($b->current_quantity <= 0) $b->status = 'exhausted';
                                $b->save();
                                // Spec 1.6: phía giảm ghi theo TỪNG lô bị trừ
                                // (dương = giảm tồn), cùng mẫu các đường trừ FIFO.
                                if ($take > 0) {
                                    \App\Models\StockMovement::create([
                                        'branch_id' => $stocktake->branch_id,
                                        'material_id' => $item->material_id,
                                        'batch_id' => $b->id,
                                        'quantity' => $take,
                                        'unit_cost' => (float) $b->unit_cost,
                                        'reference_type' => 'stocktake',
                                        'reference_id' => $stocktake->id,
                                        'note' => 'Chốt kiểm kê kèm cân bằng ' . ($stocktake->code ?: ('#' . $stocktake->id)),
                                    ]);
                                }
                                $need -= $take;
                            }
                        }
                    }
                }

                return [
                    'stocktake' => $stocktake->fresh()->load(['user', 'branch']),
                    'rows' => $rows,
                ];
            });

            // Spec bổ sung kiểm kho (2026-12-08) hạng mục 1: gắn cột đối chiếu
            // lần kiểm gần nhất vào từng dòng của đáp chốt (tính lúc đọc theo
            // checked_at của chính phiếu vừa chốt; phiếu này bị loại khỏi nguồn).
            $prevMap = Stocktake::prevCountsFor($result['stocktake']->load('items'));
            $result['rows'] = array_map(function ($r) use ($prevMap) {
                $p = $prevMap[(int) $r['material_id']] ?? null;
                $r['prev_counted_qty'] = $p['qty'] ?? null;
                $r['prev_checked_date'] = $p['date'] ?? null;
                return $r;
            }, $result['rows']);

            // Gói 55 p11b: tổng giá trị chênh vượt ngưỡng → tự sinh đề xuất điều chỉnh (chờ duyệt)
            // Bọc try/catch để không làm hỏng kết quả chốt nếu sinh đề xuất lỗi
            // Audit 2026-10-23 KHO-02: chốt CÓ cân bằng (with_balance) thì kho đã về
            // đúng số đếm ngay trong lúc chốt — TUYỆT ĐỐI không sinh đề xuất nữa,
            // tránh duyệt đề xuất = điều chỉnh lần 2.
            $adjCount = 0;
            if (empty($validated['with_balance'])) {
                try {
                    $adjCount = \App\Models\StocktakeAdjustment::createFromConfirmed(
                        $result['stocktake'], $result['rows'], $result['stocktake']->employee_id ?? null
                    );
                } catch (\Exception $adjEx) {
                    \Log::warning('Không tạo được đề xuất điều chỉnh kiểm kê #' . $result['stocktake']->id . ': ' . $adjEx->getMessage());
                }
            }

            return response()->json([
                'success' => true,
                'message' => 'Đã chốt kiểm kê và lưu lịch sử.'
                    . ($adjCount > 0 ? " Đã tạo {$adjCount} đề xuất điều chỉnh chờ duyệt." : ''),
                'data' => $result,
                'adjustments_created' => $adjCount,
            ]);
        } catch (Exception $e) {
            return response()->json(['success' => false, 'message' => $this->clientErrorMessage($e)], 400);
        }
    }
}
