import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

struct OrthoManifest: Decodable {
    let zoom: Int
    let xMin: Int
    let xMax: Int
    let yMin: Int
    let yMax: Int
    let cols: Int
    let rows: Int
}

guard let mData = try? Data(contentsOf: URL(fileURLWithPath: "public/data/ortho-manifest.json")),
      let manifest = try? JSONDecoder().decode(OrthoManifest.self, from: mData) else {
    fatalError("Could not read public/data/ortho-manifest.json")
}

let W = manifest.cols * 256
let H = manifest.rows * 256
let cs = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4,
    space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
) else { fatalError("CGContext failed") }

for ty in manifest.yMin...manifest.yMax {
    for tx in manifest.xMin...manifest.xMax {
        let path = "public/data/ortho/\(manifest.zoom)_\(tx)_\(ty).jpg"
        let url = URL(fileURLWithPath: path)
        if let src = CGImageSourceCreateWithURL(url as CFURL, nil),
           let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) {
            let px = (tx - manifest.xMin) * 256
            let py = (manifest.yMax - ty) * 256
            ctx.draw(cg, in: CGRect(x: px, y: py, width: 256, height: 256))
        }
    }
}

guard let stitched = ctx.makeImage(),
      let dest = CGImageDestinationCreateWithURL(
        URL(fileURLWithPath: "public/data/paris-ortho.jpg") as CFURL,
        UTType.jpeg.identifier as CFString, 1, nil
      ) else { fatalError("Save failed") }

let opts = [kCGImageDestinationLossyCompressionQuality: 0.84] as CFDictionary
CGImageDestinationAddImage(dest, stitched, opts)
if CGImageDestinationFinalize(dest) {
    print("OK: Stitched full-Paris aerial orthophoto public/data/paris-ortho.jpg (\(W)x\(H))")
}
