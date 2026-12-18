// mcattach 协议：附件加载代理。
//
// 背景：`/uploads/**` 必须登录（Bearer 或同源 cookie）。Tauri WebView 的页面
// Origin 默认是 http://tauri.localhost（useHttpsScheme=true 时为 https），与主站不同源，拿不到 mc_auth cookie；
// `<img>`/`<audio>` 标签又无法自定义请求头带 Bearer。因此前端把附件地址写成
// mcattach 协议 URL，本模块在 Rust 侧取出钥匙串里的 token 代为请求主站，
// 把字节流回给 WebView。token 不进 URL、不进 WebView 网络栈。
//
// 只放行站点内附件路径（/uploads/），防止协议被当作通用代理；拒绝 ..
// 段防目录穿越。
use std::io::Read;
use std::sync::OnceLock;

use reqwest::blocking::Client;
use tauri::http::{Response, StatusCode};

use crate::token_store;

/// 页面里引用附件的 URL 协议名（与前端 attachment.ts 保持一致）。
pub const SCHEME: &str = "mcattach";

static CLIENT: OnceLock<Client> = OnceLock::new();
static API_ROOT: OnceLock<String> = OnceLock::new();

fn client() -> &'static Client {
    CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .unwrap_or_default()
    })
}

/// 附件代理用的主站根地址。前端启动时经 set_attach_root 注入（与
/// VITE_API_BASE 同一配置源，避免两处各配一份）；未注入时按开发默认值。
pub fn set_api_root(base: String) {
    let _ = API_ROOT.set(base.trim_end_matches('/').to_string());
}

fn api_root() -> String {
    API_ROOT
        .get()
        .cloned()
        .unwrap_or_else(|| "http://localhost:8080".to_string())
}

#[tauri::command]
pub fn set_attach_root(base: String) -> Result<(), String> {
    set_api_root(base);
    Ok(())
}

/// 从请求路径提取站点内附件路径。Tauri 在 Windows 上把自定义协议映射为
/// http://mcattach.localhost/<path>，macOS/Linux 为 mcattach://localhost/<path>，
/// 因此统一用 uri().path()（恒为 /uploads/... 形式）判断。
fn extract_path(path: &str) -> Option<&str> {
    if !path.starts_with("/uploads/") {
        return None;
    }
    // 防目录穿越：拒绝 .. 段（文件名由服务端生成为随机 hex，正常请求不会出现）
    if path.split('/').any(|seg| seg == "..") {
        return None;
    }
    Some(path)
}

/// 注册 mcattach 协议处理器。
pub fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(SCHEME, move |_ctx, request, responder| {
        let path = request.uri().path().to_string();
        let token = token_store::load_token().ok().flatten();
        let root = api_root();
        // 网络请求放后台线程，避免阻塞主线程
        std::thread::spawn(move || {
            responder.respond(fetch_attachment(&root, &path, token.as_deref()));
        });
    })
}

fn fetch_attachment(api_root: &str, path: &str, token: Option<&str>) -> Response<Vec<u8>> {
    let Some(path) = extract_path(path) else {
        return plain(StatusCode::BAD_REQUEST, b"bad attach path".to_vec());
    };
    let Some(token) = token else {
        return plain(StatusCode::UNAUTHORIZED, b"not signed in".to_vec());
    };

    let url = format!("{api_root}{path}");
    let resp = match client()
        .get(&url)
        .header("Authorization", format!("Bearer {token}"))
        .send()
    {
        Ok(r) => r,
        Err(_) => return plain(StatusCode::BAD_GATEWAY, b"attachment fetch failed".to_vec()),
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    // 附件体积受服务端上限约束（图片 8MB / 语音 5MB / 视频 30MB），
    // 一次读完回给 WebView，实现比流式分块简单且足够。
    let mut body: Vec<u8> = Vec::new();
    let mut stream = resp;
    let read = stream.read_to_end(&mut body);

    let ok = read.is_ok() && status.is_success();
    Response::builder()
        .status(if ok { status } else { StatusCode::BAD_GATEWAY })
        .header(
            "Content-Type",
            if ok {
                content_type
            } else {
                "text/plain; charset=utf-8".into()
            },
        )
        // 附件文件名服务端随机生成不可变，可放心缓存；仅本 WebView 私有
        .header("Cache-Control", "private, max-age=86400")
        .body(body)
        .unwrap_or_else(|_| plain(StatusCode::BAD_GATEWAY, b"response build failed".to_vec()))
}

fn plain(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .body(body)
        .unwrap_or_default()
}
