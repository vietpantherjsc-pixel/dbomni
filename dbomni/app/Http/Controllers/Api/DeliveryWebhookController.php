<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\Delivery\DeliveryService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// Gói 60 (2026-10-17): Webhook giao hàng từ AhaMove / Lalamove.
// POST /api/webhooks/delivery/{provider} — không auth, verify chữ ký trong adapter.
class DeliveryWebhookController extends Controller
{
    public function handle(Request $request, string $provider, DeliveryService $service): JsonResponse
    {
        $adapter = $service->provider($provider);
        if (!$adapter) {
            return response()->json(['success' => false, 'message' => 'Hãng không hợp lệ'], 404);
        }
        try {
            $adapter->handleWebhook($request);
        } catch (\Symfony\Component\HttpKernel\Exception\HttpException $e) {
            // abort(401)/abort(400) từ adapter — giữ nguyên status, nhưng
            // không trả message gốc ra ngoài (rà soát 2026-12-10 Đợt 1:
            // message gốc có thể lộ trạng thái cấu hình cho người gọi
            // chưa xác thực); chi tiết chỉ ghi log phía server.
            \Illuminate\Support\Facades\Log::warning('[Delivery] webhook rejected', [
                'provider' => $provider, 'status' => $e->getStatusCode(), 'msg' => $e->getMessage(),
            ]);
            $status = $e->getStatusCode();
            [$code, $message] = $status === 401
                ? ['webhook_unauthorized', 'Chữ ký webhook không hợp lệ.']
                : ['webhook_invalid', 'Dữ liệu webhook không hợp lệ.'];
            return response()->json(['success' => false, 'code' => $code, 'error' => $code, 'message' => $message], $status);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('[Delivery] webhook error', [
                'provider' => $provider, 'msg' => $e->getMessage(),
            ]);
            return response()->json(['success' => false, 'message' => 'Lỗi xử lý webhook'], 500);
        }
        return response()->json(['success' => true]);
    }
}
