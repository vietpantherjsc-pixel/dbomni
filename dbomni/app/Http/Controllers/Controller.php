<?php

namespace App\Http\Controllers;

use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Log;

abstract class Controller
{
    // Audit 2026-10-23 BM-06 (mở rộng nếp Gói SEC2): message lỗi trả về client.
    // - QueryException: TUYỆT ĐỐI không lộ (chứa SQL/cấu trúc DB) -> ghi log
    //   phía server, client nhận thông báo chung.
    // - Exception nghiệp vụ chủ đích (thiếu tồn kho, không đủ điểm...): giữ
    //   nguyên message để giao diện hiển thị đúng lý do.
    protected function clientErrorMessage(\Throwable $e): string
    {
        if ($e instanceof QueryException) {
            Log::error('DB error: ' . $e->getMessage(), ['exception' => $e]);
            return 'Có lỗi xảy ra. Vui lòng thử lại.';
        }
        // Lệnh Đại Vương 2026-12-02: không lộ message thô của exception ra
        // frontend — không tìm thấy model + mọi dấu vết nội bộ (SQL, tên class,
        // lỗi PHP) đều về câu thân thiện; message nghiệp vụ chủ đích giữ nguyên.
        if ($e instanceof \Illuminate\Database\Eloquent\ModelNotFoundException) {
            return 'Không tìm thấy dữ liệu yêu cầu.';
        }
        $msg = (string) $e->getMessage();
        if (preg_match('/(No query results|SQLSTATE|\[App\\\\|Undefined (variable|index|array key|offset)|Attempt to|Call to (a member function|undefined)|Class .* not found|syntax error)/i', $msg)) {
            Log::error('Internal error message screened: ' . $msg, ['exception' => $e]);
            return 'Có lỗi xảy ra. Vui lòng thử lại.';
        }
        return $msg;
    }

    // Bảng câu báo lỗi toàn hệ (2026-12-02): điểm trả lỗi THỐNG NHẤT cho các
    // catch trong controller — ClientErrorException mang mã lỗi thì trả cả
    // 'code' + 'error' (cùng giá trị) + message; exception khác đi qua
    // clientErrorMessage() như cũ (chỉ message, đã sàng nội bộ).
    protected function clientErrorResponse(\Throwable $e, int $status = 400): \Illuminate\Http\JsonResponse
    {
        if ($e instanceof \App\Exceptions\ClientErrorException) {
            return response()->json(['success' => false, 'code' => $e->errorCode, 'error' => $e->errorCode, 'message' => $e->getMessage()], $status);
        }
        return response()->json(['success' => false, 'message' => $this->clientErrorMessage($e)], $status);
    }
}
