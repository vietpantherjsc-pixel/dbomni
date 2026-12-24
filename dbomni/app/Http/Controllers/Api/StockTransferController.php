<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Batch;
use App\Models\Material;
use App\Models\StockTransfer;
use App\Services\InventoryService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

// Gói 43: chuyển kho nguyên liệu giữa các chi nhánh (kèm điều chỉnh giá vốn FIFO).
class StockTransferController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;

    // Audit 2026-10-23 B-5: NV chỉ xem/thao tác phiếu chuyển khi CN nguồn hoặc đích thuộc phân công.
    protected function denyTransferBranch(Request $request, $fromBranchId, $toBranchId): ?JsonResponse
    {
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $allowed = $this->effectiveBranchScope($actor);
            if (!in_array((int) $fromBranchId, $allowed, true) && !in_array((int) $toBranchId, $allowed, true)) {
                return response()->json(['success' => false, 'message' => 'Phiếu không thuộc chi nhánh bạn được phân công.'], 403);
            }
        }
        return null;
    }
    public function index(Request $request): JsonResponse
    {
        $q = StockTransfer::with(['fromBranch', 'toBranch', 'items.material'])
            ->orderByDesc('id');
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $allowed = $this->effectiveBranchScope($actor);
            $q->where(fn($w) => $w->whereIn('from_branch_id', $allowed)->orWhereIn('to_branch_id', $allowed));
        }
        if ($request->filled('from_branch_id')) $q->where('from_branch_id', $request->input('from_branch_id'));
        if ($request->filled('to_branch_id')) $q->where('to_branch_id', $request->input('to_branch_id'));
        if ($request->filled('status')) $q->where('status', $request->input('status'));
        $per = min((int) $request->input('per_page', 20), 200);
        return response()->json(['success' => true, 'data' => $q->paginate($per)]);
    }

    public function show(Request $request, int $id): JsonResponse
    {
        $t = StockTransfer::with(['fromBranch', 'toBranch', 'items.material', 'items.fromBatch', 'items.toBatch'])
            ->findOrFail($id);
        if ($deny = $this->denyTransferBranch($request, $t->from_branch_id, $t->to_branch_id)) return $deny;
        return response()->json(['success' => true, 'data' => $t]);
    }

    // Tạo phiếu nháp (chưa trừ/cộng kho)
    public function store(Request $request): JsonResponse
    {
        $actor = $request->user();
        $isEmployee = $actor instanceof \App\Models\Employee;
        $v = $request->validate([
            'from_branch_id' => ($isEmployee ? 'nullable' : 'required') . '|exists:branches,id|different:to_branch_id',
            'to_branch_id' => 'required|exists:branches,id',
            'note' => 'nullable|string|max:1000',
            'items' => 'required|array|min:1|max:200',
            'items.*.material_id' => 'required|exists:materials,id',
            'items.*.quantity' => 'required|numeric|min:0.001',
        ]);
        // Gói 60: NV được chọn kho nguồn trong danh sách CN phân công
        $fromBranchId = $isEmployee
            ? $this->resolveEmployeeBranch($actor, $v['from_branch_id'] ?? null)
            : (int) $v['from_branch_id'];
        if ($fromBranchId === (int) $v['to_branch_id']) {
            return response()->json(['success' => false, 'message' => 'Kho nguồn và kho đích phải khác nhau.'], 422);
        }
        // Gói chặn tự duyệt (2026-11-06): ghi thêm cặp người tạo tường minh
        // (cột có từ 000030, nay mới vào fillable + ghi vết); requested_by giữ
        // nguyên cách ghi hiện tại (phía User) cho các nơi đang đọc nó.
        [$creatorUserId, $creatorEmployeeId] = \App\Support\ApprovalActor::ids($actor);
        $transfer = DB::transaction(function () use ($v, $actor, $fromBranchId, $creatorUserId, $creatorEmployeeId) {
            $t = StockTransfer::create([
                'code' => StockTransfer::nextCode(),
                'from_branch_id' => $fromBranchId,
                'to_branch_id' => $v['to_branch_id'],
                'status' => 'draft',
                'requested_by' => $actor && $actor instanceof \App\Models\User ? $actor->id : null,
                'created_by_user_id' => $creatorUserId,
                'created_by_employee_id' => $creatorEmployeeId,
                'note' => $v['note'] ?? null,
            ]);
            foreach ($v['items'] as $it) {
                $t->items()->create([
                    'material_id' => $it['material_id'],
                    'quantity' => $it['quantity'],
                ]);
            }
            return $t;
        });
        return response()->json(['success' => true, 'message' => 'Đã tạo phiếu chuyển kho.', 'data' => $transfer->load('items.material')], 201);
    }

    // Chốt: trừ kho nguồn (FIFO) + nhập kho đích (giữ nguyên giá vốn/HSD từng lô) trong 1 transaction
    public function confirm(int $id, Request $request, InventoryService $inv): JsonResponse
    {
        $actor = $request->user();
        $tRow = StockTransfer::where('id', $id)->first(['id', 'code', 'status', 'from_branch_id', 'to_branch_id', 'created_by_user_id', 'created_by_employee_id', 'requested_by']);
        if ($tRow && ($deny = $this->denyTransferBranch($request, $tRow->from_branch_id, $tRow->to_branch_id))) return $deny;
        // Gói chặn tự duyệt (2026-11-06): người tạo không được tự chốt phiếu
        // của mình. Người tạo: cặp created_by_* trước; phía User của cặp trống
        // thì lùi về requested_by (phiếu cũ do User tạo). Chỉ xét khi nháp —
        // phiếu đã xử lý để transaction trong trả lỗi trạng thái như cũ.
        if ($tRow && $tRow->status === 'draft') {
            if ($deny = \App\Support\SelfApprovalGuard::check($tRow, $tRow->created_by_user_id ?? $tRow->requested_by, $tRow->created_by_employee_id, $request, 'transfer', 'approve')) return $deny;
        }
        try {
            $totalCost = DB::transaction(function () use ($id, $actor, $inv) {
                // Gói 55: lock row trong transaction trước khi check status (chống race condition)
                $t = StockTransfer::with('items')->lockForUpdate()->findOrFail($id);
                if ($t->status !== 'draft') {
                    throw new \Exception('Phiếu không ở trạng thái nháp.');
                }
                $needs = [];
                foreach ($t->items as $it) {
                    $needs[$it->material_id] = ($needs[$it->material_id] ?? 0) + (float) $it->quantity;
                }
                // Trừ nguồn, lấy chi tiết từng lô (ném Exception nếu tồn không đủ → chặn cứng)
                // Gói 55 p11af: ghi nhật ký xuất kho từng lô phía nguồn.
                // Gói bổ sung ghi nhật ký biến động (2026-12-08, spec mục 1.4):
                // phía đích nay ghi kèm 1 dòng nhập cho mỗi lô đích tạo ra.
                $deducted = $inv->deductMaterialsDetailed((int) $t->from_branch_id, $needs, [
                    'type' => 'transfer',
                    'id' => $t->id,
                    'note' => 'Chuyển kho ' . $t->code,
                ]);
                $total = 0;
                $lotRows = []; // Gói 55: gom chi tiết lô để insert 1 lần (tránh last-wins)
                // Gộp theo nguyên liệu để tránh nhân đôi khi phiếu có 2 dòng cùng NL
                $consumed = [];
                foreach ($t->items as $it) {
                    $mid = $it->material_id;
                    if (!empty($consumed[$mid])) continue;
                    $consumed[$mid] = true;
                    $lines = $deducted[$mid] ?? [];
                    $first = true;
                    foreach ($lines as $ln) {
                        $cost = (float) $ln['quantity'] * (float) $ln['unit_cost'];
                        $total += $cost;
                        // Nhập đích: giữ nguyên giá vốn + HSD của lô nguồn
                        $toBatch = Batch::create([
                            'material_id' => $mid,
                            'branch_id' => $t->to_branch_id,
                            // Audit 2026-10-23 KHO-11: mã lô đích phân biệt TỪNG lô
                            // (mã phiếu + id lô nguồn; '-' là mốc phân đoạn giữa 2
                            // đoạn có độ dài thay đổi — đúng ngoại lệ luật mã 23:14).
                            'batch_code' => $t->code . '-' . $ln['batch_id'],
                            'initial_quantity' => $ln['quantity'],
                            'current_quantity' => $ln['quantity'],
                            'unit_cost' => $ln['unit_cost'],
                            'expired_at' => $ln['expired_at'],
                            'status' => 'active',
                        ]);
                        // Spec 1.4: dòng nhập phía đích — presenter tự phân
                        // nhóm "Chuyển đến" theo branch_id = CN đích của phiếu.
                        \App\Models\StockMovement::create([
                            'branch_id' => (int) $t->to_branch_id,
                            'material_id' => $mid,
                            'batch_id' => $toBatch->id,
                            'quantity' => -(float) $ln['quantity'],
                            'unit_cost' => (float) $ln['unit_cost'],
                            'reference_type' => 'transfer',
                            'reference_id' => $t->id,
                            'note' => 'Chuyển kho ' . $t->code,
                        ]);
                        // Gói 55: lưu chi tiết từng lô vào bảng stock_transfer_item_lots
                        $lotRows[] = [
                            'stock_transfer_item_id' => $it->id,
                            'batch_id' => $ln['batch_id'],
                            'to_batch_id' => $toBatch->id,
                            'quantity' => $ln['quantity'],
                            'unit_cost' => $ln['unit_cost'],
                            'created_at' => now(),
                            'updated_at' => now(),
                        ];
                        // Giữ tương thích: dòng đầu vẫn ghi tóm tắt vào item
                        if ($first) {
                            $it->update([
                                'unit_cost' => $ln['unit_cost'],
                                'from_batch_id' => $ln['batch_id'],
                                'to_batch_id' => $toBatch->id,
                            ]);
                            $first = false;
                        }
                    }
                }
                // Insert chi tiết lô 1 lần
                if (!empty($lotRows)) {
                    \App\Models\StockTransferItemLot::insert($lotRows);
                }
                $t->update([
                    'status' => 'confirmed',
                    'confirmed_by' => $actor && $actor instanceof \App\Models\User ? $actor->id : null,
                    // Gói "Chờ duyệt trên Hub" (2026-10-21): người chốt là Employee
                    'confirmed_by_employee_id' => \App\Support\ApprovalActor::ids($actor)[1],
                    'confirmed_at' => now(),
                    'total_cost' => $total,
                ]);
                return $total;
            });
        } catch (\Exception $e) {
            return response()->json(['success' => false, 'message' => $this->clientErrorMessage($e)], 422);
        }
        return response()->json(['success' => true, 'message' => 'Đã chuyển kho.', 'data' => ['total_cost' => $totalCost]]);
    }

    public function cancel(Request $request, int $id): JsonResponse
    {
        $t = StockTransfer::findOrFail($id);
        if ($deny = $this->denyTransferBranch($request, $t->from_branch_id, $t->to_branch_id)) return $deny;
        if ($t->status !== 'draft') {
            return response()->json(['success' => false, 'message' => 'Chỉ hủy được phiếu nháp.'], 422);
        }
        // Gói chặn tự duyệt (2026-11-06): người tạo không được tự hủy phiếu
        // của mình từ hàng chờ (phân giải người tạo như ở confirm()).
        if ($deny = \App\Support\SelfApprovalGuard::check($t, $t->created_by_user_id ?? $t->requested_by, $t->created_by_employee_id, $request, 'transfer', 'reject')) return $deny;
        // TESTER fix 🟡d: ghi vết NV hủy phiếu để hiện trong "Đã xử lý hôm nay" trên Hub
        // Sổ #77 (2026-11-04): truyền $request->user() — NV hủy TRỰC TIẾP cũng có vết.
        [, $cancelEmployeeId] = \App\Support\ApprovalActor::ids($request->user());
        $t->update(['status' => 'cancelled', 'cancelled_by_employee_id' => $cancelEmployeeId]);
        return response()->json(['success' => true, 'message' => 'Đã hủy phiếu chuyển kho.']);
    }

    // Tồn khả dụng của 1 nguyên liệu tại 1 chi nhánh (cho form tạo phiếu)
    public function stock(Request $request): JsonResponse
    {
        $v = $request->validate([
            'branch_id' => 'required|exists:branches,id',
            'material_id' => 'required|exists:materials,id',
        ]);
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee && !in_array((int) $v['branch_id'], $this->effectiveBranchScope($actor), true)) {
            return response()->json(['success' => false, 'message' => 'Chi nhánh không thuộc phạm vi của bạn.'], 403);
        }
        $qty = Batch::where('branch_id', $v['branch_id'])
            ->where('material_id', $v['material_id'])
            ->where('status', 'active')
            ->sum('current_quantity');
        $mat = Material::find($v['material_id']);
        return response()->json(['success' => true, 'data' => [
            'quantity' => (float) $qty,
            'unit' => $mat?->unit,
        ]]);
    }
}
