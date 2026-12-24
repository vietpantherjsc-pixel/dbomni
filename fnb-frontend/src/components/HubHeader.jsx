import React from 'react';

// Chuẩn header Hub thống nhất (Đại Vương phán 2026-12-19): mọi mục Hub
// cùng một bố cục — hàng trên: [‹ Quay lại] trái, [Đăng xuất] phải (nếu có);
// tên mục kèm icon; dòng dưới: nhân viên · chi nhánh đang chọn của phiên.
// Trang chủ Hub dùng variant="home": avatar + tên + chi nhánh + Đăng xuất,
// rồi tên cổng. Bo góc 2px, vùng chạm ≥44px, nền navy chữ trắng (sáng/tối
// như nhau vì header luôn navy), mobile 375px không tràn (chữ dài cắt …).
const CSS = `
.hh-hd{background:#24305E;color:#fff;padding:14px 16px;position:sticky;top:0;z-index:20;border-radius:0 0 2px 2px;box-shadow:0 2px 12px rgba(36,48,94,.25);font-family:'Inter',-apple-system,'Segoe UI',sans-serif;}
.hh-row{display:flex;align-items:center;gap:10px;}
.hh-back{background:rgba(255,255,255,.16);border:none;color:#fff;font-size:13px;font-weight:700;padding:8px 14px;border-radius:2px;min-height:44px;font-family:inherit;white-space:nowrap;}
.hh-back:active{transform:scale(.95);}
.hh-logout{background:rgba(255,255,255,.16);border:none;color:#fff;font-size:12.5px;font-weight:700;padding:8px 14px;border-radius:2px;min-height:44px;white-space:nowrap;font-family:inherit;}
.hh-logout:active{transform:scale(.95);}
.hh-avatar{width:42px;height:42px;border-radius:50%;flex-shrink:0;background:#F5A623;color:#24305E;font-weight:800;font-size:18px;display:flex;align-items:center;justify-content:center;}
.hh-name{font-size:15px;font-weight:700;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.hh-sub{font-size:12px;opacity:.75;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.hh-title{font-size:20px;font-weight:800;margin-top:12px;letter-spacing:-.2px;}
.hh-emp{font-size:12.5px;opacity:.85;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
`;

export default function HubHeader({ icon, title, empName, branchName, onBack, backLabel = '‹ Quay lại', onLogout, variant }) {
  const empLine = [empName, branchName].filter(Boolean).join(' · ');
  if (variant === 'home') {
    return (
      <header className="hh-hd">
        <style>{CSS}</style>
        <div className="hh-row">
          <div className="hh-avatar">{((empName || 'N').trim().charAt(0) || 'N').toUpperCase()}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="hh-name">{empName || 'Nhân viên'}</div>
            <div className="hh-sub">🏬 {branchName || ''}</div>
          </div>
          {onLogout && <button className="hh-logout" onClick={onLogout}>Đăng xuất</button>}
        </div>
        <div className="hh-title">{icon ? icon + ' ' : ''}{title}</div>
      </header>
    );
  }
  return (
    <header className="hh-hd">
      <style>{CSS}</style>
      <div className="hh-row">
        {onBack && <button className="hh-back" onClick={onBack} aria-label="Quay lại">{backLabel}</button>}
        <div style={{ flex: 1 }} />
        {onLogout && <button className="hh-logout" onClick={onLogout}>Đăng xuất</button>}
      </div>
      <div className="hh-title">{icon ? icon + ' ' : ''}{title}</div>
      {empLine && <div className="hh-emp">{empLine}</div>}
    </header>
  );
}
