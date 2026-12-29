// swift-tools-version: 6.3
import PackageDescription

let package = Package(name: "App", targets: [
    .executableTarget(
        name: "App",
        path: "Sources",
        swiftSettings: [
            .enableExperimentalFeature("Extern"),
            .unsafeFlags(["-parse-as-library"]),
        ],
        linkerSettings: [
            .linkedLibrary("swiftUnicodeDataTables"),
            .unsafeFlags([
                "-Xclang-linker", "-mexec-model=reactor",
                "-Xlinker", "--export=cove_alloc",
                "-Xlinker", "--export=cove_run",
                "-Xlinker", "--export=cove_done",
                "-Xlinker", "--export=cove_event",
                "-Xlinker", "--strip-all",
            ])
        ]
    )
])
