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

/// Phonon's voices. Cake downloads one when it is first used, so they are not in the manifest.
private struct VoiceList: Decodable {
    struct Voice: Decodable {
        let id: String
        let bytes: Int
        let sha256: String
    }
    let voices: [Voice]
}

private func failure(_ message: String) -> NSError {
    NSError(domain: "CakeSpeech", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

private func emit(_ reply: Reply) throws {
    var data = try JSONEncoder().encode(reply)
    data.append(0x0a)
    try FileHandle.standardOutput.write(contentsOf: data)
}

/// Cake's local engines. Each has its own pinned model.
private enum Engine: String {
    /// Needs macOS 15: the model keeps its state in Core ML (MLState).
    case phonon
    case pocketTts = "pocket-tts"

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
/// engine can enter its downloader. No cloning is exposed.
private func validateInstallation(_ engine: Engine, _ directory: URL, manifestURL: URL) throws -> URL {
    let manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: manifestURL))
    guard manifest.modelDirectory == engine.modelDirectory, !manifest.files.isEmpty else {
        throw failure("Invalid local speech installation manifest.")
    }
    let modelRoot = directory.appendingPathComponent(manifest.modelDirectory)
    for file in manifest.files {
        let components = file.path.split(separator: "/", omittingEmptySubsequences: false)
        guard !components.isEmpty, components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
              file.bytes > 0 else {
            throw failure("Invalid local speech asset path.")
        }
        try verify(modelRoot.appendingPathComponent(file.path), bytes: file.bytes, sha256: file.sha256)
    }
    return modelRoot
}

private func verify(_ file: URL, bytes: Int, sha256: String) throws {
    let data = try Data(contentsOf: file, options: .mappedIfSafe)
    guard data.count == bytes,
          SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == sha256 else {
        throw failure("Local speech model is incomplete or corrupt. Download it again in Settings.")
    }
}

private func load(_ engine: Engine, _ directory: URL, manifestURL: URL) async throws -> (_ text: String, _ voice: String) async throws -> Speech {
    let modelRoot = try validateInstallation(engine, directory, manifestURL: manifestURL)
    switch engine {
    case .phonon:
        guard #available(macOS 15.0, *) else { throw failure("Phonon needs macOS 15 or later.") }
        let voices = try JSONDecoder().decode(
            VoiceList.self,
            from: Data(contentsOf: manifestURL.deletingLastPathComponent().appendingPathComponent("phonon-voices.json"))
        ).voices
        let manager = PocketTtsSmallManager(model: .phonon31m, defaultVoice: "en_us_Everly")
        try await manager.load(from: modelRoot)
        // The first session prepares the voice. Do it now: "ready" then means that this Mac
        // can run the model, and the first phrase does not wait for it.
        try await manager.makeSession().cancel()
        return { text, voice in
            guard let pinned = voices.first(where: { $0.id == voice }) else {
                throw failure("Unknown voice.")
            }
            try verify(
                modelRoot.appendingPathComponent("voices/\(voice).safetensors"),
                bytes: pinned.bytes, sha256: pinned.sha256)
            let session = try await manager.makeSession(voice: voice)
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
        return { text, voice in
            guard voice == "alba" else { throw failure("Unknown voice.") }
            let session = try await manager.makeSession(voice: voice)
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
    guard CommandLine.arguments.count == 4, let engine = Engine(rawValue: CommandLine.arguments[1]) else {
        throw failure("Expected an engine, its local model directory and its bundled manifest.")
    }
    let speak = try await load(
        engine, URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true),
        manifestURL: URL(fileURLWithPath: CommandLine.arguments[3]))
    try emit(Reply(ready: true))
    while let line = readLine() {
        do {
            let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
            guard !request.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  request.text.utf16.count <= 2_000,
                  request.speed.isFinite, (1...2).contains(request.speed) else {
                throw failure("Invalid speech request.")
            }
            let tempo = try SpeechTempo(speed: request.speed)
            let speech = try await speak(request.text, request.voice)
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
