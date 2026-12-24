import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import SearchInput from '../../components/SearchInput';
import AdminLayout from '../../components/layout/AdminLayout';
import VisibilityMatrix from './VisibilityMatrix'; // Demo tối ưu menu: tab Hiển thị trong trang cha
import { fmtPrice, getDecimals } from '../../utils/number';
import { unitsFor, factorOf, trimNum, convertDisplay, lineFromServer, emptyLine, lineToPayload } from '../../utils/recipeUnits'; // Spec định mức đơn vị quy đổi (2026-11-05)
import { useBranch } from '../../contexts/BranchContext'; // Gói 25: badge ẩn/hiện theo CN
import { useAuth } from '../../contexts/AuthContext'; // Gói 33: phân quyền bulk
import { useNavigate } from 'react-router-dom'; // Gói kênh bán Mục 4.2: chip ngữ cảnh bấm sang trang Thực đơn / Hiện-Ẩn CN

const BASE = import.meta.env.VITE_API_BASE || '/api';
const COLOR_PRESETS = ['#24305E', '#2F3E2E', '#00B14F', '#E8830C', '#C0392B', '#6C3FA3', '#D6336C', '#0EA5E9', '#78716C', '#1F2937'];

// Gói 8a (2026-10-05): Form mặt hàng đầy đủ kiểu Sapo — tabs:
// Thông tin | Giá theo kênh | Định mức NL | Nhóm tùy chọn | Thuế.
// Bấm vào dòng để sửa; nút Xóa chỉ nằm trong form sửa.
const TABS = [
    { id: 'info', label: 'Thông tin' },
    { id: 'prices', label: 'Giá theo kênh' },
    { id: 'bom', label: 'Định mức NL' },
    { id: 'groups', label: 'Nhóm tùy chọn' },
    { id: 'tax', label: 'Thuế' },
];

const initialFormState = {
    category_id: '',
    name: '',
    slug: '',
    base_price: '',
    description: '',
    color: '',
    image_url: '',
    tax_rate: '',
    is_active: true,
    sell_on_pos: true,
    sell_on_zalo: false,
    price_on_demand: false, // Gói 10c: giá nhập khi chọn món trên POS, ẩn trên Mini App
    option_group_ids: [],
    prices: [],   // [{price_list_id, price, is_active}]
    category_prices: [], // Spec kênh bán hàng: [{category: 'store'|'online'|'partner', price}] — giá chung phân loại
    recipes: [],  // [{material_id, display_qty, display_unit_name, orig_*, kind}] — spec định mức đơn vị quy đổi
    option_recipes: [], // Gói 8c: [{product_option_id, material_id, display_qty, display_unit_name, orig_*, kind}]
    shared_option_recipes: [], // Vá 2026-12-08: dòng CHUNG của tùy chọn (chỉ xem, không gửi khi lưu)
};

// Gói 8c: cấu hình định mức theo món cho 1 nhóm per_product (VD: Size)
// Mỗi option: nguyên liệu tăng thêm (chỉ trong định mức cơ bản, sửa ở đây) +
// bao bì DÙNG CHUNG của tùy chọn (chỉ xem — sửa ở trang Nhóm tùy chọn).
// Vá 2026-12-08: bỏ hẳn khung sửa "bao bì theo món" (gốc bẫy trừ trùng).
const PerProductGroupConfig = ({ group, baseMaterials, materials, optionRecipes, sharedRecipes, onChange }) => {
    const linesFor = (optionId, kind) =>
        optionRecipes.filter((l) => String(l.product_option_id) === String(optionId) && (l.kind || 'ingredient') === kind);

    const sharedFor = (optionId) =>
        (sharedRecipes || []).filter((l) => String(l.product_option_id) === String(optionId) && (l.kind || 'ingredient') === 'packaging');
    const matName = (id) => materials.find((x) => String(x.id) === String(id))?.name || '(đã xóa)';

    const setLines = (optionId, kind, nl) => {
        const rest = optionRecipes.filter((l) => !(String(l.product_option_id) === String(optionId) && (l.kind || 'ingredient') === kind));
        onChange([...rest, ...nl.map((l) => ({ ...l, product_option_id: optionId, kind }))]);
    };

    const baseSet = new Set(baseMaterials.map(String));

    return (
        <div className="mt-4 p-4 rounded-lg border" style={{ borderColor: 'var(--m-line)', background: 'var(--m-bg-soft)' }}>
            <div className="text-sm font-bold mb-1" style={{ color: 'var(--m-ink)' }}>
                {group.name} <span className="m-badge" style={{ background: '#FEF3C7', color: '#92400E' }}>Theo món</span>
            </div>
            <p className="text-xs mb-3" style={{ color: 'var(--m-ink-faint)' }}>
                Định mức <b>tăng thêm</b> so với size nhỏ nhất. VD: Size M cà phê +40ml cà phê · Size M trà +70ml trà.
            </p>
            {(group.options || []).map((o) => (
                <div key={o.id} className="mb-3 p-3 rounded-lg" style={{ background: 'var(--m-surface)', border: '1px solid var(--m-line)' }}>
                    <div className="text-sm font-semibold mb-2" style={{ color: 'var(--m-ink)' }}>{o.name}</div>
                    <div className="text-xs font-semibold mb-1" style={{ color: 'var(--m-ink-soft)' }}>Nguyên liệu tăng thêm <span style={{color:'var(--m-ink-faint)'}}>(chỉ chọn trong định mức cơ bản)</span></div>
                    {baseMaterials.length === 0 ? (
                        <p className="text-xs mb-2" style={{ color: 'var(--m-danger)' }}>Chưa có nguyên liệu cơ bản — nhập ở tab "Định mức NL" trước.</p>
                    ) : (
                        <BomLines
                            lines={linesFor(o.id, 'ingredient')}
                            materials={materials}
                            materialFilter={(m) => baseSet.has(String(m.id))}
                            onChange={(nl) => setLines(o.id, 'ingredient', nl)}
                            addLabel="+ Thêm nguyên liệu"
                        />
                    )}
                    {/* Phán 2026-12-08: tùy chọn KHÔNG có dòng bao bì chung thì ẩn
                        hẳn khối này (kể cả dòng chữ báo trống) — chỉ hiện khi thật
                        có bao bì chung (VD các size), nhóm khác (Độ Ngọt...) gọn. */}
                    {sharedFor(o.id).length > 0 && (<>
                    <div className="text-xs font-semibold mt-3 mb-1" style={{ color: 'var(--m-ink-soft)' }}>Bao bì <span className="m-badge" style={{ background: '#E0E7FF', color: '#3730A3' }}>Dùng chung cho cả nhóm</span></div>
                    {sharedFor(o.id).map((l, i) => (
                        <div key={i} className="text-xs py-0.5" style={{ color: 'var(--m-ink-soft)' }}>
                            {matName(l.material_id)} × {l.display_qty} {l.display_unit_name || ''}
                        </div>
                    ))}
                    <p className="text-xs" style={{ color: 'var(--m-ink-faint)' }}>Chỉ xem — sửa bao bì chung tại trang Nhóm tùy chọn, nút Định mức của tùy chọn.</p>
                    </>)}
                </div>
            ))}
        </div>
    );
};
// Spec định mức đơn vị quy đổi (2026-11-05): mỗi dòng có ô chọn đơn vị cạnh ô
// số lượng; số lưu vẫn là cơ sở (server quy đổi), client chỉ gửi display_*.
const BomLines = ({ lines, materials, onChange, materialFilter, addLabel }) => {
    const setLine = (i, k, v) => onChange(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
    const matOf = (id) => materials.find((x) => String(x.id) === String(id));
    const matUnit = (id) => matOf(id)?.unit || '';
    const matName = (id) => matOf(id)?.name || '';
    const list = materialFilter ? materials.filter(materialFilter) : materials;
    // Đổi nguyên liệu = dòng mới: nhập lại số lượng theo đơn vị của NL mới.
    const onMaterialChange = (i, id) => {
        const m = matOf(id);
        onChange(lines.map((l, j) => j === i ? {
            ...l, material_id: id, display_qty: '',
            display_unit_name: m?.unit || '',
            orig_quantity: null, orig_display_unit_name: null, orig_display_factor: null,
        } : l));
    };
    // Đổi đơn vị trong lúc nhập: giữ nguyên lượng thật, chỉ đổi cách đọc.
    const onUnitChange = (i, unitName) => {
        const l = lines[i];
        const m = matOf(l.material_id);
        const from = factorOf(m, l.display_unit_name || m?.unit);
        const to = factorOf(m, unitName);
        onChange(lines.map((x, j) => j === i ? {
            ...x,
            display_qty: x.display_qty === '' ? '' : trimNum(convertDisplay(x.display_qty, from, to)),
            display_unit_name: unitName,
        } : x));
    };
    return (
        <>
            {lines.map((l, i) => {
                const m = matOf(l.material_id);
                const units = unitsFor(m);
                return (
                <div key={i} className="m-line-grid m-line-grid--190">
                    <select className="m-input" value={l.material_id} onChange={(e) => onMaterialChange(i, e.target.value)}>
                        <option value="">— Chọn —</option>
                        {list.map((mm) => <option key={mm.id} value={mm.id}>{mm.name} ({mm.unit})</option>)}
                    </select>
                    <div className="flex items-center gap-1.5">
                        <input type="number" min="0" step="any" className="m-input" placeholder="SL"
                            value={l.display_qty ?? ''} onChange={(e) => setLine(i, 'display_qty', e.target.value)} />
                        <select className="m-input shrink-0" style={{ width: 92 }} value={l.display_unit_name || m?.unit || ''}
                            disabled={!l.material_id} title="Đơn vị nhập"
                            onChange={(e) => onUnitChange(i, e.target.value)}>
                            {units.map((u) => <option key={u.name} value={u.name}>{u.name}</option>)}
                        </select>
                    </div>
                    <button type="button" className="m-btn m-btn-ghost m-btn-sm !px-0" onClick={() => onChange(lines.filter((_, j) => j !== i))}>✕</button>
                </div>
                );
            })}
            <button type="button" className="m-btn m-btn-ghost m-btn-sm mt-1" onClick={() => onChange([...lines, emptyLine()])}>
                {addLabel || '+ Thêm dòng'}
            </button>
            {lines.some((l) => l.material_id && l.display_qty) && (
                <div className="text-xs mt-2 space-y-1" style={{ color: 'var(--m-ink-soft)' }}>
                    {lines.filter((l) => l.material_id && l.display_qty).map((l, i) => (
                        <div key={i}>• {l.display_qty} {l.display_unit_name || matUnit(l.material_id)} {matName(l.material_id)}</div>
                    ))}
                </div>
            )}
        </>
    );
};

// Mục 4.1: chọn 3 trạng thái cho panel kênh bán hàng loạt
const TriState = ({ value, onChange }) => (
    <span className="inline-flex rounded-md overflow-hidden border" style={{ borderColor: 'var(--m-line)' }}>
        {[['on', 'Bật'], ['off', 'Tắt'], ['keep', 'Không đổi']].map(([v, label]) => (
            <button type="button" key={v} onClick={() => onChange(v)}
                className="px-2.5 py-1 text-[12.5px] font-medium"
                style={value === v
                    ? { background: 'var(--m-primary)', color: '#fff' }
                    : { background: '#fff', color: 'var(--m-ink-soft)' }}>
                {label}
            </button>
        ))}
    </span>
);

const Products = () => {
    const navigate = useNavigate();
    const branchCtx = useBranch();
    const ctxBranchId = (branchCtx && branchCtx.branchId) || '0'; // Gói 25
    const { can } = useAuth();
    const canBulk = can('products.list.bulk'); // Gói 33: CHỈ admin cấp cao nhất
    const [products, setProducts] = useState([]);
    const [loadErr, setLoadErr] = useState(false); // UX 2026-10-26 (🟠T1)
    const [categories, setCategories] = useState([]);
    const [priceLists, setPriceLists] = useState([]);
    const [optionGroups, setOptionGroups] = useState([]);
    const [materials, setMaterials] = useState([]);
    const [loading, setLoading] = useState(true);
    // MH-R2: tìm kiếm + lọc (UI-MAP quy tắc 5)
    const [search, setSearch] = useState('');
    // Demo tối ưu menu (Đại Vương chốt 2026-10-19): tab "Hiển thị theo chi nhánh" trong trang Mặt hàng
    const [pageTab, setPageTab] = useState('list');
    const [filterCat, setFilterCat] = useState('');
    // Tách món ngừng bán (2026-10-30, B-1): tab trạng thái là nguồn lọc chính —
    // 'active' (mặc định Đang bán) | 'inactive' (Ngừng bán) | 'all' (Tất cả)
    const [statusTab, setStatusTab] = useState('active');

    const [isModalOpen, setIsModalOpen] = useState(false);
    // Gói thiết lập kênh bán (2026-12-09): Mục 3 — xem trước "Món sẽ
    // hiện" theo form đang sửa (server tính bằng engine giá thật);
    // Mục 4.2 — ngữ cảnh thực đơn / CN ẩn của món đang sửa.
    const [preview, setPreview] = useState(null);
    const [ctxMenus, setCtxMenus] = useState([]);
    const [ctxHidden, setCtxHidden] = useState([]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [editingId, setEditingId] = useState(null);
    const [tab, setTab] = useState('info');
    const [costPrice, setCostPrice] = useState(null);
    const [formData, setFormData] = useState(initialFormState);
    // Audit UX 2026-10-21 (hạng 4): ảnh chụp form lúc mở modal — so sánh để biết có sửa chưa lưu
    const formSnapshotRef = useRef(null);
    // Audit UX 2026-10-21 (hạng 10): tạo nhanh nhóm tùy chọn ngay trong modal SP
    const [newGroup, setNewGroup] = useState({ name: '', type: 'single', is_required: false });
    const [creatingGroup, setCreatingGroup] = useState(false);
    const createGroupInline = async () => {
        const name = newGroup.name.trim();
        if (!name) return alert('Nhập tên nhóm tùy chọn.');
        setCreatingGroup(true);
        try {
            const res = await axios.post(`${BASE}/option-groups`, {
                name, type: newGroup.type, is_required: newGroup.is_required,
            });
            const g = res.data?.data;
            if (g?.id) {
                setOptionGroups((prev) => [...prev, g]);
                setFormData((p) => ({ ...p, option_group_ids: [...p.option_group_ids, g.id] }));
            }
            setNewGroup({ name: '', type: 'single', is_required: false });
        } catch (e) {
            alert('Tạo nhóm thất bại: ' + (e.response?.data?.message || 'vui lòng thử lại'));
        } finally {
            setCreatingGroup(false);
        }
    };
    useEffect(() => {
        if (isModalOpen) formSnapshotRef.current = JSON.stringify(formData);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isModalOpen]);

    // Mục 3: nạp xem trước "Món sẽ hiện" mỗi khi giá trị trong form đổi
    // (chưa lưu) — server tính bằng engine giá thật, debounce 400ms.
    useEffect(() => {
        if (!isModalOpen) return undefined;
        const t = setTimeout(async () => {
            try {
                const res = await axios.post(`${BASE}/products/visibility-preview`, {
                    product_id: editingId || null,
                    base_price: Number(formData.base_price) || 0,
                    price_on_demand: !!formData.price_on_demand,
                    is_active: !!formData.is_active,
                    sell_on_pos: !!formData.sell_on_pos,
                    sell_on_zalo: !!formData.sell_on_zalo,
                    prices: formData.prices.map((x) => ({
                        price_list_id: x.price_list_id,
                        price: x.price === '' || x.price === null ? null : Number(x.price),
                        is_active: !!x.is_active,
                    })),
                    category_prices: (formData.category_prices || [])
                        .filter((x) => x.category && x.price !== '' && Number(x.price) > 0)
                        .map((x) => ({ category: x.category, price: Number(x.price) })),
                });
                setPreview(res.data?.data || null);
            } catch (e) { /* xem trước lỗi thì bỏ qua — không chặn việc lưu */ }
        }, 400);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isModalOpen, editingId, formData.base_price, formData.price_on_demand, formData.is_active, formData.sell_on_pos, formData.sell_on_zalo, formData.prices, formData.category_prices]);

    // Gói 33: chọn + thao tác hàng loạt
    const [selected, setSelected] = useState({});
    const [bulkMenuOpen, setBulkMenuOpen] = useState(false);
    const [bulkModal, setBulkModal] = useState(null); // 'category' | 'channels'
    const [bulkCatId, setBulkCatId] = useState('');
    const [bulkChannels, setBulkChannels] = useState({});
    const headerCbRef = useRef(null);
    // Gói 33: màn chỉnh sửa nhanh
    const [bulkEdit, setBulkEdit] = useState(false);
    const [bulkFields, setBulkFields] = useState(['base_price', 'price_grabfood', 'price_shopeefood', 'unit', 'print_label']);
    const [bulkRows, setBulkRows] = useState({});
    const [addFieldOpen, setAddFieldOpen] = useState(false);
    const [bulkSaving, setBulkSaving] = useState(false);

    const selectedIds = Object.keys(selected).filter((k) => selected[k]).map(Number);
    const toggleSelect = (id) => setSelected((s) => ({ ...s, [id]: !s[id] }));
    useEffect(() => {
        if (headerCbRef.current) {
            headerCbRef.current.indeterminate = selectedIds.length > 0 && selectedIds.length < products.length;
        }
    });

    // Giá kênh hiện tại của món (từ relation prices.price_list)
    const priceOf = (p, code) => {
        const row = (p.prices || []).find((x) => x.price_list?.code === code);
        return row ? row.price : '';
    };

    // Định nghĩa field cho màn chỉnh sửa nhanh (kênh động theo priceLists)
    const allBulkFields = () => ([
        { key: 'base_price', label: 'Giá bán tại quán', type: 'number' },
        ...priceLists.map((pl) => ({ key: 'price_' + pl.code, label: 'Giá bán ' + pl.name, type: 'number' })),
        { key: 'unit', label: 'Đơn vị', type: 'text' },
        { key: 'print_label', label: 'In tem', type: 'checkbox' },
        { key: 'category_id', label: 'Danh mục', type: 'category' },
        { key: 'cost_price', label: 'Giá vốn', type: 'number' },
        { key: 'tax_rate', label: 'Thuế suất (%)', type: 'number' },
        { key: 'is_active', label: 'Đang bán', type: 'checkbox' },
    ]);
    const bulkFieldDef = (key) => allBulkFields().find((f) => f.key === key);

    useEffect(() => {
        fetchProducts();
        fetchCategories();
        fetchMeta();
    }, []);

    const fetchProducts = async () => {
        try {
            const response = await axios.get(`${BASE}/products`);
            setProducts(response.data); setLoadErr(false);
        } catch (error) {
            console.error("Lỗi khi tải danh sách mặt hàng:", error);
            setLoadErr(true); // UX 2026-10-26 (🟠T1)
        } finally {
            setLoading(false);
        }
    };

    const fetchCategories = async () => {
        try {
            const response = await axios.get(`${BASE}/categories`);
            setCategories(response.data);
        } catch (error) { console.error(error); }
    };

    const fetchMeta = async () => {
        try {
            const [pl, og, mt] = await Promise.all([
                axios.get(`${BASE}/price-lists`),
                axios.get(`${BASE}/option-groups`),
                axios.get(`${BASE}/materials`),
            ]);
            setPriceLists(Array.isArray(pl.data) ? pl.data : []);
            setOptionGroups(og.data?.data || []);
            const m = mt.data?.data || mt.data || [];
            setMaterials(Array.isArray(m) ? m : []);
        } catch (error) { console.error(error); }
    };

    const handleNameChange = (e) => {
        const name = e.target.value;
        const slug = name.toLowerCase()
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]/g, '-')
            .replace(/-+/g, '-').replace(/^-|-$/g, '');
        setFormData({ ...formData, name, slug });
    };

    const openAdd = () => {
        setFormData({
            ...initialFormState,
            prices: priceLists.filter((p) => p.is_active).map((p) => ({ price_list_id: p.id, price: '', is_active: true })),
        });
        setEditingId(null);
        setCostPrice(null);
        setCtxMenus([]);
        setCtxHidden([]);
        setPreview(null);
        setTab('info');
        setIsModalOpen(true);
    };

    // Bấm vào dòng -> mở sửa (Gói 8a)
    // Gói 9: tim yêu thích — bấm chuyển đỏ, đưa món vào "Dành cho bạn" trên Mini App
    const toggleFav = async (product) => {
        try {
            const res = await axios.patch(`${BASE}/products/${product.id}/favorite`);
            setProducts((ps) => ps.map((p) => p.id === product.id ? { ...p, is_favorite: res.data.is_favorite } : p));
        } catch (e) { alert('Không lưu được, thử lại.'); }
    };

    // ================= Gói 33: thao tác hàng loạt =================
    const runBulkAction = async (action, params) => {
        if (!selectedIds.length) return;
        try {
            const res = await axios.post(`${BASE}/products/bulk-action`, { ids: selectedIds, action, params });
            alert(`Đã cập nhật ${res.data?.updated ?? selectedIds.length} mặt hàng.`);
            setSelected({}); setBulkMenuOpen(false); setBulkModal(null);
            fetchProducts();
        } catch (e) { alert(e.response?.data?.message || 'Thao tác hàng loạt thất bại'); }
    };
    const confirmBulkDelete = () => {
        if (!window.confirm(`XÓA ${selectedIds.length} mặt hàng đã chọn?\n\nMón đã xóa không khôi phục được.`)) return;
        runBulkAction('delete', {});
    };
    // Mục 4.1: panel Bật/tắt kênh bán — mỗi kênh/cờ 3 trạng thái
    // (Bật · Tắt · Không đổi), mặc định Không đổi để không áp nhầm.
    const openChannelsModal = () => {
        const init = {};
        priceLists.forEach((pl) => { init[pl.code] = 'keep'; });
        setBulkChannels(init);
        setBulkFlags({ sell_on_pos: 'keep', sell_on_zalo: 'keep' });
        setBulkModal('channels');
        setBulkMenuOpen(false);
    };
    const [bulkFlags, setBulkFlags] = useState({ sell_on_pos: 'keep', sell_on_zalo: 'keep' });
    const applyChannelsPanel = () => {
        const channels = {};
        Object.entries(bulkChannels).forEach(([code, v]) => { if (v !== 'keep') channels[code] = v === 'on'; });
        const sell_flags = {};
        Object.entries(bulkFlags).forEach(([k, v]) => { if (v !== 'keep') sell_flags[k] = v === 'on'; });
        if (!Object.keys(channels).length && !Object.keys(sell_flags).length) {
            alert('Chưa chọn thay đổi nào — đặt ít nhất một kênh hoặc cờ sang Bật hoặc Tắt.');
            return;
        }
        const params = { channels };
        if (Object.keys(sell_flags).length) params.sell_flags = sell_flags;
        runBulkAction('set_channels', params);
    };
    const bulkChangeCount = () => Object.values(bulkChannels).filter((v) => v !== 'keep').length
        + Object.values(bulkFlags).filter((v) => v !== 'keep').length;
    // Màn chỉnh sửa nhanh: nạp giá trị hiện tại của các món đã chọn
    const openBulkEdit = () => {
        const rows = {};
        selectedIds.forEach((id) => {
            const p = products.find((x) => x.id === id);
            if (!p) return;
            const vals = {
                base_price: p.base_price ?? '', unit: p.unit ?? '', print_label: !!p.print_label,
                category_id: p.category_id ?? '', cost_price: p.cost_price ?? '',
                tax_rate: p.tax_rate ?? '', is_active: !!p.is_active,
            };
            priceLists.forEach((pl) => { vals['price_' + pl.code] = priceOf(p, pl.code); });
            rows[id] = vals;
        });
        setBulkRows(rows);
        // Field mặc định như demo (chỉ lấy kênh giá tồn tại thật)
        const codes = new Set(priceLists.map((pl) => pl.code));
        setBulkFields(['base_price', 'price_grabfood', 'price_shopeefood', 'unit', 'print_label']
            .filter((k) => !k.startsWith('price_') || codes.has(k.slice(6))));
        setBulkEdit(true);
    };
    const setBulkCell = (id, field, value) => {
        setBulkRows((r) => ({ ...r, [id]: { ...r[id], [field]: value } }));
    };
    const saveBulkEdit = async () => {
        const rows = selectedIds.map((id) => {
            const values = {};
            bulkFields.forEach((f) => {
                const v = bulkRows[id]?.[f];
                const def = bulkFieldDef(f);
                if (v === '' || v === undefined || v === null) return; // trống = giữ nguyên
                if (def?.type === 'number') values[f] = Number(v);
                else if (def?.type === 'checkbox') values[f] = !!v;
                else if (f === 'category_id') values[f] = v === '' ? null : v;
                else values[f] = v;
            });
            return { id, values };
        }).filter((r) => Object.keys(r.values).length > 0);
        if (!rows.length) return alert('Chưa sửa ô nào.');
        setBulkSaving(true);
        try {
            const res = await axios.post(`${BASE}/products/bulk-update`, { rows });
            alert(`Đã lưu ${res.data?.updated ?? rows.length} mặt hàng.`);
            setBulkEdit(false); setSelected({});
            fetchProducts();
        } catch (e) { alert(e.response?.data?.message || 'Lưu hàng loạt thất bại'); }
        finally { setBulkSaving(false); }
    };
    // Ô nhập cho từng loại field trong màn chỉnh sửa nhanh
    const bulkCellEditor = (id, f) => {
        const def = bulkFieldDef(f.key);
        const v = bulkRows[id]?.[f.key];
        if (!def) return null;
        if (def.type === 'checkbox') {
            return <input type="checkbox" checked={!!v} onChange={(e) => setBulkCell(id, f.key, e.target.checked)} className="w-4 h-4 accent-[#24305E]" />;
        }
        if (def.type === 'category') {
            return (
                <select value={v ?? ''} onChange={(e) => setBulkCell(id, f.key, e.target.value)} className="m-input !py-1.5 min-w-[140px]">
                    <option value="">— Chưa phân loại —</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
            );
        }
        return (
            <input type={def.type === 'number' ? 'number' : 'text'} min="0"
                value={v ?? ''} onChange={(e) => setBulkCell(id, f.key, e.target.value)}
                className="m-input !py-1.5 min-w-[110px]" placeholder="—" />
        );
    };
    // ================= /Gói 33 =================
    const handleEdit = async (product) => {
        try {
            const r = await axios.get(`${BASE}/products/${product.id}`);
            const p = r.data;
            setFormData({
                category_id: p.category_id || '',
                name: p.name || '',
                slug: p.slug || '',
                // Gói 55: parse số để bỏ .00 thừa (VD "50000.00" → 50000)
                base_price: p.base_price != null && p.base_price !== '' ? Number(p.base_price) : '',
                description: p.description || '',
                color: p.color || '',
                image_url: p.image_url || '',
                tax_rate: p.tax_rate != null && p.tax_rate !== '' ? Number(p.tax_rate) : '',
                is_active: Boolean(p.is_active),
                sell_on_pos: Boolean(p.sell_on_pos),
                sell_on_zalo: Boolean(p.sell_on_zalo),
                price_on_demand: Boolean(p.price_on_demand), // Gói 10c
                option_group_ids: (p.option_group_ids || []).map(Number),
                prices: priceLists.map((pl) => {
                    const ex = (p.prices || []).find((x) => x.price_list_id === pl.id);
                    return { price_list_id: pl.id, price: ex ? ex.price : '', is_active: ex ? Boolean(ex.is_active) : false };
                }),
                // Spec kênh bán hàng: giá chung theo phân loại (backend trả category_prices)
                category_prices: (p.category_prices || [])
                    .filter((x) => x && x.category && Number(x.price) > 0)
                    .map((x) => ({ category: x.category, price: x.price })),
                recipes: (p.recipes || []).filter((x) => !x.product_option_id)
                    .map((x) => ({ ...lineFromServer(x, materials.find((m) => String(m.id) === String(x.material_id))), kind: x.kind || 'ingredient' })),
                // Gói 8c: định mức theo món
                option_recipes: (p.option_recipes || [])
                    .map((x) => ({ ...lineFromServer(x, materials.find((m) => String(m.id) === String(x.material_id))), product_option_id: x.product_option_id, kind: x.kind || 'ingredient' })),
                // Vá 2026-12-08: dòng chung của tùy chọn — trường riêng, chỉ xem
                shared_option_recipes: (p.shared_option_recipes || [])
                    .map((x) => ({ ...lineFromServer(x, materials.find((m) => String(m.id) === String(x.material_id))), product_option_id: x.product_option_id, kind: x.kind || 'ingredient' })),
            });
            setCostPrice(p.cost_price ?? null);
            setCtxMenus(p.menus || []);
            setCtxHidden(p.hidden_branches || []);
        } catch (e) {
            // fallback: dùng dữ liệu dòng
            setFormData({
                ...initialFormState,
                category_id: product.category_id || '',
                name: product.name, slug: product.slug, base_price: product.base_price,
                is_active: Boolean(product.is_active),
                sell_on_pos: Boolean(product.sell_on_pos),
                sell_on_zalo: Boolean(product.sell_on_zalo),
                price_on_demand: Boolean(product.price_on_demand), // Gói 10c
                prices: priceLists.map((pl) => ({ price_list_id: pl.id, price: '', is_active: false })),
            });
            setCostPrice(null);
        }
        setEditingId(product.id);
        setTab('info');
        setIsModalOpen(true);
    };

    // Xóa chỉ nằm trong form sửa (tránh bấm nhầm)
    const handleDelete = async () => {
        if (!editingId) return;
        if (!window.confirm(`Xóa mặt hàng "${formData.name}"? Không thể hoàn tác.`)) return;
        try {
            await axios.delete(`${BASE}/products/${editingId}`);
            handleCloseModal(true);
            fetchProducts();
        } catch (error) {
            alert("Lỗi khi xóa: " + (error.response?.data?.message || "Vui lòng thử lại"));
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        // Mục 3.2: còn kênh POS sẽ hiện 0đ → nhắc một lần trước khi lưu (không chặn cứng)
        const zeroCh = preview?.pos_zero_channels || [];
        if (zeroCh.length && !window.confirm(`Món sẽ hiện 0đ trên POS ở kênh: ${zeroCh.join(', ')}.\n\nVẫn lưu?`)) return;
        setIsSubmitting(true);
        try {
            const payload = {
                ...formData,
                category_id: formData.category_id || null,
                base_price: Number(formData.base_price) || 0,
                tax_rate: formData.tax_rate === '' ? null : Number(formData.tax_rate),
                color: formData.color || null,
                // Gói thiết lập kênh bán — Mục 1: gửi MỌI dòng kênh kèm
                // trạng thái công tắc thật (kể cả dòng tắt / giá rỗng) để
                // server ghi đúng is_active xuống DB; giá rỗng = giữ giá cũ.
                prices: formData.prices.map((x) => ({
                    price_list_id: x.price_list_id,
                    price: x.price === '' || x.price === null ? null : Number(x.price),
                    is_active: !!x.is_active,
                })),
                // Spec kênh bán hàng: giá chung theo phân loại
                category_prices: (formData.category_prices || [])
                    .filter((x) => x.category && x.price !== '' && Number(x.price) >= 0)
                    .map((x) => ({ category: x.category, price: Number(x.price) })),
                recipes: formData.recipes
                    .filter((x) => x.material_id && Number(x.display_qty) > 0)
                    .map((x) => ({ ...lineToPayload(x), material_id: Number(x.material_id), kind: x.kind || 'ingredient' })),
                // Gói 8c: định mức theo món
                option_recipes: (formData.option_recipes || [])
                    .filter((x) => x.product_option_id && x.material_id && Number(x.display_qty) > 0)
                    .map((x) => ({ ...lineToPayload(x), product_option_id: Number(x.product_option_id), material_id: Number(x.material_id), kind: x.kind || 'ingredient' })),
            };
            if (editingId) {
                await axios.put(`${BASE}/products/${editingId}`, payload);
            } else {
                await axios.post(`${BASE}/products`, payload);
            }
            handleCloseModal(true);
            fetchProducts();
        } catch (error) {
            alert("Có lỗi xảy ra: " + (error.response?.data?.message || "Vui lòng kiểm tra lại dữ liệu"));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCloseModal = (force = false) => {
        // Audit UX 2026-10-21 (hạng 4): có thay đổi chưa lưu → confirm trước khi đóng,
        // tránh bấm ra ngoài / bấm Hủy làm mất sạch dữ liệu 5 tab không hỏi lại.
        if (!force && formSnapshotRef.current !== null
            && formSnapshotRef.current !== JSON.stringify(formData)) {
            if (!window.confirm('Bạn có thay đổi chưa lưu trong form mặt hàng. Đóng sẽ mất các thay đổi này. Vẫn đóng?')) return;
        }
        setIsModalOpen(false);
        setFormData(initialFormState);
        setEditingId(null);
        setTab('info');
    };

    // ---- helpers cho tab giá ----
    const setPriceRow = (plId, patch) => {
        setFormData((p) => ({
            ...p,
            prices: p.prices.map((x) => x.price_list_id === plId ? { ...x, ...patch } : x),
        }));
    };

    // Spec kênh bán hàng: giá chung theo phân loại
    const CAT_ORDER = ['store', 'online', 'partner'];
    const CAT_LABELS = { store: 'Tại cửa hàng', online: 'Online', partner: 'Đối tác giao hàng' };
    const setCategoryPrice = (category, price) => {
        setFormData((p) => {
            const rows = (p.category_prices || []).filter((x) => x.category !== category);
            if (price !== '' && price != null) rows.push({ category, price });
            return { ...p, category_prices: rows };
        });
    };
    const getCategoryPrice = (category) => {
        const r = (formData.category_prices || []).find((x) => x.category === category);
        return r ? r.price : '';
    };
    // Giá hiệu lực xem trước của 1 kênh: giá kênh -> giá phân loại -> giá gốc (price_on_demand -> 0)
    const effectivePrice = (pl) => {
        const row = formData.prices.find((x) => x.price_list_id === pl.id);
        if (row && row.is_active && row.price !== '' && Number(row.price) > 0) {
            return { price: Number(row.price), source: 'kênh' };
        }
        const cp = getCategoryPrice(pl.category || 'partner');
        if (cp !== '' && Number(cp) > 0) {
            return { price: Number(cp), source: 'phân loại' };
        }
        if (formData.price_on_demand) {
            return { price: 0, source: 'nhập tay' };
        }
        return { price: Number(formData.base_price) || 0, source: 'gốc' };
    };
    const applyCategoryToGroup = (category) => {
        const cp = getCategoryPrice(category);
        if (cp === '' || !(Number(cp) > 0)) { alert('Nhập giá chung phân loại trước.'); return; }
        setFormData((p) => ({
            ...p,
            prices: p.prices.map((x) => {
                const pl = priceLists.find((l) => l.id === x.price_list_id);
                if (pl && (pl.category || 'partner') === category) {
                    return { ...x, price: cp, is_active: true };
                }
                return x;
            }),
        }));
    };

    // ---- helpers cho tab định mức ----
    const toggleGroup = (gid) => {
        setFormData((p) => ({
            ...p,
            option_group_ids: p.option_group_ids.includes(gid)
                ? p.option_group_ids.filter((x) => x !== gid)
                : [...p.option_group_ids, gid],
        }));
    };

    // ================= Gói 33: màn CHỈNH SỬA NHANH =================
    if (bulkEdit) {
        const defs = allBulkFields();
        const unusedFields = defs.filter((f) => !bulkFields.includes(f.key));
        const selProducts = selectedIds.map((id) => products.find((p) => p.id === id)).filter(Boolean);
        return (
            <AdminLayout>
                <div className="p-6 w-full">
                    <button onClick={() => setBulkEdit(false)} className="m-act hover:underline mb-2" style={{ color: 'var(--m-primary)' }}>
                        ‹ Quay lại danh sách mặt hàng
                    </button>
                    <h1 className="text-[22px] font-bold text-[var(--m-ink)]">Chỉnh sửa nhanh mặt hàng</h1>
                    <p className="text-sm mt-1 mb-4" style={{ color: 'var(--m-ink-soft)' }}>
                        Đang sửa <b>{selProducts.length}</b> món: {selProducts.slice(0, 3).map((p) => p.name).join(', ')}{selProducts.length > 3 ? '...' : ''}
                    </p>

                    <div className="m-card p-4 mb-4">
                        <div className="text-[13px] font-bold mb-2" style={{ color: 'var(--m-ink)' }}>Các thông tin chỉnh sửa</div>
                        <div className="flex flex-wrap gap-2 items-center">
                            {bulkFields.map((key) => {
                                const d = bulkFieldDef(key);
                                if (!d) return null;
                                return (
                                    <span key={key} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border"
                                        style={{ background: 'var(--m-bg-soft)', borderColor: 'var(--m-line)', color: 'var(--m-ink)' }}>
                                        {d.label}
                                        <button onClick={() => setBulkFields((fs) => fs.filter((x) => x !== key))}
                                            className="w-9 h-9 rounded-[2px] inline-flex items-center justify-center text-[11px] hover:bg-red-100 hover:text-red-600" title="Bỏ trường này">✕</button>
                                    </span>
                                );
                            })}
                            <div className="relative">
                                <button onClick={() => setAddFieldOpen((v) => !v)} className="m-btn m-btn-ghost m-btn-sm">+ Thêm trường chỉnh sửa ▾</button>
                                {addFieldOpen && (
                                    <>
                                        <div className="fixed inset-0 z-30" onClick={() => setAddFieldOpen(false)} />
                                        <div className="absolute left-0 top-full mt-1 z-40 bg-white rounded-lg shadow-xl border min-w-[220px] py-1" style={{ borderColor: 'var(--m-line)' }}>
                                            {unusedFields.length === 0 && <div className="px-3 py-2 text-[12.5px] text-gray-400">Đã dùng hết các trường</div>}
                                            {unusedFields.map((f) => (
                                                <button key={f.key} onClick={() => { setBulkFields((fs) => [...fs, f.key]); setAddFieldOpen(false); }}
                                                    className="w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50">{f.label}</button>
                                            ))}
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="m-card overflow-hidden mb-4">
                        <div className="overflow-x-auto">
                            <table className="m-table min-w-[900px]">
                                <thead>
                                    <tr>
                                        <th style={{ width: 44 }}>STT</th>
                                        <th>Tên món</th>
                                        {bulkFields.map((key) => {
                                            const d = bulkFieldDef(key);
                                            return <th key={key}>{d ? d.label : key}</th>;
                                        })}
                                    </tr>
                                </thead>
                                <tbody>
                                    {selProducts.map((p, i) => (
                                        <tr key={p.id}>
                                            <td className="text-gray-400">{i + 1}</td>
                                            <td className="font-medium whitespace-nowrap">{p.name}</td>
                                            {bulkFields.map((key) => (
                                                <td key={key} onClick={(e) => e.stopPropagation()}>
                                                    {bulkCellEditor(p.id, { key })}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="flex justify-end gap-2 sticky bottom-0 py-3" style={{ background: 'var(--m-bg)' }}>
                        <button onClick={() => { if (window.confirm('Bỏ các thay đổi chưa lưu?')) setBulkEdit(false); }} className="m-btn m-btn-ghost">Hủy</button>
                        <button onClick={saveBulkEdit} disabled={bulkSaving} className="m-btn m-btn-primary">
                            {bulkSaving ? 'Đang lưu...' : `Lưu thay đổi (${selProducts.length} món)`}
                        </button>
                    </div>
                </div>
            </AdminLayout>
        );
    }
    // ================= /Gói 33 =================

    // MH-R2: lọc theo tên + danh mục (client-side)
    // B-1 (2026-10-30): trạng thái lọc theo TAB trạng thái — tìm kiếm/danh mục
    // chỉ hoạt động trong tab đang chọn; số đếm trên tab tính trên toàn bộ danh sách.
    const activeCount = products.filter((p) => p.is_active).length;
    const inactiveCount = products.length - activeCount;
    const filteredProducts = products.filter((p) => {
        if (search && !(p.name || '').toLowerCase().includes(search.toLowerCase())
            && !(p.sku || '').toLowerCase().includes(search.toLowerCase())) return false;
        if (filterCat && String(p.category_id) !== String(filterCat)) return false;
        if (statusTab === 'active' && !p.is_active) return false;
        if (statusTab === 'inactive' && p.is_active) return false;
        return true;
    });

    return (
        <AdminLayout>
            <div className="p-6 w-full">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
                <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                    <h1 className="text-[22px] font-bold text-[var(--m-ink)]">Mặt hàng</h1>
                    <p className="text-sm mt-1" style={{ color: 'var(--m-ink-soft)' }}>Bấm vào dòng để sửa · Quản lý giá theo kênh, định mức, nhóm tùy chọn</p>
                    {/* C7 (2026-10-21): nói rõ phạm vi tác động của dropdown CN ở trang này */}
                    <p className="text-[12.5px] mt-1" style={{ color: 'var(--m-ink-soft)' }}>
                        📍 Danh mục mặt hàng <b>dùng chung toàn chuỗi</b> nên danh sách này <b>không lọc theo chi nhánh</b>.
                        Dropdown chi nhánh ở thanh bên chỉ ảnh hưởng nhãn <b>ẩn/hiện món theo từng chi nhánh</b>
                        {ctxBranchId !== '0' ? ' (badge "Đang ẩn ở CN này" trên tên món)' : ' (badge "Đang ẩn ở: …" trên tên món)'} — chỉnh ở tab "Hiển thị theo chi nhánh".
                    </p>
                </div>
                <button onClick={openAdd} className="m-btn m-btn-primary">+ Thêm mặt hàng</button>
            </div>
            {/* Phương án A (2026-10-31): chế độ xem = segmented control (chỉ trình bày, logic tab giữ nguyên) */}
            <div className="m-seg mb-4" role="tablist">
                <button onClick={() => setPageTab('list')} className={pageTab === 'list' ? 'on' : ''}>Danh sách</button>
                <button onClick={() => setPageTab('visibility')} className={pageTab === 'visibility' ? 'on' : ''}>Hiển thị theo chi nhánh</button>
            </div>
            {pageTab === 'visibility' && (
                <VisibilityMatrix
                    title="Quản lý hiển thị mặt hàng"
                    desc="Gạt tắt để ẩn món ở chi nhánh tương ứng (POS + Zalo Mini App). Mặc định tất cả đều bật."
                    matrixUrl="/visibility/products"
                    toggleUrl="/visibility/products/toggle"
                    syncUrl="/visibility/products/sync"
                    rowsKey="products"
                    rowKey="product_id"
                    syncIdsKey="product_ids"
                    embedded
                />
            )}
            {pageTab === 'list' && (<>

            {/* B-1 (2026-10-30): tab trạng thái — mặc định Đang bán; số đếm luôn hiện để không quên kho món cũ.
                Phương án A (2026-10-31): trình bày lại thành hàng chip lọc có nhãn "Trạng thái:" — logic lọc giữ nguyên */}
            <div className="m-filterrow">
                <span className="m-filter-label">Trạng thái:</span>
                <button onClick={() => setStatusTab('active')} className={`m-fchip ${statusTab === 'active' ? 'on' : ''}`}><span className="dot g"></span>Đang bán <span className="cnt">{activeCount}</span></button>
                <button onClick={() => setStatusTab('inactive')} className={`m-fchip ${statusTab === 'inactive' ? 'on' : ''}`}><span className="dot gr"></span>Ngừng bán <span className="cnt">{inactiveCount}</span></button>
                <button onClick={() => setStatusTab('all')} className={`m-fchip ${statusTab === 'all' ? 'on' : ''}`}><span className="dot n"></span>Tất cả <span className="cnt">{products.length}</span></button>
            </div>

            {/* MH-R2: thanh tìm kiếm + lọc */}
            <div className="m-card p-3 mb-3 flex flex-wrap items-center gap-2">
                <SearchInput
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onSearch={(v) => setSearch(v)}
                    placeholder="Tìm theo tên hoặc SKU..."
                    className="m-input"
                    style={{ minWidth: 200, flex: '1 1 200px' }}
                    wrapperStyle={{ flex: '1 1 200px', minWidth: 200 }}
                />
                <select value={filterCat} onChange={(e) => setFilterCat(e.target.value)} className="m-input" style={{ maxWidth: 180 }}>
                    <option value="">Tất cả danh mục</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                {(search || filterCat) && (
                    <span className="text-[12.5px]" style={{ color: 'var(--m-ink-soft)' }}>
                        {filteredProducts.length}/{statusTab === 'active' ? activeCount : statusTab === 'inactive' ? inactiveCount : products.length} món trong tab này
                    </span>
                )}
            </div>

            {/* Gói 33: thanh thao tác hàng loạt — CHỈ admin cấp cao nhất */}
            {canBulk && selectedIds.length > 0 && (
                <div className="m-card p-3 mb-3 flex flex-wrap items-center gap-3" style={{ background: 'var(--m-accent-soft)', borderColor: '#d5ddf2' }}>
                    <span className="text-[13.5px] font-bold" style={{ color: 'var(--m-primary)' }}>
                        ✓ Đã chọn {selectedIds.length} mặt hàng
                    </span>
                    <div className="relative">
                        <button onClick={() => setBulkMenuOpen((v) => !v)} className="m-btn m-btn-primary m-btn-sm">
                            Chọn thao tác ▾
                        </button>
                        {bulkMenuOpen && (
                            <>
                                <div className="fixed inset-0 z-30" onClick={() => setBulkMenuOpen(false)} />
                                <div className="absolute left-0 top-full mt-1 z-40 bg-white rounded-lg shadow-xl border min-w-[230px] py-1" style={{ borderColor: 'var(--m-line)' }}>
                                    <button onClick={() => { setBulkCatId(''); setBulkModal('category'); setBulkMenuOpen(false); }}
                                        className="w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50">Đổi danh mục</button>
                                    <button onClick={() => { openChannelsModal(); }}
                                        className="w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50">Bật/tắt kênh bán hàng</button>
                                    <button onClick={() => runBulkAction('set_visibility', { visible: true })}
                                        className="w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50">Hiện mặt hàng</button>
                                    <button onClick={() => runBulkAction('set_visibility', { visible: false })}
                                        className="w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50">Ẩn mặt hàng</button>
                                    <button onClick={confirmBulkDelete}
                                        className="w-full text-left px-3 py-2 text-[13px] text-red-600 hover:bg-red-50">Xóa mặt hàng</button>
                                </div>
                            </>
                        )}
                    </div>
                    {/* Mục 4.1: nút RIÊNG Bật/tắt kênh bán, tách khỏi cụm thao tác chung */}
                    <button onClick={openChannelsModal} className="m-btn m-btn-sm" style={{ border: '1px solid var(--m-primary)', color: 'var(--m-primary)', background: '#fff' }}>
                        Bật/tắt kênh bán
                    </button>
                    {/* B-1 (2026-10-30): ở tab Ngừng bán có thao tác Bán lại hàng loạt (dùng lại bulk set_visibility sẵn có) */}
                    {statusTab === 'inactive' && (
                        <button onClick={() => runBulkAction('set_visibility', { visible: true })} className="m-btn m-btn-primary m-btn-sm">
                            Bán lại {selectedIds.length} món đã chọn
                        </button>
                    )}
                    <button onClick={openBulkEdit} className="m-btn m-btn-sm text-white font-semibold" style={{ background: 'var(--m-stamp)' }}>
                        Chỉnh sửa nhanh
                    </button>
                    <button onClick={() => setSelected({})} className="text-[12.5px] underline" style={{ color: 'var(--m-ink-soft)' }}>
                        Bỏ chọn
                    </button>
                </div>
            )}

            {/* MH-R2: bọc overflow-x-auto + min-w để cuộn ngang trên mobile (UI-MAP quy tắc 5) */}
            <div className="m-card overflow-hidden">
                <div className="overflow-x-auto">
                <table className="m-table min-w-[900px]">
                    <thead>
                        <tr>
                            {canBulk && (
                                <th style={{ width: 40 }}>
                                    <label className="inline-flex items-center justify-center min-w-[38px] min-h-[38px] cursor-pointer -m-1"><input ref={headerCbRef} type="checkbox" className="w-4 h-4 accent-[#24305E] align-middle"
                                        checked={products.length > 0 && selectedIds.length === products.length}
                                        onChange={(e) => {
                                            const next = {};
                                            if (e.target.checked) products.forEach((p) => { next[p.id] = true; });
                                            setSelected(next);
                                        }} /></label>
                                </th>
                            )}
                            <th style={{ width: 56 }}></th>
                            <th>Tên mặt hàng</th>
                            <th>Danh mục</th>
                            <th>Giá bán</th>
                            <th title="Món yêu thích — hiện ở mục Dành cho bạn trên Mini App">♥</th>
                            <th>Trạng thái</th>
                            <th>Kênh bán</th>
                            <th className="text-right">Thao tác</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading ? (
                            <tr><td colSpan={canBulk ? 9 : 8} className="p-8 text-center" style={{ color: 'var(--m-ink-faint)' }}>Đang tải dữ liệu...</td></tr>
                        ) : filteredProducts.length === 0 ? (
                            <tr><td colSpan={canBulk ? 9 : 8} className="p-8 text-center" style={{ color: 'var(--m-ink-faint)' }}>
                                {loadErr ? (<span style={{ color: 'var(--m-danger)' }}>⚠ Không tải được danh sách mặt hàng. <button onClick={fetchProducts} className="m-btn m-btn-ghost m-btn-sm" style={{ marginLeft: 8 }}>Thử lại</button></span>) : (products.length === 0 ? 'Chưa có mặt hàng nào.' : 'Không tìm thấy mặt hàng phù hợp.')}
                            </td></tr>
                        ) : (
                            filteredProducts.map(product => (
                                <tr key={product.id} onClick={() => handleEdit(product)} className="cursor-pointer">
                                    {canBulk && (
                                        <td onClick={(e) => e.stopPropagation()}>
                                            <label className="inline-flex items-center justify-center min-w-[38px] min-h-[38px] cursor-pointer -m-1"><input type="checkbox" className="w-4 h-4 accent-[#24305E] align-middle"
                                                checked={!!selected[product.id]}
                                                onChange={() => toggleSelect(product.id)} /></label>
                                        </td>
                                    )}
                                    <td onClick={(e) => e.stopPropagation()}>
                                        {product.image_url ? (
                                            <img src={product.image_url} alt={product.name}
                                                className="w-11 h-11 rounded-lg object-cover border"
                                                style={{ borderColor: 'var(--m-line)' }}
                                                onError={(e) => { e.target.style.display = 'none'; }} />
                                        ) : product.color ? (
                                            <div className="w-11 h-11 rounded-lg flex items-center justify-center text-lg text-white font-bold" style={{ background: product.color }}>
                                                {product.name.charAt(0)}
                                            </div>
                                        ) : (
                                            <div className="w-11 h-11 rounded-lg flex items-center justify-center text-lg"
                                                style={{ background: 'var(--m-bg)', color: 'var(--m-ink-faint)' }}>☕</div>
                                        )}
                                    </td>
                                    <td className="font-medium">
                                        {product.name}
                                        {/* Gói 25: badge ẩn/hiện theo CN — chế độ Tất cả: liệt kê CN; CN cụ thể: báo nếu ẩn ở CN này */}
                                        {(() => {
                                            const hb = product.hidden_branches || [];
                                            if (!hb.length) return null;
                                            if (ctxBranchId === '0') {
                                                return (
                                                    <span className="m-badge m-badge-red block mt-1" style={{ whiteSpace: 'normal' }}>
                                                        Đang ẩn ở: {hb.map((h) => h.name).join(', ')}
                                                    </span>
                                                );
                                            }
                                            const me = hb.find((h) => String(h.id) === String(ctxBranchId));
                                            return me ? (
                                                <span className="m-badge m-badge-red block mt-1">Đang ẩn ở CN này</span>
                                            ) : null;
                                        })()}
                                    </td>
                                    <td style={{ color: 'var(--m-ink-soft)' }}>{product.category?.name || 'Chưa phân loại'}</td>
                                    <td className="font-semibold m-num">{fmtPrice(product.base_price)} ₫</td>
                                    <td onClick={(e) => e.stopPropagation()} title={product.is_favorite ? 'Bỏ yêu thích' : 'Đánh dấu yêu thích'}>
                                        <button onClick={() => toggleFav(product)}
                                            style={{ fontSize: 20, color: product.is_favorite ? '#e11d48' : '#d1d5db', cursor: 'pointer', background: 'none', border: 'none', padding: 4 }}>
                                            {product.is_favorite ? '♥' : '♡'}
                                        </button>
                                    </td>
                                    <td>
                                        <span className={`m-badge ${product.is_active ? 'm-badge-green' : 'm-badge-red'}`}>
                                            {product.is_active ? 'Đang bán' : 'Ngừng bán'}
                                        </span>
                                    </td>
                                    <td className="text-xs" style={{ color: 'var(--m-ink-soft)' }}>
                                        {product.sell_on_pos === 1 && <span className="block">POS</span>}
                                        {product.sell_on_zalo === 1 && <span className="block">Zalo</span>}
                                    </td>
                                    <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                        <button onClick={() => handleEdit(product)} className="m-act hover:underline" style={{ color: 'var(--m-primary)' }}>Sửa</button>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
                </div>
            </div>

            {isModalOpen && (
                <div className="m-modal-backdrop" onClick={() => handleCloseModal()}>
                    <div className="m-modal m-modal--flex !max-w-3xl" onClick={(e) => e.stopPropagation()}>
                        <div className="m-modal-head">{editingId ? (formData.name ? `Cập nhật mặt hàng — ${formData.name}` : 'Cập nhật mặt hàng') : 'Thêm mặt hàng mới'}</div>
                        {/* Tabs */}
                        <div className="flex gap-1 px-6 pt-3 border-b" style={{ borderColor: 'var(--m-line)' }}>
                            {TABS.map((t) => (
                                <button key={t.id} type="button" onClick={() => setTab(t.id)}
                                    className={`px-4 py-2 min-h-[40px] text-sm border-b-2 -mb-px transition-colors ${tab === t.id ? 'font-bold rounded-t-[2px]' : 'font-semibold'}`}
                                    style={tab === t.id
                                        ? { borderColor: '#F5A623', background: 'var(--m-primary)', color: '#fff' }
                                        : { borderColor: 'transparent', color: 'var(--m-ink-soft)' }}>
                                    {t.label}
                                </button>
                            ))}
                        </div>
                        {/* Vá cuộn modal (2026-12-08): form phải là flex-child co được của
                            .m-modal--flex và tự nó là flex-column — nếu không, .m-modal-body
                            không bị giới hạn chiều cao, modal overflow:hidden cắt mất phần
                            dưới (không cuộn tới được nút lưu ở tab nội dung dài). */}
                        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
                        <div className="m-modal-body min-h-[380px]">

                            {/* ===== TAB THÔNG TIN ===== */}
                            {tab === 'info' && (<>
                                <div className="grid grid-cols-2 gap-4">
                                    <div className="col-span-2">
                                        <label className="m-label">Tên mặt hàng *</label>
                                        <input type="text" required value={formData.name} onChange={handleNameChange} className="m-input" placeholder="VD: Cà phê sữa đá" />
                                    </div>
                                    <div>
                                        <label className="m-label">Danh mục</label>
                                        <select value={formData.category_id} onChange={(e) => setFormData({...formData, category_id: e.target.value})} className="m-select">
                                            <option value="">-- Chưa phân loại --</option>
                                            {categories.map(cat => <option key={cat.id} value={cat.id}>{cat.name}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="m-label">Giá bán cơ bản (VNĐ) *</label>
                                        <input type="number" required min="0" step={Math.pow(10, -getDecimals('price')) || 1} value={formData.base_price} onChange={(e) => setFormData({...formData, base_price: e.target.value})} className="m-input" />
                                        {/* Gói 10c */}
                                        <label className="flex items-start text-sm mt-2 cursor-pointer" style={{ color: 'var(--m-ink)' }}>
                                            <input type="checkbox" checked={!!formData.price_on_demand} onChange={(e) => setFormData({...formData, price_on_demand: e.target.checked})} className="w-4 h-4 mr-2 mt-0.5 accent-[#24305E]" />
                                            <span>Giá nhập khi chọn món <span className="text-xs" style={{color:'var(--m-ink-faint)'}}>— thu ngân bắt buộc nhập giá lúc bán, món ẩn trên Zalo Mini App (VD: Phí dịch vụ)</span></span>
                                        </label>
                                    </div>
                                    <div className="col-span-2">
                                        <label className="m-label">Mô tả</label>
                                        <textarea value={formData.description} onChange={(e) => setFormData({...formData, description: e.target.value})} className="m-input" rows={2} placeholder="Mô tả ngắn về món…" />
                                    </div>
                                    <div>
                                        <label className="m-label">Ảnh đại diện</label>
                                        <div className="flex gap-2 items-center">
                                            <input type="text" value={formData.image_url} onChange={(e) => setFormData({...formData, image_url: e.target.value})} className="m-input flex-1" placeholder="https://…" />
                                            <label className="m-btn m-btn-primary text-[13px] cursor-pointer whitespace-nowrap">
                                                📤 Tải ảnh
                                                <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
                                                    onChange={async (e) => {
                                                        const f = e.target.files?.[0];
                                                        if (!f) return;
                                                        if (f.size > 1024 * 1024) { alert('Ảnh tối đa 1MB'); return; }
                                                        const fd = new FormData();
                                                        fd.append('image', f);
                                                        try {
                                                            const r = await axios.post(BASE + '/uploads/product-image', fd, {
                                                                headers: { 'Content-Type': 'multipart/form-data' },
                                                            });
                                                            const url = r.data?.data?.url;
                                                            if (url) setFormData({ ...formData, image_url: url });
                                                            else alert('Upload thất bại');
                                                        } catch (err) { alert(err.response?.data?.message || 'Upload thất bại'); }
                                                        e.target.value = '';
                                                    }} />
                                            </label>
                                        </div>
                                        {formData.image_url && (
                                            <img src={formData.image_url} alt="" className="mt-2 w-20 h-20 object-cover rounded-lg border"
                                                onError={(e) => { e.target.style.display = 'none'; }} />
                                        )}
                                    </div>
                                </div>
                                <div className="space-y-3 mt-4">
                                    <label className="flex items-center text-sm" style={{ color: 'var(--m-ink)' }}>
                                        <input type="checkbox" checked={formData.is_active} onChange={(e) => setFormData({...formData, is_active: e.target.checked})} className="w-4 h-4 mr-2 accent-[#24305E]" />
                                        Kích hoạt bán
                                    </label>
                                    <label className="flex items-center text-sm" style={{ color: 'var(--m-ink)' }}>
                                        <input type="checkbox" checked={formData.sell_on_pos} onChange={(e) => setFormData({...formData, sell_on_pos: e.target.checked})} className="w-4 h-4 mr-2 accent-[#24305E]" />
                                        Hiển thị trên máy POS (Thu ngân)
                                    </label>
                                    <label className="flex items-center text-sm" style={{ color: 'var(--m-ink)' }}>
                                        <input type="checkbox" checked={formData.sell_on_zalo} onChange={(e) => setFormData({...formData, sell_on_zalo: e.target.checked})} className="w-4 h-4 mr-2 accent-[#24305E]" />
                                        Hiển thị trên Zalo Mini App
                                    </label>
                                </div>
                                {/* Mục 4.2: chip ngữ cảnh — thực đơn đang thuộc + CN đang ẩn */}
                                {editingId && (
                                    <div className="mt-4 space-y-2 text-sm">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span style={{ color: 'var(--m-ink-soft)' }}>Thực đơn đang thuộc:</span>
                                            {ctxMenus.length === 0
                                                ? <span className="m-badge" style={{ background: '#E5E7EB', color: '#374151' }}>Chưa thuộc thực đơn nào — chưa hiện ở POS/Mini App</span>
                                                : ctxMenus.map((m) => (
                                                    <button type="button" key={m.id} onClick={() => navigate('/admin/menus')}
                                                        className="m-badge" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-primary)', cursor: 'pointer', border: 'none' }}>
                                                        {m.name}{m.is_active ? '' : ' (đang tắt)'}
                                                    </button>
                                                ))}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span style={{ color: 'var(--m-ink-soft)' }}>Đang ẩn tại:</span>
                                            {ctxHidden.length === 0
                                                ? <span style={{ color: 'var(--m-ink)' }}>Không ẩn ở chi nhánh nào</span>
                                                : ctxHidden.map((b) => (
                                                    <button type="button" key={b.id} onClick={() => navigate('/admin/menus/visibility')}
                                                        className="m-badge" style={{ background: '#FEF3C7', color: '#92400E', cursor: 'pointer', border: 'none' }}>
                                                        {b.name}
                                                    </button>
                                                ))}
                                        </div>
                                    </div>
                                )}
                            </>)}

                            {/* ===== TAB GIÁ THEO KÊNH ===== */}
                            {tab === 'prices' && (<>
                                {/* Mục 3: khối "Món sẽ hiện" — tính bằng engine giá thật trên giá trị đang sửa */}
                                {preview && (
                                    <div className="mb-4 rounded-lg border" style={{ borderColor: 'var(--m-line)' }}>
                                        <div className="px-3 py-2 text-sm font-bold" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-primary)' }}>
                                            Món sẽ hiện — theo giá trị đang sửa (chưa lưu)
                                        </div>
                                        {preview.surfaces.map((s) => (
                                            <div key={s.key} className="flex items-center gap-3 px-3 py-1.5 border-b" style={{ flexWrap: 'wrap', borderColor: 'var(--m-line)' }}>
                                                <span className="text-[13px] font-medium" style={{ width: 190, flexShrink: 0, color: 'var(--m-ink)' }}>{s.label}</span>
                                                <span className="m-badge" style={s.visible
                                                    ? { background: '#DCFCE7', color: '#166534' }
                                                    : { background: '#FEE2E2', color: '#991B1B' }}>{s.visible ? 'Hiện' : 'Ẩn'}</span>
                                                {s.visible
                                                    ? <span className="text-[12.5px]" style={{ color: 'var(--m-ink-soft)' }}>{Number(s.price).toLocaleString('vi-VN')}đ <span style={{ color: 'var(--m-ink-faint)' }}>({s.source})</span></span>
                                                    : <span className="text-[12.5px]" style={{ color: '#991B1B' }}>{s.reason}</span>}
                                                {s.visible && Number(s.price) <= 0 && s.key !== 'miniapp' && !formData.price_on_demand && (
                                                    <span className="m-badge" style={{ background: '#FEF3C7', color: '#92400E' }}>⚠ Sẽ hiện 0đ trên POS kênh này</span>
                                                )}
                                                {s.note && <span className="text-[12px]" style={{ color: 'var(--m-ink-faint)' }}>{s.note}</span>}
                                            </div>
                                        ))}
                                        {preview.hidden_branches?.length > 0 && (
                                            <div className="px-3 py-1.5 text-[12.5px]" style={{ color: 'var(--m-ink-soft)' }}>
                                                Đang ẩn tại chi nhánh: <b>{preview.hidden_branches.join(', ')}</b> (các CN này không thấy món ở mọi bề mặt)
                                            </div>
                                        )}
                                    </div>
                                )}
                                <p className="text-xs mb-3" style={{ color: 'var(--m-ink-soft)' }}>
                                    Thứ tự áp giá: <b>giá kênh riêng</b> → <b>giá chung phân loại</b> → <b>giá gốc</b>.
                                    Kênh không tick = món ẩn trên kênh đó. Kênh để trống giá = dùng giá phân loại.
                                    Quản lý danh sách kênh tại <b>Kênh bán hàng</b>.
                                </p>
                                {priceLists.length === 0 && <div className="text-sm" style={{color:'var(--m-ink-faint)'}}>Chưa có kênh bán hàng nào.</div>}
                                {CAT_ORDER.map((cat) => {
                                    const group = priceLists.filter((pl) => (pl.category || 'partner') === cat);
                                    if (group.length === 0) return null;
                                    const catPrice = getCategoryPrice(cat);
                                    return (
                                        <div key={cat} className="mb-4 rounded-lg border" style={{ borderColor: 'var(--m-line)' }}>
                                            <div className="flex flex-wrap items-center gap-2 px-3 py-2" style={{ background: 'var(--m-accent-soft)' }}>
                                                <span className="text-sm font-bold" style={{ color: 'var(--m-primary)' }}>{CAT_LABELS[cat]}</span>
                                                <input type="number" min="0" placeholder="Giá chung phân loại (đ)"
                                                    value={catPrice} onChange={(e) => setCategoryPrice(cat, e.target.value)}
                                                    className="m-input" style={{ width: 190 }} />
                                                <button type="button" onClick={() => applyCategoryToGroup(cat)}
                                                    className="m-btn text-xs" title="Chép giá phân loại vào tất cả kênh trong nhóm">
                                                    Áp dụng cho cả nhóm
                                                </button>
                                            </div>
                                            {group.map((pl) => {
                                                const row = formData.prices.find((x) => x.price_list_id === pl.id) || { price: '', is_active: false };
                                                const eff = effectivePrice(pl);
                                                return (
                                                    <div key={pl.id} className="flex items-center gap-3 px-3 py-2 border-b" style={{ flexWrap: 'wrap', borderColor: 'var(--m-line)' }}>
                                                        <input type="checkbox" checked={!!row.is_active}
                                                            onChange={(e) => setPriceRow(pl.id, { is_active: e.target.checked })}
                                                            className="w-4 h-4 accent-[#24305E]" />
                                                        <span className="text-sm font-medium truncate" title={pl.name} style={{ width: 170, flexShrink: 0, color: row.is_active ? 'var(--m-ink)' : 'var(--m-ink-faint)' }}>{pl.name}</span>
                                                        <input type="number" min="0" step={Math.pow(10, -getDecimals('price')) || 1} placeholder="Giá riêng (đ) — trống = dùng giá nhóm" disabled={!row.is_active}
                                                            value={row.price} onChange={(e) => setPriceRow(pl.id, { price: e.target.value })}
                                                            className="m-input" style={{ flex: '1 1 150px', minWidth: 0, ...(!row.is_active ? { opacity: 0.4 } : {}) }} />
                                                        <span className="text-xs whitespace-nowrap" style={{ color: 'var(--m-ink-soft)' }} title="Giá hiệu lực">
                                                            {eff.price.toLocaleString('vi-VN')}đ <span style={{ color: 'var(--m-ink-faint)' }}>({eff.source})</span>
                                                        </span>
                                                        {/* Mục 3.2: chip cảnh báo 0đ tại dòng kênh sẽ hiện trên POS */}
                                                        {(() => {
                                                            const s = preview?.surfaces?.find((x) => x.key === `pos:${pl.code}`);
                                                            return s && s.visible && Number(s.price) <= 0 && !formData.price_on_demand
                                                                ? <span className="m-badge" style={{ background: '#FEF3C7', color: '#92400E' }}>⚠ Sẽ hiện 0đ trên POS kênh này</span>
                                                                : null;
                                                        })()}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    );
                                })}
                            </>)}

                            {/* ===== TAB ĐỊNH MỨC NL ===== */}
                            {tab === 'bom' && (<>
                                <div className="flex items-center justify-between mb-3">
                                    <p className="text-xs" style={{ color: 'var(--m-ink-soft)' }}>
                                        Định lượng <b>cơ bản</b> (size nhỏ nhất).
                                    </p>
                                    {costPrice !== null && (
                                        <span className="m-badge" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-primary)' }}>
                                            Giá vốn: {Number(costPrice).toLocaleString('vi-VN')} ₫
                                        </span>
                                    )}
                                </div>

                                <div className="text-xs font-bold uppercase tracking-wide mb-2" style={{color:'var(--m-ink)'}}>1. Nguyên liệu cơ bản</div>
                                <BomLines
                                    lines={formData.recipes.filter((l) => (l.kind || 'ingredient') === 'ingredient')}
                                    materials={materials}
                                    onChange={(nl) => setFormData((p) => ({
                                        ...p,
                                        recipes: [...nl.map((l) => ({ ...l, kind: 'ingredient' })), ...p.recipes.filter((l) => (l.kind || 'ingredient') !== 'ingredient')],
                                    }))}
                                />

                                <div className="text-xs font-bold uppercase tracking-wide mt-5 mb-2" style={{color:'var(--m-ink)'}}>2. Bao bì</div>
                                <p className="text-xs mb-2" style={{color:'var(--m-ink-faint)'}}>Bao bì dùng cho món khi bán không qua nhóm size (nếu có).</p>
                                <BomLines
                                    lines={formData.recipes.filter((l) => l.kind === 'packaging')}
                                    materials={materials}
                                    onChange={(nl) => setFormData((p) => ({
                                        ...p,
                                        recipes: [...p.recipes.filter((l) => (l.kind || 'ingredient') !== 'packaging'), ...nl.map((l) => ({ ...l, kind: 'packaging' }))],
                                    }))}
                                />
                            </>)}

                            {/* ===== TAB NHÓM TÙY CHỌN ===== */}
                            {tab === 'groups' && (<>
                                <p className="text-xs mb-3" style={{ color: 'var(--m-ink-soft)' }}>Chọn các nhóm tùy chọn áp dụng cho món này (Size, Topping…).</p>
                                <div className="grid grid-cols-2 gap-2">
                                    {optionGroups.map((g) => (
                                        <label key={g.id} className="flex items-center gap-3 p-3 rounded-lg border cursor-pointer"
                                            style={{ borderColor: formData.option_group_ids.includes(g.id) ? 'var(--m-primary)' : 'var(--m-line)', background: formData.option_group_ids.includes(g.id) ? 'var(--m-accent-soft)' : 'var(--m-surface)' }}>
                                            <input type="checkbox" checked={formData.option_group_ids.includes(g.id)}
                                                onChange={() => toggleGroup(g.id)} className="w-4 h-4 accent-[#24305E]" />
                                            <span>
                                                <span className="block text-sm font-semibold" style={{color:'var(--m-ink)'}}>
                                                    {g.name}{' '}
                                                    <span className="m-badge" style={g.quantity_mode === 'per_product'
                                                        ? { background: '#FEF3C7', color: '#92400E', fontSize: 10 }
                                                        : { background: 'var(--m-bg)', color: 'var(--m-ink-faint)', fontSize: 10 }}>
                                                        {g.quantity_mode === 'per_product' ? 'Theo món' : 'Cố định'}
                                                    </span>
                                                </span>
                                                <span className="block text-xs" style={{color:'var(--m-ink-faint)'}}>{g.options?.length || 0} tùy chọn</span>
                                            </span>
                                        </label>
                                    ))}
                                    {optionGroups.length === 0 && <div className="text-sm col-span-2" style={{color:'var(--m-ink-faint)'}}>Chưa có nhóm tùy chọn nào. Tạo nhanh ngay bên dưới.</div>}
                                </div>

                                {/* Audit UX 2026-10-21 (hạng 10): tạo nhóm ngay tại chỗ — khỏi hủy form, sang trang Nhóm rồi nhập lại từ đầu */}
                                <div className="mt-3 p-3 rounded-lg border border-dashed" style={{ borderColor: 'var(--m-line)' }}>
                                    <div className="text-xs font-bold uppercase tracking-wide mb-2" style={{ color: 'var(--m-ink)' }}>+ Tạo nhóm tùy chọn mới</div>
                                    <div className="flex flex-wrap gap-2 items-center">
                                        <input value={newGroup.name} onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })}
                                            placeholder="Tên nhóm (VD: Size, Topping...)" className="m-input" style={{ flex: '1 1 180px' }} />
                                        <select value={newGroup.type} onChange={(e) => setNewGroup({ ...newGroup, type: e.target.value })} className="m-select">
                                            <option value="single">Chọn 1</option>
                                            <option value="multiple">Chọn nhiều</option>
                                        </select>
                                        <label className="flex items-center gap-1.5 text-sm" style={{ color: 'var(--m-ink)' }}>
                                            <input type="checkbox" checked={newGroup.is_required}
                                                onChange={(e) => setNewGroup({ ...newGroup, is_required: e.target.checked })} className="w-4 h-4 accent-[#24305E]" />
                                            Bắt buộc
                                        </label>
                                        <button type="button" onClick={createGroupInline} disabled={creatingGroup} className="m-btn m-btn-primary">
                                            {creatingGroup ? 'Đang tạo...' : 'Tạo nhóm'}
                                        </button>
                                    </div>
                                    <p className="text-xs mt-2" style={{ color: 'var(--m-ink-faint)' }}>Nhóm mới được chọn ngay cho món này. Thêm từng tùy chọn con tại trang Nhóm tùy chọn sau.</p>
                                </div>

                                {/* Gói 8c: định mức theo món cho nhóm per_product đã tick */}
                                {optionGroups.filter((g) => g.quantity_mode === 'per_product' && formData.option_group_ids.includes(g.id)).map((g) => (
                                    <PerProductGroupConfig
                                        key={g.id}
                                        group={g}
                                        baseMaterials={formData.recipes.filter((l) => l.material_id && (l.kind || 'ingredient') === 'ingredient').map((l) => l.material_id)}
                                        materials={materials}
                                        optionRecipes={formData.option_recipes}
                                        sharedRecipes={formData.shared_option_recipes}
                                        onChange={(nr) => setFormData((p) => ({ ...p, option_recipes: nr }))}
                                    />
                                ))}
                            </>)}

                            {/* ===== TAB THUẾ ===== */}
                            {tab === 'tax' && (<>
                                <p className="text-xs mb-4" style={{ color: 'var(--m-ink-soft)' }}>
                                    Để trống = dùng thuế suất mặc định của hệ thống (cài tại Thiết lập).
                                    Chỉ nhập khi món này có thuế suất riêng.
                                </p>
                                <div className="max-w-xs">
                                    <label className="m-label">Thuế suất riêng của món (%)</label>
                                    <input type="number" min="0" max="100" step={Math.pow(10, -getDecimals('tax')) || 1} value={formData.tax_rate}
                                        onChange={(e) => setFormData({...formData, tax_rate: e.target.value})}
                                        className="m-input" placeholder="VD: 8 (để trống = mặc định)" />
                                </div>
                            </>)}
                        </div>
                        <div className="m-modal-foot !justify-between">
                            <div>
                                {editingId && (
                                    <button type="button" onClick={handleDelete} className="m-btn m-btn-sm" style={{ color: 'var(--m-danger)', border: '1px solid var(--m-danger)' }}>
                                        Xóa mặt hàng
                                    </button>
                                )}
                            </div>
                            <div className="flex gap-2">
                                <button type="button" onClick={() => handleCloseModal()} className="m-btn m-btn-ghost">Hủy</button>
                                <button type="submit" disabled={isSubmitting} className="m-btn m-btn-primary" style={isSubmitting ? { opacity: 0.5 } : {}}>
                                    {isSubmitting ? 'Đang lưu...' : 'Lưu mặt hàng'}
                                </button>
                            </div>
                        </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Gói 33: modal đổi danh mục hàng loạt */}
            {bulkModal === 'category' && (
                <div className="m-modal-backdrop" onClick={() => setBulkModal(null)}>
                    <div className="m-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="m-modal-head">Đổi danh mục — {selectedIds.length} mặt hàng</div>
                        <div className="m-modal-body">
                            <label className="m-label">Danh mục mới</label>
                            <select value={bulkCatId} onChange={(e) => setBulkCatId(e.target.value)} className="m-select">
                                <option value="">— Chưa phân loại —</option>
                                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                        </div>
                        <div className="m-modal-foot">
                            <button onClick={() => setBulkModal(null)} className="m-btn m-btn-ghost">Hủy</button>
                            <button onClick={() => runBulkAction('change_category', { category_id: bulkCatId === '' ? null : Number(bulkCatId) })}
                                className="m-btn m-btn-primary">Áp dụng</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Mục 4.1: panel Bật/tắt kênh bán — 3 trạng thái từng kênh/cờ + tóm tắt hệ quả */}
            {bulkModal === 'channels' && (
                <div className="m-modal-backdrop" onClick={() => setBulkModal(null)}>
                    <div className="m-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="m-modal-head">Bật/tắt kênh bán — {selectedIds.length} mặt hàng</div>
                        <div className="m-modal-body">
                            <p className="text-[12.5px] mb-3" style={{ color: 'var(--m-ink-soft)' }}>
                                Mỗi kênh chọn một trạng thái: <b>Bật</b> · <b>Tắt</b> · <b>Không đổi</b>. Áp dụng giống nhau cho tất cả món đã chọn.
                            </p>
                            <div className="space-y-2">
                                {priceLists.map((pl) => (
                                    <div key={pl.code} className="flex items-center gap-3 p-2.5 rounded-lg border" style={{ borderColor: 'var(--m-line)' }}>
                                        <span className="text-[13.5px] font-medium flex-1">{pl.name}</span>
                                        <TriState value={bulkChannels[pl.code] || 'keep'} onChange={(v) => setBulkChannels((s) => ({ ...s, [pl.code]: v }))} />
                                    </div>
                                ))}
                                <div className="flex items-center gap-3 p-2.5 rounded-lg border" style={{ borderColor: 'var(--m-line)', background: 'var(--m-accent-soft)' }}>
                                    <span className="text-[13.5px] font-medium flex-1">Hiển thị trên POS</span>
                                    <TriState value={bulkFlags.sell_on_pos} onChange={(v) => setBulkFlags((s) => ({ ...s, sell_on_pos: v }))} />
                                </div>
                                <div className="flex items-center gap-3 p-2.5 rounded-lg border" style={{ borderColor: 'var(--m-line)', background: 'var(--m-accent-soft)' }}>
                                    <span className="text-[13.5px] font-medium flex-1">Hiển thị trên Zalo Mini App</span>
                                    <TriState value={bulkFlags.sell_on_zalo} onChange={(v) => setBulkFlags((s) => ({ ...s, sell_on_zalo: v }))} />
                                </div>
                            </div>
                            <div className="mt-3 text-[13px]" style={{ color: 'var(--m-ink)' }}>
                                Áp cho <b>{selectedIds.length} món</b> · thay đổi <b>{bulkChangeCount()} kênh/cờ</b>
                            </div>
                            {Object.values(bulkChannels).includes('on') && (
                                <div className="mt-1 text-[12.5px]" style={{ color: '#92400E' }}>
                                    Lưu ý: kênh bật mới sẽ lấy giá gốc làm giá kênh cho món chưa có dòng giá kênh đó.
                                </div>
                            )}
                        </div>
                        <div className="m-modal-foot">
                            <button onClick={() => setBulkModal(null)} className="m-btn m-btn-ghost">Hủy</button>
                            <button onClick={applyChannelsPanel} className="m-btn m-btn-primary">Áp dụng</button>
                        </div>
                    </div>
                </div>
            )}
            </>)}
            </div>
        </AdminLayout>
    );
};

export default Products;
