import React, { useState, useEffect } from 'react';
import axios from 'axios';
import SearchInput from '../../components/SearchInput';
import { QRCodeSVG } from 'qrcode.react';
import AdminLayout from '../../components/layout/AdminLayout';
import { fmtDate, fmtDateTime } from '../../utils/format';
import DateInput from '../../components/DateInput';
import { API } from '../../utils/api';
import { confirmInApp } from '../../utils/confirmInApp'; // Spec mật khẩu khách §5.3/§7.4
import { useAuth } from '../../contexts/AuthContext'; // Form sửa thông tin khách (2026-11-07): cổng quyền customers.list.edit như các trang Admin khác
import TierIcon from '../../components/TierIcon'; // Bộ icon hạng V2 (2026-11-14)
import { downloadCustomerExport } from './PrivacyAdmin'; // Đợt 3 NĐ13: xuất bản sao từ chi tiết khách


// =====================================================================
// Gói 5 (2026-10-05): Khách hàng — tìm theo SĐT/tên/mã TV, thêm mới,
// chi tiết (điểm, hạng, tổng tiền, đơn hàng, lịch sử điểm), mã QR thành viên.
// =====================================================================
export default function Customers() {
    const [list, setList] = useState([]);
    const [loadErr, setLoadErr] = useState(false); // UX 2026-10-26 (🟠T1) — vòng bổ sung B: bổ sung khai báo bị thiếu (TESTER bắt hỏng lan)
    const [page, setPage] = useState(1);
    const [lastPage, setLastPage] = useState(1);
    const [search, setSearch] = useState('');
    // Spec CP-11 (2026-11-25, mục 2.6): bộ lọc Nguồn chuyển kênh (acq_source)
    const [acqFilter, setAcqFilter] = useState('');
    const [showAdd, setShowAdd] = useState(false);
    const [form, setForm] = useState({ name: '', phone: '', birthday: '', note: '', verbal_consent: false }); // Đợt 3 NĐ13 Đ-2: cam kết đồng ý miệng
    const [detail, setDetail] = useState(null);
    const [adjust, setAdjust] = useState({ change: '', note: '', manual_source: '' });
    // Spec mật khẩu khách §7.3/§5.3: email sửa trong modal + đếm ngược cửa sổ quầy.
    const [emailEdit, setEmailEdit] = useState('');
    // Form sửa thông tin khách (Đại Vương chốt 2026-11-07): PATCH /customers/{id}
    // đã có sẵn phía backend — form này chỉ bổ sung phía giao diện trong modal.
    const { can } = useAuth();
    const canManage = can('customers.list.edit');
    const [tiers, setTiers] = useState([]);
    const [showEdit, setShowEdit] = useState(false);
    const [editForm, setEditForm] = useState({ name: '', phone: '', birthday: '', note: '', membership_tier_id: '' });
    const [editErr, setEditErr] = useState('');
    const [editSaving, setEditSaving] = useState(false);
    const [nowTick, setNowTick] = useState(Date.now());
    useEffect(() => {
        const t = setInterval(() => setNowTick(Date.now()), 30000);
        return () => clearInterval(t);
    }, []);

    const fetchList = async (p = 1, s = search, acq = acqFilter) => {
        try {
            const res = await axios.get(`${API}/customers`, { params: { page: p, search: s, per_page: 20, acq_source: acq || undefined } });
            if (res.data?.success) {
                setList(res.data.data.data || []); setLoadErr(false);
                setPage(res.data.data.current_page || 1);
                setLastPage(res.data.data.last_page || 1);
            }
        } catch (err) { console.error('Lỗi tải khách hàng:', err); setLoadErr(true); } // UX 2026-10-26 (🟠T1)
    };
    // Danh sách hạng cho ô chọn trong form sửa (endpoint dùng chung với
    // trang Hạng thành viên / Khuyến mại).
    const fetchTiers = async () => {
        try {
            const res = await axios.get(`${API}/membership-tiers`);
            if (res.data?.success) setTiers(res.data.data || []);
        } catch (err) { console.error('Lỗi tải hạng thành viên:', err); }
    };
    useEffect(() => { fetchList(1, ''); fetchTiers(); }, []);

    const handleSearch = (e) => {
        e.preventDefault();
        fetchList(1, search);
    };

    const handleAdd = async () => {
        if (!form.name.trim() || !form.phone.trim()) return alert('Nhập tên và SĐT');
        if (!form.verbal_consent) return alert('Khách cần đồng ý miệng cho Daybreak lưu tên/SĐT để tích điểm — hỏi khách rồi tích ô cam kết trước khi tạo hồ sơ.');
        try {
            const res = await axios.post(`${API}/customers`, form);
            if (res.data?.success) {
                setShowAdd(false);
                setForm({ name: '', phone: '', birthday: '', note: '', verbal_consent: false });
                fetchList(1, '');
                alert(`Đã thêm khách hàng. Mã TV: ${res.data.data.member_code}`);
            }
        } catch (err) { alert(err.response?.data?.message || 'Thêm thất bại (SĐT có thể đã tồn tại)'); }
    };

    const openDetail = async (id) => {
        try {
            const res = await axios.get(`${API}/customers/${id}`);
            if (res.data?.success) {
                setDetail(res.data.data);
                setEmailEdit(res.data.data.email || '');
                setShowEdit(false);
                setEditErr('');
            }
        } catch (err) { alert('Tải chi tiết thất bại'); }
    };

    // Mở form sửa: đổ dữ liệu hiện tại của khách vào form.
    const openEdit = () => {
        if (!detail) return;
        setEditForm({
            name: detail.name || '',
            phone: detail.phone || '',
            birthday: detail.birthday ? String(detail.birthday).slice(0, 10) : '',
            note: detail.note || '',
            membership_tier_id: detail.membership_tier_id || '',
        });
        setEditErr('');
        setShowEdit(true);
    };

    // Lưu form sửa qua PATCH sẵn có. Lỗi 422 (SĐT trùng / sai định dạng)
    // hiện ngay tại form — không nuốt lỗi, không đóng form.
    const handleSaveEdit = async () => {
        if (!editForm.name.trim() || !editForm.phone.trim()) { setEditErr('Nhập tên và số điện thoại.'); return; }
        setEditSaving(true);
        setEditErr('');
        try {
            const res = await axios.patch(`${API}/customers/${detail.id}`, {
                name: editForm.name.trim(),
                phone: editForm.phone.trim(),
                birthday: editForm.birthday || null,
                note: editForm.note.trim() || null,
                membership_tier_id: editForm.membership_tier_id ? Number(editForm.membership_tier_id) : null,
            });
            if (res.data?.success) {
                // Delta TESTER §CI (2026-11-07): nạp lại chi tiết + danh sách
                // XONG mới đóng form và báo thành công — trước đây 2 lượt tải
                // chạy không chờ, modal/bảng thoáng hiện giá trị cũ rồi mới đúng.
                await openDetail(detail.id);
                await fetchList(page, search);
                setShowEdit(false);
                alert('Đã cập nhật thông tin khách hàng.');
            }
        } catch (err) {
            const data = err.response?.data;
            const firstFieldErr = data?.errors ? Object.values(data.errors).flat()[0] : '';
            setEditErr(firstFieldErr || data?.message || 'Lưu thông tin thất bại.');
        } finally { setEditSaving(false); }
    };

    // Spec mật khẩu §7.3: Admin sửa email (để trống = xóa; sửa ở Admin
    // không ghi email_added_at — server giữ nguyên mốc đó).
    const handleSaveEmail = async () => {
        try {
            const res = await axios.patch(`${API}/customers/${detail.id}`, { email: emailEdit.trim() || null });
            if (res.data?.success) {
                openDetail(detail.id);
                alert(emailEdit.trim() ? 'Đã lưu email.' : 'Đã xóa email.');
            }
        } catch (err) { alert(err.response?.data?.message || 'Lưu email thất bại (kiểm tra định dạng email)'); }
    };

    // Spec mật khẩu §5.3: mở cửa sổ hỗ trợ đặt mật khẩu tại quầy (15 phút).
    const handleOpenWindow = async () => {
        const ok = await confirmInApp(`Mở đặt mật khẩu tại quầy cho khách ${detail.name} (SĐT ${detail.phone})?\n\nCửa sổ hỗ trợ mở trong 15 phút. Nhân viên KHÔNG nhập hộ và không thấy mật khẩu của khách — khách tự đặt trên máy của mình.`);
        if (!ok) return;
        try {
            const res = await axios.post(`${API}/customers/${detail.id}/password-setup-window`);
            if (res.data?.success) {
                openDetail(detail.id);
                alert('Đã mở cửa sổ hỗ trợ 15 phút. Khách đặt mật khẩu trong Mini App → "Đặt mật khẩu tại quầy".');
            }
        } catch (err) { alert(err.response?.data?.message || 'Mở cửa sổ thất bại'); }
    };

    const handleCloseWindow = async () => {
        try {
            await axios.delete(`${API}/customers/${detail.id}/password-setup-window`);
            openDetail(detail.id);
        } catch (err) { alert(err.response?.data?.message || 'Đóng cửa sổ thất bại'); }
    };

    // Spec mật khẩu §7.4: cấp lại mã thành viên (mã cũ chết ngay).
    const handleRegenerate = async () => {
        const ok = await confirmInApp('Mã cũ sẽ ngừng hoạt động ngay. Chỉ cấp lại khi khách cần in thẻ mới.');
        if (!ok) return;
        try {
            const res = await axios.post(`${API}/customers/${detail.id}/regenerate-member-code`);
            if (res.data?.success) {
                openDetail(detail.id);
                alert(`Mã thành viên mới: ${res.data.data.member_code}\n\nMã cũ đã ngừng hoạt động.`);
            }
        } catch (err) { alert(err.response?.data?.message || 'Cấp lại mã thất bại'); }
    };

    // Đợt 4 mục A: mở khóa tay khóa mật khẩu lũy tiến của khách
    const handleUnlockCreds = async () => {
        const ok = await confirmInApp(`Mở khóa đăng nhập cho khách ${detail.name} (SĐT ${detail.phone})? Khách sẽ đăng nhập bằng mật khẩu lại được ngay.`);
        if (!ok) return;
        try {
            await axios.post(`${API}/customers/${detail.id}/unlock-credentials`);
            openDetail(detail.id);
            alert('Đã mở khóa đăng nhập cho khách.');
        } catch (err) { alert(err.response?.data?.message || 'Mở khóa thất bại'); }
    };

    const handleAdjust = async () => {
        const change = parseInt(adjust.change, 10);
        if (!change) return alert('Nhập số điểm (âm để trừ)');
        // N-4: nguồn ghi tay bắt buộc; 'Khác' bắt buộc ghi chú.
        if (!adjust.manual_source) return alert('Chọn nguồn điểm ghi tay');
        if (adjust.manual_source === 'other' && !adjust.note.trim()) return alert('Nguồn "Khác" cần ghi rõ lý do');
        try {
            const res = await axios.post(`${API}/customers/${detail.id}/adjust-points`, { change, note: adjust.note, manual_source: adjust.manual_source });
            if (res.data?.success) {
                setAdjust({ change: '', note: '', manual_source: '' });
                openDetail(detail.id);
                fetchList(page, search);
            }
        } catch (err) { alert(err.response?.data?.message || 'Điều chỉnh thất bại'); }
    };

    // Loyalty 2.0: thu hồi coupon trong ví (coupon đổi điểm → hoàn điểm về lô gốc)
    const handleRevokeCoupon = async (cp) => {
        if (!window.confirm(`Thu hồi coupon ${cp.code}?${cp.issue_trigger === 'points_exchange' ? ' Điểm đã đổi sẽ được hoàn về các lô gốc.' : ''}`)) return;
        try {
            const res = await axios.post(`${API}/customers/${detail.id}/coupons/${cp.id}/revoke`);
            if (res.data?.success) { alert(res.data.message); openDetail(detail.id); }
            else alert(res.data?.message || 'Thu hồi thất bại');
        } catch (err) { alert(err.response?.data?.message || 'Thu hồi thất bại'); }
    };

    return (
        <AdminLayout>
            <div className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                        <h1 className="text-xl font-semibold text-gray-800">Khách hàng</h1>
                        <p className="text-[13px] text-[#6b7280] mt-0.5">SĐT là mã định danh. Mã TV dùng cho QR quét tích điểm.</p>
                    </div>
                    <button onClick={() => setShowAdd(true)} className="px-4 py-2 bg-[#24305E] text-white text-[13px] font-medium rounded hover:bg-[#1B2547] shrink-0 whitespace-nowrap">
                        + Khách hàng
                    </button>
                </div>

                <form onSubmit={handleSearch} className="flex gap-2 mb-4">
                    <SearchInput value={search} onChange={(e) => setSearch(e.target.value)}
                        onSearch={() => fetchList(1, search)}
                        placeholder="Tìm theo SĐT / tên / mã TV..."
                        wrapperStyle={{ flex: 1, minWidth: 0 }}
                        className="w-full min-w-0 px-3 py-2 text-[13px] border border-gray-300 rounded focus:outline-none focus:border-[#24305E]" />
                    <button className="px-4 py-2 bg-gray-100 text-[13px] rounded hover:bg-gray-200 shrink-0">Tìm</button>
                    <select value={acqFilter} onChange={(e) => { setAcqFilter(e.target.value); fetchList(1, search, e.target.value); }}
                        className="px-3 py-2 text-[13px] border border-gray-300 rounded focus:outline-none focus:border-[#24305E] shrink-0" title="Lọc theo nguồn chuyển kênh">
                        <option value="">Nguồn: Tất cả</option>
                        <option value="SRCBAOBI">Từ sàn — QR bao bì (SRCBAOBI)</option>
                    </select>
                </form>

                <div className="bg-white rounded shadow-sm overflow-x-auto">
                    <table className="w-full text-[13px] min-w-[800px]">
                        <thead>
                            <tr className="text-left text-gray-500 border-b border-gray-100">
                                <th className="px-4 py-3 font-medium">Mã TV</th>
                                <th className="px-3 py-3 font-medium">Tên</th>
                                <th className="px-3 py-3 font-medium">SĐT</th>
                                <th className="px-3 py-3 font-medium">Email</th>
                                <th className="px-3 py-3 font-medium">Hạng</th>
                                <th className="px-3 py-3 font-medium">Nguồn</th>
                                <th className="px-3 py-3 font-medium text-right">Điểm</th>
                                <th className="px-3 py-3 font-medium text-right">Tổng đã mua</th>
                                <th className="px-4 py-3"></th>
                            </tr>
                        </thead>
                        <tbody>
                            {list.map((c) => (
                                <tr key={c.id} className="border-b border-gray-50 hover:bg-blue-50/40">
                                    <td className="px-4 py-3 font-mono text-xs">{c.member_code}</td>
                                    <td className="px-3 py-3 font-medium">{c.name}{c.oa_followed_at ? (<span className="ml-2 px-2 py-0.5 rounded-[2px] text-[11px] bg-sky-50 text-sky-700 border border-sky-200" title={`Đã quan tâm OA Daybreak từ ${new Date(c.oa_followed_at).toLocaleDateString('vi-VN')}`}>OA ✓</span>) : null}</td>
                                    <td className="px-3 py-3">{c.phone}</td>
                                    <td className="px-3 py-3">{c.email || '—'}</td>
                                    <td className="px-3 py-3"><span className="px-2 py-0.5 rounded-[2px] text-[11px] bg-violet-50 text-violet-700 border border-violet-200 inline-flex items-center gap-1">{c.tier?.name ? <TierIcon tier={c.tier.code || c.tier.name} size={13} /> : null}{c.tier?.name || '—'}</span></td>
                                    <td className="px-3 py-3">{c.acq_source ? (<span className="px-2 py-0.5 rounded-[2px] text-[11px] bg-emerald-50 text-emerald-700 border border-emerald-200">{c.acq_source}</span>) : '—'}</td>
                                    <td className="px-3 py-3 text-right font-bold text-amber-600">{Number(c.points).toLocaleString('vi-VN')}</td>
                                    <td className="px-3 py-3 text-right">{Number(c.total_spent).toLocaleString('vi-VN')}đ</td>
                                    <td className="px-4 py-3 text-right">
                                        <button onClick={() => openDetail(c.id)} className="m-act text-[#24305E] hover:underline">Chi tiết</button>
                                    </td>
                                </tr>
                            ))}
                            {list.length === 0 && <tr><td colSpan={9} className="px-4 py-10 text-center text-gray-400">{loadErr ? (<span style={{ color: 'var(--m-danger)' }}>⚠ Không tải được danh sách khách hàng.<button onClick={() => fetchList(page)} className="m-btn m-btn-ghost m-btn-sm" style={{ marginLeft: 8 }}>Thử lại</button></span>) : 'Chưa có khách hàng nào.'}</td></tr>}
                        </tbody>
                    </table>
                </div>

                {lastPage > 1 && (
                    <div className="flex justify-center gap-2 mt-4">
                        <button disabled={page <= 1} onClick={() => fetchList(page - 1, search)} className="px-3 py-1.5 border rounded text-[13px] disabled:opacity-40 min-h-[36px]">‹ Trước</button>
                        <span className="text-[13px] text-gray-500 py-1.5">{page} / {lastPage}</span>
                        <button disabled={page >= lastPage} onClick={() => fetchList(page + 1, search)} className="px-3 py-1.5 border rounded text-[13px] disabled:opacity-40 min-h-[36px]">Sau ›</button>
                    </div>
                )}

                {/* Modal thêm */}
                {showAdd && (
                    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={() => setShowAdd(false)}>
                        <div className="bg-white rounded-lg p-6 w-full max-w-[420px]" onClick={(e) => e.stopPropagation()}>
                            <h3 className="font-semibold mb-4">Thêm khách hàng</h3>
                            <div className="space-y-3">
                                <div><label className="text-xs text-gray-500">Tên *</label>
                                    <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                <div><label className="text-xs text-gray-500">SĐT * (định danh)</label>
                                    <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                <div><label className="text-xs text-gray-500">Sinh nhật</label>
                                    <DateInput value={form.birthday} onChange={(v) => setForm({ ...form, birthday: v })} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                <div><label className="text-xs text-gray-500">Ghi chú</label>
                                    <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                {/* Đợt 3 NĐ13 Đ-2: ô cam kết đồng ý miệng bắt buộc —
                                    chỉ tích khi đã hỏi khách; tiếp thị luôn tắt
                                    với khách tạo tay, khách tự bật trong app. */}
                                <label className="flex items-start gap-2 min-h-[44px] py-1 cursor-pointer text-[13px] text-gray-700">
                                    <input type="checkbox" checked={form.verbal_consent} onChange={(e) => setForm({ ...form, verbal_consent: e.target.checked })} className="mt-0.5 w-[18px] h-[18px] shrink-0" />
                                    <span>Khách đã đồng ý miệng cho Daybreak lưu tên/SĐT để tích điểm và chăm sóc <span className="text-gray-400">(bắt buộc — chưa hỏi khách thì không tạo hồ sơ)</span></span>
                                </label>
                            </div>
                            <div className="flex gap-2 mt-5">
                                <button onClick={handleAdd} className="px-4 py-2 bg-[#24305E] text-white text-[13px] font-medium rounded hover:bg-[#1B2547]">Lưu</button>
                                <button onClick={() => setShowAdd(false)} className="px-4 py-2 text-[13px] text-gray-500">Hủy</button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Modal chi tiết */}
                {detail && (
                    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={() => setDetail(null)}>
                        <div className="bg-white rounded-lg p-6 w-full max-w-[640px] max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                            <div className="flex justify-between items-start mb-4">
                                <div>
                                    <h3 className="font-semibold text-[16px]">{detail.name}</h3>
                                    <div className="text-[13px] text-gray-500">{detail.phone} · Mã TV: <span className="font-mono">{detail.member_code}</span></div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    {can('customers.privacy.view') && (
                                        <button onClick={() => downloadCustomerExport(detail.id, detail.member_code).catch(() => alert('Không xuất được bản sao dữ liệu. Vui lòng thử lại.'))} className="px-3 py-1.5 bg-gray-100 text-[13px] rounded-[2px] hover:bg-gray-200 whitespace-nowrap min-h-[36px]">Xuất bản sao dữ liệu</button>
                                    )}
                                    {canManage && !showEdit && (
                                        <button onClick={openEdit} className="px-3 py-1.5 bg-gray-100 text-[13px] rounded hover:bg-gray-200 whitespace-nowrap min-h-[36px]">Sửa thông tin</button>
                                    )}
                                    <button onClick={() => setDetail(null)} className="text-gray-400 hover:text-gray-600 text-xl">×</button>
                                </div>
                            </div>

                            <div className="flex gap-6 mb-5">
                                <div className="flex-1 grid grid-cols-2 gap-3 text-[13px]">
                                    <div className="bg-gray-50 rounded p-3"><div className="text-gray-500 text-xs">Hạng thành viên</div><div className="font-semibold text-violet-700 flex items-center gap-1.5">{detail.tier?.name ? <TierIcon tier={detail.tier.code || detail.tier.name} size={18} /> : null}{detail.tier?.name || '—'}</div></div>
                                    <div className="bg-gray-50 rounded p-3"><div className="text-gray-500 text-xs">Điểm hiện tại</div><div className="font-bold text-amber-600 text-lg">{Number(detail.points).toLocaleString('vi-VN')}</div></div>
                                    <div className="bg-gray-50 rounded p-3"><div className="text-gray-500 text-xs">Tổng đã mua</div><div className="font-semibold">{Number(detail.total_spent).toLocaleString('vi-VN')}đ</div></div>
                                    <div className="bg-gray-50 rounded p-3"><div className="text-gray-500 text-xs">Sinh nhật</div><div className="font-medium">{fmtDate(detail.birthday) || '—'}</div></div>
                                </div>
                                <div className="text-center">
                                    <QRCodeSVG value={detail.member_code} size={120} />
                                    <div className="text-[11px] text-gray-500 mt-1">QR tích điểm</div>
                                </div>
                            </div>

                            {/* Form sửa thông tin khách (Đại Vương chốt 2026-11-07):
                                đấu PATCH /customers/{id} sẵn có; email giữ cơ chế riêng ở mục dưới. */}
                            {showEdit && (
                                <div className="border-t pt-4 mb-4">
                                    <h4 className="font-medium text-[14px] mb-2">Sửa thông tin khách hàng</h4>
                                    <div className="grid grid-cols-2 gap-3">
                                        <div><label className="text-xs text-gray-500">Tên *</label>
                                            <input value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} maxLength={150} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                        <div><label className="text-xs text-gray-500">SĐT * (định danh)</label>
                                            <input value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} maxLength={20} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                        <div><label className="text-xs text-gray-500">Sinh nhật</label>
                                            <DateInput value={editForm.birthday} onChange={(v) => setEditForm({ ...editForm, birthday: v })} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                        <div><label className="text-xs text-gray-500">Hạng thành viên</label>
                                            <select value={editForm.membership_tier_id} onChange={(e) => setEditForm({ ...editForm, membership_tier_id: e.target.value })} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E] bg-white">
                                                <option value="">— Không gán hạng —</option>
                                                {tiers.map((t) => (<option key={t.id} value={t.id}>{t.name}</option>))}
                                            </select></div>
                                        <div className="col-span-2"><label className="text-xs text-gray-500">Ghi chú</label>
                                            <input value={editForm.note} onChange={(e) => setEditForm({ ...editForm, note: e.target.value })} maxLength={255} className="w-full mt-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" /></div>
                                    </div>
                                    {editErr && (
                                        <div className="mt-3 px-3 py-2 text-[13px] text-red-700 bg-red-50 border border-red-200 rounded">{editErr}</div>
                                    )}
                                    <div className="flex gap-2 mt-3">
                                        <button onClick={handleSaveEdit} disabled={editSaving} className="px-4 py-2 bg-[#24305E] text-white text-[13px] font-medium rounded hover:bg-[#1B2547] disabled:opacity-50">{editSaving ? 'Đang lưu...' : 'Lưu thông tin'}</button>
                                        <button onClick={() => { setShowEdit(false); setEditErr(''); }} className="px-4 py-2 text-[13px] text-gray-500">Hủy</button>
                                    </div>
                                    <p className="text-xs text-gray-400 mt-1">Gán hạng tay được bảo vệ khỏi tụt hạng tự động trong một cửa sổ đầy đủ (hệ thống tự ghi lịch sử hạng).</p>
                                </div>
                            )}

                            {/* Spec mật khẩu §7.3/§5.3/§7.4: email + cửa sổ quầy + cấp lại mã TV */}
                            <div className="border-t pt-4 mb-4">
                                <h4 className="font-medium text-[14px] mb-2">Email &amp; mật khẩu đăng nhập</h4>
                                <div className="flex gap-2 items-center">
                                    <input value={emailEdit} onChange={(e) => setEmailEdit(e.target.value)} placeholder="Email (không bắt buộc)" type="email" maxLength={150}
                                        className="flex-1 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" />
                                    <button onClick={handleSaveEmail} className="px-4 py-2 bg-[#24305E] text-white text-[13px] rounded hover:bg-[#1B2547] shrink-0 whitespace-nowrap">Lưu email</button>
                                </div>
                                <p className="text-xs text-gray-400 mt-1">Email tự nguyện — chỉ dùng cho thông báo bảo mật và hỗ trợ khôi phục tài khoản. Để trống rồi Lưu = xóa.</p>
                                <div className="flex gap-2 mt-3 flex-wrap items-center">
                                    {detail.password_setup_until && new Date(detail.password_setup_until).getTime() > nowTick ? (
                                        <>
                                            <span className="text-[13px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
                                                Cửa sổ đặt mật khẩu tại quầy đang mở — còn lại {Math.max(1, Math.ceil((new Date(detail.password_setup_until).getTime() - nowTick) / 60000))} phút
                                            </span>
                                            <button onClick={handleCloseWindow} className="px-4 py-2 bg-gray-100 text-[13px] rounded hover:bg-gray-200 shrink-0 whitespace-nowrap">Đóng cửa sổ</button>
                                        </>
                                    ) : (
                                        <button onClick={handleOpenWindow} className="px-4 py-2 bg-gray-800 text-white text-[13px] rounded hover:bg-gray-700 shrink-0 whitespace-nowrap">Mở đặt mật khẩu tại quầy</button>
                                    )}
                                    <button onClick={handleRegenerate} className="px-4 py-2 bg-gray-100 text-[13px] rounded hover:bg-gray-200 shrink-0 whitespace-nowrap">Cấp lại mã thành viên</button>
                                </div>
                                <p className="text-xs text-gray-400 mt-1">Cấp lại mã: mã cũ ngừng hoạt động ngay, chỉ cấp khi khách cần in thẻ mới.</p>
                                {detail.credential_locks?.password?.locked && (
                                    <div className="flex gap-2 mt-3 flex-wrap items-center">
                                        <span className="text-[13px] text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
                                            Đang khóa đăng nhập mật khẩu — còn {detail.credential_locks.password.remaining_minutes} phút (bậc {detail.credential_locks.password.level})
                                        </span>
                                        <button onClick={handleUnlockCreds} className="px-4 py-2 bg-emerald-700 text-white text-[13px] rounded hover:bg-emerald-800 shrink-0 whitespace-nowrap min-h-[36px]">Mở khóa đăng nhập</button>
                                    </div>
                                )}
                            </div>

                            <div className="border-t pt-4 mb-4">
                                <h4 className="font-medium text-[14px] mb-2">Điều chỉnh điểm thủ công</h4>
                                <div className="flex gap-2 flex-wrap">
                                    <input type="number" value={adjust.change} onChange={(e) => setAdjust({ ...adjust, change: e.target.value })}
                                        placeholder="+/- điểm" className="w-32 px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" />
                                    {/* N-4: nguồn ghi tay (bắt buộc) — tách dòng MK-2 theo nguồn */}
                                    <select value={adjust.manual_source} onChange={(e) => setAdjust({ ...adjust, manual_source: e.target.value })}
                                        className="px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E] bg-white">
                                        <option value="">— Chọn nguồn —</option>
                                        <option value="compensation">Đền bù lỗi quán</option>
                                        <option value="care_promo">Chăm sóc / khuyến mãi</option>
                                        <option value="balance_correction">Sửa sai số dư</option>
                                        <option value="other">Khác (cần ghi rõ lý do)</option>
                                    </select>
                                    <input value={adjust.note} onChange={(e) => setAdjust({ ...adjust, note: e.target.value })}
                                        placeholder="Lý do" className="flex-1 min-w-[140px] px-3 py-2 text-[13px] border rounded focus:outline-none focus:border-[#24305E]" />
                                    <button onClick={handleAdjust} className="px-4 py-2 bg-gray-800 text-white text-[13px] rounded hover:bg-gray-700">Áp dụng</button>
                                </div>
                            </div>

                            <div className="border-t pt-4 mb-4">
                                <h4 className="font-medium text-[14px] mb-2">Lịch sử điểm</h4>
                                {(detail.point_transactions || []).map((t) => (
                                    <div key={t.id} className="flex justify-between text-[13px] border-b border-gray-50 py-1.5">
                                        <span className="text-gray-600">{t.note || t.type} <span className="text-gray-400 text-xs">· {fmtDateTime(t.created_at)}</span></span>
                                        <span className={`font-bold ${t.change > 0 ? 'text-emerald-600' : 'text-red-600'}`}>{t.change > 0 ? '+' : ''}{t.change}</span>
                                    </div>
                                ))}
                                {(detail.point_transactions || []).length === 0 && <p className="text-xs text-gray-400">Chưa có giao dịch điểm.</p>}
                            </div>

                            {/* Loyalty 2.0: lô điểm còn hạn + lịch sử hạng + coupon ví */}
                            <div className="border-t pt-4 mb-4">
                                <h4 className="font-medium text-[14px] mb-2">Lô điểm (còn hạn dùng)</h4>
                                {(detail.point_lots || []).map((l) => (
                                    <div key={l.id} className="flex justify-between text-[13px] border-b border-gray-50 py-1.5">
                                        <span className="text-gray-600">Lô #{l.id} · {l.source_type === 'migration' ? 'Ân hạn chuyển đổi' : l.source_type === 'earn' ? 'Tích từ đơn' : l.source_type === 'referral' ? 'Giới thiệu' : 'Điều chỉnh'} <span className="text-gray-400 text-xs">· HSD {fmtDate(l.expires_at)}</span></span>
                                        <span className="font-bold text-amber-600">{Number(l.points_remaining).toLocaleString('vi-VN')} điểm</span>
                                    </div>
                                ))}
                                {(detail.point_lots || []).length === 0 && <p className="text-xs text-gray-400">Không có lô điểm nào còn điểm.</p>}
                            </div>

                            <div className="border-t pt-4 mb-4">
                                <h4 className="font-medium text-[14px] mb-2">Lịch sử hạng</h4>
                                {(detail.tier_logs || []).map((g) => (
                                    <div key={g.id} className="flex justify-between text-[13px] border-b border-gray-50 py-1.5">
                                        <span className="text-gray-600">{g.from_tier?.name || '—'} → <b>{g.to_tier?.name || '—'}</b> <span className="text-gray-400 text-xs">· {g.reason === 'earn_threshold' ? 'Đủ chi tiêu cửa sổ' : g.reason === 'window_drop' ? 'Tụt theo cửa sổ' : g.reason === 'manual' ? 'Admin gán tay' : 'Khởi tạo'} · {fmtDateTime(g.created_at)}</span></span>
                                        {g.window_spent != null && <span className="text-gray-500">{Number(g.window_spent).toLocaleString('vi-VN')}đ</span>}
                                    </div>
                                ))}
                                {(detail.tier_logs || []).length === 0 && <p className="text-xs text-gray-400">Chưa có biến động hạng.</p>}
                                {detail.tier_warning_at && <p className="text-xs text-red-600 mt-1">⚠ Đang trong diện nguy cơ tụt hạng từ {fmtDate(detail.tier_warning_at)}.</p>}
                            </div>

                            <div className="border-t pt-4 mb-4">
                                <h4 className="font-medium text-[14px] mb-2">Coupon trong ví</h4>
                                {(detail.coupons || []).map((cp) => (
                                    <div key={cp.id} className="flex justify-between items-center text-[13px] border-b border-gray-50 py-1.5">
                                        <span className="text-gray-600"><span className="font-mono font-medium">{cp.code}</span> <span className="text-gray-400 text-xs">· {cp.promotion?.name || ''} · {cp.status}{cp.issue_trigger === 'points_exchange' ? ' · đổi điểm' : ''}</span></span>
                                        {(cp.status === 'active' || cp.status === 'expired') && (
                                            <button onClick={() => handleRevokeCoupon(cp)} className="m-act text-red-500 hover:underline">Thu hồi{cp.issue_trigger === 'points_exchange' ? ' + hoàn điểm' : ''}</button>
                                        )}
                                    </div>
                                ))}
                                {(detail.coupons || []).length === 0 && <p className="text-xs text-gray-400">Chưa có coupon nào.</p>}
                            </div>

                            <div className="border-t pt-4">
                                <h4 className="font-medium text-[14px] mb-2">Đơn hàng đã mua</h4>
                                {(detail.orders || []).map((o) => (
                                    <div key={o.id} className="flex justify-between text-[13px] border-b border-gray-50 py-1.5">
                                        <span className="font-medium">{o.code} <span className="text-gray-400 text-xs">· {fmtDateTime(o.created_at)}</span></span>
                                        <span className="font-semibold">{Number(o.total_amount).toLocaleString('vi-VN')}đ</span>
                                    </div>
                                ))}
                                {(detail.orders || []).length === 0 && <p className="text-xs text-gray-400">Chưa có đơn hàng.</p>}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </AdminLayout>
    );
}
