.PHONY: check install build test test-host release test-preview test-starter

check: check-bindings test-bindings test-python
	cd js && pnpm check
	$(MAKE) bundle-desktop

install:
	cd js && pnpm install --frozen-lockfile

build:
	cd js && pnpm build

test:
	cd js && pnpm test

test-host:
	cd js && pnpm test:host

release: check
	cd js && pnpm release:prepare
	node --test js/test/release.mjs

test-preview: release
	cd js && pnpm test:preview

test-starter: release
	node --test create-cove-app/test.mjs

.PHONY: package-bindings generate-bindings check-bindings test-bindings test-compiled

generate-bindings:
	node bindings/generate.mjs

check-bindings:
	node bindings/generate.mjs --check
	js/node_modules/.bin/prettier --check "bindings/**/*.{js,mjs}"

package-bindings:
	node bindings/package.mjs

test-bindings:
	node --test bindings/test/*.test.mjs

test-compiled: build package-bindings check-bindings test-bindings
	node bindings/test/compiled.mjs $(LANGUAGES)

.PHONY: docs

docs:
	cd docs && pnpm install --frozen-lockfile --ignore-scripts
	node docs/build.mjs

.PHONY: test-desktop test-conformance build-desktop

test-conformance: build
	swift build --package-path Tests/Conformance
	cargo build --locked --manifest-path Tests/Conformance/RustClient/Cargo.toml
	PYTHON="$(PYTHON)" node --test Tests/Conformance/test.mjs
	@if [ -n "$$COVE_BINARY" ]; then node --test Tests/Conformance/service.mjs; fi

test-desktop: test-python desktop-examples test-conformance
	cd js && node --test test/desktop*.test.mjs
	node --test examples/desktop/client.test.mjs
	swift test
	cargo test --locked --manifest-path rust/Cargo.toml
	cargo test --locked --manifest-path examples/desktop/tauri/Cargo.toml
	cargo test --locked --all-features --manifest-path examples/desktop/tauri/Cargo.toml

build-desktop:
	examples/swift/build-app.sh

.PHONY: test-python package-python desktop-examples bundle-desktop electron tauri

PYTHON ?= python3

test-python:
	PYTHONPATH=python/src $(PYTHON) -m unittest discover -s python/tests

package-python: test-python
	uv build --wheel python --out-dir python/dist
	$(PYTHON) python/package_cli.py
	python/dist/cove-desktop --help >/dev/null

desktop-examples: build
	$(MAKE) bundle-desktop

# Use the same built entry point that ships in the npm archive.
bundle-desktop:
	js/node_modules/.bin/tsc -p examples/desktop
	js/node_modules/.bin/esbuild examples/desktop/generate.ts --bundle --platform=node --format=esm --alias:@tokenfunplus/cove-sdk/desktop=./js/dist/desktop.js --outfile=examples/desktop/dist/client.mjs

electron: desktop-examples
	cd examples/desktop/electron && npm ci && npm start

tauri:
	cargo run --locked --manifest-path examples/desktop/tauri/Cargo.toml

.PHONY: package-desktop

package-desktop: desktop-examples build-desktop package-python
	examples/desktop/build-apps.sh
