// UTF-8 strings cross the WebAssembly boundary as pointer/length pairs.
// The JS adapter copies outgoing strings before returning to Rust.
#![allow(dead_code)] // An app uses only a subset of the public SDK.

use std::cell::RefCell;
use std::fmt::Write;

#[link(wasm_import_module = "cove")]
extern "C" {
    #[link_name = "call"]
    fn send(method: *const u8, mlen: usize, args: *const u8, alen: usize, id: usize);
    #[link_name = "finish"]
    fn display(data: *const u8, len: usize, ok: bool, code_len: usize);
}

#[derive(Debug)]
pub struct CoveError {
    pub code: String,
    pub message: String,
}

pub type Reply = Result<String, String>;
pub type Response = Result<String, CoveError>;
type Callback = Box<dyn FnOnce(Response)>;
thread_local! {
    static PENDING: RefCell<Vec<Option<Callback>>> = const { RefCell::new(Vec::new()) };
}

/// Send a JSON argument array. Success returns JSON, failure returns plain text.
pub fn call(method: &str, args: &str, done: impl FnOnce(Reply) + 'static) {
    call_detailed(method, args, move |response| {
        done(response.map_err(|error| error.message))
    })
}

/// Like call, preserving the host's error code for programmatic recovery.
pub fn call_detailed(method: &str, args: &str, done: impl FnOnce(Response) + 'static) {
    let id = PENDING.with_borrow_mut(|pending| {
        let id = pending
            .iter()
            .position(Option::is_none)
            .unwrap_or(pending.len());
        if id == pending.len() {
            pending.push(None);
        }
        pending[id] = Some(Box::new(done));
        id
    });
    unsafe { send(method.as_ptr(), method.len(), args.as_ptr(), args.len(), id) }
}

pub fn finish(reply: Reply) {
    let (text, ok) = match reply {
        Ok(value) => (value, true),
        Err(error) => (error, false),
    };
    unsafe { display(text.as_ptr(), text.len(), ok, 0) }
}

pub fn finish_detailed(response: Response) {
    match response {
        Ok(value) => finish(Ok(value)),
        Err(error) => {
            let code_len = error.code.len();
            let text = error.code + &error.message;
            unsafe { display(text.as_ptr(), text.len(), false, code_len) }
        }
    }
}

pub fn query(sql: &str, params: &[&str], done: impl FnOnce(Reply) + 'static) {
    let values = params
        .iter()
        .map(|s| quote(s))
        .collect::<Vec<_>>()
        .join(",");
    call("sql.query", &format!("[{},[{}]]", quote(sql), values), done);
}

pub fn generate(prompt: &str, done: impl FnOnce(Reply) + 'static) {
    call("ai.generate", &format!("[{}]", quote(prompt)), done);
}

pub fn generate_with_role(prompt: &str, role: &str, done: impl FnOnce(Response) + 'static) {
    let args = format!(r#"[{},{{"role":{}}}]"#, quote(prompt), quote(role));
    call_detailed("ai.generate", &args, done);
}

pub fn open_file(done: impl FnOnce(Response) + 'static) {
    call_detailed("files.open", "[]", done);
}

pub fn save_file(name: &str, text: &str, done: impl FnOnce(Response) + 'static) {
    let args = format!(r#"[{{"name":{},"text":{}}}]"#, quote(name), quote(text));
    call_detailed("files.save", &args, done);
}

pub fn generate_image(prompt: &str, done: impl FnOnce(Response) + 'static) {
    let args = format!(r#"[{{"prompt":{}}}]"#, quote(prompt));
    call_detailed("images.generate", &args, done);
}

pub fn speak(text: &str, language: &str, rate: f64, done: impl FnOnce(Response) + 'static) {
    let args = format!(
        r#"[{{"text":{},"language":{},"rate":{}}}]"#,
        quote(text),
        quote(language),
        rate
    );
    call_detailed("speech.speak", &args, done);
}

pub fn quote(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '"' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            '\0'..='\x1f' => write!(out, "\\u{:04x}", ch as u32).unwrap(),
            _ => out.push(ch),
        }
    }
    out.push('"');
    out
}

#[no_mangle]
extern "C" fn cove_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

// The caller transfers exactly one allocation from cove_alloc to each entry.
unsafe fn take_text(ptr: *mut u8, len: usize) -> String {
    String::from_utf8(Vec::from_raw_parts(ptr, len, len)).unwrap()
}

#[no_mangle]
unsafe extern "C" fn cove_run(ptr: *mut u8, len: usize) {
    super::run(take_text(ptr, len));
}

#[no_mangle]
unsafe extern "C" fn cove_done(ptr: *mut u8, len: usize, id: usize, status: i32, code_len: usize) {
    let text = take_text(ptr, len);
    let done = PENDING
        .with_borrow_mut(|pending| pending[id].take())
        .unwrap();
    if status == -1 {
        return; // Discarded reply from a completed run.
    }
    done(if status == 1 {
        Ok(text)
    } else {
        let (code, message) = text.split_at(code_len);
        Err(CoveError {
            code: code.into(),
            message: message.into(),
        })
    });
}
