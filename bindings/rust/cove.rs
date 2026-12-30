// UTF-8 strings cross the WebAssembly boundary as pointer/length pairs.
// The JS adapter copies outgoing strings before returning to Rust.
#![allow(dead_code)] // An app uses only a subset of the public SDK.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::rc::Rc;

#[link(wasm_import_module = "cove")]
extern "C" {
    #[link_name = "call"]
    fn send(method: *const u8, mlen: usize, args: *const u8, alen: usize, id: usize);
    #[link_name = "finish"]
    fn display(data: *const u8, len: usize, ok: bool, code_len: usize);
    #[link_name = "respond"]
    fn respond(invocation: i32, data: *const u8, len: usize, ok: bool, code_len: usize);
}

#[derive(Debug)]
pub struct CoveError {
    pub code: String,
    pub message: String,
}

pub type Reply = Result<String, String>;
pub type Response = Result<String, CoveError>;
struct PendingCall {
    done: Box<dyn FnOnce(Response)>,
    registering: Option<i32>,
}
pub type ActionReply = Box<dyn FnOnce(Response)>;
enum Listener {
    Context(Box<dyn Fn(String)>),
    Action(Box<dyn Fn(String, ActionReply)>),
}
thread_local! {
    static PENDING: RefCell<Vec<Option<PendingCall>>> = const { RefCell::new(Vec::new()) };
    static LISTENERS: RefCell<BTreeMap<i32, Rc<Listener>>> = const { RefCell::new(BTreeMap::new()) };
    static NEXT_LISTENER: Cell<i32> = const { Cell::new(1) };
}

/// Structured SDK arguments. Objects and arrays borrow their members only until dispatch.
pub enum Value<'a> {
    Null,
    Bool(bool),
    Number(f64),
    Text(&'a str),
    Array(&'a [Value<'a>]),
    Object(&'a [(&'a str, Value<'a>)]),
}

pub type SqlValue<'a> = Value<'a>;

impl Value<'_> {
    pub fn json(&self) -> Result<String, CoveError> {
        let mut out = String::new();
        self.encode(&mut out)?;
        Ok(out)
    }

    fn encode(&self, out: &mut String) -> Result<(), CoveError> {
        match self {
            Self::Null => out.push_str("null"),
            Self::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
            Self::Number(value) if value.is_finite() => write!(out, "{}", value).unwrap(),
            Self::Number(_) => {
                return Err(CoveError {
                    code: "invalid_arguments".into(),
                    message: "JSON requires finite numbers.".into(),
                })
            }
            Self::Text(value) => out.push_str(&quote(value)),
            Self::Array(values) => {
                out.push('[');
                for (i, value) in values.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    value.encode(out)?;
                }
                out.push(']');
            }
            Self::Object(fields) => {
                out.push('{');
                for (i, (name, value)) in fields.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&quote(name));
                    out.push(':');
                    value.encode(out)?;
                }
                out.push('}');
            }
        }
        Ok(())
    }
}

pub fn call_values(method: &str, args: &[Value<'_>], done: impl FnOnce(Response) + 'static) {
    match Value::Array(args).json() {
        Ok(json) => call_detailed(method, &json, done),
        Err(error) => done(Err(error)),
    }
}

/// Send a JSON argument array. Success returns JSON, failure returns plain text.
pub fn call(method: &str, args: &str, done: impl FnOnce(Reply) + 'static) {
    call_detailed(method, args, move |response| {
        done(response.map_err(|error| error.message))
    })
}

/// Like call, preserving the host's error code for programmatic recovery.
pub fn call_detailed(method: &str, args: &str, done: impl FnOnce(Response) + 'static) {
    request(method, args, None, done)
}

fn request(
    method: &str,
    args: &str,
    registering: Option<i32>,
    done: impl FnOnce(Response) + 'static,
) {
    let id = PENDING.with_borrow_mut(|pending| {
        let id = pending
            .iter()
            .position(Option::is_none)
            .unwrap_or(pending.len());
        if id == pending.len() {
            pending.push(None);
        }
        pending[id] = Some(PendingCall {
            done: Box::new(done),
            registering,
        });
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
    send_response(0, response)
}

fn send_response(invocation: i32, response: Response) {
    let (text, ok, prefix) = match response {
        Ok(value) => (value, true, 0),
        Err(error) => {
            let prefix = error.code.len();
            (error.code + &error.message, false, prefix)
        }
    };
    unsafe {
        if invocation == 0 {
            display(text.as_ptr(), text.len(), ok, prefix)
        } else {
            respond(invocation, text.as_ptr(), text.len(), ok, prefix)
        }
    }
}

fn listen(listener: Listener) -> i32 {
    let id = NEXT_LISTENER.with(|next| {
        let id = next.get();
        next.set(id + 1);
        id
    });
    LISTENERS.with_borrow_mut(|entries| entries.insert(id, Rc::new(listener)));
    id
}

fn remove_listener(id: i32) {
    LISTENERS.with_borrow_mut(|entries| entries.remove(&id));
}

/// The handler receives [input, reviewed] as JSON and may respond after further SDK calls.
pub fn register_action(
    name: &str,
    handler: impl Fn(String, ActionReply) + 'static,
    done: impl FnOnce(Response) + 'static,
) {
    let id = listen(Listener::Action(Box::new(handler)));
    let args = format!("[{},{}]", quote(name), id);
    request("actions.register", &args, Some(id), done);
}

/// The first [context] notification can arrive before registration completes.
pub fn on_context_change(
    handler: impl Fn(String) + 'static,
    done: impl FnOnce(Result<i32, CoveError>) + 'static,
) {
    let id = listen(Listener::Context(Box::new(handler)));
    request(
        "ui.onContextChange",
        &format!("[{}]", id),
        Some(id),
        move |result| done(result.map(|_| id)),
    );
}

pub fn off_context_change(id: i32, done: impl FnOnce(Response) + 'static) {
    call_detailed("ui.offContextChange", &format!("[{}]", id), move |result| {
        if result.is_ok() {
            remove_listener(id);
        }
        done(result)
    });
}

pub fn query(sql: &str, params: &[&str], done: impl FnOnce(Reply) + 'static) {
    let values = params
        .iter()
        .map(|s| quote(s))
        .collect::<Vec<_>>()
        .join(",");
    call("sql.query", &format!("[{},[{}]]", quote(sql), values), done);
}

pub fn query_values(sql: &str, params: &[SqlValue<'_>], done: impl FnOnce(Response) + 'static) {
    call_values("sql.query", &[Value::Text(sql), Value::Array(params)], done);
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
unsafe extern "C" fn cove_event(ptr: *mut u8, len: usize, listener: i32, invocation: i32) {
    let args = take_text(ptr, len);
    // Drop the registry borrow before calling reentrant application code.
    let entry = LISTENERS.with_borrow(|entries| entries.get(&listener).cloned());
    match (entry.as_deref(), invocation) {
        (Some(Listener::Context(handler)), 0) => handler(args),
        (_, 0) => (),
        (Some(Listener::Action(handler)), _) => handler(
            args,
            Box::new(move |result| send_response(invocation, result)),
        ),
        _ => send_response(
            invocation,
            Err(CoveError {
                code: "callback_failed".into(),
                message: "No active action handler.".into(),
            }),
        ),
    }
}

#[no_mangle]
unsafe extern "C" fn cove_done(ptr: *mut u8, len: usize, id: usize, status: i32, code_len: usize) {
    let text = take_text(ptr, len);
    let call = PENDING
        .with_borrow_mut(|pending| pending[id].take())
        .unwrap();
    // A run may end before the bridge installs a listener. Release its
    // captures even when the application callback must not run.
    if status != 1 {
        if let Some(listener) = call.registering {
            remove_listener(listener);
        }
    }
    if status == -1 {
        return; // Discarded reply from a completed run.
    }
    (call.done)(if status == 1 {
        Ok(text)
    } else {
        let (code, message) = text.split_at(code_len);
        Err(CoveError {
            code: code.into(),
            message: message.into(),
        })
    });
}

// Generated by bindings/generate.mjs from js/src/contract.ts.
pub fn local_orient(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.orient", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_unwarp(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.unwarp", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_layout(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.layout", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_table(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.table", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_cutout(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.cutout", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_depth(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.depth", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_embed(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.embed", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_denoise(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.denoise", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_segments(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("local.segments", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn local_rerank(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("local.rerank", &[Value::Object(options)], done);
}

pub fn version(done: impl FnOnce(Response) + 'static) {
    call_values("version", &[], done);
}

pub fn sdk_version(done: impl FnOnce(Response) + 'static) {
    call_values("sdkVersion", &[], done);
}

pub fn supports(method: &str, done: impl FnOnce(Response) + 'static) {
    call_values("supports", &[Value::Text(method)], done);
}

pub fn browser_tabs_list(done: impl FnOnce(Response) + 'static) {
    call_values("browser.tabs.list", &[], done);
}

pub fn browser_tabs_prepare(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("browser.tabs.prepare", &[Value::Object(options)], done);
}

pub fn browser_tabs_commit(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("browser.tabs.commit", &[Value::Object(options)], done);
}

pub fn browser_open_source(source: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("browser.openSource", &[Value::Object(source)], done);
}

pub fn browser_request_session(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("browser.requestSession", &[Value::Object(options)], done);
}

pub fn browser_pick(id: &str, done: impl FnOnce(Response) + 'static) {
    call_values("browser.pick", &[Value::Text(id)], done);
}

pub fn browser_next_page(id: &str, done: impl FnOnce(Response) + 'static) {
    call_values("browser.nextPage", &[Value::Text(id)], done);
}

pub fn browser_extend(id: &str, done: impl FnOnce(Response) + 'static) {
    call_values("browser.extend", &[Value::Text(id)], done);
}

pub fn browser_highlight(id: &str, anchor: Option<&str>, done: impl FnOnce(Response) + 'static) {
    call_values("browser.highlight", &[Value::Text(id), anchor.map_or(Value::Null, Value::Text)], done);
}

pub fn browser_annotate(id: &str, marks: &[Value<'_>], done: impl FnOnce(Response) + 'static) {
    call_values("browser.annotate", &[Value::Text(id), Value::Array(marks)], done);
}

pub fn browser_locate(id: &str, anchor: &str, done: impl FnOnce(Response) + 'static) {
    call_values("browser.locate", &[Value::Text(id), Value::Text(anchor)], done);
}

pub fn browser_close(id: &str, done: impl FnOnce(Response) + 'static) {
    call_values("browser.close", &[Value::Text(id)], done);
}

pub fn ui_accept_browser_table(id: &str, done: impl FnOnce(Response) + 'static) {
    call_values("ui.acceptBrowserTable", &[Value::Text(id)], done);
}

pub fn ui_accept_browser_selection(id: &str, done: impl FnOnce(Response) + 'static) {
    call_values("ui.acceptBrowserSelection", &[Value::Text(id)], done);
}

pub fn ui_get_context(done: impl FnOnce(Response) + 'static) {
    call_values("ui.getContext", &[], done);
}

pub fn ui_open_chrome_setup(done: impl FnOnce(Response) + 'static) {
    call_values("ui.openChromeSetup", &[], done);
}

pub fn ui_request_expand(done: impl FnOnce(Response) + 'static) {
    call_values("ui.requestExpand", &[], done);
}

pub fn ui_open_panel(done: impl FnOnce(Response) + 'static) {
    call_values("ui.openPanel", &[], done);
}

pub fn ui_review_context(done: impl FnOnce(Response) + 'static) {
    call_values("ui.reviewContext", &[], done);
}

pub fn ui_open_panel_with_draft(text: &str, done: impl FnOnce(Response) + 'static) {
    call_values("ui.openPanelWithDraft", &[Value::Text(text)], done);
}

pub fn ui_set_inline_height(height: f64, done: impl FnOnce(Response) + 'static) {
    call_values("ui.setInlineHeight", &[Value::Number(height)], done);
}

pub fn ui_confirm(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("ui.confirm", &[Value::Object(options)], done);
}

pub fn ui_toast(message: &str, done: impl FnOnce(Response) + 'static) {
    call_values("ui.toast", &[Value::Text(message)], done);
}

pub fn health_receive(done: impl FnOnce(Response) + 'static) {
    call_values("health.receive", &[], done);
}

pub fn web_read_page(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("web.readPage", &[Value::Object(options)], done);
}

pub fn media_usage(done: impl FnOnce(Response) + 'static) {
    call_values("media.usage", &[], done);
}

pub fn media_put(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("media.put", &[Value::Object(options)], done);
}

pub fn media_get(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("media.get", &[Value::Object(options)], done);
}

pub fn media_remove(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("media.remove", &[Value::Object(options)], done);
}

pub fn media_supports_export(mime_type: &str, done: impl FnOnce(Response) + 'static) {
    call_values("media.supportsExport", &[Value::Text(mime_type)], done);
}

pub fn media_export(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("media.export", &[Value::Object(options)], done);
}

pub fn audio_open(done: impl FnOnce(Response) + 'static) {
    call_values("audio.open", &[], done);
}

pub fn audio_save(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("audio.save", &[Value::Object(options)], done);
}

pub fn files_open(done: impl FnOnce(Response) + 'static) {
    call_values("files.open", &[], done);
}

pub fn files_save(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("files.save", &[Value::Object(options)], done);
}

pub fn camera_capture(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("camera.capture", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn images_recognize(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("images.recognize", &[Value::Object(options)], done);
}

pub fn images_generate(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("images.generate", &[Value::Object(options)], done);
}

pub fn images_generate_pixel(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("images.generatePixel", &[Value::Object(options)], done);
}

pub fn images_clear_pixel_model(done: impl FnOnce(Response) + 'static) {
    call_values("images.clearPixelModel", &[], done);
}

pub fn images_extract_text(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("images.extractText", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn images_remove_background(done: impl FnOnce(Response) + 'static) {
    call_values("images.removeBackground", &[], done);
}

pub fn speech_speak(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("speech.speak", &[Value::Object(options)], done);
}

pub fn speech_read(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("speech.read", &[Value::Object(options)], done);
}

pub fn speech_set_autoplay(options: &[(&str, Value<'_>)], done: impl FnOnce(Response) + 'static) {
    call_values("speech.setAutoplay", &[Value::Object(options)], done);
}

pub fn speech_record(options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("speech.record", &[options.map_or(Value::Null, Value::Object)], done);
}

pub fn speech_stop_recording(done: impl FnOnce(Response) + 'static) {
    call_values("speech.stopRecording", &[], done);
}

pub fn speech_end_call(done: impl FnOnce(Response) + 'static) {
    call_values("speech.endCall", &[], done);
}

pub fn speech_stop(done: impl FnOnce(Response) + 'static) {
    call_values("speech.stop", &[], done);
}

pub fn speech_transcribe(done: impl FnOnce(Response) + 'static) {
    call_values("speech.transcribe", &[], done);
}

pub fn sql_data_version(done: impl FnOnce(Response) + 'static) {
    call_values("sql.dataVersion", &[], done);
}

pub fn sql_query(sql: &str, params: Option<&[Value<'_>]>, done: impl FnOnce(Response) + 'static) {
    call_values("sql.query", &[Value::Text(sql), params.map_or(Value::Null, Value::Array)], done);
}

pub fn sql_execute(sql: &str, params: Option<&[Value<'_>]>, done: impl FnOnce(Response) + 'static) {
    call_values("sql.execute", &[Value::Text(sql), params.map_or(Value::Null, Value::Array)], done);
}

pub fn sql_transaction(statements: &[Value<'_>], done: impl FnOnce(Response) + 'static) {
    call_values("sql.transaction", &[Value::Array(statements)], done);
}

pub fn sql_migrate(steps: &[Value<'_>], done: impl FnOnce(Response) + 'static) {
    call_values("sql.migrate", &[Value::Array(steps)], done);
}

pub fn ai_generate(prompt: &str, options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("ai.generate", &[Value::Text(prompt), options.map_or(Value::Null, Value::Object)], done);
}

pub fn ai_generate_local(prompt: &str, done: impl FnOnce(Response) + 'static) {
    call_values("ai.generateLocal", &[Value::Text(prompt)], done);
}

pub fn ai_cancel(done: impl FnOnce(Response) + 'static) {
    call_values("ai.cancel", &[], done);
}

pub fn chat_add_to_draft(text: &str, done: impl FnOnce(Response) + 'static) {
    call_values("chat.addToDraft", &[Value::Text(text)], done);
}

pub fn chat_update_reply(text: &str, label: Option<&str>, options: Option<&[(&str, Value<'_>)]>, done: impl FnOnce(Response) + 'static) {
    call_values("chat.updateReply", &[Value::Text(text), label.map_or(Value::Null, Value::Text), options.map_or(Value::Null, Value::Object)], done);
}

pub fn actions_thumbnail_limits(done: impl FnOnce(Response) + 'static) {
    call_values("actions.thumbnailLimits", &[], done);
}
