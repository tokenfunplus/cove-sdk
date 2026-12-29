// Package cove connects a browser Go program to the Cove Mini App SDK.
package cove

import (
	"encoding/json"
	"errors"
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
	bridge.Call("onRun", js.FuncOf(func(_ js.Value, args []js.Value) any {
		complete := args[1]
		handler(args[0].String(), func(result json.RawMessage, err error) {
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
	bridge.Call("call", method, string(encoded), respond, respond)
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
		complete.Invoke("", err.Error(), code)
		return
	}
	complete.Invoke(string(result), "")
}
