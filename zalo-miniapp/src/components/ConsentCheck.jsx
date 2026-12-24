import React, { useEffect, useState } from 'react';
import PrivacyPolicy, { FALLBACK_POLICY_VERSION } from './PrivacyPolicy';
import { api } from '../api';

// Đợt 3 NĐ13 (2026-12-12) mục 3.3: ô đồng ý TÁCH ĐÔI theo mục đích.
// Ô A (thành viên & vận hành) bắt buộc, không tích sẵn, liệt kê nhóm dữ
// kiện + link chính sách. Ô B (tiếp thị) tùy chọn, không tích sẵn, ghi rõ
// không bắt buộc. Component báo policy_version khách đang thấy qua
// onPolicyVersion (bản dự phòng trước, bản server khi tải được) để mọi
// điểm dùng gửi kèm marketing_consent + policy_version trong payload.
export default function ConsentCheck({ checked, onChange, marketingChecked = false, onMarketingChange, onPolicyVersion }) {
  const [showPrivacy, setShowPrivacy] = useState(false);

  useEffect(() => {
    if (!onPolicyVersion) return;
    onPolicyVersion(FALLBACK_POLICY_VERSION);
    let alive = true;
    api.privacyPolicy()
      .then((d) => { if (alive && d?.version) onPolicyVersion(String(d.version)); })
      .catch(() => { /* mất mạng: giữ phiên bản dự phòng khách đang thấy */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const row = { display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, color: '#555', cursor: 'pointer', lineHeight: 1.5, minHeight: 44, padding: '4px 0' };
  const box = { marginTop: 3, width: 18, height: 18, flexShrink: 0 };
  return (
    <>
      <label style={row}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={box} />
        <span>
          Tôi đồng ý cho Daybreak xử lý dữ liệu cá nhân của tôi (số điện thoại, tên, địa chỉ giao hàng và lịch sử đơn hàng) cho mục đích quản lý thành viên, tích điểm và thông báo về đơn hàng của tôi.{' '}
          <span onClick={(e) => { e.preventDefault(); setShowPrivacy(true); }} style={{ color: '#24305E', fontWeight: 700, textDecoration: 'underline' }}>Xem chính sách</span>
        </span>
      </label>
      {onMarketingChange && (
        <label style={row}>
          <input type="checkbox" checked={marketingChecked} onChange={(e) => onMarketingChange(e.target.checked)} style={box} />
          <span>
            Tôi đồng ý nhận tin khuyến mại, ưu đãi và sự kiện của Daybreak. <b>Không bắt buộc — bạn vẫn tích điểm bình thường</b> nếu không chọn mục này, và tắt được bất cứ lúc nào trong Tài khoản.
          </span>
        </label>
      )}
      <PrivacyPolicy open={showPrivacy} onClose={() => setShowPrivacy(false)} />
    </>
  );
}
