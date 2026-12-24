import React, { useEffect, useState } from 'react';
import { api, fmt } from '../api';
import { fmtDate } from '../utils/format';
import PrivacyPolicy, { FALLBACK_POLICY_VERSION } from './PrivacyPolicy';

// Đợt 3 NĐ13 (2026-12-12) mục 3.3–3.5: mục "Quyền riêng tư của tôi" +
// màn xác nhận lần đầu cho khách pos_verbal + màn mời bật tiếp thị.
// Dữ kiện từ GET /online/customer/privacy; đọc phòng thủ nhiều hình dạng
// trường (backend dựng song song theo hợp đồng) nhưng chỉ hiện dữ kiện
// thật nhận về. Mọi lỗi hiện câu tiếng Việt từ api.js (đã sàng message).

const NAVY = '#24305E';
const btn = { minHeight: 44, borderRadius: 10, fontSize: 13.5, fontWeight: 700, cursor: 'pointer', padding: '0 14px' };
const btnPrimary = { ...btn, border: 0, background: NAVY, color: '#fff' };
const btnOutline = { ...btn, border: '1px solid #d6dce9', background: '#fff', color: NAVY };
const errBox = { background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 10, padding: '8px 10px', fontSize: 12.5, fontWeight: 600, marginTop: 10 };
const okBox = { background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', borderRadius: 10, padding: '8px 10px', fontSize: 12.5, fontWeight: 600, marginTop: 10 };

function Switch({ on, disabled, onToggle, label }) {
  return (
    <button type="button" role="switch" aria-checked={!!on} aria-label={label} disabled={disabled}
      onClick={() => onToggle(!on)}
      style={{ width: 52, height: 44, flexShrink: 0, border: 0, background: 'none', cursor: disabled ? 'wait' : 'pointer', padding: 0, display: 'flex', alignItems: 'center' }}>
      <span style={{ width: 48, height: 28, borderRadius: 999, background: on ? '#1E9E62' : '#cbd5e1', position: 'relative', transition: 'background .2s', display: 'block' }}>
        <span style={{ position: 'absolute', top: 3, left: on ? 23 : 3, width: 22, height: 22, borderRadius: '50%', background: '#fff', transition: 'left .2s', boxShadow: '0 1px 3px rgba(0,0,0,.25)' }} />
      </span>
    </button>
  );
}

// Chuẩn hóa trạng thái A/B từ payload privacy hoặc hồ sơ khách.
export function consentState(src) {
  const d = src || {};
  const m = d.membership || d.consent?.membership || {};
  const k = d.marketing || d.consent?.marketing || {};
  const cust = d.customer || d.profile || d;
  const marketingOn = k.enabled ?? k.granted ?? d.marketing_consent ?? cust.marketing_consent ?? cust.marketing_enabled
    ?? ((k.at || d.marketing_consent_at || cust.marketing_consent_at) && !(k.revoked_at || d.marketing_consent_revoked_at || cust.marketing_consent_revoked_at) ? true : false);
  return {
    membershipAt: m.at || m.granted_at || d.consent_agreed_at || cust.consent_agreed_at || null,
    membershipSource: m.source || d.consent_source || cust.consent_source || null,
    marketingOn: !!marketingOn,
    marketingAt: k.at || k.granted_at || d.marketing_consent_at || cust.marketing_consent_at || null,
    marketingRevokedAt: k.revoked_at || d.marketing_consent_revoked_at || cust.marketing_consent_revoked_at || null,
    confirmPending: !!(d.consent_confirm_pending ?? cust.consent_confirm_pending),
  };
}

const SOURCE_LABEL = {
  zalo_register: 'Đăng ký bằng Zalo', checkout: 'Đặt đơn lần đầu', code_login: 'Đăng nhập mã thành viên (cũ)',
  group_order: 'Đơn nhóm', minigame: 'Minigame', pos_verbal: 'Đồng ý miệng tại quầy',
  admin: 'Nhân viên ghi nhận', account_toggle: 'Tự bật/tắt trong Tài khoản', system: 'Hệ thống',
};
const PURPOSE_LABEL = { membership: 'Thành viên & vận hành', marketing: 'Tiếp thị' };

// Màn xác nhận 1 chạm cho khách nhân viên tạo tay (pos_verbal) lần đầu
// đăng nhập: kèm link chính sách + công tắc B tùy chọn. Bỏ qua không
// chặn đặt món; phía Account nhắc tối đa 1 lần/phiên.
export function ConsentConfirmCard({ onDone, onSkip }) {
  const [marketing, setMarketing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showPolicy, setShowPolicy] = useState(false);
  const [policyVersion, setPolicyVersion] = useState(FALLBACK_POLICY_VERSION);
  useEffect(() => {
    api.privacyPolicy().then((d) => { if (d?.version) setPolicyVersion(String(d.version)); }).catch(() => {});
  }, []);
  const confirm = async () => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      await api.confirmConsent(marketing, policyVersion);
      onDone && onDone();
    } catch (e) { setErr(e.message || 'Chưa xác nhận được, vui lòng thử lại sau.'); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ background: '#fff', border: '1px solid #e3e8f2', borderRadius: 12, padding: 14, marginTop: 12 }}>
      <div style={{ fontSize: 15, fontWeight: 800, color: NAVY }}>Xác nhận thông tin thành viên</div>
      <div style={{ fontSize: 13, color: '#555', lineHeight: 1.55, marginTop: 4 }}>
        Hồ sơ của bạn được tạo tại quầy theo đồng ý miệng. Bạn xác nhận cho Daybreak lưu số điện thoại, tên, địa chỉ giao hàng và lịch sử đơn hàng để quản lý thành viên và tích điểm nhé.{' '}
        <span onClick={() => setShowPolicy(true)} style={{ color: NAVY, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>Xem chính sách</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
        <div style={{ flex: 1, fontSize: 13, color: '#333', lineHeight: 1.45 }}>
          Nhận tin khuyến mại, ưu đãi và sự kiện <span style={{ color: '#888' }}>(không bắt buộc — bạn vẫn tích điểm bình thường)</span>
        </div>
        <Switch on={marketing} onToggle={setMarketing} label="Nhận tin khuyến mại" />
      </div>
      {err && <div style={errBox}>⚠ {err}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button style={{ ...btnPrimary, flex: 1 }} disabled={busy} onClick={confirm}>{busy ? 'Đang xác nhận…' : 'Xác nhận'}</button>
        <button style={{ ...btnOutline, flex: 1 }} disabled={busy} onClick={onSkip}>Để sau</button>
      </div>
      <PrivacyPolicy open={showPolicy} onClose={() => setShowPolicy(false)} />
    </div>
  );
}

export default function PrivacyCenter({ customer, onChanged }) {
  const [data, setData] = useState(null);
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [showMine, setShowMine] = useState(false);
  const [deleteStep, setDeleteStep] = useState(0); // 0 đóng · 1 giải thích · 2 xác nhận cuối
  const [showPolicy, setShowPolicy] = useState(false);

  const load = async () => {
    try {
      const d = await api.customerPrivacy();
      setData(d || {});
      setLoadErr('');
      return d;
    } catch (e) {
      setLoadErr(e.message || 'Chưa tải được thông tin quyền riêng tư.');
      return null;
    }
  };
  useEffect(() => { load(); }, []);

  const st = consentState(data || customer);
  const profile = data?.profile || data?.customer || customer || {};
  const points = data?.points ?? profile.points ?? customer?.loyalty?.points ?? customer?.points;
  const addresses = data?.addresses || [];
  const history = data?.consent_events || data?.consent_history || data?.history || [];
  const requests = data?.privacy_requests || data?.requests || [];

  const toggleMarketing = async (enabled) => {
    if (busy) return;
    setBusy('marketing'); setErr(''); setMsg('');
    try {
      const r = await api.setMarketingConsent(enabled);
      // Gộp đáp về vào dữ kiện đang hiện để trạng thái khớp server ngay.
      setData((d) => ({ ...(d || {}), ...(r && typeof r === 'object' ? r : {}), marketing_consent: enabled, marketing: { ...(d?.marketing || {}), enabled, at: enabled ? (r?.marketing_consent_at || new Date().toISOString()) : (d?.marketing?.at || null), revoked_at: enabled ? null : new Date().toISOString() } }));
      setMsg(enabled ? 'Đã bật nhận tin khuyến mại. Cảm ơn bạn!' : 'Đã tắt nhận tin khuyến mại — bạn vẫn tích điểm bình thường.');
      onChanged && onChanged();
    } catch (e) { setErr(e.message || 'Chưa đổi được lựa chọn, vui lòng thử lại sau.'); }
    finally { setBusy(''); }
  };

  const sendRequest = async (type) => {
    if (busy) return;
    setBusy(type); setErr(''); setMsg('');
    try {
      const r = await api.createPrivacyRequest(type);
      const code = r?.code || r?.request_code || '';
      setMsg(type === 'delete_account'
        ? `Đã tiếp nhận yêu cầu xóa dữ liệu${code ? ` — mã yêu cầu ${code}` : ''}. Quán sẽ xử lý trong 7 ngày làm việc.`
        : `Đã tiếp nhận yêu cầu bản sao dữ liệu${code ? ` — mã yêu cầu ${code}` : ''}. Quán sẽ gửi bản sao qua kênh bạn chọn trong 7 ngày làm việc.`);
      setDeleteStep(0);
      load();
    } catch (e) { setErr(e.message || 'Chưa gửi được yêu cầu, vui lòng thử lại sau.'); }
    finally { setBusy(''); }
  };

  if (loadErr && !data) {
    return (
      <div style={{ paddingTop: 12 }}>
        <div style={errBox}>⚠ {loadErr}</div>
        <button style={{ ...btnOutline, marginTop: 10 }} onClick={load}>Thử lại</button>
      </div>
    );
  }

  const rowStyle = { display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid #f5f5f5' };
  return (
    <div style={{ paddingTop: 6 }}>
      {/* Trạng thái A */}
      <div style={rowStyle}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: '#222' }}>Thành viên & vận hành</div>
          <div style={{ fontSize: 12, color: '#888', lineHeight: 1.5 }}>
            {st.membershipAt
              ? `Đã đồng ý ngày ${fmtDate(st.membershipAt)}${st.membershipSource ? ` · ${SOURCE_LABEL[st.membershipSource] || st.membershipSource}` : ''}`
              : 'Chưa ghi nhận đồng ý'}
            {' · '}<span onClick={() => setShowPolicy(true)} style={{ color: NAVY, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>Xem chính sách</span>
          </div>
        </div>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: st.membershipAt ? '#065f46' : '#9A3412', background: st.membershipAt ? '#ecfdf5' : '#fff7ed', border: `1px solid ${st.membershipAt ? '#a7f3d0' : '#fed7aa'}`, borderRadius: 999, padding: '3px 10px', whiteSpace: 'nowrap' }}>
          {st.membershipAt ? 'Đã đồng ý' : 'Chưa đồng ý'}
        </span>
      </div>

      {/* Trạng thái B + công tắc + mời bật cho khách cũ chưa đồng ý */}
      <div style={rowStyle}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: '#222' }}>Tin khuyến mại, ưu đãi & sự kiện</div>
          <div style={{ fontSize: 12, color: '#888', lineHeight: 1.5 }}>
            {st.marketingOn
              ? `Đang bật${st.marketingAt ? ` từ ngày ${fmtDate(st.marketingAt)}` : ''} — tắt bất cứ lúc nào.`
              : 'Đang tắt. Bật để nhận ưu đãi dành riêng cho thành viên — không bắt buộc, bạn vẫn tích điểm bình thường.'}
          </div>
        </div>
        <Switch on={st.marketingOn} disabled={busy === 'marketing'} onToggle={toggleMarketing} label="Nhận tin khuyến mại" />
      </div>
      {!st.marketingOn && (
        <button style={{ ...btnOutline, width: '100%', marginTop: 10 }} disabled={!!busy} onClick={() => toggleMarketing(true)}>
          {busy === 'marketing' ? 'Đang bật…' : 'Bật nhận ưu đãi thành viên'}
        </button>
      )}

      {msg && <div style={okBox}>{msg}</div>}
      {err && <div style={errBox}>⚠ {err}</div>}

      {/* Xem dữ liệu của tôi */}
      <button style={{ ...btnOutline, width: '100%', marginTop: 12 }} onClick={() => setShowMine(!showMine)}>
        {showMine ? 'Thu gọn dữ liệu của tôi' : 'Xem dữ liệu của tôi'}
      </button>
      {showMine && (
        <div style={{ fontSize: 13, color: '#333', lineHeight: 1.6, padding: '10px 2px 0' }}>
          <div><b>Hồ sơ:</b> {profile.name || '—'}{profile.phone ? ` · ${profile.phone}` : ''}{profile.member_code ? ` · Mã ${profile.member_code}` : ''}{profile.email ? ` · ${profile.email}` : ''}{profile.birthday ? ` · Sinh nhật ${fmtDate(profile.birthday)}` : ''}</div>
          <div><b>Điểm hiện tại:</b> {points != null ? `${fmt(points)} điểm` : '—'}</div>
          <div style={{ marginTop: 6 }}><b>Địa chỉ đã lưu:</b></div>
          {addresses.length === 0 && <div style={{ color: '#888' }}>Chưa có địa chỉ nào được lưu.</div>}
          {addresses.map((a, i) => (
            <div key={a.id || i} style={{ color: '#555' }}>• {a.full_address || a.street || a.address || [a.ward, a.province].filter(Boolean).join(', ')}</div>
          ))}
          <div style={{ marginTop: 6 }}><b>Lịch sử đồng ý:</b></div>
          {history.length === 0 && <div style={{ color: '#888' }}>Chưa có sự kiện đồng ý nào được ghi nhận.</div>}
          {history.map((h, i) => (
            <div key={h.id || i} style={{ color: '#555' }}>
              • {fmtDate(h.created_at || h.at)} — {PURPOSE_LABEL[h.purpose] || h.purpose}: {h.action === 'revoked' ? 'đã rút' : 'đã đồng ý'}
              {h.source ? ` (${SOURCE_LABEL[h.source] || h.source})` : ''}{h.policy_version ? ` · chính sách v${h.policy_version}` : ''}
            </div>
          ))}
          {requests.length > 0 && (
            <>
              <div style={{ marginTop: 6 }}><b>Yêu cầu quyền riêng tư:</b></div>
              {requests.map((r, i) => (
                <div key={r.id || i} style={{ color: '#555' }}>
                  • {r.code || ''} — {r.type === 'delete_account' ? 'Xóa dữ liệu' : 'Bản sao dữ liệu'} · {fmtDate(r.requested_at || r.created_at)} · {{ pending: 'Đang chờ xử lý', processing: 'Đang xử lý', done: 'Đã hoàn tất', rejected: 'Đã từ chối' }[r.status] || r.status}
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {/* Yêu cầu bản sao đầy đủ */}
      <button style={{ ...btnOutline, width: '100%', marginTop: 10 }} disabled={!!busy} onClick={() => sendRequest('data_export')}>
        {busy === 'data_export' ? 'Đang gửi…' : 'Yêu cầu bản sao đầy đủ dữ liệu'}
      </button>
      <div style={{ fontSize: 12, color: '#888', marginTop: 4, lineHeight: 1.5 }}>
        Bản sao gồm hồ sơ, điểm, địa chỉ và toàn bộ lịch sử đơn hàng. Quán xác nhận tiếp nhận ngay và hoàn tất trong 7 ngày làm việc.
      </div>

      {/* Yêu cầu xóa — giải thích hệ quả + xác nhận 2 bước */}
      {deleteStep === 0 && (
        <button style={{ ...btn, width: '100%', marginTop: 14, border: '1px solid #fecaca', background: '#fff', color: '#b91c1c' }}
          onClick={() => { setDeleteStep(1); setMsg(''); setErr(''); }}>
          Yêu cầu xóa dữ liệu của tôi
        </button>
      )}
      {deleteStep >= 1 && (
        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 12, padding: 12, marginTop: 14 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#b91c1c' }}>Xóa dữ liệu thành viên?</div>
          <div style={{ fontSize: 13, color: '#555', lineHeight: 1.6, marginTop: 4 }}>
            Khi yêu cầu được xử lý: tài khoản thành viên bị ẩn danh hóa, bạn <b>mất toàn bộ điểm, hạng và coupon còn hiệu lực</b> và <b>không khôi phục được</b>.
            Đơn hàng cũ được ẩn danh (xóa tên, số điện thoại, địa chỉ) chứ không xóa số liệu của quán. Rút đồng ý thành viên đồng nghĩa xóa tài khoản — không có trạng thái giữ tài khoản mà rút đồng ý.
          </div>
          {deleteStep === 1 && (
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button style={{ ...btnOutline, flex: 1 }} onClick={() => setDeleteStep(0)}>Giữ tài khoản</button>
              <button style={{ ...btn, flex: 1, border: 0, background: '#c62828', color: '#fff' }} onClick={() => setDeleteStep(2)}>Tôi hiểu, tiếp tục</button>
            </div>
          )}
          {deleteStep === 2 && (
            <>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#7f1d1d', marginTop: 10 }}>
                Xác nhận lần cuối: gửi yêu cầu xóa dữ liệu{points != null && Number(points) > 0 ? ` và hủy ${fmt(points)} điểm hiện có` : ''}?
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button style={{ ...btnOutline, flex: 1 }} disabled={!!busy} onClick={() => setDeleteStep(0)}>Không, giữ lại</button>
                <button style={{ ...btn, flex: 1, border: 0, background: '#c62828', color: '#fff' }} disabled={!!busy} onClick={() => sendRequest('delete_account')}>
                  {busy === 'delete_account' ? 'Đang gửi…' : 'Gửi yêu cầu xóa'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <PrivacyPolicy open={showPolicy} onClose={() => setShowPolicy(false)} />
    </div>
  );
}
