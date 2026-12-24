import React from 'react';

// POS hợp nhất (2026-11-25): ErrorBoundary cho bề mặt POS/KDS mới — bài học
// trắng màn KDS 2026-11-17 (fnb-frontend không có boundary thì 1 lỗi render
// sập cả cây). Bắt lỗi -> hiện khung báo + nút tải lại thay vì trắng màn.
export default class PosErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { error: null };
    }
    static getDerivedStateFromError(error) {
        return { error };
    }
    componentDidCatch(error, info) {
        // Ghi console để TESTER/đội kỹ thuật truy được; không nuốt lỗi im lặng.
        console.error('[UnifiedPos] render error:', error, info?.componentStack);
    }
    render() {
        if (this.state.error) {
            return (
                <div style={{ padding: 32, fontFamily: 'Inter, system-ui, sans-serif', color: '#24305E' }}>
                    <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 8 }}>Màn hình bán hàng gặp lỗi hiển thị</div>
                    <div style={{ fontSize: 13, color: '#666', marginBottom: 16 }}>
                        Dữ kiện đơn hàng không bị ảnh hưởng. Hãy tải lại trang; nếu lỗi lặp lại, báo mã lỗi này cho đội kỹ thuật:
                    </div>
                    <pre style={{ background: '#FFF4E0', border: '1px solid #F5A623', borderRadius: 2, padding: 12, fontSize: 12, whiteSpace: 'pre-wrap' }}>
                        {String(this.state.error?.message || this.state.error)}
                    </pre>
                    <button
                        onClick={() => window.location.reload()}
                        style={{ marginTop: 16, minHeight: 48, padding: '0 22px', background: '#24305E', color: '#fff', border: 'none', borderRadius: 2, fontWeight: 700, cursor: 'pointer' }}
                    >
                        Tải lại trang
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}
