import Foundation
import Security

// Called only by the explicit local signing setup. OpenSSL's output goes
// straight to an anonymous pipe, never to a file, console or command argument.
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func check(_ status: OSStatus) {
    if status != errSecSuccess {
        fail((SecCopyErrorMessageString(status, nil) as String?) ?? "Keychain error \(status)")
    }
}

guard CommandLine.arguments.count == 3 else { fail("请使用 npm run signing:local") }
let label = CommandLine.arguments[1]
let path = CommandLine.arguments[2]
var keychain: SecKeychain?
check(SecKeychainOpen(path, &keychain))
var signer: SecTrustedApplication?
check(SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &signer))
var access: SecAccess?
check(SecAccessCreate(label as CFString, [signer!] as CFArray, &access))

let generator = Process()
let pipe = Pipe()
generator.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
generator.arguments = [
    "req", "-new", "-x509", "-batch", "-sha256", "-days", "3650",
    "-config", "/etc/ssl/openssl.cnf", "-subj", "/CN=" + label,
    "-newkey", "rsa:3072", "-nodes", "-keyout", "/dev/stdout",
    "-addext", "basicConstraints=critical,CA:FALSE",
    "-addext", "keyUsage=critical,digitalSignature",
    "-addext", "extendedKeyUsage=critical,codeSigning"
]
generator.standardOutput = pipe
try generator.run()
var material = pipe.fileHandleForReading.readDataToEndOfFile()
defer { material.resetBytes(in: 0..<material.count) }
generator.waitUntilExit()
guard generator.terminationStatus == 0, !material.isEmpty else { fail("未能生成本地签名证书。") }

// Omit kSecAttrIsExtractable. Restrict the login keychain key to signing.
let usage = [kSecAttrCanSign] as CFArray
let attributes = [kSecAttrIsPermanent, kSecAttrIsSensitive] as CFArray
var options = SecItemImportExportKeyParameters()
options.accessRef = Unmanaged.passUnretained(access!)
options.keyUsage = Unmanaged.passUnretained(usage)
options.keyAttributes = Unmanaged.passUnretained(attributes)
var format = SecExternalFormat.formatPEMSequence
var type = SecExternalItemType.itemTypeAggregate
withExtendedLifetime((access, usage, attributes)) {
    check(SecItemImport(material as CFData, nil, &format, &type, [], &options, keychain, nil))
}
