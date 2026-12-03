mod attach;
mod token_store;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // mcattach 协议：Rust 代取 /uploads 附件（WebView <img>/<audio> 带不了 Bearer）
    let builder = attach::register(tauri::Builder::default()).plugin(tauri_plugin_opener::init());
    builder
        .setup(|_app| {
            // 环境变量兜底初始值；前端启动后还会经 set_attach_root 注入
            // 与 VITE_API_BASE 一致的主站地址（单一配置源在前端 config.ts）。
            if let Ok(root) = std::env::var("MC_ATTACH_API_ROOT") {
                attach::set_api_root(root);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            token_store::save_token,
            token_store::load_token,
            token_store::clear_token,
            attach::set_attach_root,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
