# Cove SDK releases

## Version policy

`js/package.json` and `create-cove-app/package.json` share a version. The corresponding tag is
`js-v<version>`. Use a patch for compatible fixes and a minor for new
features. During 0.x flag breaking changes in a new minor with migration
notes. After 1.0 use a major for breaking changes. Never replace published
bytes under an existing version.

The host API version in `js/src/methods.ts` changes with the Cove contract.
Coordinate changes with the host registry and tests. The installed host
substitutes its own release version at runtime. Never substitute it while
building release assets.

## Prepare and verify locally

Use Node.js 24.22.1 and pnpm 10.11.0. From the SDK repository root,
set the proposed tag to exercise the same version check as CI. Set COVE_REPO
to the absolute path of the Cove checkout if it is not a sibling named cove.

```sh
make install
make test-host
SDK_RELEASE_TAG=js-v0.1.0 make release
(cd js/dist/release && shasum -a 256 -c SHA256SUMS)
```

Use the proposed version for each subsequent release. For a different Cove
checkout or revision, build first and run
`node js/scripts/compare-host.mjs /path/to/cove COMMIT` from the SDK root.
The default test uses a pinned commit in the selected Cove checkout.

The output in `js/dist/release` contains the npm SDK and starter tarballs, host
runtime, global declarations, manifest, all seven `cove-sdk-<language>.tgz`
source archives and a shared `SHA256SUMS`. The tag and manifest version apply
to every archive. The manifest also records the host API version. The release command
performs an offline public publish dry run for each package, installs
the SDK tarball outside the repo,
type-checks both entry points and bundles Brief in `js/dist/consumer/brief`.
It does not create a tag or upload files.

The starter contains the exact tested SDK tarball and both examples.
Run `node --test create-cove-app/test.mjs` to install it in a clean directory,
generate both projects and verify preview and production builds. The generated
projects use npm to install their build tools. Set `COVEAPP_BIN` to also
pack and validate both Apps. CI runs the starter suite before uploading assets.

## Verify in Cove

Test both the generated host assets and the actual Cove runtime. From the
SDK root, use the intended Cove commit for the contract tests. The comparison
runs Cove's SDK tests in a temporary directory against the generated JavaScript
and global declarations. It leaves the host checkout unchanged.

```sh
COVE_REPO="$(cd "${COVE_REPO:-../cove}" && pwd)" || exit 1
export COVE_REPO
node js/scripts/compare-host.mjs "$COVE_REPO" HEAD
(
  cd "$COVE_REPO" || exit 1
  COVE_DATA_DIR="$(mktemp -d)" || exit 1
  export COVE_DATA_DIR
  trap 'rm -rf "$COVE_DATA_DIR"' EXIT
  make check test-scripts test-service || exit 1
  mkdir -p .artifacts
  cd services/local-service || exit 1
  ../../scripts/go build -o ../../.artifacts/coveapp-preview ./cmd/coveapp
)
```

Use a clean checkout of the reviewed Cove revision with its dependencies
installed. The CLI uses the runtime embedded in that checkout. The test
packs and validates Brief, loads the sandbox, generates a summary and checks
the exact edited text in the preview draft.

```sh
export COVEAPP_BIN="$COVE_REPO/.artifacts/coveapp-preview"
export COVE_BROWSER_BIN=/path/to/chromium
(cd js && pnpm test:preview)
(cd js && COVE_MODEL_ENDPOINT=http://127.0.0.1:8080/v1 COVE_MODEL_ID=YOUR_MODEL pnpm test:preview)
```

The first run uses simulation. The second requires a running loopback
OpenAI-compatible model and checks for content from the synthetic notes.
Keep the host assets out of the Mini App. Use the [language build instructions](bindings/README.md)
and `make test-compiled` to test consumers of the archives in Chromium. Check
real model approval and cancellation on both preview and installed copies.
Go, Swift and Rust need a desktop release and CLI that support packaged WebAssembly.

## Distribution

1. Review the package contents, author kit, real-model results and changes to
   grants. Record the SDK commit, Cove commit and digest in the release notes.
2. After release approval, tag the reviewed commit with the matching
   `js-v<version>`. CI checks the version without uploading packages. To
   create a draft, dispatch the **JavaScript SDK** workflow at that tag
   using `gh workflow run check.yml --ref js-v0.1.0`. The manual tag run also compiles the
   seven language consumers, verifies their archives byte for byte against
   the staged release and checks the shared checksums. A mismatch blocks
   draft creation. Verify the draft against the reviewed build before a
   maintainer publishes it. A normal push does not create a draft.
3. Both npm tarballs are installable directly. Registry publication is optional and
   manual. Confirm write access to the `@tokenfunplus` scope, the intended
   registry and approval for public distribution of both packages first.
   The starter contains the SDK. From the verified asset directory, publish
   `tokenfunplus-cove-sdk-0.1.0.tgz` and then
   `tokenfunplus-create-cove-app-0.1.0.tgz` with `--access public`.
   Local dry runs do not check registry permissions. CI needs no credentials.
4. To roll back, reinstall the appropriate archive from the previous verified
   release. Correct published problems in a new version.
