// Biên bản kiểm kho dùng chung Admin + Hub (vá 2026-12-19): tách nguyên văn
// từ Inventory.jsx để Hub xuất cùng nội dung biên bản, không vẽ hai bản lệch nhau.
import { fmtDate, fmtTime } from './format';

const stCatIdOf = (material) => material?.material_category_id ?? 0;
const stSlug = (str) => String(str || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'nhom';

// Gói 36: dùng fmtDate/fmtTime từ utils/format (đã thay mọi chỗ dùng stFmtDateVN).
const stFmtQty = (n) => {
    const v = Math.round(Number(n) * 100) / 100;
    return v.toLocaleString('vi-VN');
};
const stWrapText = (ctx, text, maxW) => {
    const words = String(text).split(' ');
    const lines = [];
    let line = '';
    words.forEach((w) => {
        const t = line ? line + ' ' + w : w;
        if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; }
        else line = t;
    });
    if (line) lines.push(line);
    return lines;
};

// Mẫu ảnh biên bản Đại Vương phán 2026-12-19: STT 6% · Tên Nguyên liệu 32% ·
// Đơn vị 12% (tách riêng khỏi tên) · Tồn Kho lần kiểm trước 17% · Tồn Kho
// ngày kiểm 17% · Chênh lệch 16%. Bỏ cột Tồn LT khỏi ảnh xuất (CSV giữ nguyên).
const ST_COL_RATIOS = [0.06, 0.32, 0.12, 0.17, 0.17, 0.16];
const ST_COL_H = 52;
// Tên nguyên liệu không kèm đơn vị trong ngoặc (đơn vị đã có cột riêng):
// chỉ gỡ đúng hậu tố "(đơn vị)" nếu dữ kiện tên có sẵn, không đụng ngoặc khác.
const stNameOnly = (r) => {
    const name = String(r.name || '—').trim();
    const unit = String(r.unit || '').trim();
    if (unit && name.toLowerCase().endsWith('(' + unit.toLowerCase() + ')')) {
        return name.slice(0, name.length - unit.length - 2).trim() || name;
    }
    return name;
};
// Ngày đầu cột đối chiếu: ngày phổ biến nhất trong bảng; hòa -> ngày mới nhất.
const stPrevHeadDate = (rows) => {
    const freq = {};
    (rows || []).forEach((r) => { if (r.prevDate) freq[r.prevDate] = (freq[r.prevDate] || 0) + 1; });
    let best = null;
    Object.entries(freq).forEach(([d, n]) => {
        if (!best || n > best.n || (n === best.n && d > best.d)) best = { d, n };
    });
    return best ? best.d : null;
};
const stDmy = (iso) => {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[3] + '/' + m[2] + '/' + m[1] : '';
};
// Dòng có ngày đối chiếu riêng khác ngày đầu cột -> hàng cao hơn (ngày nằm dòng 2 trong cùng ô)
const stRowH = (r, headDate) => (r.prevDate && headDate && r.prevDate !== headDate) ? 64 : 46;

// Vẽ 1 bảng 6 cột mẫu 2026-12-19 (dùng chung ảnh nhóm + ảnh gộp). Trả về y sau bảng.
// headDate = ngày lần kiểm trước (phổ biến nhất), sessDate = ngày kiểm của phiếu.
const drawStTable = (ctx, rows, y, pad, tableW, headDate, sessDate) => {
    const cols = ST_COL_RATIOS.map((r) => Math.round(r * tableW));
    const colH = ST_COL_H;
    const prevHead = stDmy(headDate);
    const todayHead = stDmy(sessDate);
    // Dòng phụ tiêu đề (ngày) căn phải, tự thu nhỏ chữ nếu cột hẹp để không tràn
    const subHead = (text, rightX) => {
        let size = 13;
        ctx.font = '400 ' + size + 'px Inter, Arial, sans-serif';
        while (size > 10 && ctx.measureText(text).width > cols[3] - 16) {
            size -= 0.5;
            ctx.font = '400 ' + size + 'px Inter, Arial, sans-serif';
        }
        ctx.fillText(text, rightX, y + 42);
    };
    // Header bảng 2 hàng: hàng 1 tên cột, hàng 2 ngày dưới 2 cột Tồn Kho
    ctx.fillStyle = '#24305E'; ctx.fillRect(pad, y, tableW, colH);
    ctx.fillStyle = '#ffffff';
    let cx = pad;
    ctx.font = '700 15px Inter, Arial, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('STT', cx + 10, y + 32); cx += cols[0];
    ctx.fillText('Tên Nguyên liệu', cx + 10, y + 32); cx += cols[1];
    ctx.textAlign = 'center';
    ctx.fillText('Đơn vị', cx + cols[2] / 2, y + 32); cx += cols[2];
    ctx.textAlign = 'right';
    ctx.font = '700 15px Inter, Arial, sans-serif';
    ctx.fillText('Tồn Kho', cx + cols[3] - 10, y + 22);
    subHead(prevHead ? 'Ngày ' + prevHead : 'Chưa có lần kiểm trước', cx + cols[3] - 10);
    cx += cols[3];
    ctx.font = '700 15px Inter, Arial, sans-serif';
    ctx.fillText('Tồn Kho', cx + cols[4] - 10, y + 22);
    subHead(todayHead ? 'Ngày ' + todayHead : 'Ngày kiểm', cx + cols[4] - 10);
    cx += cols[4];
    ctx.font = '700 15px Inter, Arial, sans-serif';
    ctx.fillText('Chênh lệch', cx + cols[5] - 10, y + 32);
    y += colH;
    rows.forEach((r, idx) => {
        const rowH = stRowH(r, headDate);
        if (idx % 2 === 1) { ctx.fillStyle = '#fafbfc'; ctx.fillRect(pad, y, tableW, rowH); }
        // Cột tồn lần kiểm trước: nền xám chỉ đọc
        const px = pad + cols[0] + cols[1] + cols[2];
        ctx.fillStyle = '#f1f2f6'; ctx.fillRect(px, y, cols[3], rowH);
        ctx.strokeStyle = '#e5e7eb'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(pad, y + rowH); ctx.lineTo(pad + tableW, y + rowH); ctx.stroke();
        ctx.fillStyle = '#1f2430'; ctx.font = '400 17px Inter, Arial, sans-serif'; ctx.textAlign = 'left';
        let bx = pad;
        ctx.fillText(String(idx + 1), bx + 10, y + 30); bx += cols[0];
        ctx.font = '700 16px Inter, Arial, sans-serif';
        const lines = stWrapText(ctx, stNameOnly(r), cols[1] - 16).slice(0, 2);
        lines.forEach((ln, li) => ctx.fillText(ln, bx + 10, lines.length === 1 ? y + 30 : y + 22 + li * 20));
        bx += cols[1];
        // Đơn vị cột riêng, căn giữa, tối đa 2 dòng
        ctx.font = '400 15px Inter, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#374151';
        const uLines = stWrapText(ctx, String(r.unit || '—'), cols[2] - 12).slice(0, 2);
        uLines.forEach((ln, li) => ctx.fillText(ln, bx + cols[2] / 2, uLines.length === 1 ? y + 30 : y + 22 + li * 20));
        bx += cols[2];
        ctx.font = '400 17px Inter, Arial, sans-serif'; ctx.textAlign = 'right';
        // Ô tồn lần trước: số hoặc —; ngày riêng khác ngày đầu cột ở dòng 2 cùng ô
        ctx.fillStyle = '#4b5563';
        if (r.prevQty === null || r.prevQty === undefined) {
            ctx.fillText('—', bx + cols[3] - 10, y + 30);
        } else {
            ctx.fillText(stFmtQty(r.prevQty), bx + cols[3] - 10, y + 30);
            if (r.prevDate && headDate && r.prevDate !== headDate) {
                ctx.font = '400 12px Inter, Arial, sans-serif'; ctx.fillStyle = '#6b7280';
                ctx.fillText(stDmy(r.prevDate), bx + cols[3] - 10, y + 50);
                ctx.font = '400 17px Inter, Arial, sans-serif';
            }
        }
        ctx.fillStyle = '#1f2430';
        bx += cols[3];
        ctx.fillText(stFmtQty(r.counted), bx + cols[4] - 10, y + 30); bx += cols[4];
        ctx.fillStyle = r.d === 0 ? '#6b7280' : (r.d > 0 ? '#16a34a' : '#dc2626');
        ctx.font = '700 17px Inter, Arial, sans-serif';
        ctx.fillText(r.d === 0 ? '0' : (r.d > 0 ? '+' : '') + stFmtQty(r.d), bx + cols[5] - 10, y + 30);
        ctx.font = '400 17px Inter, Arial, sans-serif'; ctx.textAlign = 'left';
        y += rowH;
    });
    return y;
};

const drawStSignatures = (ctx, W, y) => {
    y += 30;
    ctx.fillStyle = '#1f2430'; ctx.font = '400 18px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Người kiểm', W * 0.25, y);
    ctx.fillText('Quản lý', W * 0.75, y);
    ctx.strokeStyle = '#6b7280'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(W * 0.25 - 140, y + 10); ctx.lineTo(W * 0.25 + 140, y + 70); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(W * 0.75 - 140, y + 10); ctx.lineTo(W * 0.75 + 140, y + 70); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '400 15px Inter, Arial, sans-serif'; ctx.fillStyle = '#6b7280';
    ctx.fillText('(Ký, ghi rõ họ tên)', W * 0.25, y + 96);
    ctx.fillText('(Ký, ghi rõ họ tên)', W * 0.75, y + 96);
    return y + 120;
};

// Vẽ biên bản PNG cho 1 nhóm loại nguyên liệu (Gói 22: nhóm động + tên CN;
// bổ sung 2026-12-08: 6 cột theo chuẩn tỉ lệ + cột đối chiếu lần kiểm gần nhất)
const drawStocktakePNG = (sess, group) => {
    const g = group;
    const rows = sess.rows.filter((r) => r.catId === g.id);
    const headDate = stPrevHeadDate(rows);
    const W = 1000, pad = 44;
    const dtStr = fmtDate(sess.date) + ' — ' + fmtTime(sess.time);
    let m = 0, s = 0, sh = 0;
    rows.forEach((r) => { if (r.d === 0) m++; else if (r.d > 0) s++; else sh++; });

    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    const headerH = 196, infoH = 150, colH = ST_COL_H;
    const tableW = W - pad * 2;
    const rowsH = rows.reduce((a, r) => a + stRowH(r, headDate), 0);
    const H = headerH + infoH + colH + rowsH + 210;
    cv.width = W; cv.height = H;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);

    // Header navy + tên nhóm
    ctx.fillStyle = '#24305E'; ctx.fillRect(0, 0, W, headerH);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff'; ctx.font = '600 22px Inter, Arial, sans-serif';
    ctx.fillText('DAYBREAK TEA & COFFEE', W / 2, 40);
    ctx.fillStyle = '#F5A623'; ctx.font = '700 30px Inter, Arial, sans-serif';
    ctx.fillText('KIỂM KHO — ' + g.name.toUpperCase(), W / 2, 88);
    ctx.strokeStyle = '#F5A623'; ctx.lineWidth = 2;
    ctx.strokeRect(W / 2 - 260, 108, 520, 64);
    ctx.fillStyle = '#F5A623'; ctx.font = '400 15px Inter, Arial, sans-serif';
    ctx.fillText('NGÀY — GIỜ KIỂM', W / 2, 132);
    ctx.fillStyle = '#ffffff'; ctx.font = '700 26px Inter, Arial, sans-serif';
    ctx.fillText(dtStr, W / 2, 160);

    // Thông tin nhóm (Gói 22: thêm tên chi nhánh)
    let y = headerH + 36;
    ctx.textAlign = 'left'; ctx.fillStyle = '#1f2430'; ctx.font = '400 20px Inter, Arial, sans-serif';
    ctx.fillText('Chi nhánh: ' + (sess.branchName || '—'), pad, y); y += 34;
    ctx.fillText('Người kiểm: ' + sess.checker, pad, y); y += 34;
    ctx.fillText('Số dòng: ' + rows.length + '   ·   Khớp: ' + m + '   ·   Thừa: ' + s + '   ·   Thiếu: ' + sh, pad, y);
    y += 24;

    y = drawStTable(ctx, rows, y, pad, tableW, headDate, sess.date);
    y = drawStSignatures(ctx, W, y);
    ctx.font = '400 14px Inter, Arial, sans-serif'; ctx.fillStyle = '#6b7280'; ctx.textAlign = 'center';
    ctx.fillText('Ảnh biên bản nhóm "' + g.name + '" — dùng để lưu hồ sơ / in.', W / 2, y);

    const a = document.createElement('a');
    a.download = 'kiem-kho-' + stSlug(g.name) + '-' + sess.date + '-' + String(sess.time).replace(':', '') + '.png';
    a.href = cv.toDataURL('image/png');
    document.body.appendChild(a); a.click(); a.remove();
};

// Spec bổ sung kiểm kho (2026-12-08) hạng mục 2: ảnh GỘP toàn phiếu — 1 PNG
// duy nhất: đầu biên bản chung -> bảng từng nhóm (đúng thứ tự biên bản) ->
// dòng tổng hợp toàn phiếu -> 2 ô ký tên.
const drawStocktakeAllPNG = (sess) => {
    const W = 1000, pad = 44;
    const tableW = W - pad * 2;
    const dtStr = fmtDate(sess.date) + ' — ' + fmtTime(sess.time);
    const groups = (sess.groups || []).map((g) => ({ g, rows: sess.rows.filter((r) => r.catId === g.id) })).filter((x) => x.rows.length > 0);
    let m = 0, s = 0, sh = 0;
    sess.rows.forEach((r) => { if (r.d === 0) m++; else if (r.d > 0) s++; else sh++; });
    const headerH = 196, infoH = 118, colH = ST_COL_H, groupTitleH = 48;
    let H = headerH + infoH + 60 + 210;
    groups.forEach(({ rows }) => {
        const hd = stPrevHeadDate(rows);
        H += groupTitleH + colH + rows.reduce((a, r) => a + stRowH(r, hd), 0);
    });
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    cv.width = W; cv.height = H;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#24305E'; ctx.fillRect(0, 0, W, headerH);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff'; ctx.font = '600 22px Inter, Arial, sans-serif';
    ctx.fillText('DAYBREAK TEA & COFFEE', W / 2, 40);
    ctx.fillStyle = '#F5A623'; ctx.font = '700 30px Inter, Arial, sans-serif';
    ctx.fillText('BIÊN BẢN KIỂM KHO #' + sess.id, W / 2, 88);
    ctx.strokeStyle = '#F5A623'; ctx.lineWidth = 2;
    ctx.strokeRect(W / 2 - 260, 108, 520, 64);
    ctx.fillStyle = '#F5A623'; ctx.font = '400 15px Inter, Arial, sans-serif';
    ctx.fillText('NGÀY — GIỜ KIỂM', W / 2, 132);
    ctx.fillStyle = '#ffffff'; ctx.font = '700 26px Inter, Arial, sans-serif';
    ctx.fillText(dtStr, W / 2, 160);

    let y = headerH + 36;
    ctx.textAlign = 'left'; ctx.fillStyle = '#1f2430'; ctx.font = '400 20px Inter, Arial, sans-serif';
    ctx.fillText('Chi nhánh: ' + (sess.branchName || '—'), pad, y); y += 34;
    const diffN = sess.rows.filter((r) => r.d !== 0).length;
    ctx.fillText('Người kiểm: ' + sess.checker + '   ·   ' + sess.rows.length + ' dòng   ·   ' + diffN + ' dòng lệch', pad, y);
    y += 24;

    groups.forEach(({ g, rows }) => {
        const hd = stPrevHeadDate(rows);
        y += 14;
        ctx.fillStyle = '#24305E'; ctx.font = '700 19px Inter, Arial, sans-serif'; ctx.textAlign = 'left';
        ctx.fillText('▸ ' + g.name + ' (' + rows.length + ')', pad, y + 20);
        y += groupTitleH - 14;
        y = drawStTable(ctx, rows, y, pad, tableW, hd, sess.date);
    });

    y += 26;
    ctx.fillStyle = '#1f2430'; ctx.font = '700 19px Inter, Arial, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('Số dòng: ' + sess.rows.length + '   ·   Khớp: ' + m + '   ·   Thừa: ' + s + '   ·   Thiếu: ' + sh, pad, y);
    y = drawStSignatures(ctx, W, y);

    const a = document.createElement('a');
    a.download = 'kiem-kho-toan-phieu-' + sess.id + '-' + sess.date + '-' + String(sess.time).replace(':', '') + '.png';
    a.href = cv.toDataURL('image/png');
    document.body.appendChild(a); a.click(); a.remove();
};

// Spec bổ sung kiểm kho (2026-12-08) hạng mục 3: xuất CSV (nút "Xuất Excel")
// từ cùng dữ kiện biên bản đang mở. BOM UTF-8, phân cách ';', thập phân dấu
// phẩy, CRLF — mở đúng bằng Excel tiếng Việt.
const exportStocktakeCSV = (sess) => {
    const num = (n) => String(Math.round(Number(n) * 100) / 100).replace('.', ',');
    const safe = (t) => String(t ?? '').replace(/;/g, ',').replace(/[\r\n]+/g, ' ');
    const diffN = sess.rows.filter((r) => r.d !== 0).length;
    const lines = [
        'Phiếu kiểm kho;' + sess.id,
        'Chi nhánh;' + safe(sess.branchName),
        'Ngày — giờ kiểm;' + fmtDate(sess.date) + ' — ' + fmtTime(sess.time),
        'Người kiểm;' + safe(sess.checker),
        'Tổng dòng;' + sess.rows.length,
        'Dòng lệch;' + diffN,
        '',
    ];
    (sess.groups || []).forEach((g) => {
        const rows = sess.rows.filter((r) => r.catId === g.id);
        if (!rows.length) return;
        const hd = stPrevHeadDate(rows);
        lines.push(safe(g.name));
        lines.push('STT;Mặt hàng;Tồn LT;Tồn TT ngày ' + (hd ? stDmy(hd) : '—') + ';Tồn TT hôm nay;Chênh lệch');
        rows.forEach((r, i) => {
            let prev = '';
            if (r.prevQty !== null && r.prevQty !== undefined) {
                prev = num(r.prevQty);
                if (r.prevDate && hd && r.prevDate !== hd) prev += ' (' + stDmy(r.prevDate) + ')';
            }
            const d = Math.round(Number(r.d) * 100) / 100;
            lines.push([i + 1, safe(r.name + ' (' + r.unit + ')'), num(r.system), prev, num(r.counted), (d > 0 ? '+' : '') + num(d)].join(';'));
        });
        lines.push('');
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'kiem-kho-' + sess.id + '-' + sess.date + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
};
export { stCatIdOf, stFmtQty, stPrevHeadDate, stDmy, drawStocktakePNG, drawStocktakeAllPNG, exportStocktakeCSV };
