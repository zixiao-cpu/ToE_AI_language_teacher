import Foundation
import Darwin
import CryptoKit

struct LocalFiles {
    #if TOE_SMOKE || TOE_TEST
    static let home = FileManager.default.temporaryDirectory.appendingPathComponent("toe-fixture-" + UUID().uuidString)
    #else
    static let home = URL.applicationSupportDirectory.appendingPathComponent("ToE")
    #endif

    static func load<T: Decodable>(_ type: T.Type, from url: URL) throws -> [T] {
        do { return try JSONDecoder().decode([T].self, from: Data(contentsOf: url)) }
        catch CocoaError.fileReadNoSuchFile { return [] }
    }

    static func save(_ items: [some Encodable], to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                                               attributes: [.posixPermissions: 0o700])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(items).write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}

struct VaultFolder: Codable {
    let id: String
    let name: String
}

struct VaultDocument: Codable {
    let folder: String
    let file: String
    let version: String
    let body: String
}

struct VaultClip: Codable {
    let title: String
    let action: String
    let tags: [String]
    let source: String
    let result: String

    func markdown() throws -> String {
        func yaml(_ value: some Encodable) throws -> String {
            String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
        }
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, title.utf8.count <= 200,
              !source.isEmpty || !result.isEmpty else { throw ToEError("请填写标题和正文。") }
        var body = """
        ---
        title: \(try yaml(title))
        created: \(try yaml(Date().ISO8601Format()))
        action: \(try yaml(action))
        tags: \(try yaml(tags))
        ---
        """
        if !source.isEmpty { body += "\n\n## 原文\n\n" + source }
        if !result.isEmpty { body += "\n\n## 结果\n\n" + result }
        return body + "\n"
    }
}

// Each request carries a bookmark ID and one leaf name. Never accept a path
// from WebKit. File operations stay relative to the open directory descriptor.
actor VaultStore {
    private struct Grant: Codable {
        let folder: VaultFolder
        var bookmark: Data
    }
    private let config: URL
    private let limit = 2_000_000
    private let conflict = ToEError("文件已在其他地方修改，请重新载入或将草稿另存为副本。")

    init(directory: URL = LocalFiles.home) { config = directory.appendingPathComponent("vaults.json") }
    private func grants() throws -> [Grant] { try LocalFiles.load(Grant.self, from: config) }
    func folders() throws -> [VaultFolder] { try grants().map(\.folder) }

    // Only NSOpenPanel supplies this URL in production.
    func connect(_ directory: URL) throws -> VaultFolder {
        let scoped = directory.startAccessingSecurityScopedResource()
        defer { if scoped { directory.stopAccessingSecurityScopedResource() } }
        let info = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .fileResourceIdentifierKey])
        guard directory.isFileURL, info.isDirectory == true, info.isSymbolicLink != true else { throw ToEError("请选择本机文件夹。") }
        var list = try grants()
        let data = try directory.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil)
        for (index, grant) in list.enumerated() {
            var stale = false
            guard let url = try? resolve(grant, stale: &stale) else { continue }
            // A case-insensitive volume can expose the same folder through two
            // differently spelled paths. Keep its ID and any open document valid.
            let existing = try? url.resourceValues(forKeys: [.fileResourceIdentifierKey])
            if url.standardizedFileURL.path == directory.standardizedFileURL.path ||
                info.fileResourceIdentifier?.isEqual(existing?.fileResourceIdentifier) == true {
                list[index].bookmark = data
                try LocalFiles.save(list, to: config)
                return grant.folder
            }
        }
        let base = directory.lastPathComponent
        var name = base, i = 1
        while list.contains(where: { $0.folder.name == name }) { i += 1; name = "\(base) (\(i))" }
        let folder = VaultFolder(id: UUID().uuidString, name: name)
        list.append(Grant(folder: folder, bookmark: data))
        try LocalFiles.save(list, to: config)
        return folder
    }

    func disconnect(_ id: String) throws {
        try LocalFiles.save(grants().filter { $0.folder.id != id }, to: config)
    }

    private func resolve(_ grant: Grant, stale: inout Bool) throws -> URL {
        try URL(resolvingBookmarkData: grant.bookmark, options: [.withSecurityScope, .withoutUI, .withoutMounting],
                relativeTo: nil, bookmarkDataIsStale: &stale)
    }

    private func access<T>(_ id: String, _ body: (Int32) throws -> T) throws -> T {
        var list = try grants()
        guard let i = list.firstIndex(where: { $0.folder.id == id }) else { throw ToEError("请先关联目标文件夹。") }
        var stale = false
        guard let url = try? resolve(list[i], stale: &stale), url.startAccessingSecurityScopedResource()
        else { throw ToEError("无法访问文件夹，请重新关联。") }
        defer { url.stopAccessingSecurityScopedResource() }
        if stale {
            list[i].bookmark = try url.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil)
            try LocalFiles.save(list, to: config)
        }
        let fd = open(url.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw ToEError("无法打开箱子，请检查目录与权限。") }
        defer { close(fd) }
        return try body(fd)
    }

    private func validate(_ name: String) throws {
        guard name.lowercased().hasSuffix(".md"), !name.hasPrefix("."), !name.contains("/"), !name.contains("\\"),
              !name.contains(":"), name.rangeOfCharacter(from: .controlCharacters) == nil,
              !name.dropLast(3).trimmingCharacters(in: .whitespaces).isEmpty, name.utf8.count <= 255
        else { throw ToEError("仅支持箱子根目录中的普通 .md 文件。") }
    }

    private func supported(_ info: stat) -> Bool {
        info.st_mode & S_IFMT == S_IFREG && info.st_nlink == 1 && info.st_size <= limit &&
            info.st_flags & UInt32(UF_HIDDEN) == 0
    }

    private func metadata(_ fd: Int32) throws -> (size: Int, stamp: String, permissions: mode_t) {
        var info = stat()
        guard fstat(fd, &info) == 0, supported(info) else { throw ToEError("仅支持 2 MB 以内、非隐藏且没有链接的普通文件。") }
        let time = info.st_mtimespec
        return (Int(info.st_size), "\(info.st_dev)-\(info.st_ino)-\(time.tv_sec)-\(time.tv_nsec)-\(info.st_size)", info.st_mode & 0o777)
    }

    // Sync clients can restore the previous modification time after replacing
    // the contents in place. Compare bytes too, without persisting any text.
    private func revision(_ stamp: String, bytes: Data) -> String {
        stamp + ":" + Data(SHA256.hash(data: bytes)).base64EncodedString()
    }

    private func openNote(_ dir: Int32, _ file: String) throws -> FileHandle {
        try validate(file)
        let fd = openat(dir, file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { throw ToEError("无法打开文件，文件可能已移动或删除。") }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    private func read(_ dir: Int32, folder: String, file: String) throws -> VaultDocument {
        let handle = try openNote(dir, file)
        defer { try? handle.close() }
        let (size, stamp, _) = try metadata(handle.fileDescriptor)
        let data = try handle.read(upToCount: limit + 1) ?? Data()
        guard data.count == size, try metadata(handle.fileDescriptor).stamp == stamp,
              let body = String(data: data, encoding: .utf8)
        else { throw ToEError("文件已变化或不是 UTF-8 编码。") }
        return VaultDocument(folder: folder, file: file, version: revision(stamp, bytes: data), body: body)
    }

    func read(folder: String, file: String) throws -> VaultDocument {
        try access(folder) { try read($0, folder: folder, file: file) }
    }

    func search(folder: String, query: String) throws -> [String] {
        try access(folder) { dir in
            guard let stream = fdopendir(dup(dir)) else { throw ToEError("无法读取箱子。") }
            defer { closedir(stream) }
            var matches: [(String, timespec)] = []
            while let item = readdir(stream) {
                try Task.checkCancellation()
                let name = withUnsafeBytes(of: item.pointee.d_name) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
                var info = stat()
                guard (try? validate(name)) != nil, fstatat(dir, name, &info, AT_SYMLINK_NOFOLLOW) == 0,
                      supported(info) else { continue }
                if !query.isEmpty && !name.localizedCaseInsensitiveContains(query) {
                    guard let doc = try? read(dir, folder: folder, file: name),
                          doc.body.localizedCaseInsensitiveContains(query) else { continue }
                }
                matches.append((name, info.st_mtimespec))
            }
            return matches.sorted { ($0.1.tv_sec, $0.1.tv_nsec) > ($1.1.tv_sec, $1.1.tv_nsec) }.map(\.0)
        }
    }

    @discardableResult
    private func check(_ dir: Int32, _ file: String, _ version: String) throws -> VaultDocument {
        let doc = try read(dir, folder: "", file: file)
        guard doc.version == version else { throw conflict }
        return doc
    }

    // Copy Finder tags and access controls through the checked descriptors.
    // Do not copy the old data or modification time onto the replacement.
    private func preserveAttributes(_ dir: Int32, file: String, version: String, to destination: Int32) throws {
        let source = try openNote(dir, file)
        defer { try? source.close() }
        let info = try metadata(source.fileDescriptor)
        // The full content revision is checked immediately before the rename.
        guard version.hasPrefix(info.stamp + ":") else { throw conflict }
        guard fcopyfile(source.fileDescriptor, destination, nil, copyfile_flags_t(COPYFILE_XATTR | COPYFILE_ACL)) == 0,
              fchmod(destination, info.permissions) == 0 else {
            throw ToEError("无法保留文件属性，原文件未更改。请将草稿另存为副本。")
        }
    }

    // Write a private sibling first. A new file can never replace an existing
    // destination. Recheck the editor's revision immediately before replacement.
    private func write(_ dir: Int32, folder: String, file: String, body: String, version: String? = nil) throws -> VaultDocument {
        try validate(file)
        guard body.utf8.count <= limit else { throw ToEError("内容超过 2 MB，请分开保存。") }
        let temp = ".toe-" + UUID().uuidString + ".md"
        let fd = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw ToEError("箱子不可写，请检查文件夹权限。") }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close(); unlinkat(dir, temp, 0) }
        let data = Data(body.utf8)
        try handle.write(contentsOf: data)
        if let version { try preserveAttributes(dir, file: file, version: version, to: fd) }
        try handle.synchronize()
        // The open descriptor follows the file through the rename. Reuse the exact
        // text we wrote without opening and decoding another copy of the document.
        let saved = try metadata(fd)
        if let version { try check(dir, file, version) }
        guard renameatx_np(dir, temp, dir, file, version == nil ? UInt32(RENAME_EXCL) : 0) == 0
        else { throw ToEError("保存失败，请检查是否已存在同名文件。") }
        return VaultDocument(folder: folder, file: file, version: revision(saved.stamp, bytes: data), body: body)
    }

    func collect(folder: String, clip: VaultClip) throws -> VaultDocument {
        try access(folder) { dir in
            let text = try clip.markdown()
            let unsafe = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:"))
            let stem = clip.title.components(separatedBy: unsafe).joined(separator: "-")
                .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
            let base = stem.isEmpty ? "摘录" : stem
            var file = base + ".md", number = 1, info = stat()
            while fstatat(dir, file, &info, AT_SYMLINK_NOFOLLOW) == 0 {
                number += 1
                file = "\(base) (\(number)).md"
            }
            return try write(dir, folder: folder, file: file, body: text)
        }
    }

    func update(_ doc: VaultDocument) throws -> VaultDocument {
        try access(doc.folder) { try write($0, folder: doc.folder, file: doc.file, body: doc.body, version: doc.version) }
    }

    // A draft already contains the entire Markdown document, including any frontmatter.
    func create(folder: String, file: String, body: String) throws -> VaultDocument {
        try access(folder) { try write($0, folder: folder, file: file, body: body) }
    }

    func move(folder: String, file: String, version: String, to destination: String, name: String) throws -> VaultDocument {
        try validate(name)
        return try access(folder) { src in
            try access(destination) { dest in
                let doc = try check(src, file, version)
                if renameatx_np(src, file, dest, name, UInt32(RENAME_EXCL)) == 0 {
                    return try read(dest, folder: destination, file: name)
                }
                guard errno == EXDEV else { throw ToEError("无法移动，请检查重名或目录权限。") }
                let copy = try write(dest, folder: destination, file: name, body: doc.body)
                try check(src, file, version)
                guard unlinkat(src, file, 0) == 0 else { throw ToEError("文件已复制，但原文件未能移除。") }
                return copy
            }
        }
    }

    func delete(folder: String, file: String, version: String) throws {
        try access(folder) { dir in
            try check(dir, file, version)
            guard unlinkat(dir, file, 0) == 0 else { throw ToEError("无法删除文件。") }
        }
    }
}
