<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Material;
use App\Models\PriceList;
use App\Models\Product;
use App\Models\ProductPrice;
use App\Models\ProductCategoryPrice;
use App\Models\Recipe;
use App\Support\CatalogCache;
use App\Support\RecipeUnitResolver;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;

// Gói 8a (2026-10-05): form mặt hàng đầy đủ kiểu Sapo —
// nhóm tùy chọn, giá theo kênh, định mức nguyên liệu, thuế suất riêng.
class ProductController extends Controller
{
    public function index(Request $request)
    {
        // Lấy danh sách mặt hàng kèm thông tin danh mục chứa nó
        // Gói 25: kèm hidden_branches (mảng {id, name}) để hiện badge "đang ẩn ở CN X"
        // Tách món ngừng bán (2026-10-30, spec B-1): thêm tham số ?status=active|inactive
        // lọc theo is_active — KHÔNG truyền tham số thì giữ nguyên hành vi cũ (trả tất cả)
        // để mọi nơi đang dùng chung endpoint này không đổi hành vi.
        $hidden = \App\Models\BranchProductHidden::with('branch:id,name')->get()->groupBy('product_id');
        $query = Product::with(['category', 'prices.priceList', 'categoryPrices']);
        if ($request->query('status') === 'active') {
            $query->where('is_active', true);
        } elseif ($request->query('status') === 'inactive') {
            $query->where('is_active', false);
        }
        $products = $query->get()->map(function ($p) use ($hidden) {
            $p->hidden_branches = isset($hidden[$p->id])
                ? $hidden[$p->id]->map(fn($r) => ['id' => $r->branch->id, 'name' => $r->branch->name])->values()
                : [];
            return $p;
        });
        return response()->json($products);
    }

    public function store(Request $request)
    {
        $validated = $request->validate([
            'category_id' => 'nullable|exists:categories,id',
            'name' => 'required|string|max:255',
            'sku' => 'nullable|string|unique:products,sku',
            'slug' => 'nullable|string|unique:products,slug',
            'base_price' => 'required|numeric|min:0',
            'description' => 'nullable|string',
            'color' => 'nullable|string|max:7',
            'tax_rate' => 'nullable|numeric|min:0|max:100',
            'is_active' => 'boolean',
            'sell_on_pos' => 'boolean',
            'sell_on_zalo' => 'boolean',
            'price_on_demand' => 'boolean', // Gói 10c: giá nhập khi chọn món
            'image_url' => 'nullable|string|max:500',
            // Gói 8a
            'option_group_ids' => 'nullable|array',
            'option_group_ids.*' => 'exists:option_groups,id',
            'prices' => 'nullable|array',
            'prices.*.price_list_id' => 'required|exists:price_lists,id',
            'prices.*.price' => 'nullable|numeric|min:0', // Mục 1 gói kênh bán: giá rỗng = giữ giá cũ (dòng đã có) / bỏ qua (dòng chưa có + tắt)
            'prices.*.is_active' => 'boolean',
            // Spec kênh bán hàng (2026-10-19): giá chung theo phân loại kênh
            'category_prices' => 'nullable|array',
            'category_prices.*.category' => 'required|in:store,online,partner',
            'category_prices.*.price' => 'required|numeric|min:0',
            'recipes' => 'nullable|array',
            'recipes.*.material_id' => 'required|exists:materials,id',
            'recipes.*.quantity' => 'nullable|numeric|min:0', // Spec định mức đơn vị quy đổi: client mới chỉ gửi display_* (không gửi quantity)
            'recipes.*.display_qty' => 'nullable|numeric|min:0',
            'recipes.*.display_unit_name' => 'nullable|string|max:30',
            'recipes.*.orig_quantity' => 'nullable|numeric|min:0',
            'recipes.*.orig_display_unit_name' => 'nullable|string|max:30',
            'recipes.*.orig_display_factor' => 'nullable|numeric|min:0',
            'recipes.*.kind' => 'nullable|in:ingredient,packaging', // Gói 8c
            // Gói 8c: định mức theo món cho nhóm per_product
            'option_recipes' => 'nullable|array',
            'option_recipes.*.product_option_id' => 'required|exists:product_options,id',
            'option_recipes.*.material_id' => 'required|exists:materials,id',
            'option_recipes.*.quantity' => 'nullable|numeric|min:0', // Spec định mức đơn vị quy đổi: xem ghi chú ở recipes
            'option_recipes.*.display_qty' => 'nullable|numeric|min:0',
            'option_recipes.*.display_unit_name' => 'nullable|string|max:30',
            'option_recipes.*.orig_quantity' => 'nullable|numeric|min:0',
            'option_recipes.*.orig_display_unit_name' => 'nullable|string|max:30',
            'option_recipes.*.orig_display_factor' => 'nullable|numeric|min:0',
            'option_recipes.*.kind' => 'nullable|in:ingredient,packaging',
        ]);

        $product = DB::transaction(function () use ($validated) {
            if (empty($validated['slug'])) {
                $validated['slug'] = Str::slug($validated['name']) . '-' . Str::random(4);
            }
            // Gói 8e: tách các khóa quan hệ ra khỏi attributes (tránh ghi vào cột products)
            $attributes = array_diff_key($validated, array_flip(['option_group_ids', 'prices', 'category_prices', 'recipes', 'option_recipes']));
            $product = Product::create($attributes);

            if (!empty($validated['option_group_ids'])) {
                $product->optionGroups()->sync($validated['option_group_ids']);
            }
            $this->syncPrices($product, $validated['prices'] ?? []);
            $this->syncCategoryPrices($product, $validated['category_prices'] ?? []);
            $this->syncRecipes($product, $validated['recipes'] ?? []);
            $this->syncOptionRecipes($product, $validated['option_recipes'] ?? []);

            return $product;
        });

        CatalogCache::bump(); // Bộ nhớ đệm thực đơn: catalog đổi → đệm cũ vô hiệu.
        return response()->json($this->loadFull($product), 201);
    }

    public function show(Product $product)
    {
        return response()->json($this->loadFull($product));
    }

    public function update(Request $request, Product $product)
    {
        $validated = $request->validate([
            'category_id' => 'nullable|exists:categories,id',
            'name' => 'sometimes|string|max:255',
            'sku' => 'nullable|string|unique:products,sku,' . $product->id,
            'slug' => 'sometimes|string|unique:products,slug,' . $product->id,
            'base_price' => 'sometimes|numeric|min:0',
            'description' => 'nullable|string',
            'color' => 'nullable|string|max:7',
            'tax_rate' => 'nullable|numeric|min:0|max:100',
            'is_active' => 'sometimes|boolean',
            'sell_on_pos' => 'sometimes|boolean',
            'sell_on_zalo' => 'sometimes|boolean',
            'price_on_demand' => 'sometimes|boolean', // Gói 10c
            'image_url' => 'nullable|string|max:500',
            // Gói 8a
            'option_group_ids' => 'nullable|array',
            'option_group_ids.*' => 'exists:option_groups,id',
            'prices' => 'nullable|array',
            'prices.*.price_list_id' => 'required|exists:price_lists,id',
            'prices.*.price' => 'nullable|numeric|min:0', // Mục 1 gói kênh bán: giá rỗng = giữ giá cũ (dòng đã có) / bỏ qua (dòng chưa có + tắt)
            'prices.*.is_active' => 'boolean',
            // Spec kênh bán hàng (2026-10-19): giá chung theo phân loại kênh
            'category_prices' => 'nullable|array',
            'category_prices.*.category' => 'required|in:store,online,partner',
            'category_prices.*.price' => 'required|numeric|min:0',
            'recipes' => 'nullable|array',
            'recipes.*.material_id' => 'required|exists:materials,id',
            'recipes.*.quantity' => 'nullable|numeric|min:0', // Spec định mức đơn vị quy đổi: client mới chỉ gửi display_* (không gửi quantity)
            'recipes.*.display_qty' => 'nullable|numeric|min:0',
            'recipes.*.display_unit_name' => 'nullable|string|max:30',
            'recipes.*.orig_quantity' => 'nullable|numeric|min:0',
            'recipes.*.orig_display_unit_name' => 'nullable|string|max:30',
            'recipes.*.orig_display_factor' => 'nullable|numeric|min:0',
            'recipes.*.kind' => 'nullable|in:ingredient,packaging', // Gói 8c
            // Gói 8c: định mức theo món cho nhóm per_product
            'option_recipes' => 'nullable|array',
            'option_recipes.*.product_option_id' => 'required|exists:product_options,id',
            'option_recipes.*.material_id' => 'required|exists:materials,id',
            'option_recipes.*.quantity' => 'nullable|numeric|min:0', // Spec định mức đơn vị quy đổi: xem ghi chú ở recipes
            'option_recipes.*.display_qty' => 'nullable|numeric|min:0',
            'option_recipes.*.display_unit_name' => 'nullable|string|max:30',
            'option_recipes.*.orig_quantity' => 'nullable|numeric|min:0',
            'option_recipes.*.orig_display_unit_name' => 'nullable|string|max:30',
            'option_recipes.*.orig_display_factor' => 'nullable|numeric|min:0',
            'option_recipes.*.kind' => 'nullable|in:ingredient,packaging',
        ]);

        DB::transaction(function () use ($product, $validated) {
            // Gói 8e: tách các khóa quan hệ ra khỏi attributes (tránh ghi vào cột products)
            $attributes = array_diff_key($validated, array_flip(['option_group_ids', 'prices', 'category_prices', 'recipes', 'option_recipes']));
            $product->update($attributes);

            if (array_key_exists('option_group_ids', $validated)) {
                $product->optionGroups()->sync($validated['option_group_ids'] ?? []);
            }
            if (array_key_exists('prices', $validated)) {
                $this->syncPrices($product, $validated['prices'] ?? []);
            }
            if (array_key_exists('category_prices', $validated)) {
                $this->syncCategoryPrices($product, $validated['category_prices'] ?? []);
            }
            if (array_key_exists('recipes', $validated)) {
                $this->syncRecipes($product, $validated['recipes'] ?? []);
            }
            if (array_key_exists('option_recipes', $validated)) {
                $this->syncOptionRecipes($product, $validated['option_recipes'] ?? []);
            }
        });

        CatalogCache::bump(); // Bộ nhớ đệm thực đơn: catalog đổi → đệm cũ vô hiệu.
        return response()->json($this->loadFull($product));
    }

    public function destroy(Product $product)
    {
        $product->delete();
        CatalogCache::bump(); // Bộ nhớ đệm thực đơn: catalog đổi → đệm cũ vô hiệu.
        return response()->json(['message' => 'Đã xóa mặt hàng thành công']);
    }

    // Gói 9: bật/tắt món yêu thích (icon tim trong danh sách mặt hàng)
    public function toggleFavorite(Product $product)
    {
        $product->update(['is_favorite' => !$product->is_favorite]);
        CatalogCache::bump(); // Bộ nhớ đệm thực đơn: catalog đổi → đệm cũ vô hiệu.
        return response()->json(['is_favorite' => (bool) $product->is_favorite]);
    }

    // =====================================================================
    // Gói 33 (2026-10-09): THAO TÁC HÀNG LOẠT mặt hàng — CHỈ admin cấp cao nhất
    // (route middleware permission:products.bulk).
    // POST /api/products/bulk-action {ids, action, params}
    // - change_category {category_id}
    // - set_channels {channels: {<price_list_code>: bool}} (+ pos/zalo -> sell_on_pos/sell_on_zalo)
    // - set_visibility {visible: bool} -> is_active
    // - delete -> xóa (giống single destroy)
    // =====================================================================
    // Gói thiết lập kênh bán — Mục 3 (2026-12-09): xem trước "Món sẽ
    // hiện" tính bằng ĐÚNG engine bán hàng (Product::priceFor) trên giá
    // trị ĐANG SỬA trong form (chưa lưu): dựng món tạm với quan hệ giá
    // lấy từ payload form; dữ kiện thuộc DB (thực đơn đang bật chứa
    // món · CN đang ẩn món) lấy từ server theo product_id.
    public function visibilityPreview(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'product_id' => 'nullable|integer|exists:products,id',
            'base_price' => 'nullable|numeric|min:0',
            'price_on_demand' => 'nullable|boolean',
            'is_active' => 'nullable|boolean',
            'sell_on_pos' => 'nullable|boolean',
            'sell_on_zalo' => 'nullable|boolean',
            'prices' => 'nullable|array',
            'prices.*.price_list_id' => 'required|exists:price_lists,id',
            'prices.*.price' => 'nullable|numeric|min:0',
            'prices.*.is_active' => 'nullable|boolean',
            'category_prices' => 'nullable|array',
            'category_prices.*.category' => 'required|in:store,online,partner',
            'category_prices.*.price' => 'nullable|numeric|min:0',
        ]);

        $product = new Product();
        $product->base_price = (float) ($validated['base_price'] ?? 0);
        $product->price_on_demand = (bool) ($validated['price_on_demand'] ?? false);
        $product->is_active = (bool) ($validated['is_active'] ?? true);
        $product->sell_on_pos = (bool) ($validated['sell_on_pos'] ?? true);
        $product->sell_on_zalo = (bool) ($validated['sell_on_zalo'] ?? true);

        $priceLists = PriceList::where('is_active', true)->orderBy('sort_order')->orderBy('id')->get();
        $byId = $priceLists->keyBy('id');
        $priceRows = collect();
        foreach ($validated['prices'] ?? [] as $row) {
            $pl = $byId->get($row['price_list_id']);
            if (!$pl) {
                continue;
            }
            $pp = new ProductPrice();
            $pp->price_list_id = $pl->id;
            $pp->price = $row['price'] ?? null;
            $pp->is_active = (bool) ($row['is_active'] ?? false);
            $pp->setRelation('priceList', $pl);
            $priceRows->push($pp);
        }
        $product->setRelation('prices', $priceRows);
        $catRows = collect();
        foreach ($validated['category_prices'] ?? [] as $row) {
            if (($row['price'] ?? null) === null || (float) $row['price'] <= 0) {
                continue;
            }
            $cp = new ProductCategoryPrice();
            $cp->category = $row['category'];
            $cp->price = $row['price'];
            $cp->is_active = true;
            $catRows->push($cp);
        }
        $product->setRelation('categoryPrices', $catRows);

        $menuNames = [];
        $hiddenBranchNames = [];
        if (!empty($validated['product_id'])) {
            $src = Product::with(['menus' => fn ($q) => $q->where('menus.is_active', true)])
                ->find($validated['product_id']);
            if ($src) {
                $menuNames = $src->menus->pluck('name')->all();
                $hiddenBranchNames = \App\Models\Branch::whereIn('id',
                    \App\Models\BranchProductHidden::where('product_id', $src->id)->pluck('branch_id')
                )->pluck('name')->all();
            }
        }
        $inMenu = !empty($menuNames);

        $sourceOf = function (string $code) use ($product) {
            $row = $product->prices->first(fn ($p) => ($p->priceList->code ?? null) === $code && !empty($p->is_active));
            if ($row && (float) $row->price > 0) {
                return 'Giá riêng kênh';
            }
            $cat = PriceList::categoryOf($code);
            if ($cat && $product->categoryPriceFor($cat) > 0) {
                return 'Giá phân loại';
            }
            if (!empty($product->price_on_demand)) {
                return 'Nhập giá tay';
            }
            return 'Giá gốc';
        };
        $channelRowOff = function (string $code) use ($product) {
            $row = $product->prices->first(fn ($p) => ($p->priceList->code ?? null) === $code);
            return $row && empty($row->is_active);
        };

        $surfaces = [];
        $posZero = [];
        foreach ($priceLists as $pl) {
            if ($pl->code === 'online') {
                continue; // kênh online trình bày ở dòng Mini App riêng
            }
            $price = $product->priceFor($pl->code);
            $visible = $product->is_active && $inMenu && $product->sell_on_pos;
            $reason = null;
            if (!$product->is_active) {
                $reason = 'Món đang tắt "Kích hoạt bán"';
            } elseif (!$inMenu) {
                $reason = 'Chưa thuộc thực đơn nào';
            } elseif (!$product->sell_on_pos) {
                $reason = 'Đang tắt "Hiển thị trên POS"';
            }
            if ($visible && $price <= 0 && !$product->price_on_demand) {
                $posZero[] = $pl->name;
            }
            $surfaces[] = [
                'key' => 'pos:' . $pl->code,
                'label' => 'POS · ' . $pl->name,
                'visible' => $visible,
                'price' => $price,
                'source' => $sourceOf($pl->code),
                'reason' => $reason,
                'note' => $channelRowOff($pl->code) ? 'Kênh đang tắt — đang dùng giá dự phòng' : null,
            ];
        }
        $onlinePrice = $product->priceFor('online');
        $appVisible = $product->is_active && $inMenu && $product->sell_on_zalo
            && !$product->price_on_demand && $onlinePrice > 0;
        $appReason = null;
        if (!$product->is_active) {
            $appReason = 'Món đang tắt "Kích hoạt bán"';
        } elseif (!$inMenu) {
            $appReason = 'Chưa thuộc thực đơn nào';
        } elseif (!$product->sell_on_zalo) {
            $appReason = 'Đang tắt "Hiển thị trên Zalo Mini App"';
        } elseif ($product->price_on_demand) {
            $appReason = 'Món nhập giá tay — không bán trên Mini App';
        } elseif ($onlinePrice <= 0) {
            $appReason = 'Không có giá bán online';
        }
        $surfaces[] = [
            'key' => 'miniapp',
            'label' => 'Zalo Mini App',
            'visible' => $appVisible,
            'price' => $onlinePrice,
            'source' => $sourceOf('online'),
            'reason' => $appReason,
            'note' => $channelRowOff('online') ? 'Kênh online đang tắt — đang dùng giá dự phòng' : null,
        ];

        return response()->json([
            'success' => true,
            'data' => [
                'surfaces' => $surfaces,
                'pos_zero_channels' => $posZero,
                'menus' => $menuNames,
                'hidden_branches' => $hiddenBranchNames,
            ],
        ]);
    }

    public function bulkAction(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'ids' => 'required|array|min:1|max:500',
            'ids.*' => 'integer|exists:products,id',
            'action' => 'required|in:change_category,set_channels,set_visibility,delete',
            'params' => 'nullable|array',
        ]);
        $ids = array_values(array_unique($validated['ids']));
        $action = $validated['action'];
        $params = $validated['params'] ?? [];

        $result = DB::transaction(function () use ($ids, $action, $params) {
            $done = 0;
            switch ($action) {
                case 'change_category': {
                    $categoryId = $params['category_id'] ?? null;
                    if ($categoryId !== null && !\App\Models\Category::where('id', $categoryId)->exists()) {
                        throw new \Exception('Danh mục không tồn tại.');
                    }
                    $done = Product::whereIn('id', $ids)->update(['category_id' => $categoryId]);
                    break;
                }
                case 'set_channels': {
                    $channels = $params['channels'] ?? [];
                    // Gói thiết lập kênh bán — Mục 4.1 (2026-12-09): panel
                    // mới có thể chỉ đặt 2 cờ hiển thị (sell_flags) mà
                    // không đổi kênh nào — tham số cộng thêm tùy chọn,
                    // hợp đồng channels hiện hữu giữ nguyên.
                    $sellFlags = $params['sell_flags'] ?? [];
                    if ((!is_array($channels) || empty($channels)) && (!is_array($sellFlags) || empty($sellFlags))) {
                        throw new \App\Exceptions\ClientErrorException('channel_selection_missing', 'Chưa chọn kênh bán nào để cập nhật. Vui lòng chọn ít nhất một kênh rồi thử lại.', 422);
                    }
                    $channels = is_array($channels) ? $channels : [];
                    $priceLists = PriceList::all()->keyBy('code');
                    // Spec kênh bán hàng (2026-10-19): map mã cũ pos/zalo sang mã chuẩn (1 phiên bản, có log deprecated)
                    $compat = ['pos' => 'nha_hang', 'zalo' => 'online'];
                    $compatLogged = false;
                    foreach ($ids as $id) {
                        $product = Product::findOrFail($id);
                        $sellAttrs = [];
                        foreach ($channels as $code => $on) {
                            $on = (bool) $on;
                            $lc = strtolower($code);
                            if (isset($compat[$lc])) {
                                if (!$compatLogged) {
                                    $compatLogged = true;
                                    \Illuminate\Support\Facades\Log::warning("[deprecated] bulkAction set_channels: mã kênh cũ '{$code}' được map sang '{$compat[$lc]}' — hãy dùng mã chuẩn.");
                                }
                                // Tương thích cũ: vẫn cập nhật cờ sell_on_* như trước
                                $sellAttrs[$lc === 'pos' ? 'sell_on_pos' : 'sell_on_zalo'] = $on;
                                $code = $compat[$lc];
                            }
                            $pl = $priceLists->get($code);
                            if (!$pl) throw new \App\Exceptions\ClientErrorException('channel_not_found', 'Kênh bán được chọn không còn tồn tại. Vui lòng tải lại trang và thử lại.', 422);
                            $row = ProductPrice::firstOrNew([
                                'product_id' => $id, 'price_list_id' => $pl->id,
                            ]);
                            $row->is_active = $on;
                            if (!$row->exists) $row->price = $product->base_price; // bật kênh mới: lấy giá gốc
                            $row->save();
                        }
                        if ($sellAttrs) $product->update($sellAttrs);
                        $done++;
                    }
                    if (is_array($sellFlags) && !empty($sellFlags)) {
                        $flagAttrs = [];
                        foreach (['sell_on_pos', 'sell_on_zalo'] as $flag) {
                            if (array_key_exists($flag, $sellFlags)) {
                                $flagAttrs[$flag] = (bool) $sellFlags[$flag];
                            }
                        }
                        if ($flagAttrs) {
                            Product::whereIn('id', $ids)->update($flagAttrs);
                        }
                    }
                    break;
                }
                case 'set_visibility': {
                    $visible = (bool) ($params['visible'] ?? true);
                    $done = Product::whereIn('id', $ids)->update(['is_active' => $visible]);
                    break;
                }
                case 'delete': {
                    foreach ($ids as $id) {
                        Product::findOrFail($id)->delete(); // giống single destroy (model events)
                        $done++;
                    }
                    break;
                }
            }
            return $done;
        });

        CatalogCache::bump(); // Bộ nhớ đệm thực đơn: catalog đổi → đệm cũ vô hiệu.
        return response()->json(['success' => true, 'updated' => $result]);
    }

    // =====================================================================
    // Gói 33: CHỈNH SỬA NHANH hàng loạt (màn bulk edit kiểu Sapo).
    // POST /api/products/bulk-update {rows: [{id, values: {field: value}}]}
    // Fields: base_price, unit, print_label, category_id, cost_price,
    //         tax_rate, is_active, price_<price_list_code> (giá kênh).
    // Validate từng field theo rule của single update; lỗi nêu rõ dòng + tên field.
    // =====================================================================
    public function bulkUpdate(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'rows' => 'required|array|min:1|max:500',
            'rows.*.id' => 'required|integer|exists:products,id',
            'rows.*.values' => 'required|array|min:1',
        ]);

        $fieldRules = [
            'base_price' => 'numeric|min:0',
            'unit' => 'string|max:20',
            'print_label' => 'boolean',
            'category_id' => 'nullable|exists:categories,id',
            'cost_price' => 'numeric|min:0',
            'tax_rate' => 'nullable|numeric|min:0|max:100',
            'is_active' => 'boolean',
        ];

        // Validate toàn bộ trước khi ghi (fail rõ dòng + field)
        // MH-R1: $rules phải ở ngoài vòng lặp để validate MỌI dòng (không chỉ dòng cuối)
        $allCodes = [];
        $rules = [];
        foreach ($validated['rows'] as $i => $row) {
            foreach ($row['values'] as $field => $v) {
                if (isset($fieldRules[$field])) {
                    $rules["rows.{$i}.values.{$field}"] = $fieldRules[$field];
                } elseif (str_starts_with($field, 'price_')) {
                    $code = substr($field, 6);
                    $allCodes[] = $code;
                    $rules["rows.{$i}.values.{$field}"] = 'numeric|min:0';
                } else {
                    return response()->json([
                        'success' => false, 'message' => "Dòng " . ($i + 1) . ": field không được phép '{$field}'.",
                    ], 422);
                }
            }
        }
        $validator = Validator::make($validated, $rules, [], ['*' => 'giá trị']);
        if ($validator->fails()) {
            return response()->json([
                'success' => false, 'message' => $validator->errors()->first(),
                'errors' => $validator->errors()->toArray(),
            ], 422);
        }

        $priceLists = PriceList::whereIn('code', array_unique($allCodes))->get()->keyBy('code');
        foreach (array_unique($allCodes) as $code) {
            if (!$priceLists->has($code)) {
                return response()->json([
                    'success' => false, 'code' => 'channel_not_found', 'error' => 'channel_not_found',
                    'message' => 'Kênh bán được chọn không còn tồn tại. Vui lòng tải lại trang và thử lại.',
                ], 422);
            }
        }

        $updated = DB::transaction(function () use ($validated, $fieldRules, $priceLists) {
            $n = 0;
            foreach ($validated['rows'] as $row) {
                $product = Product::findOrFail($row['id']);
                $attrs = [];
                foreach ($fieldRules as $field => $_) {
                    if (array_key_exists($field, $row['values'])) $attrs[$field] = $row['values'][$field];
                }
                if ($attrs) $product->update($attrs);
                foreach ($row['values'] as $field => $v) {
                    if (!str_starts_with($field, 'price_')) continue;
                    $pl = $priceLists->get(substr($field, 6));
                    $pp = ProductPrice::firstOrNew([
                        'product_id' => $row['id'], 'price_list_id' => $pl->id,
                    ]);
                    $pp->price = $v;
                    if (!$pp->exists) $pp->is_active = true;
                    $pp->save();
                }
                $n++;
            }
            return $n;
        });

        CatalogCache::bump(); // Bộ nhớ đệm thực đơn: catalog đổi → đệm cũ vô hiệu.
        return response()->json(['success' => true, 'updated' => $updated]);
    }

    // ---- helpers ----

    private function loadFull(Product $product): Product
    {
        $product->load([
            'category',
            'optionGroups' => fn($q) => $q->orderBy('sort_order'),
            'optionGroups.options' => fn($q) => $q->orderBy('sort_order')->orderBy('id'),
            'prices.priceList',
            'categoryPrices',
            'recipes.material',
        ]);
        $product->option_group_ids = $product->optionGroups->pluck('id')->values();
        // Gói 8c: định mức theo món (product_id + option_id đều set)
        $product->option_recipes = Recipe::with('material')
            ->where('product_id', $product->id)
            ->whereNotNull('product_option_id')
            ->get();
        // Vá hiển thị định lượng chung (2026-12-08, §NW): dòng CHUNG (bao bì)
        // của các tùy chọn thuộc nhóm THEO MÓN của món này — trả ở trường
        // RIÊNG shared_option_recipes để form chỉ XEM, tuyệt đối không trộn
        // vào option_recipes (đường lưu món không bao giờ chạm dòng chung).
        $sharedOptionIds = $product->optionGroups
            ->where('quantity_mode', 'per_product')
            ->flatMap(fn($g) => $g->options->pluck('id'));
        $product->shared_option_recipes = Recipe::with('material')
            ->whereNull('product_id')
            ->whereIn('product_option_id', $sharedOptionIds)
            ->get();
        $product->cost_price = $this->calcCost($product);
        // Gói thiết lập kênh bán — Mục 4.2 (2026-12-09): ngữ cảnh trang
        // món — thực đơn đang thuộc + chi nhánh đang ẩn (chỉ đọc, cho
        // chip ở tab Thông tin).
        $product->menus = $product->menus()->get(['menus.id', 'menus.name', 'menus.is_active'])
            ->map(fn ($m) => ['id' => $m->id, 'name' => $m->name, 'is_active' => (bool) $m->is_active])->all();
        $product->hidden_branches = \App\Models\Branch::whereIn('id',
            \App\Models\BranchProductHidden::where('product_id', $product->id)->pluck('branch_id')
        )->get(['id', 'name'])->map(fn ($b) => ['id' => $b->id, 'name' => $b->name])->all();
        return $product;
    }

    private function syncPrices(Product $product, array $prices): void
    {
        // Gói thiết lập kênh bán — Mục 1 (2026-12-09): đường lưu ghi THẬT
        // trạng thái bật/tắt kênh (trước đây form chỉ gửi dòng đang bật
        // nên tắt kênh không xuống được DB). Luật khóa theo spec:
        // - Dòng ĐÃ có trong DB → cập nhật is_active theo payload; price
        //   chỉ cập nhật khi payload có giá (rỗng = giữ giá cũ — tắt
        //   kênh KHÔNG xóa giá đã nhập, bật lại còn nguyên như p11ac).
        // - Dòng CHƯA có + bật + có giá → tạo mới.
        // - Dòng CHƯA có + tắt → bỏ qua (không tạo dòng tắt rỗng).
        foreach ($prices as $p) {
            $existing = ProductPrice::where('product_id', $product->id)
                ->where('price_list_id', $p['price_list_id'])
                ->first();
            $isActive = (bool) ($p['is_active'] ?? true);
            $hasPrice = isset($p['price']) && $p['price'] !== '' && $p['price'] !== null;
            if ($existing) {
                $existing->is_active = $isActive;
                if ($hasPrice) {
                    $existing->price = $p['price'];
                }
                $existing->save();
            } elseif ($isActive && $hasPrice) {
                ProductPrice::create([
                    'product_id' => $product->id,
                    'price_list_id' => $p['price_list_id'],
                    'price' => $p['price'],
                    'is_active' => true,
                ]);
            }
        }
    }

    // Spec kênh bán hàng (2026-10-19): đồng bộ giá theo phân loại (chỉ lưu mức > 0)
    private function syncCategoryPrices(Product $product, array $rows): void
    {
        $keep = [];
        foreach ($rows as $r) {
            if (empty($r['category']) || (float) ($r['price'] ?? 0) <= 0) {
                continue;
            }
            $row = ProductCategoryPrice::updateOrCreate(
                ['product_id' => $product->id, 'category' => $r['category']],
                ['price' => $r['price'], 'is_active' => $r['is_active'] ?? true]
            );
            $keep[] = $row->id;
        }
        ProductCategoryPrice::where('product_id', $product->id)
            ->when($keep, fn($q) => $q->whereNotIn('id', $keep))
            ->delete();
    }

    // Spec định mức đơn vị quy đổi (2.1): dòng có display_qty thì SERVER quy
    // đổi duy nhất (kèm giao thức chống trôi orig_*); dòng kiểu cũ (chỉ
    // quantity) giữ hành vi hiện tại, 2 cột hiển thị NULL.
    private function recipeLineValues(array $r): array
    {
        if (RecipeUnitResolver::usesDisplay($r)) {
            $material = Material::with('units')->findOrFail($r['material_id']);
            $resolved = RecipeUnitResolver::resolve($r, $material);
            return [
                'quantity' => $resolved['quantity'],
                'display_unit_name' => $resolved['display_unit_name'],
                'display_factor' => $resolved['display_factor'],
            ];
        }
        return [
            'quantity' => $r['quantity'],
            'display_unit_name' => null,
            'display_factor' => null,
        ];
    }

    private function syncRecipes(Product $product, array $recipes): void
    {
        // Định mức CƠ BẢN của món (product_option_id = null), gồm nguyên liệu + bao bì
        Recipe::where('product_id', $product->id)->whereNull('product_option_id')->delete();
        foreach ($recipes as $r) {
            if (!RecipeUnitResolver::usesDisplay($r) && (float) ($r['quantity'] ?? 0) <= 0) continue;
            Recipe::create(array_merge([
                'product_id' => $product->id,
                'product_option_id' => null,
                'material_id' => $r['material_id'],
                'kind' => $r['kind'] ?? 'ingredient',
            ], $this->recipeLineValues($r)));
        }
    }

    // Gói 8c: định mức THEO MÓN cho nhóm per_product (VD: Size M của cà phê +40ml cà phê)
    private function syncOptionRecipes(Product $product, array $recipes): void
    {
        Recipe::where('product_id', $product->id)->whereNotNull('product_option_id')->delete();
        foreach ($recipes as $r) {
            if (!RecipeUnitResolver::usesDisplay($r) && (float) ($r['quantity'] ?? 0) <= 0) continue;
            Recipe::create(array_merge([
                'product_id' => $product->id,
                'product_option_id' => $r['product_option_id'],
                'material_id' => $r['material_id'],
                'kind' => $r['kind'] ?? 'ingredient',
            ], $this->recipeLineValues($r)));
        }
    }

    // Gói 8a: giá vốn tự động = Σ (định lượng × đơn giá vốn mới nhất của nguyên liệu)
    private function calcCost(Product $product): float
    {
        $cost = 0;
        foreach ($product->recipes as $recipe) {
            if ($recipe->product_option_id) continue; // chỉ tính định mức cơ bản
            $material = $recipe->material;
            if (!$material) continue;
            $latest = $material->batches()->orderByDesc('id')->first();
            // Gói dọn 06/11: batch.unit_cost LUÔN là giá theo ĐƠN VỊ CƠ SỞ
            // (mọi đường ghi lô đã quy đổi từ giá mua ngay lúc ghi — xem họ
            // Inbound) và recipe.quantity cũng theo cơ sở nên nhân thẳng.
            // Bản Gói 55 chia thêm conversion_rate ở đây làm giá vốn NL có
            // đơn vị mua bị thổi lên (VD rate 0,001 → ×1000).
            $unitCost = $latest ? (float) $latest->unit_cost : 0;
            $cost += (float) $recipe->quantity * $unitCost;
        }
        return round($cost);
    }
}
