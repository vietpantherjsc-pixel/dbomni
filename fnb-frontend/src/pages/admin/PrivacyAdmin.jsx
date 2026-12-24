import React, { useEffect, useState } from 'react';
import axios from 'axios';
import AdminLayout from '../../components/layout/AdminLayout';
import { API } from '../../utils/api';
import { fmtDateTime } from '../../utils/format';
import { useAuth } from '../../contexts/AuthContext';
import { confirmInApp } from '../../utils/confirmInApp';

// Đợt 3 NĐ13 (2026-12-12) mục 3.5–3.6: hàng đợi "Yêu cầu quyền riêng tư"
// + màn "Dữ kiện quá hạn". Lá quyền customers.privacy.view (vào trang,
// menu + guard ở App.jsx/AdminLayout) và customers.privacy.edit (thao tác).
// Lỗi hiện câu tiếng Việt qua bộ sàng message ở utils/api.js.
// Vùng chạm Admin ≥40px (nút chính) / ≥36px (nút trong bảng), bo góc ≤2px.

const TYPE_LABEL = { delete_account: 'Xóa dữ liệu', data_export: 'Bản sao dữ liệu' };
const CHANNEL_LABEL = { mini_app: 'Mini App', phone: 'Điện thoại', in_store: 'Tại quán' };
const STATUS_LABEL = { pending: 'Đang chờ', processing: 'Đang xử lý', done: 'Đã hoàn tất', rejected: 'Đã từ chối' };
const STATUS_CLS = {
    pending: 'bg-amber-50 text-amber-700 border-amber-200',
    processing: 'bg-sky-50 text-sky-700 border-sky-200',
    done: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    rejected: 'bg-red-50 text-red-700 border-red-200',
};
const inputCls = 'min-h-[40px] px-3 py-2 text-[13px] border border-gray-300 rounded-[2px] focus:outline-none focus:border-[#24305E] bg-white';
const btnPrimary = 'min-h-[40px] px-4 py-2 bg-[#24305E] text-white text-[13px] font-medium rounded-[2px] hover:bg-[#1B2547] disabled:opacity-50';
const btnGhost = 'min-h-[40px] px-3 py-2 bg-gray-100 text-[13px] rounded-[2px] hover:bg-gray-200 disabled:opacity-50';
const btnRow = 'min-h-[36px] px-3 py-1.5 text-[12.5px] font-medium rounded-[2px] border disabled:opacity-50 whitespace-nowrap';

// Ngày làm việc đã trôi qua (trừ T7/CN) — dự phòng tính quá SLA khi
// server không trả cờ overdue; số ngày SLA lấy từ payload nếu có.
function businessDaysSince(iso) {
    if (!iso) return 0;
    const start = new Date(iso); const now = new Date();
    if (Number.isNaN(start.getTime())) return 0;
    let days = 0; const d = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    while (d < end) { d.setDate(d.getDate() + 1); const dow = d.getDay(); if (dow !== 0 && dow !== 6) days += 1; }
    return days;
}

export async function downloadCustomerExport(customerId, memberCode) {
    const res = await axios.get(`${API}/customers/${customerId}/data-export`, { responseType: 'blob' });
    const url = URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ban-sao-du-lieu-${memberCode || customerId}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
}

function Banner({ err, msg }) {
    return (
        <>
            {err && <div className="mb-3 px-3 py-2 text-[13px] font-medium text-red-700 bg-red-50 border border-red-200 rounded-[2px]">⚠ {err}</div>}
            {msg && <div className="mb-3 px-3 py-2 text-[13px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-[2px]">{msg}</div>}
        </>
    );
}

export function PrivacyRequests() {
    const { can } = useAuth();
    const canEdit = can('customers.privacy.edit');
    const [list, setList] = useState([]);
    const [slaDays, setSlaDays] = useState(7);
    const [status, setStatus] = useState('');
    const [type, setType] = useState('');
    const [err, setErr] = useState('');
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState('');
    const [showCreate, setShowCreate] = useState(false);
    const [form, setForm] = useState({ phone: '', type: 'delete_account', channel: 'phone' });
    const [rejectFor, setRejectFor] = useState(null);
    const [rejectReason, setRejectReason] = useState('');

    const load = async () => {
        try {
            const res = await axios.get(`${API}/privacy-requests`, { params: { status: status || undefined, type: type || undefined } });
            const d = res.data?.data;
            setList(Array.isArray(d) ? d : (d?.data || d?.requests || []));
            const sla = res.data?.sla_business_days ?? d?.sla_business_days ?? d?.privacy_sla_business_days;
            if (sla) setSlaDays(Number(sla));
            setErr('');
        } catch (e) { setErr(e.response?.data?.message || 'Không tải được danh sách yêu cầu.'); }
    };
    useEffect(() => { load(); }, [status, type]); // eslint-disable-line react-hooks/exhaustive-deps

    const create = async () => {
        if (!form.phone.trim()) { setErr('Nhập số điện thoại của khách (đã xác minh khớp hồ sơ) để tạo yêu cầu thay khách.'); return; }
        setBusy('create'); setErr(''); setMsg('');
        try {
            const res = await axios.post(`${API}/privacy-requests`, { phone: form.phone.trim(), type: form.type, channel: form.channel });
            const code = res.data?.data?.code || '';
            setMsg(`Đã tạo yêu cầu thay khách${code ? ` — mã ${code}` : ''}. Xác nhận miệng mã này cho khách nhé.`);
            setShowCreate(false);
            setForm({ phone: '', type: 'delete_account', channel: 'phone' });
            load();
        } catch (e) { setErr(e.response?.data?.message || 'Không tạo được yêu cầu.'); }
        finally { setBusy(''); }
    };

    const update = async (r, nextStatus) => {
        if (nextStatus === 'rejected' && !rejectReason.trim()) { setErr('Từ chối yêu cầu bắt buộc ghi lý do.'); return; }
        if (nextStatus === 'done' && r.type === 'delete_account') {
            const ok = await confirmInApp(`Hoàn tất yêu cầu xóa ${r.code || ''} sẽ ẩn danh hóa hồ sơ khách ${r.customer?.name || r.customer_name || ''} (mất điểm/hạng/coupon, không khôi phục được) và thu hồi mọi phiên đăng nhập. Tiếp tục?`);
            if (!ok) return;
        }
        setBusy(`${r.id}-${nextStatus}`); setErr(''); setMsg('');
        try {
            await axios.patch(`${API}/privacy-requests/${r.id}`, {
                status: nextStatus,
                reject_reason: nextStatus === 'rejected' ? rejectReason.trim() : undefined,
            });
            setMsg(`Đã cập nhật yêu cầu ${r.code || ''}: ${STATUS_LABEL[nextStatus]}.`);
            setRejectFor(null); setRejectReason('');
            load();
        } catch (e) { setErr(e.response?.data?.message || 'Không cập nhật được yêu cầu.'); }
        finally { setBusy(''); }
    };

    const exportCopy = async (r) => {
        const cid = r.customer_id || r.customer?.id;
        if (!cid) { setErr('Yêu cầu này không gắn hồ sơ khách để xuất bản sao.'); return; }
        setBusy(`export-${r.id}`); setErr('');
        try { await downloadCustomerExport(cid, r.customer?.member_code); }
        catch (e) { setErr('Không xuất được bản sao dữ liệu. Vui lòng thử lại.'); }
        finally { setBusy(''); }
    };

    const isOverdue = (r) => {
        if (['done', 'rejected'].includes(r.status)) return false;
        if (r.overdue != null) return !!r.overdue;
        if (r.is_overdue != null) return !!r.is_overdue;
        if (r.sla_overdue != null) return !!r.sla_overdue;
        return businessDaysSince(r.requested_at || r.created_at) > slaDays;
    };

    return (
        <AdminLayout>
            <div className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                        <h1 className="text-xl font-semibold text-gray-800">Yêu cầu quyền riêng tư</h1>
                        <p className="text-[13px] text-[#6b7280] mt-0.5">Yêu cầu xóa dữ liệu / bản sao dữ liệu của khách. Hoàn tất trong {slaDays} ngày làm việc.</p>
                    </div>
                    {canEdit && <button onClick={() => setShowCreate(!showCreate)} className={btnPrimary}>+ Tạo thay khách</button>}
                </div>
                <Banner err={err} msg={msg} />

                {showCreate && canEdit && (
                    <div className="bg-white border border-gray-200 rounded-[2px] p-4 mb-4">
                        <div className="text-[14px] font-semibold mb-1">Tạo yêu cầu thay khách (điện thoại / tại quán)</div>
                        <p className="text-[12.5px] text-gray-500 mb-3">Chỉ tạo sau khi xác minh số điện thoại khớp hồ sơ khách. Hệ thống ghi kênh tiếp nhận và người tiếp nhận.</p>
                        <div className="flex flex-wrap gap-2">
                            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Số điện thoại khách" inputMode="tel" className={`${inputCls} flex-1 min-w-[180px]`} />
                            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={inputCls}>
                                <option value="delete_account">Xóa dữ liệu</option>
                                <option value="data_export">Bản sao dữ liệu</option>
                            </select>
                            <select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })} className={inputCls}>
                                <option value="phone">Qua điện thoại</option>
                                <option value="in_store">Tại quán</option>
                            </select>
                            <button onClick={create} disabled={busy === 'create'} className={btnPrimary}>{busy === 'create' ? 'Đang tạo…' : 'Tạo yêu cầu'}</button>
                            <button onClick={() => setShowCreate(false)} className={btnGhost}>Hủy</button>
                        </div>
                    </div>
                )}

                <div className="flex flex-wrap gap-2 mb-4">
                    <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls} aria-label="Lọc trạng thái">
                        <option value="">Mọi trạng thái</option>
                        {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <select value={type} onChange={(e) => setType(e.target.value)} className={inputCls} aria-label="Lọc loại yêu cầu">
                        <option value="">Mọi loại</option>
                        {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                </div>

                <div className="bg-white rounded-[2px] shadow-sm overflow-x-auto">
                    <table className="w-full text-[13px] min-w-[860px]">
                        <thead>
                            <tr className="text-left text-gray-500 border-b border-gray-100">
                                <th className="px-4 py-3 font-medium">Mã yêu cầu</th>
                                <th className="px-3 py-3 font-medium">Khách</th>
                                <th className="px-3 py-3 font-medium">Loại</th>
                                <th className="px-3 py-3 font-medium">Kênh</th>
                                <th className="px-3 py-3 font-medium">Ngày yêu cầu</th>
                                <th className="px-3 py-3 font-medium">Trạng thái</th>
                                <th className="px-4 py-3 font-medium text-right">Thao tác</th>
                            </tr>
                        </thead>
                        <tbody>
                            {list.map((r) => {
                                const overdue = isOverdue(r);
                                const open = !['done', 'rejected'].includes(r.status);
                                return (
                                    <React.Fragment key={r.id}>
                                        <tr className={`border-b border-gray-50 ${overdue ? 'bg-red-50/60' : ''}`}>
                                            <td className="px-4 py-3 font-mono text-xs">{r.code || `PR${String(r.id).padStart(6, '0')}`}</td>
                                            <td className="px-3 py-3">
                                                <div className="font-medium">{r.customer?.name || r.customer_name || '—'}</div>
                                                <div className="text-xs text-gray-500">{r.customer?.phone || r.customer_phone || ''}{r.customer?.member_code ? ` · ${r.customer.member_code}` : ''}</div>
                                            </td>
                                            <td className="px-3 py-3">{TYPE_LABEL[r.type] || r.type}</td>
                                            <td className="px-3 py-3">{CHANNEL_LABEL[r.channel] || r.channel}</td>
                                            <td className="px-3 py-3 whitespace-nowrap">{fmtDateTime(r.requested_at || r.created_at)}
                                                {overdue && <div className="text-xs font-semibold text-red-600">⚠ Quá SLA {slaDays} ngày làm việc</div>}
                                            </td>
                                            <td className="px-3 py-3">
                                                <span className={`px-2 py-0.5 rounded-[2px] text-[11px] border ${STATUS_CLS[r.status] || 'bg-gray-50 text-gray-600 border-gray-200'}`}>{STATUS_LABEL[r.status] || r.status}</span>
                                                {r.status === 'rejected' && r.reject_reason && <div className="text-xs text-gray-500 mt-1">{r.reject_reason}</div>}
                                            </td>
                                            <td className="px-4 py-3">
                                                <div className="flex flex-wrap justify-end gap-1.5">
                                                    {canEdit && open && r.status === 'pending' && (
                                                        <button className={`${btnRow} border-sky-200 bg-sky-50 text-sky-700`} disabled={!!busy} onClick={() => update(r, 'processing')}>Nhận xử lý</button>
                                                    )}
                                                    {canEdit && open && (
                                                        <button className={`${btnRow} border-emerald-200 bg-emerald-50 text-emerald-700`} disabled={!!busy} onClick={() => update(r, 'done')}>
                                                            {r.type === 'delete_account' ? 'Duyệt xóa' : 'Hoàn tất'}
                                                        </button>
                                                    )}
                                                    {canEdit && open && (
                                                        <button className={`${btnRow} border-red-200 bg-red-50 text-red-700`} disabled={!!busy} onClick={() => { setRejectFor(rejectFor === r.id ? null : r.id); setRejectReason(''); }}>Từ chối</button>
                                                    )}
                                                    {r.type === 'data_export' && (
                                                        <button className={`${btnRow} border-gray-300 bg-white text-[#24305E]`} disabled={!!busy} onClick={() => exportCopy(r)}>
                                                            {busy === `export-${r.id}` ? 'Đang xuất…' : 'Xuất bản sao JSON'}
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                        {rejectFor === r.id && (
                                            <tr className="border-b border-gray-50 bg-red-50/40">
                                                <td colSpan={7} className="px-4 py-3">
                                                    <div className="flex flex-wrap gap-2 items-center">
                                                        <span className="text-[13px] font-medium text-red-700">Lý do từ chối (bắt buộc — chỉ khi có căn cứ giữ lại, vd tranh chấp đang xử lý):</span>
                                                        <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Ghi rõ lý do" className={`${inputCls} flex-1 min-w-[220px]`} />
                                                        <button className="min-h-[40px] px-4 py-2 bg-red-600 text-white text-[13px] font-medium rounded-[2px] disabled:opacity-50" disabled={!!busy || !rejectReason.trim()} onClick={() => update(r, 'rejected')}>Xác nhận từ chối</button>
                                                        <button className={btnGhost} onClick={() => setRejectFor(null)}>Hủy</button>
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                            {list.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">Chưa có yêu cầu nào.</td></tr>}
                        </tbody>
                    </table>
                </div>
            </div>
        </AdminLayout>
    );
}

export function PrivacyRetention() {
    const { can } = useAuth();
    const canEdit = can('customers.privacy.edit');
    const [overdue, setOverdue] = useState([]);
    const [held, setHeld] = useState([]);
    const [err, setErr] = useState('');
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState('');
    const [holdFor, setHoldFor] = useState(null);
    const [holdReason, setHoldReason] = useState('');

    const load = async () => {
        try {
            const res = await axios.get(`${API}/privacy/retention`);
            const d = res.data?.data || {};
            setOverdue(d.overdue || d.flagged || d.customers || (Array.isArray(d) ? d : []));
            setHeld(d.hold || d.held || d.on_hold || []);
            setErr('');
        } catch (e) { setErr(e.response?.data?.message || 'Không tải được danh sách dữ kiện quá hạn.'); }
    };
    useEffect(() => { load(); }, []);

    const setHold = async (c, hold) => {
        if (hold && !holdReason.trim()) { setErr('Đánh dấu giữ lại (hold) bắt buộc ghi lý do.'); return; }
        setBusy(`${c.id}-${hold}`); setErr(''); setMsg('');
        try {
            await axios.post(`${API}/privacy/hold`, { customer_id: c.id, hold, reason: hold ? holdReason.trim() : undefined });
            setMsg(hold ? `Đã đánh dấu giữ lại hồ sơ ${c.member_code || ''}.` : `Đã gỡ giữ lại hồ sơ ${c.member_code || ''}.`);
            setHoldFor(null); setHoldReason('');
            load();
        } catch (e) { setErr(e.response?.data?.message || 'Không cập nhật được trạng thái giữ lại.'); }
        finally { setBusy(''); }
    };

    const renderTable = (rows, isHeld) => (
        <div className="bg-white rounded-[2px] shadow-sm overflow-x-auto mb-5">
            <table className="w-full text-[13px] min-w-[760px]">
                <thead>
                    <tr className="text-left text-gray-500 border-b border-gray-100">
                        <th className="px-4 py-3 font-medium">Mã TV</th>
                        <th className="px-3 py-3 font-medium">Khách</th>
                        <th className="px-3 py-3 font-medium">Tương tác cuối</th>
                        <th className="px-3 py-3 font-medium">{isHeld ? 'Lý do giữ lại' : 'Gắn cờ quá hạn'}</th>
                        <th className="px-4 py-3 font-medium text-right">Thao tác</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((c) => (
                        <React.Fragment key={c.id}>
                            <tr className="border-b border-gray-50">
                                <td className="px-4 py-3 font-mono text-xs">{c.member_code || '—'}</td>
                                <td className="px-3 py-3">
                                    <div className="font-medium">{c.name || '—'}</div>
                                    <div className="text-xs text-gray-500">{c.phone || ''}</div>
                                </td>
                                <td className="px-3 py-3 whitespace-nowrap">{fmtDateTime(c.last_interaction_at || c.last_activity_at) || '—'}</td>
                                <td className="px-3 py-3">
                                    {isHeld
                                        ? <>{c.privacy_hold_reason || c.hold_reason || '—'}<div className="text-xs text-gray-500">{fmtDateTime(c.privacy_hold_at || c.hold_at)}</div></>
                                        : (fmtDateTime(c.retention_flagged_at || c.flagged_at) || '—')}
                                </td>
                                <td className="px-4 py-3 text-right">
                                    {canEdit && !isHeld && (
                                        <button className={`${btnRow} border-amber-200 bg-amber-50 text-amber-700`} disabled={!!busy}
                                            onClick={() => { setHoldFor(holdFor === c.id ? null : c.id); setHoldReason(''); }}>
                                            Đánh dấu giữ lại
                                        </button>
                                    )}
                                    {canEdit && isHeld && (
                                        <button className={`${btnRow} border-gray-300 bg-white text-[#24305E]`} disabled={!!busy} onClick={() => setHold(c, false)}>
                                            Gỡ giữ lại
                                        </button>
                                    )}
                                </td>
                            </tr>
                            {holdFor === c.id && !isHeld && (
                                <tr className="border-b border-gray-50 bg-amber-50/40">
                                    <td colSpan={5} className="px-4 py-3">
                                        <div className="flex flex-wrap gap-2 items-center">
                                            <span className="text-[13px] font-medium text-amber-700">Lý do giữ lại (bắt buộc — vd tranh chấp/khiếu nại đang xử lý):</span>
                                            <input value={holdReason} onChange={(e) => setHoldReason(e.target.value)} placeholder="Ghi rõ lý do" className={`${inputCls} flex-1 min-w-[220px]`} />
                                            <button className={btnPrimary} disabled={!!busy || !holdReason.trim()} onClick={() => setHold(c, true)}>Xác nhận giữ lại</button>
                                            <button className={btnGhost} onClick={() => setHoldFor(null)}>Hủy</button>
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </React.Fragment>
                    ))}
                    {rows.length === 0 && <tr><td colSpan={5} className="px-4 py-8 text-center text-gray-400">{isHeld ? 'Không có hồ sơ nào đang giữ lại.' : 'Không có hồ sơ quá hạn nào.'}</td></tr>}
                </tbody>
            </table>
        </div>
    );

    return (
        <AdminLayout>
            <div className="p-5">
                <h1 className="text-xl font-semibold text-gray-800">Dữ kiện quá hạn</h1>
                <p className="text-[13px] text-[#6b7280] mt-0.5 mb-4">
                    Hồ sơ không tương tác quá 24 tháng được gắn cờ ở kỳ quét tháng; kỳ sau vẫn không tương tác mới thì ẩn danh hóa.
                    Hồ sơ đánh dấu giữ lại (hold) được bỏ qua khi quét.
                </p>
                <Banner err={err} msg={msg} />
                <h2 className="text-[15px] font-semibold text-gray-800 mb-2">Quá hạn lưu trữ ({overdue.length})</h2>
                {renderTable(overdue, false)}
                <h2 className="text-[15px] font-semibold text-gray-800 mb-2">Đang giữ lại — privacy hold ({held.length})</h2>
                {renderTable(held, true)}
            </div>
        </AdminLayout>
    );
}
