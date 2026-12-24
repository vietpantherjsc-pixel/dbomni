<?php

namespace App\Exceptions;

use Exception;

// Lệnh Đại Vương 2026-12-02 (bảng câu báo lỗi toàn hệ): exception nghiệp vụ
// mang MÃ LỖI + câu thân thiện. Controller bắt qua clientErrorResponse() sẽ
// trả {success:false, code, error, message} để frontend hiện câu theo mã.
class ClientErrorException extends Exception
{
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly int $status = 400,
    ) {
        parent::__construct($message);
    }
}
