<?php

namespace App\Support;

use App\Models\Employee;
use App\Models\Order;
use App\Models\Shift;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// Spec ca két POS hợp nhất (2026-12-08, mục 2.5 + 2.7.4 ĐX-A):
// cổng "chưa mở ca thì không bán/xử lý đơn" áp cho bề mặt nhân viên
// (POS hợp nhất + Hub), KHÔNG áp cho Admin (quản lý xử lý ngoại lệ từ xa).
// Bề mặt xác định theo LOẠI TÀI KHOẢN trước (Employee = nhân viên,
// không tin surface client khai — vá §OH), trường 'surface' client gửi
// kèm (cùng quy ước undoPayment: admin|kds|pos) chỉ còn tác dụng với
// actor User: User đứng quầy POS (surface pos) vẫn qua cổng.
class ShiftGate
{
    public static function isStaffSurface(Request $request): bool
    {
        // Vá TESTER §OH (2026-12-08): Employee LUÔN là bề mặt nhân viên
        // bất kể client khai surface gì — trước đây tin trường surface
        // nên Employee gửi surface=admin lách được cổng ở tầng API.
        // Chỉ actor User mới có đường miễn trừ: User khai surface pos/
        // hub/kds (đang đứng quầy POS) vẫn qua cổng; User ở bề mặt Admin
        // (surface admin hoặc không khai) thì không.
        if ($request->user() instanceof Employee) {
            return true;
        }
        $surface = strtolower((string) $request->input('surface', ''));
        return in_array($surface, ['pos', 'hub', 'kds'], true);
    }

    public static function openShiftFor(int $branchId): ?Shift
    {
        return Shift::where('branch_id', $branchId)
            ->where('status', 'open')
            ->latest()
            ->first();
    }

    // Trả response chặn 422 (mã shift_not_open + câu thân thiện) khi bề
    // mặt nhân viên mà chi nhánh chưa mở ca; null = được đi tiếp.
    public static function requireOpenShift(Request $request, int $branchId): ?JsonResponse
    {
        if (!self::isStaffSurface($request)) {
            return null;
        }
        if (self::openShiftFor($branchId)) {
            return null;
        }
        return response()->json([
            'success' => false,
            'code' => 'shift_not_open',
            'message' => 'Chi nhánh chưa mở ca. Mở ca để bắt đầu bán nhé.',
        ], 422);
    }

    // Spec giỏ POS gắn CN ca (Đại Vương chốt 2026-12-19): chốt chặn cuối
    // phía máy chủ — giỏ dở thuộc CN/ca lúc soạn (client khai
    // cart_branch_id/cart_shift_id); CN của đơn và ca mở đang gắn doanh
    // thu phải khớp giỏ, lệch thì từ chối, không ghi đơn. Bắt cả thao
    // tác vòng qua giao diện (đổi CN khi giỏ còn món, hai máy). Chỉ áp
    // bề mặt nhân viên (POS/Hub) như cổng ca; Admin/online không qua.
    // Client không khai cart_branch_id (bản cũ) thì không chặn ở lớp
    // này — cổng ca mở theo CN đơn vẫn áp như hiện hành.
    public static function requireCartBranchMatch(Request $request, int $orderBranchId): ?JsonResponse
    {
        if (!self::isStaffSurface($request)) {
            return null;
        }
        $cartBranchId = $request->input('cart_branch_id');
        $cartShiftId = $request->input('cart_shift_id');
        $mismatch = false;
        if ($cartBranchId !== null && $cartBranchId !== '' && (int) $cartBranchId !== $orderBranchId) {
            $mismatch = true;
        }
        if (!$mismatch && $cartShiftId !== null && $cartShiftId !== '') {
            $open = self::openShiftFor($orderBranchId);
            if (!$open || (int) $open->id !== (int) $cartShiftId) {
                $mismatch = true;
            }
        }
        if (!$mismatch) {
            return null;
        }
        return response()->json([
            'success' => false,
            'code' => 'pos_cart_branch_mismatch',
            'message' => 'Giỏ đang thuộc chi nhánh khác với chi nhánh của ca đang mở nên chưa tạo đơn được. Hãy lưu đơn hoặc xóa giỏ rồi thử lại nhé.',
        ], 422);
    }

    // Đợt 2 sổ tiền/kho (2026-12-12, thay ngữ nghĩa spec mục 2.3/2.7.3):
    // doanh thu gắn ca ĐÚNG 1 LẦN tại mốc thu tiền/xác nhận thu — chỉ gắn
    // khi shift_id đang trống, KHÔNG BAO GIỜ gắn lại (ca đã gắn đã đóng
    // cũng giữ nguyên, đổi trạng thái sau không dời doanh thu sang ca
    // khác). Không có ca mở thì giữ trống (đường Admin xử lý ngoại lệ
    // không bị trói vào ca; gắn bù ở lần xử lý kế tiếp khi đã mở ca).
    public static function attachAtPayment(Order $order): void
    {
        if ($order->shift_id) {
            return;
        }
        $open = self::openShiftFor((int) $order->branch_id);
        if (!$open) {
            return;
        }
        $order->shift_id = $open->id;
        $order->save();
    }
}
