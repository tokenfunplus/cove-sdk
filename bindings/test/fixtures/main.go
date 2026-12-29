package main

import "github.com/tokenfunplus/cove-sdk/bindings/go/cove"

func main() {
	cove.OnRunAsync(func(text string, complete cove.Callback) {
		if text == "model" {
			cove.Generate(text, complete)
			return
		}
		cove.Query("SELECT ? AS message", []any{text}, complete)
	})
	select {}
}
