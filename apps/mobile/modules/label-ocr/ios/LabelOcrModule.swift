import ExpoModulesCore
import UIKit
import Vision

/// Options for `recognizeText`.
struct RecognizeOptions: Record {
  /// Vision's fast mode: a fraction of the time, for live guidance, at lower accuracy.
  @Field var fast: Bool = false
  /// Lets Vision correct words toward its dictionary. Off by default, because ingredient names
  /// like "maltodextrin" or "carrageenan" aren't dictionary words.
  @Field var languageCorrection: Bool = false
}

final class UnreadablePhotoException: Exception {
  override var reason: String {
    "The photo couldn't be opened"
  }
}

/// Reads the text in a photo on the phone with Apple Vision. Nothing leaves the phone.
public class LabelOcrModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LabelOcr")

    AsyncFunction("recognizeText") { (uri: URL, options: RecognizeOptions) throws -> [String: Any] in
      let started = CFAbsoluteTimeGetCurrent()
      guard let image = LabelOcrModule.loadImage(uri), let cgImage = image.cgImage else {
        throw UnreadablePhotoException()
      }

      let request = VNRecognizeTextRequest()
      request.recognitionLevel = options.fast ? .fast : .accurate
      request.usesLanguageCorrection = options.languageCorrection
      request.recognitionLanguages = ["en-US"]

      // A photo taken in portrait is stored sideways with an orientation flag. Vision reads text
      // the way the image is given to it, so it needs the flag to read it upright.
      let handler = VNImageRequestHandler(
        cgImage: cgImage,
        orientation: CGImagePropertyOrientation(image.imageOrientation),
        options: [:]
      )
      try handler.perform([request])

      let observations: [VNRecognizedTextObservation] = request.results ?? []
      let lines: [[String: Any]] = observations.compactMap { observation in
        guard let candidate = observation.topCandidates(1).first else {
          return nil
        }
        // Vision's boxes are 0 to 1 with the origin at the bottom left; flip them to the top left.
        let box = observation.boundingBox
        return [
          "text": candidate.string,
          "confidence": Double(candidate.confidence),
          "x": Double(box.minX),
          "y": Double(1 - box.maxY),
          "width": Double(box.width),
          "height": Double(box.height),
        ]
      }

      return [
        "lines": lines,
        "width": Double(image.size.width * image.scale),
        "height": Double(image.size.height * image.scale),
        "durationMs": (CFAbsoluteTimeGetCurrent() - started) * 1000,
      ]
    }
  }

  private static func loadImage(_ uri: URL) -> UIImage? {
    if uri.isFileURL {
      return UIImage(contentsOfFile: uri.path)
    }
    guard let data = try? Data(contentsOf: uri) else {
      return nil
    }
    return UIImage(data: data)
  }
}

private extension CGImagePropertyOrientation {
  init(_ orientation: UIImage.Orientation) {
    switch orientation {
    case .up: self = .up
    case .upMirrored: self = .upMirrored
    case .down: self = .down
    case .downMirrored: self = .downMirrored
    case .left: self = .left
    case .leftMirrored: self = .leftMirrored
    case .right: self = .right
    case .rightMirrored: self = .rightMirrored
    @unknown default: self = .up
    }
  }
}
