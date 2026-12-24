<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Support\CredentialLock;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

// Gói 26: Đăng nhập nhân viên (username/password) + xác thực PIN 6 số cho POS/KDS.
// Gói 60 (2026-10-15): trả về danh sách chi nhánh được phân công (CN chính + branch_employee).
class EmployeeAuthController extends Controller
{
    // Đợt 4 mục A: khóa PIN theo NV đi qua bộ máy khóa LŨY TIẾN dùng chung
    // (CredentialLock, trạng thái ở DB cột pin_* — thay bộ đếm Cache cố
    // định 15 phút của audit 2026-10-23). Sai 5 lần → khóa leo thang
    // 5'→15'→60'→trần 4 giờ theo số lần khóa trong 24h. Áp cho MỌI
    // endpoint nhận PIN (qr-login, phone-login, pin-verify + step-up).

    // Đợt fix rà soát VPS (S5): danh sách bề mặt đăng nhập SĐT+PIN — mỗi bề mặt
    // một TÊN token riêng, đăng nhập ở bề mặt này chỉ thu hồi token cùng tên
    // (issueEmployeeToken vốn đã thu hồi theo tên). Client không khai/khai sai
    // → rơi về 'shift_register' như hành vi cũ. Tên token không mang quyền —
    // abilities của mọi token NV đều là ['employee'] như nhau.
    private const PHONE_SURFACES = ['hub', 'shift_register', 'shift_leave', 'stock_in', 'stock_out', 'stock_transfer', 'stocktake', 'production'];

    private function pinLocked(Employee $emp): bool
    {
        return CredentialLock::isLocked($emp, 'pin');
    }

    private function registerPinFailure(Employee $emp, string $gate, ?string $ip): void
    {
        CredentialLock::registerFailure($emp, 'pin', $gate, $ip);
    }

    private function clearPinFailures(Employee $emp): void
    {
        CredentialLock::clearFailures($emp, 'pin');
    }

    // Bề mặt nội bộ đã định danh (NV thật đang thao tác tại quán/Hub): giữ
    // câu rõ ràng kèm thời gian chờ thật của bậc khóa hiện tại.
    private function pinLockResponse(Employee $emp): JsonResponse
    {
        $minutes = CredentialLock::remainingMinutes($emp, 'pin');
        return response()->json(['success' => false, 'code' => 'pin_locked', 'error' => 'pin_locked', 'message' => 'Tài khoản tạm khóa do nhập sai PIN nhiều lần. Vui lòng thử lại sau ' . $minutes . ' phút hoặc liên hệ quản lý để mở khóa.'], 423);
    }

    // Gói #102 (2026-11-07): khóa chống dò MẬT KHẨU NV tách riêng với khóa
    // PIN (khóa PIN không khóa mật khẩu và ngược lại). Đợt 4 mục A: cùng bộ
    // máy lũy tiến CredentialLock, trạng thái DB cột pw_*; dùng chung cho
    // phone-login, /employee/login và nhánh NV của /login.
    // Mật khẩu tạm do quản lý cấp sống 72 giờ (mục 1.1/4.2) — mốc tính là
    // password_reset_at (cả tạo NV lẫn cấp lại đều ghi mốc này).
    private const TEMP_PASSWORD_HOURS = 72;
    // Vé đổi mật khẩu bắt buộc: sống 10 phút, dùng 1 lần (mục 2.3).
    private const CHANGE_TICKET_MINUTES = 10;

    private function pwLocked(Employee $emp): bool
    {
        return CredentialLock::isLocked($emp, 'pw');
    }

    private function registerPwFailure(Employee $emp, string $gate, ?string $ip): void
    {
        CredentialLock::registerFailure($emp, 'pw', $gate, $ip);
    }

    private function clearPwFailures(Employee $emp): void
    {
        CredentialLock::clearFailures($emp, 'pw');
    }

    private function pwLockResponse(Employee $emp): JsonResponse
    {
        $minutes = CredentialLock::remainingMinutes($emp, 'pw');
        return response()->json(['success' => false, 'code' => 'password_locked', 'error' => 'password_locked', 'message' => 'Tài khoản tạm khóa do nhập sai mật khẩu nhiều lần. Vui lòng thử lại sau ' . $minutes . ' phút hoặc liên hệ quản lý để mở khóa.'], 423);
    }

    // Spec #102 mục 4.2: thông báo lỗi GỘP 3 yếu tố — không lộ yếu tố nào sai.
    private function mergedLoginFailResponse(): JsonResponse
    {
        return response()->json(['success' => false, 'code' => 'invalid_credentials', 'error' => 'invalid_credentials', 'message' => 'SĐT, PIN hoặc mật khẩu không đúng.'], 401);
    }

    private function tempPasswordExpired(Employee $emp): bool
    {
        // Chỉ áp khi đang giữ mật khẩu tạm; thiếu mốc cấp (dữ kiện cũ) thì
        // không tự kết luận hết hạn — đường cấp lại của quản lý vẫn xử được.
        return $emp->must_change_password
            && $emp->password_reset_at
            && now()->greaterThan($emp->password_reset_at->copy()->addHours(self::TEMP_PASSWORD_HOURS));
    }

    // Danh sách chi nhánh NV được phép thao tác (CN chính + các CN phân công thêm)
    private function assignedBranches(Employee $emp): array
    {
        $emp->loadMissing('branches:id,name');
        $branches = $emp->branches->map(fn ($b) => ['id' => (int) $b->id, 'name' => $b->name])->values()->all();
        $ids = array_column($branches, 'id');
        if ($emp->branch_id && !in_array((int) $emp->branch_id, $ids, true)) {
            $emp->loadMissing('branch:id,name');
            array_unshift($branches, ['id' => (int) $emp->branch_id, 'name' => $emp->branch?->name]);
        }
        return $branches;
    }

    // Đăng nhập trang admin bằng tài khoản nhân viên
    public function login(Request $request): JsonResponse
    {
        $request->validate([
            'username' => 'required|string',
            'password' => 'required|string',
        ]);

        // Đợt 4 mục A: cổng username/mật khẩu nối cùng bộ đếm khóa mật
        // khẩu NV (pw_*) với phone-login + chiều IP chống dò rải. Câu báo
        // gộp một câu cho sai/khóa/không tồn tại — không lộ tài khoản có
        // tồn tại hay đang khóa.
        $fail = fn () => response()->json(['success' => false, 'code' => 'invalid_credentials', 'error' => 'invalid_credentials', 'message' => CredentialLock::PUBLIC_FAIL_MESSAGE], 401);
        if (CredentialLock::ipBlocked('admin_login', $request->ip())) {
            return $fail();
        }
        $emp = Employee::with(['role:id,name,permissions', 'branch:id,name', 'branches:id,name'])
            ->where('username', $request->string('username'))
            ->first();

        if ($emp && $emp->is_active && $this->pwLocked($emp)) {
            return $fail();
        }
        if (!$emp || !$emp->is_active || !$emp->password || !Hash::check($request->string('password'), $emp->password)) {
            CredentialLock::registerIpFailure('admin_login', $request->ip());
            if ($emp && $emp->is_active && $emp->password) {
                $this->registerPwFailure($emp, 'employee_login', $request->ip());
            }
            return $fail();
        }
        $this->clearPwFailures($emp);

        // S5: như nhánh NV của AuthController — chỉ thu hồi phiên Admin 'employee_token',
        // không giết phiên các bề mặt NV khác (Hub/chấm công/đăng ký ca...).
        $emp->tokens()->where('name', 'employee_token')->delete();
        // Audit 2026-10-23 BM-10: token NV có hạn 7 ngày (trước đây không hết hạn)
        $token = $emp->createToken('employee_token', ['employee'], now()->addDays(7))->plainTextToken;

        return response()->json([
            'success' => true,
            'message' => 'Đăng nhập thành công.',
            'access_token' => $token,
            'token_type' => 'Bearer',
            'user' => [
                'id' => $emp->id,
                'name' => $emp->full_name,
                'type' => 'employee',
                'roles' => $emp->role ? [$emp->role->name] : [],
                'permissions' => $emp->role?->permissions ?? [],
                'branch_id' => $emp->branch_id,
                'branch_name' => $emp->branch?->name,
                'branches' => $this->assignedBranches($emp), // Gói 60
            ],
        ]);
    }

    // Xác thực PIN 6 số -> phiên thu ngân ở POS/KDS (gọi khi đã có token đăng nhập)
    // Gói 38: BẮT BUỘC kèm phone (hoặc username) + PIN — không cho dò PIN trần toàn hệ thống.
    // PIN lưu hash bcrypt nên tìm NV theo phone/username trước, rồi Hash::check.
    public function pinVerify(Request $request): JsonResponse
    {
        $v = $request->validate([
            'pin_code' => 'required|string|size:6|regex:/^[0-9]{6}$/',
            'phone' => 'nullable|string',
            'username' => 'nullable|string',
            'purpose' => 'nullable|in:approval,stocktake_confirm,production', // Gói "Chờ duyệt trên Hub" (2026-10-21) + gói phiên Hub 2026-11-05: PIN step-up chốt kiểm kê / sản xuất
            'branch_id' => 'nullable|integer', // Đợt 4 mục A: CN phiên POS để đếm PIN-only theo (IP + CN)
        ]);

        // Gói "Chờ duyệt trên Hub" (2026-10-21, mục 5b spec): xác nhận PIN của chính NV
        // đang đăng nhập → cấp approval_token sống 5 phút cho các hành động duyệt/từ chối.
        if (($v['purpose'] ?? null) === 'approval') {
            $actor = $request->user();
            if (!$actor instanceof Employee) {
                return response()->json(['success' => false, 'message' => 'Chỉ nhân viên mới dùng chức năng này.'], 403);
            }
            if ($this->pinLocked($actor)) {
                return $this->pinLockResponse($actor);
            }
            if (!\App\Support\PinHash::check($v['pin_code'], (string) $actor->pin_code)) {
                $this->registerPinFailure($actor, 'pin_verify_approval', $request->ip());
                return response()->json(['success' => false, 'code' => 'pin_invalid', 'error' => 'pin_invalid', 'message' => 'Mã PIN không đúng, vui lòng nhập lại.'], 422); // Vá 2026-12-19: sai PIN step-up không phải hết phiên — 401 làm client đăng xuất + mất dữ liệu đang nhập
            }
            $this->clearPinFailures($actor);
            $token = Str::random(40);
            Cache::put('approval_token:' . $actor->id, $token, 300);
            return response()->json(['success' => true, 'data' => ['approval_token' => $token, 'expires_in' => 300]]);
        }

        // Gói phiên Hub (2026-11-05): PIN step-up cho 2 hành động chạy thẳng không
        // qua duyệt — chốt kiểm kê (stocktake_confirm) và chạy sản xuất
        // (production). Cùng cơ chế khóa PIN/token Cache 5 phút như approval,
        // khóa Cache riêng theo purpose; controller đích kiểm mã PIN_REQUIRED.
        if (in_array($v['purpose'] ?? null, ['stocktake_confirm', 'production'], true)) {
            $actor = $request->user();
            if (!$actor instanceof Employee) {
                return response()->json(['success' => false, 'message' => 'Chỉ nhân viên mới dùng chức năng này.'], 403);
            }
            if ($this->pinLocked($actor)) {
                return $this->pinLockResponse($actor);
            }
            if (!\App\Support\PinHash::check($v['pin_code'], (string) $actor->pin_code)) {
                $this->registerPinFailure($actor, 'pin_verify_' . $v['purpose'], $request->ip());
                return response()->json(['success' => false, 'code' => 'pin_invalid', 'error' => 'pin_invalid', 'message' => 'Mã PIN không đúng, vui lòng nhập lại.'], 422); // Vá 2026-12-19: sai PIN step-up không phải hết phiên — 401 làm client đăng xuất + mất dữ liệu đang nhập
            }
            $this->clearPinFailures($actor);
            $token = Str::random(40);
            Cache::put('pin_token:' . $v['purpose'] . ':' . $actor->id, $token, 300);
            return response()->json(['success' => true, 'data' => ['pin_token' => $token, 'expires_in' => 300]]);
        }

        $emp = null;
        if (!empty($v['phone']) || !empty($v['username'])) {
            // Có định danh: tìm nhanh theo SĐT/username rồi check PIN
            $q = Employee::with(['role:id,name', 'branch:id,name', 'branches:id,name'])->where('is_active', true);
            if (!empty($v['phone'])) {
                $q->where('phone', $v['phone']);
            } else {
                $q->where('username', $v['username']);
            }
            $candidate = $q->first();
            if ($candidate && $this->pinLocked($candidate)) {
                return $this->pinLockResponse($candidate);
            }
            if ($candidate && \App\Support\PinHash::check($v['pin_code'], (string) $candidate->pin_code)) {
                $emp = $candidate;
                $this->clearPinFailures($candidate);
            } elseif ($candidate) {
                $this->registerPinFailure($candidate, 'pin_verify', $request->ip());
            }
        } else {
            // POS đăng nhập nhanh chỉ bằng PIN: duyệt NV đang hoạt động rồi
            // Hash::check. Đợt 4 mục A: PIN sai không khớp NV nào trước đây
            // không tăng bộ đếm nào (ngân sách dò ~14.400 lần/ngày/IP) —
            // nay đếm theo (IP máy + CN phiên nếu client khai): 10 lần sai
            // không khớp ai/15' → tạm dừng PIN-only từ IP đó 15'; NV vẫn
            // đăng nhập bằng SĐT+PIN được, NV khác cùng máy không bị khóa
            // tài khoản.
            $pinOnlyBranchId = !empty($v['branch_id']) ? (int) $v['branch_id'] : null;
            if (CredentialLock::pinOnlyBlocked($request->ip(), $pinOnlyBranchId)) {
                return response()->json(['success' => false, 'code' => 'pin_invalid', 'error' => 'pin_invalid', 'message' => 'Quá nhiều lần nhập sai PIN trên máy này. Vui lòng đăng nhập bằng SĐT + PIN hoặc thử lại sau ít phút.'], 423);
            }
            $candidates = Employee::with(['role:id,name', 'branch:id,name', 'branches:id,name'])->where('is_active', true)->get();
            foreach ($candidates as $candidate) {
                if (\App\Support\PinHash::check($v['pin_code'], (string) $candidate->pin_code)) {
                    if ($this->pinLocked($candidate)) {
                        return $this->pinLockResponse($candidate);
                    }
                    $emp = $candidate;
                    $this->clearPinFailures($candidate);
                    CredentialLock::clearPinOnlyFailures($request->ip(), $pinOnlyBranchId);
                    break;
                }
            }
            if (!$emp) {
                CredentialLock::registerPinOnlyFailure($request->ip(), $pinOnlyBranchId);
            }
        }

        if (!$emp) {
            return response()->json(['success' => false, 'code' => 'pin_invalid', 'error' => 'pin_invalid', 'message' => 'Mã PIN không đúng.'], 401);
        }

        return response()->json([
            'success' => true,
            'data' => [
                'id' => $emp->id,
                'full_name' => $emp->full_name,
                'role' => $emp->role?->name,
                'branch_id' => $emp->branch_id,
                'branch_name' => $emp->branch?->name,
                'branches' => $this->assignedBranches($emp), // Gói 60
            ],
        ]);
    }

    // Gói 35: NV đăng nhập trang chấm công từ QR (branch_id + token trong QR + PIN)
    public function qrLogin(Request $request): JsonResponse
    {
        $v = $request->validate([
            'branch_id' => 'required|exists:branches,id',
            'token' => 'required|string',
            // Audit 2026-10-23 A3-11: PIN bắt buộc đúng 6 chữ số
            'pin_code' => 'required|string|size:6|regex:/^[0-9]{6}$/',
        ]);
        $branch = \App\Models\Branch::find($v['branch_id']);
        if (!$branch || !hash_equals((string) $branch->attendance_qr_token, (string) $v['token'])) {
            return response()->json(['success' => false, 'message' => 'Mã QR không hợp lệ.'], 422);
        }
        // Audit 2026-10-23 A3-3: lần dò PIN không khớp NV nào không quy được về
        // 1 NV cụ thể -> đếm theo (CN của QR + IP); 10 lần/15 phút -> tạm khóa
        // kênh qr-login của CN đó từ IP đó 15 phút.
        $scanKey = 'pin_fails_qr:' . $branch->id . ':' . $request->ip();
        if ((int) Cache::get($scanKey, 0) >= 10) {
            return response()->json(['success' => false, 'message' => 'Quá nhiều lần nhập sai PIN tại chi nhánh này. Vui lòng thử lại sau ' . CredentialLock::PIN_ONLY_WINDOW_MINUTES . ' phút.'], 423);
        }
        // Audit 2026-10-23 BM-05: CHỈ duyệt NV thuộc CN của QR (CN chính hoặc
        // được phân công) — trước đây quét toàn hệ thống.
        $emp = Employee::with(['branch:id,name', 'branches:id,name'])->where('is_active', true)
            ->where(fn ($q) => $q->where('branch_id', $branch->id)
                ->orWhereHas('branches', fn ($qq) => $qq->where('branches.id', $branch->id)))
            ->get()
            ->first(fn ($e) => $e->pin_code && \App\Support\PinHash::check($v['pin_code'], (string) $e->pin_code));
        if (!$emp) {
            Cache::put($scanKey, (int) Cache::get($scanKey, 0) + 1, now()->addMinutes(CredentialLock::PIN_ONLY_WINDOW_MINUTES));
            return response()->json(['success' => false, 'code' => 'pin_invalid', 'error' => 'pin_invalid', 'message' => 'Mã PIN không đúng.'], 401);
        }
        if ($this->pinLocked($emp)) {
            return $this->pinLockResponse($emp);
        }
        $this->clearPinFailures($emp);
        return $this->issueEmployeeToken($emp, 'attendance');
    }

    // Gói 35: NV đăng nhập trang đăng ký ca riêng (SĐT + PIN, dùng ở nhà không cần QR)
    // Gói #102 (2026-11-07): thêm yếu tố MẬT KHẨU — SĐT + PIN + mật khẩu +
    // chọn CN. Cổng mật khẩu áp cho MỌI surface của endpoint này (PM phán
    // Q3: token các surface cùng abilities ['employee'], cổng chỉ-hub sẽ bị
    // vòng qua bằng tham số surface). pin-verify / qr-login / login Admin
    // giữ nguyên (spec mục 3 + T-06).
    public function phonePinLogin(Request $request): JsonResponse
    {
        $v = $request->validate([
            'phone' => 'required|string',
            'pin_code' => 'required|string|size:6|regex:/^[0-9]{6}$/',
            'password' => 'nullable|string', // Gói #102: yếu tố mật khẩu (thiếu → 401 gộp, không tính bộ đếm — Q8b)
            'surface' => 'nullable|string', // S5: bề mặt gọi đăng nhập (hub/shift_register/...)
            'branch_id' => 'nullable|integer', // Gói phiên Hub 2026-11-05: CN chọn ngay lúc đăng nhập
        ]);
        // Gói 38: PIN lưu hash — tìm NV theo SĐT trước, rồi Hash::check (không where theo pin_code)
        $emp = Employee::with(['branch:id,name', 'branches:id,name'])
            ->where('phone', $v['phone'])
            ->where('is_active', true)->first();
        if ($emp && $this->pinLocked($emp)) {
            return $this->pinLockResponse($emp);
        }
        if ($emp && $this->pwLocked($emp)) {
            return $this->pwLockResponse($emp);
        }
        if (!$emp || !$emp->pin_code || !\App\Support\PinHash::check($v['pin_code'], (string) $emp->pin_code)) {
            if ($emp) $this->registerPinFailure($emp, 'phone_login', $request->ip());
            return $this->mergedLoginFailResponse(); // Gói #102: lỗi gộp 3 yếu tố, không lộ yếu tố nào sai
        }
        $this->clearPinFailures($emp);

        // --- Gói #102: cổng mật khẩu (chỉ tới đây khi PIN đã đúng) ---
        if (!$emp->password) {
            // Mục 5.2: tài khoản chưa có mật khẩu — trạng thái riêng, không
            // cấp phiên; chỉ lộ SAU khi PIN đúng (Q6: 403 + code riêng).
            return response()->json([
                'success' => false,
                'code' => 'password_setup_required',
                'message' => 'Tài khoản chưa có mật khẩu. Liên hệ quản lý để được cấp mật khẩu tạm, hoặc đăng nhập trên thiết bị đang còn phiên để tự đặt mật khẩu.',
            ], 403);
        }
        $givenPassword = (string) ($v['password'] ?? '');
        if ($givenPassword === '') {
            return $this->mergedLoginFailResponse(); // Q8b: thiếu trường → không tính bộ đếm
        }
        if (!Hash::check($givenPassword, $emp->password)) {
            $this->registerPwFailure($emp, 'phone_login', $request->ip());
            return $this->mergedLoginFailResponse();
        }
        if ($this->tempPasswordExpired($emp)) {
            // Q5: mật khẩu tạm quá 72h → 401 gộp như sai mật khẩu, không tính bộ đếm.
            return $this->mergedLoginFailResponse();
        }
        $this->clearPwFailures($emp);

        // S5: tên token theo bề mặt của trang gọi — trước đây MỌI trang dùng chung
        // 'shift_register' nên đăng nhập ở trang này thu hồi phiên của mọi trang kia.
        // Gói phiên Hub (2026-11-05): CN chọn tại đăng nhập phải thuộc phân công
        // của NV — CN trở thành một phần của phiên (client giữ staff_branch_id,
        // server vẫn kiểm phân công ở từng request như hiện nay).
        $sessionBranchId = null;
        if (!empty($v['branch_id'])) {
            $allowed = $this->assignedBranches($emp);
            $allowedIds = array_map(fn ($b) => (int) ($b['id'] ?? $b), $allowed);
            if (!in_array((int) $v['branch_id'], $allowedIds, true)) {
                return response()->json(['success' => false, 'message' => 'Chi nhánh không thuộc phân công của bạn.'], 422);
            }
            $sessionBranchId = (int) $v['branch_id'];
        }
        $surface = (string) ($v['surface'] ?? '');
        $name = in_array($surface, self::PHONE_SURFACES, true) ? $surface : 'shift_register';

        if ($emp->must_change_password) {
            // Mục 2.3: KHÔNG cấp phiên — trả VÉ đổi mật khẩu (Cache 10 phút,
            // dùng 1 lần) kèm danh sách CN được phân công để màn ép đổi cho
            // chọn CN tại đó (Q4); login đã kèm branch_id hợp lệ thì ghi sẵn.
            $ticket = Str::random(48);
            Cache::put('pw_change_ticket:' . $ticket, [
                'employee_id' => $emp->id,
                'branch_id' => $sessionBranchId,
                'surface' => $name,
            ], now()->addMinutes(self::CHANGE_TICKET_MINUTES));
            return response()->json([
                'success' => true,
                'must_change_password' => true,
                'change_ticket' => $ticket,
                'expires_in' => self::CHANGE_TICKET_MINUTES * 60,
                'employee' => [
                    'id' => $emp->id,
                    'full_name' => $emp->full_name,
                    'phone' => $emp->phone,
                    'branch_id' => $emp->branch_id,
                    'branch_name' => $emp->branch?->name,
                    'branches' => $this->assignedBranches($emp),
                    'has_password' => true,
                ],
            ]);
        }

        $resp = $this->issueEmployeeToken($emp, $name, $sessionBranchId);
        $data = $resp->getData(true);
        $data['employee']['has_password'] = true; // Gói #102 (Q7): Hub hiện/ẩn thẻ tự đặt mật khẩu
        $data['employee']['must_change_password'] = false;
        if ($sessionBranchId !== null) {
            $data['session_branch_id'] = $sessionBranchId;
        }
        $resp->setData($data);
        return $resp;
    }

    // Gói #102 mục 2.3: đổi mật khẩu bắt buộc bằng VÉ (chưa có token) — vé
    // chỉ bị tiêu khi đổi THÀNH CÔNG; đổi xong trả phiên đầy đủ gắn CN đã
    // chọn. Token khác của NV không bị thu hồi (Q8a — thu hồi là hành vi
    // riêng của đường cấp lại phía Admin).
    public function changePasswordWithTicket(Request $request): JsonResponse
    {
        $v = $request->validate([
            'ticket' => 'required|string',
            'new_password' => 'required|string|min:8|max:72',
            'branch_id' => 'nullable|integer',
        ]);
        $key = 'pw_change_ticket:' . $v['ticket'];
        $data = Cache::get($key);
        if (!is_array($data) || empty($data['employee_id'])) {
            return response()->json(['success' => false, 'message' => 'Vé đổi mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.'], 401);
        }
        $emp = Employee::with(['branch:id,name', 'branches:id,name'])
            ->where('is_active', true)->find($data['employee_id']);
        if (!$emp) {
            Cache::forget($key);
            return response()->json(['success' => false, 'message' => 'Vé đổi mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.'], 401);
        }
        // CN của phiên: ưu tiên CN client chọn ở màn ép đổi (kiểm phân
        // công), rơi về CN đã ghi trong vé lúc đăng nhập (Q4).
        $branchId = !empty($v['branch_id']) ? (int) $v['branch_id'] : (!empty($data['branch_id']) ? (int) $data['branch_id'] : null);
        if ($branchId !== null) {
            $allowedIds = array_map(fn ($b) => (int) ($b['id'] ?? $b), $this->assignedBranches($emp));
            if (!in_array($branchId, $allowedIds, true)) {
                return response()->json(['success' => false, 'message' => 'Chi nhánh không thuộc phân công của bạn.'], 422);
            }
        }
        $emp->password = $v['new_password']; // cast 'hashed' tự hash
        $emp->must_change_password = false;
        $emp->password_changed_at = now();
        $emp->save();
        Cache::forget($key); // vé dùng 1 lần — tiêu khi đổi thành công
        $this->clearPwFailures($emp);
        $surface = (string) ($data['surface'] ?? 'hub');
        $name = in_array($surface, self::PHONE_SURFACES, true) ? $surface : 'hub';
        $resp = $this->issueEmployeeToken($emp, $name, $branchId);
        $out = $resp->getData(true);
        $out['employee']['has_password'] = true;
        $out['employee']['must_change_password'] = false;
        if ($branchId !== null) {
            $out['session_branch_id'] = $branchId;
        }
        $resp->setData($out);
        return $resp;
    }

    // Gói #102 mục 5.2 (van chuyển đổi): NV chưa có mật khẩu tự đặt ngay
    // trong phiên đang sống — PIN step-up xác nhận chính chủ (sai PIN tính
    // chung bộ đếm khóa PIN). Đã có mật khẩu → 422; quên mật khẩu đi đường
    // quản lý cấp lại. Thành công không thu hồi token khác (Q7).
    public function setupPassword(Request $request): JsonResponse
    {
        $actor = $request->user();
        if (!$actor instanceof Employee) {
            return response()->json(['success' => false, 'message' => 'Chỉ nhân viên mới dùng chức năng này.'], 403);
        }
        $v = $request->validate([
            'pin_code' => 'required|string|size:6|regex:/^[0-9]{6}$/',
            'new_password' => 'required|string|min:8|max:72|confirmed',
        ]);
        if (!empty($actor->password)) {
            return response()->json(['success' => false, 'message' => 'Tài khoản đã có mật khẩu. Nếu quên mật khẩu, liên hệ quản lý để được cấp lại.'], 422);
        }
        if ($this->pinLocked($actor)) {
            return $this->pinLockResponse($actor);
        }
        if (!$actor->pin_code || !\App\Support\PinHash::check($v['pin_code'], (string) $actor->pin_code)) {
            $this->registerPinFailure($actor, 'setup_password', $request->ip());
            return response()->json(['success' => false, 'code' => 'pin_invalid', 'error' => 'pin_invalid', 'message' => 'Mã PIN không đúng.'], 401);
        }
        $this->clearPinFailures($actor);
        $actor->password = $v['new_password']; // cast 'hashed' tự hash
        $actor->password_changed_at = now();
        $actor->save();
        return response()->json(['success' => true, 'message' => 'Đã thiết lập mật khẩu đăng nhập. Từ lần đăng nhập sau, dùng mật khẩu này cùng SĐT + PIN.']);
    }

    // Gói 35: thông tin NV từ token (trang public load lại)
    public function me(Request $request): JsonResponse
    {
        $u = $request->user();
        if (!$u instanceof Employee) {
            return response()->json(['success' => false, 'message' => 'Token không hợp lệ.'], 403);
        }
        $u->load('branch:id,name');
        return response()->json([
            'success' => true,
            'data' => [
                'id' => $u->id,
                'full_name' => $u->full_name,
                'phone' => $u->phone,
                'branch_id' => $u->branch_id,
                'branch_name' => $u->branch?->name,
                'branches' => $this->assignedBranches($u), // Gói 60
                // Gói #102 (Q7): Hub hiện thẻ "Thiết lập mật khẩu" khi chưa có
                'has_password' => !empty($u->password),
                'must_change_password' => (bool) $u->must_change_password,
            ],
        ]);
    }

    // Cấp Sanctum token cho NV (trang public) — không đụng auth admin.
    // Gói riêng A (2026-11-13): đường đăng nhập CÓ chọn CN truyền CN phiên
    // vào — token mang thêm ability 'branch:{id}', server khóa CN hiệu lực
    // về CN đó (xem trait ValidatesEmployeeBranch). Không truyền (chấm công
    // QR · đường không chọn CN) -> token như cũ, không bị khóa phiên.
    private function issueEmployeeToken(Employee $emp, string $name, ?int $sessionBranchId = null): JsonResponse
    {
        $emp->tokens()->where('name', $name)->delete();
        // Audit 2026-10-23 BM-10: token NV có hạn 7 ngày
        $abilities = ['employee'];
        if ($sessionBranchId !== null && $sessionBranchId > 0) {
            $abilities[] = 'branch:' . $sessionBranchId;
        }
        $token = $emp->createToken($name, $abilities, now()->addDays(7))->plainTextToken;
        return response()->json([
            'success' => true,
            'access_token' => $token,
            'token_type' => 'Bearer',
            'employee' => [
                'id' => $emp->id,
                'full_name' => $emp->full_name,
                'phone' => $emp->phone,
                'branch_id' => $emp->branch_id,
                'branch_name' => $emp->branch?->name,
                'branches' => $this->assignedBranches($emp), // Gói 60
            ],
        ]);
    }
}
