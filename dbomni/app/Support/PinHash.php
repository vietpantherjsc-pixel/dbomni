<?php

namespace App\Support;

use Illuminate\Support\Facades\Hash;

// So khớp PIN nhân viên an toàn với MỌI dạng giá trị đã lưu (§MV 2026-12-02).
// Hash::check của Laravel NÉM RuntimeException "This password does not use
// the Bcrypt algorithm" khi giá trị lưu không phải bcrypt — dòng nhân viên
// nạp trực tiếp bằng SQL/fixture bỏ qua cast 'hashed' của model nên pin_code
// có thể là dạng thô. pinExists() duyệt toàn bảng để kiểm trùng PIN nên chỉ
// 1 dòng như vậy là POST /api/employees 500 (TESTER §MV bắt trên production).
// Helper này: giá trị bcrypt -> Hash::check như cũ; dạng khác -> hash_equals
// (vẫn giữ tính duy nhất của PIN + đăng nhập được cho dòng cũ); rỗng -> false.
// Không bao giờ ném lỗi vì định dạng lưu.
class PinHash
{
    public static function check(string $plain, ?string $stored): bool
    {
        if ($stored === null || $stored === '') {
            return false;
        }
        if (preg_match('/^\$2[ayb]\$\d{2}\$/', $stored) === 1) {
            return Hash::check($plain, $stored);
        }

        return hash_equals($stored, $plain);
    }
}
