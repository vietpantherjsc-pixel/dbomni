import React, { useEffect, useMemo, useState } from 'react';
import HubHeader from '../components/HubHeader';
import axios from 'axios';
import { API } from '../utils/api';
import { getStaffSession, clearStaffSession, staffSessionExpired, saveStaffSession, staffBranchName } from '../utils/staffSession'; // Gói phiên Hub (2026-11-05)
import HubConfirm from '../components/HubConfirm'; // UX 2026-10-26 (🟡 Hub): xác nhận tự chế thay window.confirm

// Trang đăng ký ca làm việc nhân viên (public, KHÔNG cần đăng nhập admin)
// Bám sát demo đã duyệt: ~/workspace/your_files/demo-dang-ky-ca-nhan-vien.html
// API: /api/employee/* — phiên CHUNG của Hub (gói phiên Hub 2026-11-05): staff_token/staff_emp/staff_branch_id, đăng nhập 1 lần tại /nhan-vien (hết dùng chung khóa emp_token với trang Chấm công — gốc lỗi H-04)

const NAVY = '#24305E';
const ORANGE = '#F5A623';
const DAY_NAMES = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];
const MAX_WEEK_OFFSET = 3;

const CSS = `
.dk-wrap{font-family:'Inter',-apple-system,'Segoe UI',sans-serif;max-width:480px;margin:0 auto;min-height:100vh;background:#f4f5f7;color:#1a1d26;padding-bottom:calc(148px + env(safe-area-inset-bottom));}
.dk-wrap button{font-family:inherit;}
.dk-hd{background:${NAVY};color:#fff;padding:14px 16px;position:sticky;top:0;z-index:20;border-radius:0 0 2px 2px;box-shadow:0 2px 12px rgba(36,48,94,.25);}
.dk-hd-user{display:flex;align-items:center;gap:10px;}
.dk-avatar{width:42px;height:42px;border-radius:50%;flex-shrink:0;background:${ORANGE};color:${NAVY};font-weight:800;font-size:18px;display:flex;align-items:center;justify-content:center;}
.dk-name{font-size:15px;font-weight:700;line-height:1.25;}
.dk-branch{font-size:12px;opacity:.75;margin-top:1px;}
.dk-title{font-size:20px;font-weight:800;margin-top:12px;letter-spacing:-.2px;}
.dk-weekbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:14px 16px 4px;}
.dk-wkbtn{width:44px;height:44px;border-radius:2px;flex-shrink:0;background:#fff;border:1px solid #e8e9ee;font-size:20px;font-weight:700;color:${NAVY};display:flex;align-items:center;justify-content:center;}
.dk-wkbtn:active{transform:scale(.94);}
.dk-wkbtn:disabled{opacity:.3;}
.dk-wklabel{flex:1;text-align:center;background:#fff;border:1px solid #e8e9ee;border-radius:2px;padding:11px 8px;}
.dk-wklabel b{display:block;font-size:15px;color:${NAVY};}
.dk-wklabel span{font-size:11px;color:#6b7280;}
.dk-deadline{margin:10px 16px 0;padding:10px 12px;background:#fff8ec;border:1px solid #f5dfae;border-radius:2px;font-size:13px;color:#8a5a00;font-weight:600;display:flex;align-items:center;gap:8px;}
.dk-privacy{margin:8px 16px 0;padding:10px 12px;background:#eef4ee;border:1px solid #cfe3cf;border-radius:2px;font-size:12.5px;color:#2c5f2d;font-weight:500;display:flex;align-items:center;gap:8px;line-height:1.45;}
.dk-day{background:#fff;border-radius:2px;margin:12px 16px 0;padding:6px 12px 12px;box-shadow:0 1px 3px rgba(16,24,40,.06);}
.dk-dayhead{display:flex;align-items:center;justify-content:space-between;padding:10px 2px 8px;}
.dk-dayname{font-size:15px;font-weight:700;color:${NAVY};}
.dk-dayname small{font-weight:500;color:#6b7280;font-size:13px;margin-left:6px;}
.dk-daycount{font-size:12px;font-weight:700;color:${ORANGE};}
.dk-daycount.zero{color:#6b7280;font-weight:500;}
.dk-shift{display:flex;align-items:center;gap:12px;width:100%;text-align:left;min-height:60px;padding:10px 12px;margin-top:8px;background:#fbfbfc;border:1.5px solid #e8e9ee;border-radius:2px;transition:border-color .15s,background .15s;}
.dk-shift:active{transform:scale(.985);}
.dk-tick{width:26px;height:26px;border-radius:50%;flex-shrink:0;border:2px solid #c9ccd6;background:#fff;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:800;color:#fff;transition:all .15s;}
.dk-sinfo{flex:1;min-width:0;}
.dk-sname{font-size:14.5px;font-weight:700;display:block;}
.dk-stime{font-size:12.5px;color:#6b7280;margin-top:2px;display:block;}
.dk-shift.on{border-color:${ORANGE};background:rgba(36,48,94,.07);}
.dk-shift.on .dk-tick{background:${NAVY};border-color:${NAVY};}
.dk-bottom{position:fixed;left:0;right:0;bottom:0;z-index:30;background:#fff;border-top:1px solid #e8e9ee;padding:12px 16px calc(12px + env(safe-area-inset-bottom));max-width:480px;margin:0 auto;box-shadow:0 -4px 16px rgba(16,24,40,.08);}
.dk-selcount{font-size:14px;font-weight:700;color:${NAVY};margin-bottom:10px;text-align:center;}
.dk-selcount b{color:${ORANGE};font-size:17px;}
.dk-btnrow{display:flex;gap:10px;}
.dk-btn{min-height:50px;border-radius:2px;font-size:15px;font-weight:700;display:flex;align-items:center;justify-content:center;transition:transform .1s,opacity .15s;}
.dk-btn:active{transform:scale(.97);}
.dk-draft{background:#fff;border:1.5px solid #e8e9ee;color:${NAVY};flex:0 0 38%;}
.dk-send{background:${NAVY};color:#fff;flex:1;}
.dk-send:disabled{opacity:.4;}
.dk-overlay{position:fixed;inset:0;z-index:50;background:#fff;display:flex;align-items:center;justify-content:center;padding:24px;animation:dkfade .25s ease;}
@keyframes dkfade{from{opacity:0;}to{opacity:1;}}
.dk-okbox{text-align:center;max-width:340px;}
.dk-okcircle{width:96px;height:96px;border-radius:50%;margin:0 auto 20px;background:${NAVY};color:#fff;font-size:44px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 8px 24px rgba(36,48,94,.35);animation:dkpop .35s cubic-bezier(.2,1.4,.4,1);}
@keyframes dkpop{from{transform:scale(.5);opacity:0;}to{transform:scale(1);opacity:1;}}
.dk-oktitle{font-size:21px;font-weight:800;color:${NAVY};margin-bottom:8px;}
.dk-okweek{font-size:15px;font-weight:700;color:${ORANGE};margin-bottom:10px;}
.dk-okdesc{font-size:14px;color:#6b7280;line-height:1.55;margin-bottom:24px;}
.dk-done{background:${NAVY};color:#fff;width:100%;min-height:50px;border-radius:2px;font-size:15px;font-weight:700;}
.dk-toast{position:fixed;left:50%;bottom:170px;transform:translateX(-50%) translateY(10px);background:rgba(26,29,38,.92);color:#fff;font-size:13.5px;font-weight:600;padding:11px 18px;border-radius:2px;z-index:60;opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;max-width:92vw;text-align:center;line-height:1.45;}
.dk-toast.show{opacity:1;transform:translateX(-50%) translateY(0);}
.dk-msg{margin:12px 16px 0;padding:11px 14px;border-radius:2px;font-size:14px;font-weight:600;background:#fdeeee;border:1px solid #f5c9c9;color:#a12b2b;}
.dk-loading{padding:30px 16px;text-align:center;color:#6b7280;font-size:14px;}
.dk-login{padding:40px 24px;}
.dk-field{width:100%;min-height:50px;border:1.5px solid #e8e9ee;border-radius:2px;padding:10px 12px;font-size:16px;font-family:inherit;background:#fbfbfc;margin-top:10px;}
.dk-label{font-size:13px;font-weight:700;color:#6b7280;margin-top:14px;display:block;}
.dk-pin{font-size:30px;font-weight:800;letter-spacing:12px;text-align:center;}
.dk-logout{background:rgba(255,255,255,.16);border:none;color:#fff;font-size:12.5px;font-weight:700;padding:8px 14px;border-radius:2px;min-height:44px;white-space:nowrap;}
.dk-logout:active{transform:scale(.95);}
/* Lịch làm của tôi trên Hub (Đại Vương chốt demo 21/12/2026): 2 tab bổ sung
   Ca đã đăng ký + Lịch làm của tôi, theo khung demo, màu theo chuẩn Hub
   (tab chọn nền navy chữ trắng gạch cam — §QC). */
.dk-tabs{display:grid;grid-template-columns:1fr 1.25fr 1.25fr;background:#fff;border-bottom:1px solid #e8e9ee;position:sticky;top:0;z-index:15;}
.dk-tab{min-height:52px;border:0;background:#fff;color:#5b6b7d;font-size:13.5px;font-weight:600;padding:8px 4px;border-bottom:3px solid transparent;line-height:1.3;}
.dk-tab.on{background:${NAVY};color:#fff;border-bottom-color:${ORANGE};font-weight:800;}
.dk-badge{display:inline-block;min-width:20px;padding:1px 5px;margin-left:4px;background:${ORANGE};color:#3A2A00;font-size:11.5px;font-weight:800;border-radius:2px;vertical-align:1px;}
.dk-summary{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:14px 16px 0;}
.dk-sumcell{background:${NAVY};color:#fff;border-radius:2px;padding:10px 8px;text-align:center;}
.dk-sumcell b{display:block;font-size:19px;line-height:1.15;}
.dk-sumcell span{font-size:11.5px;color:#c3d4e4;line-height:1.35;display:block;margin-top:2px;}
.dk-filters{display:flex;gap:8px;flex-wrap:wrap;margin:12px 16px 0;}
.dk-filter{min-height:44px;padding:8px 13px;border:1px solid #d8e0e8;background:#fff;border-radius:2px;font-size:13.5px;font-weight:600;color:#41556a;}
.dk-filter.on{background:${NAVY};border-color:${NAVY};color:#fff;}
.dk-card{background:#fff;border:1px solid #e8e9ee;border-radius:2px;padding:13px 14px;margin:10px 16px 0;box-shadow:0 1px 3px rgba(16,24,40,.06);}
.dk-cardrow{display:flex;align-items:flex-start;gap:10px;}
.dk-cardday{flex:1;min-width:0;}
.dk-cardday b{font-size:15px;display:block;color:#1a1d26;}
.dk-cardday span{font-size:12.5px;color:#5b6b7d;}
.dk-chip{display:inline-block;font-size:12px;font-weight:800;padding:4px 8px;border-radius:2px;white-space:nowrap;}
.dk-chip.pending{background:#fdf0d7;color:#7a5200;}
.dk-chip.approved{background:#e2f2e6;color:#1d6b38;}
.dk-chip.changed{background:#fde8cf;color:#7a4700;}
.dk-chip.rejected{background:#e9edf1;color:#55636f;}
.dk-cardtime{margin-top:10px;font-size:15px;font-weight:700;color:${NAVY};font-variant-numeric:tabular-nums;}
.dk-cardtime .old{color:#8a99a8;font-weight:500;text-decoration:line-through;margin-right:6px;}
.dk-cardnote{margin:8px 0 0;font-size:13px;line-height:1.55;color:#41556a;background:#f4f6f8;border:1px solid #e8e9ee;border-radius:2px;padding:8px 10px;}
.dk-cardmeta{margin:8px 0 0;font-size:12.5px;color:#71839a;}
.dk-cancelbtn{margin-top:11px;min-height:44px;padding:9px 14px;border-radius:2px;border:1px solid ${NAVY};background:#fff;color:${NAVY};font-weight:700;font-size:14px;}
.dk-cancelbtn:disabled{opacity:.45;}
.dk-empty{background:#fff;border:1px dashed #b9c6d3;border-radius:2px;padding:22px 16px;margin:12px 16px 0;text-align:center;color:#5b6b7d;line-height:1.6;font-size:14px;}
.dk-schedday{display:grid;grid-template-columns:64px 1fr;gap:10px;margin:10px 16px 0;}
.dk-dow{background:#fff;border:1px solid #e8e9ee;border-radius:2px;text-align:center;padding:10px 4px;height:fit-content;}
.dk-dow b{display:block;font-size:14px;color:#1a1d26;}
.dk-dow span{font-size:12px;color:#5b6b7d;display:block;}
.dk-schedday.today .dk-dow{background:${NAVY};border-color:${NAVY};}
.dk-schedday.today .dk-dow b{color:#fff;}
.dk-schedday.today .dk-dow span{color:#c3d4e4;}
.dk-shiftcard{width:100%;text-align:left;background:#fff;border:1px solid #e8e9ee;border-radius:2px;padding:11px 13px;margin-bottom:8px;color:#1a1d26;box-shadow:0 1px 3px rgba(16,24,40,.06);}
.dk-shiftcard .t{font-weight:800;font-size:15px;color:${NAVY};font-variant-numeric:tabular-nums;}
.dk-shiftcard .s{font-size:13px;color:#5b6b7d;margin-top:2px;line-height:1.5;}
.dk-shiftcard .dk-chip{float:right;}
.dk-off{background:#fff;border:1px dashed #c4d0db;border-radius:2px;padding:13px;color:#71839a;font-size:13.5px;margin-bottom:8px;}
.dk-waiting{background:#fdf0d7;border:1px solid #ecd9ac;border-radius:2px;padding:11px 13px;font-size:13.5px;color:#7a5200;line-height:1.55;margin-bottom:8px;}
.dk-sheetback{position:fixed;inset:0;background:rgba(10,24,38,.55);z-index:50;}
.dk-sheet{position:fixed;left:50%;bottom:0;transform:translateX(-50%);width:min(100vw,480px);background:#fff;color:#1a1d26;border-radius:4px 4px 0 0;padding:20px 20px calc(20px + env(safe-area-inset-bottom));z-index:51;box-sizing:border-box;}
.dk-sheet h3{margin:0 0 4px;font-size:18px;color:${NAVY};}
.dk-sheetsub{color:#5b6b7d;font-size:13.5px;margin:0 0 14px;}
.dk-kv{display:grid;grid-template-columns:130px 1fr;gap:9px 12px;font-size:14px;line-height:1.55;margin-bottom:16px;}
.dk-kv dt{color:#5b6b7d;}
.dk-kv dd{margin:0;font-weight:600;}
`;

function auth(token) {
  return { headers: { Authorization: 'Bearer ' + token } };
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function fmtDM(d) { return pad(d.getDate()) + '/' + pad(d.getMonth() + 1); }
function shiftTime(s) {
  const t = (v) => String(v || '').slice(0, 5);
  return t(s.start_time) + ' – ' + t(s.end_time);
}
function errMsg(err, fallback) {
  if (err && err.response && err.response.data && err.response.data.message) return err.response.data.message;
  return fallback;
}
// Gói 37: "2026-10-10 20:00" -> {time: "20:00", wd: "Thứ 7", dm: "10/10"}
function parseDeadline(dl) {
  if (!dl) return null;
  const m = String(dl).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const wds = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  return { time: m[4] + ':' + m[5], wd: wds[d.getDay()], dm: m[3] + '/' + m[2], date: d };
}
function countdownText(deadlineDate) {
  if (!deadlineDate) return '';
  const ms = deadlineDate - new Date();
  if (ms <= 0) return '';
  const h = Math.floor(ms / 3600000), mi = Math.ceil((ms % 3600000) / 60000);
  if (h >= 24) return 'Còn ' + Math.floor(h / 24) + ' ngày ' + (h % 24) + ' giờ';
  return 'Còn ' + h + ' giờ ' + mi + ' phút';
}

export default function DangKyCa() {
  const goHub = () => { window.location.href = '/nhan-vien'; }; // Gói phiên Hub 2026-11-05: không gắn ?t=
  const session = getStaffSession();
  const [token, setToken] = useState(() => (session ? session.token : ''));
  const [emp, setEmp] = useState(() => (session ? session.emp : null));

  const [shifts, setShifts] = useState([]);
  const [wkOffset, setWkOffset] = useState(0);
  const [sel, setSel] = useState({}); // {"YYYY-MM-DD_<shiftId>": true}
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  // Luật nộp lại (2026-11-15): các ngày server giữ nguyên vì đã duyệt —
  // hiện rõ trong hộp thoại thành công, không im lặng bỏ qua.
  const [keptDates, setKeptDates] = useState([]);
  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  // Gói 37: hạn chót + lượt gửi
  const [deadlineAt, setDeadlineAt] = useState('');
  const [weekErr, setWeekErr] = useState(false); // UX 2026-10-26 (🟠T1)
  const [canSubmit, setCanSubmit] = useState(true);
  const [submitsLeft, setSubmitsLeft] = useState(2);
  const [submitCount, setSubmitCount] = useState(0);
  const [pastDeadline, setPastDeadline] = useState(false);
  // Lịch làm của tôi trên Hub (21/12): 3 tab Đăng ký · Ca đã đăng ký · Lịch làm
  const [tab, setTab] = useState('reg');
  const [filter, setFilter] = useState('all');
  const [schedOffset, setSchedOffset] = useState(0);
  const [myCache, setMyCache] = useState({}); // my-schedule theo week_start (tab Ca đã đăng ký + Lịch làm + badge)
  const [myErr, setMyErr] = useState(false);
  const [detail, setDetail] = useState(null); // chi tiết ca ở tab Lịch làm
  const [askCancel, setAskCancel] = useState(null); // xác nhận hủy 1 ca chờ duyệt

  const daysOfOffset = (offset) => {
    const now = new Date();
    const dow = (now.getDay() + 6) % 7; // 0 = Thứ 2
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow + offset * 7);
    const out = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      out.push({ iso: iso(d), label: fmtDM(d), year: d.getFullYear() });
    }
    return out;
  };
  const weekDays = useMemo(() => daysOfOffset(wkOffset), [wkOffset]); // eslint-disable-line react-hooks/exhaustive-deps
  const schedDays = useMemo(() => daysOfOffset(schedOffset), [schedOffset]); // eslint-disable-line react-hooks/exhaustive-deps
  const weekIso = weekDays[0].iso;
  const wkLabel = 'Tuần ' + weekDays[0].label + ' – ' + weekDays[6].label;
  const wkSub = wkOffset === 0 ? 'Tuần đăng ký hiện tại' : wkOffset === 1 ? 'Tuần kế tiếp' : wkOffset + ' tuần tới';

  const toastTimer = React.useRef(null);
  const toast = (m, isErr = false) => {
    setToastMsg(m); setToastOn(true);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    // UX 2026-10-26 (🟡): thông báo LỖI hiện 5 giây để kịp đọc (trước đây mọi toast đều tắt sau 2,2s)
    toastTimer.current = setTimeout(() => setToastOn(false), isErr ? 5000 : 2200);
  };
  const toastErr = (m) => toast(m, true);

  // Gói phiên Hub 2026-11-05: đăng xuất = hủy phiên chung tại Hub
  const logout = () => {
    clearStaffSession();
    setToken(''); setEmp(null);
    window.location.href = '/nhan-vien';
  };

  // Token hết hạn (401) → xử lý tập trung tại Hub (gói phiên Hub 2026-11-05)
  const expired = (e) => {
    if (e && e.response && e.response.status === 401) {
      staffSessionExpired();
      return true;
    }
    return false;
  };

  const loadWeek = async (tk) => {
    setLoading(true);
    try {
      const r = await axios.get(API + '/employee/shift-registrations/week', {
        ...auth(tk), params: { week: weekIso },
      });
      const data = (r.data && r.data.data) || {};
      const regs = data.registrations || {};
      const next = {};
      Object.keys(regs).forEach((date) => {
        (regs[date] || []).forEach((it) => {
          if (it.work_shift_id) next[date + '_' + it.work_shift_id] = true;
        });
      });
      setSel(next);
      // Gói 37: hạn chót + lượt gửi
      const dl = data.deadline_at || '';
      setDeadlineAt(dl);
      setCanSubmit(data.can_submit !== false);
      setSubmitsLeft(typeof data.submits_left === 'number' ? data.submits_left : 2);
      setSubmitCount(typeof data.submit_count === 'number' ? data.submit_count : 0);
      setPastDeadline(dl ? new Date(dl.replace(' ', 'T') + ':00') < new Date() : false);
      setWeekErr(false);
    } catch (e) {
      if (expired(e)) return;
      setWeekErr(true); // UX 2026-10-26 (🟠T1): trước đây lỗi tải tuần làm khối hạn đăng ký kẹt ở "Đang tải…" mãi
      toastErr(errMsg(e, 'Không tải được đăng ký tuần này.'));
    } finally { setLoading(false); }
  };

  // Tách riêng để nút "Tải lại" ở trạng thái trống (S12) gọi lại được
  const loadShifts = async (tk) => {
    try {
      const s = await axios.get(API + '/employee/work-shifts', auth(tk));
      setShifts(s.data && s.data.data ? s.data.data : []);
    } catch (e) {
      if (expired(e)) return;
      toastErr(errMsg(e, 'Không tải được danh sách ca.'));
    }
  };

  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const r = await axios.get(API + '/employee/me', auth(token));
        if (r.data && r.data.data) {
          setEmp(r.data.data);
          saveStaffSession(token, r.data.data, session ? session.branchId : 0);
        }
      } catch (e) { if (!expired(e)) { /* giữ info cũ */ } }
      await loadShifts(token);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (token) loadWeek(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekIso, token]);

  // Lịch làm của tôi trên Hub (21/12): nạp đăng ký đã gửi + lịch chính thức
  // theo tuần; cache theo week_start để 2 tab dùng chung khi trùng tuần.
  const loadMySchedule = async (offset) => {
    const wk = daysOfOffset(offset)[0].iso;
    try {
      const r = await axios.get(API + '/employee/my-schedule', {
        ...auth(token), params: { week: wk },
      });
      const data = (r.data && r.data.data) || null;
      if (data) setMyCache((prev) => ({ ...prev, [wk]: data }));
      setMyErr(false);
    } catch (e) {
      if (expired(e)) return;
      setMyErr(true);
    }
  };
  useEffect(() => {
    if (token) loadMySchedule(wkOffset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wkOffset, token]);
  useEffect(() => {
    if (token && tab === 'sched') loadMySchedule(schedOffset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedOffset, tab, token]);

  const listData = myCache[weekIso] || null;
  const schedData = myCache[schedDays[0].iso] || null;
  const pendingCount = listData
    ? (listData.registrations || []).filter((r) => r.status === 'submitted').length
    : 0;

  // 4 trạng thái nhân viên nhìn thấy (demo chốt 21/12)
  const regState = (r) => {
    if (r.status === 'submitted') return 'pending';
    if (r.status === 'rejected') return 'rejected';
    const s = r.schedule;
    if (s && ((s.custom_start_time && s.custom_start_time !== r.shift_start)
      || (s.custom_end_time && s.custom_end_time !== r.shift_end))) return 'changed';
    return 'approved';
  };
  const officialOf = (r) => {
    const s = r.schedule || {};
    return {
      start: s.custom_start_time || r.shift_start,
      end: s.custom_end_time || r.shift_end,
    };
  };
  const rangeText = (start, end) => (start || '') + '–' + (end || '');
  const hoursOf = (start, end) => {
    const mins = (t) => { const a = String(t || '0:0').split(':'); return (+a[0]) * 60 + (+a[1] || 0); };
    let d = mins(end) - mins(start);
    if (d <= 0) d += 24 * 60; // ca qua đêm
    return d / 60;
  };
  const fmtHours = (h) => String(Math.round(h * 10) / 10).replace('.', ',');
  const chipOf = (state) => ({
    pending: <span className="dk-chip pending">Chờ duyệt</span>,
    approved: <span className="dk-chip approved">Đã xếp lịch</span>,
    changed: <span className="dk-chip changed">Đã đổi giờ</span>,
    rejected: <span className="dk-chip rejected">Không được xếp</span>,
  }[state]);
  const dayLabelOf = (dateIso, days) => {
    const i = days.findIndex((d) => d.iso === dateIso);
    return i >= 0 ? DAY_NAMES[i] + ' · ' + days[i].label : dateIso;
  };
  const submittedText = (v) => {
    if (!v) return '';
    const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
    return m ? m[3] + '/' + m[2] + ' · ' + m[4] + ':' + m[5] : v;
  };

  const doCancel = async () => {
    const reg = askCancel;
    setAskCancel(null);
    if (!reg) return;
    try {
      await axios.delete(API + '/employee/shift-registrations/' + reg.id, auth(token));
      toast('Đã hủy đăng ký ' + (reg.shift_name || 'ca').toLowerCase() + ' ' + dayLabelOf(reg.date, weekDays) + '.');
      loadMySchedule(wkOffset);
      loadWeek(token);
    } catch (e) {
      if (expired(e)) return;
      toastErr(errMsg(e, 'Hủy đăng ký thất bại.'));
    }
  };


  const selCount = Object.keys(sel).filter((k) => sel[k]).length;

  const payload = () => ({
    week: weekIso,
    selections: Object.keys(sel)
      .filter((k) => sel[k])
      .map((k) => {
        const i = k.indexOf('_');
        return { date: k.slice(0, i), work_shift_id: parseInt(k.slice(i + 1), 10) };
      }),
  });

  // Ngày giữ nguyên vì đã duyệt → chữ dd/mm để hiện cho NV (cắt chuỗi, tránh lệch múi giờ)
  const keptText = (dates) => (dates || []).map((d) => d.slice(8, 10) + '/' + d.slice(5, 7)).join(', ');

  const saveDraft = async () => {
    setSaving(true);
    try {
      const r = await axios.post(API + '/employee/shift-registrations/week', {
        ...payload(), status: 'draft',
      }, auth(token));
      const kept = r.data?.kept_approved_dates || [];
      toast(kept.length ? 'Đã lưu nháp ✓ — ngày ' + keptText(kept) + ' đã duyệt nên giữ nguyên.' : 'Đã lưu nháp ✓');
    } catch (e) {
      if (expired(e)) return;
      toastErr(errMsg(e, 'Lưu nháp thất bại.'));
    } finally { setSaving(false); }
  };

  const [askSubmit, setAskSubmit] = useState(null); // UX 2026-10-26 (🟡 Hub): xác nhận tự chế thay window.confirm
  const submit = async () => {
    if (selCount === 0) return;
    setAskSubmit({ message: 'Gửi đăng ký ' + selCount + ' ca cho ' + wkLabel + '?' });
  };
  const doSubmit = async () => {
    setAskSubmit(null);
    setSaving(true);
    try {
      const r = await axios.post(API + '/employee/shift-registrations/week', {
        ...payload(), status: 'submitted',
      }, auth(token));
      setKeptDates(r.data?.kept_approved_dates || []);
      setShowSuccess(true);
      loadWeek(token); // tải lại để cập nhật lượt gửi còn lại
      loadMySchedule(wkOffset); // badge + tab Ca đã đăng ký tươi ngay
    } catch (e) {
      if (expired(e)) return;
      toastErr(errMsg(e, 'Gửi đăng ký thất bại.'));
    } finally { setSaving(false); }
  };

  const changeWeek = (d) => {
    const n = wkOffset + d;
    if (n < 0 || n > MAX_WEEK_OFFSET) return;
    setWkOffset(n);
    setShowSuccess(false);
    setKeptDates([]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Gói phiên Hub (2026-11-05): không còn đăng nhập riêng — chưa có phiên
  // chung thì hướng NV về Cổng nhân viên đăng nhập 1 lần.
  if (!token) {
    return (
      <div className="dk-wrap">
        <style>{CSS}</style>
        <div className="dk-login">
          <div className="dk-hd" style={{ borderRadius: 2 }}>
            <button onClick={goHub} aria-label="Quay lại hub"
              style={{ background: 'rgba(255,255,255,.16)', border: 'none', color: '#fff', fontSize: 13, fontWeight: 700, padding: '8px 14px', borderRadius: 2, minHeight: 44, marginBottom: 8 }}>‹ Quay lại</button>
            <div className="dk-title">Đăng ký ca làm việc</div>
            <div className="dk-branch">Trang này dùng chung phiên đăng nhập của Cổng nhân viên</div>
          </div>
          <div className="dk-day" style={{ marginTop: 14 }}>
            <div style={{ fontSize: 14, lineHeight: 1.6 }}>Bạn chưa đăng nhập, hoặc phiên đã hết hạn. Đăng nhập 1 lần tại Cổng nhân viên là dùng được mọi mục (kho, chế biến, thu chi…), không cần đăng nhập lại ở từng trang.</div>
            <button className="dk-send" onClick={goHub}>Đến Cổng nhân viên đăng nhập</button>
          </div>
        </div>
      </div>
    );
  }

  const avatarLetter = ((emp && emp.full_name) || '?').trim().charAt(0).toUpperCase();

  // Gói 37: trạng thái hạn chót / lượt gửi
  const dlInfo = parseDeadline(deadlineAt);
  const locked = !canSubmit;
  const lockReason = pastDeadline
    ? 'Đã quá hạn đăng ký ca tuần này.'
    : (submitCount > 0 && submitsLeft <= 0 ? 'Đã hết lượt gửi lại đăng ký ca tuần này.' : '');
  const cdText = !locked && dlInfo ? countdownText(dlInfo.date) : '';
  const statusText = submitCount <= 0 ? 'Chưa gửi đăng ký'
    : (submitsLeft > 0 ? 'Đã gửi — còn ' + submitsLeft + ' lần gửi lại' : 'Đã khóa');

  const toggle = (key) => {
    if (locked) return;
    setSel((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Lịch làm của tôi trên Hub (21/12): dữ kiện suy ra cho 2 tab bổ sung
  const branchLabel = staffBranchName(session) || (emp && emp.branch_name) || '';
  const byDateTime = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1
    : String(a.shift_start || '').localeCompare(String(b.shift_start || '')));
  const listRegs = listData ? [...(listData.registrations || [])].sort(byDateTime) : null;
  const listCounts = listRegs ? {
    total: listRegs.length,
    pending: listRegs.filter((r) => regState(r) === 'pending').length,
    done: listRegs.filter((r) => ['approved', 'changed'].includes(regState(r))).length,
  } : null;
  const filteredRegs = listRegs ? listRegs.filter((r) => {
    const st = regState(r);
    if (filter === 'pending') return st === 'pending';
    if (filter === 'done') return st === 'approved' || st === 'changed';
    return true;
  }) : null;
  const schedRegs = schedData ? (schedData.registrations || []) : null;
  const schedRows = schedData ? [...(schedData.schedules || [])].sort(byDateTime) : null;
  const schedTotals = schedRows ? {
    count: schedRows.length,
    hours: schedRows.reduce((sum, s) => sum + hoursOf(s.custom_start_time || s.shift_start, s.custom_end_time || s.shift_end), 0),
  } : null;
  const todayIso = iso(new Date());
  const schedWkLabel = schedOffset === 0 ? 'Tuần này' : schedOffset === 1 ? 'Tuần kế tiếp' : schedOffset + ' tuần tới';

  return (
    <div className="dk-wrap" style={tab !== 'reg' ? { paddingBottom: 'calc(24px + env(safe-area-inset-bottom))' } : undefined}>
      <style>{CSS}</style>

      <HubHeader icon="📅" title="Đăng ký ca làm việc" empName={(emp && emp.full_name) || 'Nhân viên'} branchName={staffBranchName(session) || (emp && emp.branch_name) || ''} onBack={goHub} onLogout={logout} />

      {/* Lịch làm của tôi trên Hub (21/12): 3 tab theo demo đã chốt */}
      <div className="dk-tabs" role="tablist" aria-label="Đăng ký ca">
        <button className={'dk-tab' + (tab === 'reg' ? ' on' : '')} role="tab" aria-selected={tab === 'reg'} onClick={() => setTab('reg')}>Đăng ký</button>
        <button className={'dk-tab' + (tab === 'list' ? ' on' : '')} role="tab" aria-selected={tab === 'list'} onClick={() => setTab('list')}>
          Ca đã đăng ký{pendingCount > 0 && <span className="dk-badge">{pendingCount}</span>}
        </button>
        <button className={'dk-tab' + (tab === 'sched' ? ' on' : '')} role="tab" aria-selected={tab === 'sched'} onClick={() => setTab('sched')}>Lịch làm của tôi</button>
      </div>

      {tab !== 'sched' && (
      <div className="dk-weekbar">
        <button className="dk-wkbtn" onClick={() => changeWeek(-1)} disabled={wkOffset === 0} aria-label="Tuần trước">‹</button>
        <div className="dk-wklabel">
          <b>{wkLabel}</b>
          <span>{wkSub}</span>
        </div>
        <button className="dk-wkbtn" onClick={() => changeWeek(1)} disabled={wkOffset === MAX_WEEK_OFFSET} aria-label="Tuần sau">›</button>
      </div>
      )}

      {tab === 'reg' && (<>
      <div className="dk-deadline">⏰ <span>
        {dlInfo
          ? <>Hạn đăng ký: <b>{dlInfo.time} · {dlInfo.wd}, {dlInfo.dm}</b>{cdText ? ' · ' + cdText : ''}</>
          : weekErr
            ? <>Không tải được hạn đăng ký. <button onClick={() => loadWeek(token)} style={{ minHeight: 36, padding: '0 12px', borderRadius: 2, border: '1px solid #d1d5db', background: '#fff', fontWeight: 700 }}>Thử lại</button></>
            : 'Đang tải hạn đăng ký...'}
      </span></div>
      {locked && lockReason && <div className="dk-msg">🔒 {lockReason}</div>}
      {!locked && submitCount > 0 && (
        <div className="dk-privacy" style={{ background: '#eef3fb', borderColor: '#c9d6f2', color: '#24305E' }}>
          ✓ <span>{statusText}</span>
        </div>
      )}
      <div className="dk-privacy">🔒 <span>Đăng ký của bạn chỉ hiển thị với quản lý.</span></div>

      {loading ? (
        <div className="dk-loading">Đang tải dữ liệu tuần...</div>
      ) : shifts.length === 0 ? (
        /* Đợt fix rà soát VPS (S12): chưa có mẫu ca → trạng thái trống CÓ lời giải thích
           thay vì 7 thẻ ngày rỗng im lặng như trước. */
        <div className="dk-privacy" style={{ background: '#eef3fb', borderColor: '#c9d6f2', color: '#24305E', margin: '16px', alignItems: 'flex-start' }}>
          <span style={{ flex: 1, lineHeight: 1.55 }}>
            📋 <b>Chưa có mẫu ca để đăng ký.</b><br />
            Quán chưa thiết lập mẫu ca làm việc nên chưa thể đăng ký ca trên trang này. Bạn vui lòng liên hệ quản lý để được xếp ca trực tiếp.
          </span>
          <button onClick={() => loadShifts(token)} style={{ minHeight: 44, padding: '0 14px', borderRadius: 2, border: '1px solid #c9d6f2', background: '#fff', fontWeight: 700, flexShrink: 0 }}>Tải lại</button>
        </div>
      ) : (
        <main>
          {weekDays.map((day, di) => {
            const daySel = shifts.filter((s) => sel[day.iso + '_' + s.id]).length;
            return (
              <section className="dk-day" key={day.iso}>
                <div className="dk-dayhead">
                  <div className="dk-dayname">{DAY_NAMES[di]}<small>{day.label}</small></div>
                  <div className={'dk-daycount' + (daySel === 0 ? ' zero' : '')}>
                    {daySel > 0 ? 'Đã chọn ' + daySel + ' ca' : 'Chưa chọn'}
                  </div>
                </div>
                {shifts.map((s) => {
                  const key = day.iso + '_' + s.id;
                  const on = !!sel[key];
                  return (
                    <button
                      key={key}
                      className={'dk-shift' + (on ? ' on' : '')}
                      onClick={() => toggle(key)}
                      aria-pressed={on}
                      disabled={locked}
                      style={locked ? { opacity: 0.55 } : undefined}
                    >
                      <span className="dk-tick">{on ? '✓' : ''}</span>
                      <span className="dk-sinfo">
                        <span className="dk-sname">{s.name}</span>
                        <span className="dk-stime">{shiftTime(s)}</span>
                      </span>
                    </button>
                  );
                })}
              </section>
            );
          })}
        </main>
      )}

      <div className="dk-bottom">
        <div className="dk-selcount">Đã chọn: <b>{selCount}</b> ca · {statusText}</div>
        <div className="dk-btnrow">
          <button className="dk-btn dk-draft" onClick={saveDraft} disabled={saving || locked}>
            {saving ? 'Đang lưu...' : 'Lưu nháp'}
          </button>
          <button className="dk-btn dk-send" onClick={submit} disabled={selCount === 0 || saving || locked}>
            Gửi đăng ký
          </button>
        </div>
      </div>
      </>)}

      {/* Tab Ca đã đăng ký (demo chốt 21/12): 4 trạng thái + hủy khi chờ duyệt */}
      {tab === 'list' && (<>
        {myErr && !listData ? (
          <div className="dk-empty">
            Không tải được danh sách ca đã đăng ký.<br />
            <button className="dk-cancelbtn" onClick={() => loadMySchedule(wkOffset)}>Thử lại</button>
          </div>
        ) : !listData ? (
          <div className="dk-loading">Đang tải ca đã đăng ký...</div>
        ) : (<>
          <div className="dk-summary">
            <div className="dk-sumcell"><b>{listCounts.total}</b><span>ca đã đăng ký</span></div>
            <div className="dk-sumcell"><b>{listCounts.pending}</b><span>chờ duyệt</span></div>
            <div className="dk-sumcell"><b>{listCounts.done}</b><span>đã xếp lịch</span></div>
          </div>
          <div className="dk-filters" role="group" aria-label="Lọc theo trạng thái">
            {[['all', 'Tất cả'], ['pending', 'Chờ duyệt'], ['done', 'Đã xếp lịch']].map(([k, label]) => (
              <button key={k} className={'dk-filter' + (filter === k ? ' on' : '')}
                aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
            ))}
          </div>
          {filteredRegs.length === 0 ? (
            <div className="dk-empty">
              {listRegs.length === 0
                ? <>Chưa có ca đã đăng ký trong tuần này.<br />Sang tab Đăng ký để chọn ca.</>
                : <>Không có ca nào ở trạng thái này.</>}
            </div>
          ) : filteredRegs.map((r) => {
            const st = regState(r);
            const off = officialOf(r);
            const cardBranch = (r.schedule && r.schedule.branch_name) || branchLabel;
            const note = r.handled_note || (st === 'changed'
              ? 'Quản lý đổi giờ: ' + rangeText(r.shift_start, r.shift_end) + ' → '
                + rangeText(off.start, off.end) + '. Giờ chính thức dùng để chấm công.'
              : '');
            return (
              <div className="dk-card" key={r.id}>
                <div className="dk-cardrow">
                  <div className="dk-cardday">
                    <b>{dayLabelOf(r.date, weekDays)}</b>
                    <span>{r.shift_name}{cardBranch ? ' · ' + cardBranch : ''}</span>
                  </div>
                  {chipOf(st)}
                </div>
                <div className="dk-cardtime">
                  {st === 'changed'
                    ? <><span className="old">{rangeText(r.shift_start, r.shift_end)}</span>{rangeText(off.start, off.end)}</>
                    : rangeText(off.start, off.end)}
                </div>
                {note && <p className="dk-cardnote">{note}</p>}
                {r.submitted_at && <p className="dk-cardmeta">Đã gửi đăng ký: {submittedText(r.submitted_at)}</p>}
                {st === 'pending' && (
                  <button className="dk-cancelbtn" onClick={() => setAskCancel(r)}>Hủy đăng ký ca này</button>
                )}
              </div>
            );
          })}
        </>)}
      </>)}

      {/* Tab Lịch làm của tôi (demo chốt 21/12): lịch chính thức theo tuần */}
      {tab === 'sched' && (<>
        <div className="dk-weekbar">
          <button className="dk-wkbtn" onClick={() => setSchedOffset(Math.max(0, schedOffset - 1))} disabled={schedOffset === 0} aria-label="Xem tuần trước">‹</button>
          <div className="dk-wklabel">
            <b>{schedWkLabel}</b>
            <span>Thứ 2 {schedDays[0].label} – Chủ nhật {schedDays[6].label}/{schedDays[6].year}</span>
          </div>
          <button className="dk-wkbtn" onClick={() => setSchedOffset(Math.min(MAX_WEEK_OFFSET, schedOffset + 1))} disabled={schedOffset === MAX_WEEK_OFFSET} aria-label="Xem tuần sau">›</button>
        </div>
        {myErr && !schedData ? (
          <div className="dk-empty">
            Không tải được lịch làm của bạn.<br />
            <button className="dk-cancelbtn" onClick={() => loadMySchedule(schedOffset)}>Thử lại</button>
          </div>
        ) : !schedData ? (
          <div className="dk-loading">Đang tải lịch làm...</div>
        ) : (<>
          <div className="dk-summary">
            <div className="dk-sumcell"><b>{schedTotals.count}</b><span>ca chính thức</span></div>
            <div className="dk-sumcell"><b>{fmtHours(schedTotals.hours)} giờ</b><span>tổng giờ trong tuần</span></div>
            <div className="dk-sumcell"><b style={{ fontSize: 13.5, lineHeight: 1.3 }}>{branchLabel || '—'}</b><span>chi nhánh của bạn</span></div>
          </div>
          {schedDays.map((day, di) => {
            const dayScheds = schedRows.filter((s) => s.date === day.iso);
            const dayWaiting = (schedRegs || []).filter((r) => r.date === day.iso
              && r.status === 'submitted'
              && !dayScheds.some((s) => s.work_shift_id === r.work_shift_id));
            const isToday = day.iso === todayIso;
            return (
              <div className={'dk-schedday' + (isToday ? ' today' : '')} key={day.iso}>
                <div className="dk-dow">
                  <b>{di === 6 ? 'CN' : 'T' + (di + 2)}</b>
                  <span>{day.label}</span>
                  {isToday && <span>Hôm nay</span>}
                </div>
                <div>
                  {dayScheds.length === 0 && dayWaiting.length === 0 && (
                    <div className="dk-off">{schedOffset === 0 ? 'Nghỉ' : 'Chưa có ca — nghỉ hoặc chưa đăng ký'}</div>
                  )}
                  {dayScheds.map((s) => {
                    const changed = (s.custom_start_time && s.custom_start_time !== s.shift_start)
                      || (s.custom_end_time && s.custom_end_time !== s.shift_end);
                    const offStart = s.custom_start_time || s.shift_start;
                    const offEnd = s.custom_end_time || s.shift_end;
                    const reg = (schedRegs || []).find((r) => r.date === s.date && r.work_shift_id === s.work_shift_id);
                    const cardBranch = s.branch_name || branchLabel;
                    return (
                      <button className="dk-shiftcard" key={s.id} onClick={() => setDetail({
                        title: s.shift_name + ' · ' + DAY_NAMES[di] + ' · ' + day.label,
                        sub: cardBranch,
                        regRange: reg ? rangeText(reg.shift_start, reg.shift_end) : null,
                        officialRange: rangeText(offStart, offEnd),
                        changed: !!changed,
                        hours: fmtHours(hoursOf(offStart, offEnd)),
                        note: s.handled_note || '',
                      })}>
                        {chipOf(changed ? 'changed' : 'approved')}
                        <div className="t">{rangeText(offStart, offEnd)}</div>
                        <div className="s">
                          {s.shift_name}{cardBranch ? ' · ' + cardBranch : ''}
                          {changed && reg && <><br />Giờ đã đăng ký: {rangeText(reg.shift_start, reg.shift_end)}</>}
                        </div>
                      </button>
                    );
                  })}
                  {dayWaiting.map((r) => (
                    <div className="dk-waiting" key={'w' + r.id}>
                      {r.shift_name} {rangeText(r.shift_start, r.shift_end)} — đã đăng ký, đang chờ Quản lý xếp lịch.
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          <p className="dk-cardmeta" style={{ margin: '12px 16px 0' }}>
            Bấm vào một ca để xem chi tiết giờ đăng ký, giờ chính thức và ghi chú của Quản lý. Giờ chính thức là giờ dùng để chấm công.
          </p>
        </>)}
      </>)}

      {showSuccess && (
        <div className="dk-overlay">
          <div className="dk-okbox">
            <div className="dk-okcircle">✓</div>
            <div className="dk-oktitle">Đã gửi đăng ký!</div>
            <div className="dk-okweek">{wkLabel}</div>
            <div className="dk-okdesc">Quản lý sẽ xếp lịch và thông báo sau.<br />{submitsLeft > 0 ? 'Bạn còn ' + submitsLeft + ' lần gửi lại cho tuần này.' : 'Bạn đã hết lượt gửi lại cho tuần này.'}</div>
            {keptDates.length > 0 && (
              <div className="dk-okdesc" style={{ marginTop: -14, color: '#B45309', fontWeight: 600 }}>🔒 Ngày {keptText(keptDates)} đã được duyệt nên được giữ nguyên — phần còn lại đã cập nhật theo đăng ký mới.</div>
            )}
            <button className="dk-done" onClick={() => { setShowSuccess(false); setTab('list'); }}>Xem ca đã đăng ký</button>
          </div>
        </div>
      )}

      {/* Chi tiết ca ở tab Lịch làm (demo chốt 21/12) */}
      {detail && (<>
        <div className="dk-sheetback" onClick={() => setDetail(null)} />
        <div className="dk-sheet" role="dialog" aria-modal="true" aria-label="Chi tiết ca">
          <h3>{detail.title}</h3>
          <p className="dk-sheetsub">{detail.sub}</p>
          <dl className="dk-kv">
            {detail.regRange && (<><dt>Giờ đã đăng ký</dt><dd>{detail.regRange}</dd></>)}
            <dt>Giờ chính thức</dt><dd>{detail.officialRange}{detail.changed ? ' (đã đổi giờ)' : ''}</dd>
            <dt>Thời lượng</dt><dd>{detail.hours} giờ</dd>
            <dt>Chấm công</dt><dd>Quét mã QR tại chi nhánh khi vào ca</dd>
            {detail.note && (<><dt>Ghi chú Quản lý</dt><dd>{detail.note}</dd></>)}
          </dl>
          <button className="dk-done" onClick={() => setDetail(null)}>Đóng</button>
        </div>
      </>)}

      <HubConfirm open={!!askSubmit} title="Gửi đăng ký ca" message={askSubmit ? askSubmit.message : ''} confirmLabel="Gửi đăng ký" onCancel={() => setAskSubmit(null)} onConfirm={doSubmit} />
      <HubConfirm open={!!askCancel} title="Hủy đăng ký ca"
        message={askCancel ? 'Hủy đăng ký ' + (askCancel.shift_name || 'ca') + ' ' + dayLabelOf(askCancel.date, weekDays) + ' đang chờ duyệt?' : ''}
        confirmLabel="Hủy đăng ký" onCancel={() => setAskCancel(null)} onConfirm={doCancel} />
      <div className={'dk-toast' + (toastOn ? ' show' : '')}>{toastMsg}</div>
    </div>
  );
}
