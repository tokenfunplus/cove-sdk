.PHONY: check install build test test-host release test-preview test-starter

check: check-bindings test-bindings
	cd js && pnpm check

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
