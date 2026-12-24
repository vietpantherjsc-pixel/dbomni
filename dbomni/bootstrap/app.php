<?php

use Illuminate\Auth\AuthenticationException;
use Illuminate\Auth\Middleware\Authenticate;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

$app = Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        // Đợt fix rà soát VPS (S13, phương án A): app chạy sau reverse proxy TLS
        // (nginx trên VPS) — không khai trusted proxies thì Laravel bỏ qua
        // X-Forwarded-Proto, scheme đọc thành http nên MỌI URL tuyệt đối sinh ra
        // (ảnh món/cover/banner/thẻ chia sẻ/URL trả khi upload) đều mang http://
        // trên miền https, kèm IP khách bị đọc thành IP của proxy (rate-limit).
        // An toàn vì backend chỉ phơi qua proxy, không lộ cổng trực tiếp.
        // Local không qua proxy -> không có header X-Forwarded -> hành vi y như cũ.
        $middleware->trustProxies(
            at: '*',
            headers: Request::HEADER_X_FORWARDED_FOR
                | Request::HEADER_X_FORWARDED_HOST
                | Request::HEADER_X_FORWARDED_PORT
                | Request::HEADER_X_FORWARDED_PROTO,
        );
        // Gói 1: ép mọi request /api/* trả JSON (kể cả khi client quên header Accept).
        $middleware->api(append: [
            \App\Http\Middleware\SetApiLocale::class, // 2026-12-02: validation API tiếng Việt (lang/vi)
            \App\Http\Middleware\ForceJsonResponse::class,
            \App\Http\Middleware\SecurityHeaders::class, // Audit 2026-10-23 BM-14
        ]);
        // Gói 26: kiểm tra quyền theo ma trận roles.permissions (vd "staff.view").
        $middleware->alias(['permission' => \App\Http\Middleware\CheckPermission::class]);
        // Gói 59: mã QR hub nhân viên (?t= khớp staff_hub_token).
        $middleware->alias(['staff_hub_token' => \App\Http\Middleware\StaffHubToken::class]);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(
            fn (Request $request) => $request->is('api/*') || $request->expectsJson(),
        );

        // Gói 1 (2026-10-04): Chặn triệt để lỗi "Route [login] not defined".
        // Handler mặc định khi gặp AuthenticationException mà request không expectsJson
        // sẽ redirect()->guest($e->redirectTo() ?? route('login')) -> nổ ở route('login').
        // Với API, luôn trả 401 JSON gọn gàng thay vì redirect.
        $exceptions->render(function (AuthenticationException $e, Request $request) {
            if ($request->is('api/*')) {
                return response()->json(['success' => false, 'code' => 'unauthenticated', 'error' => 'unauthenticated', 'message' => 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.'], 401);
            }
        });

        // Lệnh Đại Vương 2026-12-02: frontend TUYỆT ĐỐI không hiện message thô
        // của exception (tên class/model, SQL, stack). Mọi lỗi API chưa được
        // controller tự trả đều qua lưới này: mã lỗi + câu tiếng Việt thân thiện.
        $exceptions->render(function (ModelNotFoundException $e, Request $request) {
            if ($request->is('api/*')) {
                return response()->json(['success' => false, 'code' => 'not_found', 'error' => 'not_found', 'message' => 'Không tìm thấy dữ liệu yêu cầu.'], 404);
            }
        });
        $exceptions->render(function (AuthorizationException $e, Request $request) {
            if ($request->is('api/*')) {
                return response()->json(['success' => false, 'code' => 'forbidden', 'error' => 'forbidden', 'message' => 'Bạn không có quyền thực hiện thao tác này.'], 403);
            }
        });
        $exceptions->render(function (ValidationException $e, Request $request) {
            if ($request->is('api/*')) {
                return response()->json(['success' => false, 'code' => 'validation_failed', 'error' => 'validation_failed', 'message' => 'Dữ liệu chưa hợp lệ, vui lòng kiểm tra lại.', 'errors' => $e->errors()], 422);
            }
        });
        // Đợt 4 mục B: exception nghiệp vụ mang mã lỗi chưa được controller
        // tự bắt (vd MinigameService) vẫn trả đúng mã + câu + status.
        $exceptions->render(function (\App\Exceptions\ClientErrorException $e, Request $request) {
            if ($request->is('api/*')) {
                return response()->json(['success' => false, 'code' => $e->errorCode, 'error' => $e->errorCode, 'message' => $e->getMessage()], $e->status);
            }
        });
        $exceptions->render(function (HttpExceptionInterface $e, Request $request) {
            if ($request->is('api/*')) {
                $status = $e->getStatusCode();
                $msg = trim((string) $e->getMessage());
                // Message mặc định của framework (tiếng Anh/nội bộ) thì thay bằng
                // câu thân thiện; message do code nghiệp vụ chủ đích đặt (abort
                // kèm câu tiếng Việt) thì GIỮ NGUYÊN.
                $isFrameworkDefault = $msg === '' || (bool) preg_match('/(No query results|SQLSTATE|\[App\\\\|This action is unauthorized|Not Found\.?$|Forbidden\.?$|Too Many Attempts|Method Not Allowed|Unauthorized\.?$|could not be found|is not supported|Supported methods)/i', $msg);
                if ($status >= 500) {
                    $msg = 'Đã có lỗi xảy ra, vui lòng thử lại sau.';
                } elseif ($isFrameworkDefault) {
                    $msg = [401 => 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.', 403 => 'Bạn không có quyền thực hiện thao tác này.', 404 => 'Không tìm thấy dữ liệu yêu cầu.', 405 => 'Thao tác không được hỗ trợ.', 429 => 'Thao tác quá nhanh, vui lòng thử lại sau.'][$status] ?? 'Yêu cầu chưa hợp lệ, vui lòng kiểm tra lại.';
                }
                $errCode = [401 => 'unauthenticated', 403 => 'forbidden', 404 => 'not_found', 405 => 'method_not_allowed', 422 => 'validation_failed', 429 => 'too_many_requests'][$status] ?? ($status >= 500 ? 'server_error' : 'request_error');
                return response()->json(['success' => false, 'code' => $errCode, 'error' => $errCode, 'message' => $msg], $status);
            }
        });
        // Lưới cuối: mọi Throwable còn lại -> 500 thân thiện, chi tiết chỉ vào log.
        $exceptions->render(function (\Throwable $e, Request $request) {
            if ($request->is('api/*')) {
                Log::error('API unhandled exception: ' . $e->getMessage(), ['exception' => $e]);
                return response()->json(['success' => false, 'code' => 'server_error', 'error' => 'server_error', 'message' => 'Đã có lỗi xảy ra, vui lòng thử lại sau.'], 500);
            }
        });
    })->create();

// Gói 1 (2026-10-04): Bản Laravel này, Authenticate::redirectTo() KHÔNG kiểm tra
// expectsJson() mà gọi thẳng callback mặc định route('login') (không tồn tại)
// -> lỗi 500 "Route [login] not defined" khi request API chưa đăng nhập.
// Ghi đè callback để luôn trả null -> ném AuthenticationException -> 401 JSON gọn.
// (Đây là backend thuần cho SPA/Zalo Mini App nên không cần redirect web.)
// PHẢI đăng ký trong $app->booted(): framework đặt lại callback mặc định của nó
// trong lúc app boot (request đầu tiên), tức SAU khi file này chạy xong.
// Đăng ký trực tiếp ở đây sẽ bị ghi đè.
$app->booted(function () {
    Authenticate::redirectUsing(fn (Request $request) => null);
});

return $app;
