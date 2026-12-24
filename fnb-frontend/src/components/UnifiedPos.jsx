// POS HỢP NHẤT (spec spec-pos-hop-nhat-thi-cong.md, Đại Vương chốt
// 2026-11-25) — một giao diện thay PosScreen + KdsScreen, dựng MỚI song song;
// 2 màn cũ vẫn sống cho tới khi chuyển route hẳn ở lát cuối.
// LÁT 1: khung + màn Đơn hàng (lưới ô đơn + panel chi tiết: khối tổng 2×2,
// hành động theo trạng thái, mục Chi tiết gập) + thanh gạt Sáng/Tối bằng
// biến màu. Tạo đơn = Lát 2 · Màn pha chế + giao hàng + tách/gộp = Lát 3.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DateInput from './DateInput';
import TimeInput, { valid24 } from './TimeInput';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { API } from '../utils/api';
import { useBranch } from '../contexts/BranchContext';
import { useAuth } from '../contexts/AuthContext';
import { CANCEL_REASON_OPTIONS, cancelReasonLabel } from '../utils/cancelReasons';
import { printBill, printLabels } from '../utils/print';
import ksunLogo from '../assets/daybreak-k-sun.png';
import { getStoredLogo } from '../utils/theme';

const fmt = (n) => Number(n || 0).toLocaleString('vi-VN') + 'đ';
const fmtTime = (v) => {
    if (!v) return '';
    const d = new Date(String(v).replace(' ', 'T'));
    return isNaN(d) ? '' : d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
};
const elapsedMin = (v) => {
    if (!v) return 0;
    const d = new Date(String(v).replace(' ', 'T'));
    return isNaN(d) ? 0 : Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
};
const elapsedText = (v) => {
    const m = elapsedMin(v);
    if (m < 60) return m + ' phút';
    return Math.floor(m / 60) + 'g ' + String(m % 60).padStart(2, '0') + 'p';
};
// Đồng hồ đã trôi kiểu demo (mm:ss, quá 1 giờ thì h:mm:ss) cho thẻ đơn
const elapsedClock = (v) => {
    if (!v) return '00:00';
    const d = new Date(String(v).replace(' ', 'T'));
    if (isNaN(d)) return '00:00';
    const sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const ss = sec % 60;
    const mm = String(m).padStart(2, '0'); const sss = String(ss).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + sss : mm + ':' + sss;
};
// Chuỗi tùy chọn từ options JSON của dòng món (định dạng PosScreen hiện hành)
const optionsText = (it) => {
    const parts = [];
    if (it.option?.name) parts.push(it.option.name);
    const o = it.options;
    if (Array.isArray(o)) o.forEach((x) => { if (x) parts.push(typeof x === 'object' ? (x.name || '') : String(x)); });
    else if (o && typeof o === 'object') Object.values(o).forEach((x) => { if (x) parts.push(String(x)); });
    return parts.filter(Boolean).join(' • ');
};

const MINIAPP_CHANNELS = ['zalo']; // PM chot 2026-11-30 20:15: chi 'zalo' — don nhap Excel cu (kenh 'online') la don lich su, khong vao rail Mini App
const STATUS_LABEL = { pending: 'Chờ', pending_payment: 'Chờ', processing: 'Đang pha chế', confirmed: 'Đang pha chế', ready: 'Sẵn sàng', completed: 'Hoàn thành', cancelled: 'Đã hủy', held: 'Đơn lưu' };
const PAY_LABEL = { pending: 'Chưa thanh toán', pending_payment: 'Chờ thanh toán', transfer_notified: 'Đã báo chuyển khoản', confirmed: 'Đã xác nhận TT', paid: 'Đã thanh toán', refunded: 'Đã hoàn tiền' };
// Nhãn + tông chip 3 trục theo demo đóng băng (2026-11-25)
const AX_ST = { pending: ['Chờ xác nhận', 'wait'], pending_payment: ['Chờ thanh toán', 'pay'], confirmed: ['Đã xác nhận', 'making'], processing: ['Đang pha chế', 'making'], ready: ['Sẵn sàng', 'making'], completed: ['Hoàn thành', 'done'], cancelled: ['Đã hủy', 'bad'], held: ['Đơn lưu', 'held'] };
const AX_PAY = { pending: ['Chưa thanh toán', 'held'], pending_payment: ['Chờ thanh toán', 'pay'], transfer_notified: ['Đã báo chuyển khoản', 'wait'], confirmed: ['Đã xác nhận TT', 'making'], paid: ['Đã thanh toán', 'making'], refunded: ['Đã hoàn tiền', 'bad'] };
const AX_DLV = { none: ['Chưa đặt giao', 'held'], pending: ['Chờ đặt giao', 'held'], searching: ['Đang tìm tài xế', 'wait'], assigned: ['Đã gán tài xế', 'pay'], driver_assigned: ['Đã gán tài xế', 'pay'], picking: ['Đang lấy hàng', 'wait'], manual: ['Quán tự giao', 'pay'], delivering: ['Đang giao', 'making'], arrived: ['Đã tới nơi', 'making'], delivered: ['Đã giao', 'done'], failed: ['Giao thất bại', 'bad'] };

const TYPE_LABEL = { dine_in: 'Ăn tại bàn', takeaway: 'Mang về', delivery: 'Giao hàng' };
const CHANNEL_LABEL = { pos: 'Tại quán (POS)', zalo: 'Zalo Mini App', grabfood: 'GrabFood', shopeefood: 'ShopeeFood', befood: 'BeFood', online: 'Online' };
const PAID_LIKE = ['paid', 'confirmed'];
const PAY_PENDING = ['pending', 'pending_payment', 'transfer_notified', 'confirmed'];

const statusBucket = (o) => {
    if (o.status === 'cancelled') return 'cancelled';
    if (o.status === 'held') return 'held';
    if (o.status === 'completed') return 'done';
    if (o.status === 'ready') return 'ready';
    if (o.status === 'processing' || o.status === 'confirmed') return 'making';
    return 'wait';
};

const CSS = `
.up{--bg:#14161C;--surface:#1E2129;--surface2:#262A35;--ink:#F2F3F5;--ink2:#A7ADB8;--ink3:#5B6B8C;--line:#333845;--navy:#546BB5;--navyhi:#A9BBF2;--accent:#F5A623;--accent-ink:#3A2A00;--ok:#3FB27F;--bad:#E5534B;--warn:#F5A623;--chip:#2B303C;background:var(--bg);color:var(--ink);height:100%;min-height:0;display:flex;flex-direction:column;font-family:Inter,system-ui,sans-serif}
.up[data-theme='light']{--bg:#F4F5F7;--surface:#FFFFFF;--surface2:#ECEEF2;--ink:#1D2433;--ink2:#5C6572;--ink3:#8A94A6;--line:#D8DCE3;--chip:#ECEEF2;--navy:#24305E;--navyhi:#33509E}
.up *{box-sizing:border-box}
.up-top{display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--surface);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:30;flex-wrap:wrap;flex:none}
.up-tab{min-height:44px;padding:0 16px;border-radius:2px;border:1px solid var(--line);background:transparent;color:var(--ink2);font-weight:700;font-size:13.5px;cursor:pointer}
.up-tab.on{background:var(--navy);color:#fff;border-color:var(--navy)}
.up-tab:disabled{opacity:.45;cursor:not-allowed}
.up-count{font-size:12.5px;color:var(--ink2)} .up-count b{color:var(--ink);font-size:14px}
.up-bell{position:relative;width:44px;height:44px;border-radius:2px;border:1px solid var(--line);background:transparent;font-size:18px;cursor:pointer;color:var(--ink)}
.up-badge{position:absolute;top:-6px;right:-6px;width:19px;height:19px;border-radius:50%;background:var(--bad);color:#fff;font-size:10.5px;font-weight:800;display:flex;align-items:center;justify-content:center}
.up-toggle{width:72px;height:44px;border-radius:2px;border:1px solid var(--line);background:var(--surface2);position:relative;cursor:pointer;flex:none}
.up-toggle .knob{position:absolute;top:6px;left:6px;width:30px;height:30px;border-radius:2px;background:var(--accent);color:var(--accent-ink);display:flex;align-items:center;justify-content:center;font-size:15px;transition:left .15s}
.up[data-theme='light'] .up-toggle .knob{left:34px}
.up-body{display:flex;gap:0;align-items:stretch;flex:1;min-height:0}
.up-rail{width:212px;flex:none;border-right:1px solid var(--line);padding:12px 10px;display:flex;flex-direction:column;gap:6px;background:var(--surface);overflow-y:auto;min-height:0}
.up-rail button{min-height:44px;border-radius:2px;border:1px solid transparent;background:transparent;color:var(--ink2);font-weight:600;font-size:13px;text-align:left;padding:0 12px;cursor:pointer}
.up-rail button.on{background:var(--chip);color:var(--ink);border-color:var(--line)}
.up-main{flex:1;min-width:0;min-height:0;overflow-y:auto;padding:12px}
.up-ptabs{display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap}
.up-ptab{min-height:40px;padding:0 14px;border-radius:2px;border:1px solid var(--line);background:var(--surface);color:var(--ink2);font-weight:600;font-size:13px;cursor:pointer}
.up-ptab.on{color:var(--ink);border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.up-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(272px,1fr));gap:12px}
.up-card{background:var(--surface);border:1px solid var(--line);border-radius:2px;padding:10px 12px;cursor:pointer;display:flex;flex-direction:column;gap:5px;min-height:158px;text-align:left;color:var(--ink);width:100%}
.up-card.sel{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.up-card .code{font-weight:800;font-size:14.5px}
.up-chips{display:flex;gap:4px;flex-wrap:wrap}
.up-chip{font-size:10.5px;font-weight:700;padding:2px 6px;border-radius:2px;background:var(--chip);color:var(--ink2);border:1px solid var(--line)}
.up-chip.st-wait{background:#4A3510;color:#FFC95C;border-color:#6B4E16}
.up[data-theme='light'] .up-chip.st-wait{background:#FDEBC8;color:#7A5200}
.up-chip.st-pay{background:#173A2A;color:#5FD3A0;border-color:#1F4D37}
.up[data-theme='light'] .up-chip.st-pay{background:#D9F2E4;color:#14532D}
.up-chip.st-bad{background:#4A1D1A;color:#FF9D94;border-color:#6B2A24}
.up-items2{font-size:12px;color:var(--ink2);line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:35px}
.up-total{margin-top:auto;font-weight:800;font-size:16px;font-variant-numeric:tabular-nums}
.up-alert{font-size:11.5px;color:#FFC95C;font-weight:700}
.up-panel{width:404px;flex:none;border-left:1px solid var(--line);background:var(--surface);padding:14px;overflow-y:auto;min-height:0}
.up-p-head .code{font-size:18px;font-weight:800}
.up-meta{font-size:12.5px;color:var(--ink2);line-height:1.7}
.up-meta b{color:var(--ink)}
.up-line{display:flex;gap:8px;padding:8px 0;border-bottom:1px dashed var(--line);font-size:13px}
.up-line .nm{flex:1;min-width:0}
.up-line .opt{color:var(--ink2);font-size:12px}
.up-line .amt{font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
.up-tot2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}
.up-tot2 .cell{height:64px;border:1px solid var(--line);border-radius:2px;background:var(--surface2);padding:8px 10px;display:flex;flex-direction:column;justify-content:center;gap:2px}
.up-tot2 .cell .t{font-size:11.5px;color:var(--ink2);font-weight:600}
.up-tot2 .cell .v{font-size:16.5px;font-weight:800;font-variant-numeric:tabular-nums}
.up-tot2 .cell.act{border-color:var(--navyhi);cursor:pointer;text-align:left;color:var(--ink);width:100%}
.up-tot2 .cell .sub{display:block;font-size:11px;color:var(--ink2);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.up-grand{display:flex;justify-content:space-between;align-items:center;border-top:2px solid var(--line);padding-top:10px;margin-bottom:12px}
.up-dettoggle{width:100%;display:flex;justify-content:space-between;align-items:center;background:transparent;border:0;border-top:1px dashed var(--line);padding:10px 2px;color:var(--ink2);font-size:13px;font-weight:600;cursor:pointer;margin-bottom:6px}
.up-detbox{border:1px solid var(--line);border-radius:2px;background:var(--surface2);padding:10px 12px;font-size:13px;color:var(--ink2);display:flex;flex-direction:column;gap:4px;margin-bottom:10px}
.up-grand .v{font-size:21px;font-weight:800;font-variant-numeric:tabular-nums}
.up-detail{border:1px solid var(--line);border-radius:2px;margin-bottom:12px}
.up-detail>button{width:100%;min-height:44px;background:transparent;border:none;color:var(--ink);font-weight:700;font-size:13px;text-align:left;padding:0 12px;cursor:pointer}
.up-detail .rows{padding:4px 12px 10px;font-size:12.5px;color:var(--ink2);line-height:1.75}
.up-detail .rows b{color:var(--ink)}
.up-actions{display:flex;flex-direction:column;gap:8px}.up-actions .up-arow .up-btn{flex:1 1 0;min-width:0;white-space:normal;min-height:48px}.up-actions .up-btn.primary,.up-actions .up-btn.pay{min-height:52px}.up-kcard .up-arow .up-btn{flex:1 1 0;min-width:0;white-space:normal;min-height:48px}.up-actions .up-arow{gap:8px}
.up-arow{display:flex;gap:8px;flex-wrap:wrap}
.up-btn{min-height:48px;padding:0 16px;border-radius:2px;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font-weight:700;font-size:13.5px;cursor:pointer;flex:1;white-space:nowrap}
.up-btn.primary{background:var(--navy);border-color:var(--navy);color:#fff}
.up-btn.accent{background:#F5A623;border-color:#F5A623;color:#3A2A00;font-weight:800;letter-spacing:.01em}
.up-btn.danger{background:transparent;border-color:var(--bad);color:#FF9D94}
.up[data-theme='light'] .up-btn.danger{color:#B3261E}
.up-btn.pay{background:var(--navy);border-color:var(--navy);color:#fff;font-weight:800;font-size:15px;min-height:52px}
.up-btn.pay:hover{background:#637BD0;border-color:#637BD0}
.up[data-theme='light'] .up-btn.pay:hover{background:#31498F;border-color:#31498F}
.up-btn:disabled{opacity:1;background:var(--surface2);border-color:var(--line);color:var(--ink3);cursor:not-allowed;font-weight:700}
.up-btn.save{background:transparent;border:2px solid var(--navyhi);color:var(--navyhi);font-weight:800;font-size:15px;min-height:52px}
.up-btn.pay:disabled{background:var(--navy);border-color:var(--navy);color:#fff;opacity:.38}
.up-btn.save:disabled{background:transparent;border-color:var(--line);color:var(--ink3);opacity:1}
.up-btn.sm{min-height:44px;flex:0 1 auto;padding:0 12px;font-size:12.5px}
.up-modal-bg{position:fixed;inset:0;background:rgba(8,10,14,.62);z-index:60;display:flex;align-items:center;justify-content:center;padding:16px}
.up-modal{position:relative;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:4px;max-width:440px;width:100%;padding:18px;max-height:88vh;overflow-y:auto}
.up-modal-x{position:absolute;top:8px;right:8px;width:40px;height:40px;display:flex;align-items:center;justify-content:center;background:transparent;border:none;border-radius:2px;color:var(--ink2);font-size:17px;cursor:pointer;z-index:2}
.up-modal h3{margin:0 0 10px;font-size:16px}
.up-modal .warn{background:#4A1D1A;border:1px solid #6B2A24;color:#FFD9D4;border-radius:2px;padding:10px 12px;font-size:12.5px;line-height:1.6;margin-bottom:12px}
.up[data-theme='light'] .up-modal .warn{background:#FDECEA;color:#7A1F16}
.up-sel,.up-inp{width:100%;min-height:44px;border:1px solid var(--line);border-radius:2px;background:var(--bg);color:var(--ink);padding:8px 10px;font-size:13.5px;margin-bottom:10px}
.up-lbl{font-size:12px;font-weight:700;color:var(--ink2);display:block;margin-bottom:4px}
.up-empty{padding:34px;text-align:center;color:var(--ink2);font-size:13.5px}
@media (max-width:900px){.up-body{flex-direction:column}.up-panel{width:100%;max-height:none;position:static;border-left:none;border-top:1px solid var(--line)}.up-rail{width:100%;flex-direction:row;flex-wrap:wrap;border-right:none;border-bottom:1px solid var(--line)}}

.up-menu{display:flex;gap:0;align-items:stretch;flex:1;min-height:0}
.up-cats{width:208px;flex:none;border-right:1px solid var(--line);padding:12px 10px;display:flex;flex-direction:column;gap:6px;background:var(--surface);overflow-y:auto;min-height:0}
.up-cats button{min-height:52px;border-radius:2px;border:1px solid transparent;background:transparent;color:var(--ink2);font-weight:700;font-size:14px;line-height:1.35;letter-spacing:.01em;text-align:left;padding:13px 14px;cursor:pointer;overflow-wrap:break-word;max-width:100%}
.up-cats button.on{background:var(--navy);color:#fff;border-color:var(--navy)}
.up-pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;align-items:stretch}
.up-prod{background:var(--surface);border:1px solid var(--line);border-radius:2px;padding:0;cursor:pointer;text-align:left;color:var(--ink);display:flex;flex-direction:column;overflow:hidden}
.up-prod .img{position:relative;aspect-ratio:4/3;background:var(--surface2);display:flex;align-items:center;justify-content:center;overflow:hidden}
.up-prod .img img.ph{width:100%;height:100%;object-fit:cover;display:block}
.up-prod .img img.lg{width:56px;height:56px;object-fit:contain;opacity:.85}
.up-prod .ptag{position:absolute;left:8px;top:8px;background:var(--navy);color:#fff;font-weight:800;font-size:12.5px;padding:3px 8px;border-radius:2px}
.up-prod .qtyb{position:absolute;right:8px;top:8px;background:#F5A623;color:#3A2A00;font-weight:800;font-size:12.5px;min-width:24px;height:24px;padding:0 6px;border-radius:2px;display:flex;align-items:center;justify-content:center}
.up-prod .otag{position:absolute;right:8px;bottom:8px;background:rgba(13,16,23,.82);color:#fff;font-size:11px;font-weight:600;padding:3px 7px;border-radius:2px}
.up-prod .nm2{font-weight:700;font-size:13.5px;line-height:1.35;padding:9px 10px 10px;min-height:44px;display:flex;align-items:flex-start}
.up-prod .nm{font-weight:700;font-size:13.5px;line-height:1.35}
.up-prod .pr{margin-top:auto;font-weight:800;color:var(--accent);font-variant-numeric:tabular-nums}
.up-cart{width:404px;flex:none;border-left:1px solid var(--line);background:var(--surface);display:flex;flex-direction:column;height:100%;max-height:100%;min-height:0}
.up-cart-head{padding:10px 12px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:8px;flex:none}.up-cart-head>.up-btn{width:100%;min-height:44px}.up-cart-head .up-chsel{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}.up-cart-head .up-chsel:disabled{opacity:.55;box-shadow:none}.up-cart-head>div{display:flex;gap:8px;height:48px}.up-cart-head>div .up-sel{flex:1;height:48px;min-height:48px}.up-cart-head>div .up-btn{flex:1;height:48px;min-height:48px}
.up-cart-items{flex:1;overflow-y:auto;padding:4px 12px;min-height:0}
.up-cline{padding:9px 0;border-bottom:1px dashed var(--line);font-size:13px}
.up-cline .r1{display:flex;justify-content:space-between;gap:8px;font-weight:600}
.up-cline .opt{color:var(--ink2);font-size:12px;line-height:1.5}
.up-step{display:inline-flex;gap:6px;align-items:center}
.up-step button{width:44px;height:44px;border-radius:2px;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font-size:17px;font-weight:800;cursor:pointer}
.up-cart-foot{padding:10px 12px;border-top:1px solid var(--line);flex:none}
.up-tables{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:10px}
.up-table{background:var(--surface);border:1px solid var(--line);border-radius:2px;padding:12px;min-height:104px;text-align:left;color:var(--ink);cursor:pointer;display:flex;flex-direction:column;gap:4px}
.up-table.occ{border-color:var(--warn)}
.up-table .nm{font-weight:800;font-size:15px}
.up-drawer{position:fixed;top:0;right:0;bottom:0;width:360px;max-width:92vw;background:var(--surface);border-left:1px solid var(--line);z-index:55;padding:14px;overflow-y:auto;color:var(--ink)}
.up-held{border:1px solid var(--line);border-radius:2px;padding:10px 12px;margin-bottom:8px;font-size:13px}
.up-sel{flex:1;min-height:48px;border:1px solid var(--line);border-radius:2px;background:var(--surface2);color:var(--ink);padding:8px 10px;font-size:14px;font-weight:600}
.up-search{width:100%;min-height:44px;border:1px solid var(--line);border-radius:2px;background:var(--bg);color:var(--ink);padding:8px 10px;font-size:13.5px;margin-bottom:10px}
.up-optrow{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.up-opt{min-height:44px;padding:0 14px;border-radius:2px;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font-weight:600;font-size:13px;cursor:pointer}
.up-opt.on{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent);color:var(--ink)}

.up-modal.up-itempop{--ip-card:var(--surface2);--ip-input:var(--surface2);--ip-selbg:#2A3654;max-width:860px;width:min(860px,94vw);max-height:92vh;padding:0;display:flex;flex-direction:column;overflow:hidden;border-radius:2px}
.up[data-theme='light'] .up-modal.up-itempop{--ip-input:var(--surface);--ip-selbg:#E9EDF8}
.up-ip-head{flex:none;position:relative;display:flex;align-items:center;justify-content:center;min-height:60px;padding:10px 60px 10px 20px;border-bottom:1px solid var(--line)}
.up-ip-title{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;justify-content:center;text-align:center}
.up-ip-name{font-size:17px;font-weight:700}
.up-ip-headprice{font-size:16px;font-weight:500;color:var(--ink2);font-variant-numeric:tabular-nums}
.up-ip-x{position:absolute;right:10px;top:50%;transform:translateY(-50%);width:44px;height:44px;display:flex;align-items:center;justify-content:center;background:transparent;border:1px solid transparent;border-radius:2px;color:var(--ink);font-size:20px;cursor:pointer}
.up-ip-x:hover{background:var(--ip-card);border-color:var(--line)}
.up-ip-body{overflow-y:auto;overflow-x:hidden;padding:18px 22px 22px;scrollbar-width:thin}
.up-ip-foot{flex:none;padding:14px 22px 18px;border-top:1px solid var(--line);background:var(--surface)}
.up-ip-add{width:100%;height:56px;background:var(--navy);color:#fff;border:0;border-radius:2px;font-size:15px;font-weight:700;letter-spacing:.02em;cursor:pointer;font-variant-numeric:tabular-nums}
.up-ip-sec{margin-bottom:22px}.up-ip-sec:last-child{margin-bottom:4px}
.up-ip-seclbl{font-size:13px;font-weight:700;margin:0 0 10px}
.up-ip-minilbl{font-size:12px;font-weight:500;color:var(--ink2);margin:0 0 6px}
.up-ip-grplbl{font-size:14px;font-weight:700;margin:0 0 12px}
.up-ip-fldlbl{font-size:13px;font-weight:600;display:block;margin:0 0 8px}
.up-ip-card{position:relative;overflow:hidden;background:var(--ip-card);border:1px solid var(--line);border-radius:2px;color:var(--ink);display:flex;align-items:center;justify-content:center;text-align:center}
button.up-ip-card{width:100%;padding:0;cursor:pointer;font-family:inherit}
.up-ip-card.sel{border:2px solid var(--navy);background:var(--ip-selbg)}
.up-ip-corner{position:absolute;top:0;left:0;width:30px;height:30px}
.up-ip-corner::before{content:"";position:absolute;inset:0;background:var(--navy);clip-path:polygon(0 0,100% 0,0 100%)}
.up-ip-corner>span{position:absolute;top:2px;left:5px;color:#fff;font-size:12px;font-weight:800;line-height:1}
.up-ip-pricecard{width:300px;max-width:100%;height:92px}
.up-ip-priceval{font-size:18px;font-weight:700;font-variant-numeric:tabular-nums}
.up-ip-priceinput{width:300px;max-width:100%;height:92px;border:2px solid var(--navy);border-radius:2px;background:var(--ip-input);color:var(--ink);font-size:18px;font-weight:700;text-align:center;outline:none;font-variant-numeric:tabular-nums;font-family:inherit}
.up-ip-tworow{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.up-ip-step{display:flex;width:184px;max-width:100%;height:56px;border:1px solid var(--line);border-radius:2px;overflow:hidden;background:var(--ip-input)}
.up-ip-step button{width:60px;flex:none;height:56px;border:0;background:var(--ip-card);color:var(--ink);font-size:22px;font-weight:600;cursor:pointer;line-height:1;font-family:inherit}
.up-ip-step button:disabled{opacity:.32;cursor:default}
.up-ip-qtyval{width:64px;flex:none;display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:700;border-left:1px solid var(--line);border-right:1px solid var(--line);font-variant-numeric:tabular-nums}
.up-ip-note{width:100%;height:56px;border:1px solid var(--line);border-radius:2px;background:var(--ip-input);color:var(--ink);padding:0 14px;font-size:14.5px;outline:none;font-family:inherit}
.up-ip-note:focus{border-color:var(--navy)}
.up-ip-disc{display:flex;height:56px;border:1px solid var(--line);border-radius:2px;overflow:hidden;background:var(--ip-input)}
.up-ip-disctog{display:flex;flex:none}
.up-ip-disctog button{width:56px;height:56px;border:0;border-right:1px solid var(--line);background:var(--ip-card);color:var(--ink2);font-size:15px;font-weight:700;cursor:pointer;font-family:inherit}
.up-ip-disctog button.on{background:var(--navy);color:#fff}
.up-ip-discinp{flex:1;min-width:0;height:56px;border:0;background:transparent;color:var(--ink);text-align:right;font-size:16px;font-weight:600;padding:0 8px 0 14px;outline:none;font-variant-numeric:tabular-nums;font-family:inherit}
.up-ip-discunit{flex:none;align-self:center;padding-right:14px;font-size:14px;font-weight:600;color:var(--ink2);min-width:22px}
.up-ip-grid2{display:grid;grid-template-columns:repeat(2,1fr);gap:14px 16px}
.up-ip-grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:14px 12px}
.up-ip-opt{min-width:0}
.up-ip-optname{font-size:13.5px;font-weight:500;line-height:1.35;margin-bottom:7px;min-height:37px}
.up-ip-grid4 .up-ip-optname{font-size:13px}
.up-ip-optcard{height:84px}
.up-ip-grid4 .up-ip-optcard{height:76px}
.up-ip-optprice{font-size:15.5px;font-weight:600;padding:0 8px;font-variant-numeric:tabular-nums}
.up-ip-grid4 .up-ip-optprice{font-size:14.5px}
@media (max-width:700px){.up-ip-body{padding:16px 14px 20px}.up-ip-foot{padding:12px 14px 14px}.up-ip-tworow{grid-template-columns:1fr;gap:16px}.up-ip-grid4{grid-template-columns:repeat(2,1fr)}.up-ip-optname{min-height:0}.up-ip-pricecard,.up-ip-priceinput{width:100%}}

.up-kitchen{display:grid;grid-template-columns:1fr 1fr;gap:0;align-items:stretch;flex:1;min-height:0;overflow:hidden}
.up-kcol{padding:12px;border-right:1px solid var(--line);overflow-y:auto;min-height:0;height:100%}
.up-kcol:last-child{border-right:none}
.up-kcol h3{margin:0 0 10px;font-size:15px}
.up-kcard{background:var(--surface);border:1px solid var(--line);border-radius:2px;padding:10px 12px;margin-bottom:10px}
.up-kcard .code{font-weight:800;font-size:15.5px}
.up-kitem{display:flex;gap:8px;align-items:flex-start;font-size:13.5px;padding:3px 0}
.up-kitem input{width:20px;height:20px;margin-top:1px;flex:none}
.up-kitem .opt{color:var(--ink2);font-size:12.5px}
.up-warnote{background:#8A6D1F;color:#FFF3C4;border-radius:2px;padding:3px 8px;font-size:12.5px;font-weight:600;display:inline-block;margin-top:2px}
.up-late{color:#FFC95C;font-weight:800}
.up-deliv{border:1px solid var(--line);border-radius:2px;padding:10px 12px;margin-bottom:12px}
.up-deliv h4{margin:0 0 8px;font-size:13.5px}
.up-steps{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px}
.up-stepdot{font-size:11px;font-weight:700;padding:3px 7px;border-radius:2px;background:var(--chip);color:var(--ink2);border:1px solid var(--line)}
.up-stepdot.done{background:#173A2A;color:#5FD3A0;border-color:#1F4D37}
.up-stepdot.cur{background:#4A3510;color:#FFC95C;border-color:#6B4E16}
.up{scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.up ::-webkit-scrollbar{width:8px;height:8px}
.up ::-webkit-scrollbar-track{background:transparent}
.up ::-webkit-scrollbar-thumb{background:var(--line);border-radius:2px}
.up ::-webkit-scrollbar-thumb:hover{background:var(--ink3)}
.up-rail,.up-grid-wrap,.up-panel,.up-cart-items,.up-cats,.up-main,.up-kcol,.up-sheet .up-panel{scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.up-top{height:58px;padding:0 14px;gap:10px;flex-wrap:nowrap}
.up-iconbtn{width:44px;height:44px;flex:none;border:0;background:transparent;color:var(--ink);font-size:19px;border-radius:2px;position:relative;cursor:pointer;display:flex;align-items:center;justify-content:center}
.up-iconbtn.on{background:var(--navy);color:#fff}
.up-iconbtn.on:hover{background:var(--navy)}
.up-iconbtn:hover{background:var(--surface2)}
.up-brandlogo{width:30px;height:30px;object-fit:contain;flex:none}
.up-toptab{border:0;background:transparent;padding:10px 18px;font-size:15px;font-weight:600;color:var(--ink2);border-radius:2px;min-height:48px;cursor:pointer;flex:none}
.up-toptab.on{background:var(--navy);color:#fff}
.up-topright{margin-left:auto;display:flex;align-items:center;gap:10px;flex:none}
.up-chipstat{font-size:13px;font-weight:600;padding:9px 13px;border-radius:2px;background:var(--surface2);color:var(--ink2);border:1px solid var(--line);white-space:nowrap}
.up-chipstat b{color:var(--ink)}
.up-chipstat.warn b{color:var(--accent)}
.up-badge{position:absolute;top:1px;right:1px;background:#D64541;color:#fff;font-size:11px;font-weight:700;min-width:19px;height:19px;border-radius:50%;display:flex;align-items:center;justify-content:center;padding:0 4px;line-height:1}
.up-belldrop{position:absolute;right:0;top:52px;width:340px;background:var(--surface);border:1px solid var(--line);border-radius:2px;box-shadow:0 14px 34px rgba(0,0,0,.35);z-index:50;text-align:left}
.up-belldrop .bh{display:block;padding:12px 14px;font-weight:700;border-bottom:1px solid var(--line);font-size:13.5px}
.up-belldrop .bi{display:block;width:100%;text-align:left;background:transparent;border:0;border-bottom:1px solid var(--line);color:var(--ink);padding:10px 14px;cursor:pointer;font-size:13px}
.up-belldrop .bi .t{color:var(--ink2);font-size:12px;margin-top:2px}
.up-themesw{position:relative;width:78px;height:44px;background:transparent;border:0;padding:0;flex:none;cursor:pointer}
.up-themesw .ts-track{position:absolute;left:3px;top:4px;width:72px;height:36px;background:var(--surface2);border:1px solid var(--line);border-radius:2px;display:flex;align-items:center;justify-content:space-between;padding:0 9px;font-size:14px;color:var(--ink2);box-sizing:border-box}
.up-themesw .ts-knob{position:absolute;top:7px;left:42px;width:30px;height:30px;background:var(--navy);border-radius:2px;display:flex;align-items:center;justify-content:center;font-size:15px;transition:left .18s ease;z-index:1}
.up-themesw.light .ts-knob{left:6px}
.up-fab{position:fixed;right:22px;bottom:22px;width:62px;height:62px;border-radius:50%;border:0;background:var(--accent);color:#3A2A00;font-size:30px;font-weight:800;box-shadow:0 8px 22px rgba(0,0,0,.5);z-index:25;cursor:pointer;line-height:1}
.up-rail button{display:flex;justify-content:space-between;align-items:center}
.up-rail .cnt{background:var(--surface2);color:var(--ink2);font-size:12px;font-weight:700;padding:2px 8px;border-radius:2px}
.up-rail button.on .cnt{background:rgba(255,255,255,.22);color:#fff}
.up-card{border-top:4px solid var(--ink3);padding:12px 14px;gap:0;min-height:0}
.up-card.top-pending{border-top-color:var(--accent)}
.up-card.top-pay{border-top-color:#5B7BC0}
.up-card.top-confirmed{border-top-color:var(--ok)}
.up-card.top-held{border-top-color:#8B96B0}
.up-card.top-done{border-top-color:#3A4560}
.up-card .r1{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.up-card .meta{color:var(--ink2);font-size:12.5px;margin-top:8px;line-height:1.5}
.up-card .meta b{color:var(--ink);font-weight:600}
.up-card .items{color:var(--ink2);font-size:12.5px;margin-top:5px;line-height:1.45;min-height:37px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.up-card .warnline{color:#B45309;background:rgba(245,166,35,.14);border:1px solid rgba(245,166,35,.45);border-radius:2px;font-size:12px;font-weight:600;padding:6px 8px;margin-top:8px}
.up-card .axes{display:flex;gap:6px;flex-wrap:wrap;margin-top:9px;margin-bottom:10px}
.up-card .r3{display:flex;justify-content:space-between;align-items:center;margin-top:auto;border-top:1px dashed var(--line);padding-top:8px;width:100%}
.up-card .r3 .hint{font-size:12px;color:var(--ink3)}
.up-card .r3 .total{font-size:16px}
.up-chip.ax-wait{background:rgba(245,166,35,.16);color:#B45309;border-color:rgba(245,166,35,.5)}
.up-chip.ax-pay{background:rgba(91,123,192,.16);color:#5B7BC0;border-color:rgba(91,123,192,.5)}
.up-chip.ax-making{background:rgba(34,160,90,.14);color:var(--ok);border-color:rgba(34,160,90,.45)}
.up-chip.ax-done{background:var(--surface2);color:var(--ink2)}
.up-chip.ax-bad{background:rgba(214,69,65,.12);color:#D64541;border-color:rgba(214,69,65,.4)}
.up-chip.ax-held{background:var(--surface2);color:var(--ink2)}
.up-chip.chan-zalo{background:rgba(0,104,255,.16);color:#5B9BFF;border-color:rgba(0,104,255,.45)}
.up-chip.chan-grab{background:rgba(0,177,79,.14);color:#2ECC71;border-color:rgba(0,177,79,.45)}
.up-chip.chan-shopee{background:rgba(238,77,45,.14);color:#FF7A59;border-color:rgba(238,77,45,.45)}
.up-chip.chan-be{background:rgba(255,193,7,.14);color:#E3A008;border-color:rgba(255,193,7,.45)}
.up-axisrow{display:flex;align-items:center;gap:8px;padding:5px 0;font-size:13px}
.up-axisrow .an{width:86px;flex:none;color:var(--ink2);font-weight:600}
.up-backbtn{display:flex;align-items:center;gap:6px;width:100%;border:1px solid var(--line);background:var(--surface2);color:var(--ink);padding:12px;font-size:14px;font-weight:700;border-radius:2px;min-height:48px;cursor:pointer;margin-bottom:8px}
.up-panel{position:static;max-height:none}
.up-sheet-bd{position:fixed;inset:0;background:rgba(5,8,14,.5);z-index:55}
.up-sheet{position:fixed;top:0;right:0;height:100dvh;width:420px;max-width:94vw;z-index:56;background:var(--surface);border-left:1px solid var(--line);box-shadow:-16px 0 40px rgba(0,0,0,.45);display:flex;flex-direction:column;animation:up-slidein .22s ease}
@keyframes up-slidein{from{transform:translateX(60px);opacity:.4}to{transform:none;opacity:1}}
.up-sheet .up-panel{width:auto;flex:1;border-left:none;height:auto;min-height:0}
.up-sheet-x{position:absolute;top:10px;right:10px;width:40px;height:40px;border-radius:50%;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font-size:15px;cursor:pointer;z-index:2;display:flex;align-items:center;justify-content:center}
.up-shiftchip{display:inline-flex;align-items:center;gap:7px;min-height:40px;padding:0 12px;border-radius:2px;border:1px solid var(--line);background:var(--chip);color:var(--ink);font-size:12.5px;font-weight:700;white-space:nowrap}
.up-shiftchip.closed{background:#4A1D1A;border-color:#6B2A24;color:#FF9D94}
.up[data-theme='light'] .up-shiftchip.closed{background:#FDECEA;color:#7A1F16}
.up-shiftchip .dot{width:9px;height:9px;border-radius:50%;background:var(--ok);flex:none}
.up-shiftchip.closed .dot{background:var(--bad)}
.up-shiftbtn{min-height:40px;padding:0 12px;border-radius:2px;border:1px solid var(--line);background:var(--surface2);color:var(--ink);font-weight:700;font-size:12.5px;cursor:pointer;white-space:nowrap}
.up-shiftbtn.primary{background:var(--navy);border-color:var(--navy);color:#fff}
.up-stalebar{background:#4A1D1A;color:#FFD9D4;font-size:13px;font-weight:700;padding:9px 14px;border-bottom:1px solid #6B2A24}
.up[data-theme='light'] .up-stalebar{background:#FDECEA;color:#7A1F16}
.up-sumtbl{width:100%;border-collapse:collapse;font-size:13px;margin:6px 0 12px}
.up-sumtbl th{text-align:left;color:var(--ink2);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--line);font-size:12px}
.up-sumtbl td{padding:6px 8px;border-bottom:1px dashed var(--line);font-variant-numeric:tabular-nums}
.up-sumtbl .r{text-align:right;white-space:nowrap}
.up-sumtbl tr.tot td{font-weight:800;border-bottom:1px solid var(--line)}
.up-sumh{font-size:13px;font-weight:800;margin:14px 0 2px;color:var(--ink)}
.up-kv{display:flex;justify-content:space-between;gap:10px;padding:5px 0;font-size:13.5px;border-bottom:1px dashed var(--line)}
.up-kv .k{color:var(--ink2)} .up-kv .v{font-weight:700;font-variant-numeric:tabular-nums}
.up-diff-pos{color:var(--ok)} .up-diff-neg{color:var(--bad)}
.up-modal.wide{max-width:560px}
`;

export default function UnifiedPos({ initialScreen }) {
    const { branchId, setBranchId, setPosCartBranchId } = useBranch();
    const navigate = useNavigate();
    const { can, user } = useAuth();
    const [branches, setBranches] = useState([]);
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [typeFilter, setTypeFilter] = useState('all');
    const [payTab, setPayTab] = useState('all');
    const [selectedId, setSelectedId] = useState(null);
    const [detailOpen, setDetailOpen] = useState(false);
    const [bellOpen, setBellOpen] = useState(false);
    const [sheetOpen, setSheetOpen] = useState(false);
    const [cartDetailOpen, setCartDetailOpen] = useState(false);
    const [discOpen, setDiscOpen] = useState(false); // panel xử lý đơn dạng SHEET TRƯỢT như demo (ngài phán 2026-11-25 21:37)
    const [modal, setModal] = useState(null); // {kind:'cancel'|'reject'|'refund'|'undo'|'confirmPay'}
    const [reasonCode, setReasonCode] = useState('');
    const [reasonText, setReasonText] = useState('');
    const [busy, setBusy] = useState(false);
    const [, setTick] = useState(0);
    const [theme, setTheme] = useState(() => localStorage.getItem('upos_theme') || 'dark');
    const [screen, setScreen] = useState(initialScreen || 'orders');
    // ===== Lát 2: Tạo đơn =====
    const [menuCats, setMenuCats] = useState([]);
    const [products, setProducts] = useState([]);
    const [activeCat, setActiveCat] = useState('all');
    const [prodSearch, setProdSearch] = useState('');
    const [cart, setCart] = useState([]);
    // Spec giỏ POS gắn CN ca (Đại Vương chốt 2026-12-19): giỏ dở thuộc
    // CN của ca đang mở lúc món đầu tiên vào giỏ; giỏ trống thì gỡ gắn.
    const [cartBranchId, setCartBranchId] = useState(null);
    const [cartShiftId, setCartShiftId] = useState(null);
    const [orderType, setOrderType] = useState('takeaway');
    // Spec delta chọn kênh POS (2026-12-08): kênh bán của đơn đang xử lý.
    // 'pos' = Tại quán; mã khác = mã bảng giá. lockedChannel: đơn có sẵn từ
    // kênh khác (zalo) — hiện kênh gốc và khóa, không ghi đè khi thanh toán.
    const [orderChannel, setOrderChannel] = useState('pos');
    const [lockedChannel, setLockedChannel] = useState(null);
    const [chNote, setChNote] = useState('');
    const chNoteTimer = useRef(null);
    const [tables, setTables] = useState([]);
    const [selectedTableId, setSelectedTableId] = useState('');
    const [memberCustomer, setMemberCustomer] = useState(null);
    const [customerName, setCustomerName] = useState('Khách lẻ');
    const [custOpen, setCustOpen] = useState(false);
    const [custQuery, setCustQuery] = useState('');
    const [custResults, setCustResults] = useState([]);
    const [quickAdd, setQuickAdd] = useState({ name: '', phone: '', verbal_consent: false }); // Đợt 3 NĐ13 Đ-2
    const [eligiblePromos, setEligiblePromos] = useState([]);
    const [selectedPromoId, setSelectedPromoId] = useState(null);
    const [voucherInput, setVoucherInput] = useState('');
    const [appliedVoucher, setAppliedVoucher] = useState(null);
    const [discType, setDiscType] = useState('none');
    const [discValue, setDiscValue] = useState('');
    const [promoOpen, setPromoOpen] = useState(false);
    const [brandLogo, setBrandLogo] = useState(() => getStoredLogo());
    const [logoBroken, setLogoBroken] = useState(false);
    useEffect(() => { const onLogo = (e) => { setBrandLogo(e.detail ?? getStoredLogo()); setLogoBroken(false); }; window.addEventListener('brand-logo-changed', onLogo); return () => window.removeEventListener('brand-logo-changed', onLogo); }, []);
    const [surOpen, setSurOpen] = useState(false);
    const [surInput, setSurInput] = useState('');
    const [feeBusy, setFeeBusy] = useState(false);
    const [feeInfo, setFeeInfo] = useState(null); // {km, fee} phí giao tự tính gần nhất
    const [addr, setAddr] = useState({ province: '', ward: '', street: '', phone: '', note: '' });
    const [provinces, setProvinces] = useState([]);
    const [wards, setWards] = useState([]);
    const [schedMode, setSchedMode] = useState('now');
    const [schedTime, setSchedTime] = useState('');
    const [ctxOpen, setCtxOpen] = useState(false);
    const [payMethods, setPayMethods] = useState([]);
    const [paymentMethod, setPaymentMethod] = useState('cash');
    const [receivedCash, setReceivedCash] = useState('');
    const [payOpen, setPayOpen] = useState(false);
    // Vá đóng popup (2026-12-08): phím Esc đóng hộp thoại đang mở trên cùng —
    // cùng nghĩa với nút Đóng/Hủy sẵn có của từng hộp; riêng popup ngữ cảnh
    // (bàn/địa chỉ/giờ hẹn) thì Esc = hủy thay đổi chưa ÁP DỤNG.
    useEffect(() => {
        const onKey = (e) => {
            if (e.key !== 'Escape') return;
            if (itemPop) setItemPop(null);
            else if (ctxOpen) closeCtxCancel();
            else if (custOpen) setCustOpen(false);
            else if (promoOpen) setPromoOpen(false);
            else if (discOpen) setDiscOpen(false);
            else if (surOpen) setSurOpen(false);
            else if (payOpen) setPayOpen(false);
            else if (heldCancel) setHeldCancel(null);
            else if (splitOpen) setSplitOpen(false);
            else if (mergeOpen) setMergeOpen(false);
            else if (quotePop) setQuotePop(null);
            else if (failPop) setFailPop(null);
            else if (shiftModal) { setShiftModal(null); setShiftInvite(false); pendingActionRef.current = null; }
            else if (modal) setModal(null);
            else if (lastDone) setLastDone(null);
            else if (sheetOpen) setSheetOpen(false);
            else if (heldOpen) setHeldOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });
    const [processing, setProcessing] = useState(false);
    const [lastDone, setLastDone] = useState(null);
    const [heldOrders, setHeldOrders] = useState([]);
    const [heldOpen, setHeldOpen] = useState(false);
    const [heldChecked, setHeldChecked] = useState({});
    const [resuming, setResuming] = useState(null);
    const [itemPop, setItemPop] = useState(null);

    const selectedBranch = branchId !== '0' ? Number(branchId) : (branches[0]?.id || null);

    useEffect(() => {
        axios.get(API + '/branches').then((r) => setBranches(r.data?.data || [])).catch(() => {});
    }, []);
    useEffect(() => {
        const t = setInterval(() => setTick((x) => x + 1), 30000);
        return () => clearInterval(t);
    }, []);
    useEffect(() => { localStorage.setItem('upos_theme', theme); }, [theme]);

    const load = useCallback(async () => {
        if (!selectedBranch) return;
        try {
            const res = await axios.get(API + '/orders', { params: { branch_id: selectedBranch, per_page: 100, tab: 'all' } });
            const page = res.data?.data;
            const list = Array.isArray(page) ? page : (page?.data || []);
            // Màn vận hành: đơn hôm nay + đơn chưa kết thúc của các ngày trước
            const today = new Date().toDateString();
            setOrders(list.filter((o) => o.source !== 'sapo' && o.status !== 'completed' && (new Date(String(o.created_at).replace(' ', 'T')).toDateString() === today || !['completed', 'cancelled'].includes(o.status))));
        } catch { /* giữ dữ kiện cũ khi lỗi mạng */ }
        setLoading(false);
    }, [selectedBranch]);

    useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);

    // ===== Spec ca két POS hợp nhất (2026-12-08): ca két của chi nhánh =====
    // shift: undefined = chưa tra · null = chưa mở ca · object = đang mở.
    const [shift, setShift] = useState(undefined);
    const [shiftSummary, setShiftSummary] = useState(null);
    const [staleWarning, setStaleWarning] = useState(null);
    const [shiftModal, setShiftModal] = useState(null); // 'open' | 'expense' | 'close' | 'closed'
    const [shiftInvite, setShiftInvite] = useState(false); // modal mở ca đang là "lời mời" giữa thao tác dở
    const [openCash, setOpenCash] = useState('500000');
    const [expForm, setExpForm] = useState({ amount: '', reason: '' });
    const [closeForm, setCloseForm] = useState({ actual: '', note: '' });
    const [closedSummary, setClosedSummary] = useState(null);
    const [shiftBusy, setShiftBusy] = useState(false);
    const pendingActionRef = useRef(null); // thao tác bị cổng ca chặn, chạy tiếp ngay sau khi mở ca

    const shiftOpenRef = useRef(false); // bản gương đồng bộ cho cổng logic (state React về trễ 1 nhịp so với thao tác đang dở)
    const loadShift = useCallback(async () => {
        if (!selectedBranch) return;
        try {
            const res = await axios.get(API + '/shifts/current', { params: { branch_id: selectedBranch } });
            if (res.data?.is_open) {
                shiftOpenRef.current = true;
                setShift(res.data.data);
                setShiftSummary(res.data.summary || null);
                setStaleWarning(res.data.stale_warning || null);
            } else {
                shiftOpenRef.current = false;
                setShift(null);
                setShiftSummary(null);
                setStaleWarning(null);
            }
        } catch { /* giữ trạng thái ca cũ khi lỗi mạng */ }
    }, [selectedBranch]);
    useEffect(() => { loadShift(); const t = setInterval(loadShift, 30000); return () => clearInterval(t); }, [loadShift]);

    // Spec giỏ POS gắn CN ca (2026-12-19): món đầu tiên vào giỏ thì giỏ
    // gắn cố định CN hiện tại (CN của ca đang mở) + ca đó; giỏ trống
    // (lưu đơn/xóa giỏ/thanh toán xong) thì gỡ gắn. Đăng ký CN giỏ lên
    // BranchContext để ngăn kéo ☰ chặn đổi CN; rời POS thì gỡ đăng ký.
    useEffect(() => {
        if (cart.length && cartBranchId == null && selectedBranch) {
            setCartBranchId(selectedBranch);
            setCartShiftId(shift?.id || null);
        }
        if (!cart.length && cartBranchId != null) {
            setCartBranchId(null);
            setCartShiftId(null);
        }
        // Soạn giỏ trước khi mở ca: ca mở sau ở đúng CN giỏ thì gắn ca đó.
        if (cart.length && cartBranchId != null && cartShiftId == null && shift?.id && selectedBranch === cartBranchId) {
            setCartShiftId(shift.id);
        }
    }, [cart.length, cartBranchId, cartShiftId, selectedBranch, shift]);
    useEffect(() => {
        setPosCartBranchId(cart.length ? cartBranchId : null);
    }, [cart.length, cartBranchId, setPosCartBranchId]);
    useEffect(() => () => setPosCartBranchId(null), [setPosCartBranchId]);
    // Đổi CN từ tab khác (storage đồng bộ BranchContext) khi giỏ còn món:
    // kéo CN về đúng CN của giỏ, giỏ nguyên vẹn — cùng luật chặn đổi CN.
    useEffect(() => {
        if (cart.length && cartBranchId != null && selectedBranch && selectedBranch !== cartBranchId) {
            const cartBranchName = branches.find((b) => b.id === cartBranchId)?.name || 'Chi nhánh ' + cartBranchId;
            alert('Giỏ đang có món của ' + cartBranchName + '. Hãy lưu đơn hoặc xóa giỏ trước khi đổi chi nhánh.');
            setBranchId(cartBranchId);
        }
    }, [selectedBranch, cart.length, cartBranchId, branches, setBranchId]);

    const shiftOpen = !!shift;
    // Cổng phía trải nghiệm (mục 2.4): thao tác bị chặn -> mở lời mời mở
    // ca, mở ca xong chạy tiếp đúng thao tác đang dở. API cũng chặn độc
    // lập (mã shift_not_open) — doAction/doCheckout bắt mã đó về cùng
    // một lời mời này.
    const requireShift = (action) => {
        if (shiftOpenRef.current) { action(); return; }
        pendingActionRef.current = action;
        setShiftInvite(true);
        setOpenCash('500000');
        setShiftModal('open');
    };
    const onShiftNotOpenError = (e, retry) => {
        if (e?.response?.data?.code === 'shift_not_open') {
            pendingActionRef.current = retry;
            setShiftInvite(true);
            setOpenCash('500000');
            setShiftModal('open');
            return true;
        }
        return false;
    };
    const cashierName = user?.full_name || user?.name || user?.username || 'Thu ngân';
    const doOpenShift = async () => {
        const amt = Number(openCash);
        if (isNaN(amt) || amt < 0) return alert('Tiền đầu ca chưa hợp lệ.');
        setShiftBusy(true);
        try {
            const res = await axios.post(API + '/shifts/open', { cashier_name: cashierName, opening_cash: amt, branch_id: selectedBranch });
            if (!res.data?.success) { alert(res.data?.message || 'Mở ca thất bại.'); return; }
            setShiftModal(null);
            await loadShift();
            const pending = pendingActionRef.current;
            pendingActionRef.current = null;
            setShiftInvite(false);
            if (pending) pending();
        } catch (e) { alert(e.response?.data?.message || 'Mở ca thất bại.'); }
        finally { setShiftBusy(false); }
    };
    const doExpense = async () => {
        const amt = Number(expForm.amount);
        if (!shift) return;
        if (isNaN(amt) || amt < 1000) return alert('Số tiền chi tối thiểu 1.000đ.');
        if (!expForm.reason.trim()) return alert('Nhập lý do chi.');
        setShiftBusy(true);
        try {
            const res = await axios.post(`${API}/shifts/${shift.id}/expense`, { amount: amt, reason: expForm.reason.trim() });
            if (!res.data?.success) { alert(res.data?.message || 'Ghi phiếu chi thất bại.'); return; }
            setExpForm({ amount: '', reason: '' });
            await loadShift();
        } catch (e) { alert(e.response?.data?.message || 'Ghi phiếu chi thất bại.'); }
        finally { setShiftBusy(false); }
    };
    const doCloseShift = async () => {
        // Spec giỏ POS gắn CN ca (2026-12-19): giỏ còn món thì chặn kết ca.
        if (cart.length) return alert('Giỏ đang có món chưa xử lý. Hãy lưu đơn hoặc xóa giỏ trước khi kết ca.');
        const actual = Number(closeForm.actual);
        if (!shift) return;
        if (closeForm.actual === '' || isNaN(actual) || actual < 0) return alert('Nhập tiền mặt thực tế trong két.');
        setShiftBusy(true);
        try {
            const res = await axios.post(`${API}/shifts/${shift.id}/close`, { closing_cash_actual: actual, note: closeForm.note.trim() || null });
            if (!res.data?.success) { alert(res.data?.message || 'Kết ca thất bại.'); return; }
            setClosedSummary(res.data.summary || null);
            shiftOpenRef.current = false;
            setShift(null);
            setShiftSummary(null);
            setStaleWarning(null);
            setShiftModal('closed');
            load();
        } catch (e) { alert(e.response?.data?.message || 'Kết ca thất bại.'); }
        finally { setShiftBusy(false); }
    };
    const openCloseModal = async () => {
        // Spec giỏ POS gắn CN ca (2026-12-19): giỏ còn món thì chặn kết ca.
        if (cart.length) return alert('Giỏ đang có món chưa xử lý. Hãy lưu đơn hoặc xóa giỏ trước khi kết ca.');
        await loadShift();
        setCloseForm({ actual: '', note: '' });
        setShiftModal('close');
    };

    const selected = useMemo(() => orders.find((o) => o.id === selectedId) || null, [orders, selectedId]);
    useEffect(() => { if (!selected && orders.length) setSelectedId(orders[0].id); }, [orders, selected]);

    const filtered = useMemo(() => orders.filter((o) => {
        if (typeFilter === 'miniapp' && !MINIAPP_CHANNELS.includes(o.online_channel)) return false;
        if (typeFilter !== 'all' && typeFilter !== 'miniapp' && o.order_type !== typeFilter) return false;
        if (payTab === 'paid' && o.payment_status !== 'paid') return false;
        if (payTab === 'pending_payment' && !(PAY_PENDING.includes(o.payment_status) && o.status !== 'cancelled')) return false;
        if (payTab === 'cancelled' && o.status !== 'cancelled') return false;
        return true;
    }), [orders, typeFilter, payTab]);

    // Bộ đếm header đúng công thức demo: Chờ xác nhận = status pending;
    // Chờ thanh toán = chưa trả và đơn chưa lưu/chưa hủy/chưa hoàn thành.
    const waitCount = orders.filter((o) => o.status === 'pending').length;
    const payWaitCount = orders.filter((o) => PAY_PENDING.includes(o.payment_status) && !['held', 'cancelled', 'completed'].includes(o.status)).length;
    const bellOrders = useMemo(() => orders.filter((o) => o.online_channel && o.online_channel !== 'pos').slice(0, 20), [orders]);
    const bellNew = bellOrders.filter((o) => o.status === 'pending').length;
    const railCount = (k) => (k === 'all' ? orders.length : k === 'miniapp' ? orders.filter((o) => MINIAPP_CHANNELS.includes(o.online_channel)).length : orders.filter((o) => o.order_type === k).length);
    const branchObj = branches.find((b) => b.id === selectedBranch);
    const shortBranchName = (name) => { const t = (name || '').replace(/^daybreak\b[\s\-–·]*/i, '').replace(/^cn\s*\d+\b[\s\-–·]*/i, '').replace(/^\d+[a-zA-Z]?(\/\d+)?\s+/, '').trim(); return t || (name || ''); };
    const branchChip = branchObj ? 'CN' + branchObj.id + ' · ' + shortBranchName(branchObj.name) : '';

    const doAction = async (fn, okMsg) => {
        setBusy(true);
        try { await fn(); setModal(null); setReasonCode(''); setReasonText(''); await load(); loadKds(); if (okMsg) alert(okMsg); }
        catch (e) { if (!onShiftNotOpenError(e, () => doAction(fn, okMsg))) alert(e.response?.data?.message || 'Thao tác thất bại.'); }
        setBusy(false);
    };
    // Spec ca két mục 2.7.2: xử lý đơn ONLINE qua cổng ca (xác nhận TT ·
    // chuyển trạng thái · hoàn tác); đơn POS ở Màn pha chế không qua cổng
    // (mục 2.2). Hủy đơn: chỉ hủy đơn ĐÃ THU TIỀN mới qua cổng (ĐX-B).
    const setStatus = (o, status) => {
        const run = () => doAction(() => axios.patch(`${API}/orders/${o.id}/status`, { status, surface: 'pos' }));
        if (MINIAPP_CHANNELS.includes(o.online_channel)) requireShift(run); else run();
    };
    const confirmPay = (o) => requireShift(() => doAction(() => axios.post(`${API}/orders/${o.id}/confirm-payment`, { surface: 'pos' }), 'Đã xác nhận nhận tiền — đơn đã trừ kho và chuyển sang pha chế.'));
    const cancelOrder = (o) => {
        const run = () => doAction(() => axios.post(`${API}/orders/${o.id}/cancel`, { reason: reasonText.trim() || null, reason_code: reasonCode, surface: 'pos' }), 'Đã hủy đơn — kho và điểm đã hoàn theo đường hủy.');
        if (PAID_LIKE.includes(o.payment_status)) requireShift(run); else run();
    };
    const undoPay = (o) => requireShift(() => doAction(() => axios.post(`${API}/orders/${o.id}/undo-payment`, { reason: reasonText.trim() || null, reason_code: reasonCode, surface: 'pos' }), 'Đã hoàn tác xác nhận thanh toán.'));
    // Spec delta ca két (2026-12-08) mục 2: đổi phương thức thanh toán
    // đơn online tại quầy (chưa thu tiền) — qua cổng ca như các thao tác
    // xử lý đơn online; server ghi vết từng lần đổi.
    const PAY_METHOD_LABEL = { pay_at_store: 'Trả tại quán (tiền mặt)', transfer: 'Chuyển khoản', cash: 'Tiền mặt', cod: 'COD' };
    const canChangePayMethod = (o) => MINIAPP_CHANNELS.includes(o.online_channel)
        && !PAID_LIKE.includes(o.payment_status)
        && !['completed', 'cancelled', 'held'].includes(o.status)
        && !(o.order_type === 'delivery' && o.status === 'shipping')
        && !(o.pay_channel === 'BANK' && o.pay_sdk_order_id);
    const changePayMethod = (o, method) => requireShift(() => doAction(() => axios.post(`${API}/orders/${o.id}/payment-method`, { payment_method: method, surface: 'pos' }), 'Đã đổi phương thức thanh toán của đơn.'));

    const reasonValid = reasonCode && (reasonCode !== 'other' || reasonText.trim().length > 0);

    const renderActions = (o) => {
        const paidLike = PAID_LIKE.includes(o.payment_status);
        const canEdit = can('orders.edit');
        const closed = ['completed', 'cancelled'].includes(o.status);
        return (
            <div className="up-actions">
                <div className="up-arow">
                    {o.status === 'pending' && paidLike && <button className="up-btn primary" disabled={!canEdit || busy} onClick={() => setStatus(o, 'processing')}>XÁC NHẬN ĐƠN</button>}
                    {(o.status === 'pending' || o.status === 'pending_payment') && !paidLike && o.payment_status !== 'refunded' && <button className="up-btn primary" disabled={!canEdit || busy} onClick={() => setModal({ kind: 'confirmPay' })}>XÁC NHẬN ĐÃ NHẬN TIỀN</button>}
                    {canChangePayMethod(o) && <button className="up-btn" disabled={!canEdit || busy} onClick={() => setModal({ kind: 'payMethod' })}>ĐỔI PHƯƠNG THỨC</button>}
                    {o.status === 'processing' && <button className="up-btn primary" disabled={!canEdit || busy} onClick={() => setStatus(o, 'ready')}>ĐÃ LÀM XONG</button>}
                    {o.status === 'held' && <button className="up-btn pay" disabled={!canEdit || busy} onClick={() => { setSelectedId(null); resumeHeld(o); }}>NẠP GIỎ & THANH TOÁN</button>}
                    {o.status === 'ready' && <button className="up-btn primary" disabled={!canEdit || !paidLike || busy} onClick={() => setStatus(o, 'completed')}>HOÀN THÀNH ĐƠN</button>}
                    {o.status === 'pending' && <button className="up-btn danger" disabled={!canEdit || busy} onClick={() => { setReasonCode(''); setReasonText(''); setModal({ kind: 'reject' }); }}>Từ chối đơn</button>}
                </div>
                <div className="up-arow">
                    <button className="up-btn sm" onClick={() => printBill(o)}>In bill</button>
                    <button className="up-btn sm" disabled={o.status === 'cancelled'} onClick={() => printLabels(o)}>In tem</button>
                    <button className="up-btn sm" disabled={!o.can_undo_payment || !canEdit} onClick={() => { setReasonCode(''); setReasonText(''); setModal({ kind: 'undo' }); }}>Hoàn tác</button>
                    <button className="up-btn sm" disabled={!paidLike || closed || !canEdit} onClick={() => { setReasonCode(''); setReasonText(''); setModal({ kind: 'refund' }); }}>Ghi nhận hoàn tiền</button>
                </div>
                <div className="up-arow">
                    <button className="up-btn sm" disabled={closed || PAID_LIKE.includes(o.payment_status) || !(o.items || []).length || !canEdit} title={PAID_LIKE.includes(o.payment_status) ? 'Đơn đã thanh toán — không tách được' : ''} onClick={() => { setSplitQty({}); setSplitOpen(true); }}>Tách đơn</button>
                    <button className="up-btn sm" disabled={closed || !canEdit} onClick={() => { setMergeChecked({}); setMergeOpen(true); }}>Gộp đơn</button>
                    <button className="up-btn sm danger" disabled={closed || o.status === 'held' || !canEdit} onClick={() => { setReasonCode(''); setReasonText(''); setModal({ kind: 'cancel' }); }}>Hủy đơn</button>
                </div>
            </div>
        );
    };

    const renderPanel = (o) => {
        const promoDisc = Number(o.promotion_discount || 0);
        const totalDisc = Number(o.discount_amount || 0) + Number(o.shipping_discount || 0);
        const cust = o.customer;
        return (
            <div className="up-panel">
                <div className="up-p-head">
                    <div className="code">{o.code}</div>
                    <div className="up-chips" style={{ margin: '6px 0' }}>
                        <span className="up-chip">{CHANNEL_LABEL[o.online_channel] || o.online_channel}</span>
                        <span className="up-chip">{TYPE_LABEL[o.order_type] || o.order_type}{o.table?.name ? ' · ' + o.table.name : ''}</span>
                        <span className="up-chip">{branchChip}</span>
                    </div>
                    <div className="up-meta">
                        Khách: <b>{cust?.name || o.customer_name || 'Khách lẻ'}</b>{cust?.member_code ? ' · ' + cust.member_code : ''}{cust?.tier?.name ? ' · ' + cust.tier.name : ''}{cust ? ' · ' + Number(cust.points || 0).toLocaleString('vi-VN') + ' điểm' : ''}<br />
                        Tạo: <b>{fmtTime(o.created_at)}</b> · đã trôi {elapsedText(o.created_at)} · Người tạo: <b>{o.user?.name || '—'}</b><br />
                        {o.scheduled_at && <>Hẹn lấy: <b>{o.scheduled_at}</b><br /></>}
                        {o.delivery_address && <>Địa chỉ giao: <b>{o.delivery_address}</b><br /></>}
                        {o.note && <>Ghi chú: <b>{o.note}</b><br /></>}
                        {o.delivery_note && <>Ghi chú giao: <b>{o.delivery_note}</b></>}
                    </div>
                    <div style={{ borderTop: '1px solid var(--line)', marginTop: 10, paddingTop: 8 }}>
                        <div className="up-axisrow"><span className="an">Đơn</span><span className={'up-chip ax-' + ((AX_ST[o.status] || [])[1] || 'done')}>{(AX_ST[o.status] || [])[0] || o.status}</span></div>
                        <div className="up-axisrow"><span className="an">Thanh toán</span><span className={'up-chip ax-' + ((AX_PAY[o.payment_status] || [])[1] || 'held')}>{(AX_PAY[o.payment_status] || [])[0] || o.payment_status}</span>{o.payment_method ? <span style={{ color: 'var(--ink2)', fontSize: 12.5 }}>{o.pay_channel === 'COD' ? 'COD' : (PAY_METHOD_LABEL[o.payment_method] || o.payment_method)}</span> : null}</div>
                        {o.order_type === 'delivery' && <div className="up-axisrow"><span className="an">Giao hàng</span><span className={'up-chip ax-' + ((AX_DLV[o.delivery_status || 'none'] || [])[1] || 'held')}>{(AX_DLV[o.delivery_status || 'none'] || [])[0] || ''}</span></div>}
                    </div>
                </div>
                <div>
                    {(o.items || []).map((it) => (
                        <div className="up-line" key={it.id}>
                            <div className="nm">
                                <div><b>{it.quantity}×</b> {it.product_name}</div>
                                {optionsText(it) && <div className="opt">+ {optionsText(it)}</div>}
                                {it.note && <div className="opt">Ghi chú: {it.note}</div>}
                            </div>
                            <div className="amt">{fmt(it.total_price ?? it.subtotal)}</div>
                        </div>
                    ))}
                </div>
                <div className="up-tot2">
                    <div className="cell"><span className="t">🧾 TẠM TÍNH</span><span className="v">{fmt(o.subtotal_amount)}</span></div>
                    <div className="cell"><span className="t">🎟 KHUYẾN MÃI</span><span className="v">{Number(o.promotion_discount || 0) > 0 ? '−' + fmt(o.promotion_discount) : '0đ'}</span><span className="sub">{o.promotion?.name || (Number(o.promotion_discount || 0) > 0 ? 'Đã áp dụng' : 'Không áp dụng')}</span></div>
                    <div className="cell"><span className="t">➕ PHỤ THU</span><span className="v">{fmt((o.items || []).filter((it) => it.note === 'Phụ thu').reduce((a, it) => a + Number(it.total_price || 0), 0))}</span><span className="sub">Dòng món riêng trong đơn</span></div>
                    <div className="cell"><span className="t">💸 Tổng giảm</span><span className="v">{totalDisc > 0 ? '−' + fmt(totalDisc) : '0đ'}</span></div>
                </div>
                <div className="up-grand"><span>Tổng cộng</span><span className="v">{fmt(o.total_amount)}</span></div>
                <div className="up-detail">
                    <button onClick={() => setDetailOpen(!detailOpen)}>Chi tiết {detailOpen ? '▴' : '▾'}</button>
                    {detailOpen && (
                        <div className="rows">
                            {promoDisc > 0 && <div>Khuyến mại: <b>−{fmt(promoDisc)}</b></div>}
                            {o.voucher_code && <div>Voucher: <b>{o.voucher_code}</b></div>}
                            {Number(o.shipping_cod_fee || 0) > 0 && <div>Đã gồm phí thu hộ COD <b>{fmt(o.shipping_cod_fee)}</b> trong phí giao</div>}
                            {Number(o.shipping_discount || 0) > 0 && <div>Giảm phí giao: <b>−{fmt(o.shipping_discount)}</b></div>}
                            {Number(o.points_earned || 0) > 0 && <div>Điểm cộng: <b>{Number(o.points_earned).toLocaleString('vi-VN')}</b>{o.points_earned_at ? ' (đã cộng khi hoàn thành)' : ' (cộng khi đơn hoàn thành)'}</div>}
                            {Number(o.commission_amount || 0) > 0 && <div>Phí sàn ({o.commission_rate}% — quán chịu): <b>{fmt(o.commission_amount)}</b></div>}
                            {o.need_vat_invoice && <div><b>Hóa đơn VAT:</b> {o.vat_company_name || ''} · MST {o.vat_tax_code || ''} · {o.vat_address || ''} · {o.vat_email || ''}</div>}
                            {(o.payment_undo_logs || []).map((l) => <div key={l.id}>Hoàn tác xác nhận TT: <b>{l.created_at}</b>{l.reason ? ' — ' + l.reason : ''}</div>)}
                            {o.status === 'cancelled' && <div>Lý do hủy: <b>{o.cancel_reason_code ? cancelReasonLabel(o.cancel_reason_code) : (o.cancel_reason || '—')}</b>{o.cancel_reason ? ' — ' + o.cancel_reason : ''}</div>}
                            {o.pay_sdk_status && <div>Phiên Checkout SDK: <b>{o.pay_sdk_status}</b></div>}
                        </div>
                    )}
                </div>
                {renderActions(o)}
                {renderDeliveryBlock(o)}
            </div>
        );
    };

    // ===== Lát 2: logic Tạo đơn (hợp đồng API bê nguyên từ PosScreen) =====
    const lineNet = (i) => i.price * i.quantity - (i.itemDiscount || 0);
    const cartSubtotal = cart.reduce((s, i) => s + lineNet(i), 0);
    const goodsSubtotal = cart.filter((i) => !i.service).reduce((s, i) => s + lineNet(i), 0);
    const feeLine = cart.find((i) => i.service === 'fee') || null;
    const surLine = cart.find((i) => i.service === 'surcharge') || null;
    const manualDisc = discType === 'percent' ? Math.min(goodsSubtotal, Math.round(goodsSubtotal * (Number(discValue) || 0) / 100)) : discType === 'amount' ? Math.min(goodsSubtotal, Number(discValue) || 0) : 0;
    const selPromo = eligiblePromos.find((x) => x.id === selectedPromoId) || null;
    const promoDisc = selPromo ? Math.min(Number(selPromo.discount || 0), Math.max(0, goodsSubtotal - manualDisc)) : 0;
    const voucherDisc = !appliedVoucher ? 0 : Math.max(0, Math.min(appliedVoucher.type === 'percent' ? Math.round(goodsSubtotal * (Number(appliedVoucher.value) || 0) / 100) : (Number(appliedVoucher.value) || 0), appliedVoucher.max_discount_amount ? Number(appliedVoucher.max_discount_amount) : Infinity, goodsSubtotal));
    const programDisc = manualDisc > 0 ? manualDisc : appliedVoucher ? Math.max(promoDisc, voucherDisc) : promoDisc;
    const cartTotal = cartSubtotal - programDisc;
    const cartQtyOf = (pid) => cart.filter((i) => i.product_id === pid && !i.service).reduce((a, i) => a + (i.quantity || 0), 0);
    const SERVICE_PRODUCT_ID = 2; // mặt hàng "Phí dịch vụ" (is_service_fee) — dùng cho dòng phí giao + dòng phụ thu
    const upsertServiceLine = (kind, amount) => setCart((prev) => {
        const rest = prev.filter((i) => i.service !== kind);
        if (!amount || amount <= 0) return rest;
        return [...rest, { key: 'svc-' + kind, product_id: SERVICE_PRODUCT_ID, product_option_id: null, option_ids: [], name: 'Phí dịch vụ', optionsText: '', customNote: '', price: amount, quantity: 1, itemDiscount: 0, service: kind, note: kind === 'fee' ? 'Phí giao hàng' : 'Phụ thu' }];
    });
    const haversineKm = (lat1, lng1, lat2, lng2) => { const R = 6371; const dLat = (lat2 - lat1) * Math.PI / 180; const dLng = (lng2 - lng1) * Math.PI / 180; const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2; return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); };
    const changeDue = Math.max(0, (Number(receivedCash) || 0) - cartTotal);

    const loadMenu = useCallback(async () => {
        if (!selectedBranch) return;
        try {
            const res = await axios.get(API + '/display-menus', { params: { branch_id: selectedBranch } });
            if (res.data?.success) {
                setMenuCats(res.data.data || []);
                const seen = new Set();
                setProducts((res.data.data || []).flatMap((c) => c.products || []).filter((x) => { if (seen.has(x.id)) return false; seen.add(x.id); return true; }));
            }
        } catch { /* giữ menu cũ */ }
        try {
            const t = await axios.get(API + '/tables', { params: { branch_id: selectedBranch } });
            setTables(t.data?.data || []);
        } catch { /* bỏ qua */ }
        try {
            const h = await axios.get(API + '/orders/held', { params: { branch_id: selectedBranch } });
            setHeldOrders(h.data?.data || []);
        } catch { /* bỏ qua */ }
    }, [selectedBranch]);
    useEffect(() => { loadMenu(); }, [loadMenu]);
    useEffect(() => {
        axios.get(API + '/online/payment-methods/active', { params: { channel: 'pos', active: 1 } }).then(async (r) => {
            const list = r.data?.data || [];
            if (list.length) { setPayMethods(list); return; }
            try { const all = await axios.get(API + '/online/payment-methods/active', { params: { active: 1 } }); setPayMethods(all.data?.data || []); } catch { /* giữ fallback mặc định */ }
        }).catch(() => {});
        fetch('https://provinces.open-api.vn/api/v2/p/').then((r) => r.json()).then((d) => setProvinces(Array.isArray(d) ? d : [])).catch(() => {});
    }, []);

    // Phân giải giá theo kênh — mirror Product::priceFor(): giá kênh chi tiết
    // (dòng đang active, > 0) → giá phân loại của kênh → giá gốc; món
    // price_on_demand giữ 0 (nhập tay). Server vẫn là cổng chặn cuối bằng
    // priceFor thật nên frontend lệch thì đơn bị chặn, không sai tiền.
    const channelMeta = useMemo(() => {
        const m = new Map();
        (products || []).forEach((p) => (p.prices || []).forEach((r) => {
            const pl = r.price_list;
            if (pl && pl.code) m.set(pl.code, { code: pl.code, name: pl.name, category: pl.category, sort: pl.sort_order ?? 999, active: !!pl.is_active });
        }));
        return m;
    }, [products]);
    const channelOptions = useMemo(() => [{ code: 'pos', name: 'Tại quán', category: 'store' },
        ...[...channelMeta.values()].filter((x) => x.active && x.code !== 'nha_hang').sort((a, b) => a.sort - b.sort)], [channelMeta]);
    const resolveCode = (code) => (code === 'pos' ? 'nha_hang' : code === 'zalo' ? 'online' : code);
    const resolvePrice = (p, code) => {
        if (!p) return { price: 0, source: 'base' };
        if (p.price_on_demand) return { price: 0, source: 'base' };
        const c = resolveCode(code);
        const row = (p.prices || []).find((r) => r.price_list && r.price_list.code === c && r.is_active);
        if (row && Number(row.price) > 0) return { price: Number(row.price), source: 'channel' };
        const cat = (channelMeta.get(c) || {}).category || (row && row.price_list ? row.price_list.category : null);
        if (cat) { const cp = (p.category_prices || []).find((x) => x.category === cat && x.is_active); if (cp && Number(cp.price) > 0) return { price: Number(cp.price), source: 'category' }; }
        return { price: Number(p.base_price || 0), source: 'base' };
    };
    const prodById = useMemo(() => { const m = new Map(); (products || []).forEach((p) => m.set(p.id, p)); return m; }, [products]);
    const effChannel = lockedChannel || orderChannel;
    const effChannelName = effChannel === 'pos' ? 'Tại quán' : ((channelMeta.get(effChannel) || {}).name || CHANNEL_LABEL[effChannel] || effChannel);
    // Tên kênh rút gọn để ghép vào các nhãn giá ("Giá …" · "Giá theo kênh …" ·
    // "giá …/món"): tên bảng giá có thể đã chứa sẵn chữ "Giá " (vd "Giá
    // GrabFood") — ghép nguyên tên sẽ thành "Giá Giá GrabFood" (TESTER §ND).
    const effChannelShortName = effChannelName.replace(/^Giá /, '');
    const isPartnerChannel = (channelMeta.get(resolveCode(effChannel)) || {}).category === 'partner';
    // Đổi kênh: tính lại giá toàn giỏ (mục 4) — giữ nguyên tiền tùy chọn, bỏ qua
    // dòng dịch vụ / giá tay / dòng không suy được giá gốc; kênh đối tác thì tự
    // gỡ KM + coupon đã chọn (mục 7, không tiêu coupon).
    const changeChannel = (code) => {
        if (lockedChannel || code === effChannel) return;
        setOrderChannel(code);
        let changed = 0;
        const next = cart.map((line) => {
            if (line.service || line.noReprice) return line;
            const prod = prodById.get(line.product_id);
            if (!prod || prod.price_on_demand) return line;
            const nb = resolvePrice(prod, code).price;
            const cur = line.basePrice != null ? line.basePrice : nb;
            if (nb === cur) return line.basePrice != null ? line : { ...line, basePrice: nb };
            changed += 1;
            return { ...line, price: nb + (line.price - cur), basePrice: nb };
        });
        setCart(next);
        const meta = channelMeta.get(resolveCode(code)) || {};
        let note = 'Giá đã tính lại theo kênh ' + (code === 'pos' ? 'Tại quán' : (meta.name || code)) + (changed ? ' — ' + changed + ' dòng được cập nhật.' : '.');
        if (meta.category === 'partner' && (selectedPromoId || appliedVoucher)) { setSelectedPromoId(null); setAppliedVoucher(null); setVoucherInput(''); note += ' Khuyến mại đã được gỡ khỏi tổng.'; }
        setChNote(note);
        if (chNoteTimer.current) clearTimeout(chNoteTimer.current);
        chNoteTimer.current = setTimeout(() => setChNote(''), 6000);
    };
    useEffect(() => {
        setSelectedPromoId(null);
        if (!cart.length || isPartnerChannel) { setEligiblePromos([]); return; }
        const t = setTimeout(async () => {
            try {
                const res = await axios.post(API + '/promotions/eligible', {
                    subtotal: cartSubtotal,
                    items: cart.map((i) => ({ product_id: i.product_id, category_id: products.find((x) => x.id === i.product_id)?.category_id || null, quantity: i.quantity, line_total: lineNet(i), unit_price: i.price })),
                    customer_id: memberCustomer?.id || null, channel: effChannel,
                });
                if (res.data?.success) setEligiblePromos(res.data.data || []);
            } catch { /* bỏ qua */ }
        }, 500);
        return () => clearTimeout(t);
    }, [cart, memberCustomer, effChannel, isPartnerChannel]);

    const prodGroups = (p) => (p.option_groups || []).filter((g) => g.options && g.options.length);
    const openProduct = (p) => {
        // Vá khẩn món 0đ (2026-12-08): món chưa có giá theo kênh đang chọn
        // (giá phân giải = 0 và không phải món nhập-giá-tay) -> chặn thêm
        // vào giỏ, nhắc thu ngân; lưới món đã làm mờ các món này.
        if (!p.price_on_demand && resolvePrice(p, effChannel).price <= 0) {
            setChNote('Món ' + p.name + ' chưa có giá cho kênh ' + effChannelName + ' — chưa thêm được vào giỏ.');
            if (chNoteTimer.current) clearTimeout(chNoteTimer.current);
            chNoteTimer.current = setTimeout(() => setChNote(''), 6000);
            return;
        }
        if (prodGroups(p).length || p.price_on_demand) {
            const sel0 = {};
            prodGroups(p).forEach((g) => { if (g.type !== 'multiple' && (g.options || []).length) sel0[g.id] = [g.options[0].id]; });
            setItemPop({ product: p, sel: sel0, qty: 1, note: '', discPct: '', discAmt: '', discMode: '%', price: p.price_on_demand ? '' : String(resolvePrice(p, effChannel).price) });
        } else {
            addToCart(p, [], '', 1, '', '', resolvePrice(p, effChannel).price);
        }
    };
    const addToCart = (p, optIds, note, qty, discPct, discAmt, unitPrice) => {
        const opts = [];
        (p.option_groups || []).forEach((g) => (g.options || []).forEach((op) => { if (optIds.includes(op.id)) opts.push(op); }));
        const optionsText = opts.map((op) => op.name).join(' • ');
        const optSum = opts.reduce((s, op) => s + Number(op.additional_price || 0), 0);
        const price = unitPrice != null && unitPrice !== '' ? Number(unitPrice) : resolvePrice(p, effChannel).price + optSum;
        const gross = price * qty;
        const perUnitDisc = discPct !== '' && discPct != null && Number(discPct) > 0 ? price * Number(discPct) / 100 : (Number(discAmt) || 0);
        const itemDiscount = Math.min(gross, perUnitDisc * qty);
        const key = [p.id, optIds.slice().sort((a, b) => a - b).join(','), price, note || ''].join('|');
        setCart((prev) => {
            const idx = prev.findIndex((i) => i.key === key);
            if (idx >= 0) { const u = [...prev]; u[idx] = { ...u[idx], quantity: u[idx].quantity + qty, itemDiscount: (u[idx].itemDiscount || 0) + itemDiscount }; return u; }
            return [...prev, { key, product_id: p.id, product_option_id: null, option_ids: optIds, name: p.name, optionsText, customNote: note || '', price, basePrice: price - optSum, quantity: qty, itemDiscount }];
        });
    };
    const buildItemsPayload = () => cart.map((i) => ({ product_id: i.product_id, product_option_id: i.product_option_id, option_ids: i.option_ids || [], quantity: i.quantity, unit_price: i.price, discount_amount: i.itemDiscount || 0, note: i.service ? i.note : ([i.optionsText, i.customNote].filter(Boolean).join(' • ') || null) }));
    const cartSnapshot = () => JSON.stringify({ items: buildItemsPayload(), manualDisc, promoId: selectedPromoId || null, voucher: appliedVoucher?.code || null, cust: memberCustomer?.id || null, type: orderType, ch: effChannel, table: orderType === 'dine_in' ? (Number(selectedTableId) || null) : null });
    const resetCart = () => { setCart([]); setReceivedCash(''); setDiscType('none'); setDiscValue(''); setSelectedTableId(''); setMemberCustomer(null); setCustomerName('Khách lẻ'); setSelectedPromoId(null); setAppliedVoucher(null); setVoucherInput(''); setFeeInfo(null); setSchedMode('now'); setSchedTime(''); setResuming(null); setOrderChannel('pos'); setLockedChannel(null); setChNote(''); };
    const newClientKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'pos-' + Date.now() + '-' + Math.random().toString(36).slice(2));

    const basePayload = (extra) => ({
        surface: 'pos', // Spec ca két: bề mặt POS hợp nhất — API áp cổng ca theo bề mặt này
        // Spec giỏ POS gắn CN ca (2026-12-19): đơn ghi vào CN của giỏ;
        // cart_branch_id/cart_shift_id để máy chủ đối chiếu CN/ca gắn
        // doanh thu, lệch thì từ chối (chốt chặn cuối phía máy chủ).
        branch_id: Number(cartBranchId ?? selectedBranch),
        cart_branch_id: cartBranchId != null ? Number(cartBranchId) : null,
        cart_shift_id: cartShiftId != null ? Number(cartShiftId) : null,
        order_type: orderType, online_channel: effChannel,
        table_id: orderType === 'dine_in' && selectedTableId ? Number(selectedTableId) : null,
        customer_id: memberCustomer?.id || null, customer_name: customerName.trim() || 'Khách lẻ',
        promotion_id: selectedPromoId, voucher_code: appliedVoucher?.code || null,
        discount_percent: discType === 'percent' ? Number(discValue) || 0 : 0,
        discount_amount: discType === 'amount' ? Number(discValue) || 0 : 0,
        items: buildItemsPayload(),
        ...(orderType === 'delivery' ? { delivery_address: [addr.street, addr.ward, addr.province].filter(Boolean).join(', ') || null, province: addr.province || null, ward: addr.ward || null, delivery_note: addr.note || null } : {}),
        ...(schedMode === 'at' && schedTime ? { scheduled_at: schedTime.replace('T', ' ') + ':00' } : {}),
        ...extra,
    });

    const finishOrder = (o, total) => {
        setLastDone({ code: o.code, total, order: o });
        resetCart(); setPayOpen(false); load(); loadMenu();
    };
    const doCheckout = async () => {
        if (!cart.length) return;
        // Spec giỏ POS gắn CN ca (2026-12-19): giỏ thuộc CN khác CN đang
        // đứng thì không thanh toán (máy chủ cũng chặn độc lập).
        if (cartBranchId != null && selectedBranch && selectedBranch !== cartBranchId) {
            const cartBranchName = branches.find((b) => b.id === cartBranchId)?.name || 'Chi nhánh ' + cartBranchId;
            return alert('Giỏ đang có món của ' + cartBranchName + '. Hãy lưu đơn hoặc xóa giỏ trước khi đổi chi nhánh.');
        }
        // Spec ca két mục 2.1/2.4: tạo đơn + thanh toán qua cổng ca —
        // chưa mở ca thì mời mở ca rồi quay lại đúng giỏ đang dở.
        if (!shiftOpenRef.current) { requireShift(doCheckout); return; }
        if (paymentMethod === 'cash' && receivedCash !== '' && Number(receivedCash) < cartTotal) return alert('Số tiền khách đưa không đủ.');
        const selPm = payMethods.find((m) => String(m.type) === String(paymentMethod));
        const isTransfer = String(paymentMethod) === 'transfer' || /chuy.n kho.n/i.test(selPm?.name || '');
        if (isTransfer && !window.confirm('XÁC NHẬN CHUYỂN KHOẢN\n\nSố tiền: ' + fmt(cartTotal) + '\n\nBấm OK khi ĐÃ NHẬN được tiền.')) return;
        setProcessing(true);
        try {
            if (resuming && cartSnapshot() === resuming.snapshot && !appliedVoucher) {
                const res = await axios.post(`${API}/orders/${resuming.id}/finalize`, { payment_method: paymentMethod, surface: 'pos', cart_branch_id: cartBranchId != null ? Number(cartBranchId) : null, cart_shift_id: cartShiftId != null ? Number(cartShiftId) : null });
                if (res.data?.success && res.data?.data) { finishOrder(res.data.data, cartTotal); return; }
                alert(res.data?.message || 'Thanh toán đơn lưu thất bại.'); return;
            }
            const res = await axios.post(API + '/orders', basePayload({ client_key: newClientKey(), payment_method: paymentMethod }));
            if (res.data?.success || res.data?.data) {
                const done = res.data.data;
                if (resuming) { try { await axios.post(`${API}/orders/${resuming.id}/cancel`, { reason: 'Đã thanh toán (đơn mới ' + (done?.code || '') + ')', reason_code: 'other', restock: false }); } catch { /* bỏ qua */ } }
                finishOrder(done, cartTotal);
            } else alert(res.data?.message || 'Tạo đơn thất bại.');
        } catch (e) { if (!onShiftNotOpenError(e, doCheckout)) alert(e.response?.data?.message || 'Không thể tạo đơn.'); }
        finally { setProcessing(false); }
    };
    const doSaveHold = async () => {
        if (!cart.length) return;
        // Spec giỏ POS gắn CN ca (2026-12-19): như thanh toán — giỏ thuộc
        // CN khác CN đang đứng thì không lưu đơn ở CN đang đứng.
        if (cartBranchId != null && selectedBranch && selectedBranch !== cartBranchId) {
            const cartBranchName = branches.find((b) => b.id === cartBranchId)?.name || 'Chi nhánh ' + cartBranchId;
            return alert('Giỏ đang có món của ' + cartBranchName + '. Hãy lưu đơn hoặc xóa giỏ trước khi đổi chi nhánh.');
        }
        if (!shiftOpenRef.current) { requireShift(doSaveHold); return; }
        setProcessing(true);
        try {
            const res = await axios.post(API + '/orders', basePayload({ client_key: newClientKey(), save_as_hold: true }));
            if (res.data?.success || res.data?.data) {
                if (resuming && res.data?.data?.id && res.data.data.id !== resuming.id) { try { await axios.post(`${API}/orders/${resuming.id}/cancel`, { reason: 'Lưu đè bằng đơn ' + (res.data.data.code || ''), reason_code: 'other', restock: false }); } catch { /* bỏ qua */ } }
                alert('Đã lưu đơn ' + (res.data?.data?.code || '') + '. Kho chưa trừ — sẽ trừ khi thanh toán.');
                resetCart(); loadMenu();
            } else alert(res.data?.message || 'Lưu đơn thất bại.');
        } catch (e) { if (!onShiftNotOpenError(e, doSaveHold)) alert(e.response?.data?.message || 'Không thể lưu đơn.'); }
        setProcessing(false);
    };
    const resumeHeld = (o) => {
        // Spec giỏ POS gắn CN ca (2026-12-19): đơn lưu chỉ nạp sửa khi POS
        // đang ở đúng CN của đơn lưu (drawer đã lọc theo CN; đây là chốt
        // chặn thêm cho lối nạp từ chi tiết đơn).
        if (o.branch_id && selectedBranch && Number(o.branch_id) !== selectedBranch) {
            const heldBranchName = branches.find((b) => b.id === Number(o.branch_id))?.name || 'Chi nhánh ' + o.branch_id;
            return alert('Đơn lưu ' + o.code + ' thuộc ' + heldBranchName + '. Hãy đổi về đúng chi nhánh đó rồi nạp lại đơn nhé.');
        }
        if (cart.length && !window.confirm('Giỏ hiện tại có món. Nạp đơn lưu ' + o.code + ' sẽ THAY THẾ giỏ hiện tại. Tiếp tục?')) return;
        // Kênh của đơn lưu (mục 5.4): khôi phục ô chọn từ online_channel; kênh đã
        // bị tắt bảng giá → về Tại quán nhưng KHÔNG tự tính lại giá dòng; đơn từ
        // kênh Mini App (zalo) → khóa kênh ở kênh gốc, thanh toán không lật kênh.
        const oc = o.online_channel || 'pos';
        let restoredCh = 'pos'; let lockCh = null;
        if (oc === 'zalo' || oc === 'online') lockCh = 'zalo';
        else if (oc !== 'pos' && channelOptions.some((c) => c.code === oc)) restoredCh = oc;
        setOrderChannel(restoredCh); setLockedChannel(lockCh);
        const items = (o.items || []).map((it) => {
            const svc = it.product_id === SERVICE_PRODUCT_ID && it.note === 'Phí giao hàng' ? 'fee' : it.product_id === SERVICE_PRODUCT_ID && it.note === 'Phụ thu' ? 'surcharge' : null;
            const optIds = it.options && typeof it.options === 'object' ? Object.keys(it.options).map(Number) : [];
            // basePrice suy = unit_price − tổng tiền tùy chọn (tra menu theo option_ids);
            // suy không được (tùy chọn đã bị xóa) → noReprice: đổi kênh bỏ qua dòng này.
            let basePrice; let noReprice = false;
            if (!svc) {
                const prod = prodById.get(it.product_id);
                if (prod && prod.price_on_demand) basePrice = Number(it.unit_price || 0);
                else if (prod) {
                    let optSum = 0; let okOpt = true;
                    optIds.forEach((id) => { let f = null; (prod.option_groups || []).forEach((g) => (g.options || []).forEach((op) => { if (op.id === id) f = op; })); if (f) optSum += Number(f.additional_price || 0); else okOpt = false; });
                    if (okOpt) basePrice = Number(it.unit_price || 0) - optSum; else noReprice = true;
                } else noReprice = true;
            }
            return {
                key: 'held-' + it.id, product_id: it.product_id, product_option_id: it.product_option_id,
                option_ids: optIds,
                name: it.product_name, optionsText: svc ? '' : (it.options && typeof it.options === 'object' ? Object.values(it.options).join(' • ') : ''),
                customNote: '', price: Number(it.unit_price || 0), quantity: it.quantity, itemDiscount: Number(it.discount_amount || 0),
                ...(basePrice != null ? { basePrice } : {}), ...(noReprice ? { noReprice: true } : {}),
                ...(svc ? { service: svc, note: it.note } : {}),
            };
        });
        setCart(items);
        setOrderType(o.order_type || 'takeaway');
        setSelectedTableId(o.table_id ? String(o.table_id) : '');
        setMemberCustomer(o.customer || null);
        setCustomerName(o.customer_name || 'Khách lẻ');
        const snap = JSON.stringify({ items: items.map((i) => ({ product_id: i.product_id, product_option_id: i.product_option_id, option_ids: i.option_ids, quantity: i.quantity, unit_price: i.price, discount_amount: i.itemDiscount || 0, note: i.service ? i.note : ([i.optionsText, i.customNote].filter(Boolean).join(' • ') || null) })), manualDisc: 0, promoId: o.promotion_id || null, voucher: null, cust: o.customer_id || null, type: o.order_type || 'takeaway', ch: lockCh || restoredCh, table: o.table_id || null });
        setSelectedPromoId(o.promotion_id || null);
        setResuming({ id: o.id, code: o.code, snapshot: snap });
        setHeldOpen(false); setScreen('create');
    };
    const [heldCancel, setHeldCancel] = useState(null); // đơn lưu đang chờ hủy (bộ chọn mã nguyên nhân)
    const cancelHeld = (o) => { setReasonCode(''); setReasonText(''); setHeldCancel(o); };
    const doCancelHeld = async () => {
        const o = heldCancel;
        if (!o || !reasonValid) return;
        try {
            await axios.post(`${API}/orders/${o.id}/cancel`, { reason: reasonText.trim() || null, reason_code: reasonCode, restock: false });
            setHeldCancel(null); loadMenu();
        } catch (e) { alert(e.response?.data?.message || 'Hủy thất bại.'); }
    };
    const mergeHeld = async () => {
        const ids = Object.keys(heldChecked).filter((k) => heldChecked[k]).map(Number);
        if (ids.length < 2) return alert('Tick chọn ít nhất 2 đơn lưu để gộp.');
        const target = heldOrders.find((o) => o.id === ids[0]);
        if (!window.confirm('Gộp ' + ids.length + ' đơn lưu vào đơn ' + (target?.code || '') + '?')) return;
        try {
            const res = await axios.post(API + '/orders/merge', { target_order_id: ids[0], order_ids: ids });
            if (res.data?.success) { alert(res.data.message); setHeldChecked({}); loadMenu(); } else alert(res.data?.message || 'Gộp thất bại.');
        } catch (e) { alert(e.response?.data?.message || 'Không thể gộp đơn lưu.'); }
    };
    const searchCustomers = async (q) => {
        setCustQuery(q); setCustResults([]);
        if (!q.trim()) return;
        try {
            const res = await axios.get(API + '/customers', { params: { search: q, per_page: 5 } });
            const page = res.data?.data; setCustResults(Array.isArray(page) ? page : (page?.data || []));
        } catch { /* bỏ qua */ }
    };
    const quickAddCustomer = async () => {
        if (!quickAdd.name.trim() || !quickAdd.phone.trim()) return alert('Nhập tên và SĐT.');
        if (!quickAdd.verbal_consent) return alert('Khách cần đồng ý miệng cho Daybreak lưu tên/SĐT để tích điểm — hỏi khách rồi tích ô cam kết. Chưa đồng ý thì cứ bán như khách lẻ, đơn không tích điểm.');
        try {
            const res = await axios.post(API + '/customers', { name: quickAdd.name.trim(), phone: quickAdd.phone.trim(), verbal_consent: true });
            if (res.data?.success) { setMemberCustomer(res.data.data); setCustomerName(res.data.data.name); setQuickAdd({ name: '', phone: '', verbal_consent: false }); setCustOpen(false); }
            else alert(res.data?.message || 'Thêm khách thất bại.');
        } catch (e) { alert(e.response?.data?.message || 'Không thể thêm khách.'); }
    };
    const clearManualDisc = () => { setDiscType('none'); setDiscValue(''); };
    const applyVoucher = async () => {
        const code = voucherInput.trim().toUpperCase();
        if (!code) return;
        try {
            // Đợt 1 khóa cổng quyền (2026-12-11): danh sách /vouchers nay gác
            // products.vouchers.view — POS tra mã qua endpoint tối thiểu
            // /vouchers/lookup (lá orders.create), trả đúng 1 mã hoặc null.
            const res = await axios.get(API + '/vouchers/lookup', { params: { code } });
            const v = res.data?.data || null;
            if (!v) return alert('Không tìm thấy mã voucher này.');
            if (!v.is_active) return alert('Voucher đang bị tắt.');
            if (v.starts_at && new Date(v.starts_at).getTime() > Date.now()) return alert('Voucher chưa tới thời gian áp dụng.');
            if (v.expires_at && new Date(v.expires_at).getTime() < Date.now()) return alert('Voucher đã hết hạn.');
            if (v.usage_limit && Number(v.used_count || 0) >= Number(v.usage_limit)) return alert('Voucher đã hết lượt sử dụng.');
            if (v.min_order_amount && cartSubtotal < Number(v.min_order_amount)) return alert('Đơn chưa đạt tối thiểu ' + fmt(v.min_order_amount) + ' để dùng voucher này.');
            setAppliedVoucher({ code: v.code, type: v.type, value: Number(v.value) || 0, max_discount_amount: v.max_discount_amount ? Number(v.max_discount_amount) : null }); clearManualDisc();
            setVoucherInput('');
        } catch { alert('Không tra được voucher, thử lại sau.'); }
    };
    const onProvince = (name) => {
        setAddr({ ...addr, province: name, ward: '' }); setWards([]);
        const p = provinces.find((x) => x.name === name);
        if (p) fetch('https://provinces.open-api.vn/api/v2/p/' + p.code + '?depth=2').then((r) => r.json()).then((d) => setWards(d.wards || [])).catch(() => {});
    };

    const renderHeldCancelPop = () => {
        if (!heldCancel) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setHeldCancel(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setHeldCancel(null)}>✕</button>
                <h3>Hủy đơn lưu {heldCancel.code}</h3>
                <div className="warn">Đơn lưu chưa trừ kho nên hủy không hoàn kho. Chọn mã nguyên nhân như khi hủy đơn thường.</div>
                <label className="up-lbl">Mã nguyên nhân (bắt buộc)</label>
                <select className="up-sel" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
                    <option value="">— Chọn nguyên nhân —</option>
                    {CANCEL_REASON_OPTIONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                </select>
                <label className="up-lbl">Ghi chú{reasonCode === 'other' ? ' (bắt buộc với "Khác")' : ''}</label>
                <input className="up-inp" value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder="Ghi chú thêm" />
                <div className="up-arow">
                    <button className="up-btn danger" disabled={!reasonValid} onClick={doCancelHeld}>XÁC NHẬN HỦY</button>
                    <button className="up-btn" onClick={() => setHeldCancel(null)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    // ===== Lát 2: render Tạo đơn + Sơ đồ bàn =====
    // Phán Đại Vương 2026-12-10: món giá phân giải theo kênh đang chọn
    // = 0 thì ẨN HẲN khỏi lưới (thay quy tắc hiện mờ + nhãn "Chưa có
    // giá" của gói vá 0đ) — đổi kênh có giá thì hiện lại. Ngoại lệ:
    // món nhập-giá-tay (price_on_demand) luôn hiện. Lọc ở đây nên ô
    // tìm món và lưới theo danh mục áp cùng một quy tắc.
    const visibleProducts = products.filter((p) => (activeCat === 'all' || menuCats.find((c) => c.id === activeCat)?.products?.some((x) => x.id === p.id)) && (!prodSearch || p.name.toLowerCase().includes(prodSearch.toLowerCase())) && (p.price_on_demand || resolvePrice(p, effChannel).price > 0));
    const renderItemPop = () => {
        if (!itemPop) return null;
        const p = itemPop.product;
        const groups = prodGroups(p);
        const toggleOpt = (g, op) => {
            const cur = itemPop.sel[g.id] || [];
            const next = g.type === 'multiple' ? (cur.includes(op.id) ? cur.filter((x) => x !== op.id) : [...cur, op.id]) : [op.id];
            setItemPop({ ...itemPop, sel: { ...itemPop.sel, [g.id]: next } });
        };
        const optIds = Object.values(itemPop.sel).flat();
        const optSum = optIds.reduce((s, id) => { let f = 0; groups.forEach((g) => (g.options || []).forEach((op) => { if (op.id === id) f = Number(op.additional_price || 0); })); return s + f; }, 0);
        const rp = resolvePrice(p, effChannel);
        const basePrice = rp.price;
        const unit = p.price_on_demand ? (Number(itemPop.price) || 0) : basePrice + optSum;
        const perUnitDisc = itemPop.discPct !== '' && itemPop.discPct != null && Number(itemPop.discPct) > 0 ? unit * Number(itemPop.discPct) / 100 : (Number(itemPop.discAmt) || 0);
        const total = Math.max(0, unit - perUnitDisc) * itemPop.qty;
        const discMode = itemPop.discMode || '%';
        const discVal = discMode === '%' ? itemPop.discPct : itemPop.discAmt;
        const setDisc = (v) => setItemPop(discMode === '%' ? { ...itemPop, discPct: v, discAmt: '' } : { ...itemPop, discAmt: v, discPct: '' });
        const headPrice = p.price_on_demand ? (Number(itemPop.price) || 0) : basePrice;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setItemPop(null); }}><div className="up-modal up-itempop">
                <div className="up-ip-head">
                    <div className="up-ip-title"><span className="up-ip-name">{p.name}</span><span className="up-ip-headprice">{fmt(headPrice)}</span></div>
                    <button className="up-ip-x" aria-label="Đóng" onClick={() => setItemPop(null)}>✕</button>
                </div>
                <div className="up-ip-body">
                    <section className="up-ip-sec">
                        <p className="up-ip-seclbl">{p.price_on_demand ? 'Giá bán — nhập giá khi chọn' : 'Giá bán'}</p>
                        {p.price_on_demand ? (
                            <input className="up-ip-priceinput" type="number" value={itemPop.price} onChange={(e) => setItemPop({ ...itemPop, price: e.target.value })} placeholder="Nhập giá" />
                        ) : (<>
                            <p className="up-ip-minilbl">{effChannel === 'pos' ? 'Giá tại quán' : 'Giá ' + effChannelShortName}</p>
                            <div className="up-ip-card up-ip-pricecard sel"><span className="up-ip-corner"><span>✓</span></span><span className="up-ip-priceval">{fmt(basePrice)}</span></div>
                            {rp.source !== 'base' && rp.price !== Number(p.base_price || 0) ? <p className="up-ip-minilbl">Giá gốc tại quán <s>{fmt(p.base_price)}</s></p> : rp.source === 'base' && effChannel !== 'pos' ? <p className="up-ip-minilbl">Món chỉ có giá gốc — kênh nào cũng giá này</p> : rp.source !== 'base' ? <p className="up-ip-minilbl">Đúng giá gốc tại quán</p> : null}
                        </>)}
                    </section>
                    <section className="up-ip-sec">
                        <div className="up-ip-tworow">
                            <div>
                                <span className="up-ip-fldlbl">Số lượng{p.unit ? ' (' + p.unit + ')' : ''}</span>
                                <div className="up-ip-step">
                                    <button disabled={itemPop.qty <= 1} onClick={() => setItemPop({ ...itemPop, qty: Math.max(1, itemPop.qty - 1) })}>−</button>
                                    <div className="up-ip-qtyval">{itemPop.qty}</div>
                                    <button onClick={() => setItemPop({ ...itemPop, qty: itemPop.qty + 1 })}>+</button>
                                </div>
                            </div>
                            <div>
                                <span className="up-ip-fldlbl">Ghi chú</span>
                                <input className="up-ip-note" value={itemPop.note} onChange={(e) => setItemPop({ ...itemPop, note: e.target.value })} placeholder="Nhập ghi chú" />
                            </div>
                        </div>
                    </section>
                    <section className="up-ip-sec">
                        <p className="up-ip-seclbl">Giảm giá mặt hàng</p>
                        <div className="up-ip-disc">
                            <div className="up-ip-disctog">
                                <button className={discMode === '%' ? 'on' : ''} onClick={() => setItemPop({ ...itemPop, discMode: '%' })}>%</button>
                                <button className={discMode === 'đ' ? 'on' : ''} onClick={() => setItemPop({ ...itemPop, discMode: 'đ' })}>đ</button>
                            </div>
                            <input className="up-ip-discinp" type="number" value={discVal} onChange={(e) => setDisc(e.target.value)} placeholder="0" />
                            <span className="up-ip-discunit">{discMode}</span>
                        </div>
                    </section>
                    {groups.map((g) => {
                        const multi = g.type === 'multiple';
                        const opts = g.options || [];
                        return (
                            <section className="up-ip-sec" key={g.id}>
                                <p className="up-ip-grplbl">{g.name}{multi ? ' (Chọn nhiều)' : ' (Chọn 1)'}</p>
                                <div className={opts.length >= 3 ? 'up-ip-grid4' : 'up-ip-grid2'}>
                                    {opts.map((op) => {
                                        const on = (itemPop.sel[g.id] || []).includes(op.id);
                                        const ap = Number(op.additional_price || 0);
                                        const priceTxt = multi ? fmt(ap) : (ap > 0 ? '+' + fmt(ap) : '0đ');
                                        return (
                                            <div className="up-ip-opt" key={op.id}>
                                                <div className="up-ip-optname">{op.name}</div>
                                                <button className={'up-ip-card up-ip-optcard' + (on ? ' sel' : '')} onClick={() => toggleOpt(g, op)}>{on && <span className="up-ip-corner"><span>✓</span></span>}<span className="up-ip-optprice">{priceTxt}</span></button>
                                            </div>
                                        );
                                    })}
                                </div>
                            </section>
                        );
                    })}
                </div>
                <div className="up-ip-foot">
                    <button className="up-ip-add" onClick={() => { addToCart(p, optIds, itemPop.note, itemPop.qty, itemPop.discPct, itemPop.discAmt, p.price_on_demand ? Number(itemPop.price) || 0 : null); setItemPop(null); }}>THÊM VÀO GIỎ · {fmt(total)}</button>
                </div>
            </div></div>
        );
    };
    const renderCustPop = () => {
        if (!custOpen) return null;
        const canCreate = can('customers.list.create');
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setCustOpen(false); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setCustOpen(false)}>✕</button>
                <h3>Khách hàng của đơn</h3>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Đơn gắn khách sẽ cộng điểm cho khách khi đơn hoàn thành.</p>
                {memberCustomer && <div style={{ fontSize: 13, marginBottom: 10 }}>Khách của đơn này: <b>{memberCustomer.name}</b> · {memberCustomer.member_code || ''} · {Number(memberCustomer.points || 0).toLocaleString('vi-VN')} điểm <button className="up-btn sm" style={{ marginLeft: 8 }} onClick={() => { setMemberCustomer(null); setCustomerName('Khách lẻ'); }}>Để khách lẻ</button></div>}
                <label className="up-lbl">Tìm khách có sẵn (gõ SĐT / tên / mã TV mới hiện gợi ý)</label>
                <input className="up-inp" value={custQuery} onChange={(e) => searchCustomers(e.target.value)} placeholder="Gõ để tìm khách" />
                {custQuery.trim() && custResults.length === 0 && <div style={{ fontSize: 12.5, color: 'var(--ink2)', marginBottom: 10 }}>Không tìm thấy khách — tạo nhanh ở mục dưới.</div>}
                {custResults.map((c) => (
                    <button key={c.id} className="up-opt" style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6 }} onClick={() => { setMemberCustomer(c); setCustomerName(c.name); setCustOpen(false); }}>{c.name} · {c.phone} · {c.member_code || ''}</button>
                ))}
                <label className="up-lbl">Khách mới — tạo nhanh{canCreate ? '' : ' (tài khoản của bạn chưa có quyền tạo khách)'}</label>
                <input className="up-inp" disabled={!canCreate} value={quickAdd.name} onChange={(e) => setQuickAdd({ ...quickAdd, name: e.target.value })} placeholder="Tên khách" />
                <input className="up-inp" disabled={!canCreate} value={quickAdd.phone} onChange={(e) => setQuickAdd({ ...quickAdd, phone: e.target.value })} placeholder="Số điện thoại" />
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minHeight: 44, padding: '6px 0', cursor: canCreate ? 'pointer' : 'default', fontSize: 13, lineHeight: 1.45 }}>
                    <input type="checkbox" disabled={!canCreate} checked={quickAdd.verbal_consent} onChange={(e) => setQuickAdd({ ...quickAdd, verbal_consent: e.target.checked })} style={{ marginTop: 2, width: 18, height: 18, flexShrink: 0 }} />
                    <span>Khách đã đồng ý miệng cho Daybreak lưu tên/SĐT để tích điểm và chăm sóc (bắt buộc để tạo hồ sơ)</span>
                </label>
                <div className="up-arow">
                    <button className="up-btn primary" disabled={!canCreate} onClick={quickAddCustomer}>TẠO & GẮN KHÁCH MỚI</button>
                    <button className="up-btn" onClick={() => setCustOpen(false)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    const saveCtx = async () => {
        if (orderType !== 'delivery') { setCtxOpen(false); return; }
        if (!addr.street.trim() || !addr.ward || !addr.province) { setCtxOpen(false); return; }
        const branch = branches.find((b) => b.id === Number(selectedBranch));
        if (!branch?.latitude || !branch?.longitude) { alert('Chi nhánh chưa có tọa độ để tính phí giao — bổ sung tọa độ chi nhánh trong Admin.'); return; }
        setFeeBusy(true);
        try {
            const g = await axios.get(API + '/online/geocode', { params: { q: [addr.street, addr.ward, addr.province].filter(Boolean).join(', '), street: addr.street, ward: addr.ward, province: addr.province, branch_lat: branch.latitude, branch_lng: branch.longitude } });
            const pt = g.data?.data;
            if (!pt?.lat || !pt?.lng) { alert('Chưa tra được vị trí từ địa chỉ này — kiểm tra lại số nhà / tên đường rồi thử lại.'); return; }
            const cfgRes = await axios.get(API + '/online/ship-config');
            const cfg = cfgRes.data?.data || { base_fee: 20000, base_km: 2, per_km: 6000 };
            const km = haversineKm(Number(branch.latitude), Number(branch.longitude), Number(pt.lat), Number(pt.lng));
            const fee = km <= Number(cfg.base_km) ? Number(cfg.base_fee) : Number(cfg.base_fee) + Math.ceil(km - Number(cfg.base_km)) * Number(cfg.per_km);
            upsertServiceLine('fee', fee);
            setFeeInfo({ km: Math.round(km * 10) / 10, fee });
            setCtxOpen(false);
        } catch { alert('Chưa tra được vị trí từ địa chỉ này — kiểm tra lại số nhà / tên đường rồi thử lại.'); }
        finally { setFeeBusy(false); }
    };
    // Vá đóng popup ngữ cảnh (2026-12-08): chụp trạng thái khi mở — đóng bằng
    // × / bấm ngoài / Esc là HỦY, khôi phục nguyên trạng thái lúc mở (địa chỉ,
    // giờ hẹn, bàn) — chỉ ÁP DỤNG mới giữ thay đổi và tính phí giao.
    // Vá ô giờ hẹn (2026-12-08): text giờ đang gõ dở của ô hẹn giờ tự chế —
    // chỉ chốt vào schedTime khi đủ HH:MM hợp lệ (đúng hợp đồng DateTimeInput).
    const [schedTimeText, setSchedTimeText] = useState('');
    useEffect(() => {
        if (ctxOpen) setSchedTimeText(schedTime && schedTime.includes('T') ? schedTime.split('T')[1] : '');
    }, [ctxOpen]); // eslint-disable-line react-hooks/exhaustive-deps
    const ctxSnapshot = useRef(null);
    useEffect(() => {
        if (ctxOpen) ctxSnapshot.current = { addr: { ...addr }, schedMode, schedTime, selectedTableId };
    }, [ctxOpen]); // eslint-disable-line react-hooks/exhaustive-deps
    const closeCtxCancel = () => {
        const s = ctxSnapshot.current;
        if (s) { setAddr(s.addr); setSchedMode(s.schedMode); setSchedTime(s.schedTime); setSelectedTableId(s.selectedTableId); }
        setCtxOpen(false);
    };
    const renderCtxPop = () => {
        if (!ctxOpen) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) closeCtxCancel(); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => closeCtxCancel()}>✕</button>
                {orderType === 'dine_in' && <>
                    <h3>Chọn bàn</h3>
                    <div className="up-optrow">
                        {tables.map((t) => <button key={t.id} className={'up-opt' + (String(selectedTableId) === String(t.id) ? ' on' : '')} disabled={t.status === 'occupied' && String(selectedTableId) !== String(t.id)} onClick={() => { setSelectedTableId(String(t.id)); setCtxOpen(false); }}>{t.name}{t.status === 'occupied' ? ' (đang phục vụ)' : ''}</button>)}
                    </div>
                </>}
                {orderType === 'delivery' && <>
                    <h3>Địa chỉ giao hàng</h3>
                    <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Bấm ÁP DỤNG: hệ tự tra tọa độ từ địa chỉ, tính phí theo khoảng cách (đúng bậc phí hiện hành) và thêm mặt hàng phí giao vào đơn như một dòng món riêng.</p>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <div style={{ flex: 1 }}><label className="up-lbl">Tỉnh / Thành phố</label><select className="up-sel" value={addr.province} onChange={(e) => onProvince(e.target.value)}><option value="">— Chọn tỉnh —</option>{provinces.map((x) => <option key={x.code} value={x.name}>{x.name}</option>)}</select></div>
                        <div style={{ flex: 1 }}><label className="up-lbl">Phường / Xã</label><select className="up-sel" value={addr.ward} onChange={(e) => setAddr({ ...addr, ward: e.target.value })}><option value="">— Chọn phường —</option>{wards.map((x) => <option key={x.code} value={x.name}>{x.name}</option>)}</select></div>
                    </div>
                    <label className="up-lbl">Số nhà + tên đường</label>
                    <input className="up-inp" value={addr.street} onChange={(e) => setAddr({ ...addr, street: e.target.value })} placeholder="VD: 12 Nguyễn Thái Học" />
                    <label className="up-lbl">SĐT người nhận</label>
                    <input className="up-inp" value={addr.phone} onChange={(e) => setAddr({ ...addr, phone: e.target.value })} placeholder="09xx" />
                    <label className="up-lbl">Ghi chú cho shipper</label>
                    <input className="up-inp" value={addr.note} onChange={(e) => setAddr({ ...addr, note: e.target.value })} placeholder="Ghi chú giao hàng" />
                    {feeLine && <div style={{ fontSize: 13, marginBottom: 10 }}>Phí giao hiện tại trong đơn: <b>{fmt(feeLine.price)}</b>{feeInfo ? ' (' + feeInfo.km + ' km)' : ''} — nhập lại địa chỉ rồi ÁP DỤNG để tính lại.</div>}
                </>}
                {orderType === 'takeaway' && <>
                    <h3>Giờ hẹn lấy</h3>
                    <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Khách đến quầy lấy món theo giờ đã hẹn.</p>
                    <div className="up-optrow">
                        <button className={'up-opt' + (schedMode === 'now' ? ' on' : '')} onClick={() => setSchedMode('now')}>Lấy ngay</button>
                        <button className={'up-opt' + (schedMode === 'at' ? ' on' : '')} onClick={() => setSchedMode('at')}>Hẹn giờ</button>
                    </div>
                    {schedMode === 'at' && (() => {
                        const schedDate = (schedTime || '').split('T')[0] || '';
                        return (
                            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                                <DateInput value={schedDate} className="up-inp" style={{ marginBottom: 0 }}
                                    onChange={(d) => { if (!d) setSchedTime(''); else setSchedTime(d + 'T' + (valid24(schedTimeText) ? schedTimeText : '00:00')); }} />
                                <TimeInput value={schedTimeText} className="up-inp" style={{ marginBottom: 0, width: 96, flexShrink: 0 }}
                                    onChange={(t) => { setSchedTimeText(t); if (schedDate && valid24(t)) setSchedTime(schedDate + 'T' + t); }}
                                    onBlur={() => { const t = valid24(schedTimeText) ? schedTimeText : ''; setSchedTimeText(t); if (schedDate) setSchedTime(schedDate + 'T' + (t || '00:00')); }} />
                            </div>
                        );
                    })()}
                </>}
                <div className="up-arow"><button className="up-btn primary" disabled={feeBusy} onClick={saveCtx}>{feeBusy ? 'Đang tính phí...' : 'ÁP DỤNG'}</button></div>
            </div></div>
        );
    };
    const renderPayPop = () => {
        if (!payOpen) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setPayOpen(false); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setPayOpen(false)}>✕</button>
                <h3>Chọn phương thức thanh toán</h3>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Danh sách do Admin cấu hình · Tổng: <b>{fmt(cartTotal)}</b></p>
                <div className="up-optrow">
                    {(payMethods.length ? payMethods : [{ type: 'cash', name: 'Tiền mặt' }, { type: 'transfer', name: 'Chuyển khoản' }]).map((m) => (
                        <button key={m.type} className={'up-opt' + (paymentMethod === m.type ? ' on' : '')} onClick={() => setPaymentMethod(m.type)}>{m.name}</button>
                    ))}
                </div>
                {paymentMethod === 'cash' && <>
                    <label className="up-lbl">Tiền khách đưa (để trống = đưa đủ)</label>
                    <input className="up-inp" type="number" value={receivedCash} onChange={(e) => setReceivedCash(e.target.value)} placeholder={String(cartTotal)} />
                    <div style={{ fontSize: 13.5, marginBottom: 10 }}>Thừa: <b>{fmt(changeDue)}</b></div>
                </>}
                <div className="up-arow">
                    <button className="up-btn pay" disabled={processing} onClick={doCheckout}>{processing ? 'Đang xử lý...' : 'XÁC NHẬN THANH TOÁN'}</button>
                    <button className="up-btn" disabled={processing} onClick={() => setPayOpen(false)}>Hủy</button>
                </div>
            </div></div>
        );
    };
    const renderHeldDrawer = () => {
        if (!heldOpen) return null;
        return (
            <div className="up-drawer">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h3 style={{ margin: 0 }}>Đơn lưu ({heldOrders.length})</h3><button className="up-btn sm" onClick={() => setHeldOpen(false)}>Đóng</button></div>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)' }}>Chưa trừ kho — trừ khi thanh toán.</p>
                {heldOrders.map((o) => (
                    <div className="up-held" key={o.id}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                            <input type="checkbox" checked={!!heldChecked[o.id]} onChange={(e) => setHeldChecked({ ...heldChecked, [o.id]: e.target.checked })} style={{ width: 18, height: 18 }} />
                            <b>{o.code}</b><span style={{ color: 'var(--ink2)' }}>{TYPE_LABEL[o.order_type] || ''}{o.table_id ? ' · bàn' : ''}</span>
                            <span style={{ marginLeft: 'auto', fontWeight: 800 }}>{fmt(o.total_amount)}</span>
                            <button className="up-btn sm" onClick={() => cancelHeld(o)}>×</button>
                        </div>
                        <div style={{ color: 'var(--ink2)', fontSize: 12.5, margin: '4px 0' }}>{(o.items || []).map((it) => it.quantity + '× ' + it.product_name).join(' · ')}</div>
                        <div className="up-arow">
                            <button className="up-btn sm primary" onClick={() => resumeHeld(o)}>Nạp lại giỏ để sửa / Thanh toán</button>
                            <button className="up-btn sm danger" onClick={() => cancelHeld(o)}>Hủy</button>
                        </div>
                    </div>
                ))}
                <button className="up-btn pay" style={{ width: '100%' }} onClick={mergeHeld}>GỘP CÁC ĐƠN ĐÃ CHỌN</button>
            </div>
        );
    };
    const renderCreate = () => (
        <div className="up-menu">
            <div className="up-cats">
                <button className="up-backbtn" onClick={() => setScreen('orders')}>← Đơn hàng</button>
                <button className={activeCat === 'all' ? 'on' : ''} onClick={() => setActiveCat('all')}>Tất cả</button>
                {menuCats.map((c) => <button key={c.id} className={activeCat === c.id ? 'on' : ''} onClick={() => setActiveCat(c.id)}>{c.name}</button>)}
                <div style={{ marginTop: 'auto', paddingTop: 10, color: 'var(--ink2)', fontSize: 12.5, fontWeight: 700 }}>Giá theo kênh {effChannelShortName}</div>
            </div>
            <div className="up-main">
                <input className="up-search" value={prodSearch} onChange={(e) => setProdSearch(e.target.value)} placeholder="Tìm món..." />
                <div className="up-pgrid">
                    {visibleProducts.map((p) => { const rp = resolvePrice(p, effChannel); return (
                        <button key={p.id} className="up-prod" onClick={() => openProduct(p)}>
                            <span className="img">
                                {p.image_url ? <img className="ph" src={p.image_url} alt="" loading="lazy" /> : <img className="lg" src={ksunLogo} alt="" />}
                                <span className="ptag">{p.price_on_demand ? 'Giá khi chọn' : <>{fmt(rp.price)}{rp.price !== Number(p.base_price || 0) && <> · <s style={{ opacity: .7, fontWeight: 600 }}>{fmt(p.base_price)}</s></>}</>}</span>
                                {cartQtyOf(p.id) > 0 && <span className="qtyb">{cartQtyOf(p.id)}</span>}
                                {(p.option_groups || []).length > 0 && <span className="otag">Có tùy chọn</span>}
                            </span>
                            <span className="nm2">{p.name}</span>
                        </button>
                    ); })}
                </div>
                {visibleProducts.length === 0 && <div className="up-empty">Không có món nào khớp.</div>}
            </div>
            <div className="up-cart">
                <div className="up-cart-head">
                    <div style={{ display: 'flex', gap: 8 }}>
                        <button className="up-btn sm" onClick={() => setCustOpen(true)}>••• {memberCustomer ? 'Khách: ' + memberCustomer.name : 'Khách lẻ'}{memberCustomer ? ' ●' : ''}</button>
                        <select className="up-sel up-chsel" aria-label="Kênh bán hàng" value={effChannel} disabled={!!lockedChannel} onChange={(e) => changeChannel(e.target.value)}>
                            {channelOptions.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                            {lockedChannel && !channelOptions.some((c) => c.code === lockedChannel) && <option value={lockedChannel}>{effChannelName}</option>}
                        </select>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <select className="up-sel" value={orderType} onChange={(e) => { const v = e.target.value; setOrderType(v); if (v !== 'delivery') { upsertServiceLine('fee', 0); setFeeInfo(null); } }} aria-label="Loại đơn">
                            <option value="dine_in">Ăn tại bàn</option>
                            <option value="takeaway">Mang về</option>
                            <option value="delivery">Giao hàng</option>
                        </select>
                        <button className="up-btn sm" onClick={() => setCtxOpen(true)}>{orderType === 'dine_in' ? 'Chọn bàn' + (selectedTableId ? ': ' + (tables.find((t) => String(t.id) === String(selectedTableId))?.name || '') : '') : orderType === 'delivery' ? 'Địa chỉ giao' : 'Giờ hẹn lấy'}</button>
                    </div>
                </div>
                {resuming && <div style={{ padding: '8px 12px', background: '#4A3510', color: '#FFC95C', fontSize: 12.5, fontWeight: 700 }}>Đang sửa đơn lưu {resuming.code} — thanh toán giữ mã nếu không đổi nội dung. <button className="up-btn sm" onClick={resetCart}>Bỏ</button></div>}
                {chNote && <div style={{ padding: '8px 12px', background: '#4A3510', color: '#FFC95C', fontSize: 12.5, fontWeight: 700 }}>{chNote}</div>}
                <div className="up-cart-items">
                    {cart.length === 0 && <div className="up-empty">Giỏ trống — chọn món ở lưới bên trái.</div>}
                    {cart.map((i) => (
                        <div className="up-cline" key={i.key}>
                            <div className="r1"><span>{i.name}</span><span>{fmt(lineNet(i))}</span></div>
                            {i.optionsText && i.optionsText.split(' • ').map((op, ix) => <div className="opt" key={ix}>+ {op}</div>)}
                            {i.customNote && <div className="opt">Ghi chú: {i.customNote}</div>}
                            {i.itemDiscount > 0 && <div className="opt">Giảm món: −{fmt(i.itemDiscount)}</div>}
                            {i.service ? <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                                <span style={{ color: 'var(--ink2)', fontSize: 12.5 }}>{i.note}{i.service === 'fee' && feeInfo ? ' · ' + feeInfo.km + ' km' : ''}</span>
                                <button className="up-btn sm danger" onClick={() => { upsertServiceLine(i.service, 0); if (i.service === 'fee') setFeeInfo(null); }}>Gỡ dòng</button>
                            </div> : <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                                <span style={{ color: 'var(--ink2)', fontSize: 12.5 }}>{fmt(i.price)}/món · giá {effChannelShortName}</span>
                                <span className="up-step"><button onClick={() => setCart(cart.map((x) => x.key === i.key ? { ...x, quantity: x.quantity - 1 } : x).filter((x) => x.quantity > 0))}>−</button><span style={{ minWidth: 24, textAlign: 'center', fontWeight: 800 }}>{i.quantity}</span><button onClick={() => setCart(cart.map((x) => x.key === i.key ? { ...x, quantity: x.quantity + 1 } : x))}>+</button></span>
                            </div>}
                        </div>
                    ))}
                </div>
                <div className="up-cart-foot">
                    <div className="up-tot2" style={{ margin: 0 }}>
                        <div className="cell"><span className="t">🧾 TẠM TÍNH</span><span className="v">{fmt(cartSubtotal)}</span></div>
                        <button className="cell act" style={isPartnerChannel ? { opacity: .45, cursor: 'not-allowed' } : undefined} onClick={() => { if (!isPartnerChannel) setPromoOpen(true); }}><span className="t">🎟 KHUYẾN MÃI · Chọn</span><span className="v">{manualDisc > 0 ? '0đ' : programDisc > 0 ? '−' + fmt(programDisc) : '0đ'}</span><span className="sub">{isPartnerChannel ? '🔒 Bị khóa ở kênh đối tác' : manualDisc > 0 ? 'Đã thay bằng chiết khấu tay' : selectedPromoId ? (eligiblePromos.find((x) => x.id === selectedPromoId)?.name || 'Đã chọn KM') : appliedVoucher ? 'Voucher ' + appliedVoucher.code : 'Chưa chọn — bấm để chọn'}</span></button>
                        <button className="cell act" onClick={() => { setSurInput(surLine ? String(surLine.price) : ''); setSurOpen(true); }}><span className="t">➕ PHỤ THU · Nhập</span><span className="v">{surLine ? fmt(surLine.price) : '0đ'}</span><span className="sub">{surLine ? 'Khoản thu thêm của quán' : 'Chưa có — bấm để nhập'}</span></button>
                        <button className="cell act" onClick={() => setDiscOpen(true)}><span className="t">💸 CHIẾT KHẤU · Nhập tay</span><span className="v">{manualDisc > 0 ? '−' + fmt(manualDisc) : '0đ'}</span><span className="sub">{discType === 'percent' && discValue ? 'Giảm ' + discValue + '%' : discType === 'amount' && discValue ? 'Giảm số tiền' : 'Bấm để nhập % hoặc số tiền'}</span></button>
                    </div>
                    {isPartnerChannel && <div style={{ marginTop: 8, padding: '8px 10px', background: '#4A3510', color: '#FFC95C', borderRadius: 2, fontSize: 12.5, fontWeight: 700 }}>Kênh đối tác: không áp KM tự động — giảm giá app nhập tay ở ô Chiết khấu</div>}
                    <div className="up-grand" style={{ margin: '10px 0' }}><span>Tổng cộng</span><span className="v">{fmt(cartTotal)}</span></div>
                    <button className="up-dettoggle" onClick={() => setCartDetailOpen(!cartDetailOpen)}>Chi tiết — thông tin đơn · tiền khách đưa <span>{cartDetailOpen ? '▴' : '▾'}</span></button>
                    {cartDetailOpen && (
                        <div className="up-detbox">
                            <div>Loại đơn: <b>{TYPE_LABEL[orderType]}</b>{orderType === 'dine_in' && selectedTableId ? ' · ' + (tables.find((t) => String(t.id) === String(selectedTableId))?.name || '') : ''}{orderType === 'takeaway' && schedMode === 'at' && schedTime ? ' · Hẹn lấy ' + schedTime.slice(11, 16) : ''}</div>
                            <div>Khách: <b>{memberCustomer ? memberCustomer.name : 'Khách lẻ'}</b></div>
                            <label className="up-lbl" style={{ marginTop: 8 }}>Tiền khách đưa (để trống = đưa đủ)</label>
                            <input className="up-inp" type="number" value={receivedCash} onChange={(e) => setReceivedCash(e.target.value)} placeholder={String(cartTotal)} />
                            {Number(receivedCash) > 0 && <div style={{ fontSize: 13.5 }}>Thừa: <b>{fmt(changeDue)}</b></div>}
                        </div>
                    )}
                    <div className="up-arow">
                        <button className="up-btn save" disabled={!cart.length || processing} onClick={doSaveHold}>LƯU ĐƠN</button>
                        <button className="up-btn pay" disabled={!cart.length || processing} onClick={() => setPayOpen(true)}>THANH TOÁN</button>
                    </div>
                    <button className="up-btn" style={{ width: '100%', marginTop: 8 }} onClick={() => setHeldOpen(true)}>Đơn lưu ({heldOrders.length})</button>
                </div>
            </div>
        </div>
    );
    const renderPromoPop = () => {
        if (!promoOpen) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setPromoOpen(false); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setPromoOpen(false)}>✕</button>
                <h3>Chọn khuyến mại</h3>
                {manualDisc > 0 && <div style={{ background: '#4A3510', color: '#FFC95C', borderRadius: 2, padding: '8px 10px', fontSize: 12.5, fontWeight: 700, marginBottom: 10 }}>Đang có chiết khấu tay −{fmt(manualDisc)} — chọn khuyến mại/voucher sẽ BỎ chiết khấu tay (luật thay thế).</div>}
                <label className="up-lbl">Khuyến mại đủ điều kiện</label>
                <div className="up-optrow">
                    <button className={'up-opt' + (!selectedPromoId ? ' on' : '')} onClick={() => setSelectedPromoId(null)}>Không áp dụng</button>
                    {eligiblePromos.map((x) => <button key={x.id} className={'up-opt' + (selectedPromoId === x.id ? ' on' : '')} onClick={() => { setSelectedPromoId(x.id); clearManualDisc(); }}>{x.name} — giảm {fmt(x.discount)}</button>)}
                </div>
                <label className="up-lbl">Mã voucher</label>
                <div style={{ display: 'flex', gap: 8 }}>
                    <input className="up-inp" style={{ flex: 1 }} value={voucherInput} onChange={(e) => setVoucherInput(e.target.value)} placeholder="Nhập mã voucher" />
                    <button className="up-btn sm" onClick={applyVoucher}>Áp dụng</button>
                </div>
                {appliedVoucher && <div style={{ fontSize: 13, marginBottom: 10 }}>Đang áp voucher <b>{appliedVoucher.code}</b> — giảm hiển thị {fmt(voucherDisc)} <button className="up-btn sm" onClick={() => setAppliedVoucher(null)}>Xóa KM & voucher</button></div>}
                <div className="up-arow"><button className="up-btn primary" onClick={() => setPromoOpen(false)}>XONG</button></div>
            </div></div>
        );
    };
    const renderSurPop = () => {
        if (!surOpen) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setSurOpen(false); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setSurOpen(false)}>✕</button>
                <h3>Phụ thu</h3>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Khoản thu thêm của quán cho đơn này — vào đơn thành dòng riêng "Phí dịch vụ · Phụ thu", tính vào doanh thu quán.</p>
                <label className="up-lbl">Số tiền phụ thu (đ)</label>
                <input className="up-inp" type="number" value={surInput} onChange={(e) => setSurInput(e.target.value)} placeholder="VD: 10000" />
                <div className="up-arow">
                    <button className="up-btn pay" onClick={() => { upsertServiceLine('surcharge', Number(surInput) || 0); setSurOpen(false); }}>ÁP DỤNG</button>
                    {surLine && <button className="up-btn danger" onClick={() => { upsertServiceLine('surcharge', 0); setSurOpen(false); }}>Xóa phụ thu</button>}
                    <button className="up-btn" onClick={() => setSurOpen(false)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    const renderDiscPop = () => {
        if (!discOpen) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setDiscOpen(false); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setDiscOpen(false)}>✕</button>
                <h3>Chiết khấu tay</h3>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Giảm giá nhập tay cho đơn này — tính như một dòng giảm riêng, tách bạch với dòng Khuyến mại.</p>
                {manualDisc <= 0 && (selectedPromoId || appliedVoucher) && <div style={{ background: '#4A3510', color: '#FFC95C', borderRadius: 2, padding: '8px 10px', fontSize: 12.5, fontWeight: 700, marginBottom: 10 }}>Đơn đang áp khuyến mại/voucher — nhập chiết khấu tay sẽ THAY THẾ khuyến mại/voucher (luật thay thế).</div>}
                <label className="up-lbl">Kiểu chiết khấu</label>
                <div className="up-optrow">
                    <button className={'up-opt' + (discType === 'none' ? ' on' : '')} onClick={() => setDiscType('none')}>Không CK</button>
                    <button className={'up-opt' + (discType === 'percent' ? ' on' : '')} onClick={() => setDiscType('percent')}>Theo %</button>
                    <button className={'up-opt' + (discType === 'amount' ? ' on' : '')} onClick={() => setDiscType('amount')}>Theo số tiền</button>
                </div>
                {discType !== 'none' && <><label className="up-lbl">{discType === 'percent' ? 'Phần trăm giảm (%)' : 'Số tiền giảm (đ)'}</label><input className="up-inp" type="number" value={discValue} onChange={(e) => { setDiscValue(e.target.value); if (Number(e.target.value) > 0) { setSelectedPromoId(null); setAppliedVoucher(null); } }} placeholder={discType === 'percent' ? 'VD: 10' : 'VD: 20000'} /></>}
                {manualDisc > 0 && <div style={{ fontSize: 13.5, margin: '8px 0' }}>Đang giảm: <b>−{fmt(manualDisc)}</b></div>}
                <div className="up-arow">
                    <button className="up-btn primary" onClick={() => setDiscOpen(false)}>XONG</button>
                    <button className="up-btn" onClick={() => { setDiscType('none'); setDiscValue(''); }}>Xóa chiết khấu</button>
                </div>
            </div></div>
        );
    };
    const renderTables = () => {
        const occOrders = orders.filter((o) => o.order_type === 'dine_in' && o.table_id && !['completed', 'cancelled'].includes(o.status));
        return (
            <div className="up-main">
                <div className="up-tables">
                    {tables.map((t) => {
                        const occ = occOrders.filter((o) => Number(o.table_id) === Number(t.id));
                        const total = occ.reduce((s, o) => s + Number(o.total_amount || 0), 0);
                        return (
                            <button key={t.id} className={'up-table' + (occ.length ? ' occ' : '')} onClick={() => { if (occ.length) { setSelectedId(occ[0].id); setScreen('orders'); } else { setOrderType('dine_in'); setSelectedTableId(String(t.id)); setScreen('create'); } }}>
                                <span className="nm">{t.name}</span>
                                <span style={{ fontSize: 12.5, color: 'var(--ink2)' }}>{occ.length ? occ.length + ' đơn đang phục vụ · ' + occ.map((o) => o.code).join(', ') : 'Trống — bấm để tạo đơn'}</span>
                                {occ.length > 0 && <span style={{ fontWeight: 800 }}>{fmt(total)}</span>}
                            </button>
                        );
                    })}
                </div>
                {tables.length === 0 && <div className="up-empty">Chi nhánh chưa có bàn nào.</div>}
            </div>
        );
    };
    const renderDonePop = () => {
        if (!lastDone) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setLastDone(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setLastDone(null)}>✕</button>
                <h3>Đã thanh toán — {lastDone.code}</h3>
                <p style={{ fontSize: 13.5 }}>Tổng: <b>{fmt(lastDone.total)}</b>. In bill ngay cho khách?</p>
                <div className="up-arow">
                    <button className="up-btn primary" onClick={() => { if (lastDone.order) printBill(lastDone.order); setLastDone(null); }}>🖨 IN BILL</button>
                    <button className="up-btn" onClick={() => { if (lastDone.order) printLabels(lastDone.order); setLastDone(null); }}>🏷 IN TEM</button>
                    <button className="up-btn" onClick={() => setLastDone(null)}>Đóng</button>
                </div>
            </div></div>
        );
    };

    // ===== Lát 3: Màn pha chế + giao hàng + tách/gộp =====
    const [kdsOrders, setKdsOrders] = useState([]);
    const [kdsSel, setKdsSel] = useState({}); // orderId -> {itemId: true}
    const [carrierAvailable, setCarrierAvailable] = useState(false);
    const [splitOpen, setSplitOpen] = useState(false);
    const [splitQty, setSplitQty] = useState({});
    const [mergeOpen, setMergeOpen] = useState(false);
    const [mergeChecked, setMergeChecked] = useState({});
    const [quotePop, setQuotePop] = useState(null); // {order, quote, err, loading}
    const [failPop, setFailPop] = useState(null); // order đang báo giao thất bại
    const [failReason, setFailReason] = useState('');
    const kdsSeenRef = useRef(null);
    const audioRef = useRef(null);

    const loadKds = useCallback(async () => {
        if (!selectedBranch) return;
        try {
            const res = await axios.get(API + '/kds/orders', { params: { branch_id: selectedBranch } });
            const list = res.data?.data || [];
            setKdsOrders(list);
            // Chuông đơn mới chờ pha (mẫu KdsScreen: 1 AudioContext chung, lượt đầu không kêu)
            const waitIds = list.filter((o) => ['pending', 'pending_payment'].includes(o.status)).map((o) => o.id);
            if (kdsSeenRef.current === null) { kdsSeenRef.current = new Set(waitIds); return; }
            const fresh = waitIds.filter((id) => !kdsSeenRef.current.has(id));
            waitIds.forEach((id) => kdsSeenRef.current.add(id));
            if (fresh.length) {
                try {
                    if (!audioRef.current) audioRef.current = new (window.AudioContext || window.webkitAudioContext)();
                    const ctx = audioRef.current;
                    if (ctx.state === 'suspended') ctx.resume();
                    const osc = ctx.createOscillator(); const gain = ctx.createGain();
                    osc.connect(gain); gain.connect(ctx.destination);
                    osc.frequency.value = 880; gain.gain.value = 0.12;
                    osc.start(); osc.stop(ctx.currentTime + 0.35);
                } catch { /* trình duyệt chặn âm thanh — bỏ qua */ }
            }
        } catch { /* giữ bảng cũ */ }
    }, [selectedBranch]);
    useEffect(() => { if (screen === 'kitchen') { loadKds(); const t = setInterval(loadKds, 10000); return () => clearInterval(t); } }, [screen, loadKds]);
    useEffect(() => {
        axios.get(API + '/delivery/config').then((res) => {
            const providers = res.data?.data?.providers || {};
            setCarrierAvailable(Object.values(providers).some((x) => x && x.enabled && x.configured));
        }).catch(() => {});
    }, []);

    const doSplit = async () => {
        const o = selected; if (!o) return;
        const items = Object.entries(splitQty).filter(([, q]) => Number(q) > 0).map(([itemId, q]) => ({ order_item_id: Number(itemId), quantity: Number(q) }));
        if (!items.length) return alert('Chưa chọn món nào để tách.');
        try {
            const res = await axios.post(`${API}/orders/${o.id}/split`, { items });
            if (res.data?.success) { alert('Đã tách thành đơn mới ' + (res.data?.data?.new_order?.code || '')); setSplitOpen(false); setSplitQty({}); load(); loadKds(); }
            else alert(res.data?.message || 'Tách đơn thất bại.');
        } catch (e) { alert(e.response?.data?.message || 'Tách đơn thất bại.'); }
    };
    const doMerge = async () => {
        const o = selected; if (!o) return;
        const others = Object.keys(mergeChecked).filter((k) => mergeChecked[k]).map(Number);
        if (!others.length) return alert('Chưa chọn đơn nào để gộp vào.');
        if (!window.confirm('Gộp ' + others.length + ' đơn vào đơn ' + o.code + '? Đơn bị gộp sẽ hủy không hoàn kho.')) return;
        try {
            const res = await axios.post(API + '/orders/merge', { target_order_id: o.id, order_ids: [o.id, ...others] });
            if (res.data?.success) { alert(res.data.message || 'Đã gộp đơn.'); setMergeOpen(false); setMergeChecked({}); load(); }
            else alert(res.data?.message || 'Gộp đơn thất bại.');
        } catch (e) { alert(e.response?.data?.message || 'Gộp đơn thất bại.'); }
    };
    const deliveryAction = async (o, action, body) => {
        try {
            const res = await axios.post(`${API}/orders/${o.id}/delivery/${action}`, body || {});
            if (res.data?.success) { load(); return true; }
            alert(res.data?.message || 'Thao tác giao hàng thất bại.'); return false;
        } catch (e) { alert(e.response?.data?.message || 'Thao tác giao hàng thất bại.'); return false; }
    };
    const openQuote = async (o) => {
        setQuotePop({ order: o, quote: null, err: '', loading: true });
        try {
            const res = await axios.post(`${API}/orders/${o.id}/delivery/quote`);
            if (res.data?.success) setQuotePop({ order: o, quote: res.data.data, err: '', loading: false });
            else setQuotePop({ order: o, quote: null, err: res.data?.message || 'Không báo được phí', loading: false });
        } catch (e) { setQuotePop({ order: o, quote: null, err: e.response?.data?.message || 'Không báo được phí', loading: false }); }
    };

    // ===== Lát 3: render Màn pha chế + khối giao hàng + tách/gộp =====
    const DELIV_STEPS = [['driver_assigned', 'Đã gán tài xế'], ['delivering', 'Đang giao'], ['arrived', 'Đã tới'], ['delivered', 'Đã giao']];
    const renderDeliveryBlock = (o) => {
        if (o.order_type !== 'delivery' || ['completed', 'cancelled'].includes(o.status)) return null;
        const st = o.delivery_status || '';
        const stepIdx = DELIV_STEPS.findIndex(([k]) => k === st);
        return (
            <div className="up-deliv">
                <h4>🛵 Giao hàng {o.delivery_provider ? '· ' + (o.delivery_provider === 'manual' ? 'Quán Tự Đặt' : o.delivery_provider) : ''} {st ? '· ' + ((AX_DLV[st] || [])[0] || st) : ''}</h4>
                {o.delivery_provider === 'manual' && (
                    <div className="up-steps">
                        {DELIV_STEPS.map(([k, l], ix) => <span key={k} className={'up-stepdot' + (ix < stepIdx || st === 'delivered' ? ' done' : ix === stepIdx ? ' cur' : '')}>{l}</span>)}
                    </div>
                )}
                {!o.delivery_provider && (
                    <div className="up-arow">
                        {carrierAvailable && <button className="up-btn sm primary" disabled={!can('orders.edit')} onClick={() => openQuote(o)}>Đặt qua hãng</button>}
                        <button className="up-btn sm" disabled={!can('orders.edit')} onClick={() => deliveryAction(o, 'manual/start')}>Quán Tự Đặt</button>
                    </div>
                )}
                {o.delivery_provider === 'manual' && st !== 'delivered' && st !== 'failed' && (
                    <div className="up-arow">
                        {st === '' && <button className="up-btn sm primary" onClick={() => deliveryAction(o, 'manual/advance', { to: 'driver_assigned' })}>Đã gán tài xế</button>}
                        {st === 'driver_assigned' && <button className="up-btn sm primary" onClick={() => deliveryAction(o, 'manual/advance', { to: 'delivering' })}>Bắt đầu giao</button>}
                        {st === 'delivering' && <button className="up-btn sm primary" onClick={() => deliveryAction(o, 'manual/advance', { to: 'arrived' })}>Đã tới nơi</button>}
                        {st === 'arrived' && <button className="up-btn sm accent" onClick={() => deliveryAction(o, 'manual/advance', { to: 'delivered' })}>Đã giao xong</button>}
                        <button className="up-btn sm danger" onClick={() => { setFailReason(''); setFailPop(o); }}>Báo giao thất bại</button>
                    </div>
                )}
                {o.delivery_provider && o.delivery_provider !== 'manual' && (
                    <div className="up-arow">
                        <span style={{ fontSize: 12.5, color: 'var(--ink2)' }}>Đang chạy qua hãng — trạng thái tự cập nhật.</span>
                        <button className="up-btn sm" onClick={() => { if (window.confirm('Chuyển đơn sang Quán Tự Đặt?')) deliveryAction(o, 'to-manual'); }}>Chuyển Quán Tự Đặt</button>
                    </div>
                )}
                {st === 'failed' && <div style={{ fontSize: 12.5, color: '#FF9D94' }}>Giao thất bại{o.delivery_fail_reason ? ': ' + o.delivery_fail_reason : ''} — xử lý lại với khách.</div>}
            </div>
        );
    };
    const renderQuotePop = () => {
        if (!quotePop) return null;
        const q = quotePop.quote;
        const rows = [];
        if (q) {
            const src = q.quotes || q.providers || q.fees || [];
            (Array.isArray(src) ? src : Object.entries(src).map(([k, v]) => ({ provider: k, ...(typeof v === 'object' ? v : { fee: v }) }))).forEach((r) => rows.push(r));
        }
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setQuotePop(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setQuotePop(null)}>✕</button>
                <h3>Đặt giao qua hãng — {quotePop.order.code}</h3>
                {quotePop.loading && <p>Đang báo phí...</p>}
                {quotePop.err && <div className="warn">{quotePop.err}</div>}
                {q && rows.length === 0 && <p style={{ fontSize: 13 }}>Không có hãng nào báo được phí cho đơn này.</p>}
                {rows.map((r, ix) => (
                    <div key={ix} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dashed var(--line)', padding: '8px 0', fontSize: 13.5 }}>
                        <span><b>{r.provider || r.name || 'Hãng'}</b>{r.eta_minutes ? ' · ~' + r.eta_minutes + ' phút' : ''}</span>
                        <span style={{ fontWeight: 800 }}>{r.fee != null ? fmt(r.fee) : (r.error || '—')}</span>
                    </div>
                ))}
                <div className="up-arow" style={{ marginTop: 10 }}>
                    <button className="up-btn primary" onClick={async () => { const ok = await deliveryAction(quotePop.order, 'book'); if (ok) setQuotePop(null); }}>ĐẶT GIAO HÀNG</button>
                    <button className="up-btn" onClick={() => setQuotePop(null)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    const renderFailPop = () => {
        if (!failPop) return null;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setFailPop(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setFailPop(null)}>✕</button>
                <h3>Báo giao thất bại — {failPop.code}</h3>
                <label className="up-lbl">Lý do (bắt buộc)</label>
                <input className="up-inp" value={failReason} onChange={(e) => setFailReason(e.target.value)} placeholder="VD: khách không nghe máy" />
                <div className="up-arow">
                    <button className="up-btn danger" disabled={!failReason.trim()} onClick={async () => { const ok = await deliveryAction(failPop, 'manual/advance', { to: 'failed', reason: failReason.trim() }); if (ok) setFailPop(null); }}>XÁC NHẬN BÁO THẤT BẠI</button>
                    <button className="up-btn" onClick={() => setFailPop(null)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    const renderSplitPop = () => {
        if (!splitOpen || !selected) return null;
        const o = selected;
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setSplitOpen(false); }}><div className="up-modal" style={{ maxWidth: 480 }}><button className="up-modal-x" aria-label="Đóng" onClick={() => setSplitOpen(false)}>✕</button>
                <h3>Tách đơn — {o.code}</h3>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Chọn số lượng từng món chuyển sang đơn mới (cùng bàn/loại đơn, không trừ kho lại).</p>
                {(o.items || []).map((it) => (
                    <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px dashed var(--line)', fontSize: 13.5 }}>
                        <span>{it.product_name} (có {it.quantity})</span>
                        <span className="up-step"><button onClick={() => setSplitQty({ ...splitQty, [it.id]: Math.max(0, (splitQty[it.id] || 0) - 1) })}>−</button><span style={{ minWidth: 24, textAlign: 'center', fontWeight: 800 }}>{splitQty[it.id] || 0}</span><button onClick={() => setSplitQty({ ...splitQty, [it.id]: Math.min(it.quantity, (splitQty[it.id] || 0) + 1) })}>+</button></span>
                    </div>
                ))}
                <div className="up-arow" style={{ marginTop: 10 }}>
                    <button className="up-btn primary" onClick={doSplit}>TÁCH ĐƠN</button>
                    <button className="up-btn" onClick={() => setSplitOpen(false)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    const renderMergePop = () => {
        if (!mergeOpen || !selected) return null;
        const cands = orders.filter((x) => x.id !== selected.id && !['completed', 'cancelled', 'held'].includes(x.status));
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setMergeOpen(false); }}><div className="up-modal" style={{ maxWidth: 480 }}><button className="up-modal-x" aria-label="Đóng" onClick={() => setMergeOpen(false)}>✕</button>
                <h3>Gộp đơn vào {selected.code}</h3>
                <p style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 0 }}>Đơn bị gộp sẽ hủy không hoàn kho; đơn đích giữ nguyên mã.</p>
                {cands.length === 0 && <p style={{ fontSize: 13 }}>Không có đơn nào khác đang hoạt động để gộp.</p>}
                {cands.map((x) => (
                    <label key={x.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '7px 0', borderBottom: '1px dashed var(--line)', fontSize: 13.5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={!!mergeChecked[x.id]} onChange={(e) => setMergeChecked({ ...mergeChecked, [x.id]: e.target.checked })} style={{ width: 18, height: 18 }} />
                        <b>{x.code}</b><span>{TYPE_LABEL[x.order_type] || ''}</span><span style={{ marginLeft: 'auto', fontWeight: 700 }}>{fmt(x.total_amount)}</span>
                    </label>
                ))}
                <div className="up-arow" style={{ marginTop: 10 }}>
                    <button className="up-btn primary" onClick={doMerge}>GỘP ĐƠN</button>
                    <button className="up-btn" onClick={() => setMergeOpen(false)}>Đóng</button>
                </div>
            </div></div>
        );
    };
    const renderKitchenCard = (o, col) => {
        const paidLike = PAID_LIKE.includes(o.payment_status);
        const sel = kdsSel[o.id] || {};
        const selIds = Object.keys(sel).filter((k) => sel[k]).map(Number);
        const late = elapsedMin(o.created_at) >= 10 && col === 'wait';
        const printSel = () => { const items = selIds.length ? (o.items || []).filter((it) => selIds.includes(it.id)) : (o.items || []); printLabels({ ...o, items }); };
        return (
            <div className="up-kcard" key={o.id}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="code">{o.code}</span>
                    <span className="up-chip">{CHANNEL_LABEL[o.online_channel] || o.online_channel}</span>
                    <span className="up-chip">{TYPE_LABEL[o.order_type] || o.order_type}{o.table?.name ? ' · ' + o.table.name : ''}</span>
                    <span className={'up-chip' + (paidLike ? ' st-pay' : '')}>{PAY_LABEL[o.payment_status] || o.payment_status}</span>
                    <span className={late ? 'up-late' : ''} style={{ marginLeft: 'auto', fontSize: 13 }}>⏱ {elapsedText(o.created_at)}</span>
                </div>
                <div style={{ margin: '6px 0' }}>
                    {(o.items || []).map((it) => (
                        <label className="up-kitem" key={it.id}>
                            <input type="checkbox" checked={!!sel[it.id]} onChange={(e) => setKdsSel({ ...kdsSel, [o.id]: { ...sel, [it.id]: e.target.checked } })} />
                            <span><b>{it.quantity}×</b> {it.product_name}{optionsText(it) && <span className="opt"> — {optionsText(it)}</span>}{it.note && <><br /><span className="up-warnote">{it.note}</span></>}</span>
                        </label>
                    ))}
                </div>
                {o.note && <div style={{ fontSize: 12.5, marginBottom: 6 }}>Ghi chú đơn: <span className="up-warnote">{o.note}</span></div>}
                <div className="up-arow">
                    {col === 'wait' && !paidLike && <button className="up-btn accent" disabled={!can('orders.edit')} onClick={() => confirmPay(o)}>NHẬN TIỀN & PHA</button>}
                    {col === 'wait' && paidLike && <button className="up-btn primary" disabled={!can('orders.edit')} onClick={() => setStatus(o, 'processing')}>BẮT ĐẦU PHA</button>}
                    {col === 'making' && <button className="up-btn accent" disabled={!can('orders.edit')} onClick={() => setStatus(o, 'ready')}>HOÀN THÀNH PHA</button>}
                    {col === 'wait' && <button className="up-btn danger" disabled={!can('orders.edit')} onClick={() => { setSelectedId(o.id); setReasonCode(''); setReasonText(''); setModal({ kind: 'reject' }); setScreen('orders'); }}>Từ chối</button>}
                </div>
                <div className="up-arow" style={{ marginTop: 6 }}>
                    <button className="up-btn sm" onClick={printSel}>In tem{selIds.length ? ' (' + selIds.length + ' món chọn)' : ''}</button>
                    <button className="up-btn sm" onClick={() => printBill(o)}>In bill</button>
                    <button className="up-btn sm" disabled={!o.can_undo_payment || !can('orders.edit')} onClick={() => { setSelectedId(o.id); setReasonCode(''); setReasonText(''); setModal({ kind: 'undo' }); setScreen('orders'); }}>Hoàn tác</button>
                </div>
            </div>
        );
    };
    const renderKitchen = () => {
        const wait = kdsOrders.filter((o) => ['pending', 'pending_payment'].includes(o.status));
        const making = kdsOrders.filter((o) => ['processing', 'confirmed'].includes(o.status));
        return (
            <div className="up-kitchen">
                <div className="up-kcol"><h3>CHỜ PHA ({wait.length})</h3>{wait.length === 0 && <div className="up-empty">Không có đơn chờ.</div>}{wait.map((o) => renderKitchenCard(o, 'wait'))}</div>
                <div className="up-kcol"><h3>ĐANG PHA ({making.length})</h3>{making.length === 0 && <div className="up-empty">Không có đơn đang pha.</div>}{making.map((o) => renderKitchenCard(o, 'making'))}</div>
            </div>
        );
    };

    // ===== Bản kết ca (spec mục 4): bảng dùng chung modal Kết ca + xem lại sau chốt =====
    const fmtDur = (mins) => mins == null ? '—' : Math.floor(mins / 60) + 'g ' + String(mins % 60).padStart(2, '0') + 'p';
    const renderShiftSummary = (s) => {
        if (!s) return <div className="up-empty">Chưa có số liệu ca.</div>;
        const c = s.cash || {};
        const diff = c.difference;
        return (
            <div>
                <div className="up-kv"><span className="k">Chi nhánh</span><span className="v">{s.info?.branch_name || branchChip}</span></div>
                <div className="up-kv"><span className="k">Chủ ca</span><span className="v">{s.info?.cashier_name || '—'}</span></div>
                <div className="up-kv"><span className="k">Mở ca</span><span className="v">{s.info?.opened_at ? fmtTime(s.info.opened_at) + ' · ' + new Date(String(s.info.opened_at).replace(' ', 'T')).toLocaleDateString('vi-VN') : '—'}</span></div>
                {s.info?.closed_at && <div className="up-kv"><span className="k">Chốt ca</span><span className="v">{fmtTime(s.info.closed_at)} · {new Date(String(s.info.closed_at).replace(' ', 'T')).toLocaleDateString('vi-VN')} (ca {fmtDur(s.info.duration_minutes)})</span></div>}
                <div className="up-sumh">Doanh số theo kênh bán — {s.total_orders} đơn · {fmt(s.total_amount)}</div>
                <table className="up-sumtbl"><thead><tr><th>Kênh</th><th className="r">Số đơn</th><th className="r">Doanh số</th></tr></thead>
                    <tbody>
                        {(s.by_channel || []).map((r) => <tr key={r.channel}><td>{r.label}</td><td className="r">{r.orders}</td><td className="r">{fmt(r.amount)}</td></tr>)}
                        {(s.by_channel || []).length === 0 && <tr><td colSpan={3} style={{ color: 'var(--ink2)' }}>Chưa có đơn nào trong ca.</td></tr>}
                        <tr className="tot"><td>Tổng doanh số</td><td className="r">{s.total_orders}</td><td className="r">{fmt(s.total_amount)}</td></tr>
                    </tbody></table>
                <div className="up-sumh">Doanh số theo phương thức thanh toán</div>
                <table className="up-sumtbl"><thead><tr><th>Phương thức</th><th className="r">Số đơn</th><th className="r">Số tiền</th></tr></thead>
                    <tbody>
                        {(s.by_payment_method || []).map((r) => <tr key={r.method}><td>{r.label}</td><td className="r">{r.orders}</td><td className="r">{fmt(r.amount)}</td></tr>)}
                        <tr className="tot"><td>Tổng</td><td className="r">{s.total_orders}</td><td className="r">{fmt(s.total_amount)}</td></tr>
                    </tbody></table>
                <div className="up-sumh">Đối chiếu tiền mặt</div>
                <div className="up-kv"><span className="k">Tiền đầu ca</span><span className="v">{fmt(c.opening_cash)}</span></div>
                <div className="up-kv"><span className="k">Bán tiền mặt</span><span className="v">{fmt(c.cash_sales)}</span></div>
                <div className="up-kv"><span className="k">Chi trong ca</span><span className="v">− {fmt(c.cash_out)}</span></div>
                {(c.expenses || []).map((e) => <div className="up-kv" key={e.id}><span className="k" style={{ paddingLeft: 14 }}>{fmtTime(e.created_at)} · {e.reason} ({e.performed_by || '—'})</span><span className="v">{fmt(e.amount)}</span></div>)}
                <div className="up-kv"><span className="k"><b>Tiền mặt kỳ vọng</b></span><span className="v">{fmt(c.expected_cash)}</span></div>
                {c.closing_cash_actual != null && <div className="up-kv"><span className="k">Tiền mặt thực tế</span><span className="v">{fmt(c.closing_cash_actual)}</span></div>}
                {diff != null && <div className="up-kv"><span className="k"><b>Chênh lệch</b></span><span className={'v ' + (diff === 0 ? '' : diff > 0 ? 'up-diff-pos' : 'up-diff-neg')}>{diff > 0 ? '+' : ''}{fmt(diff)}</span></div>}
                {s.info?.note && <div className="up-kv"><span className="k">Ghi chú chốt ca</span><span className="v">{s.info.note}</span></div>}
            </div>
        );
    };
    const shiftSummaryText = (s) => {
        const c = s.cash || {};
        const L = [];
        L.push('BẢN KẾT CA #' + (s.info?.shift_id ?? ''));
        L.push('Chi nhánh: ' + (s.info?.branch_name || ''));
        L.push('Chủ ca: ' + (s.info?.cashier_name || ''));
        L.push('Mở: ' + (s.info?.opened_at || '') + (s.info?.closed_at ? ' · Chốt: ' + s.info.closed_at : ''));
        L.push('');
        L.push('DOANH SỐ THEO KÊNH — ' + s.total_orders + ' đơn · ' + fmt(s.total_amount));
        (s.by_channel || []).forEach((r) => L.push(r.label + ': ' + r.orders + ' đơn · ' + fmt(r.amount)));
        L.push('');
        L.push('DOANH SỐ THEO PHƯƠNG THỨC THANH TOÁN');
        (s.by_payment_method || []).forEach((r) => L.push(r.label + ': ' + r.orders + ' đơn · ' + fmt(r.amount)));
        L.push('');
        L.push('ĐỐI CHIẾU TIỀN MẶT');
        L.push('Tiền đầu ca: ' + fmt(c.opening_cash));
        L.push('Bán tiền mặt: ' + fmt(c.cash_sales));
        L.push('Chi trong ca: ' + fmt(c.cash_out));
        (c.expenses || []).forEach((e) => L.push('  - ' + e.reason + ': ' + fmt(e.amount) + ' (' + (e.performed_by || '') + ')'));
        L.push('Tiền mặt kỳ vọng: ' + fmt(c.expected_cash));
        if (c.closing_cash_actual != null) L.push('Tiền mặt thực tế: ' + fmt(c.closing_cash_actual));
        if (c.difference != null) L.push('Chênh lệch: ' + fmt(c.difference));
        if (s.info?.note) L.push('Ghi chú: ' + s.info.note);
        return L.join('\n');
    };
    const printShiftSummary = (s) => {
        if (!s) return;
        const w = window.open('', '_blank', 'width=400,height=640');
        if (!w) { alert('Trình duyệt chặn popup. Hãy cho phép popup cho trang này rồi bấm in lại.'); return; }
        const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
        w.document.write('<html><head><title>Bản kết ca</title><style>body{font-family:monospace;font-size:12px;width:72mm;margin:0 auto;white-space:pre-wrap;line-height:1.55}</style></head><body>' + esc(shiftSummaryText(s)) + '</body></html>');
        w.document.close();
        w.onload = () => { w.focus(); w.print(); };
        setTimeout(() => { try { w.print(); } catch { /* đã in ở onload */ } }, 800);
    };
    const downloadShiftCsv = (s) => {
        if (!s) return;
        const num = (n) => String(Math.round(Number(n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        const rows = [];
        const push = (...cells) => rows.push(cells.map((x) => '"' + String(x ?? '').replace(/"/g, '""') + '"').join(';'));
        push('BẢN KẾT CA', '#' + (s.info?.shift_id ?? ''));
        push('Chi nhánh', s.info?.branch_name || '');
        push('Chủ ca', s.info?.cashier_name || '');
        push('Mở ca', s.info?.opened_at || '');
        push('Chốt ca', s.info?.closed_at || '');
        push('');
        push('DOANH SỐ THEO KÊNH BÁN');
        push('Kênh', 'Số đơn', 'Doanh số');
        (s.by_channel || []).forEach((r) => push(r.label, r.orders, num(r.amount)));
        push('Tổng doanh số', s.total_orders, num(s.total_amount));
        push('');
        push('DOANH SỐ THEO PHƯƠNG THỨC THANH TOÁN');
        push('Phương thức', 'Số đơn', 'Số tiền');
        (s.by_payment_method || []).forEach((r) => push(r.label, r.orders, num(r.amount)));
        push('Tổng', s.total_orders, num(s.total_amount));
        push('');
        push('ĐỐI CHIẾU TIỀN MẶT');
        const c = s.cash || {};
        push('Tiền đầu ca', '', num(c.opening_cash));
        push('Bán tiền mặt', '', num(c.cash_sales));
        push('Chi trong ca', '', num(c.cash_out));
        (c.expenses || []).forEach((e) => push('Chi: ' + e.reason + ' (' + (e.performed_by || '') + ')', '', num(e.amount)));
        push('Tiền mặt kỳ vọng', '', num(c.expected_cash));
        if (c.closing_cash_actual != null) push('Tiền mặt thực tế', '', num(c.closing_cash_actual));
        if (c.difference != null) push('Chênh lệch', '', num(c.difference));
        if (s.info?.note) push('Ghi chú', s.info.note);
        const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'ban-ket-ca-' + (s.info?.shift_id ?? '') + '.csv';
        a.click();
        URL.revokeObjectURL(a.href);
    };

    const renderShiftModals = () => {
        if (!shiftModal) return null;
        const bg = (inner, wide) => (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) { setShiftModal(null); setShiftInvite(false); pendingActionRef.current = null; } }}>
                <div className={'up-modal' + (wide ? ' wide' : '')}>
                    <button className="up-modal-x" aria-label="Đóng" onClick={() => { setShiftModal(null); setShiftInvite(false); pendingActionRef.current = null; }}>✕</button>
                    {inner}
                </div>
            </div>
        );
        if (shiftModal === 'open') {
            return bg(<>
                <h3>{shiftInvite ? 'Chưa mở ca — mở ca để bắt đầu bán' : 'Mở ca'}</h3>
                <p style={{ fontSize: 13.5, lineHeight: 1.6 }}>{branchChip} · Người mở: <b>{cashierName}</b></p>
                <label className="up-lbl">Tiền đầu ca (đ)</label>
                <input className="up-inp" type="number" min="0" value={openCash} onChange={(e) => setOpenCash(e.target.value)} />
                <div className="up-arow" style={{ marginTop: 12 }}>
                    <button className="up-btn pay" disabled={shiftBusy} onClick={doOpenShift}>{shiftBusy ? 'Đang mở...' : 'XÁC NHẬN MỞ CA'}</button>
                    <button className="up-btn" disabled={shiftBusy} onClick={() => { setShiftModal(null); setShiftInvite(false); pendingActionRef.current = null; }}>Đóng</button>
                </div>
            </>);
        }
        if (shiftModal === 'expense') {
            return bg(<>
                <h3>Chi trong ca #{shift?.id}</h3>
                <label className="up-lbl">Số tiền (đ, tối thiểu 1.000)</label>
                <input className="up-inp" type="number" min="1000" value={expForm.amount} onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })} />
                <label className="up-lbl">Lý do chi</label>
                <input className="up-inp" value={expForm.reason} onChange={(e) => setExpForm({ ...expForm, reason: e.target.value })} placeholder="VD: mua đá, mua ly..." />
                <div className="up-arow" style={{ marginTop: 12 }}>
                    <button className="up-btn primary" disabled={shiftBusy} onClick={doExpense}>{shiftBusy ? 'Đang ghi...' : 'GHI PHIẾU CHI'}</button>
                    <button className="up-btn" disabled={shiftBusy} onClick={() => setShiftModal(null)}>Đóng</button>
                </div>
                {(shiftSummary?.cash?.expenses || []).length > 0 && <>
                    <div className="up-sumh">Phiếu chi của ca này</div>
                    {(shiftSummary?.cash?.expenses || []).map((e) => <div className="up-kv" key={e.id}><span className="k">{fmtTime(e.created_at)} · {e.reason} ({e.performed_by || '—'})</span><span className="v">{fmt(e.amount)}</span></div>)}
                </>}
            </>);
        }
        if (shiftModal === 'close') {
            const exp = shiftSummary?.cash?.expected_cash ?? shift?.expected_cash;
            const actualN = closeForm.actual === '' ? null : Number(closeForm.actual);
            const diffLive = actualN == null || exp == null || isNaN(actualN) ? null : actualN - Number(exp);
            return bg(<>
                <h3>Kết ca #{shift?.id}</h3>
                {renderShiftSummary(shiftSummary)}
                <label className="up-lbl">Tiền mặt thực tế trong két (đ)</label>
                <input className="up-inp" type="number" min="0" value={closeForm.actual} onChange={(e) => setCloseForm({ ...closeForm, actual: e.target.value })} />
                {diffLive != null && <div className="up-kv"><span className="k">Chênh lệch so với kỳ vọng</span><span className={'v ' + (diffLive === 0 ? '' : diffLive > 0 ? 'up-diff-pos' : 'up-diff-neg')}>{diffLive > 0 ? '+' : ''}{fmt(diffLive)}</span></div>}
                <label className="up-lbl">Ghi chú chốt ca</label>
                <input className="up-inp" value={closeForm.note} onChange={(e) => setCloseForm({ ...closeForm, note: e.target.value })} placeholder="Không bắt buộc" />
                <div className="up-arow" style={{ marginTop: 12 }}>
                    <button className="up-btn pay" disabled={shiftBusy} onClick={doCloseShift}>{shiftBusy ? 'Đang chốt...' : 'XÁC NHẬN KẾT CA'}</button>
                    <button className="up-btn" disabled={shiftBusy} onClick={() => setShiftModal(null)}>Đóng</button>
                </div>
            </>, true);
        }
        if (shiftModal === 'closed') {
            return bg(<>
                <h3>Đã kết ca #{closedSummary?.info?.shift_id}</h3>
                {renderShiftSummary(closedSummary)}
                <div className="up-arow" style={{ marginTop: 12 }}>
                    <button className="up-btn primary" onClick={() => printShiftSummary(closedSummary)}>IN PHIẾU KẾT CA</button>
                    <button className="up-btn" onClick={() => downloadShiftCsv(closedSummary)}>XUẤT EXCEL (CSV)</button>
                    <button className="up-btn" onClick={() => setShiftModal(null)}>Đóng</button>
                </div>
            </>, true);
        }
        return null;
    };

    const renderModal = () => {
        if (!modal || !selected) return null;
        const o = selected;
        const close = () => { setModal(null); };
        if (modal.kind === 'payMethod') {
            // Cặp đổi theo loại đơn (spec delta mục 2.3 + ĐX-D): tại quán =
            // Trả tại quán ↔ Chuyển khoản · giao hàng = COD ↔ Chuyển khoản.
            const opts = o.order_type === 'delivery'
                ? [['cod', 'COD (THU TIỀN KHI GIAO)'], ['transfer', 'CHUYỂN KHOẢN']]
                : [['pay_at_store', 'TRẢ TẠI QUÁN (TIỀN MẶT)'], ['transfer', 'CHUYỂN KHOẢN']];
            // Vá §OI: phương thức logic suy từ CẶP đã lưu — COD là
            // payment_method pay_at_store + pay_channel 'COD'.
            const curMethod = o.pay_channel === 'COD' ? 'cod' : o.payment_method;
            return (
                <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setModal(null)}>✕</button>
                    <h3>Đổi phương thức thanh toán — {o.code}</h3>
                    <p style={{ fontSize: 13.5, lineHeight: 1.6 }}>Phương thức hiện tại: <b>{PAY_METHOD_LABEL[curMethod] || curMethod || '—'}</b>. Chọn phương thức mới — doanh thu ca sẽ ghi theo phương thức cuối khi xác nhận thu tiền.</p>
                    {opts.map(([m, label]) => (
                        <div className="up-arow" key={m} style={{ marginTop: 8 }}>
                            <button className="up-btn pay" disabled={busy || curMethod === m} onClick={() => changePayMethod(o, m)}>{label}{curMethod === m ? ' — ĐANG DÙNG' : ''}</button>
                        </div>
                    ))}
                    <div className="up-arow" style={{ marginTop: 8 }}>
                        <button className="up-btn" disabled={busy} onClick={close}>Đóng</button>
                    </div>
                </div></div>
            );
        }
        if (modal.kind === 'confirmPay') {
            return (
                <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setModal(null)}>✕</button>
                    <h3>Xác nhận đã nhận tiền — {o.code}</h3>
                    <p style={{ fontSize: 13.5, lineHeight: 1.6 }}>Xác nhận đã nhận đủ <b>{fmt(o.total_amount)}</b>. Đơn sẽ <b>trừ kho</b> và chuyển sang <b>Đang pha chế</b> ngay.</p>
                    <div className="up-arow">
                        <button className="up-btn pay" disabled={busy} onClick={() => confirmPay(o)}>XÁC NHẬN</button>
                        <button className="up-btn" disabled={busy} onClick={close}>Hủy</button>
                    </div>
                </div></div>
            );
        }
        const titles = { cancel: 'Hủy đơn ' + o.code, reject: 'Từ chối đơn ' + o.code, refund: 'Ghi nhận hoàn tiền — ' + o.code, undo: 'Hoàn tác xác nhận thanh toán — ' + o.code };
        const submit = modal.kind === 'undo' ? () => undoPay(o) : () => cancelOrder(o);
        return (
            <div className="up-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}><div className="up-modal"><button className="up-modal-x" aria-label="Đóng" onClick={() => setModal(null)}>✕</button>
                <h3>{titles[modal.kind]}</h3>
                {modal.kind === 'undo' && <div className="warn">Hoàn tác sẽ: HỦY giao dịch phía Zalo (khách không trả lại qua Zalo được nữa) · thu hồi điểm đã cộng · hoàn kho · đơn quay về chờ thanh toán.</div>}
                {modal.kind === 'refund' && <div className="warn">Đây là ghi nhận hoàn tiền qua đường hủy đơn: kho và điểm sẽ hoàn, trạng thái thanh toán chuyển "Đã hoàn tiền". Hệ không tự chuyển tiền về tài khoản khách — quán xử lý hoàn tay.</div>}
                {(modal.kind === 'cancel' || modal.kind === 'reject') && <div className="warn">Đơn sẽ bị hủy, kho và điểm được hoàn lại theo đường hủy.</div>}
                <label className="up-lbl">Mã nguyên nhân (bắt buộc)</label>
                <select className="up-sel" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
                    <option value="">— Chọn nguyên nhân —</option>
                    {CANCEL_REASON_OPTIONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                </select>
                <label className="up-lbl">Ghi chú{reasonCode === 'other' ? ' (bắt buộc với "Khác")' : ''}</label>
                <input className="up-inp" value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder="Ghi chú thêm" />
                <div className="up-arow">
                    <button className="up-btn danger" disabled={busy || !reasonValid} onClick={submit}>{busy ? 'Đang xử lý...' : 'XÁC NHẬN'}</button>
                    <button className="up-btn" disabled={busy} onClick={close}>Đóng</button>
                </div>
            </div></div>
        );
    };

    return (
        <div className="up" data-theme={theme}>
            <style>{CSS}</style>
            <div className="up-top">
                <button className="up-iconbtn" title="Menu" onClick={() => window.dispatchEvent(new CustomEvent('pos:toggle-drawer'))}>☰</button>
                {brandLogo && !logoBroken ? <img src={brandLogo} alt="Logo" onError={() => setLogoBroken(true)} style={{ maxHeight: 40, maxWidth: 180, objectFit: 'contain', display: 'block' }} /> : <span style={{ fontSize: 19, fontWeight: 800, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ color: 'var(--navyhi)' }}>DBOmni</span><span style={{ fontSize: 11, fontWeight: 800, border: '1.5px solid var(--amber)', color: 'var(--amber)', borderRadius: 2, padding: '1px 6px' }}>POS</span></span>}
                <button className={'up-toptab' + (screen === 'orders' || screen === 'create' ? ' on' : '')} onClick={() => setScreen('orders')}>Đơn hàng</button>
                <button className={'up-toptab' + (screen === 'tables' ? ' on' : '')} onClick={() => setScreen('tables')}>Sơ đồ bàn</button>
                <button className={'up-iconbtn' + (screen === 'kitchen' ? ' on' : '')} title="Màn pha chế (Bếp)" onClick={() => setScreen('kitchen')}>🛎</button>
                <div className="up-topright">
                    <button className={'up-themesw' + (theme === 'light' ? ' light' : '')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="Gạt để chuyển sáng / tối" aria-label="Chuyển tông sáng tối"><span className="ts-track"><span>☀</span><span>🌙</span></span><span className="ts-knob">{theme === 'dark' ? '🌙' : '☀'}</span></button>
                    <span className="up-chipstat warn">Chờ xác nhận: <b>{waitCount}</b></span>
                    <span className="up-chipstat">Chờ thanh toán: <b>{payWaitCount}</b></span>
                    {shift === undefined ? (
                        <span className="up-shiftchip"><span className="dot" />Đang tra ca…</span>
                    ) : shift ? (
                        <>
                            <span className="up-shiftchip" title={'Chủ ca: ' + (shift.opened_by_name || shift.cashier_name || '')}><span className="dot" />Ca #{shift.id} · {shift.cashier_name} · mở {fmtTime(shift.opened_at)} · KM: <b>{fmt(shiftSummary?.cash?.expected_cash ?? shift.expected_cash)}</b></span>
                            <button className="up-shiftbtn" onClick={() => { setExpForm({ amount: '', reason: '' }); setShiftModal('expense'); }}>Chi trong ca</button>
                            <button className="up-shiftbtn primary" onClick={openCloseModal}>Kết ca</button>
                        </>
                    ) : (
                        <>
                            <span className="up-shiftchip closed"><span className="dot" />Chưa mở ca</span>
                            <button className="up-shiftbtn primary" onClick={() => { setShiftInvite(false); setOpenCash('500000'); setShiftModal('open'); }}>Mở ca</button>
                        </>
                    )}
                    <span className="up-chipstat">{branchChip}{cart.length && cartBranchId != null ? ' · Giỏ thuộc CN' + cartBranchId : ''}</span>
                    <span style={{ position: 'relative' }}>
                        <button className="up-iconbtn" title="Thông báo đơn online" onClick={() => setBellOpen(!bellOpen)}>🔔{bellNew > 0 && <span className="up-badge">{Math.min(bellNew, 99)}</span>}</button>
                        {bellOpen && (
                            <span className="up-belldrop">
                                <span className="bh">Đơn online mới về</span>
                                {bellOrders.length === 0 && <span className="bi">Chưa có đơn online mới.</span>}
                                {bellOrders.slice(0, 5).map((o) => (
                                    <button key={o.id} className="bi" onClick={() => { setScreen('orders'); setSelectedId(o.id); setSheetOpen(true); setBellOpen(false); }}>
                                        <b>{o.code}</b> · {CHANNEL_LABEL[o.online_channel] || o.online_channel} · {TYPE_LABEL[o.order_type] || ''} · <b>{fmt(o.total_amount)}</b>
                                        <span className="t">{fmtTime(o.created_at)} · {(AX_PAY[o.payment_status] || [])[0] || ''}</span>
                                    </button>
                                ))}
                            </span>
                        )}
                    </span>
                </div>
            </div>
            {staleWarning && <div className="up-stalebar">⚠ {staleWarning.message}</div>}
            {screen === 'orders' && <button className="up-fab" title="Tạo đơn" onClick={() => requireShift(() => setScreen('create'))}>+</button>}
            {screen === 'kitchen' && renderKitchen()}
            {screen === 'create' && renderCreate()}
            {screen === 'tables' && renderTables()}
            {screen === 'orders' && (
            <div className="up-body">
                <div className="up-rail">
                    {[['all', 'Tất cả đơn'], ['dine_in', 'Ăn tại bàn'], ['takeaway', 'Mang đi'], ['delivery', 'Giao hàng'], ['miniapp', 'Mini App']].map(([k, l]) => (
                        <button key={k} className={typeFilter === k ? 'on' : ''} onClick={() => setTypeFilter(k)}><span>{l}</span><span className="cnt">{railCount(k)}</span></button>
                    ))}
                </div>
                <div className="up-main">
                    <div className="up-ptabs">
                        {[['all', 'Tất cả trạng thái TT'], ['paid', 'Đã thanh toán'], ['pending_payment', 'Chờ thanh toán'], ['cancelled', 'Đã hủy']].map(([k, l]) => (
                            <button key={k} className={'up-ptab' + (payTab === k ? ' on' : '')} onClick={() => setPayTab(k)}>{l}</button>
                        ))}
                    </div>
                    {loading && <div className="up-empty">Đang tải đơn...</div>}
                    {!loading && filtered.length === 0 && <div className="up-empty">Không có đơn nào khớp bộ lọc.</div>}
                    <div className="up-grid">
                        {filtered.map((o) => (
                            <button key={o.id} className={'up-card ' + (o.status === 'pending' ? 'top-pending' : o.status === 'held' ? 'top-held' : ['confirmed', 'ready'].includes(o.status) ? 'top-confirmed' : ['completed', 'cancelled'].includes(o.status) ? 'top-done' : 'top-pay') + (selectedId === o.id ? ' sel' : '')} onClick={() => { setSelectedId(o.id); setSheetOpen(true); }}>
                                <span className="r1"><span className="code">{o.code}</span><span className={'up-chip' + (o.online_channel === 'zalo' ? ' chan-zalo' : o.online_channel === 'grabfood' ? ' chan-grab' : o.online_channel === 'shopeefood' ? ' chan-shopee' : o.online_channel === 'befood' ? ' chan-be' : '')}>{CHANNEL_LABEL[o.online_channel] || o.online_channel}</span></span>
                                <span className="meta"><b>{TYPE_LABEL[o.order_type] || o.order_type}{o.table?.name ? ' · ' + o.table.name : ''}</b> · {o.customer_name || o.customer?.name || 'Khách lẻ'} · {(o.items || []).reduce((a, it) => a + (it.quantity || 0), 0)} món<br />Giờ tạo <b>{fmtTime(o.created_at)}</b> · đã trôi <b>{elapsedClock(o.created_at)}</b></span>
                                {o.scheduled_at && <span style={{ display: 'block', marginTop: 4, fontSize: 12.5, color: 'var(--ink2)' }}>Hẹn lấy: <b style={{ color: 'var(--ink)' }}>{fmtTime(o.scheduled_at)}</b></span>}
                                <span className="items">{(o.items || []).map((it) => it.product_name + ' ×' + it.quantity).join(' · ') || '—'}</span>
                                {o.status === 'ready' && elapsedMin(o.ready_at || o.created_at) >= 10 && <span className="warnline">⚠️ Đã sẵn sàng {elapsedClock(o.ready_at || o.created_at)} — treo quá 10 phút, chưa giao</span>}
                                <span className="axes">
                                    <span className={'up-chip ax-' + ((AX_ST[o.status] || [])[1] || 'done')}>{(AX_ST[o.status] || [])[0] || o.status}</span>
                                    <span className={'up-chip ax-' + ((AX_PAY[o.payment_status] || [])[1] || 'held')}>{(AX_PAY[o.payment_status] || [])[0] || o.payment_status}</span>
                                    {o.order_type === 'delivery' && <span className={'up-chip ax-' + ((AX_DLV[o.delivery_status || 'none'] || [])[1] || 'held')}>{(AX_DLV[o.delivery_status || 'none'] || [])[0] || ''}</span>}
                                </span>
                                <span className="r3"><span className="hint">Bấm để xử lý đơn →</span><span className="total">{fmt(o.total_amount)}</span></span>
                            </button>
                        ))}
                    </div>
                </div>
            </div>
            )}
            {screen === 'orders' && sheetOpen && selected && (
                <>
                    <div className="up-sheet-bd" onClick={() => setSheetOpen(false)} />
                    <aside className="up-sheet">
                        <button className="up-sheet-x" title="Đóng" onClick={() => setSheetOpen(false)}>✕</button>
                        {renderPanel(selected)}
                    </aside>
                </>
            )}
            {renderModal()}
            {renderShiftModals()}
            {renderItemPop()}
            {renderCustPop()}
            {renderCtxPop()}
            {renderPayPop()}
            {renderPromoPop()}
            {renderDiscPop()}
            {renderSurPop()}
            {renderHeldDrawer()}
            {renderHeldCancelPop()}
            {renderDonePop()}
            {renderQuotePop()}
            {renderFailPop()}
            {renderSplitPop()}
            {renderMergePop()}
        </div>
    );
}
