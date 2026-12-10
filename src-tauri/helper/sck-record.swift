// Quay màn hình macOS bằng ScreenCaptureKit, ghi MP4 H.264.
// Dùng: sck-record <file.mp4> [--display <display_id>] [--roi <x>,<y>,<w>,<h>]
// (roi là tọa độ chuẩn hóa 0..1 trong màn hình đã chọn; dừng bằng SIGINT/SIGTERM hoặc gửi "q" qua stdin.)
import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit
import CoreGraphics

struct NormalizedRoi {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
    let outputURL: URL
    let targetDisplayID: CGDirectDisplayID?
    let roi: NormalizedRoi?
    var stream: SCStream?
    var writer: AVAssetWriter?
    var input: AVAssetWriterInput?
    var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    var started = false
    var stopping = false
    let queue = DispatchQueue(label: "sck.record")

    init(url: URL, displayID: CGDirectDisplayID?, roi: NormalizedRoi?) {
        outputURL = url
        targetDisplayID = displayID
        self.roi = roi
    }

    func start() async throws {
        if !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let display: SCDisplay?
        if let wanted = targetDisplayID {
            display = content.displays.first(where: { $0.displayID == wanted }) ?? content.displays.first
        } else {
            display = content.displays.first
        }
        guard let display else {
            throw NSError(domain: "sck", code: 1, userInfo: [NSLocalizedDescriptionKey: "No active display found"])
        }

        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        let pixelW = CGDisplayPixelsWide(display.displayID)
        let scale: Double = (pixelW > 0 && display.width > 0)
            ? max(1.0, Double(pixelW) / Double(display.width))
            : 2.0

        if let roi = roi {
            let dw = Double(display.width)
            let dh = Double(display.height)
            let nx = max(0.0, min(0.95, roi.x))
            let ny = max(0.0, min(0.95, roi.y))
            let nw = max(0.05, min(1.0 - nx, roi.width))
            let nh = max(0.05, min(1.0 - ny, roi.height))
            let rx = nx * dw
            let ry = ny * dh
            let rw = max(16.0, nw * dw)
            let rh = max(16.0, nh * dh)
            // SCStreamConfiguration.sourceRect dùng tọa độ points trong màn hình được chọn.
            config.sourceRect = CGRect(x: rx, y: ry, width: rw, height: rh)
            config.width = max(16, Int((rw * scale).rounded()) & ~1)
            config.height = max(16, Int((rh * scale).rounded()) & ~1)
        } else {
            config.width = max(16, Int((Double(display.width) * scale).rounded()) & ~1)
            config.height = max(16, Int((Double(display.height) * scale).rounded()) & ~1)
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
    FileHandle.standardError.write("usage: sck-record <file.mp4> [--display <id>] [--roi <x>,<y>,<w>,<h>]\n".data(using: .utf8)!)
    exit(2)
}
let url = URL(fileURLWithPath: args[1])
var parsedDisplayID: CGDirectDisplayID? = nil
var parsedRoi: NormalizedRoi? = nil
var idx = 2
while idx < args.count {
    if args[idx] == "--display", idx + 1 < args.count {
        if let v = UInt32(args[idx + 1]) {
            parsedDisplayID = CGDirectDisplayID(v)
        }
        idx += 2
    } else if args[idx] == "--roi", idx + 1 < args.count {
        let parts = args[idx + 1].split(separator: ",").compactMap { Double($0) }
        if parts.count == 4 {
            parsedRoi = NormalizedRoi(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
        }
        idx += 2
    } else {
        idx += 1
    }
}
try? FileManager.default.removeItem(at: url)
let recorder = Recorder(url: url, displayID: parsedDisplayID, roi: parsedRoi)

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
