import CryptoKit
import FluidAudio
import Foundation
import SpeechTempo

private struct Request: Decodable {
    let text: String
    let voice: String
    let speed: Double
}

private struct Reply: Encodable {
    var ready: Bool?
    var pcm: String?
    var done: Bool?
    var error: String?
}

private struct Manifest: Decodable {
    struct File: Decodable {
        let path: String
        let bytes: Int
        let sha256: String
    }
    let modelDirectory: String
    let files: [File]
}

private func failure(_ message: String) -> NSError {
    NSError(domain: "CakeSpeech", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

private func emit(_ reply: Reply) throws {
    var data = try JSONEncoder().encode(reply)
    data.append(0x0a)
    try FileHandle.standardOutput.write(contentsOf: data)
}

/// Cake's local voices. Each has its own pinned model and one voice.
private enum Voice: String {
    /// Needs macOS 15: the model keeps its state in Core ML (MLState).
    case phonon
    case pocketTts = "pocket-tts"

    var id: String {
        switch self {
        case .phonon: "en_us_Everly"
        case .pocketTts: "alba"
        }
    }

    /// Pocket TTS's path must match FluidAudio's cache layout: `Repo.pocketTts.folderName`
    /// strips "-coreml", and `.english2026Apr` reads `v2.1/english`. A mismatch passes the
    /// check below but makes FluidAudio silently download the full repository.
    var modelDirectory: String {
        switch self {
        case .phonon: "phonon-31m-en"
        case .pocketTts: "Models/pocket-tts/v2.1/english"
        }
    }
}

/// One phrase being generated. `cancel` stops the model, not only the stream.
private struct Speech {
    let frames: AsyncThrowingStream<PocketTtsSynthesizer.AudioFrame, Error>
    let cancel: () async -> Void
}

/// Validate the complete pinned installation before FluidAudio opens it, so that neither
/// engine can enter its downloader. No other voices and no cloning are exposed.
private func validateInstallation(_ voice: Voice, _ directory: URL, manifestURL: URL) throws -> URL {
    let manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: manifestURL))
    guard manifest.modelDirectory == voice.modelDirectory, !manifest.files.isEmpty else {
        throw failure("Invalid local speech installation manifest.")
    }
    let modelRoot = directory.appendingPathComponent(manifest.modelDirectory)
    for file in manifest.files {
        let components = file.path.split(separator: "/", omittingEmptySubsequences: false)
        guard !components.isEmpty, components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
              file.bytes > 0 else {
            throw failure("Invalid local speech asset path.")
        }
        let data = try Data(contentsOf: modelRoot.appendingPathComponent(file.path), options: .mappedIfSafe)
        guard data.count == file.bytes,
              SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == file.sha256 else {
            throw failure("Local speech model is incomplete or corrupt. Download it again in Settings.")
        }
    }
    return modelRoot
}

private func loadVoice(_ voice: Voice, _ directory: URL, manifestURL: URL) async throws -> (String) async throws -> Speech {
    let modelRoot = try validateInstallation(voice, directory, manifestURL: manifestURL)
    switch voice {
    case .phonon:
        guard #available(macOS 15.0, *) else { throw failure("Phonon needs macOS 15 or later.") }
        let manager = PocketTtsSmallManager(model: .phonon31m, defaultVoice: voice.id)
        try await manager.load(from: modelRoot)
        // The first session prepares the voice. Do it now: "ready" then means that this Mac
        // can run the model, and the first phrase does not wait for it.
        try await manager.makeSession().cancel()
        return { text in
            let session = try await manager.makeSession()
            session.enqueue(text)
            session.finish()
            return Speech(frames: session.frames, cancel: { await session.cancel() })
        }
    case .pocketTts:
        // Keep Mimi on CPU as upstream recommends; avoid ANE graph failures on some
        // supported Macs without implementing a hidden retry or provider fallback.
        let manager = PocketTtsManager(
            language: .english2026Apr, directory: directory, precision: .fp16,
            computeUnits: .avoidNeuralEngine)
        try await manager.initialize()
        return { text in
            let session = try await manager.makeSession(voice: voice.id)
            session.enqueue(text)
            session.finish()
            return Speech(frames: session.frames, cancel: { await session.cancel() })
        }
    }
}

private func emitSamples(_ samples: [Float]) throws -> Bool {
    guard samples.allSatisfy({ $0.isFinite }) else {
        throw failure("Local model returned invalid audio.")
    }
    var audible = false
    for offset in stride(from: 0, to: samples.count, by: 16_384) {
        var data = Data(capacity: 32_768)
        for sample in samples[offset..<min(offset + 16_384, samples.count)] {
            var pcm = Int16((max(-1, min(1, sample)) * 32_767).rounded()).littleEndian
            audible = audible || abs(Int(pcm)) > 3
            withUnsafeBytes(of: &pcm) { data.append(contentsOf: $0) }
        }
        try emit(Reply(pcm: data.base64EncodedString()))
    }
    return audible
}

private func run() async throws {
    // Upstream informational logs can contain source text. Never mirror or retain them.
    AppLogger.minimumLevel = .error
    AppLogger.mirrorsToConsole = false
    guard CommandLine.arguments.count == 4, let voice = Voice(rawValue: CommandLine.arguments[1]) else {
        throw failure("Expected a voice, its local model directory and its bundled manifest.")
    }
    let speak = try await loadVoice(
        voice, URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true),
        manifestURL: URL(fileURLWithPath: CommandLine.arguments[3]))
    try emit(Reply(ready: true))
    while let line = readLine() {
        do {
            let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
            guard !request.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  request.text.utf16.count <= 2_000, request.voice == voice.id,
                  request.speed.isFinite, (1...2).contains(request.speed) else {
                throw failure("Invalid speech request.")
            }
            let tempo = try SpeechTempo(speed: request.speed)
            let speech = try await speak(request.text)
            var audible = false
            do {
                for try await frame in speech.frames {
                    let output = try tempo.append(frame.samples)
                    audible = try emitSamples(output) || audible
                }
                audible = try emitSamples(tempo.finish()) || audible
                guard audible else { throw failure("Local model returned silent audio.") }
            } catch {
                await speech.cancel()
                throw error
            }
            try emit(Reply(done: true))
        } catch {
            try emit(Reply(error: "Local speech generation failed. Exit and re-enter voice mode to retry."))
        }
    }
}

do {
    try await run()
} catch {
    try? emit(Reply(error: "Could not load the local speech engine or its model. Download the voice again in Settings."))
    exit(1)
}
