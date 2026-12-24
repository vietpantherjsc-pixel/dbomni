// Gói Checkout SDK (spec spec-checkout-sdk-zalopay.md, Đại Vương phán
// Đ1–Đ5 2026-11-10): điểm mở trang thanh toán Zalo DUY NHẤT của Mini App.
//
// API chính thức là CheckoutSDK từ 'zmp-sdk/apis' — import từ root
// 'zmp-sdk' sẽ mất các hàm payment (đó là lỗi của bản tự xây cũ, kèm
// fallback ZaloJSBridge khiến SDK không bao giờ mở được mà app vẫn "sống"
// nhờ rơi êm về CK tay).
//
// Luồng: đăng ký nghe EventName.PaymentDone TRƯỚC khi gọi createOrder →
// chờ sự kiện (timeout 10 phút thì coi như chưa có kết quả) → có data thì
// checkTransaction lấy resultCode (1 thành công · 0 đang xử lý · −1 thất
// bại · −2 khách thoát/chưa chọn). Kết quả phía client CHỈ để hiển thị sơ
// bộ — nguồn sự thật là notify/đối soát phía server, không đổi trạng thái
// đơn theo lời client.
//
// Vá boot (2026-11-11): module 'zmp-sdk/apis' được NẠP ĐỘNG trong thân
// hàm, KHÔNG import tĩnh — import tĩnh kéo toàn bộ đồ thị apis vào đường
// khởi động (App.jsx nạp tĩnh 3 trang thanh toán) và từng gây trắng màn
// hình trong webview Zalo; cả cây Mini App theo lệ này từ 2026-11-07
// (storage.js/api.js đều nạp động). Nạp module lỗi → openCheckout ném
// lỗi ra cho caller xử lý theo spec §3 như lỗi createOrder.

// Gói vá sau vòng S — Mục 2 (2026-11-12) TỪNG phơi chi tiết lỗi gốc vào
// message ném lên caller để nối vào thông báo cho khách — bản đó phạm lệ
// Đại Vương 2026-12-02 (không hiện chữ liên quan code ở frontend) và đã
// lọt ra màn hình thật ("[SDK] … message=Unknown error…"). Vá 2026-12-08:
// chi tiết SDK (chặng/name/message gốc) CHỈ đi vào log chẩn đoán
// (console.warn tại đây) + thuộc tính cấu trúc trên lỗi (.sdkStage,
// .cause); message của lỗi ném lên là câu tiếng Việt trung tính AN TOÀN
// để hiện, để màn nào lỡ in e.message cũng không lộ chữ kỹ thuật.
function sdkStageError(stage, err) {
  console.warn('[CheckoutSDK] lỗi chặng ' + stage + ':', err);
  const e = new Error('Không mở được trang thanh toán của Zalo.');
  e.sdkStage = stage;
  e.cause = err;
  return e;
}

export async function openCheckout(sdkParams) {
  let apis;
  try {
    apis = await import('zmp-sdk/apis');
  } catch (err) {
    throw sdkStageError('IMPORT', err);
  }
  const { CheckoutSDK, events, EventName } = apis;

  let onDone;
  const donePromise = new Promise((resolve) => { onDone = resolve; });
  events.once(EventName.PaymentDone, (resp) => onDone(resp || {}));

  // createOrder lỗi → NÉM lỗi nguyên gốc cho caller xử lý theo spec §3
  // (báo rõ + đơn giữ pending_payment chờ "Thanh toán tiếp"), không nuốt.
  let orderId;
  try {
    ({ orderId } = await CheckoutSDK.createOrder(sdkParams));
  } catch (err) {
    throw sdkStageError('CREATE_ORDER', err);
  }

  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 10 * 60 * 1000));
  const ev = await Promise.race([donePromise, timeout]);

  let resultCode = null;
  const data = ev?.data;
  if (data) {
    try {
      const tx = await CheckoutSDK.checkTransaction({ data });
      resultCode = tx?.resultCode ?? null;
    } catch {
      resultCode = null; // lỗi check phía client → chưa rõ kết quả, server là nguồn sự thật
    }
  }
  return { orderId, resultCode };
}
