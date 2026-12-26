// The ears of watch.py on a Mac: reads a 16 kHz mono WAV and prints one JSON object a line: what is said and how, other
// sounds, and silences. Everything runs on this computer (Apple's Speech and SoundAnalysis); nothing is uploaded.
import AVFoundation
import Foundation
import SoundAnalysis
import Speech

func out(_ value: [String: Any]) { if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) { print(String(decoding: data, as: UTF8.self)) } }

final class Sounds: NSObject, SNResultsObserving {
  func request(_ request: SNRequest, didProduce result: SNResult) {
    guard let result = result as? SNClassificationResult else { return }
    for found in result.classifications.prefix(5) where found.confidence >= 0.5 {
      out(["kind": "sound", "start": result.timeRange.start.seconds, "end": result.timeRange.end.seconds, "name": found.identifier, "confidence": found.confidence])
    }
  }
  func request(_ request: SNRequest, didFailWithError error: Error) { out(["kind": "note", "text": "Other sounds could not be recognised: \(error.localizedDescription)"]) }
}

/// Loudness (dB) of each 0.1 s, and the voice's pitch (Hz) over a stretch by autocorrelation at 8 kHz.
struct Voice {
  let samples: [Float]
  func loudness(_ from: Double, _ to: Double) -> Double {
    let a = max(0, Int(from * 16000)), b = min(samples.count, Int(to * 16000)); guard b > a else { return -99 }
    var sum = 0.0; for i in a..<b { sum += Double(samples[i] * samples[i]) }
    return max(-99, 10 * log10(sum / Double(b - a) + 1e-10))
  }
  func pitch(_ from: Double, _ to: Double) -> Double? {
    var found: [Double] = []; var at = max(0, Int(from * 16000)); let end = min(samples.count, Int(to * 16000)); let size = 400
    while at + (size + 115) * 2 < end {
      let x = (0..<(size + 115)).map { (samples[at + $0 * 2] + samples[at + $0 * 2 + 1]) / 2 }
      var values = [Float](repeating: 0, count: 115); var own: Float = 0; for i in 0..<size { own += x[i] * x[i] }
      if own / Float(size) > 1e-5 {
        for lag in 20..<115 { var sum: Float = 0, other: Float = 0; for i in 0..<size { sum += x[i] * x[i + lag]; other += x[i + lag] * x[i + lag] }; values[lag] = sum / (sqrt(own * other) + 1e-9) }
        // The shortest lag about as good as the best one: a longer one is the same voice an octave down.
        if let best = values.max(), best > 0.6, let lag = (21..<114).first(where: { values[$0] > best * 0.9 && values[$0] >= values[$0 - 1] && values[$0] >= values[$0 + 1] }) { found.append(8000 / Double(lag)) }
      }
      at += 800
    }
    return found.count < 3 ? nil : found.sorted()[found.count / 2]
  }
}

@main struct Hear {
  static func main() async {
    let args = CommandLine.arguments; let url = URL(fileURLWithPath: args[1]); let locale = Locale(identifier: args[2]); let download = args.contains("--download")
    do {
      let file = try AVAudioFile(forReading: url); let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
      try file.read(into: buffer); let voice = Voice(samples: Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))))
      silences(voice)
      let analyzer = try SNAudioFileAnalyzer(url: url); let request = try SNClassifySoundRequest(classifierIdentifier: .version1); let observer = Sounds()
      request.overlapFactor = 0.75 // Its own 3 s windows: with shorter ones it heard insects in a clean voice.
      try analyzer.add(request, withObserver: observer); await analyzer.analyze()
      if #available(macOS 26.0, *) { try await speech(url, locale, voice, download) } else { out(["kind": "note", "text": "Words need macOS 26 or later: only sounds and loudness were heard."]) }
    } catch { out(["kind": "note", "text": "Listening stopped early: \(error.localizedDescription)"]) }
  }
  static func silences(_ voice: Voice) {
    var began: Double?; let total = Double(voice.samples.count) / 16000
    for step in 0...Int(total * 10) {
      let at = Double(step) / 10; let quiet = at < total && voice.loudness(at, at + 0.1) < -50
      if quiet { began = began ?? at } else if let from = began { if at - from >= 2 { out(["kind": "silence", "start": from, "end": min(at, total)]) }; began = nil }
    }
  }
  @available(macOS 26.0, *)
  static func speech(_ url: URL, _ locale: Locale, _ voice: Voice, _ download: Bool) async throws {
    // A sandbox around the agent (Codex's) hides the system's speech service: every language then looks missing.
    if await SpeechTranscriber.supportedLocales.isEmpty { out(["kind": "note", "text": "Words were not heard: the sandbox this command ran in blocks the Mac's speech recognition. Run the same command again outside the sandbox, asking the person for approval; nothing needs installing."]); return }
    guard let known = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { out(["kind": "note", "text": "Words were not heard: this Mac has no speech model for \(locale.identifier)."]); return }
    let words = SpeechTranscriber(locale: known, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    // A Mac keeps a few languages reserved per program: the oldest gives way.
    if await AssetInventory.reservedLocales.count >= AssetInventory.maximumReservedLocales, let old = await AssetInventory.reservedLocales.first { _ = await AssetInventory.release(reservedLocale: old) }
    _ = try? await AssetInventory.reserve(locale: known)
    if await AssetInventory.status(forModules: [words]) != .installed {
      guard download else { out(["kind": "note", "text": "Words were not heard: the speech model for \(known.identifier) is not on this Mac. Apple's model can be fetched with --download-speech-model, once the person agrees."]); return }
      try await AssetInventory.assetInstallationRequest(supporting: [words])?.downloadAndInstall()
    }
    let analyzer = SpeechAnalyzer(modules: [words]); let file = try AVAudioFile(forReading: url)
    let reading = Task { for try await result in words.results {
      let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines); if text.isEmpty { continue }
      let spoken = result.text.runs.filter { !String(result.text[$0.range].characters).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
      let times = spoken.compactMap(\.audioTimeRange); let sure = spoken.compactMap(\.transcriptionConfidence)
      let start = times.first?.start.seconds ?? result.range.start.seconds, end = times.last?.end.seconds ?? result.range.end.seconds
      var line: [String: Any] = ["kind": "said", "start": start, "end": end, "text": text, "loudness": voice.loudness(start, end)]
      if let pitch = voice.pitch(start, end) { line["pitch"] = pitch }
      if !sure.isEmpty { line["confidence"] = sure.reduce(0, +) / Double(sure.count) }
      out(line)
    } }
    if let last = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    try await reading.value
  }
}
