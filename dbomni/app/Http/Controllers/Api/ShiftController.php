<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Shift;
use App\Models\ShiftExpense;
use App\Models\Order;
use App\Models\Transaction;
use App\Models\TransactionCategory;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class ShiftController extends Controller
{
    use \App\Traits\ValidatesEmployeeBranch;
    // Audit 2026-10-23 B-8: NV chỉ thao tác/xem ca thuộc CN phân công.
    protected function denyShiftBranch(Request $request, $branchId): ?\Illuminate\Http\JsonResponse
    {
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee && !in_array((int) $branchId, $this->effectiveBranchScope($actor), true)) {
            return response()->json(['success' => false, 'message' => 'Chi nhánh không thuộc phạm vi của bạn.'], 403);
        }
        return null;
    }

    // Spec delta ca két (2026-12-08) mục 1: đơn online TRẢ TẠI QUÁN
    // (payment_method 'pay_at_store') tính là TIỀN MẶT ở tầng tính kết
    // ca — chuẩn hóa khi tính, KHÔNG sửa dữ kiện gốc của đơn. Dùng
    // chung cho current/close/auto-close để mọi tổng két nhất quán.
    // Vá §OI (TESTER): chuẩn hóa CHỈ áp cho đơn KHÔNG phải giao hàng —
    // đơn giao COD cũng lưu pay_at_store (kèm pay_channel 'COD') nhưng
    // tiền do đối tác thu hộ, không vào két quán.
    private function salesSums(int $shiftId): array
    {
        $rows = Order::where('shift_id', $shiftId)
            ->where('status', '!=', 'cancelled')
            ->where('payment_status', 'paid')
            ->selectRaw('payment_method, order_type, COALESCE(SUM(total_amount), 0) as amt')
            ->groupBy('payment_method', 'order_type')
            ->get();
        $cash = 0.0;
        $transfer = 0.0;
        foreach ($rows as $r) {
            if ($r->payment_method === 'transfer') {
                $transfer += (float) $r->amt;
            }
            if ($r->payment_method === 'cash'
                || ($r->payment_method === 'pay_at_store' && $r->order_type !== 'delivery')) {
                $cash += (float) $r->amt;
            }
        }
        return [$cash, $transfer];
    }

    // Lấy thông tin ca đang mở hiện tại
    public function currentShift(Request $request)
    {
        $branchId = $request->query('branch_id', 1);
        if ($deny = $this->denyShiftBranch($request, $branchId)) return $deny;
        $shift = Shift::with('expenses')
            ->where('branch_id', $branchId)
            ->where('status', 'open')
            ->latest()
            ->first();

        if (!$shift) {
            return response()->json([
                'success' => true,
                'is_open' => false,
                'data' => null,
            ]);
        }

        // Tự động tính toán doanh số tức thời trong ca
        // Gói 55 p11ac: chỉ tính đơn ĐÃ THU TIỀN (loại đơn held/chưa thanh toán)
        [$cashSales, $transferSales] = $this->salesSums($shift->id);

        $cashOut = $shift->expenses()->sum('amount');
        $expectedCash = $shift->opening_cash + $cashSales - $cashOut;

        $shift->update([
            'cash_sales' => $cashSales,
            'transfer_sales' => $transferSales,
            'cash_out' => $cashOut,
            'expected_cash' => $expectedCash,
        ]);

        return response()->json([
            'success' => true,
            'is_open' => true,
            'data' => $shift,
            // Spec ca két POS hợp nhất (2026-12-08) mục 4: bản kết ca đầy
            // đủ (kênh + phương thức + đối chiếu tiền mặt) — POS dùng cho
            // modal Kết ca, tính sống theo dữ kiện hiện tại của ca.
            'summary' => $this->buildSummary($shift),
            // Gói 55 p11b: cảnh báo ca treo >24h để POS hiện banner đỏ
            'stale_warning' => $this->staleShiftWarning($shift),
        ]);
    }

    // Spec ca két POS hợp nhất mục 5: danh sách ca cho Lịch sử ca ở Admin
    // (đã đóng + đang mở), lọc chi nhánh / khoảng ngày mở ca / trạng thái.
    public function index(Request $request)
    {
        $branchId = $request->query('branch_id');
        if ($branchId !== null && $branchId !== '') {
            if ($deny = $this->denyShiftBranch($request, $branchId)) return $deny;
        }

        $query = Shift::query()->with('branch:id,name')->latest('opened_at');
        $actor = $request->user();
        if ($actor instanceof \App\Models\Employee) {
            $query->whereIn('branch_id', $this->effectiveBranchScope($actor) ?: [0]);
        }
        if ($branchId !== null && $branchId !== '') {
            $query->where('branch_id', (int) $branchId);
        }
        if ($from = $request->query('date_from')) {
            $query->whereDate('opened_at', '>=', $from);
        }
        if ($to = $request->query('date_to')) {
            $query->whereDate('opened_at', '<=', $to);
        }
        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }

        $page = $query->paginate((int) $request->query('per_page', 50));
        // Doanh số từng ca: tổng đơn đã thu tiền thuộc ca (khớp luật tính
        // của bản kết ca) — nạp 1 lượt cho cả trang, không truy vấn lặp.
        $ids = $page->getCollection()->pluck('id');
        $sales = Order::whereIn('shift_id', $ids)
            ->where('status', '!=', 'cancelled')
            ->where('payment_status', 'paid')
            ->selectRaw('shift_id, COUNT(*) as cnt, COALESCE(SUM(total_amount), 0) as amt')
            ->groupBy('shift_id')
            ->get()
            ->keyBy('shift_id');
        $page->getCollection()->each(function ($s) use ($sales) {
            $row = $sales->get($s->id);
            $s->setAttribute('sales_orders', (int) ($row->cnt ?? 0));
            $s->setAttribute('sales_total', (float) ($row->amt ?? 0));
        });

        return response()->json(['success' => true, 'data' => $page]);
    }

    // Spec ca két POS hợp nhất mục 5.2: chi tiết 1 ca = nguyên bản kết ca
    // (mục 4) để xem lại / in lại / xuất lại ở Admin.
    public function show(Request $request, int $id)
    {
        $shift = Shift::with(['expenses', 'branch:id,name'])->findOrFail($id);
        if ($deny = $this->denyShiftBranch($request, $shift->branch_id)) return $deny;

        return response()->json([
            'success' => true,
            'data' => $shift,
            'summary' => $this->buildSummary($shift),
        ]);
    }

    // Spec ca két POS hợp nhất mục 4: bản kết ca đầy đủ của 1 ca, tính từ
    // các đơn THUỘC CA đã thu tiền (paid, không tính đơn hủy).
    public function buildSummary(Shift $shift): array
    {
        $orders = Order::where('shift_id', $shift->id)
            ->where('status', '!=', 'cancelled')
            ->where('payment_status', 'paid')
            ->get(['online_channel', 'payment_method', 'order_type', 'total_amount']);
        // Spec delta ca két mục 1 + vá §OI: chuẩn hóa phương thức HIỆU
        // DỤNG khi tính kết ca — 'pay_at_store' của đơn KHÔNG giao hàng
        // tính là 'cash' (trả tại quán); của đơn GIAO HÀNG là COD do
        // đối tác thu hộ → tách dòng 'cod', không vào tiền mặt két.
        $orders->each(function ($o) {
            $eff = $o->payment_method;
            if ($eff === 'pay_at_store') {
                $eff = $o->order_type === 'delivery' ? 'cod' : 'cash';
            }
            $o->setAttribute('eff_method', $eff);
        });

        // 4.1 Doanh số theo kênh bán
        $channelLabels = [
            'pos' => 'Tại quán',
            'nha_hang' => 'Tại quán',
            'zalo' => 'Mini App',
            'online' => 'Mini App',
        ];
        $byChannel = [];
        foreach ($orders->groupBy(fn ($o) => $o->online_channel ?: 'pos') as $code => $rows) {
            $label = $channelLabels[$code]
                ?? (\App\Models\PriceList::whereRaw('LOWER(code) = ?', [strtolower((string) $code)])->value('name') ?: $code);
            $byChannel[] = [
                'channel' => $code,
                'label' => $label,
                'orders' => $rows->count(),
                'amount' => (float) $rows->sum('total_amount'),
            ];
        }
        usort($byChannel, fn ($a, $b) => $b['amount'] <=> $a['amount']);

        // 4.2 Doanh số theo phương thức thanh toán: mọi loại phương thức
        // Admin đã cấu hình (kể cả dòng 0 đồng) + phương thức lạ gom "Khác"
        $typeNames = \App\Models\SharedCategory::activeMap('payment_types');
        $configured = \App\Models\PaymentMethod::orderBy('sort_order')->orderBy('id')
            ->get(['name', 'type'])
            ->unique('type')
            ->map(fn ($m) => ['type' => $m->type, 'label' => $typeNames[$m->type] ?? $m->name])
            ->values()
            ->all();
        $byMethod = [];
        $knownTypes = [];
        foreach ($configured as $c) {
            $knownTypes[] = $c['type'];
            $rows = $orders->where('eff_method', $c['type']);
            $byMethod[] = [
                'method' => $c['type'],
                'label' => $c['label'],
                'orders' => $rows->count(),
                'amount' => (float) $rows->sum('total_amount'),
            ];
        }
        // Vá §OI: dòng COD tách riêng khi ca có đơn giao COD (tiền đối
        // tác thu hộ — hiện để đối chiếu, không vào kỳ vọng két).
        $codRows = $orders->where('eff_method', 'cod');
        if ($codRows->count() > 0 && !in_array('cod', $knownTypes, true)) {
            $byMethod[] = [
                'method' => 'cod',
                'label' => 'COD (đối tác thu hộ)',
                'orders' => $codRows->count(),
                'amount' => (float) $codRows->sum('total_amount'),
            ];
            $knownTypes[] = 'cod';
        }
        $unknown = $orders->filter(fn ($o) => !in_array($o->eff_method, $knownTypes, true));
        if ($unknown->count() > 0) {
            $byMethod[] = [
                'method' => '__other',
                'label' => 'Khác',
                'orders' => $unknown->count(),
                'amount' => (float) $unknown->sum('total_amount'),
            ];
        }

        // 4.3 Đối chiếu tiền mặt
        $expenses = $shift->expenses->map(fn ($e) => [
            'id' => $e->id,
            'amount' => (float) $e->amount,
            'reason' => $e->reason,
            'performed_by' => $e->performed_by,
            'created_at' => $e->created_at,
        ])->values()->all();
        $cashSales = (float) $orders->where('eff_method', 'cash')->sum('total_amount');
        $cashOut = (float) $shift->expenses->sum('amount');
        $expected = (float) $shift->opening_cash + $cashSales - $cashOut;

        // 4.4 Thông tin ca
        $branchName = $shift->branch_id
            ? ($shift->relationLoaded('branch') && $shift->branch
                ? $shift->branch->name
                : \App\Models\Branch::where('id', $shift->branch_id)->value('name'))
            : null;
        $duration = null;
        if ($shift->opened_at && $shift->closed_at) {
            $duration = (int) $shift->opened_at->diffInMinutes($shift->closed_at);
        }

        return [
            'total_orders' => $orders->count(),
            'total_amount' => (float) $orders->sum('total_amount'),
            'by_channel' => $byChannel,
            'by_payment_method' => $byMethod,
            'cash' => [
                'opening_cash' => (float) $shift->opening_cash,
                'cash_sales' => $cashSales,
                'transfer_sales' => (float) $orders->where('eff_method', 'transfer')->sum('total_amount'),
                'expenses' => $expenses,
                'cash_out' => $cashOut,
                'expected_cash' => $expected,
                'closing_cash_actual' => $shift->closing_cash_actual !== null ? (float) $shift->closing_cash_actual : null,
                'difference' => $shift->closing_cash_actual !== null ? (float) $shift->closing_cash_actual - $expected : null,
            ],
            'info' => [
                'shift_id' => $shift->id,
                'branch_id' => $shift->branch_id,
                'branch_name' => $branchName,
                'cashier_name' => $shift->cashier_name,
                'opened_by_name' => $shift->opened_by_name,
                'opened_at' => $shift->opened_at,
                'closed_at' => $shift->closed_at,
                'duration_minutes' => $duration,
                'status' => $shift->status,
                'note' => $shift->note,
            ],
        ];
    }

    // Mở ca làm việc mới
    public function openShift(Request $request)
    {
        $request->validate([
            'cashier_name' => 'required|string',
            'opening_cash' => 'required|numeric|min:0',
            'branch_id' => 'nullable|integer',
        ]);

        $branchId = $request->branch_id ?? 1;
        if ($deny = $this->denyShiftBranch($request, $branchId)) return $deny;

        // Nếu ca trước chưa đóng thì không cho mở ca mới
        $existing = Shift::where('branch_id', $branchId)->where('status', 'open')->first();
        if ($existing) {
            // Gói 55 p11b: ca treo qua ngày (khác ngày mở) → quản lý/admin được tự động chốt
            // ca cũ rồi mở ca mới; NV thường thì báo phải nhờ quản lý.
            $isStale = $existing->opened_at && $existing->opened_at->toDateString() < now()->toDateString();
            $actor = $request->user();
            $isManager = $actor instanceof \App\Models\User
                || ($actor instanceof \App\Models\Employee && $actor->role && $actor->role->hasPermission('finance.transactions.create'));
            if ($isStale && $isManager) {
                $this->autoCloseStaleShift($existing, $actor);
            } else {
                return response()->json([
                    'success' => false,
                    'message' => $isStale
                        ? 'Còn ca treo từ ngày ' . $existing->opened_at->format('d/m/Y') . ' chưa chốt. Vui lòng nhờ quản lý xử lý.'
                        : 'Hiện tại đã có ca đang mở! Vui lòng chốt ca cũ trước.',
                    'stale_shift_id' => $isStale ? $existing->id : null,
                ], 422);
            }
        }

        $shift = Shift::create([
            'branch_id' => $branchId,
            'cashier_name' => $request->cashier_name,
            // Gói 55 p11ae: lưu danh tính người mở ca để kiểm tra chủ ca sau này
            'opened_by_name' => self::actorDisplayName($request->user()),
            'opened_at' => now(),
            'opening_cash' => $request->opening_cash,
            'expected_cash' => $request->opening_cash,
            'status' => 'open',
        ]);

        return response()->json([
            'success' => true,
            'message' => 'Mở ca thành công!',
            'data' => $shift
        ]);
    }

    // Tạo phiếu chi tiền mặt đột xuất trong ca
    public function addExpense(Request $request, $id)
    {
        $request->validate([
            'amount' => 'required|numeric|min:1000',
            'reason' => 'required|string',
        ]);

        $shift = Shift::where('id', $id)->where('status', 'open')->firstOrFail();

        // Gói 55 p11ae: chỉ chủ ca hoặc quản lý (finance.transactions.create) được thêm chi.
        // performed_by ghi NGƯỜI GỌI thực tế, không ghi chủ ca (chống xóa dấu vết).
        if (!self::canManageShift($request->user(), $shift)) {
            return response()->json(['success' => false, 'message' => 'Chỉ chủ ca hoặc quản lý mới được thêm phiếu chi.'], 403);
        }

        // Đợt 2 sổ tiền/kho (2026-12-12, phán Đại Vương): chi tại ca tự
        // sinh 1 phiếu chi ĐÃ DUYỆT vào sổ thu-chi (két vẫn không đọc
        // transactions — chiều ngược lại giữ nguyên). Cùng transaction
        // với khoản chi tại ca; chống trùng theo cặp related như nhập nhanh.
        $performedBy = self::actorDisplayName($request->user());
        $expense = DB::transaction(function () use ($request, $shift, $performedBy) {
            $expense = ShiftExpense::create([
                'shift_id' => $shift->id,
                'amount' => $request->amount,
                'reason' => $request->reason,
                'performed_by' => $performedBy,
            ]);

            $exists = Transaction::where('related_type', 'shift_expense')
                ->where('related_id', $expense->id)
                ->exists();
            if (!$exists) {
                // cost_type='variable' ngay từ đầu: danh mục chưa phân loại
                // làm breakeven() mất số hòa vốn.
                $cat = TransactionCategory::firstOrCreate(
                    ['name' => 'Chi tại ca', 'type' => 'expense'],
                    ['is_system' => true, 'cost_type' => 'variable']
                );
                [$actorUserId, $actorEmployeeId] = \App\Support\ApprovalActor::ids($request->user());
                Transaction::create([
                    'code' => Transaction::nextCode('expense'),
                    'type' => 'expense',
                    'category_id' => $cat->id,
                    'branch_id' => $shift->branch_id,
                    'amount' => $request->amount,
                    'paid_amount' => $request->amount,
                    'paid_at' => now()->toDateString(),
                    'occurred_at' => now()->toDateString(),
                    'status' => 'paid',
                    'payment_method' => 'cash',
                    // account_id null: két ca không phải quỹ accounts, chưa có
                    // ánh xạ CN→quỹ tiền mặt — không tự chế.
                    'account_id' => null,
                    'approved_by' => $actorUserId,
                    'approved_by_employee_id' => $actorEmployeeId,
                    'approved_at' => now(),
                    'created_by' => $actorUserId,
                    'created_by_employee_id' => $actorEmployeeId,
                    'related_type' => 'shift_expense',
                    'related_id' => $expense->id,
                    'note' => "Chi tại ca #{$shift->id} — {$request->reason} (người chi: {$performedBy})",
                ]);
            }

            return $expense;
        });

        return response()->json([
            'success' => true,
            'message' => 'Ghi nhận phiếu chi thành công',
            'data' => $expense
        ]);
    }

    // Chốt ca / Bàn giao két tiền
    public function closeShift(Request $request, $id)
    {
        $request->validate([
            'closing_cash_actual' => 'required|numeric|min:0',
            'note' => 'nullable|string',
        ]);

        $shift = Shift::with('expenses')->where('id', $id)->where('status', 'open')->firstOrFail();

        // Gói 55 p11ae: chỉ chủ ca hoặc quản lý (finance.transactions.create) được chốt ca.
        if (!self::canManageShift($request->user(), $shift)) {
            return response()->json(['success' => false, 'message' => 'Chỉ chủ ca hoặc quản lý mới được chốt ca.'], 403);
        }

        // Gói 55 p11ac: chỉ tính đơn ĐÃ THU TIỀN (loại đơn held/chưa thanh toán)
        [$cashSales, $transferSales] = $this->salesSums($shift->id);

        $cashOut = $shift->expenses()->sum('amount');
        $expectedCash = $shift->opening_cash + $cashSales - $cashOut;
        $actual = $request->closing_cash_actual;
        $difference = $actual - $expectedCash;

        $shift->update([
            'closed_at' => now(),
            'cash_sales' => $cashSales,
            'transfer_sales' => $transferSales,
            'cash_out' => $cashOut,
            'expected_cash' => $expectedCash,
            'closing_cash_actual' => $actual,
            'difference' => $difference,
            'status' => 'closed',
            'note' => $request->note,
        ]);

        return response()->json([
            'success' => true,
            'message' => 'Chốt ca thành công!',
            'data' => $shift,
            // Spec ca két POS hợp nhất mục 4.5: bản kết ca đầy đủ để POS
            // hiện ngay sau chốt (kèm In phiếu + Xuất Excel tại modal).
            'summary' => $this->buildSummary($shift->fresh()),
        ]);
    }

    // Gói 55 p11b: tự động chốt ca treo qua ngày (quên đóng ca).
    // Tính toán đầy đủ như chốt ca thường, ghi chú rõ ràng để truy vết.
    private function autoCloseStaleShift(Shift $shift, $actor): void
    {
        [$cashSales, $transferSales] = $this->salesSums($shift->id);
        $cashOut = $shift->expenses()->sum('amount');
        $expectedCash = $shift->opening_cash + $cashSales - $cashOut;

        $oldNote = trim((string) $shift->note);
        $autoNote = 'Tự động chốt do quên đóng ca (người xử lý: ' . self::actorDisplayName($actor) . ').';
        $shift->update([
            'closed_at' => now(),
            'cash_sales' => $cashSales,
            'transfer_sales' => $transferSales,
            'cash_out' => $cashOut,
            'expected_cash' => $expectedCash,
            'closing_cash_actual' => $expectedCash, // không có số đếm thực tế → lấy số hệ thống
            'difference' => 0,
            'status' => 'closed',
            'note' => $oldNote !== '' ? $oldNote . ' | ' . $autoNote : $autoNote,
        ]);
    }

    // Gói 55 p11b: thông tin ca treo để frontend hiện banner đỏ cảnh báo.
    // Gọi trong currentShift: nếu ca open đã quá 24h thì kèm cảnh báo.
    private function staleShiftWarning(Shift $shift): ?array
    {
        if ($shift->opened_at && $shift->opened_at->lt(now()->subHours(24))) {
            return [
                'shift_id' => $shift->id,
                'opened_at' => $shift->opened_at,
                'hours_open' => (int) $shift->opened_at->diffInHours(now()),
                'message' => 'Ca đang mở đã quá 24h (' . $shift->opened_at->format('d/m/Y H:i') . '). Vui lòng chốt ca!',
            ];
        }
        return null;
    }

    // Gói 55 p11ae: tên hiển thị của người gọi (Employee dùng full_name, User dùng name)
    private static function actorDisplayName($actor): string
    {
        if (!$actor) return '';
        return trim((string) ($actor->full_name ?? $actor->name ?? $actor->username ?? ''));
    }

    // Gói 55 p11ae: chỉ chủ ca (người mở ca) hoặc quản lý (finance.transactions.create) được thêm chi/chốt ca.
    // Ca cũ (chưa có opened_by_name) fallback so với cashier_name để không gãy.
    private static function canManageShift($actor, Shift $shift): bool
    {
        if ($actor instanceof \App\Models\User) return true; // admin bypass, giống CheckPermission
        if ($actor instanceof \App\Models\Employee) {
            $role = $actor->role;
            if ($role && $role->hasPermission('finance.transactions.create')) return true; // quản lý
            $me = self::actorDisplayName($actor);
            if ($me !== '') {
                $opener = trim((string) ($shift->opened_by_name ?: $shift->cashier_name));
                if ($opener !== '' && $me === $opener) return true; // chủ ca
            }
        }
        return false;
    }
}