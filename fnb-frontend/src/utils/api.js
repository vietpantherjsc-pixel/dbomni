// Gói 37e: base URL gọi API.
// - Mặc định '/api' (tương đối): lúc dev chạy qua proxy Vite,
//   lúc production cùng host với web server (nginx route /api → Laravel).
// - Nếu API ở host khác frontend: build với biến môi trường, KHÔNG sửa code:
//   VITE_API_BASE=https://api.ten-mien.com/api npm run build
import axios from 'axios';

export const API = import.meta.env.VITE_API_BASE || '/api';

// Audit toàn diện 2026-10-21 🟠6 — SỬA GỐC họ lỗi "Unauthenticated.":
// Trước đây token được gắn vào axios.defaults bằng useEffect của AuthProvider;
// React chạy effect của component con TRƯỚC provider khi mount (F5/deep-link)
// → request đầu tiên có thể bay đi khi chưa có header → 401 oan.
// Nay dùng REQUEST INTERCEPTOR trên axios mặc định: token được đọc từ
// localStorage NGAY TẠI THỜI ĐIỂM request chạy — không phụ thuộc thứ tự mount,
// phủ mọi file dùng axios (Admin/POS/KDS). Chỉ gắn khi request chưa tự mang
// header Authorization (tôn trọng các luồng gắn tường minh như token nhân viên).
// Module này được main.jsx nạp đầu tiên nên interceptor luôn đăng ký trước render.
if (!axios.__authInterceptorInstalled) {
    axios.__authInterceptorInstalled = true;
    axios.interceptors.request.use((config) => {
        const hasAuth = !!(config.headers && (config.headers.Authorization || config.headers.authorization));
        if (!hasAuth) {
            try {
                const t = localStorage.getItem('access_token');
                if (t) {
                    config.headers = config.headers || {};
                    config.headers.Authorization = `Bearer ${t}`;
                }
            } catch { /* localStorage không khả dụng — bỏ qua */ }
        }
        return config;
    });
}

// Lệnh Đại Vương 2026-12-02: frontend KHÔNG hiển thị message thô liên quan
// đến code (tên class/model, SQL, lỗi framework). Backend đã có lưới chặn ở
// exception handler; đây là lớp phòng thủ thứ hai tại client: interceptor
// sàng message của MỌI response lỗi axios — message nghiệp vụ tiếng Việt
// giữ nguyên, dấu vết nội bộ/rỗng -> câu thân thiện theo mã HTTP. Nhờ sàng
// tại trung tâm nên mọi chỗ đọc err.response.data.message đều an toàn.
// Bảng câu báo lỗi toàn hệ (Đại Vương chốt 2026-12-02) — phía nhân viên
// (POS/Hub/Admin): mã nào có trong bảng thì hiện câu theo mã; còn lại giữ
// message nghiệp vụ của server (vốn đã theo ngữ cảnh) qua bộ sàng dưới đây.
export const ERROR_COPY = {
    SELF_APPROVAL_BLOCKED: 'Bạn không thể tự duyệt phiếu do chính mình tạo. Nhờ người khác duyệt phiếu này.',
    MUST_CHANGE_PASSWORD: 'Bạn đang dùng mật khẩu tạm. Đổi mật khẩu mới để tiếp tục vào làm việc nhé.',
    PIN_REQUIRED: 'Thao tác này cần nhập lại PIN của bạn. Nhập PIN để tiếp tục.',
    NOT_OWNER: 'Thao tác này chỉ Chủ sở hữu thực hiện được. Đăng nhập tài khoản Chủ sở hữu để tiếp tục.',
    OUT_OF_SCOPE: 'Dữ kiện này nằm ngoài phạm vi chi nhánh của bạn nên không xem được.',
    pos_no_discount_permission: 'Tài khoản của bạn không có quyền chiết khấu. Nhờ quản lý xử lý hoặc đăng nhập tài khoản có quyền.',
    pos_no_item_discount_permission: 'Tài khoản của bạn không có quyền giảm giá món. Nhờ quản lý xử lý giúp.',
    order_not_paid_state: 'Đơn này chưa được xác nhận thanh toán nên không thực hiện được thao tác. Kiểm tra lại trạng thái đơn.',
    claim_qr_order_cancelled: 'Đơn đã hủy nên không tạo mã QR tích điểm được.',
    employee_wrong_branch: 'Bạn không được phân công tại chi nhánh này nên không thao tác được. Kiểm tra lại chi nhánh đang chọn.',
    order_branch_forbidden: 'Đơn này thuộc chi nhánh bạn không được phân công. Chuyển đúng chi nhánh hoặc nhờ tài khoản có phạm vi toàn hệ.',
    unauthenticated: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.',
    not_found: 'Không tìm thấy dữ liệu yêu cầu.',
    forbidden: 'Bạn không có quyền thực hiện thao tác này.',
    validation_failed: 'Dữ liệu chưa hợp lệ, vui lòng kiểm tra lại.',
    too_many_requests: 'Thao tác quá nhanh, vui lòng thử lại sau.',
    method_not_allowed: 'Thao tác không được hỗ trợ.',
    server_error: 'Đã có lỗi xảy ra, vui lòng thử lại sau.',
    // Đợt 4 mục B: mã lỗi nghiệp vụ bổ sung (chế biến, giá, KM/voucher,
    // đổi điểm, minigame, tách/gộp/hủy đơn). Câu theo mã là câu chung;
    // câu server kèm tên món/nguyên liệu cụ thể vẫn đúng tình huống hơn
    // nên các mã có tên riêng không đưa vào bảng này.
    order_item_no_price: 'Món chưa có giá cho kênh đang chọn nên chưa tạo đơn được. Kiểm tra lại giá của món nhé.',
    // Spec giỏ POS gắn CN ca (2026-12-19): máy chủ chặn đơn POS lệch CN/ca giỏ.
    pos_cart_branch_mismatch: 'Giỏ đang thuộc chi nhánh khác với chi nhánh của ca đang mở nên chưa tạo đơn được. Hãy lưu đơn hoặc xóa giỏ rồi thử lại nhé.',
    price_mismatch: 'Giá món vừa thay đổi. Vui lòng tải lại thực đơn và thử lại.',
    voucher_invalid: 'Mã khuyến mãi không hợp lệ hoặc đã bị khóa.',
    voucher_usage_exhausted: 'Mã khuyến mãi đã hết lượt sử dụng.',
    voucher_expired: 'Mã khuyến mãi đã hết hạn.',
    voucher_not_started: 'Mã khuyến mãi chưa đến thời gian áp dụng.',
    voucher_min_order: 'Đơn hàng chưa đạt mức tối thiểu để áp dụng mã khuyến mãi này.',
    voucher_customer_limit: 'Khách hàng này đã dùng hết lượt của mã khuyến mãi.',
    promotion_not_eligible: 'Khuyến mại không còn đủ điều kiện áp dụng.',
    points_insufficient: 'Chưa đủ điểm để đổi. Tích thêm điểm rồi quay lại nhé.',
    points_item_unavailable: 'Món đổi này hiện không còn áp dụng.',
    points_coupon_template_paused: 'Mẫu coupon của món đổi này đang tạm dừng. Vui lòng thử lại sau hoặc chọn món khác.',
    points_tier_required: 'Món đổi này chỉ dành cho hạng thành viên cao hơn.',
    points_exchange_customer_limit: 'Bạn đã đạt giới hạn đổi món này.',
    points_exchange_daily_limit: 'Món này đã hết lượt đổi hôm nay. Vui lòng quay lại ngày mai.',
    points_coupon_issue_failed: 'Không phát được coupon cho món đổi này. Điểm của bạn không bị trừ.',
    order_already_cancelled: 'Đơn hàng này đã được hủy trước đó.',
    order_split_not_allowed: 'Không thể tách đơn đã hoàn thành hoặc đã hủy.',
    order_split_item_not_in_order: 'Món được chọn không thuộc đơn này. Vui lòng tải lại đơn và thử lại.',
    order_split_quantity_exceeds: 'Số lượng tách vượt quá số lượng món trong đơn.',
    order_merge_target_closed: 'Đơn đích đã hoàn thành hoặc đã hủy.',
    order_merge_branch_mismatch: 'Đơn được chọn khác chi nhánh, không thể gộp.',
    order_merge_source_closed: 'Đơn được chọn đã hoàn thành hoặc đã hủy.',
    order_finalize_not_held: 'Chỉ thanh toán được đơn đang lưu.',
    channel_selection_missing: 'Chưa chọn kênh bán nào để cập nhật. Vui lòng chọn ít nhất một kênh rồi thử lại.',
    channel_not_found: 'Kênh bán được chọn không còn tồn tại. Vui lòng tải lại trang và thử lại.',
    minigame_paused: 'Minigame đang tạm nghỉ.',
    minigame_game_paused: 'Game đang tạm nghỉ.',
    minigame_daily_limit: 'Bạn đã hết lượt chơi có thưởng hôm nay.',
    minigame_session_invalid: 'Phiên chơi không hợp lệ.',
    minigame_session_used: 'Phiên đã được nộp hoặc không còn hiệu lực.',
    minigame_session_expired: 'Phiên đã quá hạn nộp kết quả.',
    minigame_game_unsupported: 'Game không còn được hỗ trợ.',
    minigame_result_invalid: 'Dữ kiện kết quả không hợp lệ.',
    minigame_score_invalid: 'Điểm không hợp lệ.',
    minigame_catch_exceeds_schedule: 'Số lượng hứng vượt quá lịch rơi của phiên.',
    minigame_score_exceeds_max: 'Điểm vượt quá mức tối đa của phiên.',
    minigame_session_not_revocable: 'Phiên không ở trạng thái thu hồi được.',
};
const INTERNAL_MSG_RE = /(No query results|SQLSTATE|\[App\\|Exception|Stack trace|Undefined|Attempt to|Call to|syntax error|Unauthenticated|Too Many Attempts|Network Error|Request failed with status)/i;
const NET_CODES = new Set(['unauthenticated', 'not_found', 'forbidden', 'validation_failed', 'too_many_requests', 'method_not_allowed', 'server_error', 'request_error']);
export function friendlyMessage(data, status) {
    const code = (data && (data.code || data.error)) || null;
    const rawMsg = (data && typeof data.message === 'string') ? data.message.trim() : '';
    // Mã tầng lưới: message server đã là câu của lưới hoặc câu nghiệp vụ chủ
    // đích (abort) — giữ nguyên, chỉ thay khi message rỗng/dấu vết nội bộ.
    if (code && NET_CODES.has(code) && rawMsg && !INTERNAL_MSG_RE.test(rawMsg)) return rawMsg;
    if (code && ERROR_COPY[code]) return ERROR_COPY[code];
    const m = (data && typeof data.message === 'string') ? data.message.trim() : '';
    if (m && !INTERNAL_MSG_RE.test(m)) return m;
    if (status === 404) return 'Không tìm thấy dữ liệu yêu cầu.';
    if (status === 401) return 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.';
    if (status === 403) return 'Bạn không có quyền thực hiện thao tác này.';
    if (status === 422) return 'Dữ liệu chưa hợp lệ, vui lòng kiểm tra lại.';
    if (status === 429) return 'Thao tác quá nhanh, vui lòng thử lại sau.';
    return 'Đã có lỗi xảy ra, vui lòng thử lại sau.';
}
if (!axios.__errSanitizerInstalled) {
    axios.__errSanitizerInstalled = true;
    axios.interceptors.response.use(null, (error) => {
        try {
            if (error && error.response && error.response.data && typeof error.response.data === 'object') {
                error.response.data.message = friendlyMessage(error.response.data, error.response.status);
            } else if (error && !error.response) {
                // Mất mạng / server không phản hồi: axios để message tiếng Anh thô.
                error.message = 'Không kết nối được máy chủ, vui lòng kiểm tra mạng và thử lại.';
            }
        } catch { /* sàng lỗi không được làm hỏng luồng lỗi gốc */ }
        return Promise.reject(error);
    });
}
