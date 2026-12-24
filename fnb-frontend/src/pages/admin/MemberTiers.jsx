import React, { useState, useEffect } from 'react';
import axios from 'axios';
import AdminLayout from '../../components/layout/AdminLayout';
import TimeInput, { valid24 } from '../../components/TimeInput'; // Fix L1: ô giờ 24h tự chế (quy ước nhà)
import DateInput from '../../components/DateInput';
import { API } from '../../utils/api';
import TierIcon from '../../components/TierIcon'; // Bộ icon hạng V2 (2026-11-14)


// =====================================================================
// Gói 5 (2026-10-05): Thẻ thành viên — hạng + tỉ lệ tích điểm từng hạng.
// Loyalty 2.0 (2026-10-21): hạng theo CỬA SỔ TRƯỢT (ngưỡng lên/giữ), hệ số
// tích điểm theo hạng, giảm giá đổi điểm, cờ quyền lợi + khu Cấu hình
// Loyalty toàn cục (cửa sổ, HSD điểm, Double Days, coupon chào hạng).
// Khu "quy đổi điểm" cũ đã gỡ (điểm không còn trừ trực tiếp vào đơn).
// =====================================================================
// Nhãn các khóa cấu hình riêng của game Hứng Trân Châu (Admin Minigame)
const MG_GAME_LABELS = {
    mg_htc_duration_seconds: 'Thời lượng phiên (giây)', mg_htc_points_pearl: 'Điểm trân châu',
    mg_htc_points_leaf: 'Điểm lá trà', mg_htc_points_coffee: 'Điểm hạt cà phê',
    mg_htc_points_sun: 'Điểm mặt trời Daybreak', mg_htc_points_burnt: 'Điểm TRỪ khi hứng hạt cháy',
    mg_htc_max_misses: 'Số lần hụt tối đa', mg_htc_interval_start_ms: 'Nhịp rơi đầu phiên (ms)',
    mg_htc_interval_end_ms: 'Nhịp rơi cuối phiên (ms)', mg_htc_speed_min: 'Tốc độ rơi nhỏ nhất (px/s)',
    mg_htc_speed_max: 'Tốc độ rơi lớn nhất (px/s)', mg_htc_speed_gain_per_s: 'Tăng tốc mỗi giây (px/s)',
    mg_htc_ratio_pearl: 'Tỉ lệ trân châu (%)', mg_htc_ratio_leaf: 'Tỉ lệ lá trà (%)',
    mg_htc_ratio_coffee: 'Tỉ lệ hạt cà phê (%)', mg_htc_ratio_sun: 'Tỉ lệ mặt trời (%)',
    mg_htc_ratio_burnt: 'Tỉ lệ hạt cháy (%)',
};
const MG_FLAG_LABELS = {
    perfect_catch: 'Hứng hoàn hảo', streak_perfect: 'Chuỗi hoàn hảo', sun_ratio: 'Hứng mặt trời bất thường',
    score_mismatch: 'Điểm báo lệch >10%', fast_submit: 'Nộp sát biên thời lượng',
};
const BENEFITS = [
    ['birthday_bonus', 'Ưu đãi sinh nhật'],
    ['early_access_new_item', 'Thử món mới sớm'],
    ['tier_golden_hour', 'Giờ vàng theo hạng'],
    ['double_points_day', 'Ngày nhân đôi điểm'],
];
const EMPTY_FORM = {
    name: '', code: '', min_total_spent: 0, min_spent_window: 0, keep_spent_window: '',
    earn_per_amount: 10000, earn_points: 1, earn_multiplier: 1, points_discount_pct: 0,
    benefits: { birthday_bonus: false, early_access_new_item: false, tier_golden_hour: false, double_points_day: false },
    is_default: false, sort_order: 0, cover_url: '',
};
// Fix L1 (2026-10-21): Double Days dùng ô NGÀY + ô GIỜ 24h riêng (bỏ datetime-local).
// Giá trị lưu trong cfg là chuỗi "yyyy-MM-dd HH:mm" (hoặc ngày thuần từ cấu hình cũ).
const datePart = (v) => (v ? String(v).slice(0, 10) : '');
const timePart = (v, dflt) => {
    const s = String(v || '');
    return s.length >= 16 ? s.slice(11, 16) : dflt;
};

export default function MemberTiers() {
    const [tiers, setTiers] = useState([]);
    const [loadErr, setLoadErr] = useState(false); // UX 2026-10-26 (🟠T1)
    const [promotions, setPromotions] = useState([]);
    const [cfg, setCfg] = useState(null);
    // Chia tab (2026-11-01): 'tiers' mặc định; dữ liệu Minigame tải lười khi mở tab game lần đầu
    const [tab, setTab] = useState('tiers');
    const [mgLoaded, setMgLoaded] = useState(false);
    // Minigame (2026-11-01): thẻ cấu hình + vận hành đặt cạnh khu Loyalty
    const [mg, setMg] = useState(null);
    const [mgStats, setMgStats] = useState(null);
    const [mgSessions, setMgSessions] = useState([]);
    const [mgFlagged, setMgFlagged] = useState(true);
    const [showForm, setShowForm] = useState(false);
    // Phương án A (2026-11-25): trạng thái mở/đóng các mục gập — thuần
    // hiển thị, dữ kiện cấu hình nằm ở state riêng nên đóng gập không
    // làm mất giá trị khi lưu (payload dựng từ state, không từ DOM).
    const [foldRare, setFoldRare] = useState(false);
    const [foldRules, setFoldRules] = useState(false);
    const [foldHist, setFoldHist] = useState(false);
    const [foldChDetail, setFoldChDetail] = useState(false);
    const [editing, setEditing] = useState(null);
    const [form, setForm] = useState(EMPTY_FORM);

    const fetchData = async () => {
        try {
            const res = await axios.get(`${API}/membership-tiers`);
            if (res.data?.success) {
                setTiers(res.data.data); setLoadErr(false);
                if (res.data.loyalty_config) setCfg(res.data.loyalty_config);
            }
            const rp = await axios.get(`${API}/promotions`, { params: { per_page: 200 } });
            if (rp.data?.success) setPromotions(rp.data.data.data || rp.data.data || []);
        } catch (err) { console.error('Lỗi tải hạng:', err); setLoadErr(true); } // UX 2026-10-26 (🟠T1)
    };
    useEffect(() => { fetchData(); }, []);

    // Minigame: tải cấu hình + số liệu hôm nay + danh sách phiên
    const fetchMgSessions = async (flagged) => {
        try {
            const res = await axios.get(`${API}/admin/minigame/sessions`, { params: { flagged: flagged ? 1 : 0, page: 1 } });
            if (res.data?.success) setMgSessions(res.data.data.data || []);
        } catch { /* khu minigame lỗi không làm vỡ trang hạng */ }
    };
    const fetchMg = async () => {
        try {
            const [rc, rs] = await Promise.all([
                axios.get(`${API}/admin/minigame/config`),
                axios.get(`${API}/admin/minigame/stats`),
            ]);
            if (rc.data?.success) setMg(rc.data.data);
            if (rs.data?.success) setMgStats(rs.data.data);
        } catch { /* bỏ qua — trang hạng vẫn dùng bình thường */ }
        fetchMgSessions(true);
    };
    // Badge tab Minigame: chỉ gọi stats nhẹ lúc mở trang để hiện số phiên bị cờ
    useEffect(() => {
        axios.get(`${API}/admin/minigame/stats`).then((rs) => { if (rs.data?.success) setMgStats(rs.data.data); }).catch(() => {});
    }, []);
    // Tải lười: cấu hình + phiên của tab Minigame chỉ tải khi mở tab lần đầu
    useEffect(() => {
        if (tab === 'game' && !mgLoaded) { setMgLoaded(true); fetchMg(); }
    }, [tab, mgLoaded]);
    useEffect(() => { if (mgLoaded) fetchMgSessions(mgFlagged); }, [mgFlagged, mgLoaded]);

    const saveMg = async () => {
        try {
            const res = await axios.post(`${API}/admin/minigame/config`, { shared: mg.shared, games: mg.games });
            if (res.data?.success) { alert(res.data.message); setMg(res.data.data); }
        } catch (err) { alert(err.response?.data?.message || 'Lưu cấu hình Minigame thất bại'); }
    };

    const revokeMgSession = async (s) => {
        const reason = window.prompt(`Thu hồi điểm phiên #${s.id} (${s.customer?.name || ''} · +${s.reward_points} điểm)?\nNhập lý do thu hồi (bắt buộc):`);
        if (!reason || !reason.trim()) return;
        try {
            const res = await axios.post(`${API}/admin/minigame/sessions/${s.id}/revoke`, { reason: reason.trim() });
            if (res.data?.success) { alert(res.data.message); fetchMgSessions(mgFlagged); fetchMg(); }
        } catch (err) { alert(err.response?.data?.message || 'Thu hồi thất bại'); }
    };

    const resetForm = () => { setEditing(null); setForm(EMPTY_FORM); setShowForm(false); };

    const startEdit = (t) => {
        setEditing(t.id);
        setForm({
            name: t.name, code: t.code || '',
            min_total_spent: t.min_total_spent, min_spent_window: t.min_spent_window ?? 0,
            keep_spent_window: t.keep_spent_window ?? '',
            earn_per_amount: t.earn_per_amount, earn_points: t.earn_points,
            earn_multiplier: t.earn_multiplier ?? 1, points_discount_pct: t.points_discount_pct ?? 0,
            benefits: { ...EMPTY_FORM.benefits, ...(t.benefits || {}) },
            is_default: !!t.is_default, sort_order: t.sort_order, cover_url: t.cover_url || '',
        });
        setShowForm(true);
    };

    const handleSave = async () => {
        if (!form.name.trim()) return alert('Nhập tên hạng');
        try {
            const payload = {
                ...form,
                min_total_spent: Number(form.min_total_spent) || 0,
                min_spent_window: Number(form.min_spent_window) || 0,
                keep_spent_window: form.keep_spent_window === '' ? null : Number(form.keep_spent_window),
                earn_per_amount: Number(form.earn_per_amount) || 10000,
                earn_points: Number(form.earn_points) || 1,
                earn_multiplier: Number(form.earn_multiplier) || 1,
                points_discount_pct: Number(form.points_discount_pct) || 0,
                code: form.code.trim() || undefined,
                cover_url: form.cover_url?.trim() ? form.cover_url.trim() : null,
            };
            const res = editing
                ? await axios.patch(`${API}/membership-tiers/${editing}`, payload)
                : await axios.post(`${API}/membership-tiers`, payload);
            if (res.data?.success) { resetForm(); fetchData(); }
        } catch (err) { alert(err.response?.data?.message || 'Lưu thất bại'); }
    };

    const handleDelete = async (id) => {
        if (!window.confirm('Xóa hạng này?')) return;
        try {
            const res = await axios.delete(`${API}/membership-tiers/${id}`);
            if (res.data?.success) fetchData();
            else alert(res.data?.message || 'Xóa thất bại');
        } catch (err) { alert(err.response?.data?.message || 'Xóa thất bại'); }
    };

    const handleSaveCfg = async () => {
        // Fix L1: kiểm ô giờ 24h + khi BẬT sự kiện phải có đủ khoảng ngày
        const tStart = timePart(cfg.double_points_start, '00:00');
        const tEnd = timePart(cfg.double_points_end, '23:59');
        if ((tStart && !valid24(tStart)) || (tEnd && !valid24(tEnd))) {
            return alert('Giờ bắt đầu/kết thúc phải đúng định dạng 24h HH:MM (VD: 08:00, 23:59).');
        }
        if (cfg.double_points_enabled && (!datePart(cfg.double_points_start) || !datePart(cfg.double_points_end))) {
            return alert('Đã bật Double Days thì cần chọn đủ ngày bắt đầu và ngày kết thúc.');
        }
        try {
            const res = await axios.post(`${API}/membership-tiers/loyalty-config`, {
                ...cfg,
                tier_up_promotion_id: cfg.tier_up_promotion_id ? Number(cfg.tier_up_promotion_id) : null,
                // Fix L1: khóa MỚI double_points_* (backend ghi khóa mới + xóa khóa cũ)
                double_points_enabled: !!cfg.double_points_enabled,
                double_points_start: datePart(cfg.double_points_start) ? `${datePart(cfg.double_points_start)} ${tStart}` : null,
                double_points_end: datePart(cfg.double_points_end) ? `${datePart(cfg.double_points_end)} ${tEnd}` : null,
                double_points_multiplier: cfg.double_points_multiplier === '' || cfg.double_points_multiplier === null || cfg.double_points_multiplier === undefined ? null : Number(cfg.double_points_multiplier),
                // Hệ số theo từng kênh (2026-11-04): chỉ gửi khóa mới; khóa
                // cũ để undefined để JSON bỏ qua — backend giữ nguyên làm dữ
                // liệu trơ, không ghi đè.
                points_channel_multiplier_enabled: !!cfg.points_channel_multiplier_enabled,
                points_channel_rules: cfg.points_channel_rules || {},
                points_channel_default_factor: cfg.points_channel_default_factor === '' || cfg.points_channel_default_factor === null || cfg.points_channel_default_factor === undefined ? null : Number(cfg.points_channel_default_factor),
                points_platform_multiplier: undefined,
                points_own_channels: undefined,
            });
            if (res.data?.success) { alert(res.data.message); if (res.data.loyalty_config) setCfg(res.data.loyalty_config); }
        } catch (err) { alert(err.response?.data?.message || 'Lưu thất bại'); }
    };

    const inp = 'w-full mt-1 px-3 py-2 text-[13px] border rounded-lg focus:outline-none focus:border-[#24305E]';
    // Phương án A (2026-11-25): ô số theo cỡ nội dung (64/88/124px), canh
    // phải + tabular-nums; ô chọn ngày/giờ cùng chiều cao 38px.
    const inpNum = (w) => `${w} px-2.5 py-2 text-[13px] text-right tabular-nums border rounded-lg focus:outline-none focus:border-[#24305E] disabled:bg-gray-50 disabled:text-gray-400`;
    const inpPick = (w) => `${w} px-2.5 py-2 text-[13px] border rounded-lg focus:outline-none focus:border-[#24305E] bg-white disabled:bg-gray-50 disabled:text-gray-400`;
    const num = (v) => Number(v || 0).toLocaleString('vi-VN');
    // Khuôn trình bày Phương án A — hàm render gọi thẳng (không phải
    // component con, tránh dựng lại làm mất focus khi gõ).
    const unitChip = (u) => (
        <span className="inline-flex items-center justify-center min-w-[52px] px-2 h-[26px] rounded-md bg-gray-100 text-gray-500 text-[11.5px] font-semibold whitespace-nowrap">{u}</span>
    );
    // Chuẩn bố cục thẻ cấu hình (2026-12-16): nhãn cố định 220px, cụm ô nhập
    // + chip đơn vị ngay cạnh nhãn; mobile xếp dọc nhãn trên ô dưới.
    const numRow = (label, input, unit) => (
        <div className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
            <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">{label}</label>
            <span className="inline-flex items-center gap-1.5 flex-nowrap shrink-0">{input}{unit ? unitChip(unit) : null}</span>
        </div>
    );
    const txtRow = (label, input) => (
        <div className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
            <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">{label}</label>
            <span className="w-full max-w-[320px] min-w-0 [&>*]:mt-0">{input}</span>
        </div>
    );
    const switchCtl = (checked, onChange, disabled) => (
        <button type="button" role="switch" aria-checked={!!checked} disabled={disabled}
            onClick={() => onChange(!checked)}
            className={`relative shrink-0 w-12 h-[26px] rounded-full transition-colors ${checked ? 'bg-[#24305E]' : 'bg-gray-300'} ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
            <span className={`absolute top-[3px] w-5 h-5 rounded-full bg-white shadow transition-all ${checked ? 'left-[25px]' : 'left-[3px]'}`} />
        </button>
    );
    const switchRow = (label, checked, onChange, disabled) => (
        <div className="flex items-center gap-3 min-h-[40px]">
            <span className="text-[13px] font-medium text-gray-700 sm:w-[220px] sm:shrink-0">{label}</span>
            {switchCtl(checked, onChange, disabled)}
        </div>
    );
    const foldHead = (open, setOpen, title, sub) => (
        <button type="button" onClick={() => setOpen(!open)} className="w-full flex items-center justify-between gap-3 min-h-[44px] text-left">
            <span>
                <span className="block text-[14px] font-semibold text-gray-800">{title}</span>
                {sub ? <span className="block text-[12px] text-gray-400 mt-0.5">{sub}</span> : null}
            </span>
            <span className="text-gray-400 text-[18px] leading-none shrink-0">{open ? '▾' : '▸'}</span>
        </button>
    );
    const saveBtn = (onClick, text) => (
        <button onClick={onClick} className="mt-4 px-4 min-h-[40px] bg-[#24305E] text-white text-[13px] font-medium rounded-lg hover:bg-[#1B2547]">{text}</button>
    );
    // Bố cục 2 cột thẻ hẹp (phán 2026-12-19): thẻ cấu hình xếp lưới 2 cột
    // desktop, hết trống một bên; bảng rộng giữ toàn bề ngang (wideCardCls).
    const cardCls = 'bg-white border border-gray-200 rounded-[2px] p-4 min-w-0';
    const wideCardCls = cardCls + ' xl:col-span-2';
    const cardGridCls = 'grid grid-cols-1 xl:grid-cols-2 gap-4 items-start';
    // Nhãn trạng thái Double Days: suy từ chính cấu hình đang hiển thị,
    // theo ngày lịch của thiết bị (không gọi API mới).
    const ddStatus = (() => {
        if (!cfg || !cfg.double_points_enabled) return null;
        const s = datePart(cfg.double_points_start);
        const e = datePart(cfg.double_points_end);
        if (!s || !e) return null;
        const now = new Date();
        const t0 = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const fmtD = (d) => { const p = d.split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d; };
        if (t0 < s) return { text: `Sắp tới — bắt đầu ${fmtD(s)}`, cls: 'bg-gray-100 text-gray-600' };
        if (t0 > e) return { text: 'Đã hết hạn', cls: 'bg-red-50 text-red-600' };
        const days = Math.round((new Date(`${e}T00:00:00`) - new Date(`${t0}T00:00:00`)) / 86400000);
        return { text: `Đang chạy — còn ${days} ngày`, cls: 'bg-emerald-50 text-emerald-700' };
    })();

    // Bảng quy tắc theo kênh (2026-11-04, spec mục 4): dòng sinh từ
    // points_channels (backend). F1b (2026-11-05): backend đã khử trùng
    // alias online -> zalo ngay ở nguồn nên danh sách chỉ còn 1 dòng zalo;
    // khối gộp zalo/online phía dưới chỉ còn là lưới an toàn cho dữ liệu
    // cấu hình cũ (quy tắc lưu dưới khóa 'online' được backend gập về
    // 'zalo' khi đọc). Kênh có trong price_lists mà chưa có quy tắc thì
    // hiển thị với hệ số mặc định, lưu lần đầu sẽ thành quy tắc riêng;
    // quy tắc của kênh không còn trong danh sách vẫn giữ 1 dòng để không
    // mất cấu hình.
    const CH_CAT_LABEL = { store: 'Tại quán', online: 'Online', partner: 'Đối tác' };
    const channelRows = () => {
        if (!cfg) return [];
        const rules = cfg.points_channel_rules || {};
        const rows = [];
        const seen = new Set();
        for (const s of (cfg.points_channels || [])) {
            const code = String(s.code || '').toLowerCase();
            if (!code || seen.has(code)) continue;
            if (code === 'zalo' || code === 'online') {
                seen.add('zalo'); seen.add('online');
                rows.push({ codes: ['zalo', 'online'], name: 'Zalo Mini App (zalo/online)', category: 'online' });
            } else {
                seen.add(code);
                rows.push({ codes: [code], name: s.name || code, category: s.category || '' });
            }
        }
        for (const code of Object.keys(rules)) {
            if (!seen.has(String(code).toLowerCase())) {
                seen.add(String(code).toLowerCase());
                rows.push({ codes: [String(code).toLowerCase()], name: String(code).toLowerCase(), category: '' });
            }
        }
        return rows;
    };
    const ruleForRow = (row) => {
        const rules = cfg.points_channel_rules || {};
        for (const code of row.codes) {
            if (rules[code]) return rules[code];
        }
        return { enabled: true, factor: cfg.points_channel_default_factor ?? 0.5 };
    };
    const setRowRule = (row, patch) => {
        const rules = { ...(cfg.points_channel_rules || {}) };
        for (const code of row.codes) {
            const cur = rules[code] || { enabled: true, factor: cfg.points_channel_default_factor ?? 0.5 };
            rules[code] = { ...cur, ...patch };
        }
        setCfg({ ...cfg, points_channel_rules: rules });
    };

    return (
        <AdminLayout>
            <div className="p-5">
                <div className="flex items-center justify-between mb-1">
                    <h1 className="text-xl font-semibold text-gray-800">Thẻ thành viên</h1>
                    <button onClick={() => { setTab('tiers'); resetForm(); setShowForm(true); }} className="px-4 min-h-[40px] bg-[#24305E] text-white text-[13px] font-medium rounded-lg hover:bg-[#1B2547]">
                        + Hạng mới
                    </button>
                </div>
                <p className="text-[13px] text-[#6b7280] mb-4">Loyalty 2.0: hạng xét theo chi tiêu trong cửa sổ trượt; điểm chỉ dùng đổi coupon tại Cửa hàng điểm trên Mini App.</p>

                <div className="flex gap-1 border-b-2 border-gray-200 mb-4 overflow-x-auto" role="tablist">
                    <button role="tab" onClick={() => setTab('tiers')} className={`px-4 text-[14px] font-semibold whitespace-nowrap min-h-[46px] border-b-[3px] -mb-[2px] ${tab === 'tiers' ? 'text-[#24305E] border-[#24305E]' : 'text-gray-500 border-transparent'}`}>🎖 Hạng & tích điểm</button>
                    <button role="tab" onClick={() => setTab('game')} className={`px-4 text-[14px] font-semibold whitespace-nowrap min-h-[46px] border-b-[3px] -mb-[2px] flex items-center gap-2 ${tab === 'game' ? 'text-[#24305E] border-[#24305E]' : 'text-gray-500 border-transparent'}`}>
                        🧋 Minigame
                        {mgStats?.flagged > 0 && <span className="px-2 py-0.5 rounded-[2px] text-[11px] bg-red-600 text-white font-bold">{mgStats.flagged} phiên bị cờ</span>}
                    </button>
                </div>

                {tab === 'tiers' && cfg && (<>

                <div className="bg-white border border-gray-200 rounded-xl mb-4 overflow-hidden">
                    <h3 className="font-semibold text-[14px] px-4 pt-4 pb-2">Các hạng thành viên</h3>
                    {loadErr && (<div style={{ color: 'var(--m-danger)', fontSize: 13, margin: '0 16px 10px' }}>⚠ Không tải được danh sách hạng thành viên.<button onClick={fetchData} className="m-btn m-btn-ghost m-btn-sm" style={{ marginLeft: 8 }}>Thử lại</button></div>)}
                    <div className="overflow-x-auto">
                    <table className="w-full text-[13px] min-w-[900px] tabular-nums">
                        <thead>
                            <tr className="text-left text-gray-500 border-b border-gray-100">
                                <th className="px-4 py-3 font-medium">Thẻ thành viên</th>
                                <th className="px-3 py-3 font-medium text-right">Ngưỡng lên (cửa sổ)</th>
                                <th className="px-3 py-3 font-medium text-right">Ngưỡng giữ</th>
                                <th className="px-3 py-3 font-medium text-right">Tỷ lệ tích điểm</th>
                                <th className="px-3 py-3 font-medium text-right">Hệ số</th>
                                <th className="px-3 py-3 font-medium text-right">Giảm giá đổi điểm</th>
                                <th className="px-3 py-3 font-medium text-right">Số thành viên</th>
                                <th className="px-4 py-3 text-right">Thao tác</th>
                            </tr>
                        </thead>
                        <tbody>
                            {tiers.map((t) => (
                                <tr key={t.id} className="border-b border-gray-50 hover:bg-blue-50/40">
                                    <td className="px-4 py-3">
                                        <span className="inline-flex items-center gap-2"><TierIcon tier={t.code || t.name} size={24} /><span className="text-[#24305E] font-medium">{t.name}</span></span>
                                        {t.is_default && <span className="ml-2 px-2 py-0.5 rounded-[2px] text-[11px] bg-gray-100 text-gray-600">Mặc định</span>}
                                        {t.code && <div className="text-[11px] text-gray-400">{t.code}</div>}
                                    </td>
                                    <td className="px-3 py-3 text-right">{num(t.min_spent_window)}đ</td>
                                    <td className="px-3 py-3 text-right">{t.keep_spent_window != null ? `${num(t.keep_spent_window)}đ` : `${num((t.min_spent_window || 0) * 0.5)}đ (50%)`}</td>
                                    <td className="px-3 py-3 text-right">{num(t.earn_per_amount)}đ = {t.earn_points} điểm</td>
                                    <td className="px-3 py-3 text-right">×{Number(t.earn_multiplier ?? 1)}</td>
                                    <td className="px-3 py-3 text-right">{(t.points_discount_pct ?? 0) > 0 ? `−${t.points_discount_pct}%` : '—'}</td>
                                    <td className="px-3 py-3 text-right">{t.customers_count ?? 0}</td>
                                    <td className="px-4 py-3 text-right whitespace-nowrap">
                                        <button onClick={() => startEdit(t)} className="px-3 min-h-[36px] rounded-lg border border-gray-200 text-[#24305E] hover:bg-gray-50 mr-2">Sửa</button>
                                        <button onClick={() => handleDelete(t.id)} className="px-3 min-h-[36px] rounded-lg border border-red-200 text-red-500 hover:bg-red-50">Xóa</button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    </div>
                </div>

                <div className={cardGridCls}>
                {showForm && (
                    <div className={cardCls}>
                        <h3 className="font-semibold text-[14px] mb-3">{editing ? 'Sửa hạng' : 'Thêm hạng mới'}</h3>
                        <div className="grid grid-cols-1 gap-y-1.5">
                            {txtRow('Tên hạng *', <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="VD: Bình Minh" className={inp} />)}
                            {txtRow('Mã nội bộ (không dấu, duy nhất)', <input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="VD: binh_minh" className={inp} />)}
                            {numRow('Thứ tự', <input type="number" min="0" value={form.sort_order} onChange={(e) => setForm({ ...form, sort_order: e.target.value })} className={inpNum('w-16')} />)}
                            {numRow('Ngưỡng LÊN hạng — chi tiêu trong cửa sổ', <input type="number" min="0" value={form.min_spent_window} onChange={(e) => setForm({ ...form, min_spent_window: e.target.value })} className={inpNum('w-[124px]')} />, 'đ')}
                            {numRow('Ngưỡng GIỮ hạng — trống = 50% ngưỡng lên', <input type="number" min="0" value={form.keep_spent_window} onChange={(e) => setForm({ ...form, keep_spent_window: e.target.value })} placeholder="50% ngưỡng lên" className={inpNum('w-[124px]')} />, 'đ')}
                            {numRow('Hệ số tích điểm của hạng', <input type="number" min="0" step="0.5" value={form.earn_multiplier} onChange={(e) => setForm({ ...form, earn_multiplier: e.target.value })} className={inpNum('w-16')} />)}
                            {numRow('Giảm giá đổi điểm', <input type="number" min="0" max="100" value={form.points_discount_pct} onChange={(e) => setForm({ ...form, points_discount_pct: e.target.value })} className={inpNum('w-16')} />, '%')}
                            {switchRow('Hạng mặc định (khách mới)', !!form.is_default, (v) => setForm({ ...form, is_default: v }))}
                            <div className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
                                <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">Cứ bao nhiêu đồng → được bao nhiêu điểm (mốc cơ sở)</label>
                                <span className="inline-flex items-center gap-1.5 flex-nowrap shrink-0">
                                    <input type="number" min="1" value={form.earn_per_amount} onChange={(e) => setForm({ ...form, earn_per_amount: e.target.value })} className={inpNum('w-[124px]')} />
                                    {unitChip('đ')}
                                    <span className="text-gray-400 px-0.5">→</span>
                                    <input type="number" min="1" value={form.earn_points} onChange={(e) => setForm({ ...form, earn_points: e.target.value })} className={inpNum('w-16')} />
                                    {unitChip('điểm')}
                                </span>
                            </div>
                        </div>
                        <div className="mt-3">
                            <div className="text-[13px] text-gray-600 mb-1.5">Quyền lợi hiển thị (bảng lợi ích trên Mini App)</div>
                            <div className="flex flex-wrap gap-4">
                                {BENEFITS.map(([key, label]) => (
                                    <label key={key} className="flex items-center gap-2 text-[13px] min-h-[36px]">
                                        <input type="checkbox" checked={!!form.benefits[key]}
                                            onChange={(e) => setForm({ ...form, benefits: { ...form.benefits, [key]: e.target.checked } })}
                                            className="accent-[#24305E] w-4 h-4" />
                                        {label}
                                    </label>
                                ))}
                            </div>
                        </div>
                        <div className="mt-3">
                            <div className="text-[13px] text-gray-600 mb-1.5">Ảnh bìa trang Tài khoản (hiện trên Mini App theo hạng của khách)</div>
                            {form.cover_url ? (
                                <img src={form.cover_url} alt="Ảnh bìa hạng" className="w-full max-w-[480px] rounded-md border border-gray-200 object-cover" style={{ aspectRatio: '12/5' }} />
                            ) : (
                                <div className="w-full max-w-[480px] rounded-md border border-dashed border-gray-300 text-gray-400 text-[12.5px] flex items-center justify-center" style={{ aspectRatio: '12/5' }}>Chưa có ảnh bìa — Mini App sẽ dùng bìa hạng mặc định (Ban Mai)</div>
                            )}
                            <div className="flex items-center gap-3 mt-2">
                                <label className="px-3 min-h-[36px] inline-flex items-center bg-white border border-gray-300 text-[13px] rounded-md cursor-pointer hover:bg-gray-50">
                                    {form.cover_url ? 'Đổi ảnh bìa' : 'Tải ảnh bìa lên'}
                                    <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
                                        const file = e.target.files?.[0];
                                        e.target.value = '';
                                        if (!file) return;
                                        if (file.size > 1024 * 1024) return alert('File tối đa 1MB.');
                                        const fd = new FormData();
                                        fd.append('image', file);
                                        try {
                                            const res = await axios.post(`${API}/uploads/tier-cover`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
                                            const url = res.data?.data?.url;
                                            if (url) setForm({ ...form, cover_url: url });
                                        } catch (err) { alert(err.response?.data?.message || 'Tải ảnh thất bại'); }
                                    }} />
                                </label>
                                {form.cover_url && (
                                    <button type="button" onClick={() => setForm({ ...form, cover_url: '' })} className="m-act text-red-600 hover:underline">Xóa ảnh</button>
                                )}
                                <span className="text-[11px] text-gray-400">Chuẩn 1200×500 (tỉ lệ 12:5), jpg/png/webp ≤ 1MB. Ảnh khác tỉ lệ sẽ tự cắt giữa khi hiển thị. Bấm Cập nhật/Lưu để áp dụng.</span>
                            </div>
                        </div>
                        <div className="mt-3 pt-3 border-t border-gray-100">
                            {foldHead(foldHist, setFoldHist, 'Thông tin lịch sử', 'Trường chỉ để tham khảo quá khứ, không còn tác dụng vận hành.')}
                            {foldHist && numRow('Tiền tích lũy tối thiểu cũ', <input type="number" min="0" value={form.min_total_spent} onChange={(e) => setForm({ ...form, min_total_spent: e.target.value })} className={inpNum('w-[124px]')} />, 'đ')}
                        </div>
                        <div className="flex gap-2 mt-3">
                            <button onClick={handleSave} className="px-4 min-h-[40px] bg-[#24305E] text-white text-[13px] font-medium rounded-lg hover:bg-[#1B2547]">{editing ? 'Cập nhật' : 'Lưu'}</button>
                            <button onClick={resetForm} className="px-4 min-h-[40px] text-[13px] text-gray-500">Hủy</button>
                        </div>
                    </div>
                )}

                <div className={cardCls}>
                    <h3 className="font-semibold text-[14px] mb-2">Chính sách điểm & hạng</h3>
                    {numRow('Giá trị tham chiếu 1 điểm', <input type="number" min="0" value={cfg.points_point_value} onChange={(e) => setCfg({ ...cfg, points_point_value: e.target.value })} className={inpNum('w-[124px]')} />, 'đ')}
                    <div className="mt-2 mb-1 px-3 py-2 rounded-lg text-[12.5px] text-[#7A5B00]" style={{ background: '#FFF8E1', border: '1px solid #FFE0B2' }}>⚠️ Đổi con số này là định giá lại toàn bộ điểm khách đang giữ (nợ điểm của quán). Cân nhắc kỹ trước khi lưu.</div>
                    <div className="grid grid-cols-1 gap-y-1.5">
                        {numRow('Cửa sổ xét hạng', <input type="number" min="1" value={cfg.tier_window_days} onChange={(e) => setCfg({ ...cfg, tier_window_days: e.target.value })} className={inpNum('w-[88px]')} />, 'ngày')}
                        {numRow('Hạn dùng điểm', <input type="number" min="1" value={cfg.points_expire_months} onChange={(e) => setCfg({ ...cfg, points_expire_months: e.target.value })} className={inpNum('w-[88px]')} />, 'tháng')}
                    </div>
                    {saveBtn(handleSaveCfg, 'Lưu cấu hình')}
                </div>

                <div className={cardCls}>
                    <div className="flex flex-wrap items-center gap-2.5 mb-1">
                        <h3 className="font-semibold text-[14px]">Ngày nhân đôi điểm (Double Days)</h3>
                        {ddStatus && <span className={`px-2 py-0.5 rounded-[2px] text-[11.5px] font-semibold ${ddStatus.cls}`}>{ddStatus.text}</span>}
                    </div>
                    <p className="text-[12.5px] text-gray-400 mb-2">Áp cho hạng có quyền lợi "Ngày nhân đôi điểm".</p>
                    {switchRow('Bật sự kiện', !!cfg.double_points_enabled, (v) => setCfg({ ...cfg, double_points_enabled: v }))}
                    <div className="grid grid-cols-1 gap-y-1.5">
                        <div className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
                            <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">Bắt đầu</label>
                            <span className="inline-flex items-center gap-1.5 flex-nowrap shrink-0">
                                <DateInput value={datePart(cfg.double_points_start)} disabled={!cfg.double_points_enabled}
                                    onChange={(v) => setCfg({ ...cfg, double_points_start: v ? `${v} ${timePart(cfg.double_points_start, '00:00')}` : '' })} className={inpPick('w-[124px]')} />
                                <TimeInput value={timePart(cfg.double_points_start, '00:00')} disabled={!cfg.double_points_enabled}
                                    onChange={(v) => setCfg({ ...cfg, double_points_start: datePart(cfg.double_points_start) ? `${datePart(cfg.double_points_start)} ${v}` : cfg.double_points_start })} className={inpPick('w-[88px]')} />
                            </span>
                        </div>
                        <div className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
                            <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">Kết thúc</label>
                            <span className="inline-flex items-center gap-1.5 flex-nowrap shrink-0">
                                <DateInput value={datePart(cfg.double_points_end)} disabled={!cfg.double_points_enabled}
                                    onChange={(v) => setCfg({ ...cfg, double_points_end: v ? `${v} ${timePart(cfg.double_points_end, '23:59')}` : '' })} className={inpPick('w-[124px]')} />
                                <TimeInput value={timePart(cfg.double_points_end, '23:59')} disabled={!cfg.double_points_enabled}
                                    onChange={(v) => setCfg({ ...cfg, double_points_end: datePart(cfg.double_points_end) ? `${datePart(cfg.double_points_end)} ${v}` : cfg.double_points_end })} className={inpPick('w-[88px]')} />
                            </span>
                        </div>
                        {numRow('Hệ số nhân (VD: 2)', <input type="number" min="1" step="0.5" value={cfg.double_points_multiplier ?? ''} disabled={!cfg.double_points_enabled} onChange={(e) => setCfg({ ...cfg, double_points_multiplier: e.target.value })} className={inpNum('w-16')} />)}
                    </div>
                    <p className="text-[11px] text-gray-400 mt-2">Tắt công tắc = sự kiện ngưng ngay dù còn trong khoảng ngày. Giờ để mặc định: bắt đầu 00:00, kết thúc 23:59.</p>
                    {saveBtn(handleSaveCfg, 'Lưu cấu hình')}
                </div>

                <div className={cardCls}>
                    <h3 className="font-semibold text-[14px] mb-1">Hệ số tích điểm theo từng kênh</h3>
                    <p className="text-[12.5px] text-gray-400 mb-2">Mỗi kênh có hệ số riêng; kênh bị tắt tích điểm thì được 0 điểm. Chi tiết luật ở mục gập bên dưới bảng.</p>
                    {switchRow('Bật chênh lệch theo kênh', !!cfg.points_channel_multiplier_enabled, (v) => setCfg({ ...cfg, points_channel_multiplier_enabled: v }))}
                    <div className="overflow-x-auto">
                        <table className="w-full text-[13px] border-collapse min-w-[520px]">
                            <thead><tr className="text-left text-gray-500 border-b">
                                <th className="py-2 pr-2 font-medium">Kênh</th>
                                <th className="py-2 pr-2 font-medium">Tích điểm</th>
                                <th className="py-2 font-medium">Hệ số</th>
                            </tr></thead>
                            <tbody>
                                {channelRows().map((row) => {
                                    const rule = ruleForRow(row);
                                    return (
                                        <tr key={row.codes.join('/')} className="border-b border-gray-100">
                                            <td className="py-2 pr-2">
                                                <div className="font-medium text-gray-800">{row.name}</div>
                                                <div className="text-[11px] text-gray-400">{row.codes.join(' / ')}{row.category ? ` · ${CH_CAT_LABEL[row.category] || row.category}` : ''}</div>
                                            </td>
                                            <td className="py-2 pr-2">
                                                {switchCtl(!!rule.enabled, (v) => setRowRule(row, { enabled: v }), !cfg.points_channel_multiplier_enabled)}
                                            </td>
                                            <td className="py-2">
                                                <input type="number" min="0" max="2" step="0.05" value={rule.factor ?? ''} disabled={!cfg.points_channel_multiplier_enabled} onChange={(e) => setRowRule(row, { factor: e.target.value })} className={inpNum('w-16')} />
                                            </td>
                                        </tr>
                                    );
                                })}
                                <tr>
                                    <td className="py-2 pr-2">
                                        <div className="font-medium text-gray-800">Kênh chưa có trong bảng (kênh mới/sàn mới)</div>
                                        <div className="text-[11px] text-gray-400">Hệ số mặc định cho mọi mã kênh chưa có dòng riêng</div>
                                    </td>
                                    <td className="py-2 pr-2 text-gray-400">Luôn tích</td>
                                    <td className="py-2">
                                        <input type="number" min="0" max="2" step="0.05" value={cfg.points_channel_default_factor ?? ''} disabled={!cfg.points_channel_multiplier_enabled} onChange={(e) => setCfg({ ...cfg, points_channel_default_factor: e.target.value })} className={inpNum('w-16')} />
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="text-[11px] text-gray-400 mt-1.5">Hệ số từ 0 đến 2.</p>
                    <div className="mt-2 pt-2 border-t border-gray-100">
                        {foldHead(foldChDetail, setFoldChDetail, 'Chi tiết', '')}
                        {foldChDetail && <p className="text-[12px] text-gray-500 leading-relaxed">Công tắc tổng (Bật chênh lệch theo kênh): tắt = mọi kênh ×1, trừ kênh đã tắt riêng vẫn 0 điểm. Công tắc từng kênh: tắt = kênh đó 0 điểm, thắng mọi công tắc khác. Tắt tích điểm của kênh không ảnh hưởng chi tiêu xét hạng. Kênh mới tạo ở trang Kênh bán hàng sẽ tự xuất hiện thành dòng riêng ở lần tải trang kế tiếp. Cấu hình áp cho đơn tích điểm từ lúc lưu trở đi, không tính lại đơn cũ.</p>}
                    </div>
                    {saveBtn(handleSaveCfg, 'Lưu cấu hình')}
                </div>

                <div className={cardCls}>
                    {foldHead(foldRare, setFoldRare, 'Ít khi thay đổi — nhắc hạng, cảnh báo điểm, ưu đãi chào hạng', 'Báo trước tụt hạng · Cảnh báo điểm sắp hết hạn · Coupon chào hạng khi lên hạng · Ân hạn chu kỳ đầu')}
                    {foldRare && (<>
                        <div className="grid grid-cols-1 gap-y-1.5 mt-1">
                            {numRow('Báo trước tụt hạng', <input type="number" min="0" value={cfg.tier_downgrade_notice_days} onChange={(e) => setCfg({ ...cfg, tier_downgrade_notice_days: e.target.value })} className={inpNum('w-[88px]')} />, 'ngày')}
                            {numRow('Cảnh báo điểm sắp hết hạn', <input type="number" min="1" value={cfg.points_expiry_warn_days} onChange={(e) => setCfg({ ...cfg, points_expiry_warn_days: e.target.value })} className={inpNum('w-[88px]')} />, 'ngày')}
                        </div>
                        {txtRow('Coupon chào hạng khi lên hạng', <select value={cfg.tier_up_promotion_id || ''} onChange={(e) => setCfg({ ...cfg, tier_up_promotion_id: e.target.value })} className={inp}>
                            <option value="">— Không phát —</option>
                            {promotions.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
                        </select>)}
                        {switchRow('Ân hạn chu kỳ đầu (không tụt hạng)', !!cfg.tier_grace_first_cycle, (v) => setCfg({ ...cfg, tier_grace_first_cycle: v }))}
                        {saveBtn(handleSaveCfg, 'Lưu cấu hình')}
                    </>)}
                </div>
                </div>

                </>)}

                {tab === 'game' && (<>
                {mg && (<>
                    <div className={cardGridCls}>
                    <div className={cardCls}>
                        <h3 className="font-semibold text-[14px] mb-1">Minigame — Hứng Trân Châu</h3>
                        <p className="text-[12px] text-gray-400 mb-2">Điểm game cộng qua lô riêng "minigame", không tính chi tiêu xét hạng. Mọi thay đổi áp cho phiên cấp từ lúc lưu; phiên đang mở giữ cấu hình lúc cấp.</p>
                        {switchRow('Bật Minigame toàn hệ (tắt = thẻ game ẩn ở Mini App, API từ chối cấp phiên)', !!mg.shared.minigame_enabled, (v) => setMg({ ...mg, shared: { ...mg.shared, minigame_enabled: v } }))}
                        {mgStats && (
                            <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-center mt-2">
                                {[['Phiên đã cấp', mgStats.sessions_issued], ['Phiên đã nộp', mgStats.sessions_submitted], ['Khách đã chơi', mgStats.players], ['Điểm đã phát', mgStats.points_issued], ['Phiên bị gắn cờ', mgStats.flagged]].map(([label, val]) => (
                                    <div key={label} className="bg-gray-50 rounded-lg py-2"><div className="text-[17px] font-bold text-[#24305E] tabular-nums">{num(val)}</div><div className="text-[11px] text-gray-500">{label}</div></div>
                                ))}
                            </div>
                        )}
                        <div className="text-[12px] text-gray-400 mt-2">Vận hành hôm nay ({mgStats?.date || '—'})</div>
                        {saveBtn(saveMg, 'Lưu cấu hình Minigame')}
                    </div>

                    <div className={cardCls}>
                        <h3 className="font-semibold text-[14px] mb-2">Vận hành mỗi ngày</h3>
                        <div className="grid grid-cols-1 gap-y-1.5">
                            {numRow('Lượt có thưởng/ngày', <input type="number" min="1" value={mg.shared.minigame_daily_plays} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_daily_plays: e.target.value } })} className={inpNum('w-[88px]')} />, 'lượt')}
                            {numRow('Trần điểm game/ngày/tài khoản', <input type="number" min="0" value={mg.shared.minigame_daily_cap_points} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_daily_cap_points: e.target.value } })} className={inpNum('w-[124px]')} />, 'điểm')}
                            {numRow('Trần phát hành toàn hệ/ngày', <input type="number" min="0" value={mg.shared.minigame_global_cap_points} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_global_cap_points: e.target.value } })} className={inpNum('w-[124px]')} />, 'điểm')}
                        </div>
                        {saveBtn(saveMg, 'Lưu cấu hình Minigame')}
                    </div>

                    <div className={cardCls}>
                        <h3 className="font-semibold text-[14px] mb-2">Mốc thưởng & nhiệm vụ ngày</h3>
                        <div className="grid grid-cols-1 gap-y-1.5">
                            {[1, 2, 3].map((i) => (
                                <div key={i} className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
                                    <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">Mốc {i} — điểm đạt → điểm thưởng</label>
                                    <span className="inline-flex items-center gap-1.5 flex-nowrap shrink-0">
                                        <input type="number" min="0" value={mg.shared[`minigame_t${i}_score`]} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, [`minigame_t${i}_score`]: e.target.value } })} className={inpNum('w-[88px]')} />
                                        <span className="text-gray-400 px-0.5">→</span>
                                        <input type="number" min="0" value={mg.shared[`minigame_t${i}_points`]} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, [`minigame_t${i}_points`]: e.target.value } })} className={inpNum('w-[88px]')} />
                                        {unitChip('điểm')}
                                    </span>
                                </div>
                            ))}
                            <div className="flex flex-col items-start gap-1 min-h-[38px] sm:flex-row sm:items-center sm:gap-3">
                                <label className="text-[13px] text-gray-600 sm:w-[220px] sm:shrink-0">Nhiệm vụ ngày — điểm đạt → điểm cộng</label>
                                <span className="inline-flex items-center gap-1.5 flex-nowrap shrink-0">
                                    <input type="number" min="0" value={mg.shared.minigame_mission_score} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_mission_score: e.target.value } })} className={inpNum('w-[88px]')} />
                                    <span className="text-gray-400 px-0.5">→</span>
                                    <input type="number" min="0" value={mg.shared.minigame_mission_points} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_mission_points: e.target.value } })} className={inpNum('w-[88px]')} />
                                    {unitChip('điểm')}
                                </span>
                            </div>
                        </div>
                        {saveBtn(saveMg, 'Lưu cấu hình Minigame')}
                    </div>

                    <div className={cardCls}>
                        {foldHead(foldRules, setFoldRules, 'Luật chơi & chống gian lận', 'Hạn nộp kết quả · Ngưỡng cờ chuỗi hoàn hảo · Luật riêng từng game')}
                        {foldRules && (<>
                            <div className="grid grid-cols-1 gap-y-1.5 mt-1">
                                {numRow('Hạn nộp kết quả', <input type="number" min="30" value={mg.shared.minigame_session_ttl_seconds} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_session_ttl_seconds: e.target.value } })} className={inpNum('w-[88px]')} />, 'giây')}
                                {numRow('Ngưỡng cờ chuỗi hoàn hảo', <input type="number" min="2" value={mg.shared.minigame_anomaly_streak} onChange={(e) => setMg({ ...mg, shared: { ...mg.shared, minigame_anomaly_streak: e.target.value } })} className={inpNum('w-16')} />, 'phiên')}
                            </div>
                            {Object.entries(mg.games || {}).map(([gameId, game]) => (
                                <div key={gameId} className="mt-4 pt-3 border-t border-gray-100">
                                    {switchRow(`Bật game ${gameId}`, !!game.enabled, (v) => setMg({ ...mg, games: { ...mg.games, [gameId]: { ...game, enabled: v } } }))}
                                    <div className="grid grid-cols-1 gap-y-1.5">
                                        {Object.keys(game.defaults || {}).map((key) => numRow(MG_GAME_LABELS[key] || key, <input type="number" step={Number.isInteger(game.defaults[key]) ? 1 : 0.1} value={game.config[key] ?? ''} onChange={(e) => setMg({ ...mg, games: { ...mg.games, [gameId]: { ...game, config: { ...game.config, [key]: e.target.value } } } })} className={inpNum('w-[88px]')} />))}
                                    </div>
                                </div>
                            ))}
                            {saveBtn(saveMg, 'Lưu cấu hình Minigame')}
                        </>)}
                    </div>

                    {mgStats && (
                    <div className={wideCardCls}>
                        <div className="flex items-center gap-2 mb-2">
                            <div className="text-[13px] font-medium text-gray-700">Phiên chơi</div>
                            <button onClick={() => setMgFlagged(true)} className={`px-3 py-1.5 text-[12px] rounded-lg border min-h-[36px] ${mgFlagged ? 'bg-[#24305E] text-white border-[#24305E]' : 'bg-white text-gray-600 border-gray-200'}`}>Chỉ phiên bất thường</button>
                            <button onClick={() => setMgFlagged(false)} className={`px-3 py-1.5 text-[12px] rounded-lg border min-h-[36px] ${!mgFlagged ? 'bg-[#24305E] text-white border-[#24305E]' : 'bg-white text-gray-600 border-gray-200'}`}>Tất cả phiên</button>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-[12.5px]">
                                <thead><tr className="text-left text-gray-500 border-b">
                                    <th className="py-2 pr-2">Phiên</th><th className="py-2 pr-2">Khách</th><th className="py-2 pr-2">Điểm báo / kiểm chứng</th><th className="py-2 pr-2">Thưởng</th><th className="py-2 pr-2">Cờ bất thường</th><th className="py-2 pr-2">Trạng thái</th><th className="py-2">Thao tác</th>
                                </tr></thead>
                                <tbody>
                                    {mgSessions.length === 0 && <tr><td colSpan={7} className="py-3 text-gray-400">Chưa có phiên nào.</td></tr>}
                                    {mgSessions.map((s) => (
                                        <tr key={s.id} className="border-b border-gray-50">
                                            <td className="py-2 pr-2">#{s.id}<div className="text-[11px] text-gray-400">{s.submitted_at || s.issued_at || ''}</div></td>
                                            <td className="py-2 pr-2">{s.customer?.name || '—'}<div className="text-[11px] text-gray-400">{s.customer?.phone || ''}</div></td>
                                            <td className="py-2 pr-2">{s.claimed_score ?? '—'} / <b>{s.verified_score ?? '—'}</b></td>
                                            <td className="py-2 pr-2">+{s.reward_points}{s.lot_remaining !== null && s.lot_remaining !== undefined ? <div className="text-[11px] text-gray-400">lô còn {s.lot_remaining}</div> : null}</td>
                                            <td className="py-2 pr-2">{(s.anomaly_flags || []).map((f) => <span key={f} className="inline-block bg-amber-100 text-amber-800 rounded px-1.5 py-0.5 mr-1 mb-1 text-[11px]">{MG_FLAG_LABELS[f] || f}</span>)}</td>
                                            <td className="py-2 pr-2">{s.status}</td>
                                            <td className="py-2">{s.status === 'submitted' && s.reward_points > 0 && (
                                                <button onClick={() => revokeMgSession(s)} className="px-3 py-1.5 text-[12px] rounded-lg bg-red-50 text-red-600 border border-red-200 min-h-[36px]">Thu hồi điểm</button>
                                            )}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                    )}
                    </div>
                </>)}
                </>)}
            </div>
        </AdminLayout>
    );
}
