import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getProfile, profileIdentity } from '../api';
import { CouponIcon } from '../components/ZmIcon';
import { TabBar } from './Home';

// SPEC-02: Trang "Ưu đãi của tôi" (L13) — ví coupon cá nhân.
// 3 tab: Đang có / Sắp hết hạn / Đã dùng.
export default function Coupons() {
  const nav = useNavigate();
  const [tab, setTab] = useState('active');
  const [coupons, setCoupons] = useState([]);
  const [loading, setLoading] = useState(true);
  const profile = getProfile();
  const customerId = profile?.customer_id;

  useEffect(() => {
    if (!customerId) { setLoading(false); return; }
    setLoading(true);
    api.myCoupons(profileIdentity(profile), tab)
      .then((list) => setCoupons(list || []))
      .catch(() => setCoupons([]))
      .finally(() => setLoading(false));
  }, [customerId, tab]);

  const fmtDate = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
  };

  const discountText = (p) => {
    if (!p) return '';
    if (p.type === 'percent') return `Giảm ${p.value}%${p.max_discount_amount ? ` (tối đa ${Number(p.max_discount_amount).toLocaleString('vi-VN')}đ)` : ''}`;
    if (p.type === 'bogo' || p.gift_mode === 'same_item') return 'Mua 1 tặng 1 — tặng chính món đang mua';
    if (p.type === 'gift') return `Tặng món cố định${p.gift_product_name ? `: ${p.gift_product_name}` : ''}`;
    if (p.type === 'shipping') return 'Giảm phí giao hàng';
    return `Giảm ${Number(p.value).toLocaleString('vi-VN')}đ`;
  };
  // Điều kiện coupon render động từ cấu hình (22/12/2026): mô tả/điều
  // khoản máy chủ trả, đơn tối thiểu, không chồng, hạn trên coupon.
  const termsText = (c) => {
    const p = c.promotion;
    if (!p) return '';
    const parts = [];
    if (p.description) parts.push(p.description);
    if (Number(p.min_order_amount) > 0) parts.push(`Đơn tối thiểu ${Number(p.min_order_amount).toLocaleString('vi-VN')}đ.`);
    parts.push('Mỗi đơn tối đa 1 coupon' + (p.stack_with_coupon ? '.' : ', không cộng dồn với ưu đãi khác.'));
    if (p.terms && p.terms !== p.description) parts.push(p.terms);
    return parts.join(' ');
  };

  if (!customerId) {
    return (
      <div className="zm-page">
        <div className="zm-header"><button className="zm-back" onClick={() => nav(-1)}>←</button><h1><CouponIcon size={22} /> Ưu đãi của tôi</h1></div>
        <div style={{ padding: 24, textAlign: 'center', color: '#888' }}>
          Vui lòng vào Tài khoản để liên kết số điện thoại trước.
        </div>
        <TabBar />
      </div>
    );
  }

  return (
    <div className="zm-page">
      <div className="zm-header"><button className="zm-back" onClick={() => nav(-1)}>←</button><h1><CouponIcon size={22} /> Ưu đãi của tôi</h1></div>

      <div style={{ display: 'flex', gap: 8, padding: '12px 16px 0' }}>
        {[
          ['active', 'Đang có'],
          ['expiring', 'Sắp hết hạn'],
          ['used', 'Đã dùng'],
        ].map(([v, label]) => (
          <button
            key={v}
            onClick={() => setTab(v)}
            style={{
              flex: 1, padding: '12px 0', minHeight: 44, borderRadius: 8, border: 'none', // UX 2026-10-26: tab cao 44px
              background: tab === v ? '#24305E' : '#f0f0f0',
              color: tab === v ? '#fff' : '#666', fontWeight: 700, fontSize: 13,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ padding: 16 }}>
        {loading ? (
          <div style={{ textAlign: 'center', color: '#999', padding: 32 }}>Đang tải...</div>
        ) : coupons.length === 0 ? (
          <div style={{ textAlign: 'center', color: '#999', padding: 32 }}>
            {tab === 'active' ? 'Chưa có ưu đãi nào.' : tab === 'expiring' ? 'Không có ưu đãi sắp hết hạn.' : 'Chưa dùng ưu đãi nào.'}
          </div>
        ) : (
          coupons.map((c) => (
            <div key={c.id} style={{
              background: '#fff', borderRadius: 12, padding: 14, marginBottom: 12,
              // Spec KM chống mã C5: coupon chưa thỏa điều kiện hiện tại → hiện MỜ kèm lý do
              border: '1px solid #eee', opacity: c.status !== 'active' || c.usable_now === false ? 0.6 : 1,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}><CouponIcon size={17} /><span>{c.promotion?.name}</span></div>
                  <div style={{ fontSize: 13, color: '#b26a00', fontWeight: 700, marginTop: 4 }}> {/* UX: cam đậm đủ tương phản trên trắng */}
                    {discountText(c.promotion)}
                  </div>
                  <div style={{ fontSize: 12, color: '#999', marginTop: 4 }}>
                    Mã: {c.code}
                    {c.expires_at && <> · Hạn dùng: {fmtDate(c.expires_at)}</>}
                  </div>
                  {termsText(c) && (
                    <div style={{ fontSize: 12, color: '#666', marginTop: 4, lineHeight: 1.5 }}>{termsText(c)}</div>
                  )}
                  {c.status === 'active' && c.usable_now === false && c.reason_text && (
                    <div style={{ fontSize: 12, color: '#b45309', marginTop: 4 }}>ⓘ {c.reason_text}</div>
                  )}
                </div>
                {c.status === 'active' && (
                  <button
                    onClick={() => nav('/checkout', { state: { couponId: c.id } })}
                    style={{
                      background: '#F5A623', color: '#3a2a00', border: 'none', // UX: chữ nâu đậm trên cam như OACard (trắng/cam ~2:1)
                      borderRadius: 8, padding: '12px 16px', minHeight: 44, fontWeight: 700, fontSize: 13,
                    }}
                  >
                    Dùng ngay
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
      <TabBar />
    </div>
  );
}
