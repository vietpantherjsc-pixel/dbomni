<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\Setting;
use App\Models\ShiftRegistration;
use App\Models\ShiftRegWeek;
use App\Models\WorkSchedule;
use App\Models\WorkShift;
use App\Traits\ValidatesEmployeeBranch;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

// Gói 35: Đăng ký ca — NV chỉ thấy/sửa của chính mình; admin xem theo tuần/chi nhánh.
class ShiftRegistrationController extends Controller
{
    use ValidatesEmployeeBranch;

    // Audit 2026-10-23 A1-2: quản lý là Employee chỉ thao tác đăng ký của NV
    // thuộc CN mình được phân công (User admin không bị giới hạn).
    private function denyRegBranch(Request $request, ShiftRegistration $reg): ?JsonResponse
    {
        $actor = $request->user();
        if ($actor instanceof Employee) {
            $empBranch = (int) (Employee::where('id', $reg->employee_id)->value('branch_id') ?? 0);
            if (!in_array($empBranch, $this->effectiveBranchScope($actor), true)) {
                return response()->json(['success' => false, 'message' => 'Đăng ký này thuộc chi nhánh bạn không được phân công.'], 403);
            }
        }
        return null;
    }

    // Luật hạn đăng ký (Đại Vương phán 2026-11-15, thay cách tính của Gói 37):
    // hạn chót = thứ + giờ đã cài, tính trong CHÍNH tuần mục tiêu — hạn chỉ
    // khóa tuần hiện tại; tuần kế tiếp luôn đăng ký sớm được tới hạn của
    // chính nó.
    // VD: tuần mục tiêu 16/11 (T2), cài Thứ 7 20:00 → hạn = 21/11 20:00.
    public static function deadlineForWeek(Carbon $monday): Carbon
    {
        $wd = (int) Setting::get('shift_reg_deadline_weekday', '5');
        if ($wd < 0 || $wd > 6) $wd = 5;
        $tm = (string) Setting::get('shift_reg_deadline_time', '20:00');
        if (!preg_match('/^(\d{1,2}):(\d{2})$/', trim($tm), $m)) {
            $h = 20;
            $mi = 0;
        } else {
            $h = min(23, (int) $m[1]);
            $mi = min(59, (int) $m[2]);
        }
        return $monday->copy()->addDays($wd)->setTime($h, $mi, 0);
    }
    // NV lấy ca khả dụng trong khoảng ngày (theo chi nhánh của mình)
    public function availableShifts(Request $request): JsonResponse
    {
        /** @var Employee $emp */
        $emp = $request->user();
        $branchIds = $this->effectiveBranchScope($emp);
        $shifts = WorkShift::where('is_active', true)
            ->where(function ($q) use ($branchIds) {
                $q->whereNull('branch_id');
                if (!empty($branchIds)) $q->orWhereIn('branch_id', $branchIds);
            })
            ->orderBy('sort_order')->orderBy('id')->get();
        return response()->json(['success' => true, 'data' => $shifts]);
    }

    // NV lấy đăng ký của mình trong tuần (week = ngày Thứ 2, Y-m-d)
    public function myWeek(Request $request): JsonResponse
    {
        /** @var Employee $emp */
        $emp = $request->user();
        // audit #12: validate tham số week
        $v = $request->validate(['week' => 'nullable|date']);
        $monday = Carbon::parse($v['week'] ?? now()->startOfWeek()->toDateString())->startOfWeek();
        $days = [];
        for ($i = 0; $i < 7; $i++) $days[] = $monday->copy()->addDays($i)->toDateString();
        $regs = ShiftRegistration::with('workShift:id,name,start_time,end_time')
            ->where('employee_id', $emp->id)
            ->whereIn('date', $days)->get()
            // audit #9: map date về Y-m-d (đừng để "2026-10-12 00:00:00" như Gói 35d)
            ->map(function ($r) {
                $a = $r->toArray();
                $a['date'] = $r->date->toDateString();
                return $a;
            })
            ->groupBy('date');
        // Gói 37: thông tin hạn chót + lượt gửi còn lại
        $deadline = self::deadlineForWeek($monday);
        $submitCount = (int) (ShiftRegWeek::where('employee_id', $emp->id)
            ->where('week_start', $days[0])->value('submit_count') ?? 0);
        $submitsLeft = max(0, 2 - $submitCount);
        return response()->json([
            'success' => true,
            'data' => [
                'week_start' => $days[0],
                'week_end' => $days[6],
                'days' => $days,
                'registrations' => $regs,
                'deadline_at' => $deadline->format('Y-m-d H:i'),
                'submit_count' => $submitCount,
                'submits_left' => $submitsLeft,
                'can_submit' => now()->lt($deadline) && $submitsLeft > 0,
            ],
        ]);
    }

    // Lịch làm của tôi trên Hub (Đại Vương chốt demo 21/12/2026): đăng ký đã
    // gửi của NV trong tuần (kèm trạng thái + ghi chú Quản lý + ca chính thức
    // đã xếp nếu có) và lịch chính thức (work_schedules) cùng tuần.
    // Cách ly: chỉ dữ kiện của chính NV phiên; lịch chính thức lọc theo phạm
    // vi chi nhánh hiệu lực của phiên (CN phiên nếu token mang branch:{id}).
    public function mySchedule(Request $request): JsonResponse
    {
        /** @var Employee $emp */
        $emp = $request->user();
        $v = $request->validate(['week' => 'nullable|date']);
        $monday = Carbon::parse($v['week'] ?? now()->startOfWeek()->toDateString())->startOfWeek();
        $days = [];
        for ($i = 0; $i < 7; $i++) $days[] = $monday->copy()->addDays($i)->toDateString();
        $scope = $this->effectiveBranchScope($emp);
        $hhmm = fn ($t) => $t ? substr((string) $t, 0, 5) : null;

        $scheds = WorkSchedule::with(['workShift:id,name,start_time,end_time', 'branch:id,name'])
            ->where('employee_id', $emp->id)
            ->whereIn('date', $days)
            ->where(function ($q) use ($scope) {
                $q->whereNull('branch_id');
                if (!empty($scope)) $q->orWhereIn('branch_id', $scope);
            })
            ->orderBy('date')->get();
        $schedByKey = [];
        foreach ($scheds as $s) {
            $schedByKey[$s->date->toDateString() . '|' . $s->work_shift_id] = $s;
        }

        $regs = ShiftRegistration::with('workShift:id,name,start_time,end_time')
            ->where('employee_id', $emp->id)
            ->whereIn('date', $days)
            ->where('status', '!=', 'draft')
            ->orderBy('date')->get();
        $regByKey = [];
        foreach ($regs as $r) {
            $regByKey[$r->date->toDateString() . '|' . $r->work_shift_id] = $r;
        }

        $registrations = $regs->map(function ($r) use ($schedByKey, $hhmm) {
            $date = $r->date->toDateString();
            $s = $schedByKey[$date . '|' . $r->work_shift_id] ?? null;
            return [
                'id' => $r->id,
                'date' => $date,
                'work_shift_id' => $r->work_shift_id,
                'shift_name' => $r->workShift?->name ?? '',
                'shift_start' => $hhmm($r->workShift?->start_time),
                'shift_end' => $hhmm($r->workShift?->end_time),
                'status' => $r->status,
                'handled_note' => $r->handled_note ?? null,
                'submitted_at' => $r->updated_at?->format('Y-m-d H:i'),
                'schedule' => $s ? [
                    'custom_start_time' => $hhmm($s->custom_start_time),
                    'custom_end_time' => $hhmm($s->custom_end_time),
                    'branch_id' => $s->branch_id,
                    'branch_name' => $s->branch?->name,
                ] : null,
            ];
        })->values();

        $schedules = $scheds->map(function ($s) use ($regByKey, $hhmm) {
            $date = $s->date->toDateString();
            $r = $regByKey[$date . '|' . $s->work_shift_id] ?? null;
            return [
                'id' => $s->id,
                'date' => $date,
                'work_shift_id' => $s->work_shift_id,
                'shift_name' => $s->workShift?->name ?? '',
                'shift_start' => $hhmm($s->workShift?->start_time),
                'shift_end' => $hhmm($s->workShift?->end_time),
                'custom_start_time' => $hhmm($s->custom_start_time),
                'custom_end_time' => $hhmm($s->custom_end_time),
                'branch_id' => $s->branch_id,
                'branch_name' => $s->branch?->name,
                'registration_status' => $r?->status,
                'handled_note' => $r?->handled_note ?? null,
            ];
        })->values();

        return response()->json([
            'success' => true,
            'data' => [
                'week_start' => $days[0],
                'week_end' => $days[6],
                'days' => $days,
                'registrations' => $registrations,
                'schedules' => $schedules,
            ],
        ]);
    }

    // NV hủy 1 ca đã đăng ký đang chờ duyệt (tab Ca đã đăng ký trên Hub).
    // Chỉ hủy được đăng ký của chính mình và còn ở trạng thái submitted —
    // ca đã duyệt/từ chối thì Quản lý đã chốt, không tự rút được nữa.
    public function cancelRegistration(Request $request, int $id): JsonResponse
    {
        /** @var Employee $emp */
        $emp = $request->user();
        $reg = ShiftRegistration::where('id', $id)
            ->where('employee_id', $emp->id)
            ->first();
        if (!$reg) {
            return response()->json(['success' => false, 'message' => 'Không tìm thấy đăng ký ca của bạn.'], 404);
        }
        if ($reg->status !== 'submitted') {
            return response()->json(['success' => false, 'message' => 'Chỉ hủy được ca đang chờ duyệt.'], 422);
        }
        $reg->delete();
        return response()->json(['success' => true, 'message' => 'Đã hủy đăng ký ca.']);
    }

    // NV nộp/lưu nháp đăng ký cả tuần (ghi đè đăng ký tuần đó của mình)
    public function submitWeek(Request $request): JsonResponse
    {
        /** @var Employee $emp */
        $emp = $request->user();
        $v = $request->validate([
            'week' => 'required|date',
            'status' => 'required|in:draft,submitted',
            'selections' => 'required|array',
            'selections.*.work_shift_id' => 'required|exists:work_shifts,id',
            'selections.*.date' => 'required|date',
        ]);
        $monday = Carbon::parse($v['week'])->startOfWeek();
        $days = [];
        for ($i = 0; $i < 7; $i++) $days[] = $monday->copy()->addDays($i)->toDateString();

        // Gói 37: quá hạn → chặn cả lưu nháp lẫn gửi
        $deadline = self::deadlineForWeek($monday);
        if (now()->gt($deadline)) {
            return response()->json(['success' => false, 'message' => 'Đã quá hạn đăng ký ca tuần này.'], 422);
        }
        // Gói 37: gửi xong được gửi lại 1 lần (tối đa 2 lượt GỬI); draft không tính.
        // Luật nộp lại (Đại Vương phán 2026-11-15, ca §JT): việc trừ lượt dời
        // vào CÙNG transaction với ghi selections ở dưới — kiểm tra ca/chồng
        // giờ ở giữa trả 422 hoặc ghi lỗi thì lượt KHÔNG bị trừ oan.

        // Audit 2026-10-23 A1-6: ca đăng ký phải thuộc CN của NV (ca dùng chung
        // branch_id null thì được) và đang hoạt động.
        // Audit 2026-10-23 A1-5: chặn 2 ca CHỒNG GIỜ trong cùng 1 ngày (đăng ký
        // nhiều ca/ngày vẫn được phép — chỉ chặn khi khoảng giờ giao nhau).
        $shiftMap = WorkShift::whereIn('id', array_column($v['selections'], 'work_shift_id'))->get()->keyBy('id');
        $byDate = [];
        foreach ($v['selections'] as $s) {
            if (!in_array($s['date'], $days, true)) continue;
            $shift = $shiftMap->get($s['work_shift_id']);
            if (!$shift || !$shift->is_active) {
                return response()->json(['success' => false, 'message' => 'Ca đăng ký không còn hoạt động. Vui lòng tải lại danh sách ca.'], 422);
            }
            if ($shift->branch_id !== null && !in_array((int) $shift->branch_id, $this->effectiveBranchScope($emp), true)) {
                return response()->json(['success' => false, 'message' => 'Ca "' . $shift->name . '" không thuộc chi nhánh của bạn.'], 422);
            }
            $start = Carbon::parse($s['date'] . ' ' . substr((string) $shift->start_time, 0, 5));
            $end = Carbon::parse($s['date'] . ' ' . substr((string) $shift->end_time, 0, 5));
            if ($end->lte($start)) $end->addDay(); // ca qua đêm
            $byDate[$s['date']][] = [$start, $end, $shift->name];
        }
        foreach ($byDate as $date => $intervals) {
            usort($intervals, fn ($a, $b) => $a[0] <=> $b[0]);
            for ($i = 1; $i < count($intervals); $i++) {
                if ($intervals[$i][0]->lt($intervals[$i - 1][1])) {
                    return response()->json(['success' => false, 'message' => 'Ngày ' . Carbon::parse($date)->format('d/m') . ': ca "' . $intervals[$i][2] . '" chồng giờ với ca "' . $intervals[$i - 1][2] . '".'], 422);
                }
            }
        }

        // Luật nộp lại (Đại Vương phán 2026-11-15, ca §JT — thay CC-R2):
        // NGÀY nào đã có đăng ký approved thì đóng băng cả ngày: giữ nguyên
        // dòng đã duyệt, không ghi selection mới cho ngày đó (kể cả chọn ca
        // khác hay bỏ trống ngày đó), và liệt kê các ngày giữ trong phản
        // hồi. Cách khóa cũ của CC-R2 so theo (ca|ngày) bằng $r->date
        // nguyên bản (Carbon kèm giờ) không bao giờ khớp khóa payload Y-m-d
        // → insert trùng dòng đã duyệt → 500 uniq_reg_emp_shift_date.
        // Toàn bộ (trừ lượt + xóa + ghi) nằm trong MỘT transaction: lỗi ở
        // bất kỳ bước nào thì rollback cả lượt lẫn dữ liệu.
        $result = DB::transaction(function () use ($emp, $days, $v) {
            // audit #13: khóa dòng tuần + trừ lượt trong cùng transaction
            // với ghi selections (2 request đồng thời không vượt 2 lượt).
            if ($v['status'] === 'submitted') {
                $rw = ShiftRegWeek::where('employee_id', $emp->id)
                    ->where('week_start', $days[0])
                    ->lockForUpdate()
                    ->first();
                if (!$rw) {
                    $rw = ShiftRegWeek::create([
                        'employee_id' => $emp->id,
                        'week_start' => $days[0],
                        'submit_count' => 0,
                    ]);
                }
                if ($rw->submit_count >= 2) return ['limit' => true, 'kept' => []];
                $rw->increment('submit_count');
            }
            // Các NGÀY đã duyệt trong tuần (chuẩn hóa Y-m-d trước khi so).
            $keptDates = ShiftRegistration::where('employee_id', $emp->id)
                ->whereIn('date', $days)
                ->where('status', 'approved')
                ->pluck('date')
                ->map(fn ($d) => Carbon::parse($d)->toDateString())
                ->unique()
                ->sort()
                ->values()
                ->toArray();
            // Chỉ xóa dòng chưa duyệt — giữ nguyên dòng đã approved
            // (quyết định duyệt của quản lý không bị hủy âm thầm)
            ShiftRegistration::where('employee_id', $emp->id)
                ->whereIn('date', $days)
                ->where('status', '!=', 'approved')
                ->delete();
            $rows = [];
            $now = now();
            foreach ($v['selections'] as $s) {
                if (!in_array($s['date'], $days, true)) continue;
                // Ngày đã duyệt: bỏ qua mọi selection của ngày đó
                if (in_array($s['date'], $keptDates, true)) continue;
                $rows[] = [
                    'employee_id' => $emp->id,
                    'work_shift_id' => $s['work_shift_id'],
                    'date' => $s['date'],
                    'status' => $v['status'],
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            // unique(employee, shift, date): loại trùng lặp trong payload
            $seen = [];
            $rows = array_values(array_filter($rows, function ($r) use (&$seen) {
                $k = $r['work_shift_id'] . '|' . $r['date'];
                if (isset($seen[$k])) return false;
                $seen[$k] = true;
                return true;
            }));
            if (!empty($rows)) ShiftRegistration::insert($rows);
            return ['limit' => false, 'kept' => $keptDates];
        });
        if ($result['limit']) {
            return response()->json(['success' => false, 'message' => 'Đã hết lượt gửi lại đăng ký ca tuần này.'], 422);
        }

        $msg = $v['status'] === 'submitted' ? 'Đã gửi đăng ký ca.' : 'Đã lưu nháp.';
        if (!empty($result['kept'])) {
            $keptFmt = array_map(fn ($d) => Carbon::parse($d)->format('d/m'), $result['kept']);
            $msg .= ' Ngày ' . implode(', ', $keptFmt) . ' đã được duyệt nên được giữ nguyên.';
        }
        return response()->json([
            'success' => true,
            'message' => $msg,
            'kept_approved_dates' => $result['kept'],
        ]);
    }

    // Admin: xem đăng ký theo tuần + chi nhánh (gộp theo NV)
    public function adminWeek(Request $request): JsonResponse
    {
        $v = $request->validate([
            'week' => 'required|date',
            'branch_id' => 'nullable|exists:branches,id',
        ]);
        $monday = Carbon::parse($v['week'])->startOfWeek();
        $days = [];
        for ($i = 0; $i < 7; $i++) $days[] = $monday->copy()->addDays($i)->toDateString();

        $q = ShiftRegistration::with(['employee:id,full_name,branch_id', 'workShift:id,name,start_time,end_time'])
            ->whereIn('date', $days)
            // audit #16: loại bản nháp — admin chỉ xem submitted/approved/rejected
            ->whereIn('status', ['submitted', 'approved', 'rejected']);
        $actor = $request->user();
        if ($actor instanceof Employee) {
            // Gói A (2026-11-13): token có CN phiên thì bộ lọc CN phải đúng CN phiên.
            if (!empty($v['branch_id'])) {
                $this->enforceSessionBranch($actor, (int) $v['branch_id']);
            }
            $scope = $this->effectiveBranchScope($actor);
            $q->whereHas('employee', fn ($qq) => $qq->whereIn('branch_id', $scope));
        }
        if (!empty($v['branch_id'])) {
            $q->whereHas('employee', function ($qq) use ($v) {
                $qq->where('branch_id', $v['branch_id']);
            });
        }
        $regs = $q->orderBy('date')->get()->map(function ($r) {
            // Gói 35d: date cast serialize thành "Y-m-d H:i:s" làm lưới admin
            // so khớp Y-m-d thất bại → trả về Y-m-d cho đúng
            $a = $r->toArray();
            $a['date'] = $r->date->toDateString();
            return $a;
        });
        return response()->json([
            'success' => true,
            'data' => ['week_start' => $days[0], 'week_end' => $days[6], 'days' => $days, 'registrations' => $regs],
        ]);
    }

    // B2: duyệt đăng ký ca (chỉ khi đang chờ)
    public function approve(Request $request, int $id): JsonResponse
    {
        $v = $request->validate(['note' => 'nullable|string|max:500']);
        $reg = ShiftRegistration::findOrFail($id);
        if ($deny = $this->denyRegBranch($request, $reg)) return $deny;
        if ($reg->status !== 'submitted') {
            return response()->json(['success' => false, 'message' => 'Chỉ duyệt được đăng ký đang chờ.'], 422);
        }
        $reg->status = 'approved';
        // Lịch làm của tôi trên Hub (21/12): lưu ghi chú Quản lý cho NV thấy
        if (!empty($v['note'])) $reg->handled_note = $v['note'];
        // Gói "Chờ duyệt trên Hub" (2026-10-21): ghi vết người duyệt là Employee
        $reg->handled_by_employee_id = \App\Support\ApprovalActor::ids($request->user())[1];
        $reg->save();
        return response()->json(['success' => true, 'message' => 'Đã duyệt đăng ký ca.']);
    }

    // Gói 41: duyệt + tự động xếp NV vào ca (dùng trên bảng Xếp ca).
    // Gán ca trước (kiểm tra sức chứa), gán OK mới duyệt → không bị duyệt mà rớt ca.
    public function approveAndAssign(Request $request, int $id): JsonResponse
    {
        $v = $request->validate(['note' => 'nullable|string|max:500']);
        $reg = ShiftRegistration::with('employee:id,branch_id')->findOrFail($id);
        if ($deny = $this->denyRegBranch($request, $reg)) return $deny;
        if ($reg->status !== 'submitted') {
            return response()->json(['success' => false, 'message' => 'Chỉ duyệt được đăng ký đang chờ.'], 422);
        }
        // Dùng chung logic gán ca (có kiểm tra sức chứa trong transaction)
        $assignReq = Request::create('/api/work-schedules/assign', 'POST', [
            'employee_id' => $reg->employee_id,
            'work_shift_id' => $reg->work_shift_id,
            'date' => $reg->date instanceof Carbon ? $reg->date->toDateString() : (string) $reg->date,
            'branch_id' => $reg->employee?->branch_id,
        ]);
        $assignReq->setUserResolver(fn () => $request->user());
        $res = app(WorkScheduleController::class)->assign($assignReq);
        if ($res->getStatusCode() !== 200) {
            return $res; // lỗi (VD vượt sức chứa) → giữ nguyên chưa duyệt
        }
        $reg->status = 'approved';
        // Lịch làm của tôi trên Hub (21/12): lưu ghi chú Quản lý cho NV thấy
        if (!empty($v['note'])) $reg->handled_note = $v['note'];
        // Audit 2026-10-23 A1-15: ghi vết người duyệt như approve()
        $reg->handled_by_employee_id = \App\Support\ApprovalActor::ids($request->user())[1];
        $reg->save();
        return response()->json(['success' => true, 'message' => 'Đã duyệt và xếp ca.']);
    }

    // B2: từ chối đăng ký ca (chỉ khi đang chờ). Lịch làm của tôi trên Hub
    // (21/12): note được LƯU vào handled_note để NV thấy lý do không được xếp.
    public function reject(Request $request, int $id): JsonResponse
    {
        $v = $request->validate(['note' => 'nullable|string|max:500']);
        $reg = ShiftRegistration::findOrFail($id);
        if ($deny = $this->denyRegBranch($request, $reg)) return $deny;
        if ($reg->status !== 'submitted') {
            return response()->json(['success' => false, 'message' => 'Chỉ từ chối được đăng ký đang chờ.'], 422);
        }
        $reg->status = 'rejected';
        if (!empty($v['note'])) $reg->handled_note = $v['note'];
        // Gói "Chờ duyệt trên Hub" (2026-10-21): ghi vết người từ chối là Employee
        $reg->handled_by_employee_id = \App\Support\ApprovalActor::ids($request->user())[1];
        $reg->save();
        return response()->json(['success' => true, 'message' => 'Đã từ chối đăng ký ca.']);
    }
}
