//! Rewind native overlay helper.
//!
//! A tiny, dependency-free Win32 process that owns a single click-through,
//! topmost, non-focusable layered window in a corner of the primary monitor's
//! work area. It reads newline-delimited JSON-ish commands from stdin and uses
//! GDI + UpdateLayeredWindow to paint either/both:
//!
//!   * a compact status pill (e.g. `REC 00:42`)
//!   * a dark toast card with a colored accent bar and auto-hide timer
//!
//! Commands (flat JSON objects):
//!   {"cmd":"configure","corner":"top-right","show_status":true}
//!   {"cmd":"status","text":"REC 00:42","recording":true,"visible":true}
//!   {"cmd":"toast","kind":"saved","title":"...","subtitle":"...","duration_ms":3500}
//!   {"cmd":"hide"}
//!   {"cmd":"quit"}
//!
//! EOF on stdin also shuts the helper down cleanly.

#![allow(non_snake_case)]

use std::ffi::c_void;
use std::io::{BufRead, BufReader};
use std::ptr::{null, null_mut};
use std::sync::{Mutex, OnceLock};
use std::thread;

// ---------------------------------------------------------------------------
// Win32 types
// ---------------------------------------------------------------------------

type BOOL = i32;
type HINSTANCE = isize;
type HWND = isize;
type HDC = isize;
type HBITMAP = isize;
type HGDIOBJ = isize;
type HFONT = isize;
type HBRUSH = isize;
type HPEN = isize;
type HANDLE = isize;
type HMENU = isize;
type HICON = isize;
type HCURSOR = isize;
type WPARAM = usize;
type LPARAM = isize;
type LRESULT = isize;

#[repr(C)]
#[derive(Clone, Copy)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct SIZE {
    cx: i32,
    cy: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct BLENDFUNCTION {
    BlendOp: u8,
    BlendFlags: u8,
    SourceConstantAlpha: u8,
    AlphaFormat: u8,
}

#[repr(C)]
struct MSG {
    hwnd: HWND,
    message: u32,
    wParam: WPARAM,
    lParam: LPARAM,
    time: u32,
    pt: POINT,
}

#[repr(C)]
struct WNDCLASSEXW {
    cbSize: u32,
    style: u32,
    lpfnWndProc: Option<unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT>,
    cbClsExtra: i32,
    cbWndExtra: i32,
    hInstance: HINSTANCE,
    hIcon: HICON,
    hCursor: HCURSOR,
    hbrBackground: HBRUSH,
    lpszMenuName: *const u16,
    lpszClassName: *const u16,
    hIconSm: HICON,
}

#[repr(C)]
struct BITMAPINFOHEADER {
    biSize: u32,
    biWidth: i32,
    biHeight: i32,
    biPlanes: u16,
    biBitCount: u16,
    biCompression: u32,
    biSizeImage: u32,
    biXPelsPerMeter: i32,
    biYPelsPerMeter: i32,
    biClrUsed: u32,
    biClrImportant: u32,
}

#[repr(C)]
struct BITMAPINFO {
    bmiHeader: BITMAPINFOHEADER,
    bmiColors: [u32; 1],
}

// ---------------------------------------------------------------------------
// Win32 FFI (system DLLs only; zero crates)
// ---------------------------------------------------------------------------

#[link(name = "user32")]
extern "system" {
    fn RegisterClassExW(lpWndClass: *const WNDCLASSEXW) -> u16;
    fn UnregisterClassW(lpClassName: *const u16, hInstance: HINSTANCE) -> BOOL;
    fn CreateWindowExW(
        dwExStyle: u32,
        lpClassName: *const u16,
        lpWindowName: *const u16,
        dwStyle: u32,
        X: i32,
        Y: i32,
        nWidth: i32,
        nHeight: i32,
        hWndParent: HWND,
        hMenu: HMENU,
        hInstance: HINSTANCE,
        lpParam: *mut c_void,
    ) -> HWND;
    fn DefWindowProcW(hWnd: HWND, Msg: u32, wParam: WPARAM, lParam: LPARAM) -> LRESULT;
    fn GetMessageW(lpMsg: *mut MSG, hWnd: HWND, wMsgFilterMin: u32, wMsgFilterMax: u32) -> BOOL;
    fn TranslateMessage(lpMsg: *const MSG) -> BOOL;
    fn DispatchMessageW(lpMsg: *const MSG) -> LRESULT;
    fn PostMessageW(hWnd: HWND, Msg: u32, wParam: WPARAM, lParam: LPARAM) -> BOOL;
    fn PostQuitMessage(nExitCode: i32);
    fn DestroyWindow(hWnd: HWND) -> BOOL;
    fn ShowWindow(hWnd: HWND, nCmdShow: i32) -> BOOL;
    fn SetWindowPos(
        hWnd: HWND,
        hWndInsertAfter: HWND,
        X: i32,
        Y: i32,
        cx: i32,
        cy: i32,
        uFlags: u32,
    ) -> BOOL;
    fn UpdateLayeredWindow(
        hWnd: HWND,
        hdcDst: HDC,
        pptDst: *const POINT,
        psize: *const SIZE,
        hdcSrc: HDC,
        pptSrc: *const POINT,
        crKey: u32,
        pblend: *const BLENDFUNCTION,
        dwFlags: u32,
    ) -> BOOL;
    fn SetTimer(
        hWnd: HWND,
        nIDEvent: usize,
        uElapse: u32,
        lpTimerFunc: Option<unsafe extern "system" fn(HWND, u32, usize, u32)>,
    ) -> usize;
    fn KillTimer(hWnd: HWND, uIDEvent: usize) -> BOOL;
    fn SystemParametersInfoW(
        uiAction: u32,
        uiParam: u32,
        pvParam: *mut c_void,
        fWinIni: u32,
    ) -> BOOL;
    fn GetSystemMetrics(nIndex: i32) -> i32;
    fn FillRect(hDC: HDC, lprc: *const RECT, hbr: HBRUSH) -> i32;
    fn DrawTextW(
        hdc: HDC,
        lpchText: *const u16,
        cchText: i32,
        lprc: *mut RECT,
        format: u32,
    ) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: HDC) -> HDC;
    fn DeleteDC(hdc: HDC) -> BOOL;
    fn CreateDIBSection(
        hdc: HDC,
        pbmi: *const BITMAPINFO,
        usage: u32,
        ppvBits: *mut *mut c_void,
        hSection: HANDLE,
        offset: u32,
    ) -> HBITMAP;
    fn SelectObject(hdc: HDC, h: HGDIOBJ) -> HGDIOBJ;
    fn DeleteObject(ho: HGDIOBJ) -> BOOL;
    fn CreateSolidBrush(color: u32) -> HBRUSH;
    fn CreatePen(iStyle: i32, cWidth: i32, color: u32) -> HPEN;
    fn CreateFontW(
        cHeight: i32,
        cWidth: i32,
        cEscapement: i32,
        cOrientation: i32,
        cWeight: i32,
        bItalic: u32,
        bUnderline: u32,
        bStrikeOut: u32,
        iCharSet: u32,
        iOutPrecision: u32,
        iClipPrecision: u32,
        iQuality: u32,
        iPitchAndFamily: u32,
        pszFaceName: *const u16,
    ) -> HFONT;
    fn SetTextColor(hdc: HDC, color: u32) -> u32;
    fn SetBkMode(hdc: HDC, mode: i32) -> i32;
    fn GdiFlush() -> BOOL;
    fn GetTextExtentPoint32W(hdc: HDC, ps: *const u16, c: i32, psz: *mut SIZE) -> BOOL;
    fn GetStockObject(i: i32) -> HGDIOBJ;
    fn Ellipse(hdc: HDC, left: i32, top: i32, right: i32, bottom: i32) -> BOOL;
    fn RoundRect(
        hdc: HDC,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        width: i32,
        height: i32,
    ) -> BOOL;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lpModuleName: *const u16) -> HINSTANCE;
    fn GetTickCount64() -> u64;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_LAYERED: u32 = 0x0008_0000;
const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
const WS_EX_TOPMOST: u32 = 0x0000_0008;
const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;

const WM_DESTROY: u32 = 0x0002;
const WM_ERASEBKGND: u32 = 0x0014;
const WM_MOUSEACTIVATE: u32 = 0x0021;
const WM_NCHITTEST: u32 = 0x0084;
const WM_TIMER: u32 = 0x0113;
const WM_APP: u32 = 0x8000;
const WM_APP_REDRAW: u32 = WM_APP + 1;

const HTTRANSPARENT: LRESULT = -1;
const MA_NOACTIVATE: LRESULT = 3;

const SW_HIDE: i32 = 0;
const SW_SHOWNOACTIVATE: i32 = 4;
const HWND_TOPMOST: HWND = -1;
const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOMOVE: u32 = 0x0002;
const SWP_NOACTIVATE: u32 = 0x0010;

const SPI_GETWORKAREA: u32 = 0x0030;
const SM_CXSCREEN: i32 = 0;
const SM_CYSCREEN: i32 = 1;

const ULW_ALPHA: u32 = 0x0000_0002;
const AC_SRC_OVER: u8 = 0x00;
const AC_SRC_ALPHA: u8 = 0x01;
const DIB_RGB_COLORS: u32 = 0;
const BI_RGB: u32 = 0;

const TRANSPARENT: i32 = 1;
const DEFAULT_CHARSET: u32 = 1;
const CLEARTYPE_QUALITY: u32 = 5;
const FW_SEMIBOLD: i32 = 600;
const PS_SOLID: i32 = 0;
const NULL_BRUSH: i32 = 5;
const NULL_PEN: i32 = 8;

const DT_LEFT: u32 = 0x0000_0000;
const DT_VCENTER: u32 = 0x0000_0004;
const DT_SINGLELINE: u32 = 0x0000_0020;
const DT_NOPREFIX: u32 = 0x0000_0800;
const DT_END_ELLIPSIS: u32 = 0x0000_8000;

const WIN_W: i32 = 344;
const WIN_H: i32 = 120;
const MARGIN: i32 = 18;
const PILL_H: i32 = 30;
const TOAST_H: i32 = 72;
const GAP: i32 = 8;
const PILL_RADIUS: f32 = 15.0;
const TOAST_RADIUS: f32 = 12.0;

const PILL_PAD_L: i32 = 11;
const PILL_DOT: i32 = 8;
const PILL_DOT_GAP: i32 = 7;
const PILL_PAD_R: i32 = 13;

const TOAST_TIMER_ID: usize = 1;
const DEFAULT_TOAST_MS: u64 = 3500;

fn rgb(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl Corner {
    fn parse(s: &str) -> Option<Self> {
        match s {
            "top-left" => Some(Corner::TopLeft),
            "top-right" => Some(Corner::TopRight),
            "bottom-left" => Some(Corner::BottomLeft),
            "bottom-right" => Some(Corner::BottomRight),
            _ => None,
        }
    }
}

struct Toast {
    kind: String,
    title: String,
    subtitle: String,
    expires_at: u64,
    seq: u64,
}

struct StatusState {
    text: String,
    recording: bool,
    visible: bool,
}

struct AppState {
    corner: Corner,
    show_status: bool,
    status: StatusState,
    toast: Option<Toast>,
    toast_seq: u64,
    armed_seq: u64,
    quit: bool,
    shown: bool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            corner: Corner::TopRight,
            show_status: true,
            status: StatusState {
                text: String::new(),
                recording: false,
                visible: false,
            },
            toast: None,
            toast_seq: 0,
            armed_seq: 0,
            quit: false,
            shown: false,
        }
    }
}

static APP: OnceLock<Mutex<AppState>> = OnceLock::new();

fn app_state() -> &'static Mutex<AppState> {
    APP.get_or_init(|| Mutex::new(AppState::default()))
}

// ---------------------------------------------------------------------------
// Minimal flat JSON parser (no serde)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum JsonVal {
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
    Other,
}

struct JsonParser<'a> {
    src: &'a [u8],
    i: usize,
}

impl<'a> JsonParser<'a> {
    fn new(line: &'a str) -> Self {
        Self {
            src: line.as_bytes(),
            i: 0,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.i).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.i += 1;
            } else {
                break;
            }
        }
    }

    fn read_hex4(&mut self) -> Option<u16> {
        if self.i + 4 > self.src.len() {
            return None;
        }
        let mut value: u16 = 0;
        for k in 0..4 {
            let b = self.src[self.i + k];
            let digit = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return None,
            };
            value = (value << 4) | digit;
        }
        self.i += 4;
        Some(value)
    }

    fn parse_string(&mut self) -> Option<String> {
        if self.peek() != Some(b'"') {
            return None;
        }
        self.i += 1;
        let mut out: Vec<u8> = Vec::new();
        while self.i < self.src.len() {
            let b = self.src[self.i];
            self.i += 1;
            if b == b'"' {
                return Some(String::from_utf8_lossy(&out).into_owned());
            }
            if b == b'\\' {
                if self.i >= self.src.len() {
                    return None;
                }
                let esc = self.src[self.i];
                self.i += 1;
                match esc {
                    b'"' => out.push(b'"'),
                    b'\\' => out.push(b'\\'),
                    b'/' => out.push(b'/'),
                    b'b' => out.push(0x08),
                    b'f' => out.push(0x0c),
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'u' => {
                        let hi = self.read_hex4()?;
                        let code: u32 = if (0xD800..=0xDBFF).contains(&hi) {
                            if self.i + 1 < self.src.len()
                                && self.src[self.i] == b'\\'
                                && self.src[self.i + 1] == b'u'
                            {
                                self.i += 2;
                                let lo = self.read_hex4()?;
                                if (0xDC00..=0xDFFF).contains(&lo) {
                                    0x10000
                                        + (((hi as u32) - 0xD800) << 10)
                                        + ((lo as u32) - 0xDC00)
                                } else {
                                    0xFFFD
                                }
                            } else {
                                0xFFFD
                            }
                        } else if (0xDC00..=0xDFFF).contains(&hi) {
                            0xFFFD
                        } else {
                            hi as u32
                        };
                        let ch = char::from_u32(code).unwrap_or('\u{FFFD}');
                        let mut buf = [0u8; 4];
                        out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                    }
                    other => out.push(other),
                }
            } else {
                out.push(b);
            }
        }
        None
    }

    fn skip_nested(&mut self) {
        let mut depth = 0i32;
        let mut in_string = false;
        let mut escape = false;
        while self.i < self.src.len() {
            let b = self.src[self.i];
            self.i += 1;
            if in_string {
                if escape {
                    escape = false;
                } else if b == b'\\' {
                    escape = true;
                } else if b == b'"' {
                    in_string = false;
                }
                continue;
            }
            match b {
                b'"' => in_string = true,
                b'{' | b'[' => depth += 1,
                b'}' | b']' => {
                    depth -= 1;
                    if depth <= 0 {
                        break;
                    }
                }
                _ => {}
            }
        }
    }

    fn parse_value(&mut self) -> JsonVal {
        self.skip_ws();
        match self.peek() {
            Some(b'"') => match self.parse_string() {
                Some(s) => JsonVal::Str(s),
                None => JsonVal::Other,
            },
            Some(b't') => {
                if self.src[self.i..].starts_with(b"true") {
                    self.i += 4;
                    JsonVal::Bool(true)
                } else {
                    self.i += 1;
                    JsonVal::Other
                }
            }
            Some(b'f') => {
                if self.src[self.i..].starts_with(b"false") {
                    self.i += 5;
                    JsonVal::Bool(false)
                } else {
                    self.i += 1;
                    JsonVal::Other
                }
            }
            Some(b'n') => {
                if self.src[self.i..].starts_with(b"null") {
                    self.i += 4;
                    JsonVal::Null
                } else {
                    self.i += 1;
                    JsonVal::Other
                }
            }
            Some(c) if c == b'-' || c.is_ascii_digit() => {
                let start = self.i;
                self.i += 1;
                while let Some(c) = self.peek() {
                    if c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'E' | b'+' | b'-') {
                        self.i += 1;
                    } else {
                        break;
                    }
                }
                let s = String::from_utf8_lossy(&self.src[start..self.i]);
                match s.parse::<f64>() {
                    Ok(n) => JsonVal::Num(n),
                    Err(_) => JsonVal::Other,
                }
            }
            Some(b'{') | Some(b'[') => {
                self.skip_nested();
                JsonVal::Other
            }
            _ => {
                self.i += 1;
                JsonVal::Other
            }
        }
    }
}

fn parse_object(line: &str) -> Vec<(String, JsonVal)> {
    let mut p = JsonParser::new(line);
    let mut out = Vec::new();
    p.skip_ws();
    if p.peek() != Some(b'{') {
        return out;
    }
    p.i += 1;
    loop {
        p.skip_ws();
        match p.peek() {
            Some(b'}') => break,
            None => break,
            _ => {}
        }
        let key = match p.parse_string() {
            Some(k) => k,
            None => break,
        };
        p.skip_ws();
        if p.peek() != Some(b':') {
            break;
        }
        p.i += 1;
        p.skip_ws();
        let val = p.parse_value();
        out.push((key, val));
        p.skip_ws();
        match p.peek() {
            Some(b',') => {
                p.i += 1;
            }
            Some(b'}') => break,
            _ => break,
        }
    }
    out
}

fn get_string(obj: &[(String, JsonVal)], key: &str) -> Option<String> {
    obj.iter().find(|(k, _)| k == key).and_then(|(_, v)| match v {
        JsonVal::Str(s) => Some(s.clone()),
        _ => None,
    })
}

fn get_bool(obj: &[(String, JsonVal)], key: &str) -> Option<bool> {
    obj.iter().find(|(k, _)| k == key).and_then(|(_, v)| match v {
        JsonVal::Bool(b) => Some(*b),
        JsonVal::Str(s) => match s.as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        },
        JsonVal::Num(n) => Some(*n != 0.0),
        _ => None,
    })
}

fn get_number(obj: &[(String, JsonVal)], key: &str) -> Option<f64> {
    obj.iter().find(|(k, _)| k == key).and_then(|(_, v)| match v {
        JsonVal::Num(n) => Some(*n),
        JsonVal::Str(s) => s.parse::<f64>().ok(),
        _ => None,
    })
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

fn apply_command(line: &str) -> bool {
    let obj = parse_object(line);
    let cmd = get_string(&obj, "cmd").unwrap_or_default();
    let mut st = match app_state().lock() {
        Ok(g) => g,
        Err(_) => return false,
    };

    match cmd.as_str() {
        "toast" => {
            let kind = get_string(&obj, "kind").unwrap_or_else(|| "info".to_string());
            let title = get_string(&obj, "title").unwrap_or_default();
            let subtitle = get_string(&obj, "subtitle").unwrap_or_default();
            let duration_ms = get_number(&obj, "duration_ms")
                .map(|v| v.round() as i64)
                .unwrap_or(DEFAULT_TOAST_MS as i64)
                .clamp(200, 30_000) as u64;
            st.toast_seq = st.toast_seq.wrapping_add(1);
            let seq = st.toast_seq;
            let now = unsafe { GetTickCount64() };
            st.toast = Some(Toast {
                kind,
                title,
                subtitle,
                expires_at: now.saturating_add(duration_ms),
                seq,
            });
            false
        }
        "status" => {
            if let Some(text) = get_string(&obj, "text") {
                st.status.text = text;
            }
            if let Some(recording) = get_bool(&obj, "recording") {
                st.status.recording = recording;
            }
            if let Some(visible) = get_bool(&obj, "visible") {
                st.status.visible = visible;
            }
            false
        }
        "configure" | "config" => {
            if let Some(corner) = get_string(&obj, "corner").and_then(|s| Corner::parse(&s)) {
                st.corner = corner;
            }
            if let Some(show) = get_bool(&obj, "show_status")
                .or_else(|| get_bool(&obj, "showStatus"))
            {
                st.show_status = show;
            }
            false
        }
        "hide" => {
            st.status.visible = false;
            st.toast = None;
            false
        }
        "quit" | "exit" => {
            st.quit = true;
            true
        }
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

fn accent_for_kind(kind: &str) -> (u8, u8, u8) {
    match kind {
        "saved" | "buffer-on" => (34, 197, 94),          // green
        "bookmark" | "autoclip" | "buffer-off" => (245, 158, 11), // amber
        "error" => (239, 68, 68),                        // red
        "screenshot" => (6, 182, 212),                   // cyan
        "info" | "recorded" | _ => (59, 130, 246),       // blue
    }
}

struct Shape {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    r: f32,
}

fn rounded_rect_coverage(px: i32, py: i32, s: &Shape) -> f32 {
    if px < s.x - 1 || px > s.x + s.w || py < s.y - 1 || py > s.y + s.h {
        return 0.0;
    }
    let hx = s.w as f32 * 0.5;
    let hy = s.h as f32 * 0.5;
    let r = s.r.min(hx).min(hy);
    let cx = px as f32 + 0.5 - (s.x as f32 + hx);
    let cy = py as f32 + 0.5 - (s.y as f32 + hy);
    let qx = cx.abs() - (hx - r);
    let qy = cy.abs() - (hy - r);
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt()
        + qx.max(qy).min(0.0)
        - r;
    (0.5 - outside).clamp(0.0, 1.0)
}

unsafe fn fill_rect(hdc: HDC, x: i32, y: i32, w: i32, h: i32, color: (u8, u8, u8)) {
    let brush = CreateSolidBrush(rgb(color.0, color.1, color.2));
    if brush == 0 {
        return;
    }
    let rect = RECT {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    };
    FillRect(hdc, &rect, brush);
    DeleteObject(brush);
}

unsafe fn draw_text(
    hdc: HDC,
    font: HFONT,
    color: u32,
    text: &str,
    rect: &mut RECT,
    format: u32,
) {
    if font == 0 || text.is_empty() {
        return;
    }
    let utf16: Vec<u16> = text.encode_utf16().collect();
    let prev_font = SelectObject(hdc, font);
    let prev_color = SetTextColor(hdc, color);
    let prev_bk = SetBkMode(hdc, TRANSPARENT);
    DrawTextW(hdc, utf16.as_ptr(), utf16.len() as i32, rect, format);
    SetBkMode(hdc, prev_bk);
    SetTextColor(hdc, prev_color);
    SelectObject(hdc, prev_font);
}

unsafe fn render_overlay(hwnd: HWND, st: &mut AppState) {
    let pill_visible = st.show_status && st.status.visible && !st.status.text.is_empty();
    let has_toast = st.toast.is_some();

    if !pill_visible && !has_toast {
        if st.shown {
            ShowWindow(hwnd, SW_HIDE);
            st.shown = false;
        }
        return;
    }

    // Snapshot values so we can mutate `st.shown` at the end.
    let corner = st.corner;
    let status_text = st.status.text.clone();
    let status_recording = st.status.recording;
    let toast_info = st
        .toast
        .as_ref()
        .map(|t| (t.kind.clone(), t.title.clone(), t.subtitle.clone()));

    // Primary monitor work area, with sensible fallbacks.
    let mut work = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if SystemParametersInfoW(
        SPI_GETWORKAREA,
        0,
        &mut work as *mut RECT as *mut c_void,
        0,
    ) == 0
        || work.right <= work.left
        || work.bottom <= work.top
    {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        work = RECT {
            left: 0,
            top: 0,
            right: if w > 0 { w } else { 1920 },
            bottom: if h > 0 { h } else { 1080 },
        };
    }

    let (win_x, win_y) = match corner {
        Corner::TopLeft => (work.left + MARGIN, work.top + MARGIN),
        Corner::TopRight => (work.right - WIN_W - MARGIN, work.top + MARGIN),
        Corner::BottomLeft => (work.left + MARGIN, work.bottom - WIN_H - MARGIN),
        Corner::BottomRight => (work.right - WIN_W - MARGIN, work.bottom - WIN_H - MARGIN),
    };

    let mem_dc = CreateCompatibleDC(0);
    if mem_dc == 0 {
        return;
    }

    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: WIN_W,
            biHeight: -WIN_H,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: (WIN_W * WIN_H * 4) as u32,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [0],
    };

    let mut bits: *mut c_void = null_mut();
    let bmp = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, 0, 0);
    if bmp == 0 || bits.is_null() {
        DeleteDC(mem_dc);
        return;
    }
    let old_bmp = SelectObject(mem_dc, bmp);
    std::ptr::write_bytes(bits as *mut u8, 0, (WIN_W * WIN_H * 4) as usize);

    let ui_face = wide("Segoe UI");
    let title_font = CreateFontW(
        -15,
        0,
        0,
        0,
        FW_SEMIBOLD,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        0,
        0,
        CLEARTYPE_QUALITY,
        0,
        ui_face.as_ptr(),
    );
    let subtitle_font = CreateFontW(
        -12,
        0,
        0,
        0,
        400,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        0,
        0,
        CLEARTYPE_QUALITY,
        0,
        ui_face.as_ptr(),
    );
    let pill_font = CreateFontW(
        -12,
        0,
        0,
        0,
        FW_SEMIBOLD,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        0,
        0,
        CLEARTYPE_QUALITY,
        0,
        ui_face.as_ptr(),
    );

    // Measure the status text for the pill width.
    let status_wide: Vec<u16> = status_text.encode_utf16().collect();
    let mut text_size = SIZE { cx: 0, cy: 0 };
    if !status_wide.is_empty() && pill_font != 0 {
        let prev = SelectObject(mem_dc, pill_font);
        GetTextExtentPoint32W(
            mem_dc,
            status_wide.as_ptr(),
            status_wide.len() as i32,
            &mut text_size,
        );
        SelectObject(mem_dc, prev);
    }
    let pill_w = if pill_visible {
        (PILL_PAD_L + PILL_DOT + PILL_DOT_GAP + text_size.cx + PILL_PAD_R).clamp(84, WIN_W)
    } else {
        0
    };

    // Layout relative to the anchored corner.
    let mut pill_x = 0;
    let mut pill_y = 0;
    let mut toast_x = 0;
    let mut toast_y = 0;
    match corner {
        Corner::TopLeft | Corner::TopRight => {
            let align_right = matches!(corner, Corner::TopRight);
            if pill_visible {
                pill_y = 0;
                pill_x = if align_right { WIN_W - pill_w } else { 0 };
            }
            if has_toast {
                toast_x = 0;
                toast_y = if pill_visible { PILL_H + GAP } else { 0 };
            }
        }
        Corner::BottomLeft | Corner::BottomRight => {
            let align_right = matches!(corner, Corner::BottomRight);
            if pill_visible {
                pill_y = WIN_H - PILL_H;
                pill_x = if align_right { WIN_W - pill_w } else { 0 };
            }
            if has_toast {
                toast_x = 0;
                toast_y = if pill_visible {
                    WIN_H - PILL_H - GAP - TOAST_H
                } else {
                    WIN_H - TOAST_H
                };
            }
        }
    }

    let mut shapes: Vec<Shape> = Vec::with_capacity(2);

    // --- Toast card --------------------------------------------------------
    if let Some((kind, title, subtitle)) = toast_info {
        shapes.push(Shape {
            x: toast_x,
            y: toast_y,
            w: WIN_W,
            h: TOAST_H,
            r: TOAST_RADIUS,
        });

        // Base card fill (full rect; the alpha mask rounds the corners).
        fill_rect(mem_dc, toast_x, toast_y, WIN_W, TOAST_H, (17, 19, 25));

        // Subtle outline.
        let border_pen = CreatePen(PS_SOLID, 1, rgb(42, 48, 61));
        if border_pen != 0 {
            let old_pen = SelectObject(mem_dc, border_pen);
            let old_brush = SelectObject(mem_dc, GetStockObject(NULL_BRUSH));
            let (radius, _) = (24, 24);
            RoundRect(
                mem_dc,
                toast_x,
                toast_y,
                toast_x + WIN_W,
                toast_y + TOAST_H,
                radius,
                radius,
            );
            SelectObject(mem_dc, old_brush);
            SelectObject(mem_dc, old_pen);
            DeleteObject(border_pen);
        }

        // Crisp colored accent bar on the left edge.
        let accent = accent_for_kind(&kind);
        fill_rect(mem_dc, toast_x, toast_y, 4, TOAST_H, accent);

        // Text.
        let text_x = toast_x + 20;
        let text_w = WIN_W - 20 - 16;
        let title_color = rgb(244, 246, 250);
        let subtitle_color = rgb(154, 163, 178);
        let flags = DT_LEFT | DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX;
        let has_title = !title.is_empty();
        let has_subtitle = !subtitle.is_empty();

        if has_title && has_subtitle {
            let mut title_rect = RECT {
                left: text_x,
                top: toast_y + 10,
                right: text_x + text_w,
                bottom: toast_y + 36,
            };
            draw_text(
                mem_dc,
                title_font,
                title_color,
                &title,
                &mut title_rect,
                flags,
            );
            let mut subtitle_rect = RECT {
                left: text_x,
                top: toast_y + 35,
                right: text_x + text_w,
                bottom: toast_y + 60,
            };
            draw_text(
                mem_dc,
                subtitle_font,
                subtitle_color,
                &subtitle,
                &mut subtitle_rect,
                flags,
            );
        } else if has_title {
            let mut title_rect = RECT {
                left: text_x,
                top: toast_y,
                right: text_x + text_w,
                bottom: toast_y + TOAST_H,
            };
            draw_text(
                mem_dc,
                title_font,
                title_color,
                &title,
                &mut title_rect,
                flags,
            );
        } else if has_subtitle {
            let mut subtitle_rect = RECT {
                left: text_x,
                top: toast_y,
                right: text_x + text_w,
                bottom: toast_y + TOAST_H,
            };
            draw_text(
                mem_dc,
                subtitle_font,
                subtitle_color,
                &subtitle,
                &mut subtitle_rect,
                flags,
            );
        }
    }

    // --- Status pill -------------------------------------------------------
    if pill_visible {
        shapes.push(Shape {
            x: pill_x,
            y: pill_y,
            w: pill_w,
            h: PILL_H,
            r: PILL_RADIUS,
        });

        fill_rect(mem_dc, pill_x, pill_y, pill_w, PILL_H, (15, 17, 23));

        // Subtle outline.
        let border_pen = CreatePen(PS_SOLID, 1, rgb(45, 51, 64));
        if border_pen != 0 {
            let old_pen = SelectObject(mem_dc, border_pen);
            let old_brush = SelectObject(mem_dc, GetStockObject(NULL_BRUSH));
            RoundRect(
                mem_dc,
                pill_x,
                pill_y,
                pill_x + pill_w,
                pill_y + PILL_H,
                30,
                30,
            );
            SelectObject(mem_dc, old_brush);
            SelectObject(mem_dc, old_pen);
            DeleteObject(border_pen);
        }

        // Accent dot (red while recording, green otherwise).
        let dot_color = if status_recording {
            (239, 68, 68)
        } else {
            (34, 197, 94)
        };
        let dot_brush = CreateSolidBrush(rgb(dot_color.0, dot_color.1, dot_color.2));
        if dot_brush != 0 {
            let old_brush = SelectObject(mem_dc, dot_brush);
            let old_pen = SelectObject(mem_dc, GetStockObject(NULL_PEN));
            let dot_x = pill_x + PILL_PAD_L;
            let dot_y = pill_y + (PILL_H - PILL_DOT) / 2;
            Ellipse(
                mem_dc,
                dot_x,
                dot_y,
                dot_x + PILL_DOT,
                dot_y + PILL_DOT,
            );
            SelectObject(mem_dc, old_pen);
            SelectObject(mem_dc, old_brush);
            DeleteObject(dot_brush);
        }

        // Pill text.
        let text_left = pill_x + PILL_PAD_L + PILL_DOT + PILL_DOT_GAP;
        let text_right = pill_x + pill_w - PILL_PAD_R;
        let mut pill_rect = RECT {
            left: text_left,
            top: pill_y,
            right: text_right,
            bottom: pill_y + PILL_H,
        };
        draw_text(
            mem_dc,
            pill_font,
            rgb(240, 243, 248),
            &status_text,
            &mut pill_rect,
            DT_LEFT | DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX,
        );
    }

    // Flush GDI batches before reading the DIB for alpha fix-up.
    GdiFlush();

    // Force per-pixel alpha: GDI leaves the alpha byte of a 32bpp DIB at 0.
    // Shapes are opaque; only their rounded edges need anti-aliased coverage,
    // and pixels outside every shape are fully transparent.
    let buf = bits as *mut u8;
    let total = (WIN_W * WIN_H) as usize;
    for idx in 0..total {
        let px = (idx % WIN_W as usize) as i32;
        let py = (idx / WIN_W as usize) as i32;
        let mut cov: f32 = 0.0;
        for s in &shapes {
            let c = rounded_rect_coverage(px, py, s);
            if c > cov {
                cov = c;
            }
        }
        let off = idx * 4;
        if cov <= 0.0 {
            *buf.add(off) = 0;
            *buf.add(off + 1) = 0;
            *buf.add(off + 2) = 0;
            *buf.add(off + 3) = 0;
        } else if cov >= 1.0 {
            *buf.add(off + 3) = 255;
        } else {
            let a = (cov * 255.0).round().clamp(0.0, 255.0) as u8;
            let b = ((*buf.add(off) as f32) * cov).round().clamp(0.0, 255.0) as u8;
            let g = ((*buf.add(off + 1) as f32) * cov)
                .round()
                .clamp(0.0, 255.0) as u8;
            let r = ((*buf.add(off + 2) as f32) * cov)
                .round()
                .clamp(0.0, 255.0) as u8;
            *buf.add(off) = b;
            *buf.add(off + 1) = g;
            *buf.add(off + 2) = r;
            *buf.add(off + 3) = a;
        }
    }

    // Push the buffer to the layered window (also repositions it).
    let pt_dst = POINT {
        x: win_x,
        y: win_y,
    };
    let size = SIZE {
        cx: WIN_W,
        cy: WIN_H,
    };
    let pt_src = POINT { x: 0, y: 0 };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA,
    };
    let updated = UpdateLayeredWindow(
        hwnd,
        0,
        &pt_dst,
        &size,
        mem_dc,
        &pt_src,
        0,
        &blend,
        ULW_ALPHA,
    );
    if updated != 0 && !st.shown {
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        st.shown = true;
    }

    // Release GDI resources (after UpdateLayeredWindow has copied the surface).
    SelectObject(mem_dc, old_bmp);
    DeleteObject(bmp);
    DeleteDC(mem_dc);
    DeleteObject(title_font);
    DeleteObject(subtitle_font);
    DeleteObject(pill_font);
}

// ---------------------------------------------------------------------------
// Window procedure & entry point
// ---------------------------------------------------------------------------

unsafe extern "system" fn wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => HTTRANSPARENT,
        WM_MOUSEACTIVATE => MA_NOACTIVATE,
        WM_ERASEBKGND => 1,
        WM_APP_REDRAW => {
            let quit;
            {
                let mut st = match app_state().lock() {
                    Ok(g) => g,
                    Err(_) => return 0,
                };
                quit = st.quit;
                if !quit {
                    // Arm/reset the toast auto-hide timer whenever a new toast
                    // arrived. Using the absolute expiry time makes a racing
                    // timer event harmless.
                    let pending = st.toast.as_ref().map(|t| (t.seq, t.expires_at));
                    if let Some((seq, expires_at)) = pending {
                        if seq != st.armed_seq {
                            let now = GetTickCount64();
                            let remaining = expires_at.saturating_sub(now).max(1);
                            SetTimer(
                                hwnd,
                                TOAST_TIMER_ID,
                                remaining.min(u32::MAX as u64) as u32,
                                None,
                            );
                            st.armed_seq = seq;
                        }
                    }
                    render_overlay(hwnd, &mut st);
                }
            }
            if quit {
                DestroyWindow(hwnd);
            }
            0
        }
        WM_TIMER if wparam == TOAST_TIMER_ID => {
            let mut st = match app_state().lock() {
                Ok(g) => g,
                Err(_) => return 0,
            };
            let expiry = st.toast.as_ref().map(|t| t.expires_at);
            if let Some(expires_at) = expiry {
                let now = GetTickCount64();
                if now >= expires_at {
                    st.toast = None;
                    KillTimer(hwnd, TOAST_TIMER_ID);
                    render_overlay(hwnd, &mut st);
                } else {
                    let remaining = (expires_at - now).max(1);
                    SetTimer(
                        hwnd,
                        TOAST_TIMER_ID,
                        remaining.min(u32::MAX as u64) as u32,
                        None,
                    );
                }
            } else {
                KillTimer(hwnd, TOAST_TIMER_ID);
            }
            0
        }
        WM_DESTROY => {
            KillTimer(hwnd, TOAST_TIMER_ID);
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn main() {
    // Initialise state before any thread or window can touch it.
    let _ = app_state();

    unsafe {
        let hinstance = GetModuleHandleW(null());
        let class_name = wide("RewindOverlayWindow");
        let window_name = wide("Rewind Overlay");

        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(wndproc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: 0,
            hCursor: 0,
            hbrBackground: 0,
            lpszMenuName: null(),
            lpszClassName: class_name.as_ptr(),
            hIconSm: 0,
        };
        if RegisterClassExW(&wc) == 0 {
            return;
        }

        let ex_style = WS_EX_LAYERED
            | WS_EX_TRANSPARENT
            | WS_EX_TOPMOST
            | WS_EX_NOACTIVATE
            | WS_EX_TOOLWINDOW;
        let hwnd = CreateWindowExW(
            ex_style,
            class_name.as_ptr(),
            window_name.as_ptr(),
            WS_POPUP,
            0,
            0,
            WIN_W,
            WIN_H,
            0,
            0,
            hinstance,
            null_mut(),
        );
        if hwnd == 0 {
            UnregisterClassW(class_name.as_ptr(), hinstance);
            return;
        }

        // stdin reader thread: parse commands and wake the UI thread.
        let reader = thread::spawn(move || {
            let stdin = std::io::stdin();
            let mut input = BufReader::new(stdin.lock());
            let mut line = String::new();
            loop {
                line.clear();
                match input.read_line(&mut line) {
                    Ok(0) => {
                        if let Ok(mut st) = app_state().lock() {
                            st.quit = true;
                        }
                        PostMessageW(hwnd, WM_APP_REDRAW, 0, 0);
                        break;
                    }
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let should_quit = apply_command(trimmed);
                        PostMessageW(hwnd, WM_APP_REDRAW, 0, 0);
                        if should_quit {
                            break;
                        }
                    }
                    Err(_) => {
                        if let Ok(mut st) = app_state().lock() {
                            st.quit = true;
                        }
                        PostMessageW(hwnd, WM_APP_REDRAW, 0, 0);
                        break;
                    }
                }
            }
        });

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = reader.join();
        UnregisterClassW(class_name.as_ptr(), hinstance);
    }
}
