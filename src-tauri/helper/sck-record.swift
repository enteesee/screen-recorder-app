// Quay màn hình macOS bằng ScreenCaptureKit, ghi MP4 H.264.
// Dùng: sck-record <file.mp4> [displayIndex] [roiX roiY roiW roiH (tỉ lệ 0..1)]
// Dừng bằng SIGINT/SIGTERM hoặc gửi "q" qua stdin.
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
    let roi: (x: Double, y: Double, w: Double, h: Double)?
    init(url: URL, displayIndex: Int = 0, roi: (x: Double, y: Double, w: Double, h: Double)? = nil) {
        outputURL = url
        self.displayIndex = displayIndex
        self.roi = roi
    }

    func start() async throws {
        if !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        // Sắp xếp display theo vị trí để khớp thứ tự liệt kê màn hình của app.
        let displays = content.displays.sorted {
            ($0.frame.origin.x, $0.frame.origin.y) < ($1.frame.origin.x, $1.frame.origin.y)
        }
        guard let display = displays.indices.contains(displayIndex) ? displays[displayIndex] : displays.first else {
            throw NSError(domain: "sck", code: 1, userInfo: [NSLocalizedDescriptionKey: "Không thấy màn hình"])
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        if let roi = roi {
            // Chỉ quay đúng vùng ROI đã khoanh trên màn hình đã chọn.
            let sx = roi.x * Double(display.width)
            let sy = roi.y * Double(display.height)
            let sw = max(16.0, roi.w * Double(display.width))
            let sh = max(16.0, roi.h * Double(display.height))
            config.sourceRect = CGRect(x: sx, y: sy, width: sw, height: sh)
            config.width = Int(sw) * 2
            config.height = Int(sh) * 2
        } else {
            config.width = display.width * 2
            config.height = display.height * 2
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
let url = URL(fileURLWithPath: args[1])
try? FileManager.default.removeItem(at: url)
let displayIndex = args.count > 2 ? (Int(args[2]) ?? 0) : 0
var roiArg: (x: Double, y: Double, w: Double, h: Double)? = nil
if args.count > 6, let rx = Double(args[3]), let ry = Double(args[4]),
   let rw = Double(args[5]), let rh = Double(args[6]) {
    roiArg = (rx, ry, rw, rh)
}
let recorder = Recorder(url: url, displayIndex: displayIndex, roi: roiArg)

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
