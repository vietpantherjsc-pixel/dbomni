import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';

// Spec P4-P5 (khắc phục kiểm duyệt Zalo): popup "Chính sách — Điều khoản Mini App Daybreak Đặt món".
// KHÔNG link ngoài. Đủ 5 nội dung: đơn vị chủ quản, dữ liệu thu thập, mục đích,
// thời gian lưu trữ, cách rút lại đồng ý + liên hệ.
//
// Gói chính sách vào Cài đặt Admin (2026-11-06): nội dung do Admin tự sửa ở
// Thiết lập, popup mở là gọi GET /online/privacy-policy lấy bản mới nhất.
// Trong lúc chờ VÀ khi gọi hỏng/mất mạng, popup hiện ngay BẢN DỰ PHÒNG viết
// sẵn dưới đây (nguyên văn nội dung gốc) — không spinner chặn đọc, không
// popup rỗng trong mọi trường hợp. Nội dung nhận về là văn bản thuần, render
// dạng text giữ xuống dòng (pre-line), KHÔNG render HTML.
// Đợt 3 NĐ13 (2026-12-12): bản dự phòng 6 mục theo spec BA 5.2 (thêm mục
// chia sẻ bên thứ ba) + phiên bản/ngày hiện rõ. FALLBACK_POLICY_VERSION là
// phiên bản khách thật sự nhìn thấy khi mất mạng — ConsentCheck gửi kèm
// policy_version này để sổ vết ghi đúng bản đã đồng ý.
export const FALLBACK_POLICY_VERSION = '2.0';
export const FALLBACK_POLICY_UPDATED = '12/12/2026';
const FALLBACK_SECTIONS = [
    { title: 'Đơn vị chủ quản', content: 'Daybreak Tea & Coffee — hệ thống cửa hàng trà & cà phê. Mọi thông tin liên hệ hiển thị tại trang chủ ứng dụng theo từng chi nhánh.' },
    { title: 'Dữ liệu chúng tôi thu thập', content: 'Số điện thoại · tên · ngày sinh (nếu bạn cung cấp) · email (tự nguyện) · địa chỉ giao hàng và tọa độ điểm giao · vị trí hiện tại khi bạn cho phép để tính phí giao · lịch sử đơn hàng và điểm tích lũy · định danh Zalo và trạng thái quan tâm OA · thông tin xuất hóa đơn khi bạn yêu cầu · mã giới thiệu nếu bạn đăng ký qua lời mời.' },
    { title: 'Mục đích sử dụng', content: 'Mục đích thành viên & vận hành (bắt buộc để có tài khoản): quản lý tài khoản thành viên, tích điểm/đổi ưu đãi theo hạng, thông báo về đơn hàng của chính bạn, hỗ trợ khách. Mục đích tiếp thị (chỉ khi bạn đồng ý riêng): gửi chương trình khuyến mại, ưu đãi và thông báo sự kiện — bạn tắt được bất cứ lúc nào trong mục Quyền riêng tư của tôi, việc tắt không ảnh hưởng tích điểm.' },
    { title: 'Chia sẻ với bên thứ ba', content: 'Nền tảng Zalo (đăng nhập, thanh toán, nhắn tin) · đối tác giao hàng nhận tên, số điện thoại, địa chỉ và tọa độ điểm giao để thực hiện giao hàng · dịch vụ bản đồ nhận chuỗi địa chỉ bạn nhập để gợi ý địa chỉ và tính khoảng cách (một phần xử lý có thể diễn ra trên máy chủ ngoài Việt Nam) · nhà cung cấp hạ tầng lưu trữ hệ thống. Daybreak không bán dữ liệu cá nhân và không chia sẻ cho quảng cáo của bên thứ ba.' },
    { title: 'Thời gian lưu trữ', content: 'Dữ liệu thành viên được giữ trong thời gian bạn sử dụng dịch vụ; nếu 24 tháng liên tục không có tương tác, chúng tôi ẩn danh hóa hồ sơ (xóa thông tin định danh, giữ số liệu đơn hàng đã ẩn danh cho đối soát). Thông tin hóa đơn giữ theo thời hạn pháp luật thuế quy định. Dữ liệu đã xóa/ẩn danh có thể còn trong bản sao lưu hệ thống tối đa 14 ngày trước khi bị ghi đè.' },
    { title: 'Quyền của bạn', content: 'Xem dữ liệu đang giữ · yêu cầu bản sao · chỉnh sửa · tắt đồng ý tiếp thị bất cứ lúc nào trong ứng dụng · yêu cầu xóa dữ liệu trong ứng dụng (mục Quyền riêng tư của tôi) hoặc liên hệ cửa hàng — chúng tôi xác nhận tiếp nhận ngay và hoàn tất xử lý trong 7 ngày làm việc · khiếu nại tới cơ quan chức năng theo quy định pháp luật. Bạn vẫn có thể xem thực đơn và đặt món mà không cần đăng nhập thành viên.' },
];
const FALLBACK_UPDATED_TEXT = 'Daybreak có thể cập nhật chính sách này; phiên bản mới nhất luôn hiển thị tại đây.';

export default function PrivacyPolicy({ open, onClose }) {
    const [sections, setSections] = useState(FALLBACK_SECTIONS);
    const [updatedText, setUpdatedText] = useState(FALLBACK_UPDATED_TEXT);
    const [version, setVersion] = useState(FALLBACK_POLICY_VERSION);
    const [updatedAt, setUpdatedAt] = useState(FALLBACK_POLICY_UPDATED);

    useEffect(() => {
        if (!open) return;
        let alive = true;
        api.privacyPolicy()
            .then((d) => {
                if (!alive || !d || !Array.isArray(d.sections) || d.sections.length < 5) return; // Đợt 3: nới ≥5 mục (bản cũ 5 mục vẫn hiện)
                setSections(d.sections.map((s) => ({ title: String(s.title ?? ''), content: String(s.content ?? '') })));
                if (d.updated_text) setUpdatedText(String(d.updated_text));
                if (d.version) setVersion(String(d.version));
                if (d.updated_at) setUpdatedAt(String(d.updated_at).slice(0, 10).split('-').reverse().join('/'));
            })
            .catch(() => { /* mất mạng / lỗi: giữ bản dự phòng đang hiện */ });
        return () => { alive = false; };
    }, [open ]);

    if (!open) return null;
    // Vá 2026-11-05 (lỗi bị thanh menu dưới che): popup PHẢI render qua portal
    // ra document.body. Trước đây nó nằm trong thẻ đăng ký ở Account.jsx —
    // thẻ đó là position:relative + zIndex:2, tạo stacking context nhốt toàn
    // bộ con cháu ở mức 2, nên zIndex 9999 của tấm che vẫn thua .zm-tabbar
    // (z-index 20 ở gốc) và đáy popup trượt xuống dưới thanh menu. Portal đưa
    // tấm che về gốc, 9999 thắng mọi thanh cố định; nội dung không đổi.
    return createPortal(
        <div
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 9999, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
            onClick={onClose}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{ background: '#fff', borderRadius: '16px 16px 0 0', maxHeight: '85vh', width: '100%', maxWidth: 560, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
            >
                <div style={{ padding: '16px 20px 12px', borderBottom: '1px solid #eee', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ fontWeight: 800, fontSize: 16, color: '#24305E' }}>Chính sách — Điều khoản Mini App Daybreak Đặt món</div>
                    <button onClick={onClose} style={{ border: 'none', background: '#f3f4f6', borderRadius: 20, width: 32, height: 32, fontSize: 16, cursor: 'pointer' }}>✕</button>
                </div>
                {/* U-02 (gói chính sách 2026-11-06): đệm đáy tính cả chiều cao
                    thanh menu (56px) + safe-area + 24px khoảng thở — trước đây
                    cố định 28px làm dòng cuối bị thanh menu che. */}
                <div style={{ padding: '16px 20px calc(56px + env(safe-area-inset-bottom, 0px) + 24px)', overflowY: 'auto', fontSize: 13.5, lineHeight: 1.65, color: '#333' }}>
                    {sections.map((s, i) => (
                        <React.Fragment key={i}>
                            <h4 style={{ margin: '0 0 6px', color: '#24305E' }}>{i + 1}. {s.title}</h4>
                            <p style={{ margin: '0 0 12px', whiteSpace: 'pre-line' }}>{s.content}</p>
                        </React.Fragment>
                    ))}

                    <p style={{ margin: '12px 0 0', fontSize: 12, color: '#888' }}>Phiên bản {version} · Cập nhật: {updatedAt}. {updatedText}</p>
                </div>
            </div>
        </div>,
        document.body
    );
}
