import Foundation
import Darwin

private func checkAttributes(_ vault: VaultStore, folder: String, directory: URL) async throws {
    let file = "Tagged.md"
    let url = directory.appendingPathComponent(file)
    let attr = "com.apple.metadata:_kMDItemUserTags"
    let tags = try PropertyListSerialization.data(fromPropertyList: ["待校对\n6", "论文\n0"], format: .binary, options: 0)
    func mode() throws -> Int {
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        return (attributes[.posixPermissions] as! NSNumber).intValue
    }
    let initial = try await vault.create(folder: folder, file: file, body: "初稿")
    let initialMode = try mode()
    precondition(initialMode == 0o600)
    try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path)
    let status = tags.withUnsafeBytes { setxattr(url.path, attr, $0.baseAddress, $0.count, 0, 0) }
    precondition(status == 0)
    let saved = try await vault.update(.init(folder: folder, file: file, version: initial.version, body: "校对完毕"))
    await reject { _ = try await vault.update(initial) }
    await reject { _ = try await vault.create(folder: folder, file: file, body: "不得覆盖") }
    let reread = try await vault.read(folder: folder, file: file)
    let currentMode = try mode()
    var restored = Data(count: tags.count)
    let count = restored.withUnsafeMutableBytes { getxattr(url.path, attr, $0.baseAddress, $0.count, 0, 0) }
    precondition(currentMode == 0o644 && count == tags.count && restored == tags)
    precondition(reread.version == saved.version && reread.body == "校对完毕")
    print("PASS private new notes, Finder tags, POSIX permissions, stale update and copy collision")
}

private func reject(_ run: () async throws -> Void) async {
    do { try await run(); preconditionFailure("Unsafe vault operation accepted") } catch {}
}

private func checkExternalChanges(_ vault: VaultStore, folder: String, directory: URL) async throws {
    let doc = try await vault.create(folder: folder, file: "同步.md", body: "Note A")
    let url = directory.appendingPathComponent(doc.file)
    let fd = open(url.path, O_RDWR | O_CLOEXEC)
    precondition(fd >= 0)
    defer { close(fd) }
    // Model a sync client that changes the content in place and restores mtime.
    var before = stat()
    precondition(fstat(fd, &before) == 0)
    precondition(pwrite(fd, "Note B", 6, 0) == 6)
    var times = [before.st_atimespec, before.st_mtimespec]
    precondition(futimens(fd, &times) == 0)
    let latest = try await vault.read(folder: folder, file: doc.file)
    precondition(latest.version != doc.version && latest.body == "Note B")
    await reject { _ = try await vault.update(doc) }
    await reject { _ = try await vault.move(folder: folder, file: doc.file, version: doc.version, to: folder, name: "old.md") }
    await reject { try await vault.delete(folder: folder, file: doc.file, version: doc.version) }
    let unchanged = try String(contentsOf: url, encoding: .utf8)
    precondition(unchanged == "Note B")
    precondition(fchflags(fd, UInt32(UF_HIDDEN)) == 0)
    let visible = try await vault.search(folder: folder, query: "")
    precondition(!visible.contains(doc.file))
    await reject { _ = try await vault.read(folder: folder, file: doc.file) }
    await reject { _ = try await vault.update(latest) }
    await reject { try await vault.delete(folder: folder, file: doc.file, version: latest.version) }
    precondition(fchflags(fd, 0) == 0)
    let saved = try await vault.update(.init(folder: folder, file: doc.file, version: latest.version, body: "Note C"))
    let reopened = try await vault.read(folder: folder, file: doc.file)
    precondition(saved.version == reopened.version && reopened.body == "Note C")
    print("PASS same-length timestamp-preserving external edit, hidden flags and valid revision after reopening")
}

func checkVault() async throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("ToE-check-" + UUID().uuidString)
    defer { try? fm.removeItem(at: root) }
    let first = root.appendingPathComponent("One"), second = root.appendingPathComponent("Two")
    for directory in [first, second] { try fm.createDirectory(at: directory, withIntermediateDirectories: true) }
    let setup = VaultStore(directory: root)
    let a = try await setup.connect(first), b = try await setup.connect(second)
    let again = try await setup.connect(first)
    precondition(a.id == again.id)
    let alternate = root.appendingPathComponent("one")
    if fm.fileExists(atPath: alternate.path) {
        let same = try await setup.connect(alternate)
        precondition(same.id == a.id)
    }
    let vault = VaultStore(directory: root)
    let folders = try await vault.folders()
    precondition(folders.count == 2 && folders[1].id == b.id)
    try await checkAttributes(vault, folder: a.id, directory: first)
    try await checkExternalChanges(vault, folder: a.id, directory: first)
    let clip = VaultClip(title: "Draft: 'quote'", action: "改写", tags: ["A", "B\n---"], source: "hello", result: "你好")
    let doc = try await vault.collect(folder: a.id, clip: clip)
    let persisted = try await vault.read(folder: a.id, file: doc.file)
    precondition(persisted.body == doc.body && persisted.version == doc.version)
    let other = try await vault.collect(folder: a.id, clip: clip)
    precondition(other.file != doc.file && doc.body.contains("tags: [") && doc.body.contains("## 原文"))
    let notes = try await vault.search(folder: a.id, query: "你好")
    precondition(notes.count == 2)
    await reject { _ = try await vault.move(folder: a.id, file: doc.file, version: doc.version, to: a.id, name: other.file) }
    let changed = try await vault.update(.init(folder: a.id, file: doc.file, version: doc.version, body: "## 中文备注"))
    let updated = try await vault.read(folder: a.id, file: doc.file)
    precondition(updated.body == changed.body && updated.version == changed.version && changed.version != doc.version)
    await reject { _ = try await vault.update(doc) }
    await reject { try await vault.delete(folder: a.id, file: doc.file, version: doc.version) }
    let outside = root.appendingPathComponent("outside.md")
    try Data("private".utf8).write(to: outside)
    try fm.createSymbolicLink(at: first.appendingPathComponent("link.md"), withDestinationURL: outside)
    try fm.linkItem(at: outside, to: first.appendingPathComponent("alias.md"))
    for file in ["link.md","alias.md","../outside.md","./" + doc.file, "non.md\0.txt","other.txt","/tmp/a.md",".hidden.md"] {
        await reject { _ = try await vault.read(folder: a.id, file: file) }
        await reject { _ = try await vault.create(folder: a.id, file: file, body: "bad") }
        await reject { _ = try await vault.update(.init(folder: a.id, file: file, version: doc.version, body: "bad")) }
        await reject { _ = try await vault.move(folder: a.id, file: doc.file, version: changed.version, to: b.id, name: "../" + file) }
    }
    let matches = try await vault.search(folder: a.id, query: "private")
    let original = try String(contentsOf: outside, encoding: .utf8)
    precondition(matches.isEmpty && original == "private")
    let renamed = try await vault.move(folder: a.id, file: doc.file, version: changed.version, to: a.id, name: "test.md")
    let moved = try await vault.move(folder: a.id, file: renamed.file, version: renamed.version, to: b.id, name: "test.md")
    precondition(moved.body == changed.body)
    try await vault.delete(folder: b.id, file: moved.file, version: moved.version)
    await reject { _ = try await vault.read(folder: b.id, file: moved.file) }
    try await vault.disconnect(a.id)
    await reject { _ = try await vault.read(folder: a.id, file: other.file) }
    precondition(fm.fileExists(atPath: first.appendingPathComponent(other.file).path))
    print("PASS scoped bookmarks, Markdown, search, stale edits, collisions, link and traversal guards, move/delete and revoke")
}
