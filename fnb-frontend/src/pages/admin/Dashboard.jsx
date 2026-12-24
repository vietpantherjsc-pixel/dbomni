import React, { useState, useEffect } from 'react';

// S5(3): 401 trong các luồng nạp → hiện câu chuẩn hết phiên qua alert, có
// khóa chống dội 30s để nhiều catch cùng chết phiên không xếp hàng alert.
let __expiredAt = 0;
const noteExpired = (e) => {
    if (e?.response?.status === 401 && Date.now() - __expiredAt > 30000) {
        __expiredAt = Date.now();
        alert('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    }
};
import axios from 'axios';
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { Navigate } from 'react-router-dom';
import AdminLayout from '../../components/layout/AdminLayout';
import { useBranch } from '../../contexts/BranchContext';
import { useAuth } from '../../contexts/AuthContext'; // Cây phân quyền §2: cổng dashboard.view
import { API } from '../../utils/api';

// =====================================================================
// Gói 7d (2026-10-05): Dashboard theo phong cách B (Matcha).
// - Thẻ kem/trắng, bo 8px, kicker in hoa, số tabular
// - Biểu đồ xanh matcha
// =====================================================================

const fmtMoney = (v) => {
    if (v === null || v === undefined) return 'N/A';
    return `${Number(v).toLocaleString('vi-VN')} đ`;
};

const fmtNum = (v) => {
    if (v === null || v === undefined) return 'N/A';
    return Number(v).toLocaleString('vi-VN');
};

// Thẻ chỉ số (hàng 1)
const StatCell = ({ label, value, hot }) => (
    <div className="px-5 py-4 min-w-0">
        <div className="m-kicker truncate">{label}</div>
        <div className={`mt-1.5 text-[22px] font-bold m-num ${hot ? 'text-[var(--m-stamp)]' : 'text-[var(--m-ink)]'}`}>
            {value}
        </div>
    </div>
);

// Thẻ thống kê (hàng 2)
const StatCard = ({ label, value, sub }) => (
    <div className="m-card px-5 py-4">
        <div className="m-kicker">{label}</div>
        <div className="mt-1.5 text-[26px] font-bold m-num text-[var(--m-ink)]">{value}</div>
        {sub && <div className="mt-1 text-[12px] text-[var(--m-ink-faint)]">{sub}</div>}
    </div>
);

const RANGE_OPTIONS = [
    { value: 'today', label: 'Hôm nay' },
    { value: '7d', label: '7 ngày qua' },
    { value: '30d', label: '30 ngày qua' },
];

// Spec P4-A1/A2: badge cảnh báo BTP dưới ngưỡng khẩu phần + lô sắp hết HSD
function StockAlerts({ branchId }) {
    const { can } = useAuth();
    const [btp, setBtp] = useState([]);
    const [exp, setExp] = useState([]);
    const [showExp, setShowExp] = useState(false);
    // Đợt 1 khóa cổng quyền (2026-12-11): 2 endpoint cảnh báo kho nay gác
    // inventory.stock.view — vai thiếu lá (thu ngân) không gọi API, widget
    // ẩn hẳn thay vì nhận 403 mỗi lần mở Tổng quan.
    const canStock = can('inventory.stock.view');
    useEffect(() => {
        if (!canStock) return;
        const bq = branchId !== '0' ? `?branch_id=${branchId}` : '';
        axios.get(`${API}/inventory/btp-low-stock${bq}`).then((r) => setBtp(r.data?.data || [])).catch((e) => noteExpired(e));
        axios.get(`${API}/inventory/expiring-batches${bq}`).then((r) => setExp(r.data?.data || [])).catch((e) => noteExpired(e));
    }, [branchId, canStock]);
    if (!canStock) return null;
    if (btp.length === 0 && exp.length === 0) return null;
    const red = exp.filter((e) => e.level === 'red');
    const orange = exp.filter((e) => e.level === 'orange');
    return (
        <div className="mt-4 space-y-2">
            {btp.length > 0 && (
                <div className="m-card px-4 py-3" style={{ borderLeft: '4px solid #F5A623' }}>
                    <div className="text-[13px] font-bold text-[#b45309]">⚠ BTP sắp hết ({btp.length})</div>
                    <div className="text-[12px] text-gray-600 mt-1">
                        {btp.slice(0, 5).map((b) => `${b.material_name} (còn ${b.portions} khẩu phần — ${b.branch_name})`).join(' · ')}
                        {btp.length > 5 && ` +${btp.length - 5} nữa`}
                    </div>
                </div>
            )}
            {exp.length > 0 && (
                <div className="m-card px-4 py-3" style={{ borderLeft: '4px solid #dc2626' }}>
                    <button onClick={() => setShowExp(!showExp)} className="text-[13px] font-bold text-left w-full" style={{ color: red.length ? '#dc2626' : '#ea580c' }}>
                        {red.length > 0 ? `🔴 ${red.length} lô hết HSD trong 7 ngày` : ''}{red.length > 0 && orange.length > 0 ? ' · ' : ''}{orange.length > 0 ? `🟠 ${orange.length} lô hết HSD trong 30 ngày` : ''} (bấm xem)
                    </button>
                    {showExp && (
                        <div className="mt-2 text-[12px] space-y-1 max-h-[200px] overflow-y-auto">
                            {exp.map((e) => (
                                <div key={e.batch_id} className="flex justify-between gap-2 border-b border-gray-100 py-1">
                                    <span>{e.material_name} <span className="text-gray-400">({e.batch_code})</span></span>
                                    <span style={e.level === 'red' ? { color: '#dc2626', fontWeight: 700 } : { color: '#ea580c' }}>{e.quantity}{e.unit} — HSD {e.expired_at} (còn {e.days_left} ngày)</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

const Dashboard = () => {
    const { can, isBranchOwner } = useAuth();
    const [range, setRange] = useState('today');
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [sessionExpired, setSessionExpired] = useState(false); // S5: 401 ở luồng tải chính → banner câu chuẩn thay vì dashboard trống câm
    // Gói 24: lọc theo chi nhánh từ BranchContext ('0' = tất cả)
    const branchCtx = useBranch();
    const branchId = (branchCtx && branchCtx.branchId) || '0';
    // Gói 55 p11af (P0-14): ngưỡng cảnh báo Food cost % (mặc định 30)
    const [foodCostAlertPct, setFoodCostAlertPct] = useState(30);
    // Gói 56: Prime Cost % từ API overview (giá vốn + nhân công)
    const [primeCostPct, setPrimeCostPct] = useState(null);

    useEffect(() => {
        const fetchStats = async () => {
            setLoading(true);
            try {
                const bq = branchId !== '0' ? `&branch_id=${branchId}` : '';
                const res = await axios.get(
                    `${API}/admin/dashboard/stats?range=${range}${bq}`
                );
                if (res.data?.success) {
                    setData(res.data.data.sapo || null);
                }
            } catch (err) {
                if (err?.response?.status === 401) setSessionExpired(true); // S5
                console.error('Lỗi tải số liệu tổng quan:', err);
            } finally {
                setLoading(false);
            }
        };
        fetchStats();
    }, [range, branchId]);

    useEffect(() => {
        // Gói 55 p11af: lấy ngưỡng cảnh báo Food cost từ Thiết lập
        // Đợt 1 (2026-12-11): /settings gác settings.general.view — vai thiếu
        // lá giữ ngưỡng mặc định 30, không gọi API nhận 403.
        if (can('settings.general.view')) {
            axios.get(`${API}/settings`).then((res) => {
                const v = Number(res.data?.food_cost_alert_pct);
                if (v > 0) setFoodCostAlertPct(v);
            }).catch((e) => noteExpired(e));
        }
        // Gói 56: lấy Prime Cost % từ API overview
        const bq = branchId !== '0' ? `&branch_id=${branchId}` : '';
        const ovPeriod = range === 'today' ? 'day' : range === '7d' ? 'week' : 'month';
        axios.get(`${API}/reports/overview?period=${ovPeriod}${bq}`)
            .then((res) => {
                const v = res.data?.data?.profit?.prime_cost_pct;
                if (v !== null && v !== undefined) setPrimeCostPct(v);
            }).catch((e) => noteExpired(e));
    }, [range, branchId]);

    // Cây phân quyền §2: cổng trang dashboard.view. Chủ Chi Nhánh không có lá
    // này — đưa thẳng về Bảng lương (trang duy nhất của tầng đó) thay vì
    // hiện trang trống; các vai khác thiếu quyền thì báo không có quyền.
    if (!can('dashboard.view')) {
        if (isBranchOwner) return <Navigate to="/admin/staff/salary" replace />;
        return (<AdminLayout><div className="p-8 text-center text-gray-500">Không có quyền xem Tổng quan.</div></AdminLayout>);
    }

    return (
        <AdminLayout>
            <div className="p-6 w-full">
                {sessionExpired && (
                    <div className="m-card px-4 py-3" style={{ border: '1px solid #f5c2c7', background: '#fff5f5', color: '#b42318', fontWeight: 600, marginBottom: 12 }}>
                        Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.
                    </div>
                )}
                {/* Tiêu đề */}
                <div className="flex items-center gap-3">
                    <h1 className="text-[22px] font-bold text-[var(--m-ink)]">
                        Tổng quan kinh doanh
                    </h1>
                    <span className="m-stamp">LIVE</span>
                </div>

                {/* Bộ lọc */}
                <div className="mt-3 flex items-center gap-2.5">
                    <select
                        value={range}
                        onChange={(e) => setRange(e.target.value)}
                        className="m-select"
                        style={{ width: 'auto' }}
                    >
                        {RANGE_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                    </select>
                </div>

                <StockAlerts branchId={branchId} />

                {loading ? (
                    <div className="mt-4 m-card p-12 text-center text-sm text-[var(--m-ink-faint)]">
                        Đang tải số liệu...
                    </div>
                ) : (
                    <>
                        {/* Hàng 1: 5 chỉ số tiền */}
                        {/* UX 2026-10-26 (🟠18): mobile xếp lưới 2 cột — trước đây 5 ô flex-1 + truncate cắt số tiền thành "..." */}
                        <div className="mt-4 m-card grid grid-cols-2 sm:grid-cols-3 xl:flex xl:divide-x overflow-x-auto" style={{ borderColor: 'var(--m-line)' }}>
                            <StatCell label="Tiền hàng" value={fmtMoney(data?.gross_sales)} />
                            <StatCell label="Hoàn hủy" value={fmtMoney(data?.cancelled_total)} />
                            <StatCell label="Giảm giá" value={fmtMoney(data?.discount_total)} />
                            <StatCell label="Thuế phí" value={fmtMoney(data?.tax_total)} />
                            <StatCell label="Doanh thu" value={fmtMoney(data?.revenue)} hot />
                        </div>

                        {/* Hàng 2: thẻ thống kê */}
                        {/* Gói 55 p11af (P0-14): thêm thẻ Food cost % — báo đỏ khi vượt ngưỡng */}
                        {/* Gói 56: thêm thẻ Prime Cost % — báo đỏ khi >55% */}
                        <div className="mt-4 grid grid-cols-2 lg:grid-cols-6 gap-3">
                            <StatCard label="Khách hàng" value={fmtNum(data?.customers_count)} />
                            <StatCard label="Hóa đơn" value={fmtNum(data?.orders_count)} />
                            <StatCard label="TB món / hóa đơn" value={fmtNum(data?.avg_items_per_order)} />
                            <StatCard label="TB doanh thu / hóa đơn" value={fmtMoney(data?.avg_revenue_per_order)} />
                            <div className="m-card px-5 py-4">
                                <div className="m-kicker">Food cost %</div>
                                <div className={`mt-1.5 text-[26px] font-bold m-num ${
                                    (data?.food_cost_pct ?? 0) > foodCostAlertPct
                                        ? 'text-[var(--m-danger)]'
                                        : 'text-[var(--m-ink)]'
                                }`}>
                                    {data?.food_cost_pct !== null && data?.food_cost_pct !== undefined
                                        ? `${data.food_cost_pct}%`
                                        : 'N/A'}
                                </div>
                                {(data?.food_cost_pct ?? 0) > foodCostAlertPct && (
                                    <div className="mt-1 text-[12px] font-semibold text-[var(--m-danger)]">
                                        ⚠ Vượt ngưỡng {foodCostAlertPct}%
                                    </div>
                                )}
                                {data?.food_cost_value > 0 && (
                                    <div className="mt-1 text-[12px] text-[var(--m-ink-faint)]">
                                        Giá vốn: {fmtMoney(data.food_cost_value)}
                                    </div>
                                )}
                            </div>
                            {/* Gói 56: thẻ Prime Cost % — đỏ khi >55% */}
                            <div className="m-card px-5 py-4" title="Giá vốn hàng bán + chi phí nhân công">
                                <div className="m-kicker">Prime Cost %</div>
                                <div className={`mt-1.5 text-[26px] font-bold m-num ${
                                    (primeCostPct ?? 0) > 55
                                        ? 'text-[var(--m-danger)]'
                                        : 'text-[var(--m-ink)]'
                                }`}>
                                    {primeCostPct !== null && primeCostPct !== undefined
                                        ? `${primeCostPct}%`
                                        : 'N/A'}
                                </div>
                                {(primeCostPct ?? 0) > 55 && (
                                    <div className="mt-1 text-[12px] font-semibold text-[var(--m-danger)]">
                                        ⚠ Vượt ngưỡng 55%
                                    </div>
                                )}
                                <div className="mt-1 text-[12px] text-[var(--m-ink-faint)]">
                                    Giá vốn + nhân công
                                </div>
                            </div>
                        </div>

                        {/* Biểu đồ */}
                        <div className="mt-6 flex items-baseline gap-2">
                            <h2 className="m-kicker" style={{ fontSize: 13 }}>Doanh thu tổng hợp</h2>
                        </div>
                        <div className="mt-2.5 m-card p-5">
                            <div className="h-[340px]">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart
                                        data={data?.chart || []}
                                        margin={{ top: 10, right: 10, left: 10, bottom: 0 }}
                                    >
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E4E8F0" />
                                        <XAxis
                                            dataKey="label"
                                            tick={{ fontSize: 11, fill: '#9AA0B4' }}
                                            interval={range === 'today' ? 0 : 'preserveStartEnd'}
                                            tickLine={false}
                                            axisLine={{ stroke: '#E9E7DD' }}
                                        />
                                        <YAxis
                                            tick={{ fontSize: 11, fill: '#9AA0B4' }}
                                            tickFormatter={(v) => v >= 1000000 ? `${(v / 1000000).toFixed(1)}tr` : `${Math.round(v / 1000)}k`}
                                            tickLine={false}
                                            axisLine={false}
                                            width={60}
                                        />
                                        <Tooltip
                                            formatter={(v) => [`${Number(v).toLocaleString('vi-VN')} đ`, 'Doanh thu']}
                                            labelStyle={{ fontWeight: 600 }}
                                            contentStyle={{ fontSize: 13, borderRadius: 2, border: '1px solid #E4E8F0' }}
                                        />
                                        <Bar dataKey="revenue" fill="#24305E" radius={[4, 4, 0, 0]} maxBarSize={42} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                            <div className="mt-3 flex items-center justify-center gap-2 text-[13px] text-[var(--m-ink-soft)]">
                                <span className="w-3.5 h-3.5 rounded inline-block" style={{ background: '#24305E' }} />
                                <span>
                                    Tổng doanh thu: <strong className="m-num">{fmtMoney(data?.revenue)}</strong>
                                </span>
                            </div>
                        </div>
                    </>
                )}
            </div>
        </AdminLayout>
    );
};

export default Dashboard;
