// Gói 6 (2026-10-05): Zalo Mini App đặt món — mobile-first, phong cách GrabFood.
// API tương đối để chạy được trên điện thoại thật (qua proxy Vite lúc dev,
// hoặc cùng host lúc production). Build cho server riêng đặt VITE_API_BASE trong .env.
import { storage } from './utils/storage'; // Spec P4-P5: qua module storage (zmp-sdk) — TESTER P5: thiếu import gây ReferenceError
import appConfig from '../app-config.json'; // Gói Đón Bình Minh: app_id lấy từ file cấu hình, không ghi cứng rải rác
export const API = import.meta.env.VITE_API_BASE || '/api/online';
// Link mở Mini App chính thức của Zalo (deep-link chia sẻ kèm mã mời).
// Nguồn ID đúng (2026-11-07): biến môi trường lúc dựng VITE_MINIAPP_ID
// (Mini App ID lấy tại mini.zalo.me/developers) — app-config do zmp init
// sinh KHÔNG còn mục app.id, còn file app-config cũ trên cây mang Zalo
// App ID (không phải Mini App ID) nên chỉ để làm dự phòng cuối.
export const MINI_APP_ID = import.meta.env.VITE_MINIAPP_ID || appConfig?.app?.id || '';
export const miniAppLink = (refCode) => `https://zalo.me/s/${MINI_APP_ID}${refCode ? `?ref=${encodeURIComponent(refCode)}` : ''}`;
export const GREEN = '#24305E'; // fallback; màu thật lấy từ /theme qua loadTheme()

// Spec đăng nhập SĐT + mật khẩu §3.1: phiên token (khóa zm_session) gửi
// qua header Authorization: Bearer — không đưa token vào URL.
// Lệnh Đại Vương 2026-12-02: frontend KHÔNG hiển thị message thô liên quan
// đến code (tên class/model, SQL, lỗi framework). Mọi message từ server đều
// qua bộ sàng này: message nghiệp vụ tiếng Việt giữ nguyên; dấu vết nội bộ
// hoặc message rỗng -> câu thân thiện theo mã HTTP.
const INTERNAL_MSG_RE = /(No query results|SQLSTATE|\[App\\\|Exception|Stack trace|Undefined|Attempt to|Call to|syntax error|Unauthenticated|Too Many Attempts|Failed to fetch|NetworkError|Unexpected token)/i;
// Bảng câu báo lỗi toàn hệ (Đại Vương chốt 2026-12-02): câu theo MÃ lỗi.
// Ưu tiên hiển thị: mã nghiệp vụ (bảng này) → message server sạch → câu theo
// status → câu mặc định. Mã có dữ kiện động ({số}đ · SĐT quán · tên hạng)
// nằm ở DYNAMIC_CODES: dùng message server (server ghép số thật, quy tắc J.2).
export const ERROR_COPY = {
  order_not_found: 'Không tìm thấy đơn này. Kiểm tra lại mã đơn và số điện thoại đã dùng khi đặt nhé.',
  order_tracking_expired: 'Đơn này đã quá thời gian theo dõi trên ứng dụng. Cần tra cứu thêm, gọi quán để được hỗ trợ nhé.',
  order_not_pending_payment: 'Đơn này không còn ở trạng thái chờ thanh toán nữa. Làm mới trang để xem trạng thái mới nhất nhé.',
  consent_required: 'Bạn tick vào ô đồng ý cho quán xử lý thông tin cá nhân trước nhé — đây là bước bắt buộc để tạo tài khoản.',
  verbal_consent_required: 'Khách cần đồng ý miệng cho quán lưu tên và số điện thoại để tích điểm trước khi tạo hồ sơ thành viên.',
  privacy_request_pending: 'Bạn đã có một yêu cầu quyền riêng tư đang được xử lý. Quán sẽ phản hồi trong 7 ngày làm việc nhé.',
  privacy_request_exists: 'Bạn đã có một yêu cầu quyền riêng tư đang được xử lý. Quán sẽ phản hồi trong 7 ngày làm việc nhé.',
  phone_permission_required: 'Quán chưa nhận được số điện thoại từ Zalo. Bạn bấm Cho phép khi Zalo hỏi rồi thử lại nhé.',
  account_not_found: 'Chưa có tài khoản với số điện thoại này. Kiểm tra lại số, hoặc đăng nhập bằng Zalo nhé.',
  password_mismatch: 'Mật khẩu chưa đúng. Thử lại, hoặc dùng cách Khôi phục mật khẩu qua Zalo nhé.',
  weak_password: 'Mật khẩu cần ít nhất 8 ký tự, có chữ cái, chữ IN HOA và ký tự đặc biệt, không trùng số điện thoại. Đặt lại mật khẩu mạnh hơn nhé.',
  password_setup_required: 'Tài khoản này chưa đặt mật khẩu. Đăng nhập bằng Zalo trước, rồi đặt mật khẩu trong mục Tài khoản nhé.',
  invalid_credentials: 'Thông tin đăng nhập chưa đúng. Nếu đã nhập sai nhiều lần, tài khoản có thể bị tạm khóa — đợi một lát rồi thử lại, hoặc đăng nhập bằng Zalo nhé.',
  code_login_expired: 'Mã đăng nhập này đã hết hiệu lực. Đăng nhập bằng Zalo để vào lại nhé.',
  zalo_conflict: 'Tài khoản Zalo này đã gắn với một tài khoản Daybreak khác. Liên hệ quán để được hỗ trợ gộp tài khoản nhé.',
  NOT_VERIFIED: 'Phiên đăng nhập của bạn chưa được xác thực. Đăng nhập lại rồi thử tiếp nhé.',
  dropoff_geocode_failed: 'Quán chưa tìm được vị trí từ địa chỉ này nên chưa tính được phí giao. Kiểm tra lại số nhà và tên đường, rồi bấm Tính lại phí nhé.',
  address_incomplete: 'Bạn điền đủ tỉnh/thành, phường/xã và số nhà + tên đường để quán tính phí giao nhé.',
  pay_at_store_takeaway_only: 'Trả tại quán chỉ dùng cho đơn mang về hoặc hẹn giờ lấy. Với đơn giao hàng, chọn chuyển khoản hoặc tiền mặt khi nhận hàng nhé.',
  order_item_unavailable: 'Có món trong giỏ vừa hết hoặc ngưng bán. Bỏ món đó ra khỏi giỏ rồi đặt lại nhé.',
  order_closed_hours: 'Quán đang ngoài giờ nhận đơn. Bạn đặt hẹn giờ trong giờ mở bán, hoặc quay lại khi quán mở nhé.',
  COUPON_UNUSABLE: 'Mã ưu đãi này không dùng được cho đơn hiện tại. Kiểm tra lại điều kiện của mã hoặc chọn ưu đãi khác nhé.',
  FIRST_ORDER_ONLY: 'Ưu đãi này chỉ dành cho đơn đầu tiên, mà bạn đã đặt đơn trước đó rồi. Xem các ưu đãi khác trong mục Ưu đãi nhé.',
  PHONE_NOT_LINKED: 'Liên kết số điện thoại trong mục Tài khoản để dùng ưu đãi này nhé.',
  GIFT_OVER_CAP: 'Món trong giỏ vượt trị giá tối đa của món tặng. Chọn món khác rồi thử lại nhé.',
  BOGO_NO_ITEM: 'Giỏ cần có món thuộc chương trình Mua 1 tặng 1 để được tặng thêm món nhé.',
  ACQ_SOURCE_REQUIRED: 'Ưu đãi này chỉ áp dụng khi bạn đến từ mã giới thiệu riêng. Đơn này không đủ điều kiện áp dụng.',
  EXPIRED_WINDOW: 'Ưu đãi này chỉ áp dụng trong khung giờ riêng, hiện đang ngoài khung giờ. Bạn vẫn đặt đơn bình thường hoặc chọn ưu đãi khác nhé.',
  NOT_STARTED: 'Chương trình này chưa bắt đầu. Bạn quay lại sau thời gian bắt đầu nhé.',
  ORDER_ALREADY_PAID: 'Đơn này đã được thanh toán rồi, bạn không cần trả lại nữa.',
  points_insufficient: 'Điểm của bạn chưa đủ để đổi mục này. Tích thêm điểm rồi quay lại nhé.',
  exchange_item_inactive: 'Mục này vừa hết hoặc tạm ngưng đổi. Chọn mục khác trong cửa hàng điểm nhé.',
  unauthenticated: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.',
  not_found: 'Không tìm thấy dữ liệu yêu cầu.',
  forbidden: 'Bạn không có quyền thực hiện thao tác này.',
  validation_failed: 'Dữ liệu chưa hợp lệ, vui lòng kiểm tra lại.',
  too_many_requests: 'Thao tác quá nhanh, vui lòng thử lại sau.',
  method_not_allowed: 'Thao tác không được hỗ trợ.',
  server_error: 'Đã có lỗi xảy ra, vui lòng thử lại sau.',
};
const DYNAMIC_CODES = new Set(['MIN_ORDER', 'cancel_blocked_transferred', 'exchange_item_locked_tier']);
const NET_CODES = new Set(['unauthenticated', 'not_found', 'forbidden', 'validation_failed', 'too_many_requests', 'method_not_allowed', 'server_error', 'request_error']);
export function friendlyMessage(data, status) {
  const code = (data && (data.code || data.error)) || null;
  const m = (data && typeof data.message === 'string') ? data.message.trim() : '';
  if (code && DYNAMIC_CODES.has(code) && m && !INTERNAL_MSG_RE.test(m)) return m;
  // Mã tầng lưới: giữ message nghiệp vụ chủ đích sạch (ưu tiên nghiệp vụ -> lưới).
  if (code && NET_CODES.has(code) && m && !INTERNAL_MSG_RE.test(m)) return m;
  if (code && ERROR_COPY[code]) return ERROR_COPY[code];
  if (m && !INTERNAL_MSG_RE.test(m)) return m;
  if (status === 404) return 'Không tìm thấy dữ liệu yêu cầu.';
  if (status === 401) return 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.';
  if (status === 403) return 'Bạn không có quyền thực hiện thao tác này.';
  if (status === 422) return 'Dữ liệu chưa hợp lệ, vui lòng kiểm tra lại.';
  if (status === 429) return 'Thao tác quá nhanh, vui lòng thử lại sau.';
  return 'Đã có lỗi xảy ra, vui lòng thử lại sau.';
}
async function fetchJson(path, opts) {
  let res;
  try {
    // Vá đệm cục bộ (2026-12-08): GET luôn no-store — webview không được
    // phục vụ đáp API từ đệm HTTP của máy (gốc vụ payload thực đơn cũ đã
    // gỡ ở server vẫn tái xuất trên app).
    const isGet = !opts || !opts.method || String(opts.method).toUpperCase() === 'GET';
    res = await fetch(`${API}${path}`, isGet ? { cache: 'no-store', ...opts } : opts);
  } catch {
    throw new Error('Không kết nối được máy chủ, vui lòng kiểm tra mạng và thử lại.');
  }
  try {
    return { res, data: await res.json() };
  } catch {
    const e = new Error('Đã có lỗi xảy ra, vui lòng thử lại sau.');
    e.status = res.status;
    throw e;
  }
}
async function req(path, opts = {}) {
  const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
  const sess = getSession();
  if (sess?.token) headers['Authorization'] = `Bearer ${sess.token}`;
  const { res, data } = await fetchJson(path, { headers, ...opts });
  if (!data.success) {
    const e = new Error(friendlyMessage(data, res.status));
    e.code = data.code || data.error || null; // vd consent_required, invalid_credentials
    e.status = res.status;
    e.errors = data.errors || null; // danh sách lỗi validator mật khẩu
    throw e;
  }
  return data.data;
}

// Như req() nhưng trả nguyên JSON (kể cả lỗi) — cho các luồng mật khẩu cần
// đọc mã lỗi / danh sách lỗi / số phút khóa.
async function reqRaw(path, opts = {}) {
  const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
  const sess = getSession();
  if (sess?.token) headers['Authorization'] = `Bearer ${sess.token}`;
  try {
    const { res, data } = await fetchJson(path, { headers, ...opts });
    if (data && typeof data === 'object' && !data.success) data.message = friendlyMessage(data, res.status);
    return data;
  } catch (e) {
    return { success: false, message: e.message || 'Đã có lỗi xảy ra, vui lòng thử lại sau.' };
  }
}

export const api = {
  branches: () => req('/branches'),
  // Gói 7g: theo Thực đơn; unique=1: món trùng chỉ hiện 1 lần ở thực đơn
  // trên cùng. Gói 25: lọc món/thực đơn bị ẩn ở CN.
  // Vá đệm cục bộ (2026-12-08): trước khi nạp thực đơn, đối chiếu PHIÊN
  // BẢN catalog — shop-info trả catalog_version hiện tại của server; máy
  // lưu {v, t} ở khóa zm_catalog. Lệch phiên bản HOẶC bản lưu quá 5 phút
  // (bằng TTL đệm server) -> nạp thực đơn bằng URL có dấu phiên bản (máy
  // chưa từng đệm URL này) nên chắc chắn nhận payload mới; khớp phiên bản
  // và còn tươi -> nạp thường (đệm Redis phía server lo phần tốc độ).
  // Server cũ chưa trả catalog_version -> luôn nạp mới (an toàn).
  menu: async (branchId) => {
    let serverV = null;
    try {
      const si = await req(`/shop-info${branchId ? `?branch_id=${branchId}` : ''}`);
      if (si && si.catalog_version != null) serverV = Number(si.catalog_version);
    } catch { /* không tra được phiên bản -> nạp mới theo dấu thời gian */ }
    const stored = storage.getJSON('zm_catalog', null);
    const fresh = serverV != null && stored && Number(stored.v) === serverV
      && (Date.now() - Number(stored.t || 0) < 5 * 60 * 1000);
    const bust = fresh ? '' : `&_cv=${serverV != null ? serverV : Date.now()}`;
    const data = await req(`/display-menus?unique=1${branchId ? `&branch_id=${branchId}` : ''}${bust}`);
    if (serverV != null) {
      try { storage.set('zm_catalog', { v: serverV, t: Date.now() }); } catch { /* lưu lỗi không chặn thực đơn */ }
    }
    return data;
  },
  shipConfig: () => req('/ship-config'),
  // Gói 50e: geocode qua backend (tránh Zalo chặn domain OSM)
  // Spec bỏ ghim (2026-11-12): opts mang 3 trường cấu trúc + tọa độ chi
  // nhánh để backend chạy truy vấn bậc thang (đáp kèm ladder_step).
  geocode: (q, opts = {}) => {
    let url = `/geocode?q=${encodeURIComponent(q)}`;
    if (opts.street) url += `&street=${encodeURIComponent(opts.street)}`;
    if (opts.ward) url += `&ward=${encodeURIComponent(opts.ward)}`;
    if (opts.province) url += `&province=${encodeURIComponent(opts.province)}`;
    if (opts.branch_lat) url += `&branch_lat=${opts.branch_lat}`;
    if (opts.branch_lng) url += `&branch_lng=${opts.branch_lng}`;
    return req(url);
  },
  geocodeReverse: (lat, lon) => req(`/geocode/reverse?lat=${lat}&lon=${lon}`), // Gói 55 p3
  // Gói 55 p11ac: tỉnh/thành + xã/phường qua backend (Zalo WebView chặn domain lạ)
  provinces: () => req('/provinces'),
  wards: (provinceCode) => req(`/wards?province=${provinceCode}`),
  // Gói 55 p11ac: PTTT cho Mini App (map type -> value backend chấp nhận)
  // Spec QR 2026-10-21: ẩn HẲN kênh ZaloPay (chưa dùng được) khỏi danh sách PTTT.
  payMethods: () => req('/payment-methods/active?channel=zalo&active=1').then((list) =>
    (list || [])
      .filter((m) => !String(m.type || '').toLowerCase().includes('zalo'))
      .map((m) => ({
        value: m.type === 'cash' ? 'pay_at_store' : m.type,
        label: m.name,
        desc: m.type === 'transfer' ? 'Quán xác nhận đã nhận tiền rồi mới làm món' : 'Trả tiền khi nhận món',
      }))
      // Chốt chặn khử trùng (2026-11-07): bảng cấu hình PTTT có dòng trùng
      // value (vd 2 dòng chuyển khoản cùng bật cho kênh Zalo) thì checkout
      // chỉ hiện 1 mục — giữ đúng dòng đầu tiên của mỗi value.
      .filter((m, i, arr) => arr.findIndex((x) => x.value === m.value) === i)
  ),
  // Gói 50f: gợi ý địa chỉ khi gõ
  // Gói geocode lai NDAMaps (2026-11-13 mục 2.4): đáp đổi thành
  // {source: 'ndamaps' | 'nominatim', items: [...]}; session là token
  // phiên chọn địa chỉ của client (tùy chọn — thiếu thì server vẫn chạy
  // được, chỉ mất tính quota 1 lần/phiên của NDAMaps).
  geocodeSuggest: (q, lat, lon, session, province, ward) => req(`/geocode/suggest?q=${encodeURIComponent(q)}${lat ? `&lat=${lat}&lon=${lon}` : ''}${session ? `&session=${encodeURIComponent(session)}` : ''}${province ? `&province=${encodeURIComponent(province)}` : ''}${ward ? `&ward=${encodeURIComponent(ward)}` : ''}`),
  // Gói geocode lai NDAMaps (2026-11-13 mục 2.2): tọa độ bản ghi khi
  // khách chọn gợi ý NDAMaps — trả null khi điểm không dùng được (lệch
  // tỉnh / quá xa / place lỗi); client khi đó chỉ điền chữ.
  geocodePlace: (placeId, session, province, lat, lon) => req(`/geocode/place?place_id=${encodeURIComponent(placeId)}${session ? `&session=${encodeURIComponent(session)}` : ''}${province ? `&province=${encodeURIComponent(province)}` : ''}${lat ? `&lat=${lat}&lon=${lon}` : ''}`),
  // Gói 9: trang chủ kiểu GrabFood
  // Gói 10f: shopInfo theo chi nhánh -> cover riêng (chưa có thì cover chung)
  shopInfo: (branchId) => req(`/shop-info${branchId ? `?branch_id=${branchId}` : ''}`),
  // Gói chính sách Mini App vào Cài đặt Admin: nội dung chính sách mới nhất
  // (Admin tự sửa ở Thiết lập); popup mở mới gọi, lỗi thì dùng bản dự phòng.
  privacyPolicy: () => req('/privacy-policy'),
  saleProducts: () => req('/sale-products'),
  topProducts: (branchId) => req(`/top-products${branchId ? `?branch_id=${branchId}` : ''}`), // Gói 34: top 10 bán chạy
  // Gói 9: đặt đơn nhóm
  groupCreate: (payload) => req('/group-orders', { method: 'POST', body: JSON.stringify(payload) }),
  groupGet: (code) => req(`/group-orders/${encodeURIComponent(code)}`),
  groupAddItem: (code, payload) => req(`/group-orders/${encodeURIComponent(code)}/items`, { method: 'POST', body: JSON.stringify(payload) }),
  groupUpdateItem: (code, id, payload) => req(`/group-orders/${encodeURIComponent(code)}/items/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  groupRemoveItem: (code, id) => req(`/group-orders/${encodeURIComponent(code)}/items/${id}`, { method: 'DELETE' }),
  groupCheckout: (code, payload) => req(`/group-orders/${encodeURIComponent(code)}/checkout`, { method: 'POST', body: JSON.stringify(payload) }),
  // Gói 11: nhận đơn POS vào tài khoản qua QR tích điểm
  claimOrder: (code, payload) => req(`/orders/${encodeURIComponent(code)}/claim`, { method: 'POST', body: JSON.stringify(payload) }),
  eligiblePromotions: (payload) => req('/promotions/eligible', { method: 'POST', body: JSON.stringify(payload) }),
  // Audit 2026-10-21 🟠8: validate voucher gõ tay để hiện số giảm vào tổng trước khi đặt
  validateVoucher: (payload) => req('/voucher/validate', { method: 'POST', body: JSON.stringify(payload) }),
  promoBanners: () => req('/promo-banners'), // Gói 48: banner KM carousel
  // Gói 49: sổ địa chỉ giao hàng. Đợt 3 (2026-12-12): xác thực duy nhất
  // bằng token phiên (tự gắn ở req) — không gửi cặp SĐT + mã TV nữa;
  // customer_id chỉ để server đối chiếu khớp khách của phiên.
  addresses: (customerId) => req(`/addresses?customer_id=${customerId}`),
  saveAddress: (payload) => req('/addresses', { method: 'POST', body: JSON.stringify(payload) }),
  updateAddress: (id, payload) => req(`/addresses/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteAddress: (id, customerId) => req(`/addresses/${id}?customer_id=${customerId}`, { method: 'DELETE' }),
  // Đợt 3: hồ sơ theo phiên token, chỉ nhận khi SĐT hồ sơ khớp SĐT đang
  // nhập ở checkout (giữ ngữ nghĩa cũ: gõ số khác → khách vãng lai).
  // Chưa đăng nhập → server trả null như khách vãng lai.
  customerByPhone: (phone) => req('/customer').then((c) => {
    if (!c) return null;
    const norm = (x) => { const d = String(x || '').replace(/[^0-9]/g, ''); return d.startsWith('84') && d.length >= 11 ? '0' + d.slice(2) : d; };
    return norm(c.phone) === norm(phone) ? c : null;
  }),
  // Spec đăng nhập SĐT + mật khẩu §3–§4: hồ sơ theo phiên token hiện tại.
  customerMe: () => req('/customer'),
  // Spec đăng nhập SĐT + mật khẩu §4: các endpoint mật khẩu/phiên — dùng
  // reqRaw để phía gọi đọc được mã lỗi (invalid_credentials, weak_password…)
  // và danh sách lỗi validator.
  passwordLogin: (payload) => reqRaw('/customer/password/login', { method: 'POST', body: JSON.stringify(payload) }),
  passwordZaloSet: (payload) => reqRaw('/customer/password/zalo-set', { method: 'POST', body: JSON.stringify(payload) }),
  passwordSet: (payload) => reqRaw('/customer/password/set', { method: 'POST', body: JSON.stringify(payload) }),
  passwordChange: (payload) => reqRaw('/customer/password/change', { method: 'PATCH', body: JSON.stringify(payload) }),
  passwordCounterSet: (payload) => reqRaw('/customer/password/counter-set', { method: 'POST', body: JSON.stringify(payload) }),
  sessionLogout: () => reqRaw('/customer/session/logout', { method: 'POST' }),
  updateProfileEmail: (payload) => reqRaw('/customer/profile/email', { method: 'PATCH', body: JSON.stringify(payload) }),
  // Spec Quan tâm OA trong app 2026-11-12: báo trạng thái follow OA thật
  // (đọc từ Zalo followedOA) về server giữ bản sao cho Admin. Token phiên
  // tự gắn ở req(); server lấy khách từ phiên, payload không mang mã khách.
  // Đợt 3 NĐ13: quyền riêng tư của khách (phiên token tự gắn ở req()).
  customerPrivacy: () => req('/customer/privacy'),
  setMarketingConsent: (enabled) => req('/customer/consent/marketing', { method: 'PATCH', body: JSON.stringify({ enabled: !!enabled }) }),
  confirmConsent: (marketingConsent, policyVersion) => req('/customer/consent/confirm', { method: 'POST', body: JSON.stringify({ marketing_consent: !!marketingConsent, policy_version: policyVersion || null }) }),
  createPrivacyRequest: (type) => req('/customer/privacy-requests', { method: 'POST', body: JSON.stringify({ type }) }),
  reportOaFollow: (followed, idByOA) => req('/customer/oa-follow', { method: 'POST', body: JSON.stringify({ followed, id_by_oa: idByOA || null }) }),
  // Gói Checkout SDK — Đ3 (2026-11-10): ĐÃ GỠ helper createOrder
  // (POST /orders) khỏi Mini App — mọi đơn đặt qua checkoutOrder
  // (checkout-orders + Checkout SDK), không còn đường tạo đơn song song.
  trackOrder: (code, phone) => req(`/orders/${encodeURIComponent(code)}?phone=${encodeURIComponent(phone || '')}`),
  cancelOrder: (code, phone) => req(`/orders/${encodeURIComponent(code)}/cancel`, { method: 'POST', body: JSON.stringify({ phone }) }),
  // Gói vá sau vòng S — Mục 4 (2026-11-12): nút "Đã chuyển khoản" ở màn chờ MỚI —
  // CHỈ ghi mốc giờ khách bấm (customer_notified_at) cho NV ưu tiên đối chiếu,
  // KHÔNG đổi trạng thái thanh toán (khác hẳn đường báo CK cũ đã gỡ ở gói dọn).
  markTransfer: (code, phone) => req(`/orders/${encodeURIComponent(code)}/transfer-mark`, { method: 'POST', body: JSON.stringify({ phone }) }),
  deliveryConfig: () => req('/delivery/config'),
  // SPEC-01: thanh toán Zalo Mini App
  zaloPayConfig: () => req('/payment/zalo-config'),
  checkoutOrder: (payload) => req('/checkout-orders', { method: 'POST', body: JSON.stringify(payload) }),
  // Gói Checkout SDK (2026-11-10): gắn mã đơn phía SDK (orderId từ
  // createOrder) về server — notify đối chiếu đơn qua mã này. Kèm SĐT hồ
  // sơ để server xác thực đơn thuộc chính khách (khuôn track/cancel).
  linkSdkOrder: (code, sdkOrderId) => req(`/orders/${encodeURIComponent(code)}/payment/sdk-link`, { method: 'POST', body: JSON.stringify({ sdk_order_id: sdkOrderId, phone: getProfile()?.phone || '' }) }),
  // Gói Checkout SDK (spec §3): server cấp lại tham số SDK cho đơn đang
  // chờ thanh toán — nút "Thanh toán tiếp", không tạo đơn mới.
  repayParams: (code) => req(`/orders/${encodeURIComponent(code)}/payment/repay-params`, { method: 'POST', body: JSON.stringify({ phone: getProfile()?.phone || '' }) }),
  // SPEC-02: ví coupon + referral + tích tem
  // Spec KM chống mã (2026-10-21) Phần B: định danh bằng SĐT + mã TV hoặc zalo_id
  // (server KHÔNG nhận customer_id trần nữa).
  myCoupons: (identity, status) => req(`/coupons/my?${identityQuery(identity)}${status ? `&status=${status}` : ''}`),
  // Loyalty 2.0: Cửa hàng điểm + lịch sử điểm
  pointsExchangeItems: (identity) => req(`/points/exchange-items?${identityQuery(identity)}`),
  pointsExchange: (identity, itemId) => req('/points/exchange', { method: 'POST', body: JSON.stringify({ ...identity, item_id: itemId }) }),
  pointsHistory: (identity) => req(`/points/history?${identityQuery(identity)}`),
  // Minigame (2026-11-01): trạng thái/phiên/nộp kết quả/kỷ lục giải trí/thẻ chia sẻ
  minigameState: (identity) => req(`/minigame/state?${identityQuery(identity)}`),
  minigameSession: (identity, gameId) => req('/minigame/session', { method: 'POST', body: JSON.stringify({ ...identity, game_id: gameId }) }),
  minigameSubmit: (identity, payload) => req('/minigame/submit', { method: 'POST', body: JSON.stringify({ ...identity, ...payload }) }),
  minigameBest: (identity, payload) => req('/minigame/best', { method: 'POST', body: JSON.stringify({ ...identity, ...payload }) }),
  minigameShareCard: (identity, image) => req('/minigame/share-card', { method: 'POST', body: JSON.stringify({ ...identity, image }) }),
  myStamps: (identity) => req(`/coupons/stamps?${identityQuery(identity)}`),
  myReferral: (identity) => req(`/coupons/referral?${identityQuery(identity)}`),
};

// Đợt 3 (2026-12-12): định danh khách = token phiên ở header (req tự
// gắn), KHÔNG gửi cặp SĐT + mã TV trong query/body nữa — mã TV chỉ còn
// là mã giới thiệu/hiển thị. Hai hàm giữ chữ ký cũ cho các trang gọi
// (ví coupon/điểm/minigame/tem/referral) nhưng trả rỗng.
const identityQuery = () => '';
export const profileIdentity = () => ({});

export const fmt = (n) => Number(n || 0).toLocaleString('vi-VN');

export const getBranch = () => {
  return storage.getJSON('zm_branch', null);
};
export const setBranch = (b) => storage.set('zm_branch', b);

export const getProfile = () => {
  return storage.getJSON('zm_profile', null);
};
export const setProfile = (p) => storage.set('zm_profile', p);

// Spec đăng nhập SĐT + mật khẩu §3.1: token phiên lưu ở khóa riêng
// (zm_session), không đưa vào URL, không lưu cùng hồ sơ hiển thị.
export const getSession = () => {
  return storage.getJSON('zm_session', null);
};
export const setSession = (s) => storage.set('zm_session', s);
export const clearSession = () => storage.remove('zm_session');

// Gói 49i: giá bán — ưu tiên giá kênh online, fallback về giá gốc
export const priceOf = (p) => Number(p?.online_price ?? p?.base_price ?? 0);

// Gói 50b: backend đã trả URL tuyệt đối đúng host — dùng trực tiếp.
// Giữ fallback cho dữ liệu cũ (relative hoặc localhost).
export const imgUrl = (u) => {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) {
    // Sửa URL localhost cũ (dữ liệu trước 50b) — chỉ khi API là tuyệt đối mới biết host thật
    try {
      const apiUrl = new URL(API, window.location.href);
      if (/^https?:\/\/localhost(:\d+)?/i.test(u) && !/^https?:\/\/localhost(:\d+)?/i.test(apiUrl.origin)) {
        return u.replace(/^https?:\/\/localhost(:\d+)?/i, apiUrl.origin);
      }
    } catch { /* giữ nguyên */ }
    return u;
  }
  try {
    return new URL(API, window.location.href).origin + (u.startsWith('/') ? u : '/' + u);
  } catch { return u; }
};

// Gói 9: mã giới thiệu (?ref=) — lưu để gửi kèm khi đặt đơn
export const getRef = () => {
  return storage.get('zm_ref') || '';
};
// Spec CP-11 (2026-11-25, mục 2.2): mã nguồn ngoại tuyến (QR bao bì...)
// mang tiền tố SRC — kho RIÊNG zm_acq, tuyệt đối không chảy vào zm_ref
// (tránh ô nhiễm dữ kiện mời bạn). Gửi kèm payload /zalo/auth + đặt đơn.
export const getAcqSource = () => {
  return storage.get('zm_acq') || '';
};
const storeRefValue = (raw) => {
  const v = String(raw || '').trim().toUpperCase();
  if (!v) return;
  if (v.startsWith('SRC')) storage.set('zm_acq', v);
  else storage.set('zm_ref', v);
};
// Spec đăng ký Zalo B §2.1 + spec mật khẩu §5.1(b)/§5.2: lấy token Zalo
// (access_token + phone_token) qua zmp-sdk — dùng chung cho /zalo/auth
// và /customer/password/zalo-set, không viết luồng thứ hai.
// Vá khẩn 22/12/2026 (Zalo từ chối Version 8, chính sách 6.1/6.5 +
// authen-user): đăng nhập mặc định chỉ bằng access token — KHÔNG xin
// SĐT, KHÔNG xin tên/avatar khi vào app. Chỉ các luồng đúng ngữ cảnh
// (Liên kết tài khoản sau đăng nhập, đặt mật khẩu qua Zalo) mới truyền
// withPhone=true để gọi getPhoneNumber.
export const getZaloTokens = async (withPhone = false) => {
  if (!storage.isZalo()) return { ok: false, code: 'not_zalo' };
  const { getUserInfo, getAccessToken, getPhoneNumber } = await import('zmp-sdk/apis');
  // Vá tên "Khách Zalo" (2026-11-25): tên + avatar Zalo thuộc dữ kiện
  // phải có đồng ý của người dùng (NĐ 13/2023) — phải xin quyền khi lấy
  // (autoRequestPermission) thì SDK mới trả, không xin thì userInfo chỉ
  // có id và server đành lưu tên dự phòng "Khách Zalo". Khách TỪ CHỐI
  // quyền: bước này có thể ném lỗi → nuốt riêng tại đây, userInfo để
  // null, luồng đăng nhập vẫn đi tiếp như cũ (tên để trống phía payload).
  let userInfo = null;
  if (withPhone) {
    try {
      ({ userInfo } = await getUserInfo({ autoRequestPermission: true }));
    } catch { userInfo = null; }
  }
  const accessToken = await getAccessToken({});
  let phoneToken = null;
  // Châm chẩn đoán SĐT (Đại Vương chốt 2026-11-07): GIỮ LẠI lỗi của
  // getPhoneNumber thay vì nuốt trắng — luồng vẫn đi tiếp như cũ (server
  // trả B3 nếu cần tạo mới); mã lỗi chỉ phục vụ chẩn đoán ở khung B3.
  let phoneError = null;
  try {
    const ph = withPhone ? await getPhoneNumber({}) : null;
    phoneToken = ph?.token || null;
    if (withPhone && !phoneToken) phoneError = { code: 'empty_token', message: 'getPhoneNumber không trả token và không báo lỗi' };
  } catch (e) { phoneError = { code: String(e?.code ?? e?.error_code ?? e?.error ?? 'unknown'), message: String(e?.message ?? e?.error_message ?? e?.errorMessage ?? '') }; }
  return { ok: true, accessToken, phoneToken, phoneError, userInfo };
};

// Spec đăng ký Zalo B §2.1: HÀM XÁC THỰC ZALO DÙNG CHUNG — trang Tài khoản
// (thẻ đăng ký mới + mục Quản lý quyền) và trang Minigame đều gọi đúng hàm này,
// không viết luồng thứ hai. Trả về json thô của /zalo/auth (success/code/data)
// để phía gọi tự chọn UI (chào mừng/B3/thông báo mã mới); từ chối hộp thoại
// quyền Zalo → ném lỗi cho phía gọi xử lý im lặng như trước.
// Spec mật khẩu §3.4: thành công kèm session_token → lưu phiên token
// (member_code chỉ còn để hiển thị, không làm chứng thực nữa).
// Vá kiểm chứng đồng ý NĐ13 phía server (2026-11-12): các luồng ĐĂNG KÝ
// (thẻ Tài khoản + Minigame) truyền trạng thái ô tick ConsentCheck của
// chính chúng qua consentAgreed → payload consent_agreed; server chỉ bắt
// buộc cờ khi TẠO TÀI KHOẢN MỚI (thiếu → 422 consent_required). Luồng
// liên kết của khách cũ (Quản lý quyền) không truyền — server không kiểm
// lại với khách cũ.
export const authWithZalo = async (consentAgreed = false, marketingConsent = false, policyVersion = null) => {
  const tk = await getZaloTokens();
  if (!tk.ok) return { success: false, code: 'not_zalo' };
  const res = await fetch(`${API}/zalo/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      access_token: tk.accessToken,
      phone_token: tk.phoneToken,
      name: tk.userInfo?.name,
      avatar: tk.userInfo?.avatar,
      referred_by: getRef() || null,
      acq_source: getAcqSource() || null,
      consent_agreed: !!consentAgreed,
      marketing_consent: !!marketingConsent,
      policy_version: policyVersion || null,
    }),
  });
  const json = await res.json();
  if (json.success) {
    storage.set('zm_zalo_profile', { zalo_id: json.data.zalo_id, name: json.data.name });
    if (json.data.session_token) {
      setSession({ token: json.data.session_token, expires_at: json.data.session_expires_at || null });
    }
    // Audit 2026-10-23 BM-01/BM-02: server đã xác thực phone_token — lưu SĐT +
    // mã TV server trả vào hồ sơ (để hiển thị thẻ thành viên).
    if (json.data.member_code) {
      setProfile({ ...(getProfile() || {}), phone: json.data.phone || null, member_code: json.data.member_code, customer_id: json.data.customer_id, zalo_id: json.data.zalo_id });
    }
  }
  // Châm chẩn đoán SĐT (2026-11-07): gắn kèm trạng thái bước lấy SĐT phía
  // client để khung B3 phân định nhánh (a) SDK lỗi / (b) server đổi số hỏng.
  json._phoneSent = !!tk.phoneToken;
  json._phoneError = tk.phoneError;
  return json;
};

// Vá khẩn 22/12/2026 (chính sách Zalo 6.4/6.5): đăng nhập TỰ ĐỘNG bằng
// access token khi mở app — không nút "Đăng nhập với Zalo", không xin
// quyền/SĐT lúc vào. Khách cũ (đã có tài khoản theo Zalo ID) vào thẳng;
// khách mới server trả consent_required thì giữ trải nghiệm vãng lai
// (xem thực đơn/đặt món không cần tài khoản), cổng đồng ý NĐ13 nằm ở
// thẻ đăng ký thành viên trang Tài khoản. Lỗi mạng/SDK: im lặng bỏ qua.
let autoLoginTried = false;
export const autoLoginWithZalo = async () => {
  if (autoLoginTried || getSession()?.token || !storage.isZalo()) return null;
  autoLoginTried = true;
  try {
    const json = await authWithZalo(false, false, null);
    return json?.success ? json : null;
  } catch { return null; }
};

// "Liên kết tài khoản" (chính sách 6.5): chỉ gọi SAU đăng nhập thành
// công — lúc này mới xin quyền SĐT Zalo, gửi kèm phiên hiện tại để
// server gắn SĐT vào đúng tài khoản (hoặc gộp vào hồ sơ sẵn có theo SĐT).
export const linkAccountWithZalo = async () => {
  const tk = await getZaloTokens(true);
  if (!tk.ok) return { success: false, code: 'not_zalo' };
  if (!tk.phoneToken) {
    return { success: false, code: 'phone_permission_required', message: 'Quán chưa nhận được số điện thoại từ Zalo. Bạn bấm Cho phép khi Zalo hỏi rồi thử lại nhé.' };
  }
  const sess = getSession();
  const res = await fetch(`${API}/customer/link-account`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json',
      ...(sess?.token ? { Authorization: `Bearer ${sess.token}` } : {}),
    },
    body: JSON.stringify({ access_token: tk.accessToken, phone_token: tk.phoneToken }),
  });
  const json = await res.json().catch(() => ({ success: false }));
  if (!json.success) json.message = friendlyMessage(json, res.status);
  if (json.success) {
    if (json.data.session_token) setSession({ token: json.data.session_token, expires_at: json.data.session_expires_at || null });
    setProfile({ ...(getProfile() || {}), phone: json.data.phone || null, member_code: json.data.member_code, customer_id: json.data.customer_id, zalo_id: json.data.zalo_id });
  }
  return json;
};

// Gói Đón Bình Minh (2026-10-28): ghi/gỡ mã mời từ ô nhập tay ở Checkout —
// đi cùng 1 kho zm_ref với đường link để payload đặt đơn không đổi.
export const setRef = (code) => {
  const v = (code || '').trim().toUpperCase();
  if (v) storage.set('zm_ref', v);
  else storage.remove('zm_ref');
};
export const captureRef = () => {
  // Nguồn 1: tham số trên URL hiện tại (mở qua link web / trình duyệt)
  try {
    const m = new URLSearchParams(window.location.search).get('ref');
    if (m) { storeRefValue(m); return; }
  } catch { /* ignore */ }
  // Nguồn 2: tham số khởi động do SDK Zalo cấp khi mở app qua deep-link
  // zalo.me/s/<app_id>?ref=... — getRouteParams() của zmp-sdk.
  // LƯU Ý KIỂM CHỨNG: Zalo có chuyển nguyên tham số của link mở app vào
  // getRouteParams hay không phải xác nhận trên THIẾT BỊ THẬT (checklist
  // nghiệm thu gói Đón Bình Minh mục 6). Nếu nguồn này không mang được mã,
  // đường dự phòng là ô nhập tay ở Checkout + mã dạng chữ trong text chia sẻ.
  import('zmp-sdk/apis')
    .then(({ getRouteParams }) => {
      try {
        const ref = getRouteParams()?.ref;
        if (ref) storeRefValue(ref);
      } catch { /* ngoài môi trường Zalo thì bỏ qua */ }
    })
    .catch(() => { /* zmp-sdk không sẵn sàng (dev browser) — bỏ qua */ });
};
// Nhóm đơn của tôi đã tạo/tham gia: {code: {role, name}}
export const getMyGroups = () => {
  return storage.getJSON('zm_groups', {});
};
export const saveMyGroup = (code, info) => {
  try {
    const g = getMyGroups();
    g[code.toUpperCase()] = info;
    storage.set('zm_groups', g);
  } catch { /* ignore */ }
};

// Gói 7p: đồng bộ màu chủ đạo từ Thiết lập (Đại Vương pick)
// Gói 47: đồng bộ font chữ (chỉ các font đã verify tiếng Việt)
const FONT_ALLOW = ['Inter', "'Be Vietnam Pro'", 'Nunito', 'Quicksand', "'Plus Jakarta Sans'", 'Manrope', 'Lexend'];
const loadedMiniFonts = new Set();
function applyMiniFont(family) {
  if (!FONT_ALLOW.includes(family)) return;
  if (!loadedMiniFonts.has(family)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(family.replace(/'/g, '')) + ':wght@400;500;600;700;800&display=swap';
    document.head.appendChild(link);
    loadedMiniFonts.add(family);
  }
  document.body.style.fontFamily = family + ", -apple-system, 'Segoe UI', Roboto, sans-serif";
}
export async function loadTheme() {
  try {
    const res = await fetch(`${API}/theme`, { headers: { 'Accept': 'application/json' } });
    const data = await res.json();
    const d = data && (data.data || data);
    const primary = d && d.primary;
    if (primary && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(primary)) {
      document.documentElement.style.setProperty('--zm-primary', primary.toUpperCase());
    }
    if (d && d.font_family) applyMiniFont(d.font_family);
  } catch (e) { /* giữ mặc định */ }
}
