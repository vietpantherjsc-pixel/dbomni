<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Batch;
use App\Models\Material;
use App\Models\Transaction;
use App\Models\TransactionCategory;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class InboundController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;

    /**
     * Tạo 1 lô nhập từ dữ liệu đã validate (dùng chung cho nhập lẻ và nhập nhiều dòng).
     * Gói 4: hỗ trợ đơn vị quy đổi — nhập theo đơn vị mua (chai/kg/túi),
     * hệ thống tự quy về đơn vị cơ sở (ml/g) theo tỉ lệ của nguyên liệu.
     */
    private function createBatch(int $branchId, array $item): array
    {
        $material = Material::findOrFail($item['material_id']);

        // Quy đổi về đơn vị cơ sở
        // Gói 55: ưu tiên lookup bảng material_units theo đơn vị nhập, fallback cột legacy
        $inputUnit = $item['purchase_unit'] ?? null;
        $rate = 1;
        $purchaseUnit = $material->unit;
        if ($inputUnit && $inputUnit !== $material->unit) {
            $mu = $material->units()->where('unit_name', $inputUnit)->first();
            if ($mu) {
                $rate = (float) $mu->conversion_rate;
                $purchaseUnit = $mu->unit_name;
            } else {
                // Fallback legacy
                $rate = (float) ($material->conversion_rate ?: 1);
                $purchaseUnit = $material->purchase_unit ?: $material->unit;
            }
        }
        $baseQuantity = (float) $item['purchase_quantity'] * $rate;

        // Luật bỏ gạch mở rộng (2026-10-21 ~23:09): mã lô tự sinh nối liền không '-'
        $batchCode = $item['batch_code'] ?? ('BATCH' . strtoupper(Str::random(8)));

        // Gói 55 p11ae: batch.unit_cost phải là giá theo ĐƠN VỊ CƠ SỞ
        // (trừ kho tính theo baseQuantity), nên chia cho rate.
        $batchUnitCost = $rate > 0 ? (float) ($item['unit_cost'] ?? 0) / $rate : (float) ($item['unit_cost'] ?? 0);
        $batch = Batch::create([
            'branch_id' => $branchId,
            'material_id' => $item['material_id'],
            'batch_code' => $batchCode,
            'initial_quantity' => $baseQuantity,
            'current_quantity' => $baseQuantity,
            'unit_cost' => $batchUnitCost,
            'expired_at' => $item['expired_at'] ?? null,
            'status' => 'active',
        ]);

        // Gói bổ sung ghi nhật ký biến động (2026-12-08, spec mục 1.3): nhập
        // nhanh làm kho tăng — ghi dòng biến động ngay tại điểm tạo lô, cùng
        // transaction với store/storeBulk (cả hai đều qua createBatch).
        // Không có phiếu nhập nguồn: reference_id để trống (gán id lô sẽ bị
        // presenter tra nhầm sang phiếu nhập có id trùng).
        \App\Models\StockMovement::create([
            'branch_id' => $branchId,
            'material_id' => $item['material_id'],
            'batch_id' => $batch->id,
            'quantity' => -$baseQuantity,
            'unit_cost' => $batchUnitCost,
            'reference_type' => 'inbound',
            'reference_id' => null,
            'note' => 'Nhập nhanh ' . $batch->batch_code,
        ]);

        return [
            'material' => $material->name,
            'purchase' => (float) $item['purchase_quantity'] . ' ' . $purchaseUnit,
            'base' => $baseQuantity . ' ' . $material->unit,
            'batch' => $batch,
        ];
    }

    /**
     * Gói 27 (2026-10-09): tự sinh phiếu chi "Đã thanh toán" khi nhập kho
     * (quyết định của Đại Vương: danh mục "Nhập hàng").
     * Idempotent: cặp (related_type, related_id) đã có phiếu thì không tạo trùng.
     */
    private function createAutoExpense(int $branchId, float $amount, int $relatedId, string $note, ?array $actorIds = null): void
    {
        // Gói 55 p11ac: dùng related_type='batch' riêng cho luồng nhập nhanh (batch_id),
        // tránh đụng với luồng phiếu nhập (related_type='inbound_receipt', related_id=receipt_id)
        $exists = Transaction::where('related_type', 'batch')
            ->where('related_id', $relatedId)
            ->exists();
        if ($exists) {
            return;
        }
        $cat = TransactionCategory::firstOrCreate(
            ['name' => 'Nhập hàng', 'type' => 'expense'],
            ['is_system' => true]
        );
        // Lát 1c: đóng dấu duyệt tại nguồn như InboundReceiptController (phiếu
        // sinh từ hành động nhập kho đã xác nhận — tiền hiệu lực ngay).
        // Sổ #75 (2026-11-04): ưu tiên cặp actor do điểm gọi truyền vào (đã
        // tính bằng ids($request->user())) — ids() không đối số ở đây mù với
        // phiên NV đi đường trực tiếp, fallback auth()->id() sẽ ghi mã NV vào
        // cột FK users (approved_by/created_by đều constrained users).
        [$autoUserId, $autoEmployeeId] = $actorIds ?? \App\Support\ApprovalActor::ids();
        if ($autoUserId === null && $autoEmployeeId === null) {
            $autoUserId = auth()->id();
        }
        Transaction::create([
            'code' => Transaction::nextCode('expense'),
            'type' => 'expense',
            'category_id' => $cat->id,
            'branch_id' => $branchId,
            'amount' => $amount,
            'paid_amount' => $amount, // Gói 29: phiếu tự sinh đã thanh toán -> còn nợ = 0
            'paid_at' => now()->toDateString(),
            'status' => 'paid',
            'approved_by' => $autoUserId,
            'approved_by_employee_id' => $autoEmployeeId,
            'approved_at' => now(),
            'note' => $note,
            // Sổ #75: created_by lấy phần User của cặp actor (NV → null thay vì
            // ghi mã NV vào cột FK users; User → giữ nguyên như auth()->id() cũ).
            'created_by' => $autoUserId,
            'related_type' => 'batch',
            'related_id' => $relatedId,
        ]);
    }

    /**
     * Nhập 1 lô nguyên vật liệu vào kho chi nhánh.
     */
    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'branch_id' => 'required|exists:branches,id',
            'material_id' => 'required|exists:materials,id',
            'purchase_quantity' => 'required|numeric|min:0.01',
            'unit_cost' => 'required|numeric|min:0',
            'expired_at' => 'nullable|date|after:today',
            'batch_code' => 'nullable|string|max:50',
        ]);

        // Đợt vá gộp gác CN (2026-11-08): NV nhập nhanh → CN resolve theo
        // phân công như khuôn inbound-receipt (gửi CN ngoài phân công → rơi
        // về CN chính của NV); lô + phiếu chi tự sinh đi theo CN đã resolve.
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $validated['branch_id'] = $this->resolveEmployeeBranch($actor, $validated['branch_id']);
        }

        // Sổ #75: cặp actor tính ngoài transaction để truyền xuống phiếu chi tự sinh.
        $actorIds = \App\Support\ApprovalActor::ids($request->user());
        $result = DB::transaction(function () use ($validated, $actorIds) {
            $created = $this->createBatch($validated['branch_id'], $validated);
            // Gói 27: tự sinh phiếu chi "Đã thanh toán" theo tổng tiền phiếu nhập.
            $amount = (float) $validated['purchase_quantity'] * (float) ($validated['unit_cost'] ?? 0);
            if ($amount > 0) {
                $this->createAutoExpense(
                    $validated['branch_id'],
                    $amount,
                    $created['batch']->id,
                    "Tự sinh từ phiếu nhập kho {$created['batch']->batch_code} ({$created['material']})",
                    $actorIds
                );
            }
            return $created;
        });

        return response()->json([
            'success' => true,
            'message' => "Nhập kho thành công: {$result['purchase']} = {$result['base']}",
            'data' => $result['batch'],
        ], 201);
    }

    /**
     * Gói 4 (2026-10-04): Nhập kho NHIỀU DÒNG 1 lần — tiện khi nhập đơn hàng nhiều món.
     * Toàn bộ các dòng được tạo trong 1 transaction.
     */
    public function storeBulk(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'branch_id' => 'required|exists:branches,id',
            'items' => 'required|array|min:1|max:100',
            'items.*.material_id' => 'required|exists:materials,id',
            'items.*.purchase_quantity' => 'required|numeric|min:0.01',
            'items.*.unit_cost' => 'nullable|numeric|min:0',
            'items.*.expired_at' => 'nullable|date|after:today',
            'items.*.batch_code' => 'nullable|string|max:50',
        ]);

        // Đợt vá gộp gác CN (2026-11-08): như store() — CN resolve theo
        // phân công cho actor Employee trước khi tạo lô + phiếu chi.
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $validated['branch_id'] = $this->resolveEmployeeBranch($actor, $validated['branch_id']);
        }

        // Sổ #75: cặp actor tính ngoài transaction để truyền xuống phiếu chi tự sinh.
        $actorIds = \App\Support\ApprovalActor::ids($request->user());
        $results = DB::transaction(function () use ($validated, $actorIds) {
            $out = [];
            foreach ($validated['items'] as $item) {
                $out[] = $this->createBatch($validated['branch_id'], $item);
            }
            // Gói 27: 1 phiếu chi duy nhất cho cả đợt nhập nhiều dòng.
            $total = 0;
            foreach ($validated['items'] as $item) {
                $total += (float) $item['purchase_quantity'] * (float) ($item['unit_cost'] ?? 0);
            }
            if ($total > 0 && !empty($out)) {
                $codes = implode(', ', array_map(fn($r) => $r['batch']->batch_code, $out));
                $this->createAutoExpense(
                    $validated['branch_id'],
                    $total,
                    $out[0]['batch']->id,
                    'Tự sinh từ phiếu nhập kho nhiều dòng (' . count($out) . ' dòng): ' . $codes,
                    $actorIds
                );
            }
            return $out;
        });

        $lines = array_map(fn($r) => "{$r['material']}: {$r['purchase']} = {$r['base']}", $results);

        return response()->json([
            'success' => true,
            'message' => 'Đã nhập kho ' . count($results) . " mặt hàng:\n" . implode("\n", $lines),
            'data' => array_column($results, 'batch'),
        ], 201);
    }
}
