# MANIFEST — Hotfix enum bogo 24/12/2026

Vá lỗi seed CouponSeeder gãy "Data truncated for column 'type'" trên máy local: thêm migration `2026_12_24_000134` bổ sung giá trị `bogo` vào enum `promotions.type` (production đã sửa tay nên không gặp, máy local thiếu). Áp kèm zip tổng tích lũy 24/12, thứ tự không quan trọng miễn chạy migrate trước seed.

## Cách áp — trọn từng bước
1. Giải nén zip đè vào `D:\WORK\VIBE` (giữ nguyên cấu trúc thư mục).
2. Mở PowerShell, chạy tại `D:\WORK\VIBE\dbomni`:
   `cd D:\WORK\VIBE\dbomni`
   `docker compose exec laravel.test php artisan migrate`
   `docker compose exec laravel.test php artisan db:seed --class=CouponSeeder`
   `docker compose restart laravel.test`
3. Kiểm trong Admin → Khuyến mại: CP-01/02/11 mua 1 tặng 1 đang bật, CP-03/CP-07 quà cố định Cold Brew Quýt, CP-04/05/06/08/09/10 đang tắt.

## File trong gói + SHA-256
```
cbbbcb04ac3a9f2dcc8b305f09d5c48ada21cdd877ead787c7fb3643eec09242  dbomni/database/migrations/2026_12_24_000134_add_bogo_to_promotions_type.php
```
