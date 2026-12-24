import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import SearchInput from '../../components/SearchInput';
import AdminLayout from '../../components/layout/AdminLayout';
import { useBranch } from '../../contexts/BranchContext';
import { useAuth } from '../../contexts/AuthContext'; // Gói 33: phân quyền bulk
import { printBill, printLabels } from '../../utils/print';
import ImportExcelModal from './ImportExcelModal'; // Gói 23: import đơn từ Excel
import { fmtDateTime as fmtDateTimeShared } from '../../utils/format';
import { API } from '../../utils/api';
import { useSharedCategories, labelMap } from '../../utils/sharedCategories'; // Spec danh mục dùng chung
import { CANCEL_REASON_OPTIONS } from '../../utils/cancelReasons'; // N-2 (360 đợt 2): 6 mã nguyên nhân hủy/hoàn tác

// =====================================================================
// Gói 2 (2026-10-04): Trang Hóa đơn theo style Sapo.
// - Tabs trạng thái, tìm kiếm theo mã/tên KH, bảng hóa đơn, phân trang.
// - Bấm vào dòng -> xem chi tiết đơn. Nút "Xuất hóa đơn" -> tải CSV.
// =====================================================================

const TABS = [
    { key: 'all', label: 'Tất cả hóa đơn' },
    { key: 'paid', label: 'Đã thanh toán' },
    { key: 'pending_payment', label: 'Chờ thanh toán' },
    { key: 'cancelled', label: 'Đã hủy' },
];

// Spec danh mục dùng chung: fallback khi API lỗi/chưa migrate.
// (i) Bỏ nhãn 'card' lẻ — chỉ dùng debit_card/credit_card.
const PAYMENT_LABELS_FB = { cash: 'Tiền mặt', transfer: 'Chuyển khoản', debit_card: 'Thẻ ghi nợ', credit_card: 'Thẻ tín dụng', ewallet: 'Ví điện tử', other: 'Khác' };
// Gói 3: nhãn loại đơn hàng
const ORDER_TYPE_LABELS_FB = { takeaway: 'Mang đi', delivery: 'Giao hàng', dine_in: 'Tại bàn' };

const statusPill = (status) => {
    switch (status) {
        case 'completed':
            return <span className="px-2.5 py-1 rounded-[2px] text-[11.5px] font-medium bg-green-50 text-green-700 border border-green-200">Hoàn thành</span>;
        case 'cancelled':
            return <span className="px-2.5 py-1 rounded-[2px] text-[11.5px] font-medium bg-red-50 text-red-600 border border-red-200">Đã hủy</span>;
        case 'held':
            return <span className="px-2.5 py-1 rounded-[2px] text-[11.5px] font-medium bg-amber-50 text-amber-700 border border-amber-200">Đang lưu</span>;
        case 'processing':
            // Sổ #32: sau xác nhận tiền, backend đặt status='processing' (vào KDS
            // pha chế) — trước đây rơi vào default "Đang xử lý" nên nhãn không đổi.
            return <span className="px-2.5 py-1 rounded-[2px] text-[11.5px] font-medium bg-orange-50 text-orange-700 border border-orange-200">Đang pha chế</span>;
        default:
            return <span className="px-2.5 py-1 rounded-[2px] text-[11.5px] font-medium bg-blue-50 text-blue-700 border border-blue-200">Đang xử lý</span>;
    }
};

// Gói 36: dùng chung utils/format (giữ fallback '-'; CSV vẫn dd/mm/yyyy)
const fmtDateTime = (iso) => fmtDateTimeShared(iso) || '-';

const Orders = () => {
    // Spec danh mục dùng chung: nhãn đọc từ API, fallback cứng
    const PAYMENT_LABELS = labelMap(useSharedCategories('payment_types', []), PAYMENT_LABELS_FB);
    const ORDER_TYPE_LABELS = labelMap(useSharedCategories('order_types', []), ORDER_TYPE_LABELS_FB);
    // Gói 24: lọc theo chi nhánh từ BranchContext ('0' = tất cả)
    const branchCtx = useBranch();
    const branchId = (branchCtx && branchCtx.branchId) || '0';
    const [tab, setTab] = useState('all');
    const [search, setSearch] = useState('');
    const [searchInput, setSearchInput] = useState('');
    const [orders, setOrders] = useState([]);
    const [loadErr, setLoadErr] = useState(false); // UX 2026-10-26 (🟠T1)
    const [pagination, setPagination] = useState(null);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [selected, setSelected] = useState(null);
    // Sổ #23: trạng thái "đã lên cò" của nút xác nhận tiền — xác nhận 2 bước ngay
    // trên nút, thay hộp thoại confirm() của trình duyệt. Tự gỡ khi đổi đơn/sau 6s.
    const [confirmPayArmed, setConfirmPayArmed] = useState(false);
    const [showUndoPay, setShowUndoPay] = useState(false); // Hoàn tác xác nhận thanh toán (spec 2026-11-12)
    const [undoReason, setUndoReason] = useState('');
    const [undoReasonCode, setUndoReasonCode] = useState(''); // N-2 (360 đợt 2): mã nguyên nhân hoàn tác
    const [undoBusy, setUndoBusy] = useState(false);
    useEffect(() => { setConfirmPayArmed(false); }, [selected?.id]);
    useEffect(() => {
        if (!confirmPayArmed) return;
        const t = setTimeout(() => setConfirmPayArmed(false), 6000);
        return () => clearTimeout(t);
    }, [confirmPayArmed]);
    const [expandItems, setExpandItems] = useState(false); // Gói 49: xổ chi tiết món
    const [expandDisc, setExpandDisc] = useState(false); // Gói 49: xổ chi tiết giảm giá
    const [showImport, setShowImport] = useState(false); // Gói 23

    // Gói 60: lọc theo hãng giao / trạng thái giao / đơn failover
    const [deliveryProvider, setDeliveryProvider] = useState('');
    const [deliveryStatus, setDeliveryStatus] = useState('');
    const [deliveryFailover, setDeliveryFailover] = useState(false);

    const DELIVERY_STATUS_LABELS = {
        searching_driver: 'Đang tìm tài xế',
        driver_assigned: 'Đã có tài xế',
        picked_up: 'Đã lấy hàng',
        delivering: 'Đang giao',
        arrived: 'Tài xế đã đến nơi',
        delivered: 'Giao thành công',
        failed: 'Giao thất bại',
        cancelled: 'Đã hủy giao',
    };

    // Gói 3: tách/gộp đơn
    const [checked, setChecked] = useState({}); // {orderId: true}
    const [splitOrder, setSplitOrder] = useState(null); // đơn đang tách
    const [splitQty, setSplitQty] = useState({}); // {orderItemId: qty}

    // Gói 33: thao tác hàng loạt hóa đơn — CHỈ admin cấp cao nhất
    const { can } = useAuth();
    const canBulk = can('orders.bulk');
    const [showBulkCancel, setShowBulkCancel] = useState(false);
    const [bulkReason, setBulkReason] = useState('');
    const [bulkReasonOther, setBulkReasonOther] = useState(''); // Spec danh mục dùng chung: nhập tay khi chọn "Khác"

    const toggleCheck = (id) => {
        setChecked((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const checkedIds = Object.keys(checked).filter((k) => checked[k]).map(Number);
    const checkedOrders = orders.filter((o) => checkedIds.includes(o.id));

    // Gói 33: hủy hàng loạt (tái dùng logic cancel đơn lẻ: hoàn kho + hoàn/thu hồi điểm)
    // N-2 (360 đợt 2): lý do chọn từ danh mục chuẩn 6 mã; chọn "Khác" thì nhập tay.
    const handleBulkCancel = async () => {
        if (!bulkReason) return alert('Chọn lý do hủy.');
        if (bulkReason === 'other' && !bulkReasonOther.trim()) return alert('Nhập lý do hủy cụ thể.');
        try {
            const res = await axios.post(API + '/orders/bulk-action', {
                ids: checkedIds, action: 'cancel',
                reason_code: bulkReason,
                reason: bulkReasonOther.trim() || null,
            });
            alert(res.data?.message || 'Đã hủy hàng loạt.');
            setShowBulkCancel(false); setBulkReason(''); setBulkReasonOther(''); setChecked({});
            fetchOrders();
        } catch (err) { alert(err.response?.data?.message || 'Hủy hàng loạt thất bại'); }
    };

    // Gói 33: xóa vĩnh viễn hàng loạt (KHÔNG hoàn kho — chỉ dùng cho đơn nháp/test)
    const handleBulkDelete = async () => {
        if (!window.confirm(`XÓA VĨNH VIỄN ${checkedIds.length} hóa đơn đã chọn?\n\n- Đơn bị xóa khỏi hệ thống, KHÔNG khôi phục được.\n- KHÔNG hoàn kho, KHÔNG hoàn điểm.\n- Muốn hoàn kho/điểm thì dùng "Hủy hóa đơn".`)) return;
        try {
            const res = await axios.post(API + '/orders/bulk-action', {
                ids: checkedIds, action: 'delete',
            });
            alert(res.data?.message || 'Đã xóa hàng loạt.');
            setChecked({});
            fetchOrders();
        } catch (err) { alert(err.response?.data?.message || 'Xóa hàng loạt thất bại'); }
    };

    const handleMerge = async () => {
        if (checkedIds.length < 2) return alert('Chọn ít nhất 2 đơn để gộp.');
        const target = checkedOrders[0];
        if (!window.confirm(`Gộp ${checkedIds.length} đơn vào đơn ${target.code}? Các đơn còn lại sẽ bị hủy (không hoàn kho).`)) return;
        try {
            const res = await axios.post(API + '/orders/merge', {
                target_order_id: target.id,
                order_ids: checkedIds,
            });
            if (res.data?.success) {
                alert(res.data.message);
                setChecked({});
                fetchOrders();
            } else {
                alert(res.data?.message || 'Gộp đơn thất bại');
            }
        } catch (err) {
            alert(err.response?.data?.message || 'Gộp đơn thất bại');
        }
    };

    const openSplit = (order) => {
        const init = {};
        (order.items || []).forEach((it) => { init[it.id] = 0; });
        setSplitQty(init);
        setSplitOrder(order);
    };

    const handleSplit = async () => {
        const items = Object.entries(splitQty)
            .filter(([, q]) => Number(q) > 0)
            .map(([order_item_id, quantity]) => ({ order_item_id: Number(order_item_id), quantity: Number(quantity) }));
        if (items.length === 0) return alert('Chọn ít nhất 1 món để tách.');
        try {
            const res = await axios.post(`${API}/orders/${splitOrder.id}/split`, { items });
            if (res.data?.success) {
                alert(`${res.data.message}. Đơn mới: ${res.data.data.new_order.code}`);
                setSplitOrder(null);
                setSelected(null);
                fetchOrders();
            } else {
                alert(res.data?.message || 'Tách đơn thất bại');
            }
        } catch (err) {
            alert(err.response?.data?.message || 'Tách đơn thất bại');
        }
    };

    const fetchOrders = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({ tab, page, per_page: 15 });
            if (search) params.append('search', search);
            if (branchId !== '0') params.append('branch_id', branchId);
            // Gói 60: filter giao hàng
            if (deliveryProvider) params.append('delivery_provider', deliveryProvider);
            if (deliveryStatus) params.append('delivery_status', deliveryStatus);
            if (deliveryFailover) params.append('delivery_failover', '1');
            const res = await axios.get(`${API}/orders?${params}`);
            if (res.data?.success) {
                setOrders(res.data.data.data || []); setLoadErr(false);
                const { data: _d, ...pg } = res.data.data;
                setPagination(pg);
            }
        } catch (err) {
            console.error('Lỗi tải hóa đơn:', err);
            setLoadErr(true); // UX 2026-10-26 (🟠T1)
        } finally {
            setLoading(false);
        }
    }, [tab, page, search, branchId, deliveryProvider, deliveryStatus, deliveryFailover]);

    useEffect(() => { fetchOrders(); }, [fetchOrders]);

    const handleTab = (key) => { setTab(key); setPage(1); };
    const handleSearch = () => { setSearch(searchInput.trim()); setPage(1); };

    const exportCsv = () => {
        // UX 2026-10-26 (🟠9): header có dấu + trạng thái tiếng Việt (trước đây không dấu + mã thô)
        const header = ['Mã', 'Thời gian', 'Thu ngân', 'Khách hàng', 'Thanh toán', 'Tổng tiền', 'Trạng thái'];
        const STATUS_VI = { completed: 'Hoàn thành', pending: 'Chờ xử lý', confirmed: 'Đã xác nhận', processing: 'Đang pha chế', preparing: 'Đang làm', ready: 'Sẵn sàng', delivering: 'Đang giao', cancelled: 'Đã hủy', held: 'Đơn lưu' }; // Sổ #32: bổ sung processing (thiếu khóa này khiến CSV in nguyên chữ 'processing')
        const rows = orders.map((o) => [
            o.code,
            fmtDateTime(o.created_at),
            o.user?.name || '',
            o.customer_name || 'Khach le',
            PAYMENT_LABELS[o.payment_method] || o.payment_method,
            o.total_amount,
            STATUS_VI[o.status] || o.status,
        ]);
        const csv = [header, ...rows].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `hoa-don-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <AdminLayout>
            <div className="p-5">
                {/* Tiêu đề + nút xuất */}
                <div className="flex items-center justify-between">
                    <h1 className="text-xl font-semibold text-gray-800">Hóa đơn</h1>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setShowImport(true)}
                            className="flex items-center gap-1.5 text-[13px] font-medium text-[#24305E] border border-[#24305E] rounded px-3 py-2 hover:bg-blue-50"
                        >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                                <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                            </svg>
                            Import Excel
                        </button>
                        <button
                            onClick={exportCsv}
                            className="flex items-center gap-1.5 text-[13px] font-medium text-green-700 border border-green-600 rounded px-3 py-2 hover:bg-green-50"
                        >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                                <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                            </svg>
                            Xuất trang này (CSV)
                        </button>
                    </div>
                </div>

                <div className="mt-3 bg-white rounded shadow-sm">
                    {/* Tabs */}
                    <div className="flex items-center justify-between border-b border-gray-100 px-4">
                        <div className="flex gap-1 overflow-x-auto overflow-y-hidden">
                            {TABS.map((t) => (
                                <button
                                    key={t.key}
                                    onClick={() => handleTab(t.key)}
                                    className={`px-3 py-3 text-[13px] whitespace-nowrap border-b-2 -mb-px transition-colors ${
                                        tab === t.key
                                            ? 'border-[#F5A623] bg-[#24305E] text-white font-bold rounded-t-[2px]'
                                            : 'border-transparent text-gray-500 hover:text-gray-800'
                                    }`}
                                >
                                    {t.label}
                                </button>
                            ))}
                        </div>
                        {/* UX 2026-10-26 (🟡L4): gỡ nút "Tùy chỉnh hiển thị" — nút chết không onClick từ đầu, không có chức năng ẩn/hiện cột nào sau nó (tiền lệ gỡ nút chuông ở AdminLayout) */}
                    </div>

                    {/* Bộ lọc */}
                    <div className="flex gap-2.5 p-4 flex-wrap">
                        {/* Gói 60: lọc theo hãng giao / trạng thái giao (checklist #27) */}
                        <select
                            value={deliveryProvider}
                            onChange={(e) => { setDeliveryProvider(e.target.value); setPage(1); }}
                            className="text-[13px] border border-gray-300 rounded px-3 py-2 bg-white"
                        >
                            <option value="">Hãng giao: tất cả</option>
                            <option value="ahamove">AhaMove</option>
                            <option value="lalamove">Lalamove</option>
                        </select>
                        <select
                            value={deliveryStatus}
                            onChange={(e) => { setDeliveryStatus(e.target.value); setPage(1); }}
                            className="text-[13px] border border-gray-300 rounded px-3 py-2 bg-white"
                        >
                            <option value="">Trạng thái giao: tất cả</option>
                            {Object.entries(DELIVERY_STATUS_LABELS).map(([k, v]) => (
                                <option key={k} value={k}>{v}</option>
                            ))}
                        </select>
                        <label className="text-[13px] flex items-center gap-1.5 px-2 text-gray-600">
                            <input type="checkbox" checked={deliveryFailover}
                                onChange={(e) => { setDeliveryFailover(e.target.checked); setPage(1); }} />
                            Đã failover
                        </label>
                        <div className="flex-1 relative">
                            <SearchInput
                                value={searchInput}
                                onChange={(e) => setSearchInput(e.target.value)}
                                onSearch={() => handleSearch()}
                                placeholder="Tìm kiếm qua mã tham chiếu / tên đơn"
                                wrapperStyle={{ display: 'flex', width: '100%' }}
                                className="w-full text-[13px] border border-gray-300 rounded pl-3 pr-3 py-2 focus:outline-none focus:border-[#24305E]"
                            />
                        </div>
                        <button
                            onClick={handleSearch}
                            className="text-[13px] border border-gray-300 rounded px-4 py-2 text-gray-600 hover:bg-gray-50"
                        >
                            Tìm kiếm
                        </button>
                        {/* Gói 3: gộp đơn */}
                        {checkedIds.length >= 2 && (
                            <button
                                onClick={handleMerge}
                                className="text-[13px] bg-[#24305E] text-white rounded px-4 py-2 font-medium hover:bg-[#1B2547]"
                            >
                                Gộp {checkedIds.length} đơn
                            </button>
                        )}
                        {/* Gói 33: thao tác hàng loạt — CHỈ admin cấp cao nhất */}
                        {canBulk && checkedIds.length > 0 && (
                            <>
                                <span className="text-[13px] font-bold whitespace-nowrap" style={{ color: 'var(--m-primary)' }}>
                                    Đã chọn {checkedIds.length} hóa đơn
                                </span>
                                <button
                                    onClick={() => setShowBulkCancel(true)}
                                    className="text-[13px] rounded px-4 py-2 font-medium border"
                                    style={{ borderColor: 'var(--m-line)', color: 'var(--m-ink)' }}
                                >
                                    Hủy hóa đơn
                                </button>
                                <button
                                    onClick={handleBulkDelete}
                                    className="text-[13px] bg-[#C0392B] text-white rounded px-4 py-2 font-medium hover:bg-[#a93226]"
                                >
                                    Xóa hóa đơn
                                </button>
                            </>
                        )}
                    </div>

                    {/* Bảng */}
                    <div className="overflow-x-auto border-t border-gray-100">
                        <table className="w-full text-[13px] min-w-[1000px]">
                            <thead>
                                <tr className="text-left text-gray-500 border-b border-gray-100">
                                    <th className="px-4 py-3 w-10">
                                        <input
                                            type="checkbox"
                                            className="accent-[#24305E]"
                                            checked={orders.length > 0 && orders.every((o) => checked[o.id])}
                                            onChange={(e) => {
                                                const next = {};
                                                if (e.target.checked) orders.forEach((o) => { next[o.id] = true; });
                                                setChecked(next);
                                            }}
                                        />
                                    </th>
                                    <th className="px-3 py-3 font-medium">Thời gian thanh toán</th>
                                    <th className="px-3 py-3 font-medium">Mã tham chiếu</th>
                                    <th className="px-3 py-3 font-medium">Thu ngân</th>
                                    <th className="px-3 py-3 font-medium">Chi nhánh</th>
                                    <th className="px-3 py-3 font-medium">Thông tin KH</th>
                                    <th className="px-3 py-3 font-medium">Thanh toán</th>
                                    <th className="px-3 py-3 font-medium text-right">Tổng tiền</th>
                                    <th className="px-4 py-3 font-medium">Trạng thái</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loading ? (
                                    <tr><td colSpan={9} className="px-4 py-10 text-center text-gray-400">Đang tải...</td></tr>
                                ) : orders.length === 0 ? (
                                    <tr><td colSpan={9} className="px-4 py-10 text-center text-gray-400">{loadErr ? (<span style={{ color: 'var(--m-danger)' }}>⚠ Không tải được danh sách hóa đơn. <button onClick={fetchOrders} className="m-btn m-btn-ghost m-btn-sm" style={{ marginLeft: 8 }}>Thử lại</button></span>) : 'Chưa có hóa đơn nào.'}</td></tr>
                                ) : (
                                    orders.map((o) => (
                                        <tr
                                            key={o.id}
                                            onClick={() => { setSelected(o); setExpandItems(false); setExpandDisc(false); }}
                                            className="border-b border-gray-50 hover:bg-blue-50/40 cursor-pointer"
                                        >
                                            <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                                                <input
                                                    type="checkbox"
                                                    className="accent-[#24305E]"
                                                    checked={!!checked[o.id]}
                                                    onChange={() => toggleCheck(o.id)}
                                                />
                                            </td>
                                            <td className="px-3 py-3 text-gray-600 whitespace-nowrap">{fmtDateTime(o.created_at)}</td>
                                            <td className="px-3 py-3 text-[#24305E] font-medium">
                                                {o.code}
                                                {o.online_channel === 'zalo' && (
                                                    <span className="ml-1 px-1.5 py-0.5 bg-blue-100 text-blue-700 text-[10px] font-bold rounded">ZALO</span>
                                                )}
                                                {/* Spec QR 2026-10-21: cờ chờ tiền ở danh sách */}
                                                {o.customer_notified_at && ['pending', 'pending_payment', 'transfer_notified'].includes(o.payment_status) && o.status !== 'cancelled' && (
                                                    <span className="ml-1 px-1.5 py-0.5 bg-emerald-100 text-emerald-700 text-[10px] font-bold rounded">ĐÃ BÁO CK</span>
                                                )}
                                                {o.pay_overdue && (
                                                    <span className="ml-1 px-1.5 py-0.5 bg-red-100 text-red-700 text-[10px] font-bold rounded">CHỜ {o.waiting_minutes} PHÚT</span>
                                                )}
                                            </td>
                                            <td className="px-3 py-3">{o.user?.name || '-'}</td>
                                            <td className="px-3 py-3">{o.branch?.name || '-'}</td>
                                            <td className="px-3 py-3">{o.customer_name || 'Khách lẻ'}</td>
                                            <td className="px-3 py-3">
                                                {PAYMENT_LABELS[o.payment_method] || o.payment_method}
                                                {/* Gói Checkout SDK (2026-11-10): trạng thái phía SDK gần nhất của đơn (created/notified/processing/failed — đối soát kéo về), hiện cạnh trạng thái thanh toán */}
                                                {o.pay_sdk_status && (
                                                    <div style={{ marginTop: 2 }}>
                                                        <span className="px-1.5 py-0.5 bg-violet-100 text-violet-700 text-[10px] font-bold rounded">SDK: {o.pay_sdk_status}</span>
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-3 py-3 text-right font-bold whitespace-nowrap">
                                                {Number(o.total_amount).toLocaleString('vi-VN')} đ
                                            </td>
                                            <td className="px-4 py-3">{statusPill(o.status)}</td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Phân trang */}
                    {pagination && pagination.last_page > 1 && (
                        <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 text-[13px] text-gray-500">
                            <span>
                                Hiển thị {pagination.from}–{pagination.to} / {pagination.total} hóa đơn
                            </span>
                            <div className="flex gap-1.5">
                                <button
                                    disabled={page <= 1}
                                    onClick={() => setPage(page - 1)}
                                    className="px-3 py-1.5 border border-gray-300 rounded disabled:opacity-40 hover:bg-gray-50 min-h-[36px]"
                                >
                                    ‹ Trước
                                </button>
                                <span className="px-3 py-1.5 font-medium text-gray-800">
                                    {page} / {pagination.last_page}
                                </span>
                                <button
                                    disabled={page >= pagination.last_page}
                                    onClick={() => setPage(page + 1)}
                                    className="px-3 py-1.5 border border-gray-300 rounded disabled:opacity-40 hover:bg-gray-50 min-h-[36px]"
                                >
                                    Sau ›
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Gói 23: Modal import Excel */}
            {showImport && (
                <ImportExcelModal
                    onClose={() => setShowImport(false)}
                    onDone={() => { setShowImport(false); fetchOrders(); }}
                />
            )}

            {/* Modal chi tiết — Gói 48: bố cục theo mẫu GrabFood */}
            {selected && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setSelected(null)}>
                    <div className="bg-white rounded-lg w-full max-w-lg shadow-xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                        <div className="px-5 py-4 border-b border-gray-100 flex items-start justify-between gap-3">
                            <h3 className="font-bold text-[15px] text-gray-800">
                                #{selected.code} <span className="font-normal text-gray-500">· Doanh thu {Number(selected.total_amount).toLocaleString('vi-VN')}đ</span>
                            </h3>
                            <button onClick={() => setSelected(null)} className="w-10 h-10 shrink-0 rounded-[2px] bg-gray-100 text-gray-500 hover:bg-gray-200" title="Đóng">✕</button>
                        </div>
                        <div className="px-5 py-4 text-[13px]">
                            {/* Gói 60: thông tin giao hàng */}
                            {selected.delivery_provider && (
                                <div className="mb-3 p-3 rounded-lg bg-blue-50 border border-blue-200">
                                    <div className="font-bold text-gray-800 mb-1.5">
                                        {selected.delivery_provider === 'ahamove' ? 'AhaMove' : selected.delivery_provider === 'manual' ? 'Quán tự giao' : 'Lalamove'}
                                        {selected.delivery_failover_from && (
                                            <span className="ml-2 text-[11px] font-medium bg-amber-100 text-amber-700 border border-amber-300 rounded-[2px] px-2 py-0.5">
                                                Failover từ {selected.delivery_failover_from === 'ahamove' ? 'AhaMove' : 'Lalamove'}
                                            </span>
                                        )}
                                    </div>
                                    <div className="space-y-1 text-[12px] text-gray-600">
                                        <div className="flex justify-between"><span>Trạng thái</span><b>{DELIVERY_STATUS_LABELS[selected.delivery_status] || selected.delivery_status}</b></div>
                                        {selected.delivery_order_id && <div className="flex justify-between"><span>Mã hãng</span><span className="font-mono">{selected.delivery_order_id}</span></div>}
                                        {selected.delivery_driver_name && <div className="flex justify-between"><span>Tài xế</span><span>{selected.delivery_driver_name}{selected.delivery_driver_phone ? ` · ${selected.delivery_driver_phone}` : ''}</span></div>}
                                        {selected.delivery_tracking_url && <div><a href={selected.delivery_tracking_url} target="_blank" rel="noreferrer" className="text-blue-600 underline">📍 Theo dõi tài xế</a></div>}
                                        {/* Spec KDS book ship mục 5.5: địa chỉ + điểm ghim ĐÃ GỬI HÃNG — căn cứ đối soát khi khiếu nại giao sai điểm */}
                                        {selected.delivery_address && <div className="flex justify-between gap-3"><span>Địa chỉ đã gửi hãng</span><span className="text-right">{selected.delivery_address}</span></div>}
                                        {/* Gói geocode lai NDAMaps (2026-11-13 mục 3.3): chỉ nguồn ndamaps_forward mới hiện huy hiệu — điểm cứu cánh là điểm cần mắt người soi lại phí nhất (ca CN1 trong hồ sơ đo: bản ghi sai cùng tỉnh vẫn lọt kỷ luật lọc). */}
                                        {selected.dropoff_source === 'ndamaps_forward' && <div className="flex justify-between gap-3"><span className="inline-flex items-center rounded-[2px] bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-700">⚠ Điểm từ đường dự phòng — kiểm lại phí</span><span /></div>}
                                        {selected.delivery_dropoff_lat && <div className="flex justify-between"><span>Điểm ghim</span><span className="font-mono">{Number(selected.delivery_dropoff_lat).toFixed(5)}, {Number(selected.delivery_dropoff_lng).toFixed(5)}{selected.pin_corrected && <span className="ml-1 text-amber-600 font-bold">· Đã đính chính tại quán</span>}</span></div>}
                                        {selected.delivery_failure_reason && <div className="flex justify-between"><span>Lý do giao thất bại</span><span className="text-red-600 font-semibold">{selected.delivery_failure_reason}</span></div>}
                                    </div>
                                    {!selected.delivery_order_id && (
                                        <button
                                            onClick={async () => {
                                                if (!window.confirm('Thử tạo lại đơn hãng cho đơn này?')) return;
                                                try {
                                                    const res = await axios.post(`${API}/orders/${selected.id}/delivery/retry`);
                                                    alert(res.data?.success ? 'Đã tạo đơn hãng.' : (res.data?.error || 'Thất bại'));
                                                    fetchOrders(); setSelected(null);
                                                } catch (e) { alert(e.response?.data?.error || e.response?.data?.message || 'Thất bại'); }
                                            }}
                                            className="mt-2 text-[12px] bg-blue-600 text-white rounded px-3 py-1.5 font-medium min-h-[36px]"
                                        >
                                            Thử tạo lại đơn hãng
                                        </button>
                                    )}
                                </div>
                            )}
                            <div className="font-bold text-gray-800 mb-2">Thông tin thanh toán</div>
                            <div className="space-y-2 pb-3 border-b border-gray-100">
                                <div className="flex justify-between items-center cursor-pointer" onClick={() => setExpandItems(!expandItems)}>
                                    <span className="text-gray-600">Tiền mặt hàng, combo</span>
                                    {/* Lát 2a (2026-11-04): subtotal_amount của đơn online GỒM cả phí ship
                                        (cách lưu của luồng Mini App) → tiền hàng thật phải trừ phí ship,
                                        nếu không dòng này thành 65.000đ và cộng với dòng Phí ra gấp đôi. */}
                                    <span>{Number(selected.online_channel === 'zalo' ? Math.max(0, (selected.subtotal_amount || 0) - (selected.shipping_fee || 0)) : (selected.subtotal_amount || 0)).toLocaleString('vi-VN')}đ <span className="text-[10px] text-gray-400">{expandItems ? '▲' : '▼'}</span></span>
                                </div>
                                {expandItems && (
                                    <div className="bg-gray-50 rounded p-2 space-y-2">
                                        {(selected.items || []).map((it) => {
                                            // Lát 2a (2026-11-04): cột options có 2 dạng trong dữ liệu —
                                            // đơn online lưu MAP {id_tùy_chọn: tên} (OnlineOrderController),
                                            // đơn POS/import lưu LIST [{name, price}]. Cách vẽ cũ chỉ hiểu
                                            // LIST: gặp MAP thì tùy chọn biến mất, và khi món có thêm ghi
                                            // chú thì .map trên object làm trắng trang. Chuẩn hóa về 1
                                            // dạng trước khi vẽ (KDS vẫn đọc đúng nhờ Object.values).
                                            const optList = Array.isArray(it.options)
                                                ? it.options.map((op) => (typeof op === 'string' ? { name: op } : op))
                                                : (it.options && typeof it.options === 'object'
                                                    ? Object.values(it.options).map((name) => ({ name }))
                                                    : (typeof it.options === 'string' && it.options ? [{ name: it.options }] : []));
                                            return (
                                            <div key={it.id}>
                                                <div className="flex justify-between text-[12px]">
                                                    <span>{it.product_name || it.product?.name} (x{it.quantity})</span>
                                                    <span className="font-medium">{Number(it.price * it.quantity).toLocaleString('vi-VN')}đ</span>
                                                </div>
                                                {/* Gói 49b: hiện nhóm tùy chọn từ cột Tùy chọn (import) + option/note */}
                                                {(optList.length > 0 || it.option?.name || it.note) && (
                                                    <div className="text-[11px] text-gray-500 pl-2 space-y-0.5">
                                                        {optList.map((op, oi) => (
                                                            <div key={oi}>{op.name}{op.price > 0 ? ` (+${Number(op.price).toLocaleString('vi-VN')}đ)` : ''}</div>
                                                        ))}
                                                        {[it.option?.name, it.note].filter(Boolean).map((t, ti) => (
                                                            <div key={'t'+ti}>{t}</div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                            );
                                        })}
                                    </div>
                                )}
                                {Number(selected.discount_amount) > 0 && (() => {
                                    // Gói 49c: chỉ xổ khi có chi tiết để hiện
                                    const hasDiscDetail = selected.promotion_id || selected.voucher_code || Number(selected.points_redeemed) > 0;
                                    return (
                                    <>
                                        <div className={`flex justify-between items-center ${hasDiscDetail ? 'cursor-pointer' : ''}`} onClick={() => hasDiscDetail && setExpandDisc(!expandDisc)}>
                                            <span className="text-gray-600">Giảm giá</span>
                                            <span className="text-emerald-600">-{Number(selected.discount_amount).toLocaleString('vi-VN')}đ{hasDiscDetail && <span className="text-[10px]"> {expandDisc ? '▲' : '▼'}</span>}</span>
                                        </div>
                                        {hasDiscDetail && expandDisc && (
                                            <div className="bg-gray-50 rounded p-2 space-y-1 text-[12px]">
                                                {selected.promotion_id && <div className="flex justify-between"><span>Khuyến mại</span><span>-{Number(selected.promotion_discount || 0).toLocaleString('vi-VN')}đ</span></div>}
                                                {selected.voucher_code && <div className="flex justify-between"><span>Voucher {selected.voucher_code}</span><span>-{Number((selected.discount_amount || 0) - (selected.promotion_discount || 0)).toLocaleString('vi-VN')}đ</span></div>}
                                                {Number(selected.points_redeemed) > 0 && <div className="flex justify-between"><span>Đổi {selected.points_redeemed} điểm</span><span></span></div>}
                                            </div>
                                        )}
                                    </>
                                    );
                                })()}
                                <div className="flex justify-between"><span className="text-gray-600">Phí</span><span>{Number(selected.shipping_fee || 0).toLocaleString('vi-VN')}đ</span></div>
                                {Number(selected.shipping_cod_fee || 0) > 0 && (
                                    <div className="flex justify-between"><span className="text-gray-600">Trong đó phí thu hộ COD</span><span>{Number(selected.shipping_cod_fee).toLocaleString('vi-VN')}đ</span></div>
                                )}
                                <div className="flex justify-between"><span className="text-gray-600">Thuế</span><span className="text-gray-500">Giá đã bao gồm thuế</span></div>
                                <div className="flex justify-between font-bold text-[14px]"><span>Thanh toán</span><span>{Number(selected.total_amount).toLocaleString('vi-VN')}đ</span></div>
                            </div>
                            <div className="font-bold text-gray-800 mt-4 mb-2">Thông tin giao dịch</div>
                            <div className="space-y-2 pb-3 border-b border-gray-100">
                                <div className="flex justify-between"><span className="text-gray-600">Mã tham chiếu</span><span>{selected.order_number || selected.code}</span></div>
                                <div className="flex justify-between items-center"><span className="text-gray-600">Trạng thái đơn hàng</span>{statusPill(selected.status)}</div>
                                <div className="flex justify-between"><span className="text-gray-600">Hình thức phục vụ</span><span>{ORDER_TYPE_LABELS[selected.order_type] || selected.online_channel || selected.order_type || '-'}</span></div>
                                <div className="flex justify-between"><span className="text-gray-600">Thông tin khách hàng</span><span>{selected.customer_name || 'Khách lẻ'}</span></div>
                                {selected.customer_phone && (
                                    <div className="flex justify-between"><span className="text-gray-600">SĐT</span><span>{selected.customer_phone}</span></div>
                                )}
                                <div className="flex justify-between"><span className="text-gray-600">Thời gian</span><span>{fmtDateTime(selected.created_at)}</span></div>
                                <div className="flex justify-between"><span className="text-gray-600">Thanh toán</span><span>{PAYMENT_LABELS[selected.payment_method] || selected.payment_method}</span></div>
                                {/* Spec delta ca két (2026-12-08) mục 2.4: vết đổi phương thức thanh toán tại quầy */}
                                {Array.isArray(selected.payment_method_history) && selected.payment_method_history.length > 0 && (
                                    <div>
                                        <div className="text-gray-600 mb-1">Lịch sử đổi phương thức</div>
                                        <div className="space-y-1">
                                            {selected.payment_method_history.map((h, i) => (
                                                <div key={i} className="text-[12.5px] bg-gray-50 border border-gray-100 rounded px-2 py-1.5">
                                                    {({ pay_at_store: 'Trả tại quán', transfer: 'Chuyển khoản', cash: 'Tiền mặt', cod: 'COD' })[h.from] || h.from}
                                                    {' → '}
                                                    <b>{({ pay_at_store: 'Trả tại quán', transfer: 'Chuyển khoản', cash: 'Tiền mặt', cod: 'COD' })[h.to] || h.to}</b>
                                                    {' · '}{h.by_name || '—'}{' · '}{fmtDateTime(h.at)}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {selected.cancel_reason && (
                                    <div className="flex justify-between"><span className="text-gray-600">Lý do hủy</span><span className="text-red-600">{selected.cancel_reason}</span></div>
                                )}
                            </div>

                            {/* Spec QR 2026-10-21: nới cho đơn BANK qua Checkout SDK (pending_payment/transfer_notified).
                                Audit 2026-10-21 🔴3: thêm 'confirmed' — đơn COD đã được kênh xác nhận,
                                NV xác nhận khi đã thu tiền (backend confirmPayment không chặn trạng thái này). */}
                            {selected.online_channel === 'zalo' && ['pending', 'pending_payment', 'transfer_notified', 'confirmed'].includes(selected.payment_status) && selected.status !== 'cancelled' && (
                                <>
                                    {/* Lát 2i (2026-11-04): banner "đã báo chuyển khoản" chỉ đúng
                                        nghĩa khi đơn ĐANG chờ xác nhận (transfer_notified) — trước
                                        đây chỉ cần còn mốc notified_at là hiện, nên sau khi xác
                                        nhận xong mở lại chi tiết vẫn thấy dòng chờ xác nhận. */}
                                    {selected.customer_notified_at && selected.payment_status === 'transfer_notified' && (
                                        <div className="mt-4 text-[12.5px] px-3 py-2 rounded-lg" style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46' }}>
                                            💳 Khách đã báo chuyển khoản lúc {fmtDateTime(selected.customer_notified_at)} — hãy đối chiếu sao kê trước khi xác nhận.
                                        </div>
                                    )}
                                    {selected.pay_overdue && (
                                        <div className="mt-2 text-[12.5px] px-3 py-2 rounded-lg font-semibold" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
                                            ⚠️ Đơn đã chờ thanh toán {selected.waiting_minutes} phút — quá ngưỡng cảnh báo, cần đối chiếu ngay.
                                        </div>
                                    )}
                                    <button
                                        onClick={async () => {
                                            // Sổ #23 (2026-11-04): KHÔNG dùng hộp thoại confirm() của trình
                                            // duyệt nữa — môi trường không hiện hộp thoại (trình duyệt kiểm
                                            // tự động/webview) nuốt im lặng thành "chưa xác nhận" → bấm mà
                                            // không gọi API, không dấu vết. Xác nhận 2 bước ngay trên nút:
                                            // bấm 1 = nút đỏ đòi xác nhận lại, bấm 2 = thực hiện.
                                            if (!confirmPayArmed) { setConfirmPayArmed(true); return; }
                                            setConfirmPayArmed(false);
                                            try {
                                                const res = await axios.post(`${API}/orders/${selected.id}/confirm-payment`);
                                                if (res.data?.success) { alert(res.data.message); setSelected(null); fetchOrders(); }
                                                else alert(res.data?.message || 'Lỗi');
                                            } catch (e) { alert(e.response?.data?.message || 'Lỗi'); }
                                        }}
                                        className="w-full py-2.5 mt-4 bg-green-700 text-white rounded text-[13px] font-bold hover:bg-green-800"
                                        style={confirmPayArmed ? { background: '#dc2626' } : undefined}
                                    >
                                        {confirmPayArmed ? `⚠️ Bấm lại để XÁC NHẬN đã nhận tiền đơn ${selected.code}` : '✅ Xác nhận đã nhận tiền (vào KDS)'}
                                    </button>
                                    {confirmPayArmed && (
                                        <div className="mt-2 text-[12px]" style={{ color: '#b91c1c' }}>
                                            Đơn sẽ trừ kho và vào KDS ngay khi xác nhận. Bấm nút lần nữa để thực hiện, hoặc đóng chi tiết đơn để hủy.
                                        </div>
                                    )}
                                </>
                            )}
                            {/* Hoàn tác xác nhận thanh toán (spec 2026-11-12): chỉ hiện khi đơn đã qua
                                xác nhận (paid + đã trừ kho) và chưa kết thúc — đúng điều kiện API. */}
                            {selected.online_channel === 'zalo' && selected.payment_status === 'paid' && selected.stock_deducted && !['completed', 'cancelled'].includes(selected.status) && (
                                <button
                                    onClick={() => { setUndoReason(''); setShowUndoPay(true); }}
                                    className="w-full py-2.5 mt-4 bg-white rounded text-[13px] font-bold hover:bg-red-50"
                                    style={{ border: '1.5px solid #dc2626', color: '#b91c1c' }}
                                >
                                    ↩️ Hoàn tác xác nhận thanh toán
                                </button>
                            )}
                            {selected.payment_undo_logs && selected.payment_undo_logs.length > 0 && (
                                <div className="mt-4">
                                    <div className="text-[12px] font-semibold text-gray-600 mb-1">Lịch sử hoàn tác xác nhận</div>
                                    {selected.payment_undo_logs.map((log) => (
                                        <div key={log.id} className="text-[12px] px-3 py-2 rounded-lg mb-1" style={{ background: '#fff7ed', border: '1px solid #fed7aa', color: '#7c2d12' }}>
                                            <div><b>{fmtDateTime(log.created_at)}</b> · {log.actor_label || '—'}{log.surface ? ` (${log.surface === 'kds' ? 'KDS' : 'Admin'})` : ''}</div>
                                            <div>Lý do: {log.reason}</div>
                                            {log.zalo_result === 'success' && (
                                                <div>Đã báo hủy giao dịch sang Zalo ✓</div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div className="flex gap-2 pt-4">
                                {!['cancelled', 'completed'].includes(selected.status) && (
                                    <button onClick={() => openSplit(selected)}
                                        className="flex-1 py-2 bg-[#24305E] text-white rounded text-[13px] font-medium hover:bg-[#1B2547]">Tách đơn</button>
                                )}
                                <button onClick={() => printBill({
                                        code: selected.code, date: fmtDateTime(selected.created_at),
                                        customer_name: selected.customer_name, order_type: selected.order_type,
                                        subtotal: selected.subtotal_amount, discount: selected.discount_amount,
                                        total: selected.total_amount, payment_method: selected.payment_method,
                                        items: (selected.items || []).map((it) => ({
                                            product_name: it.product_name || it.product?.name, quantity: it.quantity,
                                            unit_price: it.unit_price ?? it.price, note: it.option?.name || it.note,
                                        })),
                                    })}
                                    className="flex-1 py-2 bg-slate-700 text-white rounded text-[13px] font-medium hover:bg-slate-800">In bill</button>
                                <button onClick={() => printLabels({
                                        code: selected.code,
                                        items: (selected.items || []).map((it) => ({
                                            product_name: it.product_name || it.product?.name, quantity: it.quantity,
                                            note: it.option?.name || it.note,
                                        })),
                                    })}
                                    className="flex-1 py-2 bg-amber-600 text-[#241a00] rounded text-[13px] font-medium hover:bg-amber-500">In tem</button>
                            </div>
                        </div>
                        <div className="flex gap-3 px-5 py-4 border-t border-gray-100">
                            <button
                                onClick={async () => {
                                    // Gói 55 p11ac: chỉ cho xóa đơn nháp/chưa thu tiền; đơn đã paid phải dùng Hủy đơn
                                    const isPaid = selected.payment_status === 'paid' || selected.status === 'completed';
                                    if (isPaid) {
                                        alert('Đơn đã thanh toán/hoàn thành không được Xóa. Hãy dùng "Hủy đơn" để hoàn kho và điểm đúng quy trình.');
                                        return;
                                    }
                                    if (!confirm(`Xóa hóa đơn ${selected.code}? Không khôi phục được.`)) return;
                                    if (!confirm('Xác nhận lần 2: chắc chắn xóa vĩnh viễn hóa đơn này?')) return;
                                    try {
                                        await axios.post(API + '/orders/bulk-action', { ids: [selected.id], action: 'delete' });
                                        setSelected(null); fetchOrders();
                                    } catch (e) { alert(e.response?.data?.message || 'Xóa thất bại'); }
                                }}
                                className="px-5 py-2.5 border border-red-500 text-red-600 rounded text-[13px] font-medium hover:bg-red-50"
                            >Xóa hóa đơn</button>
                            <div className="flex-1" />
                            <button onClick={() => setSelected(null)}
                                className="px-8 py-2.5 bg-[#24305E] text-white rounded text-[13px] font-medium hover:bg-[#1B2547]">Đóng</button>
                        </div>
                    </div>
                </div>
            )}
            {/* Gói 3: Modal tách đơn */}
            {splitOrder && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setSplitOrder(null)}>
                    <div className="bg-white rounded-lg w-full max-w-md shadow-xl" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                            <h3 className="font-semibold text-gray-800">
                                Tách món từ đơn <span className="text-[#24305E]">{splitOrder.code}</span>
                            </h3>
                            <button onClick={() => setSplitOrder(null)} className="text-gray-400 hover:text-gray-700 text-xl leading-none inline-flex items-center justify-center min-w-[36px] min-h-[36px]">×</button>
                        </div>
                        <div className="px-5 py-4 space-y-2 text-[13px] max-h-[50vh] overflow-y-auto">
                            <p className="text-gray-500 text-xs mb-2">Nhập số lượng cần tách sang đơn mới (0 = không tách). Kho không thay đổi.</p>
                            {(splitOrder.items || []).map((it) => (
                                <div key={it.id} className="flex items-center justify-between gap-3 border-b border-gray-50 pb-2">
                                    <span className="flex-1">
                                        {it.product_name || it.product?.name} × {it.quantity}
                                        {it.option?.name && <span className="text-gray-400 text-xs"> ({it.option.name})</span>}
                                    </span>
                                    <input
                                        type="number"
                                        min="0"
                                        max={it.quantity}
                                        value={splitQty[it.id] ?? 0}
                                        onChange={(e) => setSplitQty((prev) => ({
                                            ...prev,
                                            [it.id]: Math.max(0, Math.min(it.quantity, Number(e.target.value) || 0)),
                                        }))}
                                        className="w-16 px-2 py-1 text-[13px] border border-gray-300 rounded text-center"
                                    />
                                </div>
                            ))}
                        </div>
                        <div className="flex gap-2 px-5 py-4 border-t border-gray-100">
                            <button
                                onClick={() => setSplitOrder(null)}
                                className="flex-1 py-2 text-gray-500 text-[13px]"
                            >
                                Hủy
                            </button>
                            <button
                                onClick={handleSplit}
                                className="flex-1 py-2 bg-[#24305E] text-white rounded text-[13px] font-medium hover:bg-[#1B2547]"
                            >
                                Xác nhận tách
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Hoàn tác xác nhận thanh toán (spec 2026-11-12): cảnh báo hậu quả đóng
                đường Zalo hiện TRƯỚC khi bấm; lý do bắt buộc — rỗng thì khóa nút. */}
            {showUndoPay && selected && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => { if (!undoBusy) setShowUndoPay(false); }}>
                    <div className="bg-white rounded-xl max-w-md w-full p-5" onClick={(e) => e.stopPropagation()}>
                        <h3 className="font-bold text-[16px] mb-1">Hoàn tác xác nhận thanh toán — đơn {selected.code}</h3>
                        {selected.pay_channel === 'BANK' && selected.pay_sdk_order_id ? (
                            <p className="text-[12.5px] text-gray-600 mb-3">
                                Đơn này đã báo hoàn tất thanh toán sang Zalo. Hoàn tác sẽ báo <b>HỦY giao dịch phía Zalo</b> — sau đó khách <b>KHÔNG thể thanh toán lại qua Zalo</b> cho đơn này, chỉ chuyển khoản trực tiếp cho quán. Điểm đã tích sẽ bị thu hồi, kho sẽ được hoàn lại, đơn trở về trạng thái chờ thanh toán.
                            </p>
                        ) : (
                            <p className="text-[12.5px] text-gray-600 mb-3">
                                Điểm đã tích sẽ bị thu hồi, kho sẽ được hoàn lại, đơn trở về trạng thái chờ thanh toán để xác nhận lại khi đã nhận được tiền.
                            </p>
                        )}
                        <label className="text-[12px] font-semibold text-gray-600">Nguyên nhân hoàn tác (bắt buộc)</label>
                        <select value={undoReasonCode} onChange={(e) => setUndoReasonCode(e.target.value)}
                            className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px]">
                            <option value="">— Chọn nguyên nhân —</option>
                            {CANCEL_REASON_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                        </select>
                        <label className="text-[12px] font-semibold text-gray-600 mt-3 block">Ghi chú {undoReasonCode === 'other' ? '(bắt buộc)' : '(tùy chọn)'}</label>
                        <textarea value={undoReason} onChange={(e) => setUndoReason(e.target.value)} rows={3}
                            placeholder="VD: Xác nhận nhầm đơn — sao kê chưa có tiền về..."
                            className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px]" />
                        <div className="flex justify-end gap-2 mt-4">
                            <button onClick={() => setShowUndoPay(false)} disabled={undoBusy} className="px-4 py-2 rounded-lg border border-gray-300 text-[13px]">Đóng</button>
                            <button
                                disabled={!undoReasonCode || (undoReasonCode === 'other' && !undoReason.trim()) || undoBusy}
                                onClick={async () => {
                                    setUndoBusy(true);
                                    try {
                                        const res = await axios.post(`${API}/orders/${selected.id}/undo-payment`, { reason: undoReason.trim() || null, reason_code: undoReasonCode, surface: 'admin' });
                                        if (res.data?.success) { alert(res.data.message); setShowUndoPay(false); setUndoReason(''); setUndoReasonCode(''); setSelected(null); fetchOrders(); }
                                        else alert(res.data?.message || 'Lỗi');
                                    } catch (e) { alert(e.response?.data?.message || 'Lỗi'); }
                                    setUndoBusy(false);
                                }}
                                className="px-4 py-2 rounded-lg text-white text-[13px] font-medium disabled:opacity-50"
                                style={{ background: '#dc2626' }}
                            >{undoBusy ? 'Đang hoàn tác...' : 'Hoàn tác xác nhận'}</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Gói 33: modal lý do hủy hàng loạt */}
            {showBulkCancel && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setShowBulkCancel(false)}>
                    <div className="bg-white rounded-xl max-w-md w-full p-5" onClick={(e) => e.stopPropagation()}>
                        <h3 className="font-bold text-[16px] mb-1">Hủy {checkedIds.length} hóa đơn</h3>
                        <p className="text-[12.5px] text-gray-500 mb-3">
                            Đơn được hủy sẽ hoàn kho (nếu đã trừ) và hoàn/thu hồi điểm tích lũy, giống hủy đơn lẻ.
                            Đơn đã hủy trước đó sẽ được bỏ qua.
                        </p>
                        <label className="text-[12px] font-semibold text-gray-600">Lý do hủy</label>
                        <select value={bulkReason} onChange={(e) => setBulkReason(e.target.value)}
                            className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px]">
                            <option value="">— Chọn lý do —</option>
                            {CANCEL_REASON_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                        </select>
                        {bulkReason === 'other' && (
                            <input value={bulkReasonOther} onChange={(e) => setBulkReasonOther(e.target.value)}
                                placeholder="Nhập lý do cụ thể..." className="mt-2 w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px]" />
                        )}
                        <div className="flex justify-end gap-2 mt-4">
                            <button onClick={() => setShowBulkCancel(false)} className="px-4 py-2 rounded-lg border border-gray-300 text-[13px]">Bỏ qua</button>
                            <button onClick={handleBulkCancel} className="px-4 py-2 rounded-lg text-white text-[13px] font-medium" style={{ background: 'var(--m-primary)' }}>Xác nhận hủy</button>
                        </div>
                    </div>
                </div>
            )}
        </AdminLayout>
    );
};

export default Orders;
