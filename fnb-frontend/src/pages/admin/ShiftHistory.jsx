import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import AdminLayout from '../../components/layout/AdminLayout';
import DateInput from '../../components/DateInput';
import { API } from '../../utils/api';
import { fmtDateTime } from '../../utils/format';

// Spec ca két POS hợp nhất (2026-12-08) mục 5: Lịch sử ca ở Admin —
// bảng ca đã đóng + đang mở, bấm 1 ca xem lại nguyên bản kết ca (mục 4)
// và in / xuất lại được. Đọc-only, endpoint gác finance.transactions.view.

const fmtMoney = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n || 0))) + 'đ';
const fmtDur = (mins) => (mins == null ? '—' : Math.floor(mins / 60) + 'g ' + String(mins % 60).padStart(2, '0') + 'p');
const todayISO = () => {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const monthAgoISO = () => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function summaryText(s) {
    const c = s.cash || {};
    const L = [];
    L.push('BẢN KẾT CA #' + (s.info?.shift_id ?? ''));
    L.push('Chi nhánh: ' + (s.info?.branch_name || ''));
    L.push('Chủ ca: ' + (s.info?.cashier_name || ''));
    L.push('Mở: ' + (s.info?.opened_at || '') + (s.info?.closed_at ? ' · Chốt: ' + s.info.closed_at : ''));
    L.push('');
    L.push('DOANH SỐ THEO KÊNH — ' + s.total_orders + ' đơn · ' + fmtMoney(s.total_amount));
    (s.by_channel || []).forEach((r) => L.push(r.label + ': ' + r.orders + ' đơn · ' + fmtMoney(r.amount)));
    L.push('');
    L.push('DOANH SỐ THEO PHƯƠNG THỨC THANH TOÁN');
    (s.by_payment_method || []).forEach((r) => L.push(r.label + ': ' + r.orders + ' đơn · ' + fmtMoney(r.amount)));
    L.push('');
    L.push('ĐỐI CHIẾU TIỀN MẶT');
    L.push('Tiền đầu ca: ' + fmtMoney(c.opening_cash));
    L.push('Bán tiền mặt: ' + fmtMoney(c.cash_sales));
    L.push('Chi trong ca: ' + fmtMoney(c.cash_out));
    (c.expenses || []).forEach((e) => L.push('  - ' + e.reason + ': ' + fmtMoney(e.amount) + ' (' + (e.performed_by || '') + ')'));
    L.push('Tiền mặt kỳ vọng: ' + fmtMoney(c.expected_cash));
    if (c.closing_cash_actual != null) L.push('Tiền mặt thực tế: ' + fmtMoney(c.closing_cash_actual));
    if (c.difference != null) L.push('Chênh lệch: ' + fmtMoney(c.difference));
    if (s.info?.note) L.push('Ghi chú: ' + s.info.note);
    return L.join('\n');
}

function printSummary(s) {
    if (!s) return;
    const w = window.open('', '_blank', 'width=400,height=640');
    if (!w) { alert('Trình duyệt chặn popup. Hãy cho phép popup cho trang này rồi bấm in lại.'); return; }
    const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    w.document.write('<html><head><title>Bản kết ca</title><style>body{font-family:monospace;font-size:12px;width:72mm;margin:0 auto;white-space:pre-wrap;line-height:1.55}</style></head><body>' + esc(summaryText(s)) + '</body></html>');
    w.document.close();
    w.onload = () => { w.focus(); w.print(); };
    setTimeout(() => { try { w.print(); } catch { /* đã in ở onload */ } }, 800);
}

function downloadCsv(s) {
    if (!s) return;
    const num = (n) => String(Math.round(Number(n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const rows = [];
    const push = (...cells) => rows.push(cells.map((x) => '"' + String(x ?? '').replace(/"/g, '""') + '"').join(';'));
    push('BẢN KẾT CA', '#' + (s.info?.shift_id ?? ''));
    push('Chi nhánh', s.info?.branch_name || '');
    push('Chủ ca', s.info?.cashier_name || '');
    push('Mở ca', s.info?.opened_at || '');
    push('Chốt ca', s.info?.closed_at || '');
    push('');
    push('DOANH SỐ THEO KÊNH BÁN');
    push('Kênh', 'Số đơn', 'Doanh số');
    (s.by_channel || []).forEach((r) => push(r.label, r.orders, num(r.amount)));
    push('Tổng doanh số', s.total_orders, num(s.total_amount));
    push('');
    push('DOANH SỐ THEO PHƯƠNG THỨC THANH TOÁN');
    push('Phương thức', 'Số đơn', 'Số tiền');
    (s.by_payment_method || []).forEach((r) => push(r.label, r.orders, num(r.amount)));
    push('Tổng', s.total_orders, num(s.total_amount));
    push('');
    push('ĐỐI CHIẾU TIỀN MẶT');
    const c = s.cash || {};
    push('Tiền đầu ca', '', num(c.opening_cash));
    push('Bán tiền mặt', '', num(c.cash_sales));
    push('Chi trong ca', '', num(c.cash_out));
    (c.expenses || []).forEach((e) => push('Chi: ' + e.reason + ' (' + (e.performed_by || '') + ')', '', num(e.amount)));
    push('Tiền mặt kỳ vọng', '', num(c.expected_cash));
    if (c.closing_cash_actual != null) push('Tiền mặt thực tế', '', num(c.closing_cash_actual));
    if (c.difference != null) push('Chênh lệch', '', num(c.difference));
    if (s.info?.note) push('Ghi chú', s.info.note);
    const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ban-ket-ca-' + (s.info?.shift_id ?? '') + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
}

function SummaryView({ s }) {
    if (!s) return null;
    const c = s.cash || {};
    const diff = c.difference;
    const kv = (k, v, bold) => (
        <div className="flex justify-between gap-3 py-1.5 border-b border-dashed border-gray-200 text-sm">
            <span className="text-gray-500">{k}</span>
            <span className={bold ? 'font-bold' : 'font-semibold'}>{v}</span>
        </div>
    );
    const tbl = (title, rows, totalLabel) => (
        <div className="mt-4">
            <div className="font-bold text-sm mb-1">{title}</div>
            <table className="w-full text-sm border-collapse">
                <thead><tr className="text-left text-gray-500 text-xs border-b border-gray-200"><th className="py-1.5 pr-2">Mục</th><th className="py-1.5 px-2 text-right">Số đơn</th><th className="py-1.5 pl-2 text-right">Số tiền</th></tr></thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.method || r.channel} className="border-b border-dashed border-gray-200">
                            <td className="py-1.5 pr-2">{r.label}</td>
                            <td className="py-1.5 px-2 text-right">{r.orders}</td>
                            <td className="py-1.5 pl-2 text-right font-semibold">{fmtMoney(r.amount)}</td>
                        </tr>
                    ))}
                    <tr className="font-bold"><td className="py-1.5 pr-2">{totalLabel}</td><td className="py-1.5 px-2 text-right">{s.total_orders}</td><td className="py-1.5 pl-2 text-right">{fmtMoney(s.total_amount)}</td></tr>
                </tbody>
            </table>
        </div>
    );
    return (
        <div>
            {kv('Chi nhánh', s.info?.branch_name || '—')}
            {kv('Chủ ca', s.info?.cashier_name || '—')}
            {kv('Mở ca', s.info?.opened_at ? fmtDateTime(s.info.opened_at) : '—')}
            {s.info?.closed_at && kv('Chốt ca', fmtDateTime(s.info.closed_at) + ' · ca ' + fmtDur(s.info.duration_minutes))}
            {tbl('Doanh số theo kênh bán', s.by_channel || [], 'Tổng doanh số')}
            {tbl('Doanh số theo phương thức thanh toán', s.by_payment_method || [], 'Tổng')}
            <div className="font-bold text-sm mt-4 mb-1">Đối chiếu tiền mặt</div>
            {kv('Tiền đầu ca', fmtMoney(c.opening_cash))}
            {kv('Bán tiền mặt', fmtMoney(c.cash_sales))}
            {kv('Chi trong ca', '− ' + fmtMoney(c.cash_out))}
            {(c.expenses || []).map((e) => (
                <div key={e.id} className="flex justify-between gap-3 py-1 pl-4 border-b border-dashed border-gray-100 text-[13px] text-gray-600">
                    <span>{fmtDateTime(e.created_at)} · {e.reason} ({e.performed_by || '—'})</span>
                    <span className="font-semibold">{fmtMoney(e.amount)}</span>
                </div>
            ))}
            {kv('Tiền mặt kỳ vọng', fmtMoney(c.expected_cash), true)}
            {c.closing_cash_actual != null && kv('Tiền mặt thực tế', fmtMoney(c.closing_cash_actual))}
            {diff != null && (
                <div className="flex justify-between gap-3 py-1.5 border-b border-dashed border-gray-200 text-sm">
                    <span className="text-gray-500 font-bold">Chênh lệch</span>
                    <span className={'font-bold ' + (diff === 0 ? '' : diff > 0 ? 'text-emerald-600' : 'text-red-600')}>{diff > 0 ? '+' : ''}{fmtMoney(diff)}</span>
                </div>
            )}
            {s.info?.note && kv('Ghi chú chốt ca', s.info.note)}
        </div>
    );
}

export default function ShiftHistory() {
    const [rows, setRows] = useState([]);
    const [branches, setBranches] = useState([]);
    const [loading, setLoading] = useState(true);
    const [branchId, setBranchId] = useState('');
    const [status, setStatus] = useState('');
    const [from, setFrom] = useState(monthAgoISO());
    const [to, setTo] = useState(todayISO());
    const [detail, setDetail] = useState(null); // {shift, summary}
    const [detailLoading, setDetailLoading] = useState(false);

    useEffect(() => {
        axios.get(API + '/branches').then((r) => setBranches(r.data?.data || [])).catch(() => {});
    }, []);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const params = { per_page: 100, date_from: from, date_to: to };
            if (branchId) params.branch_id = branchId;
            if (status) params.status = status;
            const res = await axios.get(API + '/shifts', { params });
            const page = res.data?.data;
            setRows(Array.isArray(page) ? page : (page?.data || []));
        } catch { setRows([]); }
        setLoading(false);
    }, [branchId, status, from, to]);
    useEffect(() => { load(); }, [load]);

    const openDetail = async (id) => {
        setDetailLoading(true);
        setDetail({});
        try {
            const res = await axios.get(API + '/shifts/' + id);
            setDetail({ shift: res.data?.data, summary: res.data?.summary });
        } catch { setDetail(null); }
        setDetailLoading(false);
    };

    const diffCell = (s) => {
        if (s.status === 'open') return <span className="text-gray-400">—</span>;
        const d = Number(s.difference || 0);
        return <span className={d === 0 ? '' : d > 0 ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>{d > 0 ? '+' : ''}{fmtMoney(d)}</span>;
    };

    return (
        <AdminLayout>
            <div className="p-4 md:p-6">
                <h1 className="text-xl font-bold mb-4">Ca két</h1>
                <div className="bg-white rounded shadow-sm border border-gray-100">
                    <div className="flex flex-wrap items-end gap-3 p-4 border-b border-gray-100">
                        <label className="text-sm">
                            <span className="block text-gray-500 mb-1">Chi nhánh</span>
                            <select className="border border-gray-300 rounded px-2 min-h-[40px]" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                                <option value="">Tất cả chi nhánh</option>
                                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                            </select>
                        </label>
                        <label className="text-sm">
                            <span className="block text-gray-500 mb-1">Từ ngày</span>
                            <DateInput value={from} onChange={setFrom} />
                        </label>
                        <label className="text-sm">
                            <span className="block text-gray-500 mb-1">Đến ngày</span>
                            <DateInput value={to} onChange={setTo} />
                        </label>
                        <label className="text-sm">
                            <span className="block text-gray-500 mb-1">Trạng thái</span>
                            <select className="border border-gray-300 rounded px-2 min-h-[40px]" value={status} onChange={(e) => setStatus(e.target.value)}>
                                <option value="">Tất cả</option>
                                <option value="open">Đang mở</option>
                                <option value="closed">Đã chốt</option>
                            </select>
                        </label>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm border-collapse min-w-[880px]">
                            <thead>
                                <tr className="text-left text-gray-500 text-xs border-b border-gray-200 bg-gray-50">
                                    <th className="py-2 px-3">Ca</th>
                                    <th className="py-2 px-3">Chi nhánh</th>
                                    <th className="py-2 px-3">Chủ ca</th>
                                    <th className="py-2 px-3">Mở — Chốt</th>
                                    <th className="py-2 px-3 text-right">Doanh số</th>
                                    <th className="py-2 px-3 text-right">TM kỳ vọng</th>
                                    <th className="py-2 px-3 text-right">TM thực tế</th>
                                    <th className="py-2 px-3 text-right">Chênh lệch</th>
                                    <th className="py-2 px-3">Trạng thái</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loading && <tr><td colSpan={9} className="py-6 px-3 text-center text-gray-400">Đang tải...</td></tr>}
                                {!loading && rows.length === 0 && <tr><td colSpan={9} className="py-6 px-3 text-center text-gray-400">Chưa có ca nào trong khoảng lọc.</td></tr>}
                                {rows.map((s) => (
                                    <tr key={s.id} className="border-b border-gray-100 hover:bg-amber-50/40 cursor-pointer" onClick={() => openDetail(s.id)}>
                                        <td className="py-2 px-3 font-bold">#{s.id}</td>
                                        <td className="py-2 px-3">{s.branch?.name || ('CN' + s.branch_id)}</td>
                                        <td className="py-2 px-3">{s.cashier_name}</td>
                                        <td className="py-2 px-3 whitespace-nowrap">{fmtDateTime(s.opened_at)}<br /><span className="text-gray-500">{s.closed_at ? fmtDateTime(s.closed_at) : '—'}</span></td>
                                        <td className="py-2 px-3 text-right font-semibold">{fmtMoney(s.sales_total)}<br /><span className="text-gray-500 font-normal">{s.sales_orders} đơn</span></td>
                                        <td className="py-2 px-3 text-right">{fmtMoney(s.expected_cash)}</td>
                                        <td className="py-2 px-3 text-right">{s.closing_cash_actual != null ? fmtMoney(s.closing_cash_actual) : '—'}</td>
                                        <td className="py-2 px-3 text-right">{diffCell(s)}</td>
                                        <td className="py-2 px-3">{s.status === 'open' ? <span className="text-emerald-600 font-semibold">Đang mở</span> : <span className="text-gray-500">Đã chốt</span>}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            {detail !== null && (
                <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" onClick={(e) => { if (e.target === e.currentTarget) setDetail(null); }}>
                    <div className="bg-white rounded shadow-xl w-full max-w-[560px] max-h-[88vh] overflow-y-auto p-5 relative">
                        <button className="absolute top-2 right-2 w-10 h-10 flex items-center justify-center text-gray-500" aria-label="Đóng" onClick={() => setDetail(null)}>✕</button>
                        <h2 className="text-lg font-bold mb-2">Bản kết ca #{detail.shift?.id}</h2>
                        {detailLoading && <div className="text-gray-400 py-6 text-center">Đang tải...</div>}
                        {!detailLoading && <SummaryView s={detail.summary} />}
                        {!detailLoading && detail.summary && (
                            <div className="flex gap-2 mt-4">
                                <button className="min-h-[44px] px-4 rounded bg-[#24305E] text-white font-semibold text-sm" onClick={() => printSummary(detail.summary)}>In phiếu kết ca</button>
                                <button className="min-h-[44px] px-4 rounded border border-gray-300 font-semibold text-sm" onClick={() => downloadCsv(detail.summary)}>Xuất Excel (CSV)</button>
                                <button className="min-h-[44px] px-4 rounded border border-gray-300 font-semibold text-sm" onClick={() => setDetail(null)}>Đóng</button>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </AdminLayout>
    );
}
