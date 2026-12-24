<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\CustomerAddress;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

// Gói 49: sổ địa chỉ giao hàng (Mini App). Đợt 3 (2026-12-12): xác thực
// duy nhất bằng phiên token của đúng khách (Zalo/mật khẩu).
class CustomerAddressController extends Controller
{
    // Đợt 3 (Đại Vương chốt 2026-12-12): BỎ nhánh bộ ba customer_id +
    // phone + member_code — sổ địa chỉ chỉ còn phiên token của đúng
    // khách (địa chỉ giao hàng là dữ kiện cá nhân nhạy cảm, mã TV không
    // còn là chứng thực). customer_id client gửi chỉ để đối chiếu khớp
    // khách của phiên, không tự nó cấp quyền.
    private function resolveCustomer(Request $request): ?int
    {
        $tokenCustomer = \App\Services\CustomerSessionService::resolveFromToken($request->bearerToken());
        if (!$tokenCustomer) return null;
        $id = (int) $request->input('customer_id', $request->query('customer_id', 0));
        if ($id > 0 && (int) $tokenCustomer->id !== $id) return null;
        return (int) $tokenCustomer->id;
    }

    // Kiểm tra phiên token thuộc đúng khách $customerId (store/update/destroy).
    private function verifyCustomer(int $customerId): bool
    {
        $tokenCustomer = \App\Services\CustomerSessionService::resolveFromToken(request()->bearerToken());
        return $tokenCustomer && (int) $tokenCustomer->id === $customerId;
    }

    public function index(Request $request): JsonResponse
    {
        $cid = $this->resolveCustomer($request);
        if (!$cid) return response()->json(['success' => false, 'message' => 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'], 422);
        $items = CustomerAddress::where('customer_id', $cid)
            ->orderByDesc('is_default')->orderByDesc('id')
            ->get()
            ->map(fn ($a) => [
                'id' => $a->id, 'label' => $a->label,
                'province' => $a->province, 'ward' => $a->ward, 'street' => $a->street,
                'full_address' => $a->fullAddress(), 'is_default' => $a->is_default,
                'lat' => $a->lat, 'lng' => $a->lng, // Vá §GA (TESTER, 2026-11-12): index() phải trả tọa độ để địa chỉ lưu có ghim qua cổng ngay
            ]);
        return response()->json(['success' => true, 'data' => $items]);
    }

    public function store(Request $request): JsonResponse
    {
        $v = $request->validate([
            'customer_id' => 'required|integer|exists:customers,id',
            'label' => 'nullable|string|max:50',
            'province' => 'nullable|string|max:100',
            'ward' => 'nullable|string|max:100',
            'street' => 'required|string|max:200',
            'is_default' => 'nullable|boolean',
            // Địa chỉ mới tạo trong luồng checkout lưu kèm điểm đã dùng
            // (tra từ địa chỉ chữ — spec bỏ ghim 2026-11-12).
            'lat' => 'nullable|numeric|between:-90,90',
            'lng' => 'nullable|numeric|between:-180,180',
        ]);
        if (!$this->verifyCustomer((int) $v['customer_id'])) {
            return response()->json(['success' => false, 'message' => 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'], 403);
        }
        return DB::transaction(function () use ($v) {
            if (!empty($v['is_default'])) {
                CustomerAddress::where('customer_id', $v['customer_id'])->update(['is_default' => false]);
            }
            // Địa chỉ đầu tiên tự thành mặc định
            if (!CustomerAddress::where('customer_id', $v['customer_id'])->exists()) {
                $v['is_default'] = true;
            }
            $a = CustomerAddress::create($v);
            return response()->json(['success' => true, 'data' => ['id' => $a->id]]);
        });
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $v = $request->validate([
            'customer_id' => 'required|integer|exists:customers,id',
            'label' => 'nullable|string|max:50',
            'province' => 'nullable|string|max:100',
            'ward' => 'nullable|string|max:100',
            'street' => 'required|string|max:200',
            'is_default' => 'nullable|boolean',
            // Tọa độ của địa chỉ (migration 000111): client gửi kèm khi lưu
            // điểm đã dùng cho địa chỉ (luồng checkout sau khi đặt đơn).
            // Request KHÔNG gửi 2 khóa này thì tọa độ xử lý theo luật chống
            // trôi ngay dưới.
            'lat' => 'nullable|numeric|between:-90,90',
            'lng' => 'nullable|numeric|between:-180,180',
        ]);
        $explicitCoord = $request->has('lat') || $request->has('lng');
        if (!$request->has('lat')) {
            unset($v['lat']);
        }
        if (!$request->has('lng')) {
            unset($v['lng']);
        }
        if (!$this->verifyCustomer((int) $v['customer_id'])) {
            return response()->json(['success' => false, 'message' => 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'], 403);
        }
        $a = CustomerAddress::where('id', $id)->where('customer_id', $v['customer_id'])->firstOrFail();
        // Spec bỏ ghim — tra tọa độ từ địa chỉ chữ (2026-11-12, mục 3):
        // nội dung CHỮ của địa chỉ bị sửa (số nhà/đường · phường · tỉnh có
        // gửi và khác bản ghi) mà request không mang tọa độ mới → tọa độ
        // đã lưu bị XÓA theo (điểm cũ thuộc về dòng chữ cũ, giữ lại là
        // trôi). Đổi nhãn/đặt mặc định không đụng tọa độ. Luật này THAY
        // luật "sửa chữ giữ nguyên tọa độ ghim" của gói ghim cùng ngày.
        if (!$explicitCoord && ($a->lat !== null || $a->lng !== null)) {
            foreach (['street', 'ward', 'province'] as $field) {
                if ($request->has($field) && trim((string) $request->input($field)) !== trim((string) $a->{$field})) {
                    $v['lat'] = null;
                    $v['lng'] = null;
                    break;
                }
            }
        }
        return DB::transaction(function () use ($a, $v) {
            if (!empty($v['is_default'])) {
                CustomerAddress::where('customer_id', $v['customer_id'])->where('id', '!=', $a->id)->update(['is_default' => false]);
            }
            $a->update($v);
            return response()->json(['success' => true]);
        });
    }

    public function destroy(Request $request, int $id): JsonResponse
    {
        $request->validate([
            'customer_id' => 'required|integer|exists:customers,id',
        ]);
        if (!$this->verifyCustomer((int) $request->input('customer_id'))) {
            return response()->json(['success' => false, 'message' => 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'], 403);
        }
        $a = CustomerAddress::where('id', $id)->where('customer_id', $request->input('customer_id'))->firstOrFail();
        $wasDefault = $a->is_default;
        $a->delete();
        // Nếu xóa mặc định, chọn cái mới nhất làm mặc định
        if ($wasDefault) {
            CustomerAddress::where('customer_id', $request->input('customer_id'))
                ->orderByDesc('id')->limit(1)->update(['is_default' => true]);
        }
        return response()->json(['success' => true]);
    }
}
