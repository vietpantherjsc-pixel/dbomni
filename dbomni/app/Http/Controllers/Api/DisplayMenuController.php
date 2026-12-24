<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\BranchMenuHidden;
use App\Models\BranchProductHidden;
use App\Models\Menu;
use App\Support\CatalogCache;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// Gói 7g (2026-10-05): Thực đơn hiển thị cho POS và Mini App.
// - Theo bảng `menus` (cột T file Excel), sắp xếp theo sort_order
// - Món trong thực đơn sắp xếp theo menu_product.sort_order
// - Kèm nhóm tùy chọn (Size/Độ ngọt/Đá/Topping)
// - ?unique=1 (Mini App): món thuộc nhiều thực đơn chỉ hiện 1 lần ở thực đơn
//   xếp trên cùng; ẩn thực đơn không có món.
class DisplayMenuController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        // Gói 10c: route online (Mini App) ẩn món "giá nhập khi chọn món";
        // POS (route web) vẫn hiện để thu ngân bấm và nhập giá.
        $isOnline = $request->is('api/online/*');
        $branchId = (int) $request->query('branch_id', 0);
        $unique = $request->boolean('unique');

        // Bộ nhớ đệm thực đơn (spec 2026-11-05): chỉ đệm payload HIỂN THỊ
        // này; đường tạo đơn không đọc đệm. Khóa tách biến thể online/POS
        // (bản online loại món price_on_demand, bản POS giữ) + unique +
        // chi nhánh. Trả header X-Catalog-Cache để vòng đo nhìn thấy trạng
        // thái đệm; payload chỉ giữ các khóa frontend của từng bề mặt đọc.
        [$data, $status] = CatalogCache::remember(
            CatalogCache::displayMenusKey($isOnline, $unique, $branchId),
            CatalogCache::TTL,
            function () use ($isOnline, $branchId, $unique) {
                // Gói 25: ?branch_id= -> loại thực đơn bị ẩn ở CN đó + loại món bị ẩn ở CN đó.
                // Ưu tiên: món bị ẩn ở CN -> ẩn (dù thực đơn đang bật).
                $hiddenMenuIds = $branchId > 0
                    ? BranchMenuHidden::where('branch_id', $branchId)->pluck('menu_id')->all()
                    : [];
                $hiddenProductIds = $branchId > 0
                    ? BranchProductHidden::where('branch_id', $branchId)->pluck('product_id')->all()
                    : [];

                $menus = Menu::where('is_active', true)
                    ->when(!empty($hiddenMenuIds), fn($q) => $q->whereNotIn('id', $hiddenMenuIds))
                    ->orderBy('sort_order')
                    ->orderBy('id')
                    ->with(['products' => function ($q) use ($isOnline, $hiddenProductIds) {
                        $q->where('products.is_active', true)
                            ->where('products.is_service_fee', false)
                            ->when($isOnline, fn($qq) => $qq->where('products.price_on_demand', false))
                            // Vá khẩn món 0đ (2026-12-08, ngài phán áp luôn cờ):
                            // bản online chỉ hiện món đang bật bán trên Zalo.
                            ->when($isOnline, fn($qq) => $qq->where('products.sell_on_zalo', true))
                            // Gói thiết lập kênh bán — Mục 2 (2026-12-09, ngài
                            // phán NỐI THẬT): bản POS chỉ hiện món đang bật
                            // "Hiển thị trên POS" — đối xứng sell_on_zalo.
                            ->when(!$isOnline, fn($qq) => $qq->where('products.sell_on_pos', true))
                            ->when(!empty($hiddenProductIds), fn($qq) => $qq->whereNotIn('products.id', $hiddenProductIds))
                            ->orderBy('menu_product.sort_order')
                            ->orderBy('products.name')
                            // Đợt 4 PA-1: POS không đọc tùy chọn trực tiếp
                            // của món; Mini App vẫn cần cho nhánh dự phòng
                            // khi món chưa có nhóm tùy chọn dùng được.
                            ->with(array_merge(
                                $isOnline ? ['options'] : [],
                                ['prices.priceList', 'categoryPrices', 'optionGroups' => function ($qq) {
                                    // Gói 34e: sắp xếp nhóm tùy chọn theo sort_order của admin
                                    $qq->where('is_active', true)->orderBy('sort_order')->orderBy('id')
                                        ->with(['options' => fn($qqq) => $qqq->orderBy('sort_order')->orderBy('id')]);
                                }]
                            ));
                    }])
                    ->get();

                if ($unique) {
                    $seen = [];
                    $menus = $menus->map(function ($menu) use (&$seen) {
                        $menu->setRelation('products', $menu->products->reject(
                            function ($p) use (&$seen) {
                                if (isset($seen[$p->id])) {
                                    return true;
                                }
                                $seen[$p->id] = true;
                                return false;
                            }
                        )->values());
                        return $menu;
                    })->filter(fn($m) => $m->products->isNotEmpty())->values();
                }

                // Vá khẩn món 0đ (2026-12-08): bản ONLINE loại hẳn món không
                // có giá bán online (priceFor('online') <= 0) — luật "có giá
                // kênh online mới hiện". Món nhập-giá-tay đã loại ở tầng truy
                // vấn trên, giữ nguyên. Bản POS không áp (nhập giá tay hợp
                // lệ). Lọc ngay trong closure này nên payload đệm cũng là
                // payload đã lọc.
                if ($isOnline) {
                    $menus = $menus->map(function ($menu) {
                        $menu->setRelation('products', $menu->products
                            ->reject(fn($p) => (float) $p->priceFor('online') <= 0)
                            ->values());
                        return $menu;
                    })->filter(fn($m) => $m->products->isNotEmpty())->values();
                }

                // Đợt 4 PA-1: dựng payload tường minh theo bề mặt thay vì
                // serialize nguyên model. Chỉ giữ khóa frontend đang đọc;
                // đặc biệt bản online công khai không còn lộ giá vốn, hoa
                // hồng kênh hay mã nội bộ của món.
                return $this->presentMenus($menus, $isOnline);
            }
        );

        return response()->json(['success' => true, 'data' => $data])
            ->header('X-Catalog-Cache', $status);
    }

    private function presentMenus($menus, bool $isOnline): array
    {
        return $menus->map(fn($menu) => [
            'id' => $menu->id,
            'name' => $menu->name,
            'products' => $menu->products
                ->map(fn($product) => $this->presentProduct($product, $isOnline))
                ->values()
                ->all(),
        ])->values()->all();
    }

    private function presentProduct($product, bool $isOnline): array
    {
        $optionGroups = $product->optionGroups
            ->map(fn($group) => $this->presentOptionGroup($group, $isOnline))
            ->values()
            ->all();

        if ($isOnline) {
            $data = [
                'id' => $product->id,
                'name' => $product->name,
                'description' => $product->description,
                'image_url' => $product->image_url,
                'is_favorite' => $product->is_favorite,
                'base_price' => $product->base_price,
                'online_price' => $product->online_price,
            ];

            // ProductSheet chỉ dùng `options` trực tiếp khi không có nhóm
            // nào có tùy chọn. Giữ đúng nhánh dự phòng đó, nhưng không lặp
            // danh sách này ở mọi món đã đi đường nhóm.
            $hasUsableGroup = $product->optionGroups->contains(
                fn($group) => $group->options->isNotEmpty()
            );
            if (!$hasUsableGroup) {
                $data['options'] = $product->options
                    ->map(fn($option) => $this->presentOption($option, true))
                    ->values()
                    ->all();
            }

            $data['option_groups'] = $optionGroups;

            return $data;
        }

        return [
            'id' => $product->id,
            'name' => $product->name,
            'image_url' => $product->image_url,
            'base_price' => $product->base_price,
            'unit' => $product->unit,
            'category_id' => $product->category_id,
            'price_on_demand' => $product->price_on_demand,
            'prices' => $product->prices
                ->map(fn($price) => $this->presentPrice($price))
                ->values()
                ->all(),
            'category_prices' => $product->categoryPrices
                ->map(fn($price) => [
                    'category' => $price->category,
                    'price' => $price->price,
                    'is_active' => $price->is_active,
                ])
                ->values()
                ->all(),
            'option_groups' => $optionGroups,
        ];
    }

    private function presentOptionGroup($group, bool $isOnline): array
    {
        $data = [
            'id' => $group->id,
            'name' => $group->name,
            'type' => $group->type,
        ];

        if ($isOnline) {
            $data['is_required'] = $group->is_required;
        }

        $data['options'] = $group->options
            ->map(fn($option) => $this->presentOption($option, $isOnline))
            ->values()
            ->all();

        return $data;
    }

    private function presentOption($option, bool $includeRequired): array
    {
        $data = [
            'id' => $option->id,
            'name' => $option->name,
            'additional_price' => $option->additional_price,
        ];

        if ($includeRequired) {
            $data['is_required'] = $option->is_required;
        }

        return $data;
    }

    private function presentPrice($price): array
    {
        $priceList = $price->priceList;

        return [
            'price' => $price->price,
            'is_active' => $price->is_active,
            'price_list' => $priceList ? [
                'code' => $priceList->code,
                'name' => $priceList->name,
                'category' => $priceList->category,
                'sort_order' => $priceList->sort_order,
                'is_active' => $priceList->is_active,
            ] : null,
        ];
    }
}
