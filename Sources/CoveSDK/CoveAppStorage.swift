import Darwin
import Foundation

/// Persistent data owned by the calling app. Pairing and revocation do not affect it.
/// Use Keychain for credentials. Values are limited to 4 MiB per key.
public actor CoveAppStorage {
    public enum StorageError: LocalizedError {
        case invalidKey, valueTooLarge, unavailable

        public var errorDescription: String? {
            switch self {
            case .invalidKey: "Use a short storage key starting with a letter or number."
            case .valueTooLarge: "A stored value can be at most 4 MiB."
            case .unavailable: "The app's private storage is unavailable."
            }
        }
    }

    private static let limit = 4 << 20
    private let directory: Int32

    public init() throws {
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                               appropriateFor: nil, create: true)
        let executable = Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0])
        try self.init(applicationSupport: root, appID: Bundle.main.bundleIdentifier ?? "swift-" + executable.lastPathComponent)
    }

    init(applicationSupport: URL, appID: String) throws {
        guard applicationSupport.isFileURL, Self.validName(appID, limit: 255) else { throw StorageError.unavailable }
        let root = open(applicationSupport.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard root >= 0 else { throw StorageError.unavailable }
        defer { close(root) }
        let app = try Self.subdirectory(root, appID, privateOnly: false)
        defer { close(app) }
        directory = try Self.subdirectory(app, "CoveSDKStorage", privateOnly: true)
    }

    deinit { close(directory) }

    // Pin each component so replacing a directory with a link cannot redirect later accesses.
    private static func subdirectory(_ parent: Int32, _ name: String, privateOnly: Bool) throws -> Int32 {
        guard mkdirat(parent, name, 0o700) == 0 || errno == EEXIST else { throw StorageError.unavailable }
        let fd = openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw StorageError.unavailable }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == geteuid(),
              info.st_mode & (privateOnly ? 0o077 : 0o022) == 0 else {
            close(fd)
            throw StorageError.unavailable
        }
        return fd
    }

    private static func validName(_ name: String, limit: Int = 128) -> Bool {
        name.utf8.count <= limit && !name.contains("..") &&
            name.wholeMatch(of: #/[A-Za-z0-9][A-Za-z0-9._-]*/#) != nil
    }

    public func read(_ key: String) throws -> Data? {
        guard Self.validName(key) else { throw StorageError.invalidKey }
        let fd = openat(directory, key, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        if fd < 0 && errno == ENOENT { return nil }
        guard fd >= 0 else { throw StorageError.unavailable }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
              info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else { throw StorageError.unavailable }
        guard info.st_size <= Self.limit else { throw StorageError.valueTooLarge }
        var data = Data()
        while let chunk = try handle.read(upToCount: Self.limit + 1 - data.count), !chunk.isEmpty {
            data.append(chunk)
            guard data.count <= Self.limit else { throw StorageError.valueTooLarge }
        }
        return data
    }

    /// Keys start with an ASCII letter or digit and may include single dots, hyphens and
    /// underscores. The maximum length is 128 characters. File system case rules apply.
    public func write(_ data: Data, for key: String) throws {
        guard Self.validName(key) else { throw StorageError.invalidKey }
        guard data.count <= Self.limit else { throw StorageError.valueTooLarge }
        let temporary = "." + UUID().uuidString
        let fd = openat(directory, temporary, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw StorageError.unavailable }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: data)
            try handle.close()
            guard renameat(directory, temporary, directory, key) == 0 else { throw StorageError.unavailable }
        } catch {
            unlinkat(directory, temporary, 0)
            throw error
        }
    }

    public func remove(_ key: String) throws {
        guard Self.validName(key) else { throw StorageError.invalidKey }
        guard unlinkat(directory, key, 0) == 0 || errno == ENOENT else { throw StorageError.unavailable }
    }
}
