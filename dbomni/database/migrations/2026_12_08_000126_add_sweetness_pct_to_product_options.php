<?php

use App\Models\Setting;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Spec độ ngọt nhân % khi bán (2026-12-08, Cách 1): mỗi tùy chọn của nhóm Độ
// Ngọt mang cặp % (Đường Nước · Sữa Đặc); engine nhân % vào tổng lượng của
// nguyên liệu đó trong ly lúc bán. Migration này: thêm 2 cột % + seed cặp %
// và thứ tự hiển thị cho 9 tùy chọn hiện tại + seed 2 khóa Thiết lập ánh xạ
// id nguyên liệu (tra theo tên đúng 1 lần tại đây, về sau engine đi theo id).
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('product_options', function (Blueprint $table) {
            $table->integer('sugar_pct')->nullable();
            $table->integer('condensed_milk_pct')->nullable();
        });

        // [tên tùy chọn => [% đường, % sữa đặc, thứ tự hiển thị]] — bảng khóa §1.2 + §1.5
        $pairs = [
            '100%' => [100, 100, 1],
            '70%' => [70, 70, 2],
            '50%' => [50, 50, 3],
            '30%' => [30, 30, 4],
            'Không Đường' => [0, 100, 5],
            'Không Sữa Đặc' => [100, 0, 6],
            'Không Đường & Không Sữa Đặc' => [0, 0, 7],
            '120%' => [120, 120, 8],
            '150%' => [150, 150, 9],
        ];
        $groupId = DB::table('option_groups')->where('name', 'Độ Ngọt')->value('id');
        if ($groupId) {
            foreach ($pairs as $name => [$sugar, $milk, $sort]) {
                DB::table('product_options')
                    ->where('option_group_id', $groupId)
                    ->where('name', $name)
                    ->update([
                        'sugar_pct' => $sugar,
                        'condensed_milk_pct' => $milk,
                        'sort_order' => $sort,
                    ]);
            }
        }

        $sugarId = DB::table('materials')->where('name', 'Đường Nước')->value('id');
        if ($sugarId) {
            Setting::set('sweetness_sugar_material_id', $sugarId);
        }
        $milkId = DB::table('materials')->where('name', 'Sữa Đặc')->value('id');
        if ($milkId) {
            Setting::set('sweetness_condensed_milk_material_id', $milkId);
        }
    }

    public function down(): void
    {
        Schema::table('product_options', function (Blueprint $table) {
            $table->dropColumn(['sugar_pct', 'condensed_milk_pct']);
        });
        DB::table('settings')->whereIn('key', [
            'sweetness_sugar_material_id',
            'sweetness_condensed_milk_material_id',
        ])->delete();
    }
};
