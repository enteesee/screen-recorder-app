// Quay màn hình macOS bằng ScreenCaptureKit, ghi MP4 H.264.
// Dùng: sck-record <file.mp4> [displayIndex] [roiX roiY roiW roiH (tỉ lệ 0..1)] [--origin ox oy]
// Dừng bằng SIGINT/SIGTERM hoặc gửi "q" qua stdin.
import AppKit
import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit
import CoreGraphics

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
    let outputURL: URL
    var stream: SCStream?
    var writer: AVAssetWriter?
    var input: AVAssetWriterInput?
    var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    var started = false
    var stopping = false
    let queue = DispatchQueue(label: "sck.record")

    let displayIndex: Int
    let targetOrigin: (x: Double, y: Double)?
    let roi: (x: Double, y: Double, w: Double, h: Double)?
    init(
        url: URL,
        displayIndex: Int = 0,
        targetOrigin: (x: Double, y: Double)? = nil,
        roi: (x: Double, y: Double, w: Double, h: Double)? = nil
    ) {
        outputURL = url
        self.displayIndex = displayIndex
        self.targetOrigin = targetOrigin
        self.roi = roi
    }

    /// Lấy hệ số scale thật (`backingScaleFactor`) của màn hình theo `CGDirectDisplayID`
    /// để không ép nhân ×2 vô ích trên màn hình ngoài non-Retina 1x (P1-12).
    private func scaleFactor(for display: SCDisplay) -> Double {
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        for screen in NSScreen.screens {
            if let num = screen.deviceDescription[key] as? NSNumber,
               num.uint32Value == display.displayID {
                return max(1.0, Double(screen.backingScaleFactor))
            }
        }
        return 1.0
    }

    /// Chọn đúng SCDisplay: ưu tiên khớp toạ độ `targetOrigin` (truyền từ app
    /// theo logical points, khắc phục lệch thứ tự đa màn hình khi màn phụ ở x<0/y<0),
    /// fallback theo thứ tự `NSScreen.screens` rồi mới tới `displayIndex`.
    private func selectDisplay(from contentDisplays: [SCDisplay]) -> SCDisplay? {
        guard !contentDisplays.isEmpty else { return nil }
        if let orig = targetOrigin {
            let ranked = contentDisplays.min { a, b in
                let da = hypot(Double(a.frame.origin.x) - orig.x, Double(a.frame.origin.y) - orig.y)
                let db = hypot(Double(b.frame.origin.x) - orig.x, Double(b.frame.origin.y) - orig.y)
                return da < db
            }
            if let best = ranked {
                let dist = hypot(Double(best.frame.origin.x) - orig.x, Double(best.frame.origin.y) - orig.y)
                if dist <= 4.0 {
                    return best
                }
            }
        }
        // Fallback giữ thứ tự khớp NSScreen.screens (màn hình chính ở index 0).
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        let orderedIDs: [CGDirectDisplayID] = NSScreen.screens.compactMap {
            ($0.deviceDescription[key] as? NSNumber)?.uint32Value
        }
        let ordered: [SCDisplay] = orderedIDs.compactMap { id in
            contentDisplays.first { $0.displayID == id }
        }
        let list = ordered.isEmpty ? contentDisplays : ordered
        return list.indices.contains(displayIndex) ? list[displayIndex] : list.first
    }

    func start() async throws {
        if !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = selectDisplay(from: content.displays) else {
            throw NSError(domain: "sck", code: 1, userInfo: [NSLocalizedDescriptionKey: "Không thấy màn hình"])
        }
        let scale = scaleFactor(for: display)
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        let even = { (v: Double) -> Int in
            max(2, Int(v.rounded()) & ~1)
        }
        if let roi = roi {
            // Chỉ quay đúng vùng ROI đã khoanh trên màn hình đã chọn.
            let sx = roi.x * Double(display.width)
            let sy = roi.y * Double(display.height)
            let sw = max(16.0, roi.w * Double(display.width))
            let sh = max(16.0, roi.h * Double(display.height))
            config.sourceRect = CGRect(x: sx, y: sy, width: sw, height: sh)
            config.width = even(sw * scale)
            config.height = even(sh * scale)
        } else {
            config.width = even(Double(display.width) * scale)
            config.height = even(Double(display.height) * scale)
        }
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.showsCursor = false
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 5

        writer = try AVAssetWriter(outputURL: outputURL, fileType: .mp4)
        let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: config.width,
            AVVideoHeightKey: config.height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 12_000_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            ],
        ]
        input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        input!.expectsMediaDataInRealTime = true
        adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input!,
            sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        writer!.add(input!)

        stream = SCStream(filter: filter, configuration: config, delegate: self)
        try stream!.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try await stream!.startCapture()
        FileHandle.standardError.write("SCK_RECORDING\n".data(using: .utf8)!)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        if !started {
            writer?.startWriting()
            writer?.startSession(atSourceTime: pts)
            started = true
        }
        if input?.isReadyForMoreMediaData == true {
            adaptor?.append(pixelBuffer, withPresentationTime: pts)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        FileHandle.standardError.write("SCK_ERROR \(error)\n".data(using: .utf8)!)
        finish()
    }

    func finish() {
        if stopping { return }
        stopping = true
        Task {
            try? await stream?.stopCapture()
            input?.markAsFinished()
            await writer?.finishWriting()
            FileHandle.standardError.write("SCK_DONE\n".data(using: .utf8)!)
            exit(0)
        }
    }
}

let args = CommandLine.arguments
guard args.count > 1 else {
    FileHandle.standardError.write("usage: sck-record <file.mp4>\n".data(using: .utf8)!)
    exit(2)
}
var positional: [String] = []
var targetOrigin: (x: Double, y: Double)? = nil
var idx = 1
while idx < args.count {
    if args[idx] == "--origin", idx + 2 < args.count,
       let ox = Double(args[idx + 1]), let oy = Double(args[idx + 2]) {
        targetOrigin = (ox, oy)
        idx += 3
    } else {
        positional.append(args[idx])
        idx += 1
    }
}
guard !positional.isEmpty else {
    FileHandle.standardError.write("usage: sck-record <file.mp4> [displayIndex] [roiX roiY roiW roiH] [--origin ox oy]\n".data(using: .utf8)!)
    exit(2)
}
let url = URL(fileURLWithPath: positional[0])
try? FileManager.default.removeItem(at: url)
let displayIndex = positional.count > 1 ? (Int(positional[1]) ?? 0) : 0
var roiArg: (x: Double, y: Double, w: Double, h: Double)? = nil
if positional.count > 5, let rx = Double(positional[2]), let ry = Double(positional[3]),
   let rw = Double(positional[4]), let rh = Double(positional[5]) {
    roiArg = (rx, ry, rw, rh)
}
let recorder = Recorder(url: url, displayIndex: displayIndex, targetOrigin: targetOrigin, roi: roiArg)

signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)
let sigint = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
sigint.setEventHandler { recorder.finish() }
sigint.resume()
let sigterm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
sigterm.setEventHandler { recorder.finish() }
sigterm.resume()

DispatchQueue.global().async {
    var buf = [UInt8](repeating: 0, count: 16)
    while true {
        let n = read(STDIN_FILENO, &buf, buf.count)
        if n <= 0 || buf.prefix(n).contains(UInt8(ascii: "q")) {
            recorder.finish()
            break
        }
    }
}

Task {
    do { try await recorder.start() }
    catch {
        FileHandle.standardError.write("SCK_START_ERROR \(error)\n".data(using: .utf8)!)
        exit(1)
    }
}
dispatchMain()
