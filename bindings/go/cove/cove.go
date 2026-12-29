// Package cove connects a browser Go program to the Cove Mini App SDK.
package cove

import (
	"encoding/json"
	"errors"
	"sync"
	"syscall/js"
)

var bridge = js.Global().Get("CoveBridge")

// OnRun registers the input handler for the lifetime of the page.
func OnRun(handler func(string)) {
	OnRunAsync(func(input string, _ Callback) { handler(input) })
}

// OnRunAsync supplies a completion bound to this run. Pass it to SDK calls
// made from timers or goroutines instead of using the synchronous Finish.
func OnRunAsync(handler func(input string, complete Callback)) {
	OnRunScoped(func(_ Run, text string, complete Callback) { handler(text, complete) })
}

// Run binds delayed work to its original invocation. Use run.Call in
// goroutines and timers, including those scheduled before the next input.
type Run struct{ id js.Value }

func OnRunScoped(handler func(run Run, input string, complete Callback)) {
	bridge.Call("onRun", js.FuncOf(func(_ js.Value, args []js.Value) any {
		complete := args[1]
		handler(Run{id: args[2]}, args[0].String(), func(result json.RawMessage, err error) {
			finish(complete, result, err)
		})
		return nil
	}))
}

type Callback func(json.RawMessage, error)

type TextFile struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

type Image struct {
	MIMEType string `json:"mimeType"`
	DataURL  string `json:"dataUrl"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
}

// Decode adapts a typed callback to any SDK method. Use *TextFile or *Image
// for nullable replies so that a cancelled picker delivers nil.
func Decode[T any](done func(T, error)) Callback {
	return func(raw json.RawMessage, err error) {
		var value T
		if err == nil {
			err = json.Unmarshal(raw, &value)
		}
		done(value, err)
	}
}

// SDKError preserves the host error code for errors.As, including cancellation.
type SDKError struct {
	Code    string
	Message string
}

func (e *SDKError) Error() string { return e.Message }

// Call takes the documented SDK method name and its positional arguments.
// Return from the event handler so the browser can deliver the callback.
func Call(method string, args []any, done Callback) {
	Run{js.Undefined()}.Call(method, args, done)
}

func (run Run) Call(method string, args []any, done Callback) {
	if args == nil {
		args = []any{}
	}
	encoded, err := json.Marshal(args)
	if err != nil {
		done(nil, err)
		return
	}
	var respond js.Func
	respond = js.FuncOf(func(_ js.Value, values []js.Value) any {
		defer respond.Release()
		if len(values) == 0 {
			return nil // Discarded reply from a completed run.
		}
		if message := values[1].String(); message != "" {
			var code string
			if len(values) > 2 && values[2].Type() == js.TypeString {
				code = values[2].String()
			}
			done(nil, &SDKError{Code: code, Message: message})
		} else {
			done(json.RawMessage(values[0].String()), nil)
		}
		return nil
	})
	bridge.Call("call", method, string(encoded), respond, respond, run.id)
}

func Query(sql string, params []any, done Callback) {
	if params == nil {
		params = []any{}
	}
	Call("sql.query", []any{sql, params}, done)
}

func Generate(prompt string, done Callback) {
	Call("ai.generate", []any{prompt}, done)
}

func GenerateWithRole(prompt, role string, done Callback) {
	Call("ai.generate", []any{prompt, map[string]string{"role": role}}, done)
}

func OpenFile(done Callback) {
	Call("files.open", nil, done)
}

func SaveFile(name, text string, done Callback) {
	Call("files.save", []any{map[string]string{"name": name, "text": text}}, done)
}

func GenerateImage(prompt string, done Callback) {
	Call("images.generate", []any{map[string]string{"prompt": prompt}}, done)
}

func Speak(text, language string, rate float64, done Callback) {
	Call("speech.speak", []any{map[string]any{"text": text, "language": language, "rate": rate}}, done)
}

func Finish(result json.RawMessage, err error) {
	finish(bridge.Get("finish"), result, err)
}

func finish(complete js.Value, result json.RawMessage, err error) {
	if err != nil {
		var sdk *SDKError
		var code string
		if errors.As(err, &sdk) {
			code = sdk.Code
		}
		message := err.Error()
		if message == "" {
			message = "App callback failed."
			if code == "" {
				code = "callback_failed"
			}
		}
		complete.Invoke("", message, code)
		return
	}
	complete.Invoke(string(result), "")
}

// RegisterAction delivers a JSON array containing input and the optional
// reviewed publication. Complete each invocation once, even on error.
func RegisterAction(name string, handler func(json.RawMessage, Callback)) (err error) {
	fn := js.FuncOf(func(_ js.Value, args []js.Value) any {
		reply := args[1]
		handler(json.RawMessage(args[0].String()), func(result json.RawMessage, err error) {
			finish(reply, result, err)
		})
		return nil
	})
	defer func() {
		if e := recover(); e != nil {
			fn.Release()
			if failure, ok := e.(js.Error); ok {
				err = failure
				return
			}
			panic(e)
		}
	}()
	bridge.Call("registerAction", name, fn)
	return nil
}

// OnContextChange delivers the initial context immediately. Call stop when
// the view no longer needs updates, to release both sides of the subscription.
func OnContextChange(handler func(json.RawMessage)) (stop func()) {
	fn := js.FuncOf(func(_ js.Value, args []js.Value) any {
		handler(json.RawMessage(args[0].String()))
		return nil
	})
	id := bridge.Call("onContextChange", fn)
	var once sync.Once
	return func() {
		once.Do(func() {
			bridge.Call("offContextChange", id)
			fn.Release()
		})
	}
}

// Generated by bindings/generate.mjs from js/src/contract.ts.
func LocalOrient(options map[string]any, done Callback) {
	Call("local.orient", []any{options}, done)
}

func LocalUnwarp(options map[string]any, done Callback) {
	Call("local.unwarp", []any{options}, done)
}

func LocalLayout(options map[string]any, done Callback) {
	Call("local.layout", []any{options}, done)
}

func LocalTable(options map[string]any, done Callback) {
	Call("local.table", []any{options}, done)
}

func LocalCutout(options map[string]any, done Callback) {
	Call("local.cutout", []any{options}, done)
}

func LocalDepth(options map[string]any, done Callback) {
	Call("local.depth", []any{options}, done)
}

func LocalEmbed(options map[string]any, done Callback) {
	Call("local.embed", []any{options}, done)
}

func LocalDenoise(options map[string]any, done Callback) {
	Call("local.denoise", []any{options}, done)
}

func LocalSegments(options map[string]any, done Callback) {
	Call("local.segments", []any{options}, done)
}

func LocalRerank(options map[string]any, done Callback) {
	Call("local.rerank", []any{options}, done)
}

func Version(done Callback) {
	Call("version", []any{}, done)
}

func SdkVersion(done Callback) {
	Call("sdkVersion", []any{}, done)
}

func Supports(method string, done Callback) {
	Call("supports", []any{method}, done)
}

func BrowserTabsList(done Callback) {
	Call("browser.tabs.list", []any{}, done)
}

func BrowserTabsPrepare(options map[string]any, done Callback) {
	Call("browser.tabs.prepare", []any{options}, done)
}

func BrowserTabsCommit(options map[string]any, done Callback) {
	Call("browser.tabs.commit", []any{options}, done)
}

func BrowserOpenSource(source map[string]any, done Callback) {
	Call("browser.openSource", []any{source}, done)
}

func BrowserRequestSession(options map[string]any, done Callback) {
	Call("browser.requestSession", []any{options}, done)
}

func BrowserPick(id string, done Callback) {
	Call("browser.pick", []any{id}, done)
}

func BrowserNextPage(id string, done Callback) {
	Call("browser.nextPage", []any{id}, done)
}

func BrowserExtend(id string, done Callback) {
	Call("browser.extend", []any{id}, done)
}

func BrowserHighlight(id string, anchor *string, done Callback) {
	Call("browser.highlight", []any{id, anchor}, done)
}

func BrowserAnnotate(id string, marks []any, done Callback) {
	Call("browser.annotate", []any{id, marks}, done)
}

func BrowserLocate(id string, anchor string, done Callback) {
	Call("browser.locate", []any{id, anchor}, done)
}

func BrowserClose(id string, done Callback) {
	Call("browser.close", []any{id}, done)
}

func UIAcceptBrowserTable(id string, done Callback) {
	Call("ui.acceptBrowserTable", []any{id}, done)
}

func UIAcceptBrowserSelection(id string, done Callback) {
	Call("ui.acceptBrowserSelection", []any{id}, done)
}

func UIGetContext(done Callback) {
	Call("ui.getContext", []any{}, done)
}

func UIOpenChromeSetup(done Callback) {
	Call("ui.openChromeSetup", []any{}, done)
}

func UIRequestExpand(done Callback) {
	Call("ui.requestExpand", []any{}, done)
}

func UIOpenPanel(done Callback) {
	Call("ui.openPanel", []any{}, done)
}

func UIReviewContext(done Callback) {
	Call("ui.reviewContext", []any{}, done)
}

func UIOpenPanelWithDraft(text string, done Callback) {
	Call("ui.openPanelWithDraft", []any{text}, done)
}

func UISetInlineHeight(height float64, done Callback) {
	Call("ui.setInlineHeight", []any{height}, done)
}

func UIConfirm(options map[string]any, done Callback) {
	Call("ui.confirm", []any{options}, done)
}

func UIToast(message string, done Callback) {
	Call("ui.toast", []any{message}, done)
}

func HealthReceive(done Callback) {
	Call("health.receive", []any{}, done)
}

func WebReadPage(options map[string]any, done Callback) {
	Call("web.readPage", []any{options}, done)
}

func MediaUsage(done Callback) {
	Call("media.usage", []any{}, done)
}

func MediaPut(options map[string]any, done Callback) {
	Call("media.put", []any{options}, done)
}

func MediaGet(options map[string]any, done Callback) {
	Call("media.get", []any{options}, done)
}

func MediaRemove(options map[string]any, done Callback) {
	Call("media.remove", []any{options}, done)
}

func MediaSupportsExport(mimeType string, done Callback) {
	Call("media.supportsExport", []any{mimeType}, done)
}

func MediaExport(options map[string]any, done Callback) {
	Call("media.export", []any{options}, done)
}

func AudioOpen(done Callback) {
	Call("audio.open", []any{}, done)
}

func AudioSave(options map[string]any, done Callback) {
	Call("audio.save", []any{options}, done)
}

func FilesOpen(done Callback) {
	Call("files.open", []any{}, done)
}

func FilesSave(options map[string]any, done Callback) {
	Call("files.save", []any{options}, done)
}

func CameraCapture(options map[string]any, done Callback) {
	Call("camera.capture", []any{options}, done)
}

func ImagesRecognize(options map[string]any, done Callback) {
	Call("images.recognize", []any{options}, done)
}

func ImagesGenerate(options map[string]any, done Callback) {
	Call("images.generate", []any{options}, done)
}

func ImagesGeneratePixel(options map[string]any, done Callback) {
	Call("images.generatePixel", []any{options}, done)
}

func ImagesClearPixelModel(done Callback) {
	Call("images.clearPixelModel", []any{}, done)
}

func ImagesExtractText(options map[string]any, done Callback) {
	Call("images.extractText", []any{options}, done)
}

func ImagesRemoveBackground(done Callback) {
	Call("images.removeBackground", []any{}, done)
}

func SpeechSpeak(options map[string]any, done Callback) {
	Call("speech.speak", []any{options}, done)
}

func SpeechRead(options map[string]any, done Callback) {
	Call("speech.read", []any{options}, done)
}

func SpeechSetAutoplay(options map[string]any, done Callback) {
	Call("speech.setAutoplay", []any{options}, done)
}

func SpeechRecord(options map[string]any, done Callback) {
	Call("speech.record", []any{options}, done)
}

func SpeechStopRecording(done Callback) {
	Call("speech.stopRecording", []any{}, done)
}

func SpeechEndCall(done Callback) {
	Call("speech.endCall", []any{}, done)
}

func SpeechStop(done Callback) {
	Call("speech.stop", []any{}, done)
}

func SpeechTranscribe(done Callback) {
	Call("speech.transcribe", []any{}, done)
}

func SQLDataVersion(done Callback) {
	Call("sql.dataVersion", []any{}, done)
}

func SQLQuery(sql string, params []any, done Callback) {
	Call("sql.query", []any{sql, params}, done)
}

func SQLExecute(sql string, params []any, done Callback) {
	Call("sql.execute", []any{sql, params}, done)
}

func SQLTransaction(statements []any, done Callback) {
	Call("sql.transaction", []any{statements}, done)
}

func SQLMigrate(steps []any, done Callback) {
	Call("sql.migrate", []any{steps}, done)
}

func AIGenerate(prompt string, options map[string]any, done Callback) {
	Call("ai.generate", []any{prompt, options}, done)
}

func AIGenerateLocal(prompt string, done Callback) {
	Call("ai.generateLocal", []any{prompt}, done)
}

func AICancel(done Callback) {
	Call("ai.cancel", []any{}, done)
}

func ChatAddToDraft(text string, done Callback) {
	Call("chat.addToDraft", []any{text}, done)
}

func ChatUpdateReply(text string, label *string, options map[string]any, done Callback) {
	Call("chat.updateReply", []any{text, label, options}, done)
}

func ActionsThumbnailLimits(done Callback) {
	Call("actions.thumbnailLimits", []any{}, done)
}
