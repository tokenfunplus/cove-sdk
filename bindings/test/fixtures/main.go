package main

import (
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/tokenfunplus/cove-sdk/bindings/go/cove"
)

func main() {
	events := 0
	var unsubscribe func()
	cove.OnRunScoped(func(run cove.Run, text string, complete cove.Callback) {
		switch text {
		case "subscribe":
			err := cove.RegisterAction("echo", func(_ json.RawMessage, reply cove.Callback) {
				cove.SdkVersion(func(_ json.RawMessage, err error) {
					if err != nil {
						reply(nil, err)
						return
					}
					cove.SQLDataVersion(func(version json.RawMessage, err error) {
						reply(json.RawMessage(`{"text":`+string(version)+`}`), err)
					})
				})
			})
			unsubscribe = cove.OnContextChange(func(_ json.RawMessage) { events++ })
			complete(json.RawMessage("true"), err)
		case "events":
			complete(json.RawMessage(strconv.Itoa(events)), nil)
		case "unsubscribe":
			unsubscribe()
			complete(json.RawMessage("true"), nil)
		case "model":
			cove.Generate(text, complete)
		case "delayed":
			time.AfterFunc(time.Millisecond, func() {
				run.Call("sql.query", []any{"SELECT 42", []any{}}, func(json.RawMessage, error) { events++ })
			})
			complete(json.RawMessage("true"), nil)
		case "empty-error":
			complete(nil, errors.New(""))
		default:
			cove.Query("SELECT ? AS message", []any{text}, complete)
		}
	})
	select {}
}
