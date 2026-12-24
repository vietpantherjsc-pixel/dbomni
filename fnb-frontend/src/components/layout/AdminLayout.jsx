import React, { useState, useEffect, useCallback } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useBranch } from '../../contexts/BranchContext';
import '../../styles/matcha.css';
import { loadTheme, getStoredLogo } from '../../utils/theme';
import { loadFont } from '../../utils/font';
import { loadNumberSettings } from '../../utils/number';
import { ConfirmHost } from '../../utils/confirmInApp'; // Sổ #23: hộp xác nhận nội bộ cho các nút duyệt/xác nhận
import axios from 'axios';
import { API } from '../../utils/api';

// =====================================================================
// Gói 7d (2026-10-05): Redesign theo phong cách B (Matcha).
// - Sidebar xanh matcha đậm + nền kem, font Inter (vietnamese)
// - Bo góc 8px, kicker in hoa, số tabular — tối giản kiểu Nhật
// =====================================================================

const Icon = ({ name, className = 'w-5 h-5' }) => {
    const paths = {
        home: <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />,
        chart: <path d="M4 20V10m6 10V4m6 16v-7m4 7H2" />,
        flask: <path d="M9 3h6M10 3v5.3L5 18a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18L14 8.3V3M7.5 14h9" />,
        receipt: <path d="M6 2h12a1 1 0 0 1 1 1v18l-3-2-2 2-2-2-2 2-2-2-3 2V3a1 1 0 0 1 1-1zm3 7h6m-6 4h6" />,
        tag: <path d="M20 12l-8 8-9-9V4a1 1 0 0 1 1-1h7l9 9zM7.5 7.5h.01" />,
        calendar: <path d="M8 2v4m8-4v4M3 9h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />,
        table: <path d="M3 5h18v3H3zM5 8v11m4-11v11m6-11v11m4-11v11" />,
        users: <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z" />,
        user: <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m16 0h-2m-12 0H4m14-16a4 4 0 1 1-8 0 4 4 0 0 1 8 0z" />,
        percent: <path d="M19 5 5 19m14-14h.01M5 5h.01M9 3h6a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4z" />,
        box: <path d="m21 8-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5m-9 5v9" />,
        wallet: <path d="M20 7H4a2 2 0 0 1 0-4h14v4m0 0v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5m18 2h-3a1 1 0 0 0 0 2h3v0z" />,
        clock: <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-16v6l4 2" />,
        plug: <path d="M9 7V2m6 5V2M7 7h10v4a5 5 0 0 1-10 0V7zm5 9v5" />,
        globe: <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20z" />,
        zalo: <path d="M12 3C7 3 3 7 3 12c0 2.2 1 4.2 2.6 5.6L4 21l3.6-1.5c1.4.7 2.9 1 4.4 1 5 0 9-4 9-9s-4-8.5-9-8.5z" />,
        qr: <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zm10 0h3v3h-3zm3 3h3v3h-3z" />,
        gear: <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.4 7.4 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.4 7.4 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.4 7.4 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.4 7.4 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.06-.4.1-.8.1-1.2z" />,
        pos: <path d="M4 7h16v9H4zM4 7l2-3h12l2 3M8 20h8m-4-4v4M7 11h.01M11 11h.01M15 11h.01" />,
        book: <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" />,
        kitchen: <path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6V13.87zM6 17h12" />,
        bell: <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9m-4.3 13a2 2 0 0 1-3.4 0" />,
        menu: <path d="M4 6h16M4 12h16M4 18h16" />,
        chevron: <path d="m9 18 6-6-6-6" />,
        logout: <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9" />,
    };
    return (
        <svg
            className={className}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            {paths[name] || paths.home}
        </svg>
    );
};

// Demo tối ưu menu admin (Đại Vương chốt 2026-10-19): gom 10 nhóm theo nghiệp vụ.
// Nguyên tắc: không đổi route, chỉ sắp xếp lại menu. "Đối tác tích hợp" ẩn khỏi menu (route giữ).
const mainMenu = [
    { path: '/admin', label: 'Tổng quan', icon: 'home', perm: 'dashboard.view' },
    // Nhóm Bán hàng (mới): Hóa đơn + POS + Bàn (mục Bếp (KDS) đã gỡ khỏi menu 2026-12-08 — màn pha chế sống trong POS hợp nhất, route /kds giữ nguyên)
    { section: 'VẬN HÀNH' },
    { path: '/admin/orders', label: 'Bán hàng', icon: 'receipt', permAny: ['orders.list.view', 'orders.create', 'branches.tables.view', 'settings.payments.view', 'settings.general.view', 'finance.transactions.view'], children: [
        { label: 'Hóa đơn', path: '/admin/orders', perm: 'orders.list.view' },
        { label: 'Bán hàng (POS)', path: '/pos', perm: 'orders.create' },
        { label: 'Ca két', path: '/admin/shifts', perm: 'finance.transactions.view' },
        { label: 'Bàn', path: '/admin/tables', perm: 'branches.tables.view' },
        { label: 'Phương thức thanh toán', path: '/admin/payment-methods', perm: 'settings.payments.view' },
        { label: 'Mẫu in Bill & Tem', path: '/admin/print-templates', perm: 'settings.general.view' },
    ] },
    // Nhóm Hàng hóa (mới): Mặt hàng + Thực đơn (Hiển thị thành tab trong trang cha)
    { path: '/admin/products', label: 'Hàng hóa', icon: 'tag', permAny: ['products.list.view', 'products.categories.view', 'products.options.view', 'products.menus.view'], children: [
        { label: 'Danh sách mặt hàng', path: '/admin/products', perm: 'products.list.view' },
        { label: 'Danh mục', path: '/admin/categories', perm: 'products.categories.view' },
        { label: 'Nhóm tùy chọn', path: '/admin/option-groups', perm: 'products.options.view' },
        { label: 'Danh sách thực đơn', path: '/admin/menus', perm: 'products.menus.view' },
    ] },
    { path: '/admin/inventory', label: 'Kho hàng', icon: 'box', permAny: ['inventory.stock.view', 'inventory.inbound.view', 'inventory.purchase.view', 'inventory.outbound.view', 'inventory.transfer.view', 'inventory.stocktake.view', 'inventory.partners.view', 'settings.general.view'], children: [
        { label: 'Danh sách tồn kho', path: '/admin/inventory', perm: 'inventory.stock.view' },
        { label: 'Nhập kho', path: '/admin/inventory/inbound', perm: 'inventory.inbound.view' },
        { label: 'Đặt hàng', path: '/admin/inventory/purchase-orders', perm: 'inventory.purchase.view' },
        { label: 'Xuất kho', path: '/admin/inventory/outbound', perm: 'inventory.outbound.view' },
        { label: 'Chuyển kho', path: '/admin/inventory/transfer', perm: 'inventory.transfer.view' },
        { label: 'Kiểm kê kho', path: '/admin/inventory/stocktake', perm: 'inventory.stocktake.view' },
        { label: 'Biến động kho', path: '/admin/inventory/movements', perm: 'inventory.stocktake.view' },
        { label: 'Nhà cung cấp', path: '/admin/suppliers', perm: 'inventory.partners.view' },
        { label: 'Đơn vị tính', path: '/admin/units', perm: 'settings.general.view' },
        { label: 'Cấu hình kho', path: '/admin/inventory-settings', perm: 'settings.general.view' },
    ] },
    { path: '/admin/transactions', label: 'Thu chi', icon: 'wallet', permAny: ['finance.transactions.view', 'finance.categories.view', 'inventory.partners.view', 'settings.general.view'], children: [
        { label: 'Danh sách thu chi', path: '/admin/transactions', perm: 'finance.transactions.view' },
        { label: 'Danh mục thu chi', path: '/admin/transaction-categories', perm: 'finance.categories.view' },
        { label: 'Quản lý quỹ', path: '/admin/accounts', perm: 'finance.transactions.view' },
        { label: 'Chi phí trả trước', path: '/admin/prepaid-expenses', perm: 'finance.transactions.view' },
        { label: 'Đối tác', path: '/admin/partners', perm: 'inventory.partners.view' },
        { label: 'Thuế & giá', path: '/admin/tax-price', perm: 'settings.general.view' },
    ] },
    // Nhóm Kênh online (mới): Kênh bán hàng + Zalo Mini App + QR Order (bỏ "Đối tác tích hợp" khỏi menu)
    { path: '/admin/price-lists', label: 'Kênh online', icon: 'tag', permAny: ['products.prices.view', 'settings.online.view', 'customers.invite.view', 'settings.sapo.view', 'settings.payments.view'], children: [
        { label: 'Kênh bán hàng', path: '/admin/price-lists', perm: 'products.prices.view' },
        { label: 'Zalo Mini App — Cấu hình', path: '/admin/online', perm: 'settings.online.view' },
        { label: 'Zalo Mini App — Mời bạn bè', path: '/admin/online/invite-friends', perm: 'customers.invite.view' },
        { label: 'Cầu nối Sapo', path: '/admin/sapo', perm: 'settings.sapo.view' },
        { label: 'QR Order', path: '/admin/qr-order', perm: 'settings.online.view' },
        { label: 'Giao hàng & phí ship', path: '/admin/delivery-settings', perm: 'settings.online.view' },
        { label: 'Thanh toán Zalo Mini App', path: '/admin/zalo-payment', perm: 'settings.payments.view' },
        { label: 'Chính sách — Điều khoản Mini App', path: '/admin/miniapp-policy', perm: 'settings.online.view' },
    ] },
    // Nhóm Khách hàng & Khuyến mại (mới)
    { section: 'NGHIỆP VỤ' },
    { path: '/admin/customers', label: 'Khách hàng & KM', icon: 'user', permAny: ['customers.list.view', 'customers.tiers.view', 'customers.exchange.view', 'customers.privacy.view', 'products.promotions.view', 'settings.general.view'], children: [
        { label: 'Danh sách khách hàng', path: '/admin/customers', perm: 'customers.list.view' },
        { label: 'Thẻ thành viên', path: '/admin/member-tiers', perm: 'customers.tiers.view' },
        { label: 'Cửa hàng đổi điểm', path: '/admin/point-exchange', perm: 'customers.exchange.view' },
        { label: 'Yêu cầu quyền riêng tư', path: '/admin/privacy-requests', perm: 'customers.privacy.view' },
        { label: 'Dữ kiện quá hạn', path: '/admin/privacy-retention', perm: 'customers.privacy.view' },
        { label: 'Khuyến mại', path: '/admin/promotions', perm: 'products.promotions.view' },
        { label: 'Chính sách khuyến mại', path: '/admin/promo-policy', perm: 'settings.general.view' },
    ] },
    // Nhóm Nhân sự (gộp): Hồ sơ + Công & Ca + Lương & Kỷ luật
    // Cây phân quyền §2: mục con gác đúng lá; Chủ Chi Nhánh chỉ thấy Bảng
    // lương + Cấu hình Lương (can() đã chặn mọi lá ngoài lương với tầng này).
    { path: '/admin/staff', label: 'Nhân sự', icon: 'users', permAny: ['staff.employees.view', 'staff.roles.view', 'staff.salary.summary.view', 'staff.salary.detail.view', 'staff.salary.config', 'attendance.grid.view', 'attendance.shifts.view', 'attendance.schedules.view', 'attendance.leaves.view', 'attendance.qr.view', 'staff.violations.view', 'settings.secrets.view'], children: [
        { label: 'Danh sách nhân viên', path: '/admin/staff', perm: 'staff.employees.view' },
        { label: 'Chức vụ & phân quyền', path: '/admin/staff/roles', perm: 'staff.roles.view' },
        { label: 'Tài khoản quản trị', path: '/admin/admin-accounts', perm: 'staff.roles.edit', ownerOnly: true },
        { label: 'Bảng chấm công', path: '/admin/attendance', perm: 'attendance.grid.view' },
        { label: 'Ca làm việc', path: '/admin/attendance/shifts', perm: 'attendance.shifts.view' },
        { label: 'Đăng ký & Xếp ca', path: '/admin/attendance/scheduling', perm: 'attendance.schedules.view' },
        { label: 'Yêu cầu nghỉ', path: '/admin/attendance/requests', perm: 'attendance.leaves.view' },
        { label: 'QR chấm công', path: '/admin/attendance/qr', perm: 'attendance.qr.view' },
        { label: 'QR Nhân viên (Hub)', path: '/admin/staff-qr', perm: 'settings.secrets.view' },
        { label: 'Bảng lương', path: '/admin/staff/salary', permAny: ['staff.salary.summary.view', 'staff.salary.detail.view'] },
        { label: 'Cấu hình Lương', path: '/admin/staff/holiday-policy', perm: 'staff.salary.config' },
        { label: 'Lỗi 3 Chuyên', path: '/admin/attendance/violations', perm: 'staff.violations.view' },
    ] },
    // Báo cáo: 1 trang 8 tabs (bỏ 3 submenu trùng, deep-link giữ)
    { path: '/admin/reports', label: 'Báo cáo', icon: 'chart', permAny: ['reports.overview.view', 'reports.revenue.view', 'reports.pnl.view', 'reports.cash.view', 'reports.inventory.view', 'reports.hr.view', 'reports.operations.view', 'reports.menu.view', 'reports.cancelled.view', 'reports.customers.view', 'reports.marketing.view', 'reports.revenue.export'] },
    // SPEC R&D (2026-10-21, Đại Vương duyệt NGOẠI LỆ UI-MAP): nhóm cấp 1 riêng "R&D".
    // Đợt 1 khóa cổng quyền (2026-12-11, Đại Vương phán): R&D tách riêng lá
    // products.rd.view — không đi kèm lá báo cáo tổng quan nữa (thu ngân có
    // reports.overview.view nhưng không có lá R&D → mục này ẩn với thu ngân).
    { path: '/admin/rd', label: 'R&D', icon: 'flask', perm: 'products.rd.view' },
];

const AdminLayout = ({ children }) => {
    const { user, logout, can, isOwner, isBranchOwner } = useAuth();
    const { branchId, setBranchId, posCartBranchId } = useBranch();
    const location = useLocation();
    const navigate = useNavigate();
    const [collapsedState, setCollapsed] = useState(false);
    // Chế độ ngăn kéo cho route POS (Đại Vương phán 2026-11-25): sidebar Admin
    // ẨN hoàn toàn, bấm hamburger mới trượt ra dạng phủ; trang Admin khác giữ nguyên.
    const posMode = /^\/(pos|pos-v2|kds)(\/|$)/.test(location.pathname);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const collapsed = posMode ? false : collapsedState;
    const [mobileOpen, setMobileOpen] = useState(false); // drawer sidebar trên mobile
    React.useEffect(() => { setDrawerOpen(false); }, [location.pathname]);
    React.useEffect(() => {
        if (!posMode) return undefined;
        const fn = () => setDrawerOpen((v) => !v);
        window.addEventListener('pos:toggle-drawer', fn);
        return () => window.removeEventListener('pos:toggle-drawer', fn);
    }, [posMode]);
    const [openSub, setOpenSub] = useState(null); // path của menu đang mở submenu
    // Gói 18: dropdown chọn chi nhánh
    const [branches, setBranches] = useState([]);
    const [branchOpen, setBranchOpen] = useState(false);
    const [sessionExpired, setSessionExpired] = useState(false); // S5(3): 401 khi tải CN → banner câu chuẩn
    // Logo thương hiệu (2026-10-21): setting brand_logo — có logo thì sidebar
    // hiện ảnh thay chữ; đổi logo ở trang Thiết lập là sidebar cập nhật ngay.
    const [brandLogo, setBrandLogo] = useState(() => getStoredLogo());
    const [logoBroken, setLogoBroken] = useState(false);
    useEffect(() => {
        const onLogo = (e) => { setBrandLogo(e.detail ?? getStoredLogo()); setLogoBroken(false); };
        window.addEventListener('brand-logo-changed', onLogo);
        return () => window.removeEventListener('brand-logo-changed', onLogo);
    }, []);

    useEffect(() => {
        axios.get(API + '/branches')
            .then((r) => { if (r.data?.success) setBranches(r.data.data || []); })
            // S5(3): trước đây nuốt câm mọi lỗi → hết phiên làm bộ chọn CN trống
            // trên MỌI trang Admin mà không ai biết vì sao. 401 nay hiện banner
            // câu chuẩn; lỗi khác giữ nguyên hành vi (không chặn trang).
            .catch((e) => { if (e.response?.status === 401) setSessionExpired(true); });
    }, []);

    const branchName = branchId === '0'
        ? 'Tất cả chi nhánh'
        : (branches.find((b) => String(b.id) === String(branchId))?.name || 'Chi nhánh ' + branchId);

    // Spec giỏ POS gắn CN ca (Đại Vương chốt 2026-12-19): giỏ POS còn
    // món thì CHẶN đổi CN — không tự xóa giỏ, không hỏi xác nhận xóa.
    // Giỏ trống (posCartBranchId null) đổi CN bình thường như hiện hành.
    const pickBranch = (id) => {
        if (posCartBranchId != null && String(id) !== String(posCartBranchId)) {
            const cartBranchName = branches.find((b) => String(b.id) === String(posCartBranchId))?.name || 'Chi nhánh ' + posCartBranchId;
            alert('Giỏ đang có món của ' + cartBranchName + '. Hãy lưu đơn hoặc xóa giỏ trước khi đổi chi nhánh.');
            setBranchOpen(false);
            return;
        }
        setBranchId(id);
        setBranchOpen(false);
    };

    // Gói 7d: gắn theme Matcha cho body
    useEffect(() => {
        document.body.classList.add('m-theme');
        return () => document.body.classList.remove('m-theme');
    }, []);

    // Gói 7p: áp màu chủ đạo do Đại Vương pick (localStorage trước, server sau)
    // Gói 8f: nạp cấu hình số thập phân
    // Gói 47: áp font chữ do Đại Vương chọn
    useEffect(() => {
        loadTheme(axios);
        loadNumberSettings(axios);
        loadFont(axios);
    }, []);

    const isActive = (path) => {
        if (path === '/admin') return location.pathname === '/admin';
        return location.pathname === path || location.pathname.startsWith(path + '/');
    };

    // Mục con có mỏ neo (phân bổ Thiết lập): khớp cả pathname + hash
    const pathMatches = (to) => {
        const str = String(to);
        const ix = str.indexOf('#');
        if (ix < 0) return location.pathname === str;
        return location.pathname === str.slice(0, ix) && location.hash === str.slice(ix);
    };

    // Gói 7m: kiểm tra có submenu nào đang active không
    const isChildActive = (item) => {
        if (!Array.isArray(item.children)) return false;
        return item.children.some((child) => {
            const to = typeof child === 'string' ? item.path : (child.path || item.path);
            if (String(to).includes('#')) return pathMatches(to);
            return location.pathname === to || location.pathname.startsWith(to + '/');
        });
    };

    const handleLogout = () => {
        logout();
        navigate('/login');
    };

    const renderItem = (item) => {
        const selfActive = isActive(item.path);
        const childActive = isChildActive(item);
        const active = selfActive || childActive;
        const hasSub = Array.isArray(item.children) && item.children.length > 0;
        // Gói 7m: submenu đang active -> menu mẹ luôn mở rộng (không cho thu gọn) + highlight
        const expanded = childActive || openSub === item.path || (hasSub && selfActive && openSub === null);

        const mainRow = hasSub ? (
            <button
                onClick={() => {
                    if (collapsed) { setCollapsed(false); setOpenSub(item.path); return; } // UX 2026-10-26 (🟡): sidebar thu gọn bấm mục mẹ phải mở được trang con
                    if (childActive) return; // đang ở trang con: giữ mở, không cho thu gọn
                    setOpenSub(expanded && openSub === item.path ? null : item.path);
                }}
                title={collapsed ? item.label : undefined}
                className={`m-nav-item w-full ${active ? 'has-active' : ''} ${collapsed ? 'justify-center px-0' : ''}`}
            >
                <Icon name={item.icon} className="w-5 h-5 shrink-0" />
                {!collapsed && active && <span className="m-nav-dot" />}
                {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}
                {!collapsed && (
                    <Icon
                        name="chevron"
                        className={`w-3.5 h-3.5 opacity-60 transition-transform ${expanded ? 'rotate-90' : ''}`}
                    />
                )}
            </button>
        ) : (
            <Link
                to={item.path}
                title={collapsed ? item.label : undefined}
                className={`m-nav-item ${active ? 'active' : ''} ${collapsed ? 'justify-center px-0' : ''}`}
            >
                <Icon name={item.icon} className="w-5 h-5 shrink-0" />
                {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
            </Link>
        );

        return (
            <div key={item.path}>
                {mainRow}
                {hasSub && expanded && !collapsed && (
                    <div className="m-nav-children">
                        {item.children.filter((child) => {
                            // Cây phân quyền §2: mục con ẩn khi thiếu lá của nó;
                            // mục chỉ Owner (Tài khoản quản trị) ẩn với mọi vai khác.
                            if (typeof child === 'string') return true;
                            if (child.ownerOnly && !isOwner) return false;
                            if (child.perm && !can(child.perm)) return false;
                            if (child.permAny && !child.permAny.some((p) => can(p))) return false;
                            return true;
                        }).map((child) => {
                            // Gói 5: child có thể là string (link về trang cha) hoặc {label, path}
                            // Gói 7l: mục con không thụt vào (tránh nhảy dòng), full-width như mục chính
                            const label = typeof child === 'string' ? child : child.label;
                            const to = typeof child === 'string' ? item.path : (child.path || item.path);
                            const childActive = String(to).includes('#') ? pathMatches(to) : location.pathname === to;
                            return (
                                <Link
                                    key={label}
                                    to={to}
                                    onClick={() => setMobileOpen(false)}
                                    className={`m-nav-child ${childActive ? 'active' : ''}`}
                                >
                                    <span className="truncate">{label}</span>
                                </Link>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    const renderMenu = (items) => {
        // Gói 26: ẩn menu theo quyền (mục nào có perm mà không đủ quyền thì ẩn)
        // SPEC R&D: permAny = có ÍT NHẤT 1 quyền trong danh sách là hiện.
        // Sidebar phân tầng (2026-11-26): nhãn đoạn chỉ hiện khi đoạn còn >= 1 mục hiện;
        // thu gọn 56px -> nhãn đoạn thành vạch ngăn mảnh.
        const visible = items.filter((it) => it.section || ((!it.perm || can(it.perm)) && (!it.permAny || it.permAny.some((p) => can(p)))));
        const out = [];
        visible.forEach((it, idx) => {
            if (it.section) {
                let has = false;
                for (let j = idx + 1; j < visible.length; j++) { if (visible[j].section) break; has = true; break; }
                if (!has) return;
                out.push(collapsed && !posMode
                    ? <div key={'sec-' + it.section} className="m-nav-secdiv" />
                    : <div key={'sec-' + it.section} className={'m-nav-sec' + (out.length === 0 ? ' first' : '')}>{it.section}</div>);
                return;
            }
            out.push(renderItem(it));
        });
        return <div className="space-y-[2px]">{out}</div>;
    };

    return (
        <div className="flex h-screen" style={{ background: 'var(--m-bg)' }}>
            {/* ============ SIDEBAR ============ */}
            <aside
                onClickCapture={(e) => { if (posMode && e.target.closest('a')) setDrawerOpen(false); }}
                className={posMode
                    ? `m-sidebar flex flex-col shrink-0 transition-all duration-200 z-50 fixed inset-y-0 left-0 h-screen w-[min(320px,85vw)] ${drawerOpen ? 'translate-x-0' : '-translate-x-full'}`
                    : `m-sidebar flex flex-col shrink-0 transition-all duration-200 z-40 fixed md:static inset-y-0 left-0 h-screen md:h-auto ${
                        mobileOpen ? 'translate-x-0' : '-translate-x-full'
                    } md:translate-x-0 w-[min(320px,85vw)] ${collapsed ? 'md:w-14' : 'md:w-[320px]'}`}
            >
                {/* Logo — có brand_logo thì hiện ảnh (giữ tỷ lệ, vừa thanh 56px), chưa có thì giữ chữ như cũ */}
                <div className="h-[56px] flex items-center justify-center border-b shrink-0" style={{ borderColor: 'rgba(174,185,214,.16)' }}>
                    {brandLogo && !logoBroken ? (
                        <img
                            src={brandLogo}
                            alt="Logo"
                            onError={() => setLogoBroken(true)}
                            style={collapsed
                                ? { maxHeight: 36, maxWidth: 40, objectFit: 'contain', display: 'block' }
                                : { maxHeight: 40, maxWidth: 180, objectFit: 'contain', display: 'block' }}
                        />
                    ) : !collapsed ? (
                        <span className="text-[19px] font-extrabold tracking-tight flex items-center gap-2">
                            <span style={{ color: '#FFFFFF' }}>DBOmni</span>
                            <span className="m-stamp">POS</span>
                        </span>
                    ) : (
                        <span className="text-lg font-extrabold" style={{ color: '#FFFFFF' }}>D</span>
                    )}
                </div>

                {/* Chọn chi nhánh — Gói 18: dropdown thật, chọn từng CN hoặc tất cả */}
                {!collapsed ? (
                    <div className="relative mx-2.5 mt-2.5">
                        <button
                            onClick={() => setBranchOpen(!branchOpen)}
                            className="m-nav-item w-full justify-between"
                            style={{ background: 'rgba(255,255,255,.08)', border: '1px solid rgba(174,185,214,.25)', color: '#D7DEF2' }}
                        >
                            <span className="truncate font-medium min-w-0">{branchName}</span>
                            <Icon name="chevron" className={`w-3.5 h-3.5 opacity-60 transition-transform ${branchOpen ? '-rotate-90' : 'rotate-90'}`} />
                        </button>
                        {branchOpen && (
                            <>
                                <div className="fixed inset-0 z-30" onClick={() => setBranchOpen(false)} />
                                <div className="absolute left-0 right-0 top-full mt-1 z-40 rounded-lg overflow-hidden shadow-xl max-h-64 overflow-y-auto" style={{ background: '#fff', border: '1px solid var(--m-line)' }}>
                                    <button
                                        onClick={() => pickBranch('0')}
                                        className={`w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50 ${branchId === '0' ? 'font-bold' : ''}`}
                                        style={{ color: branchId === '0' ? 'var(--m-primary)' : 'var(--m-ink)' }}
                                    >
                                        {branchId === '0' ? '✓ ' : ''}Tất cả chi nhánh
                                    </button>
                                    {branches.map((b) => (
                                        <button
                                            key={b.id}
                                            onClick={() => pickBranch(b.id)}
                                            className={`w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50 ${String(branchId) === String(b.id) ? 'font-bold' : ''}`}
                                            style={{ color: String(branchId) === String(b.id) ? 'var(--m-primary)' : 'var(--m-ink)' }}
                                        >
                                            {String(branchId) === String(b.id) ? '✓ ' : ''}{b.name}
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="mx-auto mt-2.5 w-8 h-8 rounded-lg" style={{ background: 'rgba(255,255,255,.08)', border: '1px solid rgba(174,185,214,.25)', color: '#D7DEF2' }} />
                )}

                {/* Menu */}
                <nav className="m-scroll flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
                    <div>{renderMenu(mainMenu)}</div>
                </nav>

                {/* Thiết lập (đáy) — hiện khi có bất kỳ lá settings.*.view nào */}
                <div className="p-2.5 border-t" style={{ borderColor: 'rgba(174,185,214,.16)' }}>
                    {['settings.general.view', 'settings.online.view', 'settings.payments.view', 'settings.sapo.view', 'settings.secrets.view'].some((p) => can(p)) && (<>
                        {collapsed && !posMode ? <div className="m-nav-secdiv" /> : <div className="m-nav-sec first">HỆ THỐNG</div>}
                        {renderItem({ path: '/admin/settings', label: 'Thiết lập', icon: 'gear' })}
                    </>)}
                </div>
            </aside>
            {mobileOpen && (
                <div className="fixed inset-0 bg-black/40 z-30 md:hidden" onClick={() => setMobileOpen(false)} />
            )}
            {posMode && drawerOpen && (
                <div className="fixed inset-0 bg-black/40 z-40" onClick={() => setDrawerOpen(false)} />
            )}

            {/* ============ MAIN ============ */}
            <div className="flex-1 flex flex-col min-w-0">
                {/* Topbar */}
                {!posMode && (
                <header className="m-topbar h-[56px] flex items-center justify-between px-4 shrink-0 z-10">
                    <div className="flex items-center gap-2.5">
                        <button
                            onClick={() => {
                                if (posMode) setDrawerOpen((v) => !v);
                                else if (window.innerWidth < 768) setMobileOpen((v) => !v);
                                else setCollapsed(!collapsed);
                            }}
                            className="p-1.5 rounded-lg text-white/80 hover:bg-white/10 min-w-[44px] min-h-[44px] flex items-center justify-center"
                            title="Menu"
                        >
                            <Icon name="menu" className="w-5 h-5" />
                        </button>
                        <span className="text-[14px] font-semibold whitespace-nowrap truncate max-w-[220px] text-white" title={branchName}>
                            {branchName}
                        </span>
                    </div>
                    <div className="flex items-center gap-3">
                        {/* UX 2026-10-26 (🟡): bỏ nút chuông — trước đây bấm không có tác dụng (chưa có hệ thống thông báo); thêm lại khi có nguồn thông báo thật */}
                        <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg text-white flex items-center justify-center text-[13px] font-bold" style={{ background: 'var(--m-stamp)' }}>
                                {(user?.name || 'A').charAt(0).toUpperCase()}
                            </div>
                            <div className="hidden sm:block leading-tight">
                                <div className="text-[12.5px] font-semibold text-white">{user?.name || 'Quản trị'}</div>
                                <div className="text-[10.5px] capitalize text-white/60">
                                    {isBranchOwner ? 'Chủ Chi Nhánh' : isOwner ? 'Chủ Sở Hữu' : (user?.roles || []).join(', ') || 'Nhân viên'}
                                </div>
                            </div>
                        </div>
                        <button
                            onClick={handleLogout}
                            className="flex items-center gap-1 text-[12.5px] px-2 py-1.5 rounded-lg text-white/80 hover:bg-white/10"
                            title="Đăng xuất"
                        >
                            <Icon name="logout" className="w-4 h-4" />
                            <span className="hidden md:inline">Đăng xuất</span>
                        </button>
                    </div>
                </header>
                )}

                {sessionExpired && (
                    <div style={{ background: '#fef2f2', borderBottom: '1px solid #fecaca', color: '#b91c1c', padding: '10px 16px', fontSize: 13, fontWeight: 600 }}>
                        Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.
                    </div>
                )}

                {/* Nội dung trang */}
                <main className="flex-1 overflow-y-auto m-scroll">{children}</main>
                <ConfirmHost />
            </div>
        </div>
    );
};

export default AdminLayout;
export { Icon };
