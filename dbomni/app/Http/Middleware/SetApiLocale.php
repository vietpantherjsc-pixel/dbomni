<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

// Đợt vá lỗi frontend 2026-12-02 (PM quyết): message validation của API phải
// là TIẾNG VIỆT. Đặt locale 'vi' cho riêng nhóm API để Validator tra
// lang/vi/validation.php; map errors theo trường giữ nguyên cấu trúc.
// Chỉ áp cho API — không đổi locale toàn app (tránh ảnh hưởng bề mặt khác).
class SetApiLocale
{
    public function handle(Request $request, Closure $next): Response
    {
        app()->setLocale('vi');

        return $next($request);
    }
}
