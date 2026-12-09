// Reads the text in images with macOS Vision (offline), for the posters gate (bake spec section 0):
//   swift scripts/room/bake/ocr_check.swift <image>... > ocr.json
// Prints {"<path>": ["LINE", ...], ...} (accurate recognition, no language correction, so a
// name like OSO DOPE isn't "corrected" into a dictionary word).
import AppKit
import Foundation
import Vision

var result: [String: [String]] = [:]
for path in CommandLine.arguments.dropFirst() {
    guard let image = NSImage(contentsOfFile: path),
          let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        result[path] = ["<unreadable>"]
        continue
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.02
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    try? handler.perform([request])
    var lines: [String] = []
    for obs in request.results ?? [] {
        if let best = obs.topCandidates(1).first {
            lines.append(best.string)
        }
    }
    result[path] = lines
}
let data = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
print(String(data: data, encoding: .utf8)!)
