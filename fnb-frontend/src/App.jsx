import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { BranchProvider } from './contexts/BranchContext';
import Login from './pages/Login';
import Dashboard from './pages/admin/Dashboard';
import Products from './pages/admin/Products';
import ProductVisibility from './pages/admin/ProductVisibility'; // Gói 25
import MenuVisibility from './pages/admin/MenuVisibility'; // Gói 25
import OptionGroups from './pages/admin/OptionGroups';
import Menus from './pages/admin/Menus';
import Categories from './pages/admin/Categories';
import ComingSoon from './pages/admin/ComingSoon';
import OnlineConfig from './pages/admin/OnlineConfig';
import InviteFriends from './pages/admin/InviteFriends'; // "Mời bạn bè" (đổi tên từ Affiliate Gói 46)
import SapoConfig from './pages/admin/SapoConfig'; // Cầu nối Sapo — Phần B (2026-10-21)
import Orders from './pages/admin/Orders';
import Inventory from './pages/admin/Inventory';
import PurchaseOrders from './pages/admin/PurchaseOrders'; // Spec Phiếu đặt hàng NCC (2026-11-08)
import Customers from './pages/admin/Customers';
import { PrivacyRequests, PrivacyRetention } from './pages/admin/PrivacyAdmin'; // Đợt 3 NĐ13
import MemberTiers from './pages/admin/MemberTiers';
import PointExchange from './pages/admin/PointExchange'; // Loyalty 2.0: Cửa hàng đổi điểm
import Promotions from './pages/admin/Promotions';
import Rd from './pages/admin/Rd'; // SPEC R&D (2026-10-21)
import Tables from './pages/admin/Tables';
import Transactions from './pages/admin/Transactions'; // Gói 27: thu chi
import ShiftHistory from './pages/admin/ShiftHistory'; // Spec ca két POS hợp nhất (2026-12-08) mục 5: Lịch sử ca
import TransactionCategories from './pages/admin/TransactionCategories'; // Gói 29: danh mục thu chi
import Accounts from './pages/admin/Accounts'; // Spec cài đặt danh sách 2026-10-21: Quản lý quỹ (trang riêng Thu chi)
import PrepaidExpenses from './pages/admin/PrepaidExpenses'; // Spec cài đặt danh sách 2026-10-21: Chi phí trả trước (trang riêng Thu chi)
import Partners from './pages/admin/Partners'; // Gói 29: đối tác công nợ
import Suppliers from './pages/admin/Suppliers'; // Gói 55 p11ab: nhà cung cấp (submenu kho)
import PosScreen from './components/PosScreen';
import KdsScreen from './KdsScreen';
import UnifiedPos from './components/UnifiedPos'; // POS hợp nhất (2026-11-25)
import AdminLayout from './components/layout/AdminLayout';
import PosErrorBoundary from './components/PosErrorBoundary';
import Settings from './pages/admin/Settings';
import PriceLists from './pages/admin/PriceLists';
import Reports from './pages/admin/Reports'; // Gói 15: Báo cáo Giám đốc
import ReportsInventory from './pages/admin/ReportsInventory'; // Gói 17: Báo cáo kho
import ReportsPnl from './pages/admin/ReportsPnl'; // Gói 17: Báo cáo thu chi/PNL
import QrOrder from './pages/admin/QrOrder'; // Gói 28: QR Order theo chi nhánh
import Staff from './pages/admin/Staff'; // Gói 26: nhân viên
import Roles from './pages/admin/Roles'; // Gói 26: chức vụ & phân quyền
import Salary from './pages/admin/Salary'; // Gói 26: bảng lương theo giờ
import HolidayPolicy from './pages/admin/HolidayPolicy'; // Gói 30: lương lễ/tết & phạt
import ChamCong from './pages/ChamCong'; // Gói 35: trang chấm công NV (public)
import DangKyCa from './pages/DangKyCa'; // Gói 35: trang đăng ký ca NV (public)
import Loi3Chuyen from './pages/Loi3Chuyen'; // Trang NV tự báo lỗi 3 Chuyên (public)
import KiemKe from './pages/KiemKe'; // Gói 43: trang kiểm kê NV (public)
import CheBien from './pages/CheBien'; // Gói 43: trang chế biến NV (public)
import NhapKho from './pages/NhapKho'; // Gói 43: trang nhập hàng NV (public)
import DatHang from './pages/DatHang'; // Spec Phiếu đặt hàng NCC §6A (2026-11-08): trang đặt hàng NV
import XuatKho from './pages/XuatKho'; // Gói 55 p11z: trang xuất kho NV (public)
import ChuyenKho from './pages/ChuyenKho'; // Gói 55 p11z: trang chuyển kho NV (public)
import XinNghi from './pages/XinNghi'; // Gói 46: trang NV xin nghỉ theo ca (public)
import StaffHub from './pages/StaffHub'; // Gói 59: hub nhân viên (public, QR tại quầy)
import WorkShifts from './pages/admin/WorkShifts'; // Gói 35: ca làm việc
import AttendanceGrid from './pages/admin/AttendanceGrid'; // Gói 35: bảng chấm công tuần
import LeaveRequests from './pages/admin/LeaveRequests'; // Gói 35: yêu cầu nghỉ
import Scheduling from './pages/admin/Scheduling'; // Gói 35: đăng ký & xếp ca
import Violations from './pages/admin/Violations'; // Gói 40: lỗi 3 Chuyên
import AttendanceQr from './pages/admin/AttendanceQr'; // Gói 35: QR chấm công
import AdminAccounts from './pages/admin/AdminAccounts'; // Cây phân quyền §2.0A: tài khoản quản trị 2 tầng

// Gói 1 (2026-10-04): bọc 2 màn hình để nút "Về App" điều hướng được
// (component thật cần prop onBackToApp / onBackToClient).
const PosScreenRoute = () => {
    const navigate = useNavigate();
    return <PosScreen onBackToApp={() => navigate('/admin')} />;
};

const KdsScreenRoute = () => {
    const navigate = useNavigate();
    return <KdsScreen onBackToClient={() => navigate('/admin')} />;
};

// POS hợp nhất (2026-11-25): /pos + /pos-v2 vào giao diện hợp nhất;
// /kds vào cùng giao diện mở sẵn Màn pha chế. PosScreen/KdsScreen cũ giữ
// nguyên trong cây (route staging đã gỡ) để hoàn nguyên khi cần.
const UnifiedPosRoute = ({ screen }) => (
    <AdminLayout>
        <PosErrorBoundary>
            <UnifiedPos initialScreen={screen} />
        </PosErrorBoundary>
    </AdminLayout>
);

// =====================================================================
// Component Bảo vệ Tuyến đường (Private Route)
// =====================================================================
const PrivateRoute = ({ children, perm, permBySection }) => {
    const { token, can } = useAuth();
    const location = useLocation();

    if (!token) {
        return <Navigate to="/login" replace />;
    }

    // Đợt 1 khóa cổng quyền (2026-12-11): trang khai perm thì thiếu lá đọc
    // tương ứng là không vào thẳng bằng URL được — đưa về Tổng quan (trang
    // đó tự xử lý tiếp theo quyền dashboard.view / tầng Chủ Chi Nhánh).
    // Chủ Sở Hữu can() luôn true nên không bị chặn. perm nhận string hoặc
    // mảng (permAny của menu: có ít nhất 1 lá là qua). permBySection dùng
    // cho /admin/inventory/:section — mỗi section một lá kho riêng, section
    // lạ rơi về lá tồn kho (khớp Inventory.jsx: section lạ mở tab tồn kho).
    let required = perm;
    if (permBySection) {
        const section = location.pathname.split('/').filter(Boolean).pop();
        required = permBySection[section] || permBySection.default;
    }
    if (required) {
        const leaves = Array.isArray(required) ? required : [required];
        if (!leaves.some((leaf) => can(leaf))) {
            return <Navigate to="/admin" replace />;
        }
    }

    return children;
};

// =====================================================================
// Cấu trúc Routing Chính của Ứng dụng
// =====================================================================
const App = () => {
    return (
        <AuthProvider>
            <BranchProvider>
            <Router>
                <Routes>
                    {/* Route Công khai */}
                    <Route path="/login" element={<Login />} />
                    {/* Gói 35: trang nhân viên (public, không cần đăng nhập admin) */}
                    <Route path="/cham-cong" element={<ChamCong />} />
                    <Route path="/dang-ky-ca" element={<DangKyCa />} />
                    <Route path="/loi-3-chuyen" element={<Loi3Chuyen />} />
                    {/* Gói 43: trang kho cho NV (public, đăng nhập PIN) */}
                    <Route path="/kiem-ke" element={<KiemKe />} />
                    <Route path="/che-bien" element={<CheBien />} />
                    <Route path="/nhap-kho" element={<NhapKho />} />
                    <Route path="/dat-hang" element={<DatHang />} />
                    <Route path="/xuat-kho" element={<XuatKho />} /> {/* Gói 55 p11z */}
                    <Route path="/chuyen-kho" element={<ChuyenKho />} /> {/* Gói 55 p11z */}
                    <Route path="/xin-nghi" element={<XinNghi />} /> {/* Gói 46 */}
                    <Route path="/nhan-vien" element={<StaffHub />} /> {/* Gói 59: hub NV (QR tại quầy) */}

                    {/* Các Route Bảo mật */}
                    <Route 
                        path="/admin" 
                        element={
                            <PrivateRoute>
                                <Dashboard />
                            </PrivateRoute>
                        } 
                    />

                    {/* Route cho màn hình Mặt hàng */}
                    <Route 
                        path="/admin/products" 
                        element={
                            <PrivateRoute perm="products.list.view">
                                <Products />
                            </PrivateRoute>
                        } 
                    />

                    {/* Gói 25: Quản lý hiển thị mặt hàng theo chi nhánh */}
                    <Route
                        path="/admin/products/visibility"
                        element={
                            <PrivateRoute perm="products.list.view">
                                <ProductVisibility />
                            </PrivateRoute>
                        }
                    />

                    <Route 
                        path="/admin/categories" 
                        element={
                            <PrivateRoute perm="products.categories.view">
                                <Categories />
                            </PrivateRoute>
                        } 
                    />

                    <Route
                        path="/admin/option-groups"
                        element={
                            <PrivateRoute perm="products.options.view">
                                <OptionGroups />
                            </PrivateRoute>
                        }
                    />

                    <Route
                        path="/admin/menus"
                        element={
                            <PrivateRoute perm="products.menus.view">
                                <Menus />
                            </PrivateRoute>
                        }
                    />

                    {/* Gói 25: Quản lý hiển thị thực đơn theo chi nhánh */}
                    <Route
                        path="/admin/menus/visibility"
                        element={
                            <PrivateRoute perm="products.menus.view">
                                <MenuVisibility />
                            </PrivateRoute>
                        }
                    />

                    <Route
                        path="/admin/orders"
                        element={
                            <PrivateRoute perm="orders.list.view">
                                <Orders />
                            </PrivateRoute>
                        }
                    />

                    {/* Gói 3 (2026-10-04): trang quản lý bàn */}
                    <Route
                        path="/admin/tables"
                        element={
                            <PrivateRoute perm="branches.tables.view">
                                <Tables />
                            </PrivateRoute>
                        }
                    />

                    {/* Gói 5 (2026-10-05): CRM + Khuyến mại */}
                    <Route path="/admin/customers" element={<PrivateRoute perm="customers.list.view"><Customers /></PrivateRoute>} />
                    <Route path="/admin/privacy-requests" element={<PrivateRoute perm="customers.privacy.view"><PrivacyRequests /></PrivateRoute>} />
                    <Route path="/admin/privacy-retention" element={<PrivateRoute perm="customers.privacy.view"><PrivacyRetention /></PrivateRoute>} />
                    <Route path="/admin/member-tiers" element={<PrivateRoute perm="customers.tiers.view"><MemberTiers /></PrivateRoute>} />
                    <Route path="/admin/point-exchange" element={<PrivateRoute perm="customers.exchange.view"><PointExchange /></PrivateRoute>} />
                    <Route path="/admin/promotions" element={<PrivateRoute perm="products.promotions.view"><Promotions /></PrivateRoute>} />
                    <Route path="/admin/rd" element={<PrivateRoute perm="products.rd.view"><Rd /></PrivateRoute>} />

                    {/* Spec Phiếu đặt hàng NCC (2026-11-08): route tĩnh phải đứng trước :section */}
                    <Route
                        path="/admin/inventory/purchase-orders"
                        element={
                            <PrivateRoute perm="inventory.purchase.view">
                                <PurchaseOrders />
                            </PrivateRoute>
                        }
                    />
                    {/* Gói 4 (2026-10-04): trang Kho hàng thật */}
                    {/* Gói 55 p11: submenu kho — /admin/inventory/:section */}
                    <Route
                        path="/admin/inventory"
                        element={
                            <PrivateRoute perm="inventory.stock.view">
                                <Inventory />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/inventory/:section"
                        element={
                            <PrivateRoute permBySection={{ inbound: 'inventory.inbound.view', outbound: 'inventory.outbound.view', transfer: 'inventory.transfer.view', stocktake: 'inventory.stocktake.view', movements: 'inventory.stocktake.view', default: 'inventory.stock.view' }}>
                                <Inventory />
                            </PrivateRoute>
                        }
                    />

                    {/* Gói 7p: trang Thiết lập thật (màu chủ đạo) */}
                    <Route
                        path="/admin/settings"
                        element={
                            <PrivateRoute perm={['settings.general.view', 'settings.online.view', 'settings.payments.view', 'settings.sapo.view', 'settings.secrets.view']}>
                                <Settings />
                            </PrivateRoute>
                        }
                    />
                    {/* Gói 8a: trang Kênh bán hàng */}
                    <Route
                        path="/admin/price-lists"
                        element={
                            <PrivateRoute perm="products.prices.view">
                                <PriceLists />
                            </PrivateRoute>
                        }
                    />

                    {/* Gói 15 (2026-10-08): Báo cáo Giám đốc (code từ demo v3 đã chốt) */}
                    <Route
                        path="/admin/reports"
                        element={
                            <PrivateRoute perm={['reports.overview.view', 'reports.revenue.view', 'reports.pnl.view', 'reports.cash.view', 'reports.inventory.view', 'reports.hr.view', 'reports.operations.view', 'reports.menu.view', 'reports.cancelled.view', 'reports.customers.view', 'reports.marketing.view', 'reports.revenue.export']}>
                                <Reports />
                            </PrivateRoute>
                        }
                    />
                    {/* Gói 17 (2026-10-09): Báo cáo kho + Báo cáo thu chi/PNL */}
                    <Route
                        path="/admin/reports/inventory"
                        element={
                            <PrivateRoute perm="reports.inventory.view">
                                <ReportsInventory />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/reports/pnl"
                        element={
                            <PrivateRoute perm="reports.pnl.view">
                                <ReportsPnl />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/qr-order"
                        element={
                            <PrivateRoute perm="settings.online.view">
                                <QrOrder />
                            </PrivateRoute>
                        }
                    />
                    {/* Gói 26: Nhân sự */}
                    <Route path="/admin/staff" element={<PrivateRoute perm="staff.employees.view"><Staff /></PrivateRoute>} />
                    <Route path="/admin/staff/roles" element={<PrivateRoute perm="staff.roles.view"><Roles /></PrivateRoute>} />
                    <Route path="/admin/admin-accounts" element={<PrivateRoute perm="staff.roles.edit"><AdminAccounts /></PrivateRoute>} />
                    <Route path="/admin/staff/salary" element={<PrivateRoute perm={['staff.salary.summary.view', 'staff.salary.detail.view']}><Salary /></PrivateRoute>} />
                    <Route path="/admin/staff/holiday-policy" element={<PrivateRoute perm="staff.salary.config"><HolidayPolicy /></PrivateRoute>} />
                    {/* Gói 35: Chấm công */}
                    <Route path="/admin/attendance" element={<PrivateRoute perm="attendance.grid.view"><AttendanceGrid /></PrivateRoute>} />
                    <Route path="/admin/attendance/violations" element={<PrivateRoute perm="staff.violations.view"><Violations /></PrivateRoute>} />
                    <Route path="/admin/attendance/shifts" element={<PrivateRoute perm="attendance.shifts.view"><WorkShifts /></PrivateRoute>} />
                    <Route path="/admin/attendance/scheduling" element={<PrivateRoute perm="attendance.schedules.view"><Scheduling /></PrivateRoute>} />
                    <Route path="/admin/attendance/requests" element={<PrivateRoute perm="attendance.leaves.view"><LeaveRequests /></PrivateRoute>} />
                    <Route path="/admin/attendance/qr" element={<PrivateRoute perm="attendance.qr.view"><AttendanceQr /></PrivateRoute>} />
                    {/* Gói 2 (2026-10-04): các mục menu Sapo chưa phát triển -> trang ComingSoon */}
                    {[
                        ['/admin/integrations', 'Đối tác tích hợp'],
                    ].map(([path, title]) => (
                        <Route
                            key={path}
                            path={path}
                            element={
                                <PrivateRoute perm="settings.general.view">
                                    <ComingSoon title={title} />
                                </PrivateRoute>
                            }
                        />
                    ))}
                    <Route
                        path="/admin/transactions"
                        element={
                            <PrivateRoute perm="finance.transactions.view">
                                <Transactions />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/transaction-categories"
                        element={
                            <PrivateRoute perm="finance.categories.view">
                                <TransactionCategories />
                            </PrivateRoute>
                        }
                    />
                    {/* Spec ca két POS hợp nhất (2026-12-08) mục 5: Lịch sử ca */}
                    <Route
                        path="/admin/shifts"
                        element={
                            <PrivateRoute perm="finance.transactions.view">
                                <ShiftHistory />
                            </PrivateRoute>
                        }
                    />
                    {/* Spec cài đặt danh sách 2026-10-21: Quỹ + Chi phí trả trước tách khỏi Cài đặt */}
                    <Route
                        path="/admin/accounts"
                        element={
                            <PrivateRoute perm="finance.transactions.view">
                                <Accounts />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/prepaid-expenses"
                        element={
                            <PrivateRoute perm="finance.transactions.view">
                                <PrepaidExpenses />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/partners"
                        element={
                            <PrivateRoute perm="inventory.partners.view">
                                <Partners />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/suppliers"
                        element={
                            <PrivateRoute perm="inventory.partners.view">
                                <Suppliers />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/online"
                        element={
                            <PrivateRoute perm="settings.online.view">
                                <OnlineConfig />
                            </PrivateRoute>
                        }
                    />
                    <Route
                        path="/admin/online/invite-friends"
                        element={
                            <PrivateRoute perm="customers.invite.view">
                                <InviteFriends />
                            </PrivateRoute>
                        }
                    />
                    {/* Cầu nối Sapo — Phần B: map món/tùy chọn + cấu hình */}
                    <Route
                        path="/admin/sapo"
                        element={
                            <PrivateRoute perm="settings.sapo.view">
                                <SapoConfig />
                            </PrivateRoute>
                        }
                    />
                    
                    <Route 
                        path="/pos" 
                        element={
                            <PrivateRoute>
                                <UnifiedPosRoute />
                            </PrivateRoute>
                        } 
                    />
                    
                    <Route
                        path="/pos-v2"
                        element={
                            <PrivateRoute>
                                <UnifiedPosRoute />
                            </PrivateRoute>
                        }
                    />

                    <Route
                        path="/kds"
                        element={
                            <PrivateRoute>
                                <UnifiedPosRoute screen="kitchen" />
                            </PrivateRoute>
                        } 
                    />

                    {/* Bắt lỗi đường dẫn không tồn tại: Mặc định đẩy về admin */}
                    <Route path="*" element={<Navigate to="/admin" replace />} />
                </Routes>
            </Router>
            </BranchProvider>
        </AuthProvider>
    );
};

export default App;